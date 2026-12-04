-- 0018_mesa_notificacoes: central de notificações (sininho), @menções em comentários e "Seguir card" (ADR 0008).
--
-- Princípio: a notificação é um PONTEIRO, não conteúdo. Ela guarda só ids (quem, o quê, em qual card); o título do
-- card, a área e o nome de quem agiu vêm de um join ao vivo, sob a RLS de quem lê. Nada de texto de comentário, título
-- ou status gravado aqui, então não há o que vazar de um card Restrito nem o que ficar velho quando o card muda.
--
-- 1. core.sessao_consultar: valida a sessão SEM renovar a atividade. A rota de contagem do sininho é chamada a cada
--    minuto pela tela; com core.sessao_validar (que renova) o polling manteria a sessão viva até as 12 h e anularia a
--    inatividade de 30 min (achado S7 do STRIDE).
-- 2. mesa.usuario_ve_card(usuario, card): "o usuário X vê o card Y?" para QUALQUER usuário, não só o da sessão. As
--    políticas de RLS só sabem responder para app.usuario_atual(); notificar e mencionar precisam responder por outra
--    pessoa. É a MESMA regra de tarefa_ler (0005), reescrita com parâmetro; o teste de equivalência (7 perfis x cards)
--    compara a função com a RLS de verdade. SEM EXECUTE para app_api: com ela, qualquer pessoa descobriria o acesso
--    alheio (oráculo). Só gatilhos e funções SECURITY DEFINER a chamam.
-- 3. mesa.observador: quem acompanha cada card. `seguindo = false` é "silenciado": a linha FICA, para o auto-seguir
--    (sempre ON CONFLICT DO NOTHING) não reativar o que a pessoa desligou. Cada um enxerga e altera só a própria linha,
--    e só de card que vê. Teto de 200 por card, no banco (trava 7004). Nunca se apaga linha: deixar de seguir é UPDATE.
--    Auto-seguir: criador ao criar, responsável ao ser atribuído, quem comenta e quem é mencionado.
-- 4. mesa.comentario.mencionados: os ids que o autor marcou com @. Um gatilho BEFORE INSERT limpa a lista em silêncio
--    (tira duplicado, o próprio autor, usuário inexistente ou inativo e QUEM NÃO VÊ O CARD; corta em 10). A lista
--    gravada nunca volta pela API nem pode ser lida pelo app_api (SELECT por coluna): se voltasse, o autor descobriria
--    quem não vê o card comparando o que mandou com o que ficou.
-- 5. mesa.notificacao: o sino. Só mesa.notificar() (SECURITY DEFINER, chamada pelos gatilhos) grava. A pessoa só LÊ as
--    próprias e só altera `lida_em`. A leitura exige o card visível AGORA: perdeu o acesso (saiu da área, card virou
--    Restrito, compartilhamento revogado), a notificação some da lista e da contagem na hora, sem job.
--    Comentário e mudança de status não lidos se fundem numa linha só por (pessoa, card, tipo), com `contagem` e com o
--    autor, o comentário e o carimbo de ordenação do evento MAIS RECENTE (o item volta ao topo). Atribuição e menção
--    nunca se fundem.
--    Retenção: lida há mais de 30 dias ou qualquer uma com mais de 90 dias sai; teto de 200 por pessoa. A poda é
--    oportunista (dentro de notificar), pequena, indexada, e usa FOR UPDATE SKIP LOCKED: nunca espera lock de outra
--    transação. Na #36 o worker assume a poda por tempo.
--
-- Eventos que geram notificação (todos derivados de gatilhos, nunca da API):
--   atribuicao  o novo responsável (se não foi ele mesmo quem atribuiu);
--   mencao      cada mencionado válido do comentário;
--   comentario  quem segue o card (inclui criador e responsável pelo auto-seguir), menos o autor e os mencionados;
--   status      quem segue o card, menos quem mudou o status e o recém-atribuído.
--   Atribuição e menção chegam mesmo para quem silenciou o card (são diretas) e NÃO o fazem voltar a seguir.
-- O alerta de SLA (80% e estourado) NÃO entra aqui: sla_situacao é função do relógio, não evento; precisa do agendador
-- do worker (#36).
--
-- Auditoria (auditoria.registrar, só ids): tarefa.seguir e tarefa.deixar_de_seguir (só quando a PESSOA muda; o auto-seguir
-- deriva de eventos já auditados). Criar e ler notificação NÃO se audita: volume alto, derivado de eventos já auditados,
-- e um registro de "quem foi avisado" seria um grafo social. tarefa.comentar ganha `n_mencionados` (só a contagem).
--
-- Namespaces de pg_advisory_xact_lock(int, int) do projeto (o primeiro inteiro):
--   7001  mesa: WIP por responsável (0007)
--   7002  mesa: teto de links por card (0014)
--   7003  mesa: tetos de etiquetas e de anexos por card (0015, 0016)
--   7004  mesa: teto de observadores por card (segundo inteiro: hashtext(tarefa_id::text))

-- 1. Sessão: consultar sem renovar -------------------------------------------------------------------------------------
-- A mesma política de tempo de core.sessao_validar (0004), só que SEM o UPDATE: leitura pura.
CREATE FUNCTION core.sessao_consultar(p_token_hash bytea) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT s.usuario_id
    FROM core.sessao s
    JOIN core.usuario u ON u.id = s.usuario_id
   WHERE s.token_hash = p_token_hash
     AND s.revogada_em IS NULL
     AND now() < s.expira_em                                   -- vida máxima de 12 h
     AND now() < s.ultima_atividade_em + interval '30 minutes' -- inatividade de 30 min
     AND u.ativo                                               -- usuário desativado perde a sessão na hora
$fn$;
REVOKE ALL ON FUNCTION core.sessao_consultar(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.sessao_consultar(bytea) TO app_api;

-- 2. "O usuário X vê o card Y?" -------------------------------------------------------------------------------------
-- Espelha tarefa_ler (0005):
--   interno : chefia, deputado, o responsável, quem é membro ativo da área dona ou de área com quem o card foi
--             compartilhado;
--   restrito: chefia, deputado, o responsável, quem criou e coordenador ou assessor da área dona.
-- Usuário inativo nunca vê (a RLS não precisa dizer isso: usuário inativo não tem sessão). Card inexistente: falso.
CREATE FUNCTION mesa.usuario_ve_card(p_usuario uuid, p_tarefa uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce(
    (SELECT u.ativo AND (
        app.usuario_tem_papel(p_usuario, 'chefia')
        OR app.usuario_tem_papel(p_usuario, 'deputado')
        OR (t.confidencialidade = 'interno' AND (
              t.responsavel_id = p_usuario
              OR EXISTS (SELECT 1 FROM core.membro_area m
                          WHERE m.usuario_id = p_usuario AND m.ativo
                            AND (m.area_id = t.area_id
                                 OR EXISTS (SELECT 1 FROM mesa.compartilhamento c
                                             WHERE c.tarefa_id = t.id AND c.area_id = m.area_id)))))
        OR (t.confidencialidade = 'restrito' AND (
              t.responsavel_id = p_usuario
              OR t.criado_por = p_usuario
              OR EXISTS (SELECT 1 FROM core.membro_area m
                          WHERE m.usuario_id = p_usuario AND m.ativo AND m.area_id = t.area_id
                            AND m.papel_na_area IN ('coordenador', 'assessor')))))
       FROM mesa.tarefa t
       JOIN core.usuario u ON u.id = p_usuario
      WHERE t.id = p_tarefa),
    false)
$fn$;
REVOKE ALL ON FUNCTION mesa.usuario_ve_card(uuid, uuid) FROM PUBLIC;

-- 3. Observadores ----------------------------------------------------------------------------------------------------
CREATE TABLE mesa.observador (
  tarefa_id     uuid NOT NULL REFERENCES mesa.tarefa (id),
  usuario_id    uuid NOT NULL REFERENCES core.usuario (id),
  seguindo      boolean NOT NULL DEFAULT true,
  -- Quem escolheu: 'manual' (a pessoa) ou o motivo do auto-seguir. O app_api só insere com o padrão 'manual'.
  origem        text NOT NULL DEFAULT 'manual'
                  CHECK (origem IN ('manual', 'criador', 'responsavel', 'comentario', 'mencao')),
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tarefa_id, usuario_id)
);
CREATE INDEX observador_usuario_idx ON mesa.observador (usuario_id);
COMMENT ON TABLE mesa.observador IS
  'Quem acompanha cada card. seguindo=false é silenciado (a linha fica, para o auto-seguir não reativar). Até 200 por card.';

-- SECURITY DEFINER: a contagem do teto precisa enxergar TODAS as linhas do card, e a RLS do app_api mostra só a dele.
CREATE FUNCTION mesa.observador_antes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(7004, hashtext(NEW.tarefa_id::text));
    -- Quem já está na tabela não conta contra o teto (o INSERT ... ON CONFLICT cai aqui antes de achar o conflito).
    IF (SELECT count(*) FROM mesa.observador o WHERE o.tarefa_id = NEW.tarefa_id) >= 200
       AND NOT EXISTS (SELECT 1 FROM mesa.observador o
                        WHERE o.tarefa_id = NEW.tarefa_id AND o.usuario_id = NEW.usuario_id) THEN
      RAISE EXCEPTION 'Limite de 200 observadores por card'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'observador_teto_por_card';
    END IF;
    NEW.criado_em := now();
    NEW.atualizado_em := clock_timestamp();
  ELSE
    NEW.tarefa_id := OLD.tarefa_id;
    NEW.usuario_id := OLD.usuario_id;
    NEW.criado_em := OLD.criado_em;
    -- Só a pessoa muda `seguindo` (o auto-seguir nunca toca em linha existente): quem mudou escolheu, é manual.
    NEW.origem := CASE WHEN NEW.seguindo IS DISTINCT FROM OLD.seguindo THEN 'manual' ELSE OLD.origem END;
    NEW.atualizado_em := clock_timestamp();
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.observador_antes() FROM PUBLIC;
CREATE TRIGGER observador_antes_gravar BEFORE INSERT OR UPDATE ON mesa.observador
  FOR EACH ROW EXECUTE FUNCTION mesa.observador_antes();

CREATE FUNCTION mesa.auditar_observador() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  -- Só a escolha da PESSOA vira evento. O auto-seguir deriva de eventos que já são auditados (criar, atribuir, comentar).
  IF TG_OP = 'INSERT' AND NEW.origem <> 'manual' THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND NEW.seguindo IS NOT DISTINCT FROM OLD.seguindo THEN RETURN NULL; END IF;
  PERFORM auditoria.registrar(
    CASE WHEN NEW.seguindo THEN 'tarefa.seguir' ELSE 'tarefa.deixar_de_seguir' END,
    'mesa.observador', NEW.tarefa_id::text,
    jsonb_build_object('tarefa_id', NEW.tarefa_id, 'area_id', mesa.area_da_tarefa(NEW.tarefa_id)));
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.auditar_observador() FROM PUBLIC;
CREATE TRIGGER observador_auditar AFTER INSERT OR UPDATE ON mesa.observador
  FOR EACH ROW EXECUTE FUNCTION mesa.auditar_observador();

ALTER TABLE mesa.observador ENABLE ROW LEVEL SECURITY;
CREATE POLICY observador_ler ON mesa.observador FOR SELECT TO app_api USING (
  usuario_id = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = observador.tarefa_id));
CREATE POLICY observador_inserir ON mesa.observador FOR INSERT TO app_api WITH CHECK (
  usuario_id = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = observador.tarefa_id));
