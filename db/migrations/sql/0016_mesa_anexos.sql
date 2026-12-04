-- 0016_mesa_anexos: anexos do card (PNG, JPEG, WebP e PDF), ADR 0006.
--
-- O arquivo NUNCA fica no banco: vai para o storage (Azure Blob; Azurite em dev) como um objeto opaco, cifrado pela API
-- em AES-256-GCM com uma DEK por anexo (a mesma política do contato, ADR 0005). Aqui fica só o que a API precisa para
-- autorizar, achar e conferir o objeto:
--   - `chave_objeto`: UUID aleatório, o nome do objeto no storage. O nome original do arquivo NUNCA entra no caminho;
--   - `nome`: o nome que a pessoa vê, já saneado pela API (texto livre, como título de card: nunca vai para log nem
--     para a auditoria);
--   - `tipo_mime`: o tipo DETECTADO pelo conteúdo (magic bytes), numa lista fechada. É ele que a API devolve em
--     `Content-Type`, nunca o que o cliente mandou;
--   - `sha256` do conteúdo já saneado (a API confere depois de decifrar, antes de liberar qualquer byte);
--   - `dek_cifrada` e `chave_versao`: a DEK embrulhada (RSA-OAEP-256) e a versão da chave que a embrulhou.
--
-- Quem pode o quê (mesma regra dos links, 0014): lê quem VÊ o card (herda a regra do card `restrito`, 0005); inclui e
-- remove quem ESCREVE na área. Nada de UPDATE. O `app_worker` não recebe acesso: ele passa pela RLS em quase tudo e não
-- precisa ler anexo de card restrito.
--
-- Tetos, todos no banco (a API também confere antes, mas esta é a linha de defesa que vale):
--   - 10 MiB por arquivo;
--   - 20 anexos por card (advisory lock 7003, contra a corrida entre dois envios);
--   - 60 anexos por pessoa em 60 minutos. Conta o que ainda existe: não é limite de taxa de processamento (isso é
--     do semáforo da API), é freio de armazenamento.
--
-- Auditoria (só ids, tipo e tamanho; nunca o nome):
--   - tarefa.anexo_incluir e tarefa.anexo_remover: gatilho da tabela;
--   - tarefa.anexo_baixar: mesa.anexo_auditar_download(), chamada pela API quando alguém abre o ORIGINAL de um anexo de
--     card `restrito` (miniatura não audita). Cards internos não geram evento.
--
-- Namespaces de pg_advisory_xact_lock(int, int) do projeto (o primeiro inteiro):
--   7001  mesa: WIP por responsável (0007)
--   7002  mesa: teto de links por card (0014)
--   7003  mesa: teto de anexos por card (segundo inteiro: hashtext(tarefa_id::text))

CREATE TABLE mesa.anexo (
  -- id e chave_objeto vêm da API: os dois entram no AAD da cifra, então precisam existir antes do INSERT.
  id           uuid PRIMARY KEY,
  tarefa_id    uuid NOT NULL REFERENCES mesa.tarefa (id),
  chave_objeto uuid NOT NULL UNIQUE,
  -- 1 a 120 caracteres, com ao menos um que não seja branco; sem controle, sem separador de caminho e sem os
  -- caracteres de direção/invisíveis que disfarçam extensão (RLO etc.).
  nome         text NOT NULL,
  tipo_mime    text NOT NULL,
  tamanho_bytes integer NOT NULL,
  largura      integer,
  altura       integer,
  tem_miniatura boolean NOT NULL,
  sha256       bytea NOT NULL,
  chave_versao integer NOT NULL,
  dek_cifrada  bytea NOT NULL,
  criado_por   uuid NOT NULL REFERENCES core.usuario (id),
  criado_em    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT anexo_nome_valido CHECK (
    char_length(nome) BETWEEN 1 AND 120
    AND nome ~ '[^[:space:]]'
    AND nome !~ '[[:cntrl:]/\\]'
    AND nome !~ '[​-‏‪-‮⁦-⁩﻿]'),
  CONSTRAINT anexo_tipo_permitido CHECK (tipo_mime IN ('image/png', 'image/jpeg', 'image/webp', 'application/pdf')),
  CONSTRAINT anexo_tamanho_valido CHECK (tamanho_bytes BETWEEN 1 AND 10485760),
  -- Imagem tem dimensões e miniatura; PDF não tem nenhuma das duas.
  CONSTRAINT anexo_dimensoes_coerentes CHECK (
    CASE WHEN tipo_mime = 'application/pdf'
         THEN largura IS NULL AND altura IS NULL AND NOT tem_miniatura
         ELSE coalesce(largura BETWEEN 1 AND 65535, false) AND coalesce(altura BETWEEN 1 AND 65535, false)
              AND tem_miniatura END),
  CONSTRAINT anexo_sha256_valido CHECK (octet_length(sha256) = 32),
  CONSTRAINT anexo_chave_versao_valida CHECK (chave_versao >= 1),
  -- RSA-3072 embrulha em 384 bytes; aceita de 256 a 512 para não travar uma troca de tamanho (como a 0013).
  CONSTRAINT anexo_dek_valida CHECK (octet_length(dek_cifrada) BETWEEN 256 AND 512)
);
CREATE INDEX anexo_tarefa_idx ON mesa.anexo (tarefa_id, criado_em, id);
CREATE INDEX anexo_autor_recente_idx ON mesa.anexo (criado_por, criado_em);
COMMENT ON TABLE mesa.anexo IS
  'Anexos do card (PNG, JPEG, WebP, PDF). O arquivo vai cifrado para o storage sob chave_objeto; aqui só os metadados. Auditoria só com ids, tipo e tamanho.';
