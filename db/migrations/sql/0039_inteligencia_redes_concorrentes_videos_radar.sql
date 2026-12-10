-- Migration 0039: Inteligência de Comunicação e Redes. PR #60.
--
-- 1. Concorrentes monitorados: social.concorrente, social.concorrente_metrica_diaria, social.concorrente_publicacao.
-- 2. Acervo permanente de vídeos e transcrições: social.video_acervo (do canal do mandato OU de um concorrente), com busca
--    de texto integral em português (índice GIN).
-- 3. Radar de pautas do dia: social.pauta_radar (deduplicada por URL; vira card no Flow30 pela API).
-- 4. Log de coleta: social.coleta_execucao (append-only; só contagens e um resumo curto, nunca segredo).
-- 5. Caminho de ingestão automática (coletor diário gratuito): três funções SECURITY DEFINER de SERVIÇO
--    (social.ingerir_coleta, social.coleta_alvos, social.radar_clipping). Valem só SEM sessão de pessoa
--    (app.usuario_atual() IS NULL), são as ÚNICAS que escrevem as tabelas de coleta e só tocam social.*. O token da
--    coleta é conferido pela API (tempo constante); aqui o banco recusa quem tenta chegar com uma sessão.
--
-- 6. Disk30 (Atende30) também para a área Articulação Política. Uma regra só, em três helpers (app.area_disk30,
--    app.escreve_disk30, app.conclui_disk30): membro ativo de atendimento (rótulo "Mobilização") OU de articulacao.
--    As funções do schema atendimento e as 8 políticas RLS passam a usá-los. Não muda: o mascaramento de contato do
--    estagiário (a API e o banco seguem o papel na área), comunicação e demais áreas sem acesso, e a aprovação de
--    resposta (atendimento.pode_aprovar_resposta continua só da chefia, do deputado e do coordenador de Mobilização).
--
-- Regras do banco:
--  - Histórico PERMANENTE: nenhuma tabela nova tem TTL, expurgo ou DELETE (nem GRANT, nem permissão: um gatilho recusa o
--    DELETE até do dono).
--  - Nada é inventado: contadores de concorrente são NULL quando a fonte não informou (NULL = "não coletado", nunca 0).
--  - FORCE ROW LEVEL SECURITY em todas: leitura para todo membro ativo (social.pode_ler), escrita de chefia, deputado e
--    comunicação (social.pode_escrever). A ingestão automática vai pelas funções de serviço, não por política.
--  - Auditoria só com ids (como em social.auditar); a ingestão grava UM evento agregado com contagens.

-- ---------------------------------------------------------------------------------------------------------------------
-- 0. Apoio
-- ---------------------------------------------------------------------------------------------------------------------
-- Histórico permanente: DELETE é recusado até para o dono da tabela.
CREATE FUNCTION social.sem_expurgo() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  RAISE EXCEPTION 'O histórico de social.% é permanente: sem expurgo (% bloqueado)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$fn$;
REVOKE ALL ON FUNCTION social.sem_expurgo() FROM PUBLIC;

CREATE FUNCTION social.somente_insercao() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  RAISE EXCEPTION 'social.% é append-only (% bloqueado)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END
$fn$;
REVOKE ALL ON FUNCTION social.somente_insercao() FROM PUBLIC;

-- Auditoria das tabelas novas: só ids. O caminho de serviço (sem sessão) não audita linha a linha: grava um evento
-- agregado em social.ingerir_coleta().
CREATE FUNCTION social.auditar_inteligencia() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_linha jsonb := to_jsonb(NEW);
BEGIN
  IF app.usuario_atual() IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM auditoria.registrar('social.' || TG_TABLE_NAME || '_' || lower(TG_OP), 'social.' || TG_TABLE_NAME,
                              v_linha ->> 'id', '{}'::jsonb);
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION social.auditar_inteligencia() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Concorrentes
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE social.concorrente (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome             text NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 120),
  partido_ou_cargo text CHECK (partido_ou_cargo IS NULL OR length(btrim(partido_ou_cargo)) BETWEEN 1 AND 120),
  rede             text NOT NULL CHECK (rede IN ('instagram', 'tiktok', 'youtube', 'x')),
  handle           text NOT NULL CHECK (handle ~ '^[A-Za-z0-9_.-]{1,64}$'),
  url_perfil       text CHECK (url_perfil IS NULL OR (url_perfil ~ '^https://[^[:space:]]+$' AND length(url_perfil) <= 300)),
  notas            text CHECK (notas IS NULL OR length(notas) <= 1000),
  ativo            boolean NOT NULL DEFAULT true,
  criado_por       uuid REFERENCES core.usuario (id),
  criado_em        timestamptz NOT NULL DEFAULT now(),
  atualizado_em    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX concorrente_rede_handle_idx ON social.concorrente (rede, lower(handle));
COMMENT ON TABLE social.concorrente IS
  'Perfis públicos monitorados para comparação com o mandato. HISTÓRICO PERMANENTE: desativar (ativo=false) em vez de apagar.';

CREATE TABLE social.concorrente_metrica_diaria (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  concorrente_id      uuid NOT NULL REFERENCES social.concorrente (id),
  data                date NOT NULL,
  seguidores          bigint CHECK (seguidores IS NULL OR seguidores BETWEEN 0 AND 10000000000),
  seguidores_liquidos bigint CHECK (seguidores_liquidos IS NULL OR seguidores_liquidos BETWEEN -10000000000 AND 10000000000),
  visualizacoes       bigint CHECK (visualizacoes IS NULL OR visualizacoes BETWEEN 0 AND 10000000000),
  interacoes          bigint CHECK (interacoes IS NULL OR interacoes BETWEEN 0 AND 10000000000),
  publicacoes_total   bigint CHECK (publicacoes_total IS NULL OR publicacoes_total BETWEEN 0 AND 10000000000),
  fonte_coleta        text NOT NULL CHECK (fonte_coleta IN ('github_actions', 'local_cli', 'manual')),
  atualizado_em       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (concorrente_id, data),
  -- Um snapshot sem nenhum número não diz nada: nada de linha "zerada" inventada.
  CHECK (num_nonnulls(seguidores, seguidores_liquidos, visualizacoes, interacoes, publicacoes_total) >= 1)
);
COMMENT ON TABLE social.concorrente_metrica_diaria IS
  'Um snapshot por concorrente e dia. NULL = a fonte não informou (nunca vira zero). HISTÓRICO PERMANENTE.';

