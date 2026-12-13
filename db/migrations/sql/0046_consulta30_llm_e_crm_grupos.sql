-- 0046 (PR #65): Consulta30 conversacional (projetos, conversas multi-turno, mensagens e anexos) e Grupos de Captação do CRM30.
--
-- A) core.consulta_projeto / consulta_conversa / consulta_mensagem / consulta_anexo: tudo PESSOAL (FORCE RLS por
--    `usuario_id = app.usuario_atual()`; mensagem e anexo herdam o dono pela conversa). Escrita só por função
--    SECURITY DEFINER executável pelo `app_api`; a auditoria leva modo, escopos e contagens, NUNCA o título, a pergunta,
--    a resposta nem o nome do arquivo. O histórico antigo (`core.consulta_historico`, PR #64) é copiado para conversas e
--    continua existindo (as rotas antigas seguem funcionando).
--    O arquivo do anexo fica no storage cifrado (AES-256-GCM, uma DEK por anexo, mesmo pipeline e antivírus da mídia da
--    conversa do Disk30); aqui ficam só os metadados, a DEK embrulhada e o TEXTO EXTRAÍDO (teto de 20 mil caracteres),
--    que vira contexto da conversa.
-- C) transcrição de áudio sem Groq: aceita as fontes `whisper_local` e `gemini` (ver o fim do arquivo).
-- B) crm.grupo / crm.grupo_membro: pastas de captação do CRM30 (audiência pública, evento, campanha...). Mesmas regras do
--    CRM30 (ADR 0016): nenhuma permissão direta de tabela, tudo por função que confere `crm._exigir_leitura()` e
--    `crm._exigir_escrita()` (chefia, deputado e as áreas do Disk30; a estagiária escreve e vê contato mascarado na API;
--    o deputado só lê), com auditoria sem nome de cidadão.

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Consulta30
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE core.consulta_projeto (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id    uuid NOT NULL REFERENCES core.usuario (id),
  nome          text NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 80),
  descricao     text CHECK (descricao IS NULL OR length(descricao) <= 300),
  cor_token     text NOT NULL DEFAULT 'primaria' CHECK (cor_token ~ '^[a-z][a-z0-9_-]{1,23}$'),
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consulta_projeto_usuario_idx ON core.consulta_projeto (usuario_id, nome);

CREATE TABLE core.consulta_conversa (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id    uuid NOT NULL REFERENCES core.usuario (id),
  projeto_id    uuid REFERENCES core.consulta_projeto (id) ON DELETE SET NULL,
  titulo        text NOT NULL CHECK (length(btrim(titulo)) BETWEEN 1 AND 120),
  escopos       text[] NOT NULL DEFAULT ARRAY['tudo']::text[] CHECK (cardinality(escopos) BETWEEN 1 AND 8),
  fixada        boolean NOT NULL DEFAULT false,
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consulta_conversa_usuario_idx ON core.consulta_conversa (usuario_id, atualizado_em DESC);
CREATE INDEX consulta_conversa_projeto_idx ON core.consulta_conversa (projeto_id) WHERE projeto_id IS NOT NULL;

CREATE TABLE core.consulta_mensagem (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversa_id uuid NOT NULL REFERENCES core.consulta_conversa (id) ON DELETE CASCADE,
  papel       text NOT NULL CHECK (papel IN ('usuario', 'assistente')),
  conteudo    text NOT NULL CHECK (length(btrim(conteudo)) BETWEEN 1 AND 8000),
  modo        text CHECK (modo IS NULL OR modo IN ('local', 'byok')),
  fontes_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(fontes_json) = 'array'
                                                     AND jsonb_array_length(fontes_json) <= 60),
  criado_em   timestamptz NOT NULL DEFAULT clock_timestamp(),  -- não now(): várias mensagens na mesma transação precisam de ordem
  CHECK ((papel = 'assistente') = (modo IS NOT NULL))
);
CREATE INDEX consulta_mensagem_conversa_idx ON core.consulta_mensagem (conversa_id, criado_em, id);

