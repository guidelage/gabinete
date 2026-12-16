-- 0051 (Fiscal30 v1): fiscalização parlamentar. Dossiês com evidências rastreáveis, encaminhamentos institucionais
-- (taxonomia já pronta para o futuro Cockpit Executivo por quadrimestre) e documentos da Pasta Raiz do Drive.
--
-- A) Schema `fiscal` (só app_api alcança). Tudo com FORCE ROW LEVEL SECURITY; app_api só lê por GRANT de SELECT e escreve
--    por GRANT de INSERT/UPDATE POR COLUNA, sempre atrás de política. Nada de DELETE em dossiê (arquivar é o caminho).
--    Quem acessa: chefia, deputado e membros da área `fiscalizacao`. Dossiê `reservado` só chefia e deputado (mesmo
--    espírito do card restrito do Flow30). Evidência é snapshot factual: não tem UPDATE.
-- B) Cada escrita deixa rastro em auditoria.evento (só ids, fonte, status e tipo: nunca título, resumo nem dado coletado).
-- C) Cofre de Integrações: nova chave `transparencia_api_key` (Portal da Transparência / CGU), no conector `apis_publicas`.
--
-- Os conectores de fonte pública (BrasilAPI, PNCP, Querido Diário, CGU) vivem na API, com allowlist fixa de hosts. Sinais
-- de atenção (`alertas_json`) são alertas OBJETIVOS para conferência técnica, nunca acusação. Nenhum dado de cidadão ou
-- denunciante entra aqui nem sai daqui para API externa.

CREATE SCHEMA fiscal;
COMMENT ON SCHEMA fiscal IS 'Fiscal30: dossiês de fiscalização, evidências de fontes públicas e encaminhamentos institucionais.';
REVOKE ALL ON SCHEMA fiscal FROM PUBLIC;
GRANT USAGE ON SCHEMA fiscal TO app_api;

-- Quem acessa o módulo (ler e escrever) e quem vê o que é reservado.
CREATE FUNCTION fiscal.pode_acessar() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(app.usuario_atual())
     AND (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('fiscalizacao'))
$fn$;
CREATE FUNCTION fiscal.e_gestor() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(app.usuario_atual()) AND (app.tem_papel('chefia') OR app.tem_papel('deputado'))
$fn$;
REVOKE ALL ON FUNCTION fiscal.pode_acessar(), fiscal.e_gestor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fiscal.pode_acessar(), fiscal.e_gestor() TO app_api;

-- Contador por ano (FISC-2026-0001). Só a função do gatilho mexe nele.
CREATE TABLE fiscal.contador (
  ano    integer PRIMARY KEY CHECK (ano BETWEEN 2020 AND 2100),
  ultimo integer NOT NULL CHECK (ultimo >= 0)
);

CREATE TABLE fiscal.dossie (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo         text NOT NULL UNIQUE CHECK (codigo ~ '^FISC-[0-9]{4}-[0-9]{4,}$'),
  titulo         text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 3 AND 200 AND titulo !~ '[[:cntrl:]]'),
  resumo         text CHECK (resumo IS NULL OR char_length(resumo) <= 4000),
  eixo           text NOT NULL CHECK (eixo IN ('saude', 'seguranca', 'transporte', 'educacao', 'orcamento',
                                               'contratos_os', 'meio_ambiente', 'administracao', 'outros')),
  esfera         text NOT NULL DEFAULT 'estadual' CHECK (esfera IN ('estadual', 'municipal', 'federal')),
  municipio_ibge text CHECK (municipio_ibge IS NULL OR municipio_ibge ~ '^[0-9]{7}$'),
  municipio_nome text CHECK (municipio_nome IS NULL OR char_length(municipio_nome) <= 120),
  orgao_alvo     text CHECK (orgao_alvo IS NULL OR char_length(orgao_alvo) <= 200),
  status         text NOT NULL DEFAULT 'em_apuracao'
                 CHECK (status IN ('em_apuracao', 'diligencia', 'encaminhado', 'concluido', 'arquivado')),
  prioridade     text NOT NULL DEFAULT 'media' CHECK (prioridade IN ('baixa', 'media', 'alta', 'critica')),
  reservado      boolean NOT NULL DEFAULT false,
  tarefa_id      uuid REFERENCES mesa.tarefa (id) ON DELETE SET NULL,
  criado_por     uuid NOT NULL REFERENCES core.usuario (id),
  criado_em      timestamptz NOT NULL DEFAULT now(),
  atualizado_em  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dossie_status_idx ON fiscal.dossie (status, atualizado_em DESC);