COMMENT ON COLUMN mesa.anexo.nome IS
  'Nome saneado que a pessoa vê. Texto livre: nunca vai para log, auditoria ou URL, e nunca compõe o caminho do objeto.';

-- Tetos por card e por pessoa --------------------------------------------------------------------------------------
CREATE FUNCTION mesa.anexo_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(7003, hashtext(NEW.tarefa_id::text));
  IF (SELECT count(*) FROM mesa.anexo a WHERE a.tarefa_id = NEW.tarefa_id) >= 20 THEN
    RAISE EXCEPTION 'Limite de 20 anexos por card' USING ERRCODE = 'check_violation', CONSTRAINT = 'anexo_teto_por_card';
  END IF;
  IF (SELECT count(*) FROM mesa.anexo a
       WHERE a.criado_por = NEW.criado_por AND a.criado_em > clock_timestamp() - interval '60 minutes') >= 60 THEN
    RAISE EXCEPTION 'Limite de 60 anexos por pessoa em 60 minutos'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'anexo_teto_por_pessoa';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.anexo_antes() FROM PUBLIC;
CREATE TRIGGER anexo_antes_inserir BEFORE INSERT ON mesa.anexo
  FOR EACH ROW EXECUTE FUNCTION mesa.anexo_antes();

-- Auditoria de incluir e remover: só ids, tipo e tamanho ----------------------------------------------------------
CREATE FUNCTION mesa.auditar_anexo() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v mesa.anexo;
BEGIN
  IF TG_OP = 'DELETE' THEN v := OLD; ELSE v := NEW; END IF;
  PERFORM auditoria.registrar(
    CASE TG_OP WHEN 'INSERT' THEN 'tarefa.anexo_incluir' ELSE 'tarefa.anexo_remover' END,
    'mesa.anexo', v.id::text,
    jsonb_build_object('tarefa_id', v.tarefa_id, 'area_id', mesa.area_da_tarefa(v.tarefa_id),
                       'tipo_mime', v.tipo_mime, 'tamanho_bytes', v.tamanho_bytes));
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.auditar_anexo() FROM PUBLIC;
CREATE TRIGGER anexo_auditar AFTER INSERT OR DELETE ON mesa.anexo
  FOR EACH ROW EXECUTE FUNCTION mesa.auditar_anexo();

-- Quem abre o original de um anexo de card restrito deixa rastro ---------------------------------------------------
-- SECURITY INVOKER: só audita se a RLS devolver o anexo (quem não vê o card não gera evento nem descobre nada).
-- Card interno: sem evento. Devolve true quando gravou.
CREATE FUNCTION mesa.anexo_auditar_download(p_anexo uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v record;
BEGIN
  SELECT a.id, a.tarefa_id, a.tipo_mime, a.tamanho_bytes, t.area_id INTO v
    FROM mesa.anexo a JOIN mesa.tarefa t ON t.id = a.tarefa_id
   WHERE a.id = p_anexo AND t.confidencialidade = 'restrito';
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM auditoria.registrar('tarefa.anexo_baixar', 'mesa.anexo', v.id::text,
    jsonb_build_object('tarefa_id', v.tarefa_id, 'area_id', v.area_id, 'tipo_mime', v.tipo_mime,
                       'tamanho_bytes', v.tamanho_bytes));
  RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.anexo_auditar_download(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.anexo_auditar_download(uuid) TO app_api;

-- RLS: mesma regra dos links ---------------------------------------------------------------------------------------
ALTER TABLE mesa.anexo ENABLE ROW LEVEL SECURITY;
CREATE POLICY anexo_ler ON mesa.anexo FOR SELECT TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = anexo.tarefa_id));
CREATE POLICY anexo_inserir ON mesa.anexo FOR INSERT TO app_api WITH CHECK (
  criado_por = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = anexo.tarefa_id AND app.pode_escrever_area(t.area_id)));
CREATE POLICY anexo_remover ON mesa.anexo FOR DELETE TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = anexo.tarefa_id AND app.pode_escrever_area(t.area_id)));

REVOKE ALL ON mesa.anexo FROM PUBLIC;
GRANT SELECT, DELETE ON mesa.anexo TO app_api;
GRANT INSERT (id, tarefa_id, chave_objeto, nome, tipo_mime, tamanho_bytes, largura, altura, tem_miniatura, sha256,
              chave_versao, dek_cifrada, criado_por) ON mesa.anexo TO app_api;