CREATE TABLE social.concorrente_publicacao (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  concorrente_id    uuid NOT NULL REFERENCES social.concorrente (id),
  chave_externa     text NOT NULL CHECK (length(btrim(chave_externa)) BETWEEN 1 AND 300),
  titulo            text NOT NULL CHECK (length(btrim(titulo)) BETWEEN 1 AND 300),
  formato           text NOT NULL DEFAULT 'outro'
                    CHECK (formato IN ('reels', 'carrossel', 'video', 'short', 'post', 'thread', 'outro')),
  publicado_em      timestamptz NOT NULL,
  visualizacoes     bigint CHECK (visualizacoes IS NULL OR visualizacoes BETWEEN 0 AND 10000000000),
  curtidas          bigint CHECK (curtidas IS NULL OR curtidas BETWEEN 0 AND 10000000000),
  comentarios       bigint CHECK (comentarios IS NULL OR comentarios BETWEEN 0 AND 10000000000),
  compartilhamentos bigint CHECK (compartilhamentos IS NULL OR compartilhamentos BETWEEN 0 AND 10000000000),
  url_externa       text CHECK (url_externa IS NULL OR (url_externa ~ '^https://[^[:space:]]+$' AND length(url_externa) <= 500)),
  atualizado_em     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (concorrente_id, chave_externa)
);
CREATE INDEX concorrente_publicacao_data_idx ON social.concorrente_publicacao (concorrente_id, publicado_em DESC);
COMMENT ON TABLE social.concorrente_publicacao IS
  'Publicações públicas dos concorrentes (upsert idempotente por chave_externa). HISTÓRICO PERMANENTE.';

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Acervo permanente de vídeos e transcrições
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE social.video_acervo (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  canal_id           uuid REFERENCES social.canal (id),
  concorrente_id     uuid REFERENCES social.concorrente (id),
  rede               text NOT NULL CHECK (rede IN ('instagram', 'tiktok', 'youtube', 'x')),
  chave_externa      text NOT NULL CHECK (length(btrim(chave_externa)) BETWEEN 1 AND 300),
  titulo             text NOT NULL CHECK (length(btrim(titulo)) BETWEEN 1 AND 300),
  url_externa        text CHECK (url_externa IS NULL OR (url_externa ~ '^https://[^[:space:]]+$' AND length(url_externa) <= 500)),
  publicado_em       timestamptz,
  duracao_segundos   integer CHECK (duracao_segundos IS NULL OR duracao_segundos BETWEEN 0 AND 86400),
  visualizacoes      bigint CHECK (visualizacoes IS NULL OR visualizacoes BETWEEN 0 AND 10000000000),
  curtidas           bigint CHECK (curtidas IS NULL OR curtidas BETWEEN 0 AND 10000000000),
  comentarios        bigint CHECK (comentarios IS NULL OR comentarios BETWEEN 0 AND 10000000000),
  compartilhamentos  bigint CHECK (compartilhamentos IS NULL OR compartilhamentos BETWEEN 0 AND 10000000000),
  transcricao_texto  text CHECK (transcricao_texto IS NULL OR length(transcricao_texto) <= 200000),
  transcricao_idioma text CHECK (transcricao_idioma IS NULL OR transcricao_idioma ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$'),
  transcricao_status text NOT NULL DEFAULT 'pendente' CHECK (transcricao_status IN ('pendente', 'pronta', 'indisponivel')),
  transcricao_fonte  text CHECK (transcricao_fonte IS NULL OR transcricao_fonte IN ('youtube_legenda', 'whisper_local', 'manual')),
  gancho_abertura    text CHECK (gancho_abertura IS NULL OR length(gancho_abertura) <= 1000),
  tema_principal     text CHECK (tema_principal IS NULL OR length(btrim(tema_principal)) BETWEEN 1 AND 120),
  formato_roteiro    text CHECK (formato_roteiro IS NULL OR formato_roteiro IN
                       ('fiscalizacao', 'opiniao', 'explicativo', 'corte_plenario', 'rua', 'outro')),
  notas_roteiro      text CHECK (notas_roteiro IS NULL OR length(notas_roteiro) <= 4000),
  criado_em          timestamptz NOT NULL DEFAULT now(),
  atualizado_em      timestamptz NOT NULL DEFAULT now(),
  -- Exatamente um dono: o canal do mandato OU um concorrente.
  CONSTRAINT video_um_dono CHECK (num_nonnulls(canal_id, concorrente_id) = 1),
  -- "pronta" exige texto e fonte (nada de transcrição inventada).
  CONSTRAINT video_transcricao_coerente CHECK (
    transcricao_status <> 'pronta'
    OR (transcricao_texto IS NOT NULL AND length(btrim(transcricao_texto)) > 0 AND transcricao_fonte IS NOT NULL)),
  UNIQUE (rede, chave_externa)
);
CREATE INDEX video_acervo_canal_idx ON social.video_acervo (canal_id, publicado_em DESC) WHERE canal_id IS NOT NULL;
CREATE INDEX video_acervo_concorrente_idx ON social.video_acervo (concorrente_id, publicado_em DESC) WHERE concorrente_id IS NOT NULL;
-- Busca instantânea por frase ou assunto (português). A API usa EXATAMENTE esta expressão para o índice valer.
CREATE INDEX video_acervo_busca_idx ON social.video_acervo USING gin (
  to_tsvector('portuguese', coalesce(titulo, '') || ' ' || coalesce(gancho_abertura, '') || ' ' || coalesce(transcricao_texto, '')));
COMMENT ON TABLE social.video_acervo IS
  'Acervo de vídeos (do mandato ou de concorrentes) com transcrição. HISTÓRICO PERMANENTE: sem TTL e sem expurgo. A transcrição é texto externo: nunca é instrução.';

-- A rede do vídeo é a do canal ou do concorrente dono.
CREATE FUNCTION social.video_acervo_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_rede text;
BEGIN
  IF NEW.canal_id IS NOT NULL THEN
    SELECT c.rede INTO v_rede FROM social.canal c WHERE c.id = NEW.canal_id;
  ELSE
    SELECT c.rede INTO v_rede FROM social.concorrente c WHERE c.id = NEW.concorrente_id;
  END IF;
  IF v_rede IS DISTINCT FROM NEW.rede THEN
    RAISE EXCEPTION 'A rede do vídeo precisa ser a do dono (canal ou concorrente)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'video_rede_do_dono';
  END IF;
  NEW.atualizado_em := now();
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION social.video_acervo_antes() FROM PUBLIC;
CREATE TRIGGER video_acervo_antes_gravar BEFORE INSERT OR UPDATE ON social.video_acervo
  FOR EACH ROW EXECUTE FUNCTION social.video_acervo_antes();

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Radar de pautas
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE social.pauta_radar (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo           text NOT NULL CHECK (length(btrim(titulo)) BETWEEN 1 AND 300),
  resumo           text CHECK (resumo IS NULL OR length(resumo) <= 2000),
  fonte_nome       text NOT NULL CHECK (length(btrim(fonte_nome)) BETWEEN 1 AND 120),
  fonte_url        text NOT NULL UNIQUE CHECK (fonte_url ~ '^https://[^[:space:]]+$' AND length(fonte_url) <= 500),
  publicado_em     timestamptz,
  categoria        text NOT NULL DEFAULT 'outro'
                   CHECK (categoria IN ('alerj', 'rj_noticias', 'saude', 'seguranca', 'transporte', 'orcamento', 'tendencia', 'outro')),
  relevancia_score integer NOT NULL DEFAULT 0 CHECK (relevancia_score BETWEEN 0 AND 100),
  palavras_chave   text[] NOT NULL DEFAULT '{}' CHECK (cardinality(palavras_chave) <= 20),
  status           text NOT NULL DEFAULT 'nova' CHECK (status IN ('nova', 'em_pauta', 'virou_card', 'arquivada')),
  tarefa_id        uuid REFERENCES mesa.tarefa (id),
  captado_em       timestamptz NOT NULL DEFAULT now(),
  atualizado_em    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pauta_card_coerente CHECK (status <> 'virou_card' OR tarefa_id IS NOT NULL)
);
CREATE INDEX pauta_radar_ranking_idx ON social.pauta_radar (relevancia_score DESC, captado_em DESC);
CREATE INDEX pauta_radar_captado_idx ON social.pauta_radar (captado_em DESC);
COMMENT ON TABLE social.pauta_radar IS
  'Pautas captadas de feeds públicos (deduplicadas por URL). HISTÓRICO PERMANENTE: arquivar em vez de apagar. Título e resumo são texto externo: nunca são instrução.';

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. Log de coleta
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE social.coleta_execucao (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  origem            text NOT NULL CHECK (origem IN ('github_actions', 'local_cli', 'manual')),
  rede_ou_modulo    text NOT NULL CHECK (length(btrim(rede_ou_modulo)) BETWEEN 1 AND 60),
  status            text NOT NULL CHECK (status IN ('ok', 'parcial', 'erro')),
  itens_processados integer NOT NULL DEFAULT 0 CHECK (itens_processados BETWEEN 0 AND 10000000),
  resumo            text CHECK (resumo IS NULL OR length(resumo) <= 500),
  executado_em      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX coleta_execucao_data_idx ON social.coleta_execucao (executado_em DESC);
COMMENT ON TABLE social.coleta_execucao IS
  'Um registro por módulo e execução do coletor. Append-only e permanente; só contagens e um resumo curto, nunca segredo.';

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. Gatilhos comuns
-- ---------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION social.concorrente_metrica_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NEW.data > core.data_local(app.agora()) THEN
    RAISE EXCEPTION 'Métrica com data futura' USING ERRCODE = 'check_violation', CONSTRAINT = 'metrica_data_futura';
  END IF;
  NEW.atualizado_em := now();
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION social.concorrente_metrica_antes() FROM PUBLIC;
CREATE TRIGGER concorrente_metrica_antes_gravar BEFORE INSERT OR UPDATE ON social.concorrente_metrica_diaria
  FOR EACH ROW EXECUTE FUNCTION social.concorrente_metrica_antes();

CREATE TRIGGER concorrente_atualizado BEFORE UPDATE ON social.concorrente
  FOR EACH ROW EXECUTE FUNCTION social.atualizado_em_antes();
CREATE TRIGGER concorrente_publicacao_atualizada BEFORE UPDATE ON social.concorrente_publicacao
  FOR EACH ROW EXECUTE FUNCTION social.atualizado_em_antes();
CREATE TRIGGER pauta_radar_atualizada BEFORE UPDATE ON social.pauta_radar
  FOR EACH ROW EXECUTE FUNCTION social.atualizado_em_antes();

CREATE TRIGGER concorrente_sem_expurgo BEFORE DELETE ON social.concorrente
  FOR EACH ROW EXECUTE FUNCTION social.sem_expurgo();
CREATE TRIGGER concorrente_metrica_sem_expurgo BEFORE DELETE ON social.concorrente_metrica_diaria
  FOR EACH ROW EXECUTE FUNCTION social.sem_expurgo();
CREATE TRIGGER concorrente_publicacao_sem_expurgo BEFORE DELETE ON social.concorrente_publicacao
  FOR EACH ROW EXECUTE FUNCTION social.sem_expurgo();
CREATE TRIGGER video_acervo_sem_expurgo BEFORE DELETE ON social.video_acervo
  FOR EACH ROW EXECUTE FUNCTION social.sem_expurgo();
CREATE TRIGGER pauta_radar_sem_expurgo BEFORE DELETE ON social.pauta_radar
  FOR EACH ROW EXECUTE FUNCTION social.sem_expurgo();
CREATE TRIGGER coleta_execucao_append_only BEFORE UPDATE OR DELETE ON social.coleta_execucao
  FOR EACH ROW EXECUTE FUNCTION social.somente_insercao();

CREATE TRIGGER concorrente_auditar AFTER INSERT OR UPDATE ON social.concorrente
  FOR EACH ROW EXECUTE FUNCTION social.auditar_inteligencia();
CREATE TRIGGER video_acervo_auditar AFTER INSERT OR UPDATE ON social.video_acervo
  FOR EACH ROW EXECUTE FUNCTION social.auditar_inteligencia();
CREATE TRIGGER pauta_radar_auditar AFTER INSERT OR UPDATE ON social.pauta_radar
  FOR EACH ROW EXECUTE FUNCTION social.auditar_inteligencia();

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. RLS e privilégios
-- ---------------------------------------------------------------------------------------------------------------------
DO $bloco$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['concorrente', 'concorrente_metrica_diaria', 'concorrente_publicacao', 'video_acervo',
                           'pauta_radar', 'coleta_execucao'] LOOP
    EXECUTE format('ALTER TABLE social.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE social.%I FORCE ROW LEVEL SECURITY', t);
    -- O dono (app_migrator) segue as próprias funções de serviço: sem esta política o FORCE o deixaria cego.
    EXECUTE format('CREATE POLICY %I ON social.%I TO %I USING (true) WITH CHECK (true)', t || '_dono', t, current_user);
    EXECUTE format('CREATE POLICY %I ON social.%I FOR SELECT TO app_api USING (social.pode_ler())', t || '_ler', t);
    EXECUTE format('REVOKE ALL ON social.%I FROM PUBLIC', t);
    EXECUTE format('GRANT SELECT ON social.%I TO app_api', t);
  END LOOP;
END $bloco$;

-- Concorrente: a equipe de comunicação cadastra e edita (rede e @handle não mudam depois).
CREATE POLICY concorrente_inserir ON social.concorrente FOR INSERT TO app_api
  WITH CHECK (social.pode_escrever() AND criado_por = app.usuario_atual());
CREATE POLICY concorrente_atualizar ON social.concorrente FOR UPDATE TO app_api
  USING (social.pode_escrever()) WITH CHECK (social.pode_escrever());
GRANT INSERT (nome, partido_ou_cargo, rede, handle, url_perfil, notas, criado_por) ON social.concorrente TO app_api;
GRANT UPDATE (nome, partido_ou_cargo, url_perfil, notas, ativo) ON social.concorrente TO app_api;

-- Vídeo: cadastro e correção manual (transcrição, gancho, formato, notas).
CREATE POLICY video_acervo_inserir ON social.video_acervo FOR INSERT TO app_api WITH CHECK (social.pode_escrever());
CREATE POLICY video_acervo_atualizar ON social.video_acervo FOR UPDATE TO app_api
  USING (social.pode_escrever()) WITH CHECK (social.pode_escrever());
GRANT INSERT (canal_id, concorrente_id, rede, chave_externa, titulo, url_externa, publicado_em, duracao_segundos,
              visualizacoes, curtidas, comentarios, compartilhamentos, transcricao_texto, transcricao_idioma,
              transcricao_status, transcricao_fonte, gancho_abertura, tema_principal, formato_roteiro, notas_roteiro)
  ON social.video_acervo TO app_api;
GRANT UPDATE (titulo, url_externa, publicado_em, duracao_segundos, visualizacoes, curtidas, comentarios,
              compartilhamentos, transcricao_texto, transcricao_idioma, transcricao_status, transcricao_fonte,
              gancho_abertura, tema_principal, formato_roteiro, notas_roteiro)
  ON social.video_acervo TO app_api;

-- Pauta: cadastro manual e mudança de status. O card só pode apontar para um card que a pessoa enxerga (RLS do Flow30).
CREATE POLICY pauta_radar_inserir ON social.pauta_radar FOR INSERT TO app_api
  WITH CHECK (social.pode_escrever() AND status = 'nova' AND tarefa_id IS NULL);
CREATE POLICY pauta_radar_atualizar ON social.pauta_radar FOR UPDATE TO app_api
  USING (social.pode_escrever())
  WITH CHECK (social.pode_escrever()
              AND (tarefa_id IS NULL OR EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = tarefa_id)));
GRANT INSERT (titulo, resumo, fonte_nome, fonte_url, publicado_em, categoria, relevancia_score, palavras_chave)
  ON social.pauta_radar TO app_api;
GRANT UPDATE (status, tarefa_id) ON social.pauta_radar TO app_api;

-- Métrica e publicação de concorrente e log de coleta: só pelo caminho de serviço (sem INSERT/UPDATE para o app_api).

-- ---------------------------------------------------------------------------------------------------------------------
-- 7. Funções de serviço da coleta automática (sem sessão de pessoa)
-- ---------------------------------------------------------------------------------------------------------------------
-- Dado de entrada que a API já validou (pydantic) e que o banco valida de novo (CHECKs). Concorrente desconhecido é
-- IGNORADO e contado: o coletor nunca cadastra perfil sozinho.
CREATE FUNCTION social.ingerir_coleta(p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_origem   text := p_payload ->> 'origem';
  v_chave    text;
  v_n_mc int := 0; v_n_pc int := 0; v_n_cm int := 0; v_n_cp int := 0; v_n_vi int := 0; v_n_pa int := 0;
  v_i_mc int := 0; v_i_pc int := 0; v_i_cm int := 0; v_i_cp int := 0; v_i_vi int := 0; v_i_pa int := 0;
  v_novos_vi int := 0; v_novas_pa int := 0;
  v_total    int;
  v_resultado jsonb;
BEGIN
  IF app.usuario_atual() IS NOT NULL THEN
    RAISE EXCEPTION 'A ingestão da coleta é caminho de serviço, não de uma sessão de pessoa'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Payload inválido' USING ERRCODE = 'check_violation';
  END IF;
  IF v_origem IS NULL OR v_origem NOT IN ('github_actions', 'local_cli', 'manual') THEN
    RAISE EXCEPTION 'Origem da coleta inválida' USING ERRCODE = 'check_violation';
  END IF;
  FOREACH v_chave IN ARRAY ARRAY['metricas_canal', 'publicacoes_canal', 'concorrentes_metricas',
                                 'concorrentes_publicacoes', 'videos', 'pautas', 'modulos'] LOOP
    IF p_payload -> v_chave IS NOT NULL AND (jsonb_typeof(p_payload -> v_chave) <> 'array'
                                             OR jsonb_array_length(p_payload -> v_chave) > 2000) THEN
      RAISE EXCEPTION 'Lista % inválida ou acima do limite', v_chave USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  -- 5.1 Métrica diária do canal do mandato (nunca zera o que o CSV já trouxe: greatest/coalesce).
  WITH x AS (
    SELECT DISTINCT ON (c.id, e.data) c.id AS canal_id, e.data, e.seguidores,
           e.seguidores_liquidos, coalesce(e.visualizacoes, 0) AS visualizacoes, coalesce(e.interacoes, 0) AS interacoes
      FROM jsonb_to_recordset(coalesce(p_payload -> 'metricas_canal', '[]')) AS e(
             rede text, data date, seguidores bigint, seguidores_liquidos bigint, visualizacoes bigint, interacoes bigint)
      JOIN social.canal c ON c.rede = e.rede
     ORDER BY c.id, e.data
  ), ins AS (
    INSERT INTO social.metrica_diaria AS m (canal_id, data, seguidores, seguidores_liquidos, visualizacoes, interacoes)
    SELECT canal_id, data, seguidores, seguidores_liquidos, visualizacoes, interacoes FROM x
    ON CONFLICT (canal_id, data) DO UPDATE
       SET seguidores = EXCLUDED.seguidores,
           seguidores_liquidos = coalesce(EXCLUDED.seguidores_liquidos, m.seguidores_liquidos),
           visualizacoes = greatest(m.visualizacoes, EXCLUDED.visualizacoes),
           interacoes = greatest(m.interacoes, EXCLUDED.interacoes)
    RETURNING 1
  ) SELECT count(*) INTO v_n_mc FROM ins;
  v_i_mc := jsonb_array_length(coalesce(p_payload -> 'metricas_canal', '[]')) - v_n_mc;

  -- 5.2 Publicações do canal do mandato (Instagram e X pelo Apify; só contadores públicos).
  WITH x AS (
    SELECT DISTINCT ON (c.id, e.chave_externa) c.id AS canal_id, e.chave_externa, e.titulo, e.formato, e.publicado_em,
           coalesce(e.curtidas, 0) AS curtidas, coalesce(e.comentarios, 0) AS comentarios,
           coalesce(e.compartilhamentos, 0) AS compartilhamentos, e.url_externa
      FROM jsonb_to_recordset(coalesce(p_payload -> 'publicacoes_canal', '[]')) AS e(
             rede text, chave_externa text, titulo text, formato text, publicado_em timestamptz, curtidas bigint,
             comentarios bigint, compartilhamentos bigint, url_externa text)
      JOIN social.canal c ON c.rede = e.rede
     ORDER BY c.id, e.chave_externa
  ), ins AS (
    INSERT INTO social.publicacao AS p (canal_id, chave_externa, titulo, formato, publicado_em, curtidas, comentarios,
                                        compartilhamentos, url_externa)
    SELECT canal_id, chave_externa, titulo, formato, publicado_em, curtidas, comentarios, compartilhamentos, url_externa
      FROM x
    ON CONFLICT (canal_id, chave_externa) WHERE chave_externa IS NOT NULL DO UPDATE
       SET curtidas = greatest(p.curtidas, EXCLUDED.curtidas),
           comentarios = greatest(p.comentarios, EXCLUDED.comentarios),
           compartilhamentos = greatest(p.compartilhamentos, EXCLUDED.compartilhamentos)
    RETURNING 1
  ) SELECT count(*) INTO v_n_pc FROM ins;
  v_i_pc := jsonb_array_length(coalesce(p_payload -> 'publicacoes_canal', '[]')) - v_n_pc;

  -- 5.3 Métrica diária dos concorrentes (NULL = não informado; o que já existe só é completado).
  WITH x AS (
    SELECT DISTINCT ON (c.id, e.data) c.id AS concorrente_id, e.data, e.seguidores, e.seguidores_liquidos,
           e.visualizacoes, e.interacoes, e.publicacoes_total
      FROM jsonb_to_recordset(coalesce(p_payload -> 'concorrentes_metricas', '[]')) AS e(
             rede text, handle text, data date, seguidores bigint, seguidores_liquidos bigint, visualizacoes bigint,
             interacoes bigint, publicacoes_total bigint)
      JOIN social.concorrente c ON c.rede = e.rede AND lower(c.handle) = lower(e.handle) AND c.ativo
     ORDER BY c.id, e.data
  ), ins AS (
    INSERT INTO social.concorrente_metrica_diaria AS m (concorrente_id, data, seguidores, seguidores_liquidos,
                                                        visualizacoes, interacoes, publicacoes_total, fonte_coleta)
    SELECT concorrente_id, data, seguidores, seguidores_liquidos, visualizacoes, interacoes, publicacoes_total, v_origem
      FROM x
    ON CONFLICT (concorrente_id, data) DO UPDATE
       SET seguidores = coalesce(EXCLUDED.seguidores, m.seguidores),
           seguidores_liquidos = coalesce(EXCLUDED.seguidores_liquidos, m.seguidores_liquidos),
           visualizacoes = coalesce(EXCLUDED.visualizacoes, m.visualizacoes),
           interacoes = coalesce(EXCLUDED.interacoes, m.interacoes),
           publicacoes_total = coalesce(EXCLUDED.publicacoes_total, m.publicacoes_total),
           fonte_coleta = EXCLUDED.fonte_coleta
    RETURNING 1
  ) SELECT count(*) INTO v_n_cm FROM ins;
  v_i_cm := jsonb_array_length(coalesce(p_payload -> 'concorrentes_metricas', '[]')) - v_n_cm;

  -- 5.4 Publicações dos concorrentes.
  WITH x AS (
    SELECT DISTINCT ON (c.id, e.chave_externa) c.id AS concorrente_id, e.chave_externa, e.titulo,
           coalesce(e.formato, 'outro') AS formato, e.publicado_em, e.visualizacoes, e.curtidas, e.comentarios,
           e.compartilhamentos, e.url_externa
      FROM jsonb_to_recordset(coalesce(p_payload -> 'concorrentes_publicacoes', '[]')) AS e(
             rede text, handle text, chave_externa text, titulo text, formato text, publicado_em timestamptz,
             visualizacoes bigint, curtidas bigint, comentarios bigint, compartilhamentos bigint, url_externa text)
      JOIN social.concorrente c ON c.rede = e.rede AND lower(c.handle) = lower(e.handle) AND c.ativo
     ORDER BY c.id, e.chave_externa
  ), ins AS (
    INSERT INTO social.concorrente_publicacao AS p (concorrente_id, chave_externa, titulo, formato, publicado_em,
                                                    visualizacoes, curtidas, comentarios, compartilhamentos, url_externa)
    SELECT concorrente_id, chave_externa, titulo, formato, publicado_em, visualizacoes, curtidas, comentarios,
           compartilhamentos, url_externa FROM x
    ON CONFLICT (concorrente_id, chave_externa) DO UPDATE
       SET visualizacoes = coalesce(EXCLUDED.visualizacoes, p.visualizacoes),
           curtidas = coalesce(EXCLUDED.curtidas, p.curtidas),
           comentarios = coalesce(EXCLUDED.comentarios, p.comentarios),
           compartilhamentos = coalesce(EXCLUDED.compartilhamentos, p.compartilhamentos)
    RETURNING 1
  ) SELECT count(*) INTO v_n_cp FROM ins;
  v_i_cp := jsonb_array_length(coalesce(p_payload -> 'concorrentes_publicacoes', '[]')) - v_n_cp;

  -- 5.5 Acervo de vídeos. A edição humana vence a automática: transcrição "manual" nunca é sobrescrita, e gancho, tema,
  -- formato e notas só entram quando estão vazios.
  WITH x AS (
    SELECT DISTINCT ON (e.rede, e.chave_externa) e.rede, e.chave_externa, e.titulo, e.url_externa, e.publicado_em,
           e.duracao_segundos, e.visualizacoes, e.curtidas, e.comentarios, e.compartilhamentos, e.transcricao_texto,
           e.transcricao_idioma, e.transcricao_fonte, e.gancho_abertura, e.tema_principal, e.formato_roteiro,
           coalesce(e.transcricao_status, 'pendente') AS transcricao_status,
           CASE WHEN e.alvo = 'canal' THEN c.id END AS canal_id,
           CASE WHEN e.alvo = 'concorrente' THEN k.id END AS concorrente_id
      FROM jsonb_to_recordset(coalesce(p_payload -> 'videos', '[]')) AS e(
             alvo text, rede text, handle text, chave_externa text, titulo text, url_externa text, publicado_em timestamptz,
             duracao_segundos integer, visualizacoes bigint, curtidas bigint, comentarios bigint, compartilhamentos bigint,
             transcricao_texto text, transcricao_idioma text, transcricao_status text, transcricao_fonte text,
             gancho_abertura text, tema_principal text, formato_roteiro text)
      LEFT JOIN social.canal c ON e.alvo = 'canal' AND c.rede = e.rede
      LEFT JOIN social.concorrente k ON e.alvo = 'concorrente' AND k.rede = e.rede AND lower(k.handle) = lower(e.handle)
                                    AND k.ativo
     WHERE (e.alvo = 'canal' AND c.id IS NOT NULL) OR (e.alvo = 'concorrente' AND k.id IS NOT NULL)
     ORDER BY e.rede, e.chave_externa
  ), ins AS (
    INSERT INTO social.video_acervo AS v (canal_id, concorrente_id, rede, chave_externa, titulo, url_externa, publicado_em,
           duracao_segundos, visualizacoes, curtidas, comentarios, compartilhamentos, transcricao_texto,
           transcricao_idioma, transcricao_status, transcricao_fonte, gancho_abertura, tema_principal, formato_roteiro)
    SELECT canal_id, concorrente_id, rede, chave_externa, titulo, url_externa, publicado_em, duracao_segundos,
           visualizacoes, curtidas, comentarios, compartilhamentos, transcricao_texto, transcricao_idioma,
           transcricao_status, transcricao_fonte, gancho_abertura, tema_principal, formato_roteiro FROM x
    ON CONFLICT (rede, chave_externa) DO UPDATE
       SET titulo = EXCLUDED.titulo,
           url_externa = coalesce(EXCLUDED.url_externa, v.url_externa),
           publicado_em = coalesce(EXCLUDED.publicado_em, v.publicado_em),
           duracao_segundos = coalesce(EXCLUDED.duracao_segundos, v.duracao_segundos),
           visualizacoes = coalesce(EXCLUDED.visualizacoes, v.visualizacoes),
           curtidas = coalesce(EXCLUDED.curtidas, v.curtidas),
           comentarios = coalesce(EXCLUDED.comentarios, v.comentarios),
           compartilhamentos = coalesce(EXCLUDED.compartilhamentos, v.compartilhamentos),
           transcricao_texto = CASE WHEN v.transcricao_fonte = 'manual' OR EXCLUDED.transcricao_texto IS NULL
                                    THEN v.transcricao_texto ELSE EXCLUDED.transcricao_texto END,
           transcricao_idioma = CASE WHEN v.transcricao_fonte = 'manual' OR EXCLUDED.transcricao_texto IS NULL
                                     THEN v.transcricao_idioma ELSE EXCLUDED.transcricao_idioma END,
           transcricao_fonte = CASE WHEN v.transcricao_fonte = 'manual' OR EXCLUDED.transcricao_texto IS NULL
                                    THEN v.transcricao_fonte ELSE EXCLUDED.transcricao_fonte END,
           transcricao_status = CASE WHEN v.transcricao_fonte = 'manual' OR v.transcricao_status = 'pronta'
                                          AND EXCLUDED.transcricao_texto IS NULL THEN v.transcricao_status
                                     ELSE EXCLUDED.transcricao_status END,
           gancho_abertura = coalesce(v.gancho_abertura, EXCLUDED.gancho_abertura),
           tema_principal = coalesce(v.tema_principal, EXCLUDED.tema_principal),
           formato_roteiro = coalesce(v.formato_roteiro, EXCLUDED.formato_roteiro)
    RETURNING (xmax = 0) AS novo
  ) SELECT count(*), count(*) FILTER (WHERE novo) INTO v_n_vi, v_novos_vi FROM ins;
  v_i_vi := jsonb_array_length(coalesce(p_payload -> 'videos', '[]')) - v_n_vi;

  -- 5.6 Radar de pautas (deduplicada por URL; o status que a equipe definiu nunca é desfeito).
  WITH x AS (
    SELECT DISTINCT ON (e.fonte_url) e.titulo, e.resumo, e.fonte_nome, e.fonte_url, e.publicado_em,
           coalesce(e.categoria, 'outro') AS categoria, coalesce(e.relevancia_score, 0) AS relevancia_score,
           coalesce(e.palavras_chave, '{}') AS palavras_chave
      FROM jsonb_to_recordset(coalesce(p_payload -> 'pautas', '[]')) AS e(
             titulo text, resumo text, fonte_nome text, fonte_url text, publicado_em timestamptz, categoria text,
             relevancia_score integer, palavras_chave text[])
     ORDER BY e.fonte_url
  ), ins AS (
    INSERT INTO social.pauta_radar AS p (titulo, resumo, fonte_nome, fonte_url, publicado_em, categoria,
                                         relevancia_score, palavras_chave)
    SELECT titulo, resumo, fonte_nome, fonte_url, publicado_em, categoria, relevancia_score, palavras_chave FROM x
    ON CONFLICT (fonte_url) DO UPDATE
       SET relevancia_score = EXCLUDED.relevancia_score,
           palavras_chave = EXCLUDED.palavras_chave,
           resumo = coalesce(EXCLUDED.resumo, p.resumo)
    RETURNING (xmax = 0) AS novo
  ) SELECT count(*), count(*) FILTER (WHERE novo) INTO v_n_pa, v_novas_pa FROM ins;
  v_i_pa := jsonb_array_length(coalesce(p_payload -> 'pautas', '[]')) - v_n_pa;

  v_total := v_n_mc + v_n_pc + v_n_cm + v_n_cp + v_n_vi + v_n_pa;

  -- 5.7 Log da execução (um registro por módulo; sem módulo informado, um registro geral).
  IF jsonb_array_length(coalesce(p_payload -> 'modulos', '[]')) = 0 THEN
    INSERT INTO social.coleta_execucao (origem, rede_ou_modulo, status, itens_processados)
    VALUES (v_origem, 'geral', 'ok', v_total);
  ELSE
    INSERT INTO social.coleta_execucao (origem, rede_ou_modulo, status, itens_processados, resumo)
    SELECT v_origem, left(btrim(m.nome), 60), m.status, coalesce(m.itens, 0), left(m.resumo, 500)
      FROM jsonb_to_recordset(p_payload -> 'modulos') AS m(nome text, status text, itens integer, resumo text);
  END IF;

  v_resultado := jsonb_build_object(
    'metricas_canal', v_n_mc, 'publicacoes_canal', v_n_pc, 'concorrentes_metricas', v_n_cm,
    'concorrentes_publicacoes', v_n_cp, 'videos', v_n_vi, 'videos_novos', v_novos_vi, 'pautas', v_n_pa,
    'pautas_novas', v_novas_pa,
    'ignorados', jsonb_build_object('metricas_canal', v_i_mc, 'publicacoes_canal', v_i_pc,
                                    'concorrentes_metricas', v_i_cm, 'concorrentes_publicacoes', v_i_cp,
                                    'videos', v_i_vi, 'pautas', v_i_pa));
  PERFORM auditoria.registrar('social.coleta', 'social.coleta_execucao', NULL,
                              jsonb_build_object('origem', v_origem, 'itens', v_total));
  RETURN v_resultado;
END
$fn$;
REVOKE ALL ON FUNCTION social.ingerir_coleta(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION social.ingerir_coleta(jsonb) TO app_api;

-- O que o coletor precisa saber para trabalhar: os @ do mandato, os concorrentes ativos e os vídeos que já têm
-- transcrição pronta (para não baixar de novo). Só dado público; serviço apenas.
CREATE FUNCTION social.coleta_alvos() RETURNS jsonb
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
    'transcricoes_prontas', coalesce((SELECT jsonb_agg(v.rede || ':' || v.chave_externa)
                                        FROM (SELECT rede, chave_externa FROM social.video_acervo
                                               WHERE transcricao_status = 'pronta'
                                               ORDER BY atualizado_em DESC LIMIT 5000) v), '[]'::jsonb));
END
$fn$;
REVOKE ALL ON FUNCTION social.coleta_alvos() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION social.coleta_alvos() TO app_api;

-- Clipping enxuto para o robô de WhatsApp do mandato: só título, resumo curto, fonte e link (nunca dado de cidadão).
-- Serviço (token dedicado, conferido pela API) OU membro ativo (sessão).
CREATE FUNCTION social.radar_clipping(p_limite integer)
RETURNS TABLE (r_id uuid, r_titulo text, r_resumo text, r_fonte_nome text, r_fonte_url text, r_categoria text,
               r_relevancia integer, r_publicado_em timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NOT NULL AND NOT social.pode_ler() THEN
    RAISE EXCEPTION 'Sem permissão para ler o radar' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT p.id, p.titulo, left(p.resumo, 280), p.fonte_nome, p.fonte_url, p.categoria, p.relevancia_score, p.publicado_em
    FROM social.pauta_radar p
   WHERE p.status IN ('nova', 'em_pauta') AND p.captado_em >= now() - interval '3 days'
   ORDER BY p.relevancia_score DESC, p.captado_em DESC
   LIMIT least(greatest(coalesce(p_limite, 10), 1), 50);
END
$fn$;
REVOKE ALL ON FUNCTION social.radar_clipping(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION social.radar_clipping(integer) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. Disk30 para a Articulação Política
-- ---------------------------------------------------------------------------------------------------------------------
-- Só a parte "da área" da regra (chefia e deputado seguem nas cláusulas de cada política e função).
CREATE FUNCTION app.area_disk30() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT app.membro_da_area('atendimento') OR app.membro_da_area('articulacao') $fn$;

CREATE FUNCTION app.escreve_disk30() RETURNS boolean
LANGUAGE sql STABLE
AS $fn$ SELECT app.pode_escrever_area(app.id_area('atendimento')) OR app.pode_escrever_area(app.id_area('articulacao')) $fn$;

CREATE FUNCTION app.conclui_disk30() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT app.pode_concluir_area(app.id_area('atendimento')) OR app.pode_concluir_area(app.id_area('articulacao')) $fn$;

REVOKE ALL ON FUNCTION app.area_disk30(), app.escreve_disk30(), app.conclui_disk30() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.area_disk30(), app.escreve_disk30(), app.conclui_disk30() TO app_api;

-- Funções do schema atendimento: troca só os três predicados de acesso (a comparação "p_area_id = id_area('atendimento')",
-- que escolhe a área de destino de um encaminhamento, e a aprovação de resposta ficam como estão). Os grants, o dono e
-- as opções (SECURITY DEFINER, search_path) vêm de pg_get_functiondef. Se sobrar um predicado antigo, a migration falha.
DO $disk30$
DECLARE
  r record;
  v_novo text;
  v_total integer := 0;
BEGIN
  FOR r IN
    SELECT p.oid
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'atendimento' AND p.prokind = 'f'
       AND (p.prosrc LIKE '%app.membro_da_area(''atendimento'')%'
            OR p.prosrc LIKE '%app.pode_escrever_area(app.id_area(''atendimento''))%'
            OR p.prosrc LIKE '%app.pode_concluir_area(app.id_area(''atendimento''))%')
     ORDER BY p.oid
  LOOP
    v_novo := replace(replace(replace(pg_get_functiondef(r.oid),
                'app.membro_da_area(''atendimento'')', 'app.area_disk30()'),
                'app.pode_escrever_area(app.id_area(''atendimento''))', 'app.escreve_disk30()'),
                'app.pode_concluir_area(app.id_area(''atendimento''))', 'app.conclui_disk30()');
    EXECUTE v_novo;
    v_total := v_total + 1;
  END LOOP;

  IF v_total < 10 THEN
    RAISE EXCEPTION 'Disk30: esperava reescrever ao menos 10 funções de atendimento, reescreveu %', v_total;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'atendimento'
                AND (p.prosrc LIKE '%app.membro_da_area(''atendimento'')%'
                     OR p.prosrc LIKE '%app.pode_escrever_area(app.id_area(''atendimento''))%'
                     OR p.prosrc LIKE '%app.pode_concluir_area(app.id_area(''atendimento''))%')) THEN
    RAISE EXCEPTION 'Disk30: sobrou predicado antigo em função de atendimento';
  END IF;
END
$disk30$;

-- Políticas RLS (as mesmas 8, com o mesmo texto, trocando só o predicado da área).
ALTER POLICY andamento_inserir ON atendimento.andamento
  WITH CHECK (ator_id = app.usuario_atual() AND (app.tem_papel('chefia') OR app.escreve_disk30()));
ALTER POLICY andamento_ler ON atendimento.andamento
  USING (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.area_disk30());
ALTER POLICY demanda_atualizar ON atendimento.demanda
  USING (app.tem_papel('chefia') OR app.escreve_disk30())
  WITH CHECK (app.tem_papel('chefia') OR app.escreve_disk30());
ALTER POLICY demanda_inserir ON atendimento.demanda
  WITH CHECK (app.tem_papel('chefia') OR app.escreve_disk30());
ALTER POLICY demanda_ler ON atendimento.demanda
  USING (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.area_disk30());
ALTER POLICY resposta_atualizar ON atendimento.resposta
  USING (app.tem_papel('chefia') OR app.escreve_disk30() OR atendimento.pode_aprovar_resposta())
  WITH CHECK (app.tem_papel('chefia') OR app.escreve_disk30() OR atendimento.pode_aprovar_resposta());
ALTER POLICY resposta_inserir ON atendimento.resposta
  WITH CHECK (autor_id = app.usuario_atual() AND status = 'rascunho' AND (app.tem_papel('chefia') OR app.escreve_disk30()));
ALTER POLICY resposta_ler ON atendimento.resposta
  USING (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.area_disk30());

-- O CRM30 passa a usar a mesma regra (antes repetia a conta de atendimento + articulacao).
CREATE OR REPLACE FUNCTION crm._area_com_acesso() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT app.area_disk30() $fn$;