CREATE INDEX dossie_eixo_idx ON fiscal.dossie (eixo);
CREATE INDEX dossie_tarefa_idx ON fiscal.dossie (tarefa_id) WHERE tarefa_id IS NOT NULL;
COMMENT ON TABLE fiscal.dossie IS
  'Dossiê de fiscalização. `reservado` = só chefia e deputado veem. Não se apaga: arquivar (status). Sinais automáticos são alertas objetivos, nunca acusação.';

CREATE TABLE fiscal.evidencia (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dossie_id             uuid NOT NULL REFERENCES fiscal.dossie (id) ON DELETE CASCADE,
  fonte                 text NOT NULL CHECK (fonte IN ('brasilapi_cnpj', 'pncp', 'querido_diario', 'cgu_sancoes',
                                                       'drive', 'manual')),
  identificador_externo text CHECK (identificador_externo IS NULL OR char_length(identificador_externo) <= 200),
  titulo                text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 1 AND 300 AND titulo !~ '[[:cntrl:]]'),
  subtitulo             text CHECK (subtitulo IS NULL OR char_length(subtitulo) <= 500),
  url_externa           text CHECK (url_externa IS NULL
                                    OR (char_length(url_externa) <= 2000 AND url_externa ~ '^https://[^[:space:][:cntrl:]]+$')),
  valor_centavos        bigint CHECK (valor_centavos IS NULL OR valor_centavos >= 0),
  data_fato             date,
  alertas_json          jsonb NOT NULL DEFAULT '[]'::jsonb
                        CHECK (jsonb_typeof(alertas_json) = 'array' AND jsonb_array_length(alertas_json) <= 20),
  dados_json            jsonb NOT NULL DEFAULT '{}'::jsonb
                        CHECK (jsonb_typeof(dados_json) = 'object' AND pg_column_size(dados_json) <= 65536),
  coletado_em           timestamptz NOT NULL DEFAULT now(),
  criado_por            uuid NOT NULL REFERENCES core.usuario (id)
);
CREATE INDEX evidencia_dossie_idx ON fiscal.evidencia (dossie_id, coletado_em, id);
COMMENT ON TABLE fiscal.evidencia IS
  'Snapshot factual de fonte pública (ou nota manual) no momento da coleta. Imutável: para corrigir, remova e salve de novo.';

