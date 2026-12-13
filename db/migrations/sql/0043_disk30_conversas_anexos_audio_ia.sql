-- 0043 (PR #63): Disk30 Conversas (WhatsApp oficial, gateway QR e simulador), anexos, transcrição de áudio e leitura da IA.
--
-- Decisões (ADR 0015 atualizado, ADR 0005 e ADR 0016):
--  1. Três tabelas em `atendimento`: conversa, conversa_mensagem e conversa_anexo. Telefone/wa_id, conteúdo, nome, transcrição e
--     leitura da IA ficam SÓ cifrados (AES-256-GCM, DEK embrulhada em RSA-OAEP-256, como no ADR 0005). O índice cego
--     `contato_hmac` é o MESMO HMAC do telefone do CRM30 (`crm.pessoa.telefone_hmac`), então o vínculo com a pessoa é por igualdade.
--  2. FORCE ROW LEVEL SECURITY sem política para papel de aplicação e sem GRANT de tabela: o `app_api` só alcança os dados por
--     funções `SECURITY DEFINER` (search_path fixo), que abrem com o portão do Disk30 (`app.area_disk30()` para ler,
--     `chefia` ou `app.escreve_disk30()` para escrever) e gravam em `auditoria.registrar()` só ids, canal e contagens.
--     `app_worker`, `app_notificador`, `app_intake` e `app_auditor` não têm acesso.
--  3. Entrada de webhook (Meta oficial e gateway QR) roda SEM usuário na transação; o canal `simulador` exige usuário com poder
--     de escrita no Disk30. A API só liga o simulador fora de produção; o banco só impede que ele seja usado sem sessão.
--  4. Anti-flood no banco (vale entre réplicas): só se responde a quem já escreveu (atendimento 1:1 reativo, zero disparo em
--     massa), no máximo 5 respostas por minuto na conversa, 60 por hora por pessoa e 120 por hora no gateway QR inteiro.
--  5. AAD da mensagem = só o id da mensagem + nome da coluna (a API pode gerar o id antes de saber qual conversa existe).
--  6. Encaminhar: `equipe.mensagem` aceita `ref_tipo = 'conversa'`, visível só a quem tem acesso ao Disk30, nas duas pontas.

-- =====================================================================================================================
-- A) Tabelas
-- =====================================================================================================================

CREATE TABLE atendimento.conversa (
  id                      uuid PRIMARY KEY,
  canal                   text NOT NULL CHECK (canal IN ('whatsapp_oficial', 'gateway_qr', 'simulador')),
  contato_hmac            bytea NOT NULL CHECK (octet_length(contato_hmac) = 32),
  contato_cifrado         bytea NOT NULL CHECK (crm._blob_ok(contato_cifrado)),
  nome_contato_cifrado    bytea CHECK (crm._blob_ok(nome_contato_cifrado)),
  dek_cifrada             bytea NOT NULL CHECK (octet_length(dek_cifrada) > 0),
  chave_versao            integer NOT NULL CHECK (chave_versao > 0),
  pessoa_id               uuid REFERENCES crm.pessoa (id),
  demanda_id              uuid REFERENCES atendimento.demanda (id),
  responsavel_id          uuid REFERENCES core.usuario (id),
  status                  text NOT NULL DEFAULT 'aberta'
                          CHECK (status IN ('aberta', 'em_atendimento', 'aguardando_cidadao', 'encerrada')),
  nao_lidas               integer NOT NULL DEFAULT 0 CHECK (nao_lidas >= 0),
  ultima_mensagem_em      timestamptz NOT NULL DEFAULT now(),
  leitura_ia_cifrada      bytea CHECK (crm._blob_ok(leitura_ia_cifrada)),
  leitura_ia_modo         text CHECK (leitura_ia_modo IN ('local', 'byok')),
  leitura_ia_atualizada_em timestamptz,
  criado_em               timestamptz NOT NULL DEFAULT now(),
  atualizado_em           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversa_leitura_ia_coerente CHECK (
    (leitura_ia_cifrada IS NULL) = (leitura_ia_atualizada_em IS NULL)
    AND (leitura_ia_cifrada IS NULL) = (leitura_ia_modo IS NULL))
);
-- Uma conversa por contato e canal: nova mensagem reabre a conversa, não cria outra.
CREATE UNIQUE INDEX conversa_canal_contato_uq ON atendimento.conversa (canal, contato_hmac);
-- Um protocolo para no máximo uma conversa (vínculo 1:1).
CREATE UNIQUE INDEX conversa_demanda_uq ON atendimento.conversa (demanda_id) WHERE demanda_id IS NOT NULL;
CREATE INDEX conversa_fila_idx ON atendimento.conversa (status, ultima_mensagem_em DESC);
CREATE INDEX conversa_responsavel_idx ON atendimento.conversa (responsavel_id, ultima_mensagem_em DESC)
  WHERE responsavel_id IS NOT NULL;
CREATE INDEX conversa_pessoa_idx ON atendimento.conversa (pessoa_id) WHERE pessoa_id IS NOT NULL;

CREATE TABLE atendimento.conversa_mensagem (
  id               uuid PRIMARY KEY,
  conversa_id      uuid NOT NULL REFERENCES atendimento.conversa (id) ON DELETE CASCADE,
  direcao          text NOT NULL CHECK (direcao IN ('entrada', 'saida', 'nota_interna')),
  origem           text NOT NULL CHECK (origem IN ('cidadao', 'equipe', 'simulador')),
  autor_id         uuid REFERENCES core.usuario (id),
  conteudo_cifrado bytea CHECK (crm._blob_ok(conteudo_cifrado)),
  dek_cifrada      bytea NOT NULL CHECK (octet_length(dek_cifrada) > 0),
  chave_versao     integer NOT NULL CHECK (chave_versao > 0),
  assinada         boolean NOT NULL DEFAULT false,
  gerada_com_ia    boolean NOT NULL DEFAULT false,
  wa_message_id    text UNIQUE CHECK (wa_message_id IS NULL OR char_length(wa_message_id) BETWEEN 1 AND 200),
  status_entrega   text CHECK (status_entrega IN ('pendente', 'enviada', 'entregue', 'lida', 'falha')),
  criado_em        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversa_mensagem_direcao_origem CHECK (
    (direcao = 'entrada' AND origem IN ('cidadao', 'simulador') AND autor_id IS NULL
       AND NOT assinada AND NOT gerada_com_ia AND status_entrega IS NULL)
    OR (direcao = 'saida' AND origem = 'equipe' AND autor_id IS NOT NULL AND status_entrega IS NOT NULL)
    OR (direcao = 'nota_interna' AND origem = 'equipe' AND autor_id IS NOT NULL AND NOT assinada
        AND status_entrega IS NULL AND wa_message_id IS NULL AND conteudo_cifrado IS NOT NULL)),
  -- Mensagem só com anexo (entrada ou saída) pode ficar sem texto; a nota interna sempre tem texto.
  CONSTRAINT conversa_mensagem_sem_texto CHECK (conteudo_cifrado IS NOT NULL OR direcao <> 'nota_interna')
);
CREATE INDEX conversa_mensagem_conversa_idx ON atendimento.conversa_mensagem (conversa_id, criado_em DESC, id DESC);
CREATE INDEX conversa_mensagem_fluxo_idx ON atendimento.conversa_mensagem (conversa_id, direcao, criado_em);
CREATE INDEX conversa_mensagem_autor_idx ON atendimento.conversa_mensagem (autor_id, criado_em) WHERE direcao = 'saida';

