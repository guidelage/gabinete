-- Migration 0033: Equipe Viva (presença, atividade, heatmap, mensagens internas) e Cockpit de Redes Sociais (PR #56).
--
-- 1. core.usuario.ultimo_acesso_em: presença leve. core.sessao_validar() (a validação que renova, nunca a consulta do
--    polling do sininho) grava no máximo uma vez a cada 5 minutos por pessoa.
-- 2. equipe.*: atividade REAL calculada de mesa.evento_tarefa, mesa.comentario e equipe.mensagem (nada inventado).
--    As funções são SECURITY DEFINER porque contam ações em cards que quem pergunta pode não ver; o que sai é só
--    contagem, e título/id de card só sai quando mesa.usuario_ve_card(observador, card) é verdadeiro. Card que o
--    observador não vê vira "Atividade em demanda restrita", sem id e sem título.
-- 3. equipe.mensagem / equipe.mensagem_reacao: mural do gabinete, recado de área e mensagem direta 1:1, sob
--    FORCE ROW LEVEL SECURITY. Toda a regra de quem vê está em equipe.pode_ver_mensagem() (uma só fonte, usada pela
--    política e pelo gatilho que decide quem é notificado). Auditoria só com ids e escopo, nunca o texto.
-- 4. mesa.notificacao ganha os tipos 'mensagem' e 'mencao_mural' (ponteiro para equipe.mensagem, sem texto), então
--    `tarefa_id` deixa de ser obrigatório para esses dois tipos (CHECK de coerência).
-- 5. social.*: canais oficiais, métrica diária e publicações do mandato. Leitura para todo membro ativo, escrita para
--    chefia, deputado e membros da área comunicação. Os dados nascem do formulário da equipe; o modelo já comporta
--    `registrado_por IS NULL` (sincronização futura por API oficial). Seed de desenvolvimento em db/seeds/0005.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Presença
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE core.usuario ADD COLUMN ultimo_acesso_em timestamptz;
COMMENT ON COLUMN core.usuario.ultimo_acesso_em IS
  'Última requisição autenticada que renovou a sessão (granularidade de 5 min). Online = menos de 15 min. Só presença.';

CREATE OR REPLACE FUNCTION core.sessao_validar(p_token_hash bytea) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_usuario uuid;
BEGIN
  UPDATE core.sessao s SET ultima_atividade_em = now()
    FROM core.usuario u
   WHERE s.token_hash = p_token_hash
     AND s.revogada_em IS NULL
     AND now() < s.expira_em                                  -- vida máxima de 12 h
     AND now() < s.ultima_atividade_em + interval '30 minutes' -- inatividade de 30 min
     AND u.id = s.usuario_id AND u.ativo                       -- usuário desativado perde a sessão na hora
  RETURNING s.usuario_id INTO v_usuario;
  IF v_usuario IS NOT NULL THEN
    -- Throttle: só escreve se passaram 5 minutos (uma linha por pessoa a cada 5 min, não uma por requisição).
    UPDATE core.usuario u SET ultimo_acesso_em = now()
     WHERE u.id = v_usuario AND (u.ultimo_acesso_em IS NULL OR u.ultimo_acesso_em < now() - interval '5 minutes');
  END IF;
  RETURN v_usuario;  -- NULL para inexistente, adulterado, revogado, expirado ou de usuário desativado
END
$fn$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Schemas e auxiliares
-- ---------------------------------------------------------------------------------------------------------------------
CREATE SCHEMA equipe;
CREATE SCHEMA social;
COMMENT ON SCHEMA equipe IS 'Equipe viva: presença, atividade agregada, mensagens internas e reações.';
COMMENT ON SCHEMA social IS 'Cockpit de redes sociais do mandato: canais, métrica diária e publicações.';
REVOKE ALL ON SCHEMA equipe, social FROM PUBLIC;
GRANT USAGE ON SCHEMA equipe, social TO app_api;

CREATE FUNCTION equipe.usuario_ativo(p_usuario uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT coalesce((SELECT u.ativo FROM core.usuario u WHERE u.id = p_usuario), false) $fn$;
REVOKE ALL ON FUNCTION equipe.usuario_ativo(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.usuario_ativo(uuid) TO app_api;

-- Quem vê a mensagem. Mural (sem destinatário e sem área): todo usuário ativo. Recado de área: membros ativos da área,
-- chefia e deputado. Direta: só autor e destinatário. Inativo não vê nada.
CREATE FUNCTION equipe.pode_ver_mensagem(p_usuario uuid, p_autor uuid, p_destinatario uuid, p_area uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce((
    SELECT u.ativo AND CASE
      WHEN p_destinatario IS NOT NULL THEN p_usuario IN (p_autor, p_destinatario)
      WHEN p_area IS NOT NULL THEN
        app.usuario_tem_papel(p_usuario, 'chefia')
        OR app.usuario_tem_papel(p_usuario, 'deputado')
        OR EXISTS (SELECT 1 FROM core.membro_area m
                    WHERE m.usuario_id = p_usuario AND m.area_id = p_area AND m.ativo)
      ELSE true
    END
      FROM core.usuario u WHERE u.id = p_usuario), false)
$fn$;
REVOKE ALL ON FUNCTION equipe.pode_ver_mensagem(uuid, uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.pode_ver_mensagem(uuid, uuid, uuid, uuid) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Mensagens internas
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE equipe.mensagem (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  autor_id        uuid NOT NULL REFERENCES core.usuario (id),
  destinatario_id uuid REFERENCES core.usuario (id),
  area_id         uuid REFERENCES core.area (id),
  texto           text NOT NULL,
  criado_em       timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT mensagem_texto_tamanho CHECK (length(btrim(texto)) >= 1 AND length(texto) <= 1000),
  CONSTRAINT mensagem_texto_sem_controle CHECK (texto !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'),
  -- Mural: os dois nulos. Recado de área: só a área. Direta: só o destinatário.
  CONSTRAINT mensagem_um_escopo CHECK (num_nonnulls(destinatario_id, area_id) <= 1),
  CONSTRAINT mensagem_sem_autoenvio CHECK (destinatario_id IS DISTINCT FROM autor_id)
);
COMMENT ON TABLE equipe.mensagem IS
  'Mural, recado de área e mensagem direta. O texto é conteúdo interno: nunca vai para log, auditoria, e-mail ou notificação.';
CREATE INDEX mensagem_mural_idx ON equipe.mensagem (criado_em DESC, id DESC)
  WHERE destinatario_id IS NULL AND area_id IS NULL;
CREATE INDEX mensagem_area_idx ON equipe.mensagem (area_id, criado_em DESC) WHERE area_id IS NOT NULL;
CREATE INDEX mensagem_direta_idx ON equipe.mensagem (destinatario_id, criado_em DESC) WHERE destinatario_id IS NOT NULL;
CREATE INDEX mensagem_autor_idx ON equipe.mensagem (autor_id, criado_em DESC);

ALTER TABLE equipe.mensagem ENABLE ROW LEVEL SECURITY;
ALTER TABLE equipe.mensagem FORCE ROW LEVEL SECURITY;
CREATE POLICY mensagem_ler ON equipe.mensagem FOR SELECT TO app_api
  USING (equipe.pode_ver_mensagem(app.usuario_atual(), autor_id, destinatario_id, area_id));
CREATE POLICY mensagem_inserir ON equipe.mensagem FOR INSERT TO app_api
  WITH CHECK (
    autor_id = app.usuario_atual()
    AND equipe.pode_ver_mensagem(app.usuario_atual(), autor_id, destinatario_id, area_id)
    AND (destinatario_id IS NULL OR equipe.usuario_ativo(destinatario_id)));
-- O dono das tabelas (migrator, seeds e funções SECURITY DEFINER) precisa de política própria porque a tabela é FORCE.
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY mensagem_dono ON equipe.mensagem TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON equipe.mensagem FROM PUBLIC;
GRANT SELECT ON equipe.mensagem TO app_api;
GRANT INSERT (autor_id, destinatario_id, area_id, texto) ON equipe.mensagem TO app_api;  -- sem UPDATE e sem DELETE

-- Mensagem é imutável (nem o dono edita): o histórico da conversa não muda.
CREATE FUNCTION equipe.mensagem_imutavel() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  RAISE EXCEPTION 'equipe.mensagem é imutável (% bloqueado)', TG_OP USING ERRCODE = 'insufficient_privilege';
END
$fn$;
REVOKE ALL ON FUNCTION equipe.mensagem_imutavel() FROM PUBLIC;
CREATE TRIGGER mensagem_sem_alterar BEFORE UPDATE OR DELETE ON equipe.mensagem
  FOR EACH ROW EXECUTE FUNCTION equipe.mensagem_imutavel();

-- Antes de gravar: teto de 20 mensagens por minuto por pessoa (inundar o mural ou a caixa de alguém).
CREATE FUNCTION equipe.mensagem_antes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(7008, hashtext(NEW.autor_id::text));
  IF (SELECT count(*) FROM equipe.mensagem m
       WHERE m.autor_id = NEW.autor_id AND m.criado_em > clock_timestamp() - interval '1 minute') >= 20 THEN
    RAISE EXCEPTION 'Muitas mensagens em pouco tempo' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'mensagem_limite_por_minuto';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.mensagem_antes() FROM PUBLIC;
CREATE TRIGGER mensagem_limite BEFORE INSERT ON equipe.mensagem
  FOR EACH ROW EXECUTE FUNCTION equipe.mensagem_antes();

CREATE TABLE equipe.mensagem_reacao (
  mensagem_id uuid NOT NULL REFERENCES equipe.mensagem (id) ON DELETE CASCADE,
  usuario_id  uuid NOT NULL REFERENCES core.usuario (id),
  emoji       text NOT NULL CHECK (emoji IN ('ok', 'aplauso', 'foco', 'olho')),
  criado_em   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (mensagem_id, usuario_id, emoji)
);
ALTER TABLE equipe.mensagem_reacao ENABLE ROW LEVEL SECURITY;
ALTER TABLE equipe.mensagem_reacao FORCE ROW LEVEL SECURITY;
-- A subconsulta em equipe.mensagem passa pela RLS de quem lê: quem não vê a mensagem não vê nem reage.
CREATE POLICY reacao_ler ON equipe.mensagem_reacao FOR SELECT TO app_api
  USING (EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = mensagem_reacao.mensagem_id));
CREATE POLICY reacao_inserir ON equipe.mensagem_reacao FOR INSERT TO app_api
  WITH CHECK (usuario_id = app.usuario_atual()
              AND EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = mensagem_reacao.mensagem_id));
CREATE POLICY reacao_remover ON equipe.mensagem_reacao FOR DELETE TO app_api
  USING (usuario_id = app.usuario_atual());
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY reacao_dono ON equipe.mensagem_reacao TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON equipe.mensagem_reacao FROM PUBLIC;
GRANT SELECT, DELETE ON equipe.mensagem_reacao TO app_api;
GRANT INSERT (mensagem_id, usuario_id, emoji) ON equipe.mensagem_reacao TO app_api;

-- Alterna a reação da própria pessoa. SECURITY INVOKER: a RLS decide. Mensagem que a pessoa não vê: P0002 (a API
-- devolve o mesmo 404 de mensagem inexistente).
CREATE FUNCTION equipe.reacao_alternar(p_mensagem uuid, p_emoji text) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_usuario uuid := app.usuario_atual();
BEGIN
  IF v_usuario IS NULL THEN
    RAISE EXCEPTION 'Sem usuário na sessão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = p_mensagem) THEN
    RAISE EXCEPTION 'Mensagem não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  DELETE FROM equipe.mensagem_reacao r
   WHERE r.mensagem_id = p_mensagem AND r.usuario_id = v_usuario AND r.emoji = p_emoji;
  IF FOUND THEN RETURN false; END IF;
  INSERT INTO equipe.mensagem_reacao (mensagem_id, usuario_id, emoji) VALUES (p_mensagem, v_usuario, p_emoji);
  RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.reacao_alternar(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.reacao_alternar(uuid, text) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. Notificação de mensagem (sininho)
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE mesa.notificacao ALTER COLUMN tarefa_id DROP NOT NULL;
ALTER TABLE mesa.notificacao
  ADD COLUMN mensagem_id uuid REFERENCES equipe.mensagem (id) ON DELETE CASCADE;
ALTER TABLE mesa.notificacao DROP CONSTRAINT notificacao_tipo_check;
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_tipo_check
  CHECK (tipo IN ('atribuicao', 'mencao', 'comentario', 'status', 'sla_atencao', 'sla_estourado',
                  'mensagem', 'mencao_mural'));
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_origem_coerente CHECK (
  CASE WHEN tipo IN ('mensagem', 'mencao_mural')
       THEN tarefa_id IS NULL AND mensagem_id IS NOT NULL AND autor_id IS NOT NULL AND comentario_id IS NULL
       ELSE tarefa_id IS NOT NULL AND mensagem_id IS NULL
  END);
CREATE INDEX notificacao_mensagem_idx ON mesa.notificacao (mensagem_id) WHERE mensagem_id IS NOT NULL;
-- Uma só linha NÃO LIDA de mensagem direta por (pessoa, autor): as novas se fundem ("3 novas mensagens de X").
CREATE UNIQUE INDEX notificacao_mensagem_agrupada_uq ON mesa.notificacao (usuario_id, autor_id, tipo)
  WHERE lida_em IS NULL AND tipo = 'mensagem';
COMMENT ON COLUMN mesa.notificacao.mensagem_id IS
  'Âncora de mensagem direta ou menção no mural (tipos mensagem e mencao_mural). Só o id: nunca o texto.';

DROP POLICY notificacao_ler ON mesa.notificacao;
CREATE POLICY notificacao_ler ON mesa.notificacao FOR SELECT TO app_api USING (
  usuario_id = app.usuario_atual()
  AND ((tarefa_id IS NOT NULL AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = notificacao.tarefa_id))
       OR (mensagem_id IS NOT NULL AND EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = notificacao.mensagem_id))));
DROP POLICY notificacao_marcar_lida ON mesa.notificacao;
CREATE POLICY notificacao_marcar_lida ON mesa.notificacao FOR UPDATE TO app_api
  USING (usuario_id = app.usuario_atual()
         AND ((tarefa_id IS NOT NULL AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = notificacao.tarefa_id))
              OR (mensagem_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = notificacao.mensagem_id))))
  WITH CHECK (usuario_id = app.usuario_atual());

-- Grava a notificação da mensagem. Só o gatilho abaixo a chama (sem GRANT para ninguém).
CREATE FUNCTION equipe.notificar_mensagem(p_destinatario uuid, p_tipo text, p_mensagem uuid, p_autor uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF p_destinatario IS NULL OR p_destinatario IS NOT DISTINCT FROM p_autor THEN RETURN; END IF;
  IF p_tipo = 'mensagem' THEN
    INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, mensagem_id)
    VALUES (p_destinatario, 'mensagem', NULL, p_autor, p_mensagem)
    ON CONFLICT (usuario_id, autor_id, tipo) WHERE lida_em IS NULL AND tipo = 'mensagem'
    DO UPDATE SET contagem = least(mesa.notificacao.contagem + 1, 999),
                  mensagem_id = EXCLUDED.mensagem_id,
                  atualizada_em = clock_timestamp();
  ELSE
    INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, mensagem_id)
    VALUES (p_destinatario, 'mencao_mural', NULL, p_autor, p_mensagem);
  END IF;
  PERFORM mesa.notificacao_podar(p_destinatario);
