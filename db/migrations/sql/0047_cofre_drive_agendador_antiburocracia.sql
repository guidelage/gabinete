-- 0047 (PR #66): Cofre de Integrações na UI, documentos do Google Drive no Flow30, Agendador Interno e a camada
-- Anti-Burocracia (Respostas Rápidas do Disk30 e Fontes do Radar editáveis).
--
-- A) COFRE. core.integracao_config: uma linha por chave conhecida (allowlist FECHADA, espelhada em core.cofre_conector e
--    core.cofre_sensivel). O valor SÓ existe cifrado (envelope do ADR 0005: DEK por linha, AES-256-GCM com AAD, DEK
--    embrulhada em RSA-OAEP-256; a API tem a privada, o worker nunca). O app_api NÃO tem permissão direta na tabela:
--    - gestão (listar, gravar, remover): só chefia e deputado, pelas funções core.cofre_*; a auditoria leva só o NOME
--      da chave e do conector, nunca o valor nem a máscara;
--    - runtime (core.cofre_resolver): devolve o texto CIFRADO para a pessoa ativa ou para o caminho de serviço; abrir o
--      envelope exige a chave privada, que só a API tem.
--
-- B) DRIVE. mesa.card_drive_anexo: documento oficial da Pasta Raiz do gabinete vinculado a um card. Só metadado (id do
--    arquivo, nome, tipo, link https do Google); a visibilidade é a do card (RLS do Flow30).
--
-- C) AGENDADOR. core.agendamento_rotina: três rotinas (coleta_redes, radar_rss, automacoes_avaliar), todas PAUSADAS no
--    seed. O relógio é o worker (app_notificador): reserva a rotina vencida com lease (SKIP LOCKED, sem execução dupla) e
--    conclui com status e resumo; quem EXECUTA é a API (que tem as chaves e o motor). A gestão liga, pausa, muda a
--    frequência e dispara "executar agora" (chefia e deputado).
--
-- D) RESPOSTAS RÁPIDAS. atendimento.resposta_rapida: atalhos do Disk30 (digitar "/" no compositor). Lê quem é do Disk30
--    (mais chefia e deputado); gerencia chefia, deputado e coordenação do Disk30.
--
-- E) RADAR. social.fonte_radar: feeds RSS editáveis pela interface (sai do arquivo JSON do coletor). Os perfis
--    monitorados já vivem em social.canal (o mandato) e social.concorrente (0039).

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Cofre de Integrações
-- ---------------------------------------------------------------------------------------------------------------------
-- A lista fechada de chaves: conector e sensibilidade de cada uma. Fora daqui, nada entra no Cofre.
CREATE FUNCTION core.cofre_conector(p_chave text) RETURNS text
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
    WHEN 'ia_consulta_url' THEN 'ia'
    WHEN 'ia_consulta_chave' THEN 'ia'
    WHEN 'ia_consulta_modelo' THEN 'ia'
    WHEN 'openai_api_key' THEN 'ia'
    WHEN 'whisper_local_url' THEN 'ia'
    WHEN 'youtube_api_key' THEN 'redes'
    WHEN 'apify_token' THEN 'redes'
    WHEN 'datajud_api_key' THEN 'apis_publicas'
  END
$fn$;