CREATE TABLE fiscal.encaminhamento (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dossie_id       uuid NOT NULL REFERENCES fiscal.dossie (id) ON DELETE CASCADE,
  tipo            text NOT NULL CHECK (tipo IN ('oficio', 'representacao', 'requerimento_informacao', 'diligencia',
                                                'denuncia', 'nota_imprensa', 'judicializacao')),
  destino         text NOT NULL CHECK (destino IN ('mprj', 'tce_rj', 'governo_estado', 'prefeitura', 'alerj_comissao',
                                                   'mpf_tcu', 'imprensa', 'judiciario', 'outro')),
  orgao_detalhe   text CHECK (orgao_detalhe IS NULL OR char_length(orgao_detalhe) <= 200),
  numero_protocolo text CHECK (numero_protocolo IS NULL OR char_length(numero_protocolo) <= 80),
  data_envio      date,
  status          text NOT NULL DEFAULT 'rascunho'
                  CHECK (status IN ('rascunho', 'enviado', 'respondido', 'emplacado', 'arquivado')),
  observacao      text CHECK (observacao IS NULL OR char_length(observacao) <= 2000),
  criado_por      uuid NOT NULL REFERENCES core.usuario (id),
  criado_em       timestamptz NOT NULL DEFAULT now(),
  atualizado_em   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX encaminhamento_dossie_idx ON fiscal.encaminhamento (dossie_id, criado_em, id);
CREATE INDEX encaminhamento_envio_idx ON fiscal.encaminhamento (data_envio) WHERE data_envio IS NOT NULL;
COMMENT ON TABLE fiscal.encaminhamento IS
  'Encaminhamento institucional do dossiê. data_envio + destino + tipo alimentam o Cockpit Executivo por quadrimestre (Q1 jan-abr, Q2 mai-ago, Q3 set-dez).';

CREATE TABLE fiscal.documento_drive (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dossie_id     uuid NOT NULL REFERENCES fiscal.dossie (id) ON DELETE CASCADE,
  drive_file_id text NOT NULL CHECK (drive_file_id ~ '^[A-Za-z0-9_-]{10,200}$'),
  nome          text NOT NULL CHECK (char_length(nome) BETWEEN 1 AND 200 AND nome ~ '[^[:space:]]' AND nome !~ '[[:cntrl:]]'),
  mime_type     text NOT NULL CHECK (char_length(mime_type) BETWEEN 3 AND 120 AND mime_type ~ '^[A-Za-z0-9][A-Za-z0-9.+/_-]*$'),
  web_view_link text NOT NULL CHECK (char_length(web_view_link) <= 2000
                                     AND web_view_link ~ '^https://(drive|docs)\.google\.com/[^[:space:][:cntrl:]]+$'),
  vinculado_por uuid NOT NULL REFERENCES core.usuario (id),
  vinculado_em  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dossie_id, drive_file_id)
);
CREATE INDEX documento_drive_dossie_idx ON fiscal.documento_drive (dossie_id, vinculado_em, id);
COMMENT ON TABLE fiscal.documento_drive IS
  'Documento da Pasta Raiz do Drive vinculado ao dossiê: só metadado e link https do Google (igual ao do card do Flow30).';

-- ---------------------------------------------------------------------------------------------------------------------
-- Gatilhos: código do dossiê, carimbo de atualização, tetos e auditoria
-- ---------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION fiscal.dossie_codigo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ano integer := extract(year FROM now() AT TIME ZONE 'America/Sao_Paulo')::integer; v_n integer;
BEGIN
  INSERT INTO fiscal.contador (ano, ultimo) VALUES (v_ano, 1)
  ON CONFLICT (ano) DO UPDATE SET ultimo = fiscal.contador.ultimo + 1
  RETURNING ultimo INTO v_n;
  NEW.codigo := 'FISC-' || v_ano || '-' || lpad(v_n::text, 4, '0');
  RETURN NEW;
END
$fn$;
CREATE FUNCTION fiscal.carimbar() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$ BEGIN NEW.atualizado_em := clock_timestamp(); RETURN NEW; END $fn$;
CREATE FUNCTION fiscal.teto_por_dossie() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_n integer;
BEGIN
  EXECUTE format('SELECT count(*) FROM fiscal.%I WHERE dossie_id = $1', TG_TABLE_NAME) INTO v_n USING NEW.dossie_id;
  IF v_n >= TG_ARGV[0]::integer THEN
    RAISE EXCEPTION 'Limite de % itens por dossiê atingido', TG_ARGV[0]
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_teto_' || TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END
$fn$;
-- Rastro: só ids, fonte, status e tipo. Nunca título, resumo, observação nem o dado coletado.
CREATE FUNCTION fiscal.auditar() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_op text := lower(TG_OP);
  v_linha jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  v_detalhe jsonb;