END
$fn$;
REVOKE ALL ON FUNCTION equipe.notificar_mensagem(uuid, text, uuid, uuid) FROM PUBLIC;

-- Depois de gravar: auditoria (só ids e escopo) e notificações (direta ao destinatário; @handle no mural e no recado
-- de área, só para quem PODE ver a mensagem, no máximo 10 pessoas).
CREATE FUNCTION equipe.mensagem_depois() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_alvo uuid;
BEGIN
  PERFORM auditoria.registrar(
    'equipe.mensagem_enviar', 'equipe.mensagem', NEW.id::text,
    jsonb_strip_nulls(jsonb_build_object(
      'escopo', CASE WHEN NEW.destinatario_id IS NOT NULL THEN 'direta'
                     WHEN NEW.area_id IS NOT NULL THEN 'area' ELSE 'mural' END,
      'autor_id', NEW.autor_id, 'destinatario_id', NEW.destinatario_id, 'area_id', NEW.area_id)));
  IF NEW.destinatario_id IS NOT NULL THEN
    PERFORM equipe.notificar_mensagem(NEW.destinatario_id, 'mensagem', NEW.id, NEW.autor_id);
  ELSE
    FOR v_alvo IN
      SELECT p.usuario_id
        FROM core.perfil p
       WHERE p.handle IN (SELECT DISTINCT m[1]
                            FROM regexp_matches(lower(NEW.texto), '(?:^|[^a-z0-9._-])@([a-z0-9][a-z0-9._-]{1,28}[a-z0-9])', 'g') AS m)
         AND p.usuario_id <> NEW.autor_id
         AND equipe.pode_ver_mensagem(p.usuario_id, NEW.autor_id, NEW.destinatario_id, NEW.area_id)
       ORDER BY p.usuario_id
       LIMIT 10
    LOOP
      PERFORM equipe.notificar_mensagem(v_alvo, 'mencao_mural', NEW.id, NEW.autor_id);
    END LOOP;
  END IF;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.mensagem_depois() FROM PUBLIC;