-- Sensível = nunca volta em claro (a tela só mostra os últimos caracteres). Não sensível (identificador, URL, modelo)
-- volta como máscara legível, para a pessoa conferir o que configurou.
CREATE FUNCTION core.cofre_sensivel(p_chave text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE
    WHEN core.cofre_conector(p_chave) IS NULL THEN NULL
    WHEN p_chave IN ('google_client_id', 'drive_pasta_raiz_id', 'whatsapp_phone_number_id', 'whatsapp_gateway_url',
                     'ia_consulta_url', 'ia_consulta_modelo', 'whisper_local_url') THEN false
    ELSE true
  END
$fn$;

CREATE TABLE core.integracao_config (
  chave          text PRIMARY KEY,
  conector       text NOT NULL,
  sensivel       boolean NOT NULL DEFAULT true,
  valor_cifrado  bytea NOT NULL,
  dek_cifrada    bytea NOT NULL,
  chave_versao   integer NOT NULL,
  mascara        text,
  atualizado_por uuid REFERENCES core.usuario (id),
  atualizado_em  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT integracao_config_chave_conhecida CHECK (coalesce(conector = core.cofre_conector(chave), false)),
  CONSTRAINT integracao_config_sensivel_coerente CHECK (coalesce(sensivel = core.cofre_sensivel(chave), false)),
  CONSTRAINT integracao_config_cifrado CHECK (length(valor_cifrado) >= 30 AND get_byte(valor_cifrado, 0) = 1),
  CONSTRAINT integracao_config_dek_tamanho CHECK (length(dek_cifrada) >= 256),
  CONSTRAINT integracao_config_versao_valida CHECK (chave_versao >= 1),
  CONSTRAINT integracao_config_mascara_valida CHECK (
    mascara IS NULL OR (char_length(mascara) <= 120 AND mascara !~ '[\x01-\x1F\x7F]'))
);
COMMENT ON TABLE core.integracao_config IS
  'Cofre de Integrações (PR #66): chave e configuração de cada conector, SÓ cifradas (envelope do ADR 0005). Sem permissão direta para o app_api: gestão por core.cofre_* (chefia e deputado).';
COMMENT ON COLUMN core.integracao_config.mascara IS
  'Sensível: só os últimos caracteres (ou "••••"). Não sensível: o próprio valor. Nunca o segredo.';

ALTER TABLE core.integracao_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.integracao_config FORCE ROW LEVEL SECURITY;
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY integracao_config_dono ON core.integracao_config TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON core.integracao_config FROM PUBLIC;
-- Nenhuma permissão e nenhuma política para o app_api: só as funções abaixo (SECURITY DEFINER) alcançam a tabela.

CREATE FUNCTION core._cofre_exigir_gestao() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := app.usuario_atual();
BEGIN
  IF v_ator IS NULL OR NOT (app.tem_papel('chefia') OR app.tem_papel('deputado')) THEN
    RAISE EXCEPTION 'Sem permissão para o Cofre de Integrações' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_ator;
END
$fn$;
REVOKE ALL ON FUNCTION core._cofre_exigir_gestao() FROM PUBLIC;

-- Estado de cada chave (sem o valor). Só chefia e deputado.
CREATE FUNCTION core.cofre_listar()
RETURNS TABLE (o_chave text, o_conector text, o_sensivel boolean, o_mascara text, o_atualizado_por uuid,
               o_atualizado_por_nome text, o_atualizado_em timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM core._cofre_exigir_gestao();
  RETURN QUERY
    SELECT c.chave, c.conector, c.sensivel, c.mascara, c.atualizado_por, u.nome, c.atualizado_em
      FROM core.integracao_config c LEFT JOIN core.usuario u ON u.id = c.atualizado_por
     ORDER BY c.conector, c.chave;
END
$fn$;

CREATE FUNCTION core.cofre_gravar(p_chave text, p_valor_cifrado bytea, p_dek_cifrada bytea, p_chave_versao integer,
                                  p_mascara text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid; v_conector text := core.cofre_conector(p_chave); v_existia boolean;
BEGIN
  v_ator := core._cofre_exigir_gestao();
  IF v_conector IS NULL THEN
    RAISE EXCEPTION 'Chave desconhecida' USING ERRCODE = 'check_violation', CONSTRAINT = 'cofre_chave_desconhecida';
  END IF;
  SELECT true INTO v_existia FROM core.integracao_config WHERE chave = p_chave;
  INSERT INTO core.integracao_config (chave, conector, sensivel, valor_cifrado, dek_cifrada, chave_versao, mascara,
                                      atualizado_por, atualizado_em)
  VALUES (p_chave, v_conector, core.cofre_sensivel(p_chave), p_valor_cifrado, p_dek_cifrada, p_chave_versao,
          p_mascara, v_ator, now())
  ON CONFLICT (chave) DO UPDATE SET valor_cifrado = EXCLUDED.valor_cifrado, dek_cifrada = EXCLUDED.dek_cifrada,
         chave_versao = EXCLUDED.chave_versao, mascara = EXCLUDED.mascara, atualizado_por = EXCLUDED.atualizado_por,
         atualizado_em = EXCLUDED.atualizado_em;
  -- Só o NOME da chave e do conector: nunca o valor nem a máscara.
  PERFORM auditoria.registrar('integracoes.cofre_gravar', 'core.integracao_config', p_chave,
    jsonb_build_object('chave', p_chave, 'conector', v_conector,
                       'operacao', CASE WHEN coalesce(v_existia, false) THEN 'substituir' ELSE 'definir' END));
END
$fn$;

CREATE FUNCTION core.cofre_remover(p_chave text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_conector text; v_n integer;
BEGIN
  PERFORM core._cofre_exigir_gestao();
  v_conector := core.cofre_conector(p_chave);
  IF v_conector IS NULL THEN
    RAISE EXCEPTION 'Chave desconhecida' USING ERRCODE = 'check_violation', CONSTRAINT = 'cofre_chave_desconhecida';
  END IF;
  DELETE FROM core.integracao_config WHERE chave = p_chave;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN false;
  END IF;
  PERFORM auditoria.registrar('integracoes.cofre_remover', 'core.integracao_config', p_chave,
    jsonb_build_object('chave', p_chave, 'conector', v_conector));
  RETURN true;
END
$fn$;

-- Resolução em tempo de execução: o texto CIFRADO de todas as chaves, para a pessoa ativa ou para o caminho de serviço
-- (sem sessão). Sem a chave privada (só a API a tem) o envelope não abre. Não audita: é leitura de rotina.
CREATE FUNCTION core.cofre_resolver()
RETURNS TABLE (o_chave text, o_valor_cifrado bytea, o_dek_cifrada bytea, o_chave_versao integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NOT NULL AND NOT equipe.usuario_ativo(app.usuario_atual()) THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT c.chave, c.valor_cifrado, c.dek_cifrada, c.chave_versao FROM core.integracao_config c;
END
$fn$;

REVOKE ALL ON FUNCTION core.cofre_conector(text), core.cofre_sensivel(text), core.cofre_listar(),
  core.cofre_gravar(text, bytea, bytea, integer, text), core.cofre_remover(text), core.cofre_resolver() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.cofre_conector(text), core.cofre_sensivel(text), core.cofre_listar(),
  core.cofre_gravar(text, bytea, bytea, integer, text), core.cofre_remover(text), core.cofre_resolver() TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- B) Documentos do Google Drive no card
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE mesa.card_drive_anexo (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tarefa_id     uuid NOT NULL REFERENCES mesa.tarefa (id) ON DELETE CASCADE,
  drive_file_id text NOT NULL CHECK (drive_file_id ~ '^[A-Za-z0-9_-]{10,200}$'),
  nome          text NOT NULL CHECK (char_length(nome) BETWEEN 1 AND 200 AND nome ~ '[^[:space:]]' AND nome !~ '[[:cntrl:]]'),
  mime_type     text NOT NULL CHECK (char_length(mime_type) BETWEEN 3 AND 120 AND mime_type ~ '^[A-Za-z0-9][A-Za-z0-9.+/_-]*$'),
  web_view_link text NOT NULL CHECK (
    char_length(web_view_link) <= 2000
    AND web_view_link ~ '^https://(drive|docs)\.google\.com/[^[:space:][:cntrl:]]+$'),
  vinculado_por uuid NOT NULL REFERENCES core.usuario (id),
  vinculado_em  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tarefa_id, drive_file_id)
);
CREATE INDEX card_drive_anexo_idx ON mesa.card_drive_anexo (tarefa_id, vinculado_em, id);
COMMENT ON TABLE mesa.card_drive_anexo IS
  'Documento oficial do Google Drive (Pasta Raiz do gabinete) vinculado ao card: só metadado e link https do Google, sem cópia do arquivo. Até 30 por card. Visibilidade é a do card.';

CREATE FUNCTION mesa.card_drive_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(7003, hashtext(NEW.tarefa_id::text));
  IF (SELECT count(*) FROM mesa.card_drive_anexo d WHERE d.tarefa_id = NEW.tarefa_id) >= 30 THEN
    RAISE EXCEPTION 'Limite de 30 documentos do Drive por card'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'card_drive_teto_por_card';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.card_drive_antes() FROM PUBLIC;
CREATE TRIGGER card_drive_antes_inserir BEFORE INSERT ON mesa.card_drive_anexo
  FOR EACH ROW EXECUTE FUNCTION mesa.card_drive_antes();

-- Auditoria: ids do card e da área. Nunca o nome do documento nem o id do arquivo no Drive.
CREATE FUNCTION mesa.auditar_card_drive() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v mesa.card_drive_anexo;
BEGIN
  IF TG_OP = 'DELETE' THEN v := OLD; ELSE v := NEW; END IF;
  PERFORM auditoria.registrar(
    CASE TG_OP WHEN 'INSERT' THEN 'tarefa.drive_vincular' ELSE 'tarefa.drive_desvincular' END,
    'mesa.card_drive_anexo', v.id::text,
    jsonb_build_object('tarefa_id', v.tarefa_id, 'area_id', mesa.area_da_tarefa(v.tarefa_id)));
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.auditar_card_drive() FROM PUBLIC;
CREATE TRIGGER card_drive_auditar AFTER INSERT OR DELETE ON mesa.card_drive_anexo
  FOR EACH ROW EXECUTE FUNCTION mesa.auditar_card_drive();

ALTER TABLE mesa.card_drive_anexo ENABLE ROW LEVEL SECURITY;
ALTER TABLE mesa.card_drive_anexo FORCE ROW LEVEL SECURITY;
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY card_drive_dono ON mesa.card_drive_anexo TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
CREATE POLICY card_drive_ler ON mesa.card_drive_anexo FOR SELECT TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = card_drive_anexo.tarefa_id));
CREATE POLICY card_drive_inserir ON mesa.card_drive_anexo FOR INSERT TO app_api WITH CHECK (
  vinculado_por = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = card_drive_anexo.tarefa_id AND app.pode_escrever_area(t.area_id)));