CREATE TABLE atendimento.conversa_anexo (
  id                  uuid PRIMARY KEY,
  mensagem_id         uuid NOT NULL REFERENCES atendimento.conversa_mensagem (id) ON DELETE CASCADE,
  conversa_id         uuid NOT NULL REFERENCES atendimento.conversa (id) ON DELETE CASCADE,
  -- Objeto no storage já cifrado e sem vírus (ADR 0006): id do objeto, DEK embrulhada e SHA-256 do conteúdo.
  arquivo_id          uuid UNIQUE,
  dek_cifrada         bytea CHECK (dek_cifrada IS NULL OR octet_length(dek_cifrada) > 0),
  chave_versao        integer CHECK (chave_versao IS NULL OR chave_versao > 0),
  sha256              bytea CHECK (sha256 IS NULL OR octet_length(sha256) = 32),
  tipo_midia          text NOT NULL CHECK (tipo_midia IN ('imagem', 'documento', 'audio')),
  mime_type           text NOT NULL,
  nome_arquivo_seguro text NOT NULL CHECK (char_length(nome_arquivo_seguro) BETWEEN 1 AND 120
                         AND btrim(nome_arquivo_seguro) <> ''
                         AND nome_arquivo_seguro !~ '[\\/\x01-\x1F\x7F]'),
  tamanho_bytes       bigint NOT NULL CHECK (tamanho_bytes > 0),
  duracao_segundos    integer CHECK (duracao_segundos IS NULL OR duracao_segundos BETWEEN 1 AND 3600),
  transcricao_cifrada bytea CHECK (crm._blob_ok(transcricao_cifrada)),
  transcricao_status  text NOT NULL DEFAULT 'nao_aplicavel'
                      CHECK (transcricao_status IN ('nao_aplicavel', 'pendente', 'pronta', 'indisponivel')),
  transcricao_fonte   text CHECK (transcricao_fonte IN ('groq_whisper', 'openai_whisper', 'manual', 'simulador')),
  criado_em           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversa_anexo_arquivo_coerente CHECK (
    (arquivo_id IS NULL) = (dek_cifrada IS NULL) AND (arquivo_id IS NULL) = (chave_versao IS NULL)
    AND (arquivo_id IS NULL) = (sha256 IS NULL)),
  CONSTRAINT conversa_anexo_mime_tipo CHECK (
    (tipo_midia = 'imagem' AND mime_type IN ('image/png', 'image/jpeg', 'image/webp') AND tamanho_bytes <= 10485760)
    OR (tipo_midia = 'documento' AND mime_type = 'application/pdf' AND tamanho_bytes <= 10485760)
    OR (tipo_midia = 'audio' AND mime_type IN ('audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/webm')
        AND tamanho_bytes <= 16777216)),
  CONSTRAINT conversa_anexo_transcricao_coerente CHECK (
    (tipo_midia = 'audio') = (transcricao_status <> 'nao_aplicavel')
    AND (transcricao_status = 'pronta') = (transcricao_cifrada IS NOT NULL)
    AND (transcricao_status = 'pronta') = (transcricao_fonte IS NOT NULL)
    AND (tipo_midia = 'audio' OR duracao_segundos IS NULL))
);
CREATE INDEX conversa_anexo_mensagem_idx ON atendimento.conversa_anexo (mensagem_id);
CREATE INDEX conversa_anexo_conversa_idx ON atendimento.conversa_anexo (conversa_id);

COMMENT ON TABLE atendimento.conversa IS
  'Conversa 1:1 por contato e canal. Telefone, nome e leitura da IA só cifrados (ADR 0005); só por funções do banco.';
COMMENT ON COLUMN atendimento.conversa.contato_hmac IS
  'HMAC-SHA-256 do telefone normalizado ("telefone|+55..."), o mesmo de crm.pessoa.telefone_hmac: o vínculo é por igualdade.';
COMMENT ON TABLE atendimento.conversa_mensagem IS
  'Mensagem do cidadão, resposta da equipe ou nota interna. AAD da cifra: id da mensagem + coluna. Nota interna nunca sai pelo canal.';
COMMENT ON TABLE atendimento.conversa_anexo IS
  'Imagem, PDF ou áudio da conversa. O objeto mora no storage cifrado e passa pelo antivírus (ADR 0006); aqui só metadados.';

ALTER TABLE atendimento.conversa ENABLE ROW LEVEL SECURITY;
ALTER TABLE atendimento.conversa FORCE ROW LEVEL SECURITY;
ALTER TABLE atendimento.conversa_mensagem ENABLE ROW LEVEL SECURITY;
ALTER TABLE atendimento.conversa_mensagem FORCE ROW LEVEL SECURITY;
ALTER TABLE atendimento.conversa_anexo ENABLE ROW LEVEL SECURITY;
ALTER TABLE atendimento.conversa_anexo FORCE ROW LEVEL SECURITY;
-- Só o dono (que executa as funções SECURITY DEFINER) tem política; nenhum papel de aplicação alcança as linhas.
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY conversa_dono ON atendimento.conversa TO %I USING (true) WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY conversa_mensagem_dono ON atendimento.conversa_mensagem TO %I USING (true) WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY conversa_anexo_dono ON atendimento.conversa_anexo TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON atendimento.conversa, atendimento.conversa_mensagem, atendimento.conversa_anexo FROM PUBLIC;

-- =====================================================================================================================
-- B) Portões
-- =====================================================================================================================

CREATE FUNCTION atendimento._conversa_exigir_leitura() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := app.usuario_atual();
BEGIN
  IF v_ator IS NULL OR NOT (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.area_disk30()) THEN
    RAISE EXCEPTION 'Sem permissão para as conversas do Disk30' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_ator;
END
$fn$;

CREATE FUNCTION atendimento._conversa_exigir_escrita() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := app.usuario_atual();
BEGIN
  IF v_ator IS NULL OR NOT (app.tem_papel('chefia') OR app.escreve_disk30()) THEN
    RAISE EXCEPTION 'Sem permissão para atender conversas do Disk30' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_ator;
END
$fn$;

-- Quem tem acesso ao Disk30, por usuário (a regra de app.area_disk30(), mas para outro usuário).
CREATE FUNCTION atendimento._usuario_no_disk30(p_usuario uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce((
    SELECT u.ativo AND (app.usuario_tem_papel(p_usuario, 'chefia') OR app.usuario_tem_papel(p_usuario, 'deputado')
             OR EXISTS (SELECT 1 FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                         WHERE m.usuario_id = p_usuario AND m.ativo AND a.codigo IN ('atendimento', 'articulacao')))
      FROM core.usuario u WHERE u.id = p_usuario), false)
$fn$;

-- =====================================================================================================================
-- C) Entrada (webhook sem usuário, ou simulador com usuário)
-- =====================================================================================================================