CREATE POLICY observador_atualizar ON mesa.observador FOR UPDATE TO app_api
  USING (usuario_id = app.usuario_atual()
         AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = observador.tarefa_id))
  WITH CHECK (usuario_id = app.usuario_atual()
              AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = observador.tarefa_id));

REVOKE ALL ON mesa.observador FROM PUBLIC;
GRANT SELECT ON mesa.observador TO app_api;
GRANT INSERT (tarefa_id, usuario_id, seguindo) ON mesa.observador TO app_api;  -- origem fica no padrão 'manual'
GRANT UPDATE (seguindo) ON mesa.observador TO app_api;                          -- sem DELETE: deixar de seguir é UPDATE

-- Auto-seguir: nunca falha (a ação que o causou, comentar ou atribuir, não pode quebrar por causa do teto) e nunca mexe
-- em linha existente (quem silenciou continua silenciado).
CREATE FUNCTION mesa.seguir_auto(p_tarefa uuid, p_usuario uuid, p_origem text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF p_usuario IS NULL OR NOT mesa.usuario_ve_card(p_usuario, p_tarefa) THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(7004, hashtext(p_tarefa::text));
  IF (SELECT count(*) FROM mesa.observador o WHERE o.tarefa_id = p_tarefa) >= 200 THEN RETURN; END IF;
  INSERT INTO mesa.observador (tarefa_id, usuario_id, seguindo, origem)
  VALUES (p_tarefa, p_usuario, true, p_origem)
  ON CONFLICT (tarefa_id, usuario_id) DO NOTHING;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.seguir_auto(uuid, uuid, text) FROM PUBLIC;

-- "N seguindo": só quem AINDA vê o card entra na conta, e só responde a quem vê o card (sem oráculo de existência).
CREATE FUNCTION mesa.contar_observadores(p_tarefa uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE WHEN mesa.usuario_ve_card(app.usuario_atual(), p_tarefa)
              THEN (SELECT count(*)::integer FROM mesa.observador o
                     WHERE o.tarefa_id = p_tarefa AND o.seguindo AND mesa.usuario_ve_card(o.usuario_id, p_tarefa))
         END
$fn$;
REVOKE ALL ON FUNCTION mesa.contar_observadores(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.contar_observadores(uuid) TO app_api;

-- 4. Menções ---------------------------------------------------------------------------------------------------------
ALTER TABLE mesa.comentario
  ADD COLUMN mencionados uuid[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT comentario_mencionados_teto CHECK (cardinality(mencionados) <= 10);
COMMENT ON COLUMN mesa.comentario.mencionados IS
  'Quem foi mencionado com @ e VÊ o card (gatilho de saneamento). Nunca sai pela API nem é legível pelo app_api.';

-- Os papéis de aplicação deixam de ler a tabela inteira: a lista de mencionados fica de fora do SELECT. As colunas
-- listadas são todas as que existiam antes.
REVOKE SELECT ON mesa.comentario FROM app_api, app_worker;
GRANT SELECT (id, tarefa_id, autor_id, texto, criado_em) ON mesa.comentario TO app_api, app_worker;

CREATE FUNCTION mesa.comentario_sanear_mencoes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  -- Silencioso de propósito: sem erro e sem eco, quem manda não descobre quem não vê o card.
  NEW.mencionados := coalesce((
    SELECT array_agg(s.id ORDER BY s.ordem)
      FROM (SELECT m.id, min(m.ordem) AS ordem
              FROM unnest(NEW.mencionados) WITH ORDINALITY AS m (id, ordem)
             WHERE m.id IS NOT NULL
               AND m.id <> NEW.autor_id
               AND mesa.usuario_ve_card(m.id, NEW.tarefa_id)
             GROUP BY m.id
             ORDER BY min(m.ordem)
             LIMIT 10) s), '{}'::uuid[]);
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.comentario_sanear_mencoes() FROM PUBLIC;
CREATE TRIGGER comentario_sanear_mencoes_antes BEFORE INSERT ON mesa.comentario
  FOR EACH ROW EXECUTE FUNCTION mesa.comentario_sanear_mencoes();

-- Auditoria do comentário (a função da 0014) ganha só a CONTAGEM de mencionados, nunca os ids nem o texto.
CREATE OR REPLACE FUNCTION mesa.auditar_comentario() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM auditoria.registrar('tarefa.comentar', 'mesa.comentario', NEW.id::text,
    jsonb_build_object('tarefa_id', NEW.tarefa_id, 'area_id', mesa.area_da_tarefa(NEW.tarefa_id),
                       'n_mencionados', cardinality(NEW.mencionados)));
  RETURN NULL;
END
$fn$;

-- Quem pode ser mencionado neste card: só quem TAMBÉM vê o card (e só a quem vê o card responde). Sem e-mail.
CREATE FUNCTION mesa.mencionaveis(p_tarefa uuid) RETURNS TABLE (id uuid, nome text, avatar_versao integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT p.id, p.nome, p.avatar_versao
    FROM core.pessoa p
   WHERE mesa.usuario_ve_card(app.usuario_atual(), p_tarefa)
     AND p.ativo
     AND p.id <> app.usuario_atual()
     AND mesa.usuario_ve_card(p.id, p_tarefa)
   ORDER BY lower(p.nome), p.id
   LIMIT 200
$fn$;
REVOKE ALL ON FUNCTION mesa.mencionaveis(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.mencionaveis(uuid) TO app_api;

-- 5. Notificações ----------------------------------------------------------------------------------------------------
CREATE TABLE mesa.notificacao (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id    uuid NOT NULL REFERENCES core.usuario (id),
  tipo          text NOT NULL CHECK (tipo IN ('atribuicao', 'mencao', 'comentario', 'status')),
  tarefa_id     uuid NOT NULL REFERENCES mesa.tarefa (id),
  -- Quem fez (do evento mais recente, nas fundidas). NULL: o sistema.
  autor_id      uuid REFERENCES core.usuario (id),
  -- Âncora do comentário (menção ou comentário): só o id, nunca o texto.
  comentario_id uuid REFERENCES mesa.comentario (id),
  -- Quantos eventos esta linha resume (comentario e status fundidos).
  contagem      smallint NOT NULL DEFAULT 1 CHECK (contagem BETWEEN 1 AND 999),
  criada_em     timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- A chave de ordenação do sino: sobe para "agora" quando uma notificação fundida recebe mais um evento.
  atualizada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  lida_em       timestamptz,
  CONSTRAINT notificacao_comentario_so_em_comentario_e_mencao CHECK (
    comentario_id IS NULL OR tipo IN ('mencao', 'comentario'))
);
CREATE INDEX notificacao_usuario_ordem_idx ON mesa.notificacao (usuario_id, atualizada_em DESC, id DESC);
CREATE INDEX notificacao_nao_lida_idx ON mesa.notificacao (usuario_id) WHERE lida_em IS NULL;
-- Uma só linha NÃO LIDA por (pessoa, card, tipo) de comentário ou status: é nela que o notificar() funde.
CREATE UNIQUE INDEX notificacao_agrupada_uq ON mesa.notificacao (usuario_id, tarefa_id, tipo)
  WHERE lida_em IS NULL AND tipo IN ('comentario', 'status');
COMMENT ON TABLE mesa.notificacao IS
  'Sino de cada pessoa: só ids (card, autor, comentário). Nunca texto, título nem status. Só mesa.notificar() grava.';

-- Marcar como lida: só `lida_em`, só de NULL para agora, e nunca de volta. O app_api só tem UPDATE em `lida_em`, mas o
-- gatilho garante a regra mesmo se alguém passar outro valor (ou NULL).
CREATE FUNCTION mesa.notificacao_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NEW.lida_em IS DISTINCT FROM OLD.lida_em THEN
    NEW.lida_em := coalesce(OLD.lida_em, clock_timestamp());
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.notificacao_antes() FROM PUBLIC;
CREATE TRIGGER notificacao_antes_atualizar BEFORE UPDATE ON mesa.notificacao
  FOR EACH ROW EXECUTE FUNCTION mesa.notificacao_antes();

ALTER TABLE mesa.notificacao ENABLE ROW LEVEL SECURITY;
CREATE POLICY notificacao_ler ON mesa.notificacao FOR SELECT TO app_api USING (
  usuario_id = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = notificacao.tarefa_id));
CREATE POLICY notificacao_marcar_lida ON mesa.notificacao FOR UPDATE TO app_api
  USING (usuario_id = app.usuario_atual()
         AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = notificacao.tarefa_id))
  WITH CHECK (usuario_id = app.usuario_atual());
REVOKE ALL ON mesa.notificacao FROM PUBLIC;
GRANT SELECT ON mesa.notificacao TO app_api;
GRANT UPDATE (lida_em) ON mesa.notificacao TO app_api;  -- sem INSERT e sem DELETE: só notificar() grava, só podar() apaga

-- Poda de UMA pessoa. FOR UPDATE SKIP LOCKED: se outra transação segura a linha (a pessoa marcando como lida, outro
-- comentário fundindo), a poda a PULA em vez de esperar; o que sobrar cai na próxima. Nunca apaga uma das 200 mais novas.
CREATE FUNCTION mesa.notificacao_podar(p_usuario uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  -- Vencidas: lidas há mais de 30 dias, ou qualquer uma com mais de 90 dias.
  DELETE FROM mesa.notificacao n
   WHERE n.id IN (SELECT x.id FROM mesa.notificacao x
                   WHERE x.usuario_id = p_usuario
                     AND (x.atualizada_em < now() - interval '90 days'
                          OR (x.lida_em IS NOT NULL AND x.lida_em < now() - interval '30 days'))
                   ORDER BY x.atualizada_em, x.id
                   LIMIT 25
                   FOR UPDATE SKIP LOCKED);
  -- Teto de 200 por pessoa: o que passa das 200 mais novas (a lista das 200 é lida SEM lock; só as excedentes travam).
  DELETE FROM mesa.notificacao n
   WHERE n.id IN (SELECT x.id FROM mesa.notificacao x
                   WHERE x.id IN (SELECT y.id FROM mesa.notificacao y
                                   WHERE y.usuario_id = p_usuario
                                   ORDER BY y.atualizada_em DESC, y.id DESC
                                   OFFSET 200)
                   ORDER BY x.atualizada_em, x.id
                   LIMIT 25
                   FOR UPDATE SKIP LOCKED);
END
$fn$;
REVOKE ALL ON FUNCTION mesa.notificacao_podar(uuid) FROM PUBLIC;

-- Quem grava notificação. Ignora o próprio autor (ninguém é avisado do que fez) e quem NÃO vê o card (a verificação é
-- da hora da criação; a RLS de leitura repete a regra a cada leitura). Não olha `seguindo`: quem decide se o evento
-- vale para quem silenciou é o gatilho que chama (atribuição e menção são diretas; o resto só vai a quem segue).
CREATE FUNCTION mesa.notificar(p_destinatario uuid, p_tipo text, p_tarefa uuid, p_autor uuid, p_comentario uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF p_destinatario IS NULL OR p_destinatario IS NOT DISTINCT FROM p_autor THEN RETURN; END IF;
  IF NOT mesa.usuario_ve_card(p_destinatario, p_tarefa) THEN RETURN; END IF;
  IF p_tipo IN ('comentario', 'status') THEN
    INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, comentario_id)
    VALUES (p_destinatario, p_tipo, p_tarefa, p_autor, p_comentario)
    ON CONFLICT (usuario_id, tarefa_id, tipo) WHERE lida_em IS NULL AND tipo IN ('comentario', 'status')
    DO UPDATE SET contagem = least(mesa.notificacao.contagem + 1, 999),
                  autor_id = EXCLUDED.autor_id,
                  comentario_id = EXCLUDED.comentario_id,
                  atualizada_em = clock_timestamp();
  ELSE
    INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, comentario_id)
    VALUES (p_destinatario, p_tipo, p_tarefa, p_autor, p_comentario);
  END IF;
  PERFORM mesa.notificacao_podar(p_destinatario);
END
$fn$;
REVOKE ALL ON FUNCTION mesa.notificar(uuid, text, uuid, uuid, uuid) FROM PUBLIC;

-- Gatilho do comentário: o autor passa a seguir; cada mencionado recebe `mencao` e passa a seguir; quem já segue (e
-- não foi mencionado) recebe `comentario`.
CREATE FUNCTION mesa.comentario_notificar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_id uuid;
BEGIN
  PERFORM mesa.seguir_auto(NEW.tarefa_id, NEW.autor_id, 'comentario');
  FOREACH v_id IN ARRAY NEW.mencionados LOOP
    PERFORM mesa.seguir_auto(NEW.tarefa_id, v_id, 'mencao');
    PERFORM mesa.notificar(v_id, 'mencao', NEW.tarefa_id, NEW.autor_id, NEW.id);
  END LOOP;
  FOR v_id IN
    SELECT o.usuario_id FROM mesa.observador o
     WHERE o.tarefa_id = NEW.tarefa_id AND o.seguindo
       AND o.usuario_id <> NEW.autor_id AND NOT (o.usuario_id = ANY (NEW.mencionados))
     ORDER BY o.usuario_id
  LOOP
    PERFORM mesa.notificar(v_id, 'comentario', NEW.tarefa_id, NEW.autor_id, NEW.id);
  END LOOP;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.comentario_notificar() FROM PUBLIC;
CREATE TRIGGER comentario_notificar_depois AFTER INSERT ON mesa.comentario
  FOR EACH ROW EXECUTE FUNCTION mesa.comentario_notificar();

-- Gatilho do card: criou (criador segue; responsável, se já veio, é atribuído); trocou o responsável (o novo é avisado
-- e segue); mudou o status (quem segue é avisado). `mesa.evento_tarefa` só guarda mudança de STATUS, não de
-- responsável, então o gatilho olha OLD e NEW do próprio card.
CREATE FUNCTION mesa.tarefa_notificar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_atribuido uuid;
  v_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM mesa.seguir_auto(NEW.id, NEW.criado_por, 'criador');
    IF NEW.responsavel_id IS NOT NULL THEN v_atribuido := NEW.responsavel_id; END IF;
  ELSIF NEW.responsavel_id IS NOT NULL AND NEW.responsavel_id IS DISTINCT FROM OLD.responsavel_id THEN
    v_atribuido := NEW.responsavel_id;
  END IF;

  IF v_atribuido IS NOT NULL THEN
    PERFORM mesa.seguir_auto(NEW.id, v_atribuido, 'responsavel');
    PERFORM mesa.notificar(v_atribuido, 'atribuicao', NEW.id, v_ator, NULL);
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    FOR v_id IN
      SELECT o.usuario_id FROM mesa.observador o
       WHERE o.tarefa_id = NEW.id AND o.seguindo
         AND o.usuario_id IS DISTINCT FROM v_ator
         AND o.usuario_id IS DISTINCT FROM v_atribuido  -- já recebeu a atribuição neste mesmo UPDATE
       ORDER BY o.usuario_id
    LOOP
      PERFORM mesa.notificar(v_id, 'status', NEW.id, v_ator, NULL);
    END LOOP;
  END IF;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.tarefa_notificar() FROM PUBLIC;
CREATE TRIGGER tarefa_notificar_depois AFTER INSERT OR UPDATE ON mesa.tarefa
  FOR EACH ROW EXECUTE FUNCTION mesa.tarefa_notificar();

-- 6. Cards que já existem: o criador e o responsável dos cards em aberto passam a seguir --------------------------------
-- Só quem ainda vê o card. Roda como dono da tabela; não gera notificação nem auditoria (origem diferente de 'manual').
INSERT INTO mesa.observador (tarefa_id, usuario_id, seguindo, origem)
SELECT t.id, t.criado_por, true, 'criador'
  FROM mesa.tarefa t
 WHERE t.status NOT IN ('concluido', 'cancelado') AND mesa.usuario_ve_card(t.criado_por, t.id)
ON CONFLICT (tarefa_id, usuario_id) DO NOTHING;
INSERT INTO mesa.observador (tarefa_id, usuario_id, seguindo, origem)
SELECT t.id, t.responsavel_id, true, 'responsavel'
  FROM mesa.tarefa t
 WHERE t.responsavel_id IS NOT NULL AND t.status NOT IN ('concluido', 'cancelado')
   AND mesa.usuario_ve_card(t.responsavel_id, t.id)
ON CONFLICT (tarefa_id, usuario_id) DO NOTHING;