BEGIN
  v_detalhe := CASE TG_TABLE_NAME
    WHEN 'dossie' THEN jsonb_build_object('codigo', v_linha ->> 'codigo', 'status', v_linha ->> 'status',
                                          'eixo', v_linha ->> 'eixo', 'reservado', (v_linha ->> 'reservado')::boolean)
    WHEN 'evidencia' THEN jsonb_build_object('dossie_id', v_linha ->> 'dossie_id', 'fonte', v_linha ->> 'fonte')
    WHEN 'encaminhamento' THEN jsonb_build_object('dossie_id', v_linha ->> 'dossie_id', 'tipo', v_linha ->> 'tipo',
                                                  'destino', v_linha ->> 'destino', 'status', v_linha ->> 'status')
    ELSE jsonb_build_object('dossie_id', v_linha ->> 'dossie_id')
  END;
  PERFORM auditoria.registrar('fiscal.' || TG_TABLE_NAME || '_' || v_op, 'fiscal.' || TG_TABLE_NAME,
                              v_linha ->> 'id', v_detalhe);
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION fiscal.dossie_codigo(), fiscal.carimbar(), fiscal.teto_por_dossie(), fiscal.auditar() FROM PUBLIC;

CREATE TRIGGER dossie_codigo BEFORE INSERT ON fiscal.dossie FOR EACH ROW EXECUTE FUNCTION fiscal.dossie_codigo();
CREATE TRIGGER dossie_carimbar BEFORE UPDATE ON fiscal.dossie FOR EACH ROW EXECUTE FUNCTION fiscal.carimbar();
CREATE TRIGGER encaminhamento_carimbar BEFORE UPDATE ON fiscal.encaminhamento FOR EACH ROW EXECUTE FUNCTION fiscal.carimbar();
CREATE TRIGGER evidencia_teto BEFORE INSERT ON fiscal.evidencia
  FOR EACH ROW EXECUTE FUNCTION fiscal.teto_por_dossie(200);
CREATE TRIGGER encaminhamento_teto BEFORE INSERT ON fiscal.encaminhamento
  FOR EACH ROW EXECUTE FUNCTION fiscal.teto_por_dossie(100);
CREATE TRIGGER documento_drive_teto BEFORE INSERT ON fiscal.documento_drive
  FOR EACH ROW EXECUTE FUNCTION fiscal.teto_por_dossie(30);
CREATE TRIGGER dossie_auditar AFTER INSERT OR UPDATE ON fiscal.dossie FOR EACH ROW EXECUTE FUNCTION fiscal.auditar();
CREATE TRIGGER evidencia_auditar AFTER INSERT OR DELETE ON fiscal.evidencia FOR EACH ROW EXECUTE FUNCTION fiscal.auditar();
CREATE TRIGGER encaminhamento_auditar AFTER INSERT OR UPDATE OR DELETE ON fiscal.encaminhamento
  FOR EACH ROW EXECUTE FUNCTION fiscal.auditar();
CREATE TRIGGER documento_drive_auditar AFTER INSERT OR DELETE ON fiscal.documento_drive
  FOR EACH ROW EXECUTE FUNCTION fiscal.auditar();

-- ---------------------------------------------------------------------------------------------------------------------
-- RLS + privilégios
-- ---------------------------------------------------------------------------------------------------------------------
DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contador', 'dossie', 'evidencia', 'encaminhamento', 'documento_drive'] LOOP
    EXECUTE format('ALTER TABLE fiscal.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE fiscal.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON fiscal.%I TO %I USING (true) WITH CHECK (true)', t || '_dono', t, current_user);
    EXECUTE format('REVOKE ALL ON fiscal.%I FROM PUBLIC', t);
  END LOOP;
END
$rls$;

-- Dossiê: reservado só para chefia e deputado. Quem não é gestor nem enxerga nem cria nem marca como reservado.
CREATE POLICY dossie_ler ON fiscal.dossie FOR SELECT TO app_api
  USING (fiscal.pode_acessar() AND (NOT reservado OR fiscal.e_gestor()));
CREATE POLICY dossie_inserir ON fiscal.dossie FOR INSERT TO app_api
  WITH CHECK (fiscal.pode_acessar() AND criado_por = app.usuario_atual() AND (NOT reservado OR fiscal.e_gestor()));
CREATE POLICY dossie_atualizar ON fiscal.dossie FOR UPDATE TO app_api
  USING (fiscal.pode_acessar() AND (NOT reservado OR fiscal.e_gestor()))
  WITH CHECK (fiscal.pode_acessar() AND (NOT reservado OR fiscal.e_gestor()));