CREATE FUNCTION atendimento.conversa_receber(
  p_conversa_id uuid, p_canal text, p_contato_hmac bytea, p_contato_cifrado bytea, p_nome_cifrado bytea,
  p_dek_cifrada bytea, p_chave_versao integer,
  p_mensagem_id uuid, p_wa_message_id text, p_conteudo_cifrado bytea, p_msg_dek_cifrada bytea, p_msg_chave_versao integer
) RETURNS TABLE (o_conversa_id uuid, o_mensagem_id uuid, o_conversa_criada boolean, o_duplicada boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_conversa uuid;
  v_criada boolean := false;
  v_existente uuid;
  v_pessoa uuid;
BEGIN
  IF p_canal IS NULL OR p_canal NOT IN ('whatsapp_oficial', 'gateway_qr', 'simulador') THEN
    RAISE EXCEPTION 'Canal inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_canal_invalido';
  END IF;
  IF p_canal = 'simulador' THEN
    PERFORM atendimento._conversa_exigir_escrita();
  ELSIF v_ator IS NOT NULL THEN
    RAISE EXCEPTION 'Entrada de canal externo não roda com usuário' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_contato_hmac IS NULL OR octet_length(p_contato_hmac) <> 32 OR p_mensagem_id IS NULL OR p_conversa_id IS NULL THEN
    RAISE EXCEPTION 'Entrada inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_entrada_invalida';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('conversa|' || p_canal || '|' || encode(p_contato_hmac, 'hex'), 0));

  -- O provedor reenvia: a mesma mensagem devolve o mesmo resultado, sem gravar de novo.
  IF p_wa_message_id IS NOT NULL THEN
    SELECT m.conversa_id, m.id INTO v_conversa, v_existente FROM atendimento.conversa_mensagem m
     WHERE m.wa_message_id = p_wa_message_id;
    IF v_existente IS NOT NULL THEN
      o_conversa_id := v_conversa; o_mensagem_id := v_existente; o_conversa_criada := false; o_duplicada := true;
      RETURN NEXT;
      RETURN;
    END IF;
  END IF;

  SELECT c.id INTO v_conversa FROM atendimento.conversa c WHERE c.canal = p_canal AND c.contato_hmac = p_contato_hmac;
  IF v_conversa IS NULL THEN
    SELECT p.id INTO v_pessoa FROM crm.pessoa p WHERE p.telefone_hmac = p_contato_hmac;
    INSERT INTO atendimento.conversa (id, canal, contato_hmac, contato_cifrado, nome_contato_cifrado, dek_cifrada,
                                      chave_versao, pessoa_id)
    VALUES (p_conversa_id, p_canal, p_contato_hmac, p_contato_cifrado, p_nome_cifrado, p_dek_cifrada, p_chave_versao,
            v_pessoa)
    RETURNING id INTO v_conversa;
    v_criada := true;
  ELSE
    -- Teto de entrada por conversa e hora: freia quem inunda o gabinete (e o banco).
    IF (SELECT count(*) FROM atendimento.conversa_mensagem m
         WHERE m.conversa_id = v_conversa AND m.direcao = 'entrada' AND m.criado_em > now() - interval '1 hour') >= 120 THEN
      RAISE EXCEPTION 'Muitas mensagens deste contato' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_flood_entrada';
    END IF;
    UPDATE atendimento.conversa c SET pessoa_id = (SELECT p.id FROM crm.pessoa p WHERE p.telefone_hmac = c.contato_hmac)
     WHERE c.id = v_conversa AND c.pessoa_id IS NULL;
  END IF;

  INSERT INTO atendimento.conversa_mensagem (id, conversa_id, direcao, origem, conteudo_cifrado, dek_cifrada,
                                             chave_versao, wa_message_id)
  VALUES (p_mensagem_id, v_conversa, 'entrada', CASE WHEN p_canal = 'simulador' THEN 'simulador' ELSE 'cidadao' END,
          p_conteudo_cifrado, p_msg_dek_cifrada, p_msg_chave_versao, p_wa_message_id);

  UPDATE atendimento.conversa c
     SET nao_lidas = c.nao_lidas + 1, ultima_mensagem_em = now(), atualizado_em = now(),
         status = CASE c.status WHEN 'encerrada' THEN 'aberta' WHEN 'aguardando_cidadao' THEN 'em_atendimento' ELSE c.status END
   WHERE c.id = v_conversa;

  PERFORM auditoria.registrar('conversa.receber', 'atendimento.conversa', v_conversa::text,
    jsonb_build_object('canal', p_canal, 'conversa_criada', v_criada));
  o_conversa_id := v_conversa; o_mensagem_id := p_mensagem_id; o_conversa_criada := v_criada; o_duplicada := false;
  RETURN NEXT;
END
$fn$;

-- =====================================================================================================================
-- D) Leitura
-- =====================================================================================================================