CREATE TRIGGER mensagem_depois_gravar AFTER INSERT ON equipe.mensagem
  FOR EACH ROW EXECUTE FUNCTION equipe.mensagem_depois();

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. Atividade real da equipe (heatmap, resumo e feed do perfil)
-- ---------------------------------------------------------------------------------------------------------------------
-- Uma linha por ação real. Sem GRANT: só as funções DEFINER abaixo leem. `tarefa_id` só existe para ligar ao card.
CREATE VIEW equipe.atividade_log AS
  SELECT e.quem AS usuario_id, e.quando,
         CASE WHEN e.de IS NULL THEN 'card_criado'
              WHEN e.para = 'concluido' THEN 'card_concluido'
              WHEN e.de IS DISTINCT FROM e.para THEN 'card_movido'
              ELSE 'card_atualizado' END AS tipo,
         e.tarefa_id
    FROM mesa.evento_tarefa e
   WHERE e.quem IS NOT NULL
  UNION ALL
  SELECT c.autor_id, c.criado_em, 'nota', c.tarefa_id FROM mesa.comentario c
  UNION ALL
  SELECT m.autor_id, m.criado_em, 'mensagem', NULL::uuid FROM equipe.mensagem m;
REVOKE ALL ON equipe.atividade_log FROM PUBLIC;
COMMENT ON VIEW equipe.atividade_log IS
  'Ações reais por pessoa e instante (evento de card, comentário, mensagem). Sem GRANT: só funções DEFINER agregam.';