GRANT SELECT ON fiscal.dossie TO app_api;
GRANT INSERT (titulo, resumo, eixo, esfera, municipio_ibge, municipio_nome, orgao_alvo, status, prioridade, reservado,
              tarefa_id, criado_por) ON fiscal.dossie TO app_api;
GRANT UPDATE (titulo, resumo, eixo, esfera, municipio_ibge, municipio_nome, orgao_alvo, status, prioridade, reservado,
              tarefa_id) ON fiscal.dossie TO app_api;

-- Filhos: herdam a visibilidade do dossiê (a RLS dele vale dentro do EXISTS).
CREATE POLICY evidencia_ler ON fiscal.evidencia FOR SELECT TO app_api
  USING (EXISTS (SELECT 1 FROM fiscal.dossie d WHERE d.id = dossie_id));
CREATE POLICY evidencia_inserir ON fiscal.evidencia FOR INSERT TO app_api
  WITH CHECK (criado_por = app.usuario_atual() AND EXISTS (SELECT 1 FROM fiscal.dossie d WHERE d.id = dossie_id));
CREATE POLICY evidencia_remover ON fiscal.evidencia FOR DELETE TO app_api
  USING (EXISTS (SELECT 1 FROM fiscal.dossie d WHERE d.id = dossie_id));
GRANT SELECT, DELETE ON fiscal.evidencia TO app_api;
GRANT INSERT (dossie_id, fonte, identificador_externo, titulo, subtitulo, url_externa, valor_centavos, data_fato,
              alertas_json, dados_json, criado_por) ON fiscal.evidencia TO app_api;

CREATE POLICY encaminhamento_ler ON fiscal.encaminhamento FOR SELECT TO app_api
  USING (EXISTS (SELECT 1 FROM fiscal.dossie d WHERE d.id = dossie_id));
CREATE POLICY encaminhamento_inserir ON fiscal.encaminhamento FOR INSERT TO app_api
  WITH CHECK (criado_por = app.usuario_atual() AND EXISTS (SELECT 1 FROM fiscal.dossie d WHERE d.id = dossie_id));
CREATE POLICY encaminhamento_atualizar ON fiscal.encaminhamento FOR UPDATE TO app_api
  USING (EXISTS (SELECT 1 FROM fiscal.dossie d WHERE d.id = dossie_id))
  WITH CHECK (EXISTS (SELECT 1 FROM fiscal.dossie d WHERE d.id = dossie_id));
CREATE POLICY encaminhamento_remover ON fiscal.encaminhamento FOR DELETE TO app_api
  USING (EXISTS (SELECT 1 FROM fiscal.dossie d WHERE d.id = dossie_id));
GRANT SELECT, DELETE ON fiscal.encaminhamento TO app_api;
GRANT INSERT (dossie_id, tipo, destino, orgao_detalhe, numero_protocolo, data_envio, status, observacao, criado_por)
  ON fiscal.encaminhamento TO app_api;
GRANT UPDATE (tipo, destino, orgao_detalhe, numero_protocolo, data_envio, status, observacao)
  ON fiscal.encaminhamento TO app_api;

CREATE POLICY documento_drive_ler ON fiscal.documento_drive FOR SELECT TO app_api
  USING (EXISTS (SELECT 1 FROM fiscal.dossie d WHERE d.id = dossie_id));
CREATE POLICY documento_drive_inserir ON fiscal.documento_drive FOR INSERT TO app_api
  WITH CHECK (vinculado_por = app.usuario_atual() AND EXISTS (SELECT 1 FROM fiscal.dossie d WHERE d.id = dossie_id));
CREATE POLICY documento_drive_remover ON fiscal.documento_drive FOR DELETE TO app_api
  USING (EXISTS (SELECT 1 FROM fiscal.dossie d WHERE d.id = dossie_id));
GRANT SELECT, DELETE ON fiscal.documento_drive TO app_api;
GRANT INSERT (dossie_id, drive_file_id, nome, mime_type, web_view_link, vinculado_por)
  ON fiscal.documento_drive TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- C) Cofre: chave do Portal da Transparência (CGU). Só amplia a allowlist FECHADA; o valor é segredo (sensível).
-- ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION core.cofre_conector(p_chave text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE p_chave
    WHEN 'google_client_id' THEN 'google'
    WHEN 'google_client_secret' THEN 'google'
    WHEN 'drive_pasta_raiz_id' THEN 'google'
    WHEN 'whatsapp_token_acesso' THEN 'whatsapp'
    WHEN 'whatsapp_phone_number_id' THEN 'whatsapp'
    WHEN 'whatsapp_app_secret' THEN 'whatsapp'
    WHEN 'whatsapp_verify_token' THEN 'whatsapp'
    WHEN 'whatsapp_gateway_url' THEN 'whatsapp'
    WHEN 'whatsapp_gateway_token' THEN 'whatsapp'
    WHEN 'whatsapp_webhook_secret' THEN 'whatsapp'
    WHEN 'gemini_api_key' THEN 'ia'
    WHEN 'gemini_modelo' THEN 'ia'
    WHEN 'ia_consulta_url' THEN 'ia'
    WHEN 'ia_consulta_chave' THEN 'ia'
    WHEN 'ia_consulta_modelo' THEN 'ia'
    WHEN 'openai_api_key' THEN 'ia'
    WHEN 'whisper_local_url' THEN 'ia'
    WHEN 'youtube_api_key' THEN 'redes'
    WHEN 'apify_token' THEN 'redes'
    WHEN 'datajud_api_key' THEN 'apis_publicas'
    WHEN 'transparencia_api_key' THEN 'apis_publicas'
  END
$fn$;

-- ---------------------------------------------------------------------------------------------------------------------
-- D) Encaminhar pelo chat da equipe: ref_tipo = 'dossie' (só ponteiro; a prévia é código, título e eixo, resolvida
--    sob o acesso de quem lê). Dossiê reservado só chega a chefia e deputado (nas duas pontas, como o card restrito).
-- ---------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION fiscal._pode_ver_dossie(p_usuario uuid, p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce((
    SELECT equipe.usuario_ativo(p_usuario)
       AND (app.usuario_tem_papel(p_usuario, 'chefia') OR app.usuario_tem_papel(p_usuario, 'deputado')
            OR (NOT d.reservado AND EXISTS (SELECT 1 FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                                             WHERE m.usuario_id = p_usuario AND m.ativo AND a.codigo = 'fiscalizacao')))
      FROM fiscal.dossie d WHERE d.id = p_id), false)
$fn$;
REVOKE ALL ON FUNCTION fiscal._pode_ver_dossie(uuid, uuid) FROM PUBLIC;

ALTER TABLE equipe.mensagem DROP CONSTRAINT mensagem_ref_tipo_valido;
ALTER TABLE equipe.mensagem ADD CONSTRAINT mensagem_ref_tipo_valido
  CHECK (ref_tipo IN ('card', 'protocolo', 'cidadao', 'pauta', 'compromisso', 'mural', 'escala', 'conversa', 'dossie'));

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
      WHEN 'dossie' THEN fiscal._pode_ver_dossie(p_usuario, p_id)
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
  IF p_tipo IS NULL OR p_tipo NOT IN ('card', 'protocolo', 'cidadao', 'pauta', 'compromisso', 'mural', 'escala', 'conversa', 'dossie')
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
  IF p_tipo IS NULL OR p_tipo NOT IN ('card', 'protocolo', 'cidadao', 'pauta', 'compromisso', 'mural', 'escala', 'conversa', 'dossie')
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
           WHEN 'dossie' THEN (SELECT d.codigo || ' · ' || d.titulo FROM fiscal.dossie d WHERE d.id = r.id)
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
           WHEN 'dossie' THEN (SELECT 'Fiscal30 · ' || d.eixo FROM fiscal.dossie d WHERE d.id = r.id)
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
           WHEN 'dossie' THEN (SELECT d.status FROM fiscal.dossie d WHERE d.id = r.id)
         END END
    FROM unnest(p_tipos, p_ids) AS r(tipo, id)
   CROSS JOIN LATERAL (SELECT equipe._pode_ver_item(v_ator, r.tipo, r.id) AS v) ok;
END
$fn$;