CREATE FUNCTION atendimento.conversa_listar(
  p_aba text, p_status text, p_telefone_hmac bytea, p_termos bytea[], p_limite integer, p_deslocamento integer
) RETURNS TABLE (
  o_id uuid, o_canal text, o_status text, o_nome_cifrado bytea, o_contato_cifrado bytea, o_dek_cifrada bytea,
  o_chave_versao integer, o_pessoa_id uuid, o_demanda_id uuid, o_responsavel_id uuid, o_nao_lidas integer,
  o_ultima_mensagem_em timestamptz, o_total bigint
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := atendimento._conversa_exigir_leitura();
  v_termos bytea[] := coalesce(p_termos, '{}'::bytea[]);
BEGIN
  IF p_aba IS NULL OR p_aba NOT IN ('minhas', 'fila', 'todas')
     OR (p_status IS NOT NULL AND p_status NOT IN ('aberta', 'em_atendimento', 'aguardando_cidadao', 'encerrada'))
     OR coalesce(p_limite, 0) NOT BETWEEN 1 AND 100 OR coalesce(p_deslocamento, 0) < 0
     OR (p_telefone_hmac IS NOT NULL AND octet_length(p_telefone_hmac) <> 32)
     OR cardinality(v_termos) > 12
     OR EXISTS (SELECT 1 FROM unnest(v_termos) t WHERE t IS NULL OR octet_length(t) <> 32) THEN
    RAISE EXCEPTION 'Filtro inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_filtro_invalido';
  END IF;

  PERFORM auditoria.registrar('conversa.listar', 'atendimento.conversa', NULL,
    jsonb_build_object('aba', p_aba, 'status', p_status,
                       'com_busca', p_telefone_hmac IS NOT NULL OR cardinality(v_termos) > 0));
  RETURN QUERY
  SELECT c.id, c.canal, c.status, c.nome_contato_cifrado, c.contato_cifrado, c.dek_cifrada, c.chave_versao, c.pessoa_id,
         c.demanda_id, c.responsavel_id, c.nao_lidas, c.ultima_mensagem_em, count(*) OVER ()
    FROM atendimento.conversa c
   WHERE (p_aba = 'todas'
          OR (p_aba = 'minhas' AND c.responsavel_id = v_ator)
          OR (p_aba = 'fila' AND c.responsavel_id IS NULL AND c.status <> 'encerrada'))
     AND (p_status IS NULL OR c.status = p_status)
     AND (p_telefone_hmac IS NULL OR c.contato_hmac = p_telefone_hmac)
     AND NOT EXISTS (SELECT 1 FROM unnest(v_termos) q
                      WHERE NOT EXISTS (SELECT 1 FROM crm.pessoa_termo_idx t
                                         WHERE t.pessoa_id = c.pessoa_id AND t.termo_idx = q))
   ORDER BY c.ultima_mensagem_em DESC, c.id
   LIMIT p_limite OFFSET coalesce(p_deslocamento, 0);
END
$fn$;

CREATE FUNCTION atendimento.conversa_contadores()
RETURNS TABLE (o_minhas bigint, o_fila bigint, o_todas bigint, o_nao_lidas bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := atendimento._conversa_exigir_leitura();
BEGIN
  RETURN QUERY
  SELECT count(*) FILTER (WHERE c.responsavel_id = v_ator),
         count(*) FILTER (WHERE c.responsavel_id IS NULL AND c.status <> 'encerrada'),
         count(*),
         coalesce(sum(c.nao_lidas) FILTER (WHERE c.responsavel_id = v_ator OR c.responsavel_id IS NULL), 0)::bigint
    FROM atendimento.conversa c;
END
$fn$;

-- Abre a conversa: audita a leitura e, para quem atende, zera as não lidas.
CREATE FUNCTION atendimento.conversa_abrir(p_id uuid)
RETURNS TABLE (
  o_id uuid, o_canal text, o_status text, o_nome_cifrado bytea, o_contato_cifrado bytea, o_dek_cifrada bytea,
  o_chave_versao integer, o_pessoa_id uuid, o_demanda_id uuid, o_protocolo text, o_responsavel_id uuid,
  o_nao_lidas integer, o_ultima_mensagem_em timestamptz, o_leitura_ia_cifrada bytea, o_leitura_ia_modo text,
  o_leitura_ia_atualizada_em timestamptz, o_pode_escrever boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_pode boolean;
BEGIN
  PERFORM atendimento._conversa_exigir_leitura();
  IF NOT EXISTS (SELECT 1 FROM atendimento.conversa c WHERE c.id = p_id) THEN
    RAISE EXCEPTION 'Conversa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  v_pode := app.tem_papel('chefia') OR app.escreve_disk30();
  IF v_pode THEN
    UPDATE atendimento.conversa SET nao_lidas = 0 WHERE id = p_id AND nao_lidas <> 0;
  END IF;
  PERFORM auditoria.registrar('conversa.ver', 'atendimento.conversa', p_id::text, '{}'::jsonb);
  RETURN QUERY
  SELECT c.id, c.canal, c.status, c.nome_contato_cifrado, c.contato_cifrado, c.dek_cifrada, c.chave_versao, c.pessoa_id,
         c.demanda_id, d.protocolo, c.responsavel_id, c.nao_lidas, c.ultima_mensagem_em, c.leitura_ia_cifrada,
         c.leitura_ia_modo, c.leitura_ia_atualizada_em, v_pode
    FROM atendimento.conversa c LEFT JOIN atendimento.demanda d ON d.id = c.demanda_id
   WHERE c.id = p_id;
END
$fn$;

CREATE FUNCTION atendimento.conversa_mensagens(p_id uuid, p_antes timestamptz, p_limite integer)
RETURNS TABLE (
  o_id uuid, o_direcao text, o_origem text, o_autor_id uuid, o_conteudo_cifrado bytea, o_dek_cifrada bytea,
  o_chave_versao integer, o_assinada boolean, o_gerada_com_ia boolean, o_status_entrega text, o_criado_em timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM atendimento._conversa_exigir_leitura();
  IF coalesce(p_limite, 0) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Limite inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_filtro_invalido';
  END IF;
  RETURN QUERY
  SELECT m.id, m.direcao, m.origem, m.autor_id, m.conteudo_cifrado, m.dek_cifrada, m.chave_versao, m.assinada,
         m.gerada_com_ia, m.status_entrega, m.criado_em
    FROM atendimento.conversa_mensagem m
   WHERE m.conversa_id = p_id AND (p_antes IS NULL OR m.criado_em < p_antes)
   ORDER BY m.criado_em DESC, m.id DESC
   LIMIT p_limite;
END
$fn$;

CREATE FUNCTION atendimento.conversa_anexos(p_id uuid)
RETURNS TABLE (
  o_id uuid, o_mensagem_id uuid, o_tipo_midia text, o_mime_type text, o_nome text, o_tamanho_bytes bigint,
  o_duracao_segundos integer, o_transcricao_status text, o_transcricao_fonte text, o_transcricao_cifrada bytea,
  o_msg_dek_cifrada bytea, o_msg_chave_versao integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM atendimento._conversa_exigir_leitura();
  RETURN QUERY
  SELECT a.id, a.mensagem_id, a.tipo_midia, a.mime_type, a.nome_arquivo_seguro, a.tamanho_bytes, a.duracao_segundos,
         a.transcricao_status, a.transcricao_fonte, a.transcricao_cifrada, m.dek_cifrada, m.chave_versao
    FROM atendimento.conversa_anexo a JOIN atendimento.conversa_mensagem m ON m.id = a.mensagem_id
   WHERE a.conversa_id = p_id
   ORDER BY a.criado_em, a.id;
END
$fn$;

-- =====================================================================================================================
-- E) Resposta, nota interna e entrega
-- =====================================================================================================================

CREATE FUNCTION atendimento.conversa_enviar(
  p_id uuid, p_mensagem_id uuid, p_direcao text, p_conteudo_cifrado bytea, p_dek_cifrada bytea, p_chave_versao integer,
  p_assinada boolean, p_gerada_com_ia boolean
) RETURNS TABLE (o_mensagem_id uuid, o_canal text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := atendimento._conversa_exigir_escrita();
  v_conversa atendimento.conversa;
BEGIN
  IF p_direcao IS NULL OR p_direcao NOT IN ('saida', 'nota_interna') OR p_mensagem_id IS NULL THEN
    RAISE EXCEPTION 'Mensagem inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_mensagem_invalida';
  END IF;
  SELECT * INTO v_conversa FROM atendimento.conversa c WHERE c.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;

  IF p_direcao = 'saida' THEN
    IF v_conversa.status = 'encerrada' THEN
      RAISE EXCEPTION 'Conversa encerrada' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_encerrada';
    END IF;
    -- Atendimento 1:1 reativo: só se responde a quem já escreveu.
    IF NOT EXISTS (SELECT 1 FROM atendimento.conversa_mensagem m WHERE m.conversa_id = p_id AND m.direcao = 'entrada') THEN
      RAISE EXCEPTION 'Só se responde a quem escreveu primeiro' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_sem_entrada';
    END IF;
    IF (SELECT count(*) FROM atendimento.conversa_mensagem m
         WHERE m.conversa_id = p_id AND m.direcao = 'saida' AND m.criado_em > now() - interval '1 minute') >= 5
       OR (SELECT count(*) FROM atendimento.conversa_mensagem m
            WHERE m.autor_id = v_ator AND m.direcao = 'saida' AND m.criado_em > now() - interval '1 hour') >= 60
       OR (v_conversa.canal = 'gateway_qr' AND (SELECT count(*) FROM atendimento.conversa_mensagem m
            JOIN atendimento.conversa c ON c.id = m.conversa_id
            WHERE c.canal = 'gateway_qr' AND m.direcao = 'saida' AND m.criado_em > now() - interval '1 hour') >= 120) THEN
      RAISE EXCEPTION 'Muitas respostas em pouco tempo' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_flood_saida';
    END IF;
  END IF;

  INSERT INTO atendimento.conversa_mensagem (id, conversa_id, direcao, origem, autor_id, conteudo_cifrado, dek_cifrada,
                                             chave_versao, assinada, gerada_com_ia, status_entrega)
  VALUES (p_mensagem_id, p_id, p_direcao, 'equipe', v_ator, p_conteudo_cifrado, p_dek_cifrada, p_chave_versao,
          coalesce(p_assinada, false), coalesce(p_gerada_com_ia, false),
          CASE WHEN p_direcao = 'saida' THEN 'pendente' END);

  UPDATE atendimento.conversa c
     SET ultima_mensagem_em = now(), atualizado_em = now(),
         status = CASE WHEN p_direcao = 'saida' AND c.status IN ('aberta', 'em_atendimento') THEN 'aguardando_cidadao'
                       ELSE c.status END
   WHERE c.id = p_id;
  PERFORM auditoria.registrar(CASE p_direcao WHEN 'saida' THEN 'conversa.responder' ELSE 'conversa.nota' END,
    'atendimento.conversa', p_id::text,
    jsonb_build_object('mensagem_id', p_mensagem_id, 'assinada', coalesce(p_assinada, false),
                       'gerada_com_ia', coalesce(p_gerada_com_ia, false)));
  o_mensagem_id := p_mensagem_id; o_canal := v_conversa.canal;
  RETURN NEXT;
END
$fn$;

-- Atualiza a entrega de uma resposta. Com usuário: quem atende (a API acabou de enviar). Sem usuário: o webhook de status
-- do provedor (só canais externos). Só avança: pendente, enviada, entregue, lida; falha só sai de pendente ou enviada.
CREATE FUNCTION atendimento.conversa_atualizar_entrega(p_mensagem uuid, p_wa_message_id text, p_status text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_m atendimento.conversa_mensagem;
  v_canal text;
  v_ordem constant text[] := ARRAY['pendente', 'enviada', 'entregue', 'lida'];
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('enviada', 'entregue', 'lida', 'falha') OR (p_mensagem IS NULL AND p_wa_message_id IS NULL) THEN
    RAISE EXCEPTION 'Atualização inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_entrega_invalida';
  END IF;
  IF v_ator IS NOT NULL THEN
    PERFORM atendimento._conversa_exigir_escrita();
  END IF;
  SELECT m.* INTO v_m FROM atendimento.conversa_mensagem m
   WHERE m.direcao = 'saida' AND ((p_mensagem IS NOT NULL AND m.id = p_mensagem)
                                  OR (p_mensagem IS NULL AND m.wa_message_id = p_wa_message_id))
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  SELECT c.canal INTO v_canal FROM atendimento.conversa c WHERE c.id = v_m.conversa_id;
  IF v_ator IS NULL AND v_canal = 'simulador' THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_wa_message_id IS NOT NULL AND v_m.wa_message_id IS NULL THEN
    UPDATE atendimento.conversa_mensagem SET wa_message_id = p_wa_message_id WHERE id = v_m.id;
  END IF;
  IF (p_status = 'falha' AND v_m.status_entrega IN ('pendente', 'enviada'))
     OR (p_status <> 'falha' AND v_m.status_entrega <> 'falha'
         AND array_position(v_ordem, p_status) > array_position(v_ordem, v_m.status_entrega)) THEN
    UPDATE atendimento.conversa_mensagem SET status_entrega = p_status WHERE id = v_m.id;
    RETURN true;
  END IF;
  RETURN false;
END
$fn$;

-- =====================================================================================================================
-- F) Responsável, status e vínculo com o protocolo
-- =====================================================================================================================

CREATE FUNCTION atendimento.conversa_atribuir(p_id uuid, p_responsavel uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_antes uuid;
BEGIN
  PERFORM atendimento._conversa_exigir_escrita();
  SELECT c.responsavel_id INTO v_antes FROM atendimento.conversa c WHERE c.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_responsavel IS NOT NULL AND NOT atendimento._usuario_no_disk30(p_responsavel) THEN
    RAISE EXCEPTION 'Responsável sem acesso ao Disk30' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_responsavel_invalido';
  END IF;
  UPDATE atendimento.conversa c
     SET responsavel_id = p_responsavel, atualizado_em = now(),
         status = CASE WHEN p_responsavel IS NOT NULL AND c.status = 'aberta' THEN 'em_atendimento'
                       WHEN p_responsavel IS NULL AND c.status = 'em_atendimento' THEN 'aberta'
                       ELSE c.status END
   WHERE c.id = p_id;
  PERFORM auditoria.registrar('conversa.atribuir', 'atendimento.conversa', p_id::text,
    jsonb_build_object('de', v_antes, 'para', p_responsavel));
END
$fn$;

CREATE FUNCTION atendimento.conversa_definir_status(p_id uuid, p_status text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_antes text;
BEGIN
  PERFORM atendimento._conversa_exigir_escrita();
  IF p_status IS NULL OR p_status NOT IN ('aberta', 'em_atendimento', 'aguardando_cidadao', 'encerrada') THEN
    RAISE EXCEPTION 'Status inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_status_invalido';
  END IF;
  SELECT c.status INTO v_antes FROM atendimento.conversa c WHERE c.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE atendimento.conversa SET status = p_status, atualizado_em = now() WHERE id = p_id;
  PERFORM auditoria.registrar('conversa.status', 'atendimento.conversa', p_id::text,
    jsonb_build_object('de', v_antes, 'para', p_status));
END
$fn$;

CREATE FUNCTION atendimento.conversa_vincular_demanda(p_id uuid, p_demanda uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_atual uuid; v_pessoa uuid;
BEGIN
  PERFORM atendimento._conversa_exigir_escrita();
  SELECT c.demanda_id INTO v_atual FROM atendimento.conversa c WHERE c.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_atual IS NOT NULL THEN
    RAISE EXCEPTION 'Conversa já tem protocolo' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_ja_vinculada';
  END IF;
  SELECT d.pessoa_id INTO v_pessoa FROM atendimento.demanda d WHERE d.id = p_demanda;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Protocolo não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE atendimento.conversa c
     SET demanda_id = p_demanda, pessoa_id = coalesce(c.pessoa_id, v_pessoa), atualizado_em = now()
   WHERE c.id = p_id;
  PERFORM auditoria.registrar('conversa.vincular', 'atendimento.conversa', p_id::text,
    jsonb_build_object('demanda_id', p_demanda));
END
$fn$;

-- =====================================================================================================================
-- G) Anexos, transcrição e leitura da IA
-- =====================================================================================================================

-- A API já validou o tipo pelos magic bytes, passou o antivírus e gravou o objeto cifrado no storage.
-- Com usuário: anexo de resposta (saída ou nota). Sem usuário: anexo de uma mensagem de ENTRADA do provedor.
CREATE FUNCTION atendimento.conversa_anexo_registrar(
  p_id uuid, p_mensagem uuid, p_tipo_midia text, p_mime_type text, p_nome text, p_tamanho bigint, p_duracao integer,
  p_arquivo uuid, p_dek_cifrada bytea, p_chave_versao integer, p_sha256 bytea
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_m atendimento.conversa_mensagem;
  v_canal text;
BEGIN
  SELECT m.* INTO v_m FROM atendimento.conversa_mensagem m WHERE m.id = p_mensagem;
  IF NOT FOUND OR p_id IS NULL OR p_arquivo IS NULL THEN
    RAISE EXCEPTION 'Mensagem não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT c.canal INTO v_canal FROM atendimento.conversa c WHERE c.id = v_m.conversa_id;
  IF v_ator IS NULL THEN
    IF v_m.direcao <> 'entrada' OR v_canal = 'simulador' THEN
      RAISE EXCEPTION 'Sem permissão' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    PERFORM atendimento._conversa_exigir_escrita();
    IF v_m.direcao = 'entrada' AND v_canal <> 'simulador' THEN
      RAISE EXCEPTION 'Anexo de entrada vem do provedor' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF (SELECT count(*) FROM atendimento.conversa_anexo a WHERE a.mensagem_id = p_mensagem) >= 5 THEN
    RAISE EXCEPTION 'Anexos demais na mensagem' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_anexos_demais';
  END IF;
  INSERT INTO atendimento.conversa_anexo (id, mensagem_id, conversa_id, arquivo_id, dek_cifrada, chave_versao, sha256,
                                          tipo_midia, mime_type, nome_arquivo_seguro, tamanho_bytes, duracao_segundos,
                                          transcricao_status)
  VALUES (p_id, p_mensagem, v_m.conversa_id, p_arquivo, p_dek_cifrada, p_chave_versao, p_sha256, p_tipo_midia,
          p_mime_type, p_nome, p_tamanho, p_duracao, CASE WHEN p_tipo_midia = 'audio' THEN 'pendente' ELSE 'nao_aplicavel' END);
  PERFORM auditoria.registrar('conversa.anexo', 'atendimento.conversa', v_m.conversa_id::text,
    jsonb_build_object('anexo_id', p_id, 'tipo', p_tipo_midia, 'tamanho_bytes', p_tamanho));
  RETURN p_id;
END
$fn$;

CREATE FUNCTION atendimento.conversa_anexo_ler(p_anexo uuid)
RETURNS TABLE (
  o_id uuid, o_conversa_id uuid, o_arquivo_id uuid, o_dek_cifrada bytea, o_chave_versao integer, o_sha256 bytea,
  o_tipo_midia text, o_mime_type text, o_nome text, o_tamanho_bytes bigint
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM atendimento._conversa_exigir_leitura();
  IF NOT EXISTS (SELECT 1 FROM atendimento.conversa_anexo a WHERE a.id = p_anexo) THEN
    RAISE EXCEPTION 'Anexo não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar('conversa.anexo_ver', 'atendimento.conversa_anexo', p_anexo::text, '{}'::jsonb);
  RETURN QUERY
  SELECT a.id, a.conversa_id, a.arquivo_id, a.dek_cifrada, a.chave_versao, a.sha256, a.tipo_midia, a.mime_type,
         a.nome_arquivo_seguro, a.tamanho_bytes
    FROM atendimento.conversa_anexo a WHERE a.id = p_anexo;
END
$fn$;

-- p_status 'pronta' leva texto cifrado e fonte; 'pendente' e 'indisponivel' limpam os dois.
CREATE FUNCTION atendimento.conversa_transcricao_gravar(p_anexo uuid, p_cifrada bytea, p_status text, p_fonte text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_conversa uuid;
BEGIN
  PERFORM atendimento._conversa_exigir_escrita();
  IF p_status IS NULL OR p_status NOT IN ('pendente', 'pronta', 'indisponivel')
     OR (p_status = 'pronta' AND (p_cifrada IS NULL OR p_fonte IS NULL))
     OR (p_status <> 'pronta' AND (p_cifrada IS NOT NULL OR p_fonte IS NOT NULL)) THEN
    RAISE EXCEPTION 'Transcrição inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_transcricao_invalida';
  END IF;
  SELECT a.conversa_id INTO v_conversa FROM atendimento.conversa_anexo a WHERE a.id = p_anexo AND a.tipo_midia = 'audio' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Áudio não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE atendimento.conversa_anexo
     SET transcricao_cifrada = p_cifrada, transcricao_status = p_status, transcricao_fonte = p_fonte
   WHERE id = p_anexo;
  PERFORM auditoria.registrar('conversa.transcricao', 'atendimento.conversa', v_conversa::text,
    jsonb_build_object('anexo_id', p_anexo, 'status', p_status, 'fonte', p_fonte));
END
$fn$;

CREATE FUNCTION atendimento.conversa_leitura_ia_gravar(p_id uuid, p_cifrada bytea, p_modo text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM atendimento._conversa_exigir_escrita();
  IF p_cifrada IS NULL OR p_modo IS NULL OR p_modo NOT IN ('local', 'byok') THEN
    RAISE EXCEPTION 'Leitura inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_leitura_ia_invalida';
  END IF;
  UPDATE atendimento.conversa
     SET leitura_ia_cifrada = p_cifrada, leitura_ia_modo = p_modo, leitura_ia_atualizada_em = now()
   WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar('conversa.leitura_ia', 'atendimento.conversa', p_id::text, jsonb_build_object('modo', p_modo));
END
$fn$;

-- =====================================================================================================================
-- H) Privilégios das funções (só o app_api)
-- =====================================================================================================================

REVOKE ALL ON FUNCTION
  atendimento._conversa_exigir_leitura(), atendimento._conversa_exigir_escrita(), atendimento._usuario_no_disk30(uuid),
  atendimento.conversa_receber(uuid, text, bytea, bytea, bytea, bytea, integer, uuid, text, bytea, bytea, integer),
  atendimento.conversa_listar(text, text, bytea, bytea[], integer, integer), atendimento.conversa_contadores(),
  atendimento.conversa_abrir(uuid), atendimento.conversa_mensagens(uuid, timestamptz, integer),
  atendimento.conversa_anexos(uuid),
  atendimento.conversa_enviar(uuid, uuid, text, bytea, bytea, integer, boolean, boolean),
  atendimento.conversa_atualizar_entrega(uuid, text, text), atendimento.conversa_atribuir(uuid, uuid),
  atendimento.conversa_definir_status(uuid, text), atendimento.conversa_vincular_demanda(uuid, uuid),
  atendimento.conversa_anexo_registrar(uuid, uuid, text, text, text, bigint, integer, uuid, bytea, integer, bytea),
  atendimento.conversa_anexo_ler(uuid), atendimento.conversa_transcricao_gravar(uuid, bytea, text, text),
  atendimento.conversa_leitura_ia_gravar(uuid, bytea, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  atendimento.conversa_receber(uuid, text, bytea, bytea, bytea, bytea, integer, uuid, text, bytea, bytea, integer),
  atendimento.conversa_listar(text, text, bytea, bytea[], integer, integer), atendimento.conversa_contadores(),
  atendimento.conversa_abrir(uuid), atendimento.conversa_mensagens(uuid, timestamptz, integer),
  atendimento.conversa_anexos(uuid),
  atendimento.conversa_enviar(uuid, uuid, text, bytea, bytea, integer, boolean, boolean),
  atendimento.conversa_atualizar_entrega(uuid, text, text), atendimento.conversa_atribuir(uuid, uuid),
  atendimento.conversa_definir_status(uuid, text), atendimento.conversa_vincular_demanda(uuid, uuid),
  atendimento.conversa_anexo_registrar(uuid, uuid, text, text, text, bigint, integer, uuid, bytea, integer, bytea),
  atendimento.conversa_anexo_ler(uuid), atendimento.conversa_transcricao_gravar(uuid, bytea, text, text),
  atendimento.conversa_leitura_ia_gravar(uuid, bytea, text)
  TO app_api;

-- =====================================================================================================================
-- I) Encaminhar: ref_tipo = 'conversa' (só ponteiro; a prévia não leva nome, telefone nem trecho de mensagem)
-- =====================================================================================================================

ALTER TABLE equipe.mensagem DROP CONSTRAINT mensagem_ref_tipo_valido;
ALTER TABLE equipe.mensagem ADD CONSTRAINT mensagem_ref_tipo_valido
  CHECK (ref_tipo IN ('card', 'protocolo', 'cidadao', 'pauta', 'compromisso', 'mural', 'escala', 'conversa'));
COMMENT ON COLUMN equipe.mensagem.ref_id IS
  'Item encaminhado (card, protocolo, cidadão, pauta, compromisso, aviso do mural, regra de escala ou conversa do Disk30). Só o ponteiro: a prévia é resolvida na leitura, sob o acesso de quem lê.';

CREATE OR REPLACE FUNCTION equipe._pode_ver_item(p_usuario uuid, p_tipo text, p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce((
    SELECT u.ativo AND CASE p_tipo
      WHEN 'card' THEN mesa.usuario_ve_card(p_usuario, p_id)
      WHEN 'protocolo' THEN EXISTS (SELECT 1 FROM atendimento.demanda d WHERE d.id = p_id)
        AND (app.usuario_tem_papel(p_usuario, 'chefia') OR app.usuario_tem_papel(p_usuario, 'deputado')
             OR EXISTS (SELECT 1 FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                         WHERE m.usuario_id = p_usuario AND m.ativo AND a.codigo IN ('atendimento', 'articulacao')))
      WHEN 'cidadao' THEN EXISTS (SELECT 1 FROM crm.pessoa c WHERE c.id = p_id)
        AND (app.usuario_tem_papel(p_usuario, 'chefia') OR app.usuario_tem_papel(p_usuario, 'deputado')
             OR EXISTS (SELECT 1 FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                         WHERE m.usuario_id = p_usuario AND m.ativo AND a.codigo IN ('atendimento', 'articulacao')))
      WHEN 'conversa' THEN EXISTS (SELECT 1 FROM atendimento.conversa c WHERE c.id = p_id)
        AND atendimento._usuario_no_disk30(p_usuario)
      WHEN 'pauta' THEN EXISTS (SELECT 1 FROM social.pauta_radar r WHERE r.id = p_id)
      WHEN 'compromisso' THEN coalesce((SELECT equipe._compromisso_visivel_por(p_usuario, c.id, c.escopo, c.criado_por)
                                          FROM equipe.compromisso c WHERE c.id = p_id), false)
      WHEN 'mural' THEN coalesce((SELECT equipe._mural_visivel_por(p_usuario, a.area_id, a.criado_por)
                                    FROM equipe.mural_aviso a WHERE a.id = p_id), false)
      WHEN 'escala' THEN EXISTS (SELECT 1 FROM equipe.escala_regra e WHERE e.id = p_id)  -- a escala é da equipe toda
      ELSE false
    END
      FROM core.usuario u WHERE u.id = p_usuario), false)
$fn$;

CREATE OR REPLACE FUNCTION equipe.encaminhar(p_tipo text, p_id uuid, p_destinatario uuid, p_area uuid, p_comentario text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_texto text := coalesce(btrim(p_comentario), '');
  v_novo uuid;
BEGIN
  PERFORM equipe.exigir_observador();
  IF p_tipo IS NULL OR p_tipo NOT IN ('card', 'protocolo', 'cidadao', 'pauta', 'compromisso', 'mural', 'escala', 'conversa')
     OR p_id IS NULL OR (p_destinatario IS NOT NULL AND p_area IS NOT NULL)
     OR char_length(v_texto) > 500 OR v_texto ~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]' THEN
    RAISE EXCEPTION 'Encaminhamento inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'encaminhar_invalido';
  END IF;
  IF NOT equipe._pode_ver_item(v_ator, p_tipo, p_id)
     OR (p_tipo = 'escala' AND NOT EXISTS (SELECT 1 FROM equipe.escala_regra e WHERE e.id = p_id AND e.ativa)) THEN
    RAISE EXCEPTION 'Item não encontrado' USING ERRCODE = 'no_data_found';  -- regra encerrada não se encaminha
  END IF;

  IF p_destinatario IS NOT NULL THEN
    IF p_destinatario = v_ator OR NOT equipe.usuario_ativo(p_destinatario) THEN
      RAISE EXCEPTION 'Destinatário inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'mensagem_sem_autoenvio';
    END IF;
    IF NOT equipe._pode_ver_item(p_destinatario, p_tipo, p_id) THEN
      RAISE EXCEPTION 'O destinatário não tem acesso a este item' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'encaminhar_destinatario_sem_acesso';
    END IF;
  ELSE
    IF p_area IS NOT NULL AND NOT equipe.pode_ver_mensagem(v_ator, v_ator, NULL, p_area) THEN
      RAISE EXCEPTION 'Sem acesso à área' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- Canal (área ou mural): TODA pessoa que veria a mensagem precisa ver o item.
    IF EXISTS (SELECT 1 FROM core.usuario v
                WHERE v.ativo AND NOT equipe.gestao_conta_de_servico(v.email)
                  AND equipe.pode_ver_mensagem(v.id, v_ator, NULL, p_area)
                  AND NOT equipe._pode_ver_item(v.id, p_tipo, p_id)) THEN
      RAISE EXCEPTION 'Há quem veja este canal sem acesso ao item' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'encaminhar_canal_sem_acesso';
    END IF;
  END IF;

  INSERT INTO equipe.mensagem (autor_id, destinatario_id, area_id, texto, ref_tipo, ref_id)
  VALUES (v_ator, p_destinatario, p_area, v_texto, p_tipo, p_id)
  RETURNING id INTO v_novo;
  RETURN v_novo;
END
$fn$;

CREATE OR REPLACE FUNCTION equipe.encaminhar_destinatarios(p_tipo text, p_id uuid)
RETURNS TABLE (o_id uuid, o_nome text, o_handle text, o_avatar_versao integer, o_nivel text, o_titulo_cargo text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := app.usuario_atual();
BEGIN
  PERFORM equipe.exigir_observador();
  IF p_tipo IS NULL OR p_tipo NOT IN ('card', 'protocolo', 'cidadao', 'pauta', 'compromisso', 'mural', 'escala', 'conversa')
     OR p_id IS NULL THEN
    RAISE EXCEPTION 'Encaminhamento inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'encaminhar_invalido';
  END IF;
  IF NOT equipe._pode_ver_item(v_ator, p_tipo, p_id)
     OR (p_tipo = 'escala' AND NOT EXISTS (SELECT 1 FROM equipe.escala_regra e WHERE e.id = p_id AND e.ativa)) THEN
    RAISE EXCEPTION 'Item não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN QUERY
  SELECT p.id, p.nome, pf.handle, p.avatar_versao, c.o_nivel, u.titulo_cargo
    FROM core.pessoa p
    JOIN core.usuario u ON u.id = p.id
    LEFT JOIN core.perfil pf ON pf.usuario_id = p.id
    CROSS JOIN LATERAL equipe._cargo(p.id) c
   WHERE u.ativo AND NOT equipe.gestao_conta_de_servico(u.email) AND p.id <> v_ator
     AND equipe._pode_ver_item(p.id, p_tipo, p_id)
   ORDER BY lower(p.nome), p.id;
END
$fn$;

CREATE OR REPLACE FUNCTION equipe.referencias_previas(p_tipos text[], p_ids uuid[])
RETURNS TABLE (o_tipo text, o_id uuid, o_disponivel boolean, o_titulo text, o_subtitulo text, o_status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := app.usuario_atual();
BEGIN
  PERFORM equipe.exigir_observador();
  IF cardinality(p_tipos) IS DISTINCT FROM cardinality(p_ids) OR cardinality(p_ids) > 100 THEN
    RAISE EXCEPTION 'Referências inválidas' USING ERRCODE = 'check_violation', CONSTRAINT = 'encaminhar_invalido';
  END IF;
  RETURN QUERY
  SELECT r.tipo, r.id, ok.v,
         CASE WHEN ok.v THEN CASE r.tipo
           WHEN 'card' THEN (SELECT t.titulo FROM mesa.tarefa t WHERE t.id = r.id)
           WHEN 'protocolo' THEN (SELECT d.protocolo FROM atendimento.demanda d WHERE d.id = r.id)
           WHEN 'cidadao' THEN 'Cidadão do CRM30'
           WHEN 'conversa' THEN 'Conversa do Disk30'
           WHEN 'pauta' THEN (SELECT s.titulo FROM social.pauta_radar s WHERE s.id = r.id)
           WHEN 'compromisso' THEN (SELECT c.titulo FROM equipe.compromisso c WHERE c.id = r.id)
           WHEN 'mural' THEN (SELECT m.titulo FROM equipe.mural_aviso m WHERE m.id = r.id)
           WHEN 'escala' THEN (SELECT 'Escala: ' || equipe._escala_tipo_legivel(e.tipo) FROM equipe.escala_regra e WHERE e.id = r.id)
         END END,
         CASE WHEN ok.v THEN CASE r.tipo
           WHEN 'card' THEN (SELECT a.nome FROM mesa.tarefa t JOIN core.area a ON a.id = t.area_id WHERE t.id = r.id)
           WHEN 'protocolo' THEN (SELECT d.tema FROM atendimento.demanda d WHERE d.id = r.id)
           WHEN 'cidadao' THEN (SELECT c.categoria FROM crm.pessoa c WHERE c.id = r.id)
           WHEN 'conversa' THEN (SELECT CASE c.canal WHEN 'whatsapp_oficial' THEN 'WhatsApp Oficial'
                                                      WHEN 'gateway_qr' THEN 'WhatsApp (Gateway QR)' ELSE 'Simulador' END
                                   FROM atendimento.conversa c WHERE c.id = r.id)
           WHEN 'pauta' THEN (SELECT s.fonte_nome FROM social.pauta_radar s WHERE s.id = r.id)
           WHEN 'compromisso' THEN (SELECT equipe._categoria_legivel(c.categoria) || ' · '
                                           || to_char(c.inicio_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI')
                                      FROM equipe.compromisso c WHERE c.id = r.id)
           WHEN 'mural' THEN (SELECT equipe._categoria_legivel(m.categoria) FROM equipe.mural_aviso m WHERE m.id = r.id)
           WHEN 'escala' THEN (SELECT p.nome || ' · ' || to_char(e.data_inicio, 'DD/MM') || ' a ' || to_char(e.data_fim, 'DD/MM')
                                 FROM equipe.escala_regra e JOIN core.pessoa p ON p.id = e.usuario_id WHERE e.id = r.id)
         END END,
         CASE WHEN ok.v THEN CASE r.tipo
           WHEN 'card' THEN (SELECT t.status FROM mesa.tarefa t WHERE t.id = r.id)
           WHEN 'protocolo' THEN (SELECT d.status_publico FROM atendimento.demanda d WHERE d.id = r.id)
           WHEN 'cidadao' THEN (SELECT c.situacao FROM crm.pessoa c WHERE c.id = r.id)
           WHEN 'conversa' THEN (SELECT c.status FROM atendimento.conversa c WHERE c.id = r.id)
           WHEN 'pauta' THEN (SELECT s.status FROM social.pauta_radar s WHERE s.id = r.id)
           WHEN 'compromisso' THEN (SELECT c.escopo FROM equipe.compromisso c WHERE c.id = r.id)
           WHEN 'mural' THEN (SELECT CASE WHEN m.arquivado_em IS NOT NULL THEN 'arquivado' WHEN m.fixado THEN 'fixado' ELSE 'ativo' END
                                FROM equipe.mural_aviso m WHERE m.id = r.id)
           WHEN 'escala' THEN (SELECT CASE WHEN e.ativa THEN 'ativa' ELSE 'encerrada' END
                                 FROM equipe.escala_regra e WHERE e.id = r.id)
         END END
    FROM unnest(p_tipos, p_ids) AS r(tipo, id)
   CROSS JOIN LATERAL (SELECT equipe._pode_ver_item(v_ator, r.tipo, r.id) AS v) ok;
END
$fn$;