CREATE TABLE core.consulta_anexo (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversa_id         uuid NOT NULL REFERENCES core.consulta_conversa (id) ON DELETE CASCADE,
  mensagem_id         uuid REFERENCES core.consulta_mensagem (id) ON DELETE CASCADE,
  arquivo_id          uuid UNIQUE,
  nome_arquivo_seguro text NOT NULL CHECK (char_length(nome_arquivo_seguro) BETWEEN 1 AND 120
                                           AND btrim(nome_arquivo_seguro) <> ''
                                           AND nome_arquivo_seguro !~ '[\\/\x01-\x1F\x7F]'),
  mime_type           text NOT NULL CHECK (mime_type IN ('application/pdf', 'text/plain', 'text/csv', 'image/png',
                                                         'image/jpeg', 'image/webp',
                                                         'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
  tamanho_bytes       bigint NOT NULL CHECK (tamanho_bytes BETWEEN 1 AND 10485760),
  sha256              text CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  texto_extraido      text CHECK (texto_extraido IS NULL OR char_length(texto_extraido) <= 20000),
  dek_cifrada         bytea,
  chave_versao        integer,
  criado_em           timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT consulta_anexo_arquivo_coerente CHECK (
    (arquivo_id IS NULL) = (dek_cifrada IS NULL) AND (arquivo_id IS NULL) = (chave_versao IS NULL)
    AND (arquivo_id IS NULL) = (sha256 IS NULL))
);
CREATE INDEX consulta_anexo_conversa_idx ON core.consulta_anexo (conversa_id);
CREATE INDEX consulta_anexo_mensagem_idx ON core.consulta_anexo (mensagem_id) WHERE mensagem_id IS NOT NULL;

COMMENT ON TABLE core.consulta_conversa IS
  'Conversa pessoal da Consulta30. Só quem a criou lê (FORCE RLS). Nem a chefia lê a conversa alheia.';
COMMENT ON TABLE core.consulta_anexo IS
  'Anexo de conversa da Consulta30: metadados e texto extraído; o arquivo vai cifrado para o storage (prefixo consulta/).';

DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['consulta_projeto', 'consulta_conversa', 'consulta_mensagem', 'consulta_anexo'] LOOP
    EXECUTE format('ALTER TABLE core.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE core.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON core.%I TO %I USING (true) WITH CHECK (true)', t || '_dono', t, current_user);
    EXECUTE format('REVOKE ALL ON core.%I FROM PUBLIC', t);
    EXECUTE format('GRANT SELECT ON core.%I TO app_api', t);  -- escrita só pelas funções
  END LOOP;
END
$rls$;

CREATE POLICY consulta_projeto_ler ON core.consulta_projeto FOR SELECT TO app_api
  USING (usuario_id = app.usuario_atual());
CREATE POLICY consulta_conversa_ler ON core.consulta_conversa FOR SELECT TO app_api
  USING (usuario_id = app.usuario_atual());
CREATE POLICY consulta_mensagem_ler ON core.consulta_mensagem FOR SELECT TO app_api
  USING (EXISTS (SELECT 1 FROM core.consulta_conversa c WHERE c.id = conversa_id AND c.usuario_id = app.usuario_atual()));
CREATE POLICY consulta_anexo_ler ON core.consulta_anexo FOR SELECT TO app_api
  USING (EXISTS (SELECT 1 FROM core.consulta_conversa c WHERE c.id = conversa_id AND c.usuario_id = app.usuario_atual()));

-- Dono da conversa (ou erro). Chamada só por funções DEFINER.
CREATE FUNCTION core._consulta_dono_da_conversa(p_conversa uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_u uuid := app.usuario_atual();
BEGIN
  IF v_u IS NULL THEN
    RAISE EXCEPTION 'Sem sessão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.consulta_conversa c WHERE c.id = p_conversa AND c.usuario_id = v_u) THEN
    RAISE EXCEPTION 'Conversa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN v_u;
END
$fn$;
REVOKE ALL ON FUNCTION core._consulta_dono_da_conversa(uuid) FROM PUBLIC;

-- Projetos --------------------------------------------------------------------------------------------------------
CREATE FUNCTION core.consulta_projeto_salvar(p_id uuid, p_nome text, p_descricao text, p_cor text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_u uuid := app.usuario_atual(); v_id uuid := p_id;
BEGIN
  IF v_u IS NULL THEN
    RAISE EXCEPTION 'Sem sessão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_id IS NULL THEN
    IF (SELECT count(*) FROM core.consulta_projeto WHERE usuario_id = v_u) >= 30 THEN
      RAISE EXCEPTION 'Projetos demais' USING ERRCODE = 'check_violation', CONSTRAINT = 'consulta_projetos_demais';
    END IF;
    INSERT INTO core.consulta_projeto (usuario_id, nome, descricao, cor_token)
    VALUES (v_u, btrim(p_nome), nullif(btrim(coalesce(p_descricao, '')), ''), coalesce(p_cor, 'primaria'))
    RETURNING id INTO v_id;
  ELSE
    UPDATE core.consulta_projeto
       SET nome = btrim(p_nome), descricao = nullif(btrim(coalesce(p_descricao, '')), ''),
           cor_token = coalesce(p_cor, cor_token), atualizado_em = now()
     WHERE id = v_id AND usuario_id = v_u;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Projeto não encontrado' USING ERRCODE = 'no_data_found';
    END IF;
  END IF;
  PERFORM auditoria.registrar('consulta.projeto_salvar', 'core.consulta_projeto', v_id::text,
    jsonb_build_object('novo', p_id IS NULL));
  RETURN v_id;
END
$fn$;

-- As conversas do projeto NÃO são apagadas: o FK ON DELETE SET NULL as devolve para "Sem projeto".
CREATE FUNCTION core.consulta_projeto_apagar(p_id uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_u uuid := app.usuario_atual(); v_conversas integer;
BEGIN
  IF v_u IS NULL THEN
    RAISE EXCEPTION 'Sem sessão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.consulta_projeto WHERE id = p_id AND usuario_id = v_u) THEN
    RAISE EXCEPTION 'Projeto não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT count(*)::integer INTO v_conversas FROM core.consulta_conversa WHERE projeto_id = p_id;
  DELETE FROM core.consulta_projeto WHERE id = p_id AND usuario_id = v_u;
  PERFORM auditoria.registrar('consulta.projeto_apagar', 'core.consulta_projeto', p_id::text,
    jsonb_build_object('conversas_soltas', v_conversas));
  RETURN v_conversas;
END
$fn$;

-- Conversas -------------------------------------------------------------------------------------------------------
CREATE FUNCTION core.consulta_conversa_criar(p_titulo text, p_projeto uuid, p_escopos text[]) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_u uuid := app.usuario_atual(); v_id uuid;
BEGIN
  IF v_u IS NULL THEN
    RAISE EXCEPTION 'Sem sessão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_projeto IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM core.consulta_projeto WHERE id = p_projeto AND usuario_id = v_u) THEN
    RAISE EXCEPTION 'Projeto não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  IF (SELECT count(*) FROM core.consulta_conversa WHERE usuario_id = v_u) >= 300 THEN
    RAISE EXCEPTION 'Conversas demais' USING ERRCODE = 'check_violation', CONSTRAINT = 'consulta_conversas_demais';
  END IF;
  INSERT INTO core.consulta_conversa (usuario_id, projeto_id, titulo, escopos)
  VALUES (v_u, p_projeto, coalesce(nullif(btrim(p_titulo), ''), 'Nova conversa'),
          coalesce(p_escopos, ARRAY['tudo']::text[]))
  RETURNING id INTO v_id;
  PERFORM auditoria.registrar('consulta.conversa_criar', 'core.consulta_conversa', v_id::text, '{}'::jsonb);
  RETURN v_id;
END
$fn$;

-- Campos aceitos: titulo, projeto_id (null solta), fixada, escopos. Qualquer outra chave é recusada.
CREATE FUNCTION core.consulta_conversa_atualizar(p_id uuid, p_campos jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_u uuid; v_proj uuid;
BEGIN
  v_u := core._consulta_dono_da_conversa(p_id);
  IF p_campos IS NULL OR jsonb_typeof(p_campos) <> 'object'
     OR (p_campos - 'titulo' - 'projeto_id' - 'fixada' - 'escopos') <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Campos inválidos' USING ERRCODE = 'check_violation', CONSTRAINT = 'consulta_campos_invalidos';
  END IF;
  IF p_campos ? 'projeto_id' AND jsonb_typeof(p_campos -> 'projeto_id') = 'string' THEN
    v_proj := (p_campos ->> 'projeto_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM core.consulta_projeto WHERE id = v_proj AND usuario_id = v_u) THEN
      RAISE EXCEPTION 'Projeto não encontrado' USING ERRCODE = 'no_data_found';
    END IF;
  END IF;
  UPDATE core.consulta_conversa c
     SET titulo = CASE WHEN p_campos ? 'titulo' THEN left(btrim(p_campos ->> 'titulo'), 120) ELSE c.titulo END,
         projeto_id = CASE WHEN p_campos ? 'projeto_id' THEN v_proj ELSE c.projeto_id END,
         fixada = CASE WHEN p_campos ? 'fixada' THEN (p_campos ->> 'fixada')::boolean ELSE c.fixada END,
         escopos = CASE WHEN p_campos ? 'escopos'
                        THEN ARRAY(SELECT jsonb_array_elements_text(p_campos -> 'escopos')) ELSE c.escopos END,
         atualizado_em = now()
   WHERE c.id = p_id AND c.usuario_id = v_u;
  PERFORM auditoria.registrar('consulta.conversa_atualizar', 'core.consulta_conversa', p_id::text,
    jsonb_build_object('campos', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(p_campos) k)));
END
$fn$;

-- Devolve os arquivos do storage para a API remover depois do commit.
CREATE FUNCTION core.consulta_conversa_apagar(p_id uuid) RETURNS SETOF uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_u uuid; v_anexos integer;
BEGIN
  v_u := core._consulta_dono_da_conversa(p_id);
  SELECT count(*)::integer INTO v_anexos FROM core.consulta_anexo WHERE conversa_id = p_id;
  RETURN QUERY SELECT a.arquivo_id FROM core.consulta_anexo a WHERE a.conversa_id = p_id AND a.arquivo_id IS NOT NULL;
  DELETE FROM core.consulta_conversa WHERE id = p_id AND usuario_id = v_u;
  PERFORM auditoria.registrar('consulta.conversa_apagar', 'core.consulta_conversa', p_id::text,
    jsonb_build_object('anexos', v_anexos));
END
$fn$;

CREATE FUNCTION core.consulta_mensagem_registrar(p_conversa uuid, p_papel text, p_conteudo text, p_modo text, p_fontes jsonb)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_id uuid;
BEGIN
  PERFORM core._consulta_dono_da_conversa(p_conversa);
  IF (SELECT count(*) FROM core.consulta_mensagem WHERE conversa_id = p_conversa) >= 400 THEN
    RAISE EXCEPTION 'Conversa longa demais' USING ERRCODE = 'check_violation', CONSTRAINT = 'consulta_mensagens_demais';
  END IF;
  INSERT INTO core.consulta_mensagem (conversa_id, papel, conteudo, modo, fontes_json)
  VALUES (p_conversa, p_papel, p_conteudo, p_modo, coalesce(p_fontes, '[]'::jsonb))
  RETURNING id INTO v_id;
  UPDATE core.consulta_conversa SET atualizado_em = now() WHERE id = p_conversa;
  PERFORM auditoria.registrar('consulta.mensagem', 'core.consulta_conversa', p_conversa::text,
    jsonb_build_object('papel', p_papel, 'modo', p_modo, 'fontes', jsonb_array_length(coalesce(p_fontes, '[]'::jsonb))));
  RETURN v_id;
END
$fn$;

-- Anexos ----------------------------------------------------------------------------------------------------------
CREATE FUNCTION core.consulta_anexo_registrar(
  p_id uuid, p_conversa uuid, p_arquivo uuid, p_nome text, p_mime text, p_tamanho bigint, p_sha256 text,
  p_texto text, p_dek bytea, p_chave_versao integer
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM core._consulta_dono_da_conversa(p_conversa);
  IF (SELECT count(*) FROM core.consulta_anexo WHERE conversa_id = p_conversa) >= 30 THEN
    RAISE EXCEPTION 'Anexos demais' USING ERRCODE = 'check_violation', CONSTRAINT = 'consulta_anexos_demais';
  END IF;
  INSERT INTO core.consulta_anexo (id, conversa_id, arquivo_id, nome_arquivo_seguro, mime_type, tamanho_bytes, sha256,
                                   texto_extraido, dek_cifrada, chave_versao)
  VALUES (p_id, p_conversa, p_arquivo, p_nome, p_mime, p_tamanho, p_sha256, p_texto, p_dek, p_chave_versao);
  PERFORM auditoria.registrar('consulta.anexo', 'core.consulta_conversa', p_conversa::text,
    jsonb_build_object('anexo_id', p_id, 'mime', p_mime, 'tamanho_bytes', p_tamanho, 'com_texto', p_texto IS NOT NULL));
  RETURN p_id;
END
$fn$;

-- Liga os anexos já enviados à mensagem do usuário. Só os da própria conversa e ainda sem mensagem.
CREATE FUNCTION core.consulta_anexo_vincular(p_conversa uuid, p_mensagem uuid, p_anexos uuid[]) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_n integer;
BEGIN
  PERFORM core._consulta_dono_da_conversa(p_conversa);
  IF NOT EXISTS (SELECT 1 FROM core.consulta_mensagem WHERE id = p_mensagem AND conversa_id = p_conversa) THEN
    RAISE EXCEPTION 'Mensagem não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE core.consulta_anexo SET mensagem_id = p_mensagem
   WHERE conversa_id = p_conversa AND mensagem_id IS NULL AND id = ANY (coalesce(p_anexos, '{}'::uuid[]));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$fn$;

-- Remove um anexo AINDA NÃO ENVIADO (sem mensagem). Devolve o arquivo do storage para a API apagar.
CREATE FUNCTION core.consulta_anexo_apagar(p_anexo uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_a core.consulta_anexo%ROWTYPE;
BEGIN
  SELECT a.* INTO v_a FROM core.consulta_anexo a WHERE a.id = p_anexo;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Anexo não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM core._consulta_dono_da_conversa(v_a.conversa_id);
  IF v_a.mensagem_id IS NOT NULL THEN
    RAISE EXCEPTION 'Anexo já enviado' USING ERRCODE = 'check_violation', CONSTRAINT = 'consulta_anexo_ja_enviado';
  END IF;
  DELETE FROM core.consulta_anexo WHERE id = p_anexo;
  PERFORM auditoria.registrar('consulta.anexo_apagar', 'core.consulta_conversa', v_a.conversa_id::text,
    jsonb_build_object('anexo_id', p_anexo));
  RETURN v_a.arquivo_id;
END
$fn$;

-- Migração do histórico do PR #64: uma conversa por pergunta. O histórico antigo fica como está.
DO $migrar$
DECLARE h record; v_c uuid;
BEGIN
  FOR h IN SELECT * FROM core.consulta_historico ORDER BY criado_em LOOP
    INSERT INTO core.consulta_conversa (usuario_id, titulo, escopos, criado_em, atualizado_em)
    VALUES (h.usuario_id, left(btrim(h.pergunta), 120), h.escopos, h.criado_em, h.criado_em)
    RETURNING id INTO v_c;
    INSERT INTO core.consulta_mensagem (conversa_id, papel, conteudo, criado_em)
    VALUES (v_c, 'usuario', h.pergunta, h.criado_em);
    INSERT INTO core.consulta_mensagem (conversa_id, papel, conteudo, modo, fontes_json, criado_em)
    VALUES (v_c, 'assistente', h.resposta_texto, h.modo, h.fontes_json, h.criado_em + interval '1 millisecond');
  END LOOP;
END
$migrar$;

DO $grants$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'core.consulta_projeto_salvar(uuid, text, text, text)', 'core.consulta_projeto_apagar(uuid)',
    'core.consulta_conversa_criar(text, uuid, text[])', 'core.consulta_conversa_atualizar(uuid, jsonb)',
    'core.consulta_conversa_apagar(uuid)', 'core.consulta_mensagem_registrar(uuid, text, text, text, jsonb)',
    'core.consulta_anexo_registrar(uuid, uuid, uuid, text, text, bigint, text, text, bytea, integer)',
    'core.consulta_anexo_vincular(uuid, uuid, uuid[])', 'core.consulta_anexo_apagar(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_api', f);
  END LOOP;
END
$grants$;

-- ---------------------------------------------------------------------------------------------------------------------
-- B) Grupos de Captação do CRM30
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE crm.grupo (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome          text NOT NULL CHECK (length(btrim(nome)) BETWEEN 2 AND 80),
  descricao     text CHECK (descricao IS NULL OR length(descricao) <= 500),
  origem_tipo   text NOT NULL DEFAULT 'audiencia_publica'
                CHECK (origem_tipo IN ('audiencia_publica', 'evento', 'campanha', 'territorio', 'manual', 'outro')),
  data_evento   date,
  cor_token     text NOT NULL DEFAULT 'primaria' CHECK (cor_token ~ '^[a-z][a-z0-9_-]{1,23}$'),
  criado_por    uuid NOT NULL REFERENCES core.usuario (id),
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  arquivado_em  timestamptz
);
CREATE UNIQUE INDEX grupo_nome_ativo_idx ON crm.grupo (lower(btrim(nome))) WHERE arquivado_em IS NULL;

CREATE TABLE crm.grupo_membro (
  grupo_id       uuid NOT NULL REFERENCES crm.grupo (id) ON DELETE CASCADE,
  pessoa_id      uuid NOT NULL REFERENCES crm.pessoa (id) ON DELETE CASCADE,
  origem_nota    text CHECK (origem_nota IS NULL OR length(origem_nota) <= 200),
  adicionado_por uuid NOT NULL REFERENCES core.usuario (id),
  adicionado_em  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (grupo_id, pessoa_id)
);
CREATE INDEX grupo_membro_pessoa_idx ON crm.grupo_membro (pessoa_id);

ALTER TABLE crm.grupo ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.grupo FORCE ROW LEVEL SECURITY;
ALTER TABLE crm.grupo_membro ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.grupo_membro FORCE ROW LEVEL SECURITY;
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY grupo_dono ON crm.grupo TO %I USING (true) WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY grupo_membro_dono ON crm.grupo_membro TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON crm.grupo, crm.grupo_membro FROM PUBLIC;
COMMENT ON TABLE crm.grupo IS
  'Pasta de captação do CRM30 (audiência pública, evento, campanha...). Sem permissão direta: só por funções crm.grupo_*.';

CREATE FUNCTION crm.grupos_listar()
RETURNS TABLE (o_id uuid, o_nome text, o_descricao text, o_origem_tipo text, o_data_evento date, o_cor_token text,
               o_criado_em timestamptz, o_arquivado_em timestamptz, o_total integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM crm._exigir_leitura();
  RETURN QUERY
  SELECT g.id, g.nome, g.descricao, g.origem_tipo, g.data_evento, g.cor_token, g.criado_em, g.arquivado_em,
         (SELECT count(*)::integer FROM crm.grupo_membro m WHERE m.grupo_id = g.id)
    FROM crm.grupo g
   ORDER BY (g.arquivado_em IS NOT NULL), g.data_evento DESC NULLS LAST, g.criado_em DESC, g.id;
END
$fn$;

CREATE FUNCTION crm.grupo_salvar(
  p_id uuid, p_nome text, p_descricao text, p_origem_tipo text, p_data_evento date, p_cor text, p_arquivado boolean
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid; v_id uuid := p_id;
BEGIN
  v_ator := crm._exigir_escrita();
  IF v_id IS NULL THEN
    IF (SELECT count(*) FROM crm.grupo WHERE arquivado_em IS NULL) >= 200 THEN
      RAISE EXCEPTION 'Grupos demais' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_grupos_demais';
    END IF;
    INSERT INTO crm.grupo (nome, descricao, origem_tipo, data_evento, cor_token, criado_por)
    VALUES (btrim(p_nome), nullif(btrim(coalesce(p_descricao, '')), ''), coalesce(p_origem_tipo, 'manual'),
            p_data_evento, coalesce(p_cor, 'primaria'), v_ator)
    RETURNING id INTO v_id;
  ELSE
    UPDATE crm.grupo
       SET nome = btrim(p_nome), descricao = nullif(btrim(coalesce(p_descricao, '')), ''),
           origem_tipo = coalesce(p_origem_tipo, origem_tipo), data_evento = p_data_evento,
           cor_token = coalesce(p_cor, cor_token), atualizado_em = now(),
           arquivado_em = CASE WHEN p_arquivado IS NULL THEN arquivado_em
                               WHEN p_arquivado THEN coalesce(arquivado_em, now()) ELSE NULL END
     WHERE id = v_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Grupo não encontrado' USING ERRCODE = 'no_data_found';
    END IF;
  END IF;
  PERFORM auditoria.registrar('crm.grupo_salvar', 'crm.grupo', v_id::text,
    jsonb_build_object('novo', p_id IS NULL, 'origem_tipo', p_origem_tipo, 'arquivado', p_arquivado));
  RETURN v_id;
END
$fn$;

CREATE FUNCTION crm.grupo_apagar(p_id uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_membros integer;
BEGIN
  PERFORM crm._exigir_escrita();
  IF NOT EXISTS (SELECT 1 FROM crm.grupo WHERE id = p_id) THEN
    RAISE EXCEPTION 'Grupo não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT count(*)::integer INTO v_membros FROM crm.grupo_membro WHERE grupo_id = p_id;
  DELETE FROM crm.grupo WHERE id = p_id;  -- os vínculos saem em cascata; as pessoas continuam no CRM30
  PERFORM auditoria.registrar('crm.grupo_apagar', 'crm.grupo', p_id::text, jsonb_build_object('membros', v_membros));
  RETURN v_membros;
END
$fn$;

-- Vínculo em lote, idempotente: quem já está no grupo é ignorado. Devolve só quantos entraram.
CREATE FUNCTION crm.grupo_membros_adicionar(p_grupo uuid, p_pessoas uuid[], p_nota text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid; v_novos integer;
BEGIN
  v_ator := crm._exigir_escrita();
  IF NOT EXISTS (SELECT 1 FROM crm.grupo WHERE id = p_grupo) THEN
    RAISE EXCEPTION 'Grupo não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_pessoas IS NULL OR cardinality(p_pessoas) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Lista de pessoas inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_grupo_lote_invalido';
  END IF;
  INSERT INTO crm.grupo_membro (grupo_id, pessoa_id, origem_nota, adicionado_por)
  SELECT p_grupo, p.id, nullif(btrim(coalesce(p_nota, '')), ''), v_ator
    FROM crm.pessoa p WHERE p.id = ANY (p_pessoas)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_novos = ROW_COUNT;
  UPDATE crm.grupo SET atualizado_em = now() WHERE id = p_grupo;
  PERFORM auditoria.registrar('crm.grupo_adicionar', 'crm.grupo', p_grupo::text,
    jsonb_build_object('pedidos', cardinality(p_pessoas), 'novos', v_novos));
  RETURN v_novos;
END
$fn$;

CREATE FUNCTION crm.grupo_membro_remover(p_grupo uuid, p_pessoa uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM crm._exigir_escrita();
  DELETE FROM crm.grupo_membro WHERE grupo_id = p_grupo AND pessoa_id = p_pessoa;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vínculo não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE crm.grupo SET atualizado_em = now() WHERE id = p_grupo;
  PERFORM auditoria.registrar('crm.grupo_remover', 'crm.grupo', p_grupo::text, '{}'::jsonb);
END
$fn$;

CREATE FUNCTION crm.grupos_da_pessoa(p_pessoa uuid)
RETURNS TABLE (o_id uuid, o_nome text, o_origem_tipo text, o_data_evento date, o_cor_token text, o_arquivado boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM crm._exigir_leitura();
  RETURN QUERY
  SELECT g.id, g.nome, g.origem_tipo, g.data_evento, g.cor_token, g.arquivado_em IS NOT NULL
    FROM crm.grupo_membro m JOIN crm.grupo g ON g.id = m.grupo_id
   WHERE m.pessoa_id = p_pessoa
   ORDER BY (g.arquivado_em IS NOT NULL), g.nome;
END
$fn$;

-- Listagem com filtro de grupo: a mesma ficha e os mesmos filtros de `crm.listar_pessoas`, mais a participação no grupo.
CREATE FUNCTION crm.listar_pessoas_grupo(
  p_grupo uuid, p_telefone_hmac bytea, p_email_hmac bytea, p_termos bytea[], p_categoria text, p_situacao text,
  p_municipio text, p_etiqueta text, p_ordem text, p_limite integer, p_offset integer
) RETURNS TABLE (
  o_id uuid, o_nome_cifrado bytea, o_telefone_cifrado bytea, o_email_cifrado bytea, o_endereco_cifrado bytea,
  o_observacao_cifrada bytea, o_dek_cifrada bytea, o_chave_versao smallint, o_cifra_pendente boolean,
  o_categoria text, o_situacao text, o_municipio_ibge text, o_bairro text, o_origem_principal text,
  o_etiquetas jsonb, o_total_protocolos integer, o_ultima_interacao timestamptz, o_criado_em timestamptz,
  o_total bigint
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_limite integer := least(greatest(coalesce(p_limite, 50), 1), 100);
BEGIN
  PERFORM crm._exigir_leitura();
  IF NOT EXISTS (SELECT 1 FROM crm.grupo WHERE id = p_grupo) THEN
    RAISE EXCEPTION 'Grupo não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN QUERY
  SELECT f.id, f.nome_cifrado, f.telefone_cifrado, f.email_cifrado, f.endereco_cifrado, f.observacao_cifrada,
         f.dek_cifrada, f.chave_versao, f.cifra_pendente, f.categoria, f.situacao, f.municipio_ibge, f.bairro,
         f.origem_principal,
         coalesce((SELECT jsonb_agg(jsonb_build_object('id', e.id, 'nome', e.nome) ORDER BY e.nome_chave)
                     FROM crm.pessoa_etiqueta pe JOIN crm.etiqueta e ON e.id = pe.etiqueta_id
                    WHERE pe.pessoa_id = f.id), '[]'::jsonb),
         f.total_protocolos, f.ultima_interacao, f.criado_em,
         count(*) OVER ()
    FROM crm.pessoa_ficha f
   WHERE EXISTS (SELECT 1 FROM crm.grupo_membro gm WHERE gm.grupo_id = p_grupo AND gm.pessoa_id = f.id)
     AND (p_telefone_hmac IS NULL OR f.telefone_hmac = p_telefone_hmac)
     AND (p_email_hmac IS NULL OR f.email_hmac = p_email_hmac)
     AND (p_termos IS NULL OR cardinality(p_termos) = 0
          OR (SELECT count(*) FROM crm.pessoa_termo_idx x WHERE x.pessoa_id = f.id AND x.termo_idx = ANY (p_termos))
             = cardinality(p_termos))
     AND (p_categoria IS NULL OR f.categoria = p_categoria)
     AND (p_situacao IS NULL OR f.situacao = p_situacao)
     AND (p_municipio IS NULL OR f.municipio_ibge = p_municipio)
     AND (p_etiqueta IS NULL OR EXISTS (SELECT 1 FROM crm.pessoa_etiqueta pe JOIN crm.etiqueta e ON e.id = pe.etiqueta_id
                                         WHERE pe.pessoa_id = f.id AND e.nome_chave = lower(p_etiqueta)))
   ORDER BY CASE WHEN p_ordem = 'protocolos' THEN f.total_protocolos END DESC NULLS LAST,
            f.ultima_interacao DESC, f.id
   LIMIT v_limite OFFSET greatest(coalesce(p_offset, 0), 0);
  PERFORM auditoria.registrar('crm.listar', 'crm.grupo', p_grupo::text,
    jsonb_build_object('filtros', to_jsonb(ARRAY['grupo']), 'limite', v_limite));
END
$fn$;

DO $grants$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'crm.grupos_listar()', 'crm.grupo_salvar(uuid, text, text, text, date, text, boolean)', 'crm.grupo_apagar(uuid)',
    'crm.grupo_membros_adicionar(uuid, uuid[], text)', 'crm.grupo_membro_remover(uuid, uuid)',
    'crm.grupos_da_pessoa(uuid)',
    'crm.listar_pessoas_grupo(uuid, bytea, bytea, bytea[], text, text, text, text, text, integer, integer)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_api', f);
  END LOOP;
END
$grants$;

-- ---------------------------------------------------------------------------------------------------------------------
-- C) Transcrição de áudio sem Groq: Whisper local (open-source no servidor) e Gemini (Google AI Studio)
-- ---------------------------------------------------------------------------------------------------------------------
-- 'groq_whisper' continua aceito só para as transcrições antigas; o código novo não grava mais essa fonte.
DO $fonte$
DECLARE v_nome text;
BEGIN
  SELECT c.conname INTO v_nome FROM pg_constraint c
   WHERE c.conrelid = 'atendimento.conversa_anexo'::regclass AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%transcricao_fonte = ANY%' AND pg_get_constraintdef(c.oid) NOT LIKE '%transcricao_status%';
  IF v_nome IS NULL THEN
    RAISE EXCEPTION 'CHECK da fonte de transcrição não encontrado';
  END IF;
  EXECUTE format('ALTER TABLE atendimento.conversa_anexo DROP CONSTRAINT %I', v_nome);
  ALTER TABLE atendimento.conversa_anexo ADD CONSTRAINT conversa_anexo_transcricao_fonte_check
    CHECK (transcricao_fonte IN ('groq_whisper', 'openai_whisper', 'whisper_local', 'gemini', 'manual', 'simulador'));
END
$fonte$;