CREATE POLICY card_drive_remover ON mesa.card_drive_anexo FOR DELETE TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = card_drive_anexo.tarefa_id AND app.pode_escrever_area(t.area_id)));
REVOKE ALL ON mesa.card_drive_anexo FROM PUBLIC;
GRANT SELECT, DELETE ON mesa.card_drive_anexo TO app_api;
GRANT INSERT (tarefa_id, drive_file_id, nome, mime_type, web_view_link, vinculado_por) ON mesa.card_drive_anexo TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- C) Agendador interno de rotinas
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE core.agendamento_rotina (
  rotina              text PRIMARY KEY CHECK (rotina IN ('coleta_redes', 'radar_rss', 'automacoes_avaliar')),
  ativo               boolean NOT NULL DEFAULT false,
  intervalo_minutos   integer NOT NULL CHECK (intervalo_minutos BETWEEN 15 AND 10080),
  ultima_execucao_em  timestamptz,
  ultimo_status       text CHECK (ultimo_status IS NULL OR ultimo_status IN ('executando', 'ok', 'parcial', 'erro', 'ignorado')),
  ultimo_resumo       text CHECK (ultimo_resumo IS NULL OR (char_length(ultimo_resumo) <= 300 AND ultimo_resumo !~ '[\x01-\x1F\x7F]')),
  proxima_execucao_em timestamptz,
  em_execucao_ate     timestamptz,
  atualizado_por      uuid REFERENCES core.usuario (id),
  atualizado_em       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agendamento_proxima_coerente CHECK (ativo OR proxima_execucao_em IS NULL)
);
COMMENT ON TABLE core.agendamento_rotina IS
  'Agendador interno (PR #66). O worker (app_notificador) reserva a rotina vencida e conclui; a API executa. Nasce PAUSADO: o CI nunca dispara rede.';