-- Quem pergunta precisa ser pessoa ativa da sessão; alvo inexistente ou inativo é "não encontrado".
CREATE FUNCTION equipe.exigir_observador() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NULL OR NOT equipe.usuario_ativo(app.usuario_atual()) THEN
    RAISE EXCEPTION 'Sem usuário ativo na sessão' USING ERRCODE = 'insufficient_privilege';
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.exigir_observador() FROM PUBLIC;

-- Grade completa dia da semana (0 = segunda) x faixa de 2 h (0 = 00h-02h) com a contagem de ações. p_usuario NULL =
-- o gabinete todo. Sempre 84 linhas (zeros incluídos), no fuso de São Paulo.
CREATE FUNCTION equipe.heatmap(p_usuario uuid DEFAULT NULL, p_dias integer DEFAULT 28)
RETURNS TABLE (dia_semana smallint, faixa smallint, total integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_dias integer := least(greatest(coalesce(p_dias, 28), 1), 90);
BEGIN
  PERFORM equipe.exigir_observador();
  IF p_usuario IS NOT NULL AND NOT equipe.usuario_ativo(p_usuario) THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN QUERY
  WITH acoes AS (
    SELECT (extract(isodow FROM l.quando AT TIME ZONE 'America/Sao_Paulo')::integer - 1) AS d,
           (extract(hour FROM l.quando AT TIME ZONE 'America/Sao_Paulo')::integer / 2) AS f
      FROM equipe.atividade_log l
      JOIN core.usuario u ON u.id = l.usuario_id AND u.ativo
     WHERE (p_usuario IS NULL OR l.usuario_id = p_usuario)
       AND core.data_local(l.quando) > core.data_local(app.agora()) - v_dias)
  SELECT d.d::smallint, f.f::smallint, (SELECT count(*) FROM acoes a WHERE a.d = d.d AND a.f = f.f)::integer
    FROM generate_series(0, 6) AS d (d)
   CROSS JOIN generate_series(0, 11) AS f (f)
   ORDER BY d.d, f.f;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.heatmap(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.heatmap(uuid, integer) TO app_api;

-- Uma linha por dia (hoje e os p_dias - 1 anteriores), com as ações por tipo.
CREATE FUNCTION equipe.atividade_diaria(p_usuario uuid DEFAULT NULL, p_dias integer DEFAULT 28)
RETURNS TABLE (dia date, criados integer, movidos integer, concluidos integer, notas integer, mensagens integer,
               total integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_dias integer := least(greatest(coalesce(p_dias, 28), 1), 90);
BEGIN
  PERFORM equipe.exigir_observador();
  IF p_usuario IS NOT NULL AND NOT equipe.usuario_ativo(p_usuario) THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN QUERY
  WITH acoes AS (
    SELECT core.data_local(l.quando) AS dia, l.tipo
      FROM equipe.atividade_log l
      JOIN core.usuario u ON u.id = l.usuario_id AND u.ativo
     WHERE (p_usuario IS NULL OR l.usuario_id = p_usuario)
       AND core.data_local(l.quando) > core.data_local(app.agora()) - v_dias)
  SELECT g.dia::date,
         (count(*) FILTER (WHERE a.tipo = 'card_criado'))::integer,
         (count(*) FILTER (WHERE a.tipo IN ('card_movido', 'card_atualizado')))::integer,
         (count(*) FILTER (WHERE a.tipo = 'card_concluido'))::integer,
         (count(*) FILTER (WHERE a.tipo = 'nota'))::integer,
         (count(*) FILTER (WHERE a.tipo = 'mensagem'))::integer,
         count(a.tipo)::integer
    FROM generate_series(core.data_local(app.agora()) - (v_dias - 1), core.data_local(app.agora()), interval '1 day') AS g (dia)
    LEFT JOIN acoes a ON a.dia = g.dia::date
   GROUP BY g.dia
   ORDER BY g.dia;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.atividade_diaria(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.atividade_diaria(uuid, integer) TO app_api;

-- Diretório da equipe: pessoas ativas, presença, entregas da semana (cards concluídos por ela nos últimos 7 dias) e as
-- ações dos últimos 7 dias (do mais antigo para hoje). Só contagens. Sem e-mail.
CREATE FUNCTION equipe.membros_resumo()
RETURNS TABLE (id uuid, nome text, avatar_versao integer, handle text, ultimo_acesso_em timestamptz, online boolean,
               entregas_semana integer, atividade_7d integer[], areas text[], papeis text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM equipe.exigir_observador();
  RETURN QUERY
  SELECT p.id, p.nome, p.avatar_versao, p.handle, u.ultimo_acesso_em,
         coalesce(u.ultimo_acesso_em >= app.agora() - interval '15 minutes', false),
         (SELECT count(*) FROM equipe.atividade_log l
           WHERE l.usuario_id = p.id AND l.tipo = 'card_concluido'
             AND core.data_local(l.quando) > core.data_local(app.agora()) - 7)::integer,
         ARRAY(SELECT (SELECT count(*) FROM equipe.atividade_log l
                        WHERE l.usuario_id = p.id AND core.data_local(l.quando) = g.dia::date)::integer
                 FROM generate_series(core.data_local(app.agora()) - 6, core.data_local(app.agora()),
                                      interval '1 day') AS g (dia)
                ORDER BY g.dia),
         ARRAY(SELECT a.codigo FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                WHERE m.usuario_id = p.id AND m.ativo ORDER BY a.codigo),
         ARRAY(SELECT g.papel FROM core.papel_global g
                WHERE g.usuario_id = p.id AND g.ativo AND g.papel IN ('deputado', 'chefia') ORDER BY g.papel)
    FROM core.pessoa p
    JOIN core.usuario u ON u.id = p.id
   WHERE u.ativo
   ORDER BY coalesce(u.ultimo_acesso_em >= app.agora() - interval '15 minutes', false) DESC,
            u.ultimo_acesso_em DESC NULLS LAST, lower(p.nome), p.id;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.membros_resumo() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.membros_resumo() TO app_api;

-- Linha do tempo de uma pessoa, como o OBSERVADOR (a sessão) pode ver. Card que ele não vê (restrito sem permissão,
-- ou de área alheia) sai sem id e sem título, com o rótulo genérico. Mensagens nunca entram no feed.
CREATE FUNCTION equipe.feed_pessoa(p_usuario uuid, p_limite integer DEFAULT 20)
RETURNS TABLE (quando timestamptz, tipo text, tarefa_id uuid, titulo text, visivel boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM equipe.exigir_observador();
  IF NOT equipe.usuario_ativo(p_usuario) THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN QUERY
  SELECT x.quando, x.tipo,
         CASE WHEN x.ve THEN x.tarefa_id END,
         CASE WHEN x.ve THEN t.titulo ELSE 'Atividade em demanda restrita' END,
         x.ve
    FROM (SELECT l.quando, l.tipo, l.tarefa_id,
                 coalesce(mesa.usuario_ve_card(app.usuario_atual(), l.tarefa_id), false) AS ve
            FROM (SELECT a.quando, a.tipo, a.tarefa_id
                    FROM equipe.atividade_log a
                   WHERE a.usuario_id = p_usuario AND a.tarefa_id IS NOT NULL
                   ORDER BY a.quando DESC
                   LIMIT least(greatest(coalesce(p_limite, 20), 1), 50)) l) x
    LEFT JOIN mesa.tarefa t ON t.id = x.tarefa_id AND x.ve
   ORDER BY x.quando DESC;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.feed_pessoa(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.feed_pessoa(uuid, integer) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. Cockpit de redes sociais
-- ---------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION social.pode_ler() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT equipe.usuario_ativo(app.usuario_atual()) $fn$;
CREATE FUNCTION social.pode_escrever() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(app.usuario_atual())
     AND (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('comunicacao'))
$fn$;
REVOKE ALL ON FUNCTION social.pode_ler(), social.pode_escrever() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION social.pode_ler(), social.pode_escrever() TO app_api;

CREATE TABLE social.canal (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rede          text NOT NULL UNIQUE CHECK (rede IN ('instagram', 'tiktok', 'youtube', 'x')),
  handle        text CHECK (handle IS NULL OR handle ~ '^[A-Za-z0-9_.-]{1,64}$'),
  nome          text NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 80),
  url           text CHECK (url IS NULL OR (url ~ '^https://[^[:space:]]+$' AND length(url) <= 300)),
  ativo         boolean NOT NULL DEFAULT true,
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
-- Os quatro canais oficiais. O @handle e o link ficam vazios até a equipe preencher (nada é inventado aqui).
INSERT INTO social.canal (rede, nome) VALUES
  ('instagram', 'Instagram'), ('tiktok', 'TikTok'), ('youtube', 'YouTube'), ('x', 'X');

CREATE TABLE social.metrica_diaria (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  canal_id      uuid NOT NULL REFERENCES social.canal (id),
  data          date NOT NULL,
  seguidores    bigint NOT NULL CHECK (seguidores BETWEEN 0 AND 10000000000),
  impressoes    bigint NOT NULL DEFAULT 0 CHECK (impressoes BETWEEN 0 AND 10000000000),
  alcance       bigint NOT NULL DEFAULT 0 CHECK (alcance BETWEEN 0 AND 10000000000),
  visualizacoes bigint NOT NULL DEFAULT 0 CHECK (visualizacoes BETWEEN 0 AND 10000000000),
  interacoes    bigint NOT NULL DEFAULT 0 CHECK (interacoes BETWEEN 0 AND 10000000000),
  cliques       bigint NOT NULL DEFAULT 0 CHECK (cliques BETWEEN 0 AND 10000000000),
  -- NULL: sincronização automática futura (API oficial) ou seed de desenvolvimento.
  registrado_por uuid REFERENCES core.usuario (id),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (canal_id, data)
);
COMMENT ON TABLE social.metrica_diaria IS
  'Um snapshot por rede e dia. seguidores = total acumulado no dia; os demais = valor do dia.';

CREATE TABLE social.publicacao (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  canal_id       uuid NOT NULL REFERENCES social.canal (id),
  titulo         text NOT NULL CHECK (length(btrim(titulo)) BETWEEN 1 AND 200),
  formato        text NOT NULL CHECK (formato IN ('reels', 'carrossel', 'video', 'short', 'post', 'thread')),
  publicado_em   timestamptz NOT NULL,
  impressoes     bigint NOT NULL DEFAULT 0 CHECK (impressoes BETWEEN 0 AND 10000000000),
  alcance        bigint NOT NULL DEFAULT 0 CHECK (alcance BETWEEN 0 AND 10000000000),
  curtidas       bigint NOT NULL DEFAULT 0 CHECK (curtidas BETWEEN 0 AND 10000000000),
  comentarios    bigint NOT NULL DEFAULT 0 CHECK (comentarios BETWEEN 0 AND 10000000000),
  compartilhamentos bigint NOT NULL DEFAULT 0 CHECK (compartilhamentos BETWEEN 0 AND 10000000000),
  salvamentos    bigint NOT NULL DEFAULT 0 CHECK (salvamentos BETWEEN 0 AND 10000000000),
  url_externa    text CHECK (url_externa IS NULL OR (url_externa ~ '^https://[^[:space:]]+$' AND length(url_externa) <= 500)),
  registrado_por uuid REFERENCES core.usuario (id),
  criado_em      timestamptz NOT NULL DEFAULT now(),
  atualizado_em  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX publicacao_canal_data_idx ON social.publicacao (canal_id, publicado_em DESC);
CREATE INDEX publicacao_data_idx ON social.publicacao (publicado_em DESC);

-- Métrica não pode ser do futuro (relógio local); atualizado_em sempre pelo banco.
CREATE FUNCTION social.metrica_antes() RETURNS trigger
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
REVOKE ALL ON FUNCTION social.metrica_antes() FROM PUBLIC;
CREATE TRIGGER metrica_antes_gravar BEFORE INSERT OR UPDATE ON social.metrica_diaria
  FOR EACH ROW EXECUTE FUNCTION social.metrica_antes();

CREATE FUNCTION social.atualizado_em_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  NEW.atualizado_em := now();
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION social.atualizado_em_antes() FROM PUBLIC;
CREATE TRIGGER canal_atualizado BEFORE UPDATE ON social.canal
  FOR EACH ROW EXECUTE FUNCTION social.atualizado_em_antes();
CREATE TRIGGER publicacao_atualizada BEFORE UPDATE ON social.publicacao
  FOR EACH ROW EXECUTE FUNCTION social.atualizado_em_antes();

-- Auditoria só com ids e o tipo da operação (os números e o título não vão para a trilha).
CREATE FUNCTION social.auditar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_linha jsonb;
BEGIN
  -- to_jsonb: as três tabelas têm formatos diferentes e o PL/pgSQL não deixa citar campo de OLD/NEW que a tabela não tem.
  IF TG_OP = 'DELETE' THEN v_linha := to_jsonb(OLD); ELSE v_linha := to_jsonb(NEW); END IF;
  PERFORM auditoria.registrar('social.' || TG_TABLE_NAME || '_' || lower(TG_OP), 'social.' || TG_TABLE_NAME,
                              v_linha ->> 'id',
                              jsonb_build_object('canal_id', CASE WHEN TG_TABLE_NAME = 'canal' THEN v_linha ->> 'id'
                                                                  ELSE v_linha ->> 'canal_id' END));
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION social.auditar() FROM PUBLIC;
CREATE TRIGGER canal_auditar AFTER UPDATE ON social.canal
  FOR EACH ROW EXECUTE FUNCTION social.auditar();
CREATE TRIGGER metrica_auditar AFTER INSERT OR UPDATE ON social.metrica_diaria
  FOR EACH ROW EXECUTE FUNCTION social.auditar();
CREATE TRIGGER publicacao_auditar AFTER INSERT OR UPDATE OR DELETE ON social.publicacao
  FOR EACH ROW EXECUTE FUNCTION social.auditar();

ALTER TABLE social.canal ENABLE ROW LEVEL SECURITY;
ALTER TABLE social.metrica_diaria ENABLE ROW LEVEL SECURITY;
ALTER TABLE social.publicacao ENABLE ROW LEVEL SECURITY;
CREATE POLICY canal_ler ON social.canal FOR SELECT TO app_api USING (social.pode_ler());
CREATE POLICY canal_atualizar ON social.canal FOR UPDATE TO app_api
  USING (social.pode_escrever()) WITH CHECK (social.pode_escrever());
CREATE POLICY metrica_ler ON social.metrica_diaria FOR SELECT TO app_api USING (social.pode_ler());
CREATE POLICY metrica_inserir ON social.metrica_diaria FOR INSERT TO app_api
  WITH CHECK (social.pode_escrever() AND registrado_por = app.usuario_atual());
CREATE POLICY metrica_atualizar ON social.metrica_diaria FOR UPDATE TO app_api
  USING (social.pode_escrever()) WITH CHECK (social.pode_escrever());
CREATE POLICY publicacao_ler ON social.publicacao FOR SELECT TO app_api USING (social.pode_ler());
CREATE POLICY publicacao_inserir ON social.publicacao FOR INSERT TO app_api
  WITH CHECK (social.pode_escrever() AND registrado_por = app.usuario_atual());
CREATE POLICY publicacao_atualizar ON social.publicacao FOR UPDATE TO app_api
  USING (social.pode_escrever()) WITH CHECK (social.pode_escrever());
CREATE POLICY publicacao_remover ON social.publicacao FOR DELETE TO app_api USING (social.pode_escrever());

REVOKE ALL ON social.canal, social.metrica_diaria, social.publicacao FROM PUBLIC;
GRANT SELECT ON social.canal, social.metrica_diaria, social.publicacao TO app_api;
GRANT UPDATE (handle, nome, url, ativo) ON social.canal TO app_api;
GRANT INSERT (canal_id, data, seguidores, impressoes, alcance, visualizacoes, interacoes, cliques, registrado_por),
      UPDATE (seguidores, impressoes, alcance, visualizacoes, interacoes, cliques)
  ON social.metrica_diaria TO app_api;
GRANT INSERT (canal_id, titulo, formato, publicado_em, impressoes, alcance, curtidas, comentarios,
              compartilhamentos, salvamentos, url_externa, registrado_por),
      UPDATE (titulo, formato, publicado_em, impressoes, alcance, curtidas, comentarios,
              compartilhamentos, salvamentos, url_externa),
      DELETE
  ON social.publicacao TO app_api;