-- As três nascem PAUSADAS (ativo = false) para não disparar rede no CI nem num ambiente novo.
INSERT INTO core.agendamento_rotina (rotina, ativo, intervalo_minutos) VALUES
  ('coleta_redes', false, 1440), ('radar_rss', false, 360), ('automacoes_avaliar', false, 60);

ALTER TABLE core.agendamento_rotina ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.agendamento_rotina FORCE ROW LEVEL SECURITY;
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY agendamento_rotina_dono ON core.agendamento_rotina TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON core.agendamento_rotina FROM PUBLIC;

CREATE FUNCTION core.agendamento_listar()
RETURNS TABLE (o_rotina text, o_ativo boolean, o_intervalo_minutos integer, o_ultima_execucao_em timestamptz,
               o_ultimo_status text, o_ultimo_resumo text, o_proxima_execucao_em timestamptz,
               o_em_execucao boolean, o_atualizado_em timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM core._cofre_exigir_gestao();
  RETURN QUERY
    SELECT r.rotina, r.ativo, r.intervalo_minutos, r.ultima_execucao_em, r.ultimo_status, r.ultimo_resumo,
           r.proxima_execucao_em, coalesce(r.em_execucao_ate > now(), false), r.atualizado_em
      FROM core.agendamento_rotina r ORDER BY r.rotina;
END
$fn$;

-- Liga, pausa ou muda a frequência (NULL = não mexe). Ao ligar, ou ao mudar a frequência, a próxima execução é daqui a
-- um intervalo (nunca dispara na hora sem a pessoa pedir "executar agora"). Ao pausar, some a próxima execução.
CREATE FUNCTION core.agendamento_atualizar(p_rotina text, p_ativo boolean, p_intervalo integer) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid; r core.agendamento_rotina; v_ativo boolean; v_intervalo integer;
BEGIN
  v_ator := core._cofre_exigir_gestao();
  SELECT * INTO r FROM core.agendamento_rotina WHERE rotina = p_rotina FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rotina não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  v_ativo := coalesce(p_ativo, r.ativo);
  v_intervalo := coalesce(p_intervalo, r.intervalo_minutos);
  UPDATE core.agendamento_rotina SET
    ativo = v_ativo,
    intervalo_minutos = v_intervalo,
    proxima_execucao_em = CASE
      WHEN NOT v_ativo THEN NULL
      WHEN NOT r.ativo OR v_intervalo <> r.intervalo_minutos THEN now() + make_interval(mins => v_intervalo)
      ELSE r.proxima_execucao_em END,
    atualizado_por = v_ator, atualizado_em = now()
   WHERE rotina = p_rotina;
  PERFORM auditoria.registrar('agendador.atualizar', 'core.agendamento_rotina', p_rotina,
    jsonb_build_object('rotina', p_rotina, 'ativo', v_ativo, 'intervalo_minutos', v_intervalo));
END
$fn$;

-- O RELÓGIO (só o caminho de serviço, o worker): reserva as rotinas vencidas, com lease de 10 minutos. SKIP LOCKED e o
-- lease impedem a execução dupla, mesmo com mais de uma réplica. Se o worker morrer, o lease vence e a rotina volta.
CREATE FUNCTION core.agendamento_reservar() RETURNS SETOF text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE r record;
BEGIN
  IF app.usuario_atual() IS NOT NULL THEN
    RAISE EXCEPTION 'A reserva das rotinas é do worker' USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOR r IN
    SELECT a.rotina FROM core.agendamento_rotina a
     WHERE a.ativo AND a.proxima_execucao_em <= now() AND (a.em_execucao_ate IS NULL OR a.em_execucao_ate < now())
     ORDER BY a.proxima_execucao_em, a.rotina
     FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE core.agendamento_rotina SET em_execucao_ate = now() + interval '10 minutes', ultimo_status = 'executando'
     WHERE rotina = r.rotina;
    RETURN NEXT r.rotina;
  END LOOP;
END
$fn$;

-- "Executar agora" (gestão): reserva a rotina para a API executar na hora. false = já está em execução.
CREATE FUNCTION core.agendamento_reservar_agora(p_rotina text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE r core.agendamento_rotina;
BEGIN
  PERFORM core._cofre_exigir_gestao();
  SELECT * INTO r FROM core.agendamento_rotina WHERE rotina = p_rotina FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rotina não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF r.em_execucao_ate IS NOT NULL AND r.em_execucao_ate > now() THEN
    RETURN false;
  END IF;
  UPDATE core.agendamento_rotina SET em_execucao_ate = now() + interval '10 minutes', ultimo_status = 'executando'
   WHERE rotina = p_rotina;
  RETURN true;
END
$fn$;

-- Conclui a execução (worker ou "executar agora"). Pela pessoa, só chefia e deputado. A próxima execução é um
-- intervalo depois de agora, se a rotina continua ativa.
CREATE FUNCTION core.agendamento_concluir(p_rotina text, p_status text, p_resumo text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NOT NULL THEN
    PERFORM core._cofre_exigir_gestao();
  END IF;
  IF p_status NOT IN ('ok', 'parcial', 'erro', 'ignorado') THEN
    RAISE EXCEPTION 'Status inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'agendamento_status_invalido';
  END IF;
  UPDATE core.agendamento_rotina SET
    ultima_execucao_em = now(), ultimo_status = p_status,
    ultimo_resumo = left(regexp_replace(coalesce(p_resumo, ''), '[\x01-\x1F\x7F]', ' ', 'g'), 300),
    em_execucao_ate = NULL,
    proxima_execucao_em = CASE WHEN ativo THEN now() + make_interval(mins => intervalo_minutos) END
   WHERE rotina = p_rotina;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rotina não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar('agendador.executar', 'core.agendamento_rotina', p_rotina,
    jsonb_build_object('rotina', p_rotina, 'status', p_status,
                       'origem', CASE WHEN app.usuario_atual() IS NULL THEN 'agendador' ELSE 'manual' END));
END
$fn$;

REVOKE ALL ON FUNCTION core.agendamento_listar(), core.agendamento_atualizar(text, boolean, integer),
  core.agendamento_reservar(), core.agendamento_reservar_agora(text), core.agendamento_concluir(text, text, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.agendamento_listar(), core.agendamento_atualizar(text, boolean, integer),
  core.agendamento_reservar_agora(text) TO app_api;
GRANT EXECUTE ON FUNCTION core.agendamento_concluir(text, text, text) TO app_api, app_notificador;
GRANT EXECUTE ON FUNCTION core.agendamento_reservar() TO app_notificador;
GRANT USAGE ON SCHEMA core TO app_notificador;

-- ---------------------------------------------------------------------------------------------------------------------
-- D) Respostas Rápidas do Disk30
-- ---------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION atendimento.resposta_rapida_pode_ler() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT app.area_disk30() OR app.tem_papel('chefia') OR app.tem_papel('deputado') $fn$;

CREATE FUNCTION atendimento.resposta_rapida_pode_gerir() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT app.tem_papel('chefia') OR app.tem_papel('deputado')
      OR app.coordena_area(app.id_area('atendimento')) OR app.coordena_area(app.id_area('articulacao'))
$fn$;
REVOKE ALL ON FUNCTION atendimento.resposta_rapida_pode_ler(), atendimento.resposta_rapida_pode_gerir() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION atendimento.resposta_rapida_pode_ler(), atendimento.resposta_rapida_pode_gerir() TO app_api;

CREATE TABLE atendimento.resposta_rapida (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  atalho        text NOT NULL UNIQUE CHECK (atalho ~ '^[a-z0-9_-]{2,32}$'),
  titulo        text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 1 AND 80 AND titulo !~ '[\x01-\x1F\x7F]'),
  conteudo      text NOT NULL CHECK (char_length(btrim(conteudo)) BETWEEN 1 AND 2000
                                     AND conteudo !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'),
  area_id       uuid REFERENCES core.area (id),
  ativo         boolean NOT NULL DEFAULT true,
  criado_por    uuid NOT NULL REFERENCES core.usuario (id),
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE atendimento.resposta_rapida IS
  'Respostas rápidas do Disk30 (digitar "/" no compositor). Texto institucional da equipe, nunca dado de cidadão. Lê quem é do Disk30; gerencia chefia, deputado e a coordenação.';

CREATE FUNCTION atendimento.resposta_rapida_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(7004, 0);
    IF (SELECT count(*) FROM atendimento.resposta_rapida) >= 200 THEN
      RAISE EXCEPTION 'Limite de 200 respostas rápidas'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'resposta_rapida_teto';
    END IF;
  ELSE
    NEW.atualizado_em := now();
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION atendimento.resposta_rapida_antes() FROM PUBLIC;
CREATE TRIGGER resposta_rapida_antes BEFORE INSERT OR UPDATE ON atendimento.resposta_rapida
  FOR EACH ROW EXECUTE FUNCTION atendimento.resposta_rapida_antes();

-- Auditoria só com o id (o atalho pode ser qualquer palavra, e o texto é da equipe: nenhum dos dois vai à trilha).
CREATE FUNCTION atendimento.auditar_resposta_rapida() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v atendimento.resposta_rapida;
BEGIN
  IF TG_OP = 'DELETE' THEN v := OLD; ELSE v := NEW; END IF;
  PERFORM auditoria.registrar('atendimento.resposta_rapida_' || lower(TG_OP), 'atendimento.resposta_rapida',
                              v.id::text, '{}'::jsonb);
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION atendimento.auditar_resposta_rapida() FROM PUBLIC;
CREATE TRIGGER resposta_rapida_auditar AFTER INSERT OR UPDATE OR DELETE ON atendimento.resposta_rapida
  FOR EACH ROW EXECUTE FUNCTION atendimento.auditar_resposta_rapida();

ALTER TABLE atendimento.resposta_rapida ENABLE ROW LEVEL SECURITY;
ALTER TABLE atendimento.resposta_rapida FORCE ROW LEVEL SECURITY;
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY resposta_rapida_dono ON atendimento.resposta_rapida TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
CREATE POLICY resposta_rapida_ler ON atendimento.resposta_rapida FOR SELECT TO app_api
  USING (atendimento.resposta_rapida_pode_ler() AND (ativo OR atendimento.resposta_rapida_pode_gerir()));
CREATE POLICY resposta_rapida_inserir ON atendimento.resposta_rapida FOR INSERT TO app_api
  WITH CHECK (atendimento.resposta_rapida_pode_gerir() AND criado_por = app.usuario_atual());
CREATE POLICY resposta_rapida_atualizar ON atendimento.resposta_rapida FOR UPDATE TO app_api
  USING (atendimento.resposta_rapida_pode_gerir()) WITH CHECK (atendimento.resposta_rapida_pode_gerir());
CREATE POLICY resposta_rapida_apagar ON atendimento.resposta_rapida FOR DELETE TO app_api
  USING (atendimento.resposta_rapida_pode_gerir());
REVOKE ALL ON atendimento.resposta_rapida FROM PUBLIC;
GRANT SELECT, DELETE ON atendimento.resposta_rapida TO app_api;
GRANT INSERT (atalho, titulo, conteudo, area_id, ativo, criado_por) ON atendimento.resposta_rapida TO app_api;
GRANT UPDATE (atalho, titulo, conteudo, area_id, ativo) ON atendimento.resposta_rapida TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- E) Fontes do Radar (feeds RSS) editáveis pela interface
-- ---------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION social.pode_gerir_fontes() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.coordena_area(app.id_area('comunicacao'))
$fn$;
REVOKE ALL ON FUNCTION social.pode_gerir_fontes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION social.pode_gerir_fontes() TO app_api;

CREATE TABLE social.fonte_radar (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome          text NOT NULL CHECK (char_length(btrim(nome)) BETWEEN 1 AND 120 AND nome !~ '[\x01-\x1F\x7F]'),
  url_rss       text NOT NULL CHECK (
    char_length(url_rss) <= 500 AND url_rss ~ '^https://[^/?#@\\[:space:][:cntrl:]]+([/?#][^[:space:][:cntrl:]]*)?$'),
  categoria     text NOT NULL DEFAULT 'outro' CHECK (categoria IN
                  ('alerj', 'rj_noticias', 'saude', 'seguranca', 'transporte', 'orcamento', 'tendencia', 'outro')),
  ativo         boolean NOT NULL DEFAULT true,
  criado_por    uuid REFERENCES core.usuario (id),
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX fonte_radar_url_idx ON social.fonte_radar (lower(url_rss));
COMMENT ON TABLE social.fonte_radar IS
  'Feeds RSS públicos do Radar (editáveis na interface). Só https. A API ainda confere que o host é PÚBLICO (anti-SSRF) ao salvar e ao buscar.';

INSERT INTO social.fonte_radar (nome, url_rss, categoria) VALUES
  ('G1 Rio de Janeiro', 'https://g1.globo.com/rss/g1/rio-de-janeiro/', 'rj_noticias'),
  ('Agência Brasil', 'https://agenciabrasil.ebc.com.br/rss/ultimasnoticias/feed.xml', 'outro'),
  ('Google Notícias: ALERJ', 'https://news.google.com/rss/search?q=ALERJ+when:3d&hl=pt-BR&gl=BR&ceid=BR:pt-419', 'alerj'),
  ('Google Notícias: Rio de Janeiro',
   'https://news.google.com/rss/search?q=%22Rio+de+Janeiro%22+(sa%C3%BAde+OR+seguran%C3%A7a+OR+transporte+OR+or%C3%A7amento+OR+%22Zona+Oeste%22)+when:2d&hl=pt-BR&gl=BR&ceid=BR:pt-419',
   'rj_noticias'),
  ('Google Trends Brasil', 'https://trends.google.com/trending/rss?geo=BR', 'tendencia');

CREATE FUNCTION social.fonte_radar_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(7005, 0);
    IF (SELECT count(*) FROM social.fonte_radar) >= 60 THEN
      RAISE EXCEPTION 'Limite de 60 fontes do Radar' USING ERRCODE = 'check_violation', CONSTRAINT = 'fonte_radar_teto';
    END IF;
  ELSE
    NEW.atualizado_em := now();
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION social.fonte_radar_antes() FROM PUBLIC;
CREATE TRIGGER fonte_radar_antes BEFORE INSERT OR UPDATE ON social.fonte_radar
  FOR EACH ROW EXECUTE FUNCTION social.fonte_radar_antes();

CREATE FUNCTION social.auditar_fonte_radar() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v social.fonte_radar;
BEGIN
  IF TG_OP = 'DELETE' THEN v := OLD; ELSE v := NEW; END IF;
  PERFORM auditoria.registrar('social.fonte_radar_' || lower(TG_OP), 'social.fonte_radar', v.id::text, '{}'::jsonb);
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION social.auditar_fonte_radar() FROM PUBLIC;
CREATE TRIGGER fonte_radar_auditar AFTER INSERT OR UPDATE OR DELETE ON social.fonte_radar
  FOR EACH ROW EXECUTE FUNCTION social.auditar_fonte_radar();

ALTER TABLE social.fonte_radar ENABLE ROW LEVEL SECURITY;
ALTER TABLE social.fonte_radar FORCE ROW LEVEL SECURITY;
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY fonte_radar_dono ON social.fonte_radar TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
CREATE POLICY fonte_radar_ler ON social.fonte_radar FOR SELECT TO app_api USING (social.pode_ler());
CREATE POLICY fonte_radar_inserir ON social.fonte_radar FOR INSERT TO app_api
  WITH CHECK (social.pode_gerir_fontes() AND criado_por = app.usuario_atual());
CREATE POLICY fonte_radar_atualizar ON social.fonte_radar FOR UPDATE TO app_api
  USING (social.pode_gerir_fontes()) WITH CHECK (social.pode_gerir_fontes());
CREATE POLICY fonte_radar_apagar ON social.fonte_radar FOR DELETE TO app_api USING (social.pode_gerir_fontes());
REVOKE ALL ON social.fonte_radar FROM PUBLIC;
GRANT SELECT, DELETE ON social.fonte_radar TO app_api;
GRANT INSERT (nome, url_rss, categoria, ativo, criado_por) ON social.fonte_radar TO app_api;
GRANT UPDATE (nome, url_rss, categoria, ativo) ON social.fonte_radar TO app_api;

-- Os alvos da coleta (caminho de serviço) passam a levar as fontes do Radar cadastradas na interface. Mesma assinatura,
-- mesmo corpo da 0039, mais a chave `fontes_radar`.
CREATE OR REPLACE FUNCTION social.coleta_alvos() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NOT NULL THEN
    RAISE EXCEPTION 'Os alvos da coleta são caminho de serviço' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN jsonb_build_object(
    'canais', coalesce((SELECT jsonb_agg(jsonb_build_object('rede', c.rede, 'handle', c.handle, 'url', c.url) ORDER BY c.rede)
                          FROM social.canal c WHERE c.ativo AND c.handle IS NOT NULL), '[]'::jsonb),
    'concorrentes', coalesce((SELECT jsonb_agg(jsonb_build_object('rede', k.rede, 'handle', k.handle, 'url', k.url_perfil)
                                               ORDER BY k.rede, lower(k.handle))
                                FROM social.concorrente k WHERE k.ativo), '[]'::jsonb),
    'fontes_radar', coalesce((SELECT jsonb_agg(jsonb_build_object('nome', f.nome, 'url', f.url_rss,
                                                                   'categoria', f.categoria) ORDER BY f.nome)
                                FROM social.fonte_radar f WHERE f.ativo), '[]'::jsonb),
    'transcricoes_prontas', coalesce((SELECT jsonb_agg(v.rede || ':' || v.chave_externa)
                                        FROM (SELECT rede, chave_externa FROM social.video_acervo
                                               WHERE transcricao_status = 'pronta'
                                               ORDER BY atualizado_em DESC LIMIT 5000) v), '[]'::jsonb));
END
$fn$;
