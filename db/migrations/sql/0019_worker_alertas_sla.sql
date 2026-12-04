-- 0019_worker_alertas_sla: o worker, o alerta de SLA no sininho e a retenção por tempo (ADR 0009). Sem canal externo.
--
-- 1. Papel novo `app_notificador`: é a identidade do processo `worker`. Ele NÃO tem SELECT em tabela nenhuma da
--    aplicação: só EXECUTE em duas funções SECURITY DEFINER com search_path fixo (gerar alertas e aplicar a retenção) e
--    o acesso às tabelas da fila. Quem decide o que lê, escreve e audita é o corpo dessas funções, não o processo.
--    A separação do `app_worker` é de propósito: o `app_worker` é o papel do S5 (formulário público e coletores), que
--    lê relato de cidadão em claro; o notificador é o que, a partir do #37, fala com a internet. Uma identidade só para
--    os dois juntaria "lê o que há de mais sensível" com "tem rota de saída".
-- 2. A fila (Procrastinate 3.12.0) mora no schema `procrastinate`, fora de `public` e de `mesa`. É uma EXCEÇÃO
--    CONSCIENTE à regra "toda tabela tem RLS" (test_endurecimento.py trava a lista): o SQL do pacote é de terceiros e
--    assume acesso irrestrito às próprias tabelas (SELECT ... FOR UPDATE SKIP LOCKED, funções de INVOKER), então o controle
--    é o GRANT, e só o `app_notificador` (e o dono) tem acesso. As tabelas guardam só ids e carimbos: o `args` de cada job
--    leva no máximo um número de agendamento, nunca texto, título nem dado de cidadão.
--    O SQL do pacote (db/migrations/sql/vendor/procrastinate-3.12.0-schema.sql) é aplicado pela revisão Alembic com
--    search_path = procrastinate; um teste compara o arquivo com o do pacote instalado, então subir a versão do
--    Procrastinate sem uma migration nova quebra o CI.
-- 3. `app_worker` FECHADO: sem leitura de comentário e sem nenhum acesso a card (título, descrição, cards restritos),
--    compartilhamento nem histórico de status. Hoje ele lia `mesa.comentario.texto` (0018) e todo `mesa.tarefa`
--    (política `tarefa_worker USING (true)`), sem precisar. O S5 reabre só o que precisar, com teste.
-- 4. Alerta de SLA (80% e estourado): `mesa.sla_alerta` é o livro de alertas já gerados, com UNIQUE
--    (card, relógio, nível, vencimento): inserir a chave e notificar numa só transação garante UM alerta no sininho mesmo
--    com duas réplicas, retry ou kill. O vencimento faz parte da chave de propósito: pausa e recálculo do calendário
--    mudam o vencimento e re-armam o alerta. Dois tipos novos em `mesa.notificacao`, `sla_atencao` e `sla_estourado`,
--    SEM fusão e sempre ponteiros (ids, relógio e o alerta; nunca texto), como no ADR 0008.
--    Destinatários (a situação vem de mesa.sla_situacao(), a fonte única da 0011):
--      atenção   : o responsável; sem responsável, os coordenadores da área dona;
--      estourado : o responsável, os coordenadores da área dona e a chefia.
--    Todos passam por mesa.usuario_ve_card() (card restrito só chega a quem o vê). Pausado, encerrado e sem política:
--    nada. A pessoa que passa a ser responsável DEPOIS do alerta não recebe o que já foi gerado (ela recebe a atribuição).
--    Ciclo de vida do alerta NÃO LIDO (o card encerrado continua visível na RLS, então sem isto o alerta ficaria no sino):
--      - o card encerra (concluído ou cancelado): some;
--      - o relógio deixa de valer (a primeira ação aconteceu) ou o vencimento muda (pausa, calendário): some, e o job
--        gera de novo, se ainda for o caso (re-arme);
--      - o alerta de estourado substitui o de atenção NÃO LIDO da mesma pessoa, card e relógio (sem duplicidade).
--    Alerta já LIDO fica (histórico) e sai pela retenção do ADR 0008.
-- 5. Auditoria agregada: `sla.alerta_gerar` (só a contagem `n`, quando n > 0) é gravada por auditoria.registrar() de
--    DENTRO da função SECURITY DEFINER. O app_notificador não tem EXECUTE em registrar() nem acesso a auditoria.evento.
-- 6. Retenção por tempo (ADR 0008: lida há mais de 30 dias, qualquer uma com mais de 90, teto de 200 por pessoa), em
--    lotes e com FOR UPDATE SKIP LOCKED, mais o livro de alertas de card encerrado há mais de 180 dias. 180 dias é prazo
--    TÉCNICO (o alerta é derivado e some do sino bem antes), não um prazo jurídico. A poda oportunista da 0018 continua
--    como segunda barreira.
--
-- Namespaces de pg_advisory_xact_lock(int, int) do projeto (o primeiro inteiro):
--   7001..7004  ver 0007, 0014, 0015, 0016 e 0018
--   7005        worker: execução única (segundo inteiro 1 = gerar alertas, 2 = retenção); só try-lock, nunca espera

-- 1. Papéis -----------------------------------------------------------------------------------------------------------
-- O papel é criado fora das migrations em staging e produção (Terraform) e por infra/db/init/01-roles.sql em dev. Se
-- faltar (banco antigo), nasce SEM LOGIN: quem opera dá o LOGIN e a senha.
DO $bloco$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_notificador') THEN
    CREATE ROLE app_notificador NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles
              WHERE rolname = 'app_notificador' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)) THEN
    RAISE EXCEPTION 'app_notificador não pode ter SUPERUSER, BYPASSRLS, CREATEROLE nem CREATEDB';
  END IF;
END
$bloco$;

-- 2. Schema da fila ---------------------------------------------------------------------------------------------------
-- O SQL do Procrastinate entra depois (revisão Alembic, com search_path = procrastinate). Tudo o que ele criar neste
-- schema, hoje e nas atualizações futuras do pacote, já nasce com o acesso do notificador e de ninguém mais.
CREATE SCHEMA procrastinate;
COMMENT ON SCHEMA procrastinate IS
  'Fila de jobs (Procrastinate 3.12.0). Sem RLS, de propósito: só o app_notificador acessa; guarda ids e carimbos, nunca texto.';
REVOKE ALL ON SCHEMA procrastinate FROM PUBLIC;
GRANT USAGE ON SCHEMA procrastinate TO app_notificador;
ALTER DEFAULT PRIVILEGES IN SCHEMA procrastinate GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_notificador;
ALTER DEFAULT PRIVILEGES IN SCHEMA procrastinate GRANT USAGE, SELECT ON SEQUENCES TO app_notificador;
ALTER DEFAULT PRIVILEGES IN SCHEMA procrastinate GRANT EXECUTE ON FUNCTIONS TO app_notificador;

-- 3. Fechar o app_worker ----------------------------------------------------------------------------------------------
-- Sem política não há linha: a política "tarefa_worker USING (true)" era o que abria o card inteiro. REVOKE ALL tira
-- também os privilégios por coluna (o SELECT por coluna do comentário, da 0018).
DROP POLICY tarefa_worker ON mesa.tarefa;
DROP POLICY compartilhamento_worker ON mesa.compartilhamento;
DROP POLICY comentario_worker ON mesa.comentario;
DROP POLICY evento_tarefa_worker ON mesa.evento_tarefa;
REVOKE ALL ON mesa.tarefa, mesa.compartilhamento, mesa.comentario, mesa.evento_tarefa FROM app_worker;
REVOKE ALL ON mesa.v_wip_por_pessoa FROM app_worker;
-- Nenhuma função de card sobra para ele. As DEFINER (area_da_tarefa, wip_em_andamento, pode_ser_responsavel) vazariam o
-- card, a carga de trabalho ou a lotação a quem conhece um id; as de INVOKER (SLA, prazo, etiqueta, checklist) não
-- funcionam sem tabela e só deixariam um GRANT morto. Fica só o que é dado de referência (tipo de demanda, transição,
-- política de SLA), que o S5 pode precisar e não identifica ninguém.
REVOKE EXECUTE ON FUNCTION
  mesa.area_da_tarefa(uuid), mesa.wip_em_andamento(uuid, uuid), mesa.pode_ser_responsavel(uuid, uuid),
  mesa.sla_recalcular(uuid), mesa.sla_relogio(mesa.tarefa), mesa.sla_situacao(mesa.tarefa),
  mesa.situacao_prazo(mesa.tarefa), mesa.pode_gerir_etiqueta(uuid), mesa.checklist_valido(jsonb)
  FROM app_worker;

-- 4. Alertas de SLA ---------------------------------------------------------------------------------------------------
ALTER TABLE mesa.notificacao DROP CONSTRAINT notificacao_tipo_check;
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_tipo_check
  CHECK (tipo IN ('atribuicao', 'mencao', 'comentario', 'status', 'sla_atencao', 'sla_estourado'));

-- O livro de alertas gerados. Sem GRANT para ninguém: só as funções DEFINER abaixo (dono das tabelas) leem e gravam.
CREATE TABLE mesa.sla_alerta (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tarefa_id uuid NOT NULL REFERENCES mesa.tarefa (id),
  relogio   text NOT NULL CHECK (relogio IN ('primeira_acao', 'conclusao')),
  nivel     text NOT NULL CHECK (nivel IN ('atencao', 'estourado')),
  -- O vencimento que estava valendo quando o alerta saiu: se ele mudar, o alerta é outro.
  vence_em  date NOT NULL,
  -- O relógio do banco (app.agora()), o mesmo do SLA: nos testes anda com app.agora_simulada.
  gerado_em timestamptz NOT NULL DEFAULT app.agora(),
  CONSTRAINT sla_alerta_chave UNIQUE (tarefa_id, relogio, nivel, vence_em)
);
COMMENT ON TABLE mesa.sla_alerta IS
  'Alertas de SLA já gerados (dedupe e ponteiro das notificações). Só ids, datas e enums. Some 180 dias depois do card encerrado.';
ALTER TABLE mesa.sla_alerta ENABLE ROW LEVEL SECURITY;  -- sem política e sem GRANT: só o dono (funções DEFINER) alcança
REVOKE ALL ON mesa.sla_alerta FROM PUBLIC;

-- A notificação de SLA aponta para o alerta e leva o relógio (a tela diz "primeira ação" ou "conclusão" sem join).
ALTER TABLE mesa.notificacao
  ADD COLUMN relogio       text CHECK (relogio IN ('primeira_acao', 'conclusao')),
  ADD COLUMN sla_alerta_id uuid REFERENCES mesa.sla_alerta (id) ON DELETE CASCADE,
  ADD CONSTRAINT notificacao_sla_coerente CHECK (
    CASE WHEN tipo IN ('sla_atencao', 'sla_estourado')
         THEN relogio IS NOT NULL AND sla_alerta_id IS NOT NULL AND autor_id IS NULL AND comentario_id IS NULL
         ELSE relogio IS NULL AND sla_alerta_id IS NULL
    END);
CREATE INDEX notificacao_sla_alerta_idx ON mesa.notificacao (sla_alerta_id) WHERE sla_alerta_id IS NOT NULL;
CREATE INDEX notificacao_sla_nao_lida_idx ON mesa.notificacao (tarefa_id)
  WHERE sla_alerta_id IS NOT NULL AND lida_em IS NULL;

-- Dispensa os alertas de SLA NÃO LIDOS de um card (e, se informado, só de um relógio). Interna.
CREATE FUNCTION mesa.sla_notificacoes_dispensar(p_tarefa uuid, p_relogio text DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_n integer;
BEGIN
  DELETE FROM mesa.notificacao n
   WHERE n.tarefa_id = p_tarefa AND n.sla_alerta_id IS NOT NULL AND n.lida_em IS NULL
     AND (p_relogio IS NULL OR n.relogio = p_relogio);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.sla_notificacoes_dispensar(uuid, text) FROM PUBLIC;

-- O ciclo de vida do alerta não lido acompanha o card, no mesmo instante e na mesma transação de quem mexeu nele:
-- encerrou, a primeira ação aconteceu ou o vencimento do relógio mudou (pausa, recálculo do calendário).
CREATE FUNCTION mesa.tarefa_dispensar_alertas() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NEW.status IN ('concluido', 'cancelado') THEN
    PERFORM mesa.sla_notificacoes_dispensar(NEW.id);
    RETURN NULL;
  END IF;
  IF (NEW.sla_primeira_acao_em IS NOT NULL AND OLD.sla_primeira_acao_em IS NULL)
     OR NEW.sla_primeira_acao_vence_em IS DISTINCT FROM OLD.sla_primeira_acao_vence_em THEN
    PERFORM mesa.sla_notificacoes_dispensar(NEW.id, 'primeira_acao');
  END IF;
  IF NEW.sla_vence_em IS DISTINCT FROM OLD.sla_vence_em THEN
    PERFORM mesa.sla_notificacoes_dispensar(NEW.id, 'conclusao');
  END IF;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.tarefa_dispensar_alertas() FROM PUBLIC;
CREATE TRIGGER tarefa_dispensar_alertas_depois AFTER UPDATE ON mesa.tarefa
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status
        OR OLD.sla_vence_em IS DISTINCT FROM NEW.sla_vence_em
        OR OLD.sla_primeira_acao_vence_em IS DISTINCT FROM NEW.sla_primeira_acao_vence_em
        OR OLD.sla_primeira_acao_em IS DISTINCT FROM NEW.sla_primeira_acao_em)
  EXECUTE FUNCTION mesa.tarefa_dispensar_alertas();

-- Grava o alerta de UMA pessoa. Só quem VÊ o card agora; o novo alerta substitui o NÃO LIDO anterior da mesma pessoa,
-- card e relógio (o de atenção cede ao de estourado). Interna.
CREATE FUNCTION mesa.notificar_sla(p_destinatario uuid, p_tipo text, p_tarefa uuid, p_relogio text, p_alerta uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF p_destinatario IS NULL OR NOT mesa.usuario_ve_card(p_destinatario, p_tarefa) THEN RETURN; END IF;
  DELETE FROM mesa.notificacao n
   WHERE n.usuario_id = p_destinatario AND n.tarefa_id = p_tarefa AND n.relogio = p_relogio
     AND n.sla_alerta_id IS NOT NULL AND n.lida_em IS NULL;
  INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, comentario_id, relogio, sla_alerta_id)
  VALUES (p_destinatario, p_tipo, p_tarefa, NULL, NULL, p_relogio, p_alerta);
  PERFORM mesa.notificacao_podar(p_destinatario);
END
$fn$;
REVOKE ALL ON FUNCTION mesa.notificar_sla(uuid, text, uuid, text, uuid) FROM PUBLIC;

-- A rodada de alertas. Devolve quantos alertas NOVOS gerou. Idempotente e segura com várias réplicas:
--   - só uma rodada por vez (try-lock; quem não consegue o lock devolve 0 na hora, sem esperar);
--   - o livro (UNIQUE) decide quem gerou: duas sessões na mesma chave nunca notificam duas vezes;
--   - cada alerta e as notificações dele andam na MESMA transação (kill no meio desfaz tudo, e a próxima rodada refaz).
-- p_limite corta o número de alertas por rodada; o que sobrar sai na seguinte (o livro tira da fila o que já saiu).
CREATE FUNCTION mesa.sla_alertas_gerar(p_limite integer DEFAULT 500) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  t mesa.tarefa%ROWTYPE;
  v_situacao text; v_relogio text; v_vence date; v_alerta uuid; v_pessoa uuid; v_n integer := 0;
BEGIN
  IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'p_limite fora de 1 a 5000' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT pg_try_advisory_xact_lock(7005, 1) THEN RETURN 0; END IF;

  FOR t IN SELECT x.* FROM mesa.tarefa x
            WHERE x.sla_politica_id IS NOT NULL AND x.status NOT IN ('concluido', 'cancelado')
            ORDER BY x.id
  LOOP
    v_situacao := mesa.sla_situacao(t);
    CONTINUE WHEN v_situacao IS NULL OR v_situacao NOT IN ('atencao', 'estourado');  -- no prazo e pausado não alertam
    v_relogio := mesa.sla_relogio(t);
    v_vence := CASE v_relogio WHEN 'primeira_acao' THEN t.sla_primeira_acao_vence_em ELSE t.sla_vence_em END;

    INSERT INTO mesa.sla_alerta (tarefa_id, relogio, nivel, vence_em, gerado_em)
    VALUES (t.id, v_relogio, v_situacao, v_vence, app.agora())
    ON CONFLICT (tarefa_id, relogio, nivel, vence_em) DO NOTHING
    RETURNING id INTO v_alerta;
    CONTINUE WHEN v_alerta IS NULL;  -- já gerado (por esta ou por outra rodada)
    v_n := v_n + 1;

    FOR v_pessoa IN
      SELECT p.id FROM (
        SELECT t.responsavel_id AS id
        UNION
        SELECT m.usuario_id
          FROM core.membro_area m
         WHERE m.area_id = t.area_id AND m.ativo AND m.papel_na_area = 'coordenador'
           AND (v_situacao = 'estourado' OR t.responsavel_id IS NULL)
        UNION
        SELECT g.usuario_id
          FROM core.papel_global g
         WHERE g.papel = 'chefia' AND g.ativo AND v_situacao = 'estourado') p
       WHERE p.id IS NOT NULL
       ORDER BY p.id
    LOOP
      PERFORM mesa.notificar_sla(v_pessoa, 'sla_' || v_situacao, t.id, v_relogio, v_alerta);
    END LOOP;
    EXIT WHEN v_n >= p_limite;
  END LOOP;

  -- Agregado e sem dado pessoal: a contagem. Gravado AQUI, como dono: o app_notificador não tem EXECUTE em
  -- auditoria.registrar() nem acesso a auditoria.evento (o ator é 'servico': não há usuário na transação).
  IF v_n > 0 THEN
    PERFORM auditoria.registrar('sla.alerta_gerar', 'mesa.sla_alerta', NULL,
      jsonb_build_object('n', v_n, 'papel_banco', session_user));
  END IF;
  RETURN v_n;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.sla_alertas_gerar(integer) FROM PUBLIC;

-- 5. Retenção ---------------------------------------------------------------------------------------------------------
-- Um lote (p_limite por categoria) por chamada; o worker repete enquanto a categoria vier cheia. Devolve quantas linhas
-- saíram de cada categoria. SKIP LOCKED: linha travada por outra transação (a pessoa marcando como lida, uma fusão) é
-- pulada e cai no lote seguinte.
CREATE FUNCTION mesa.retencao_manter(p_limite integer DEFAULT 1000) RETURNS TABLE (notificacoes integer, alertas integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_notificacoes integer := 0; v_alertas integer := 0; v_n integer;
BEGIN
  IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'p_limite fora de 1 a 10000' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT pg_try_advisory_xact_lock(7005, 2) THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;

  -- Notificações vencidas (ADR 0008): lida há mais de 30 dias, ou qualquer uma com mais de 90.
  DELETE FROM mesa.notificacao n
   WHERE n.id IN (SELECT x.id FROM mesa.notificacao x
                   WHERE x.atualizada_em < now() - interval '90 days'
                      OR (x.lida_em IS NOT NULL AND x.lida_em < now() - interval '30 days')
                   ORDER BY x.atualizada_em, x.id
                   LIMIT p_limite
                   FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_notificacoes := v_n;

  -- Teto de 200 por pessoa: o que passa das 200 mais novas (a lista é lida SEM lock; só as excedentes travam).
  DELETE FROM mesa.notificacao n
   WHERE n.id IN (SELECT x.id FROM mesa.notificacao x
                   WHERE x.id IN (SELECT r.id
                                    FROM (SELECT y.id, row_number() OVER (PARTITION BY y.usuario_id
                                                                          ORDER BY y.atualizada_em DESC, y.id DESC) AS pos
                                            FROM mesa.notificacao y) r
                                   WHERE r.pos > 200)
                   ORDER BY x.atualizada_em, x.id
                   LIMIT p_limite
                   FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_notificacoes := v_notificacoes + v_n;

  -- Livro de alertas de card encerrado há mais de 180 dias (prazo técnico). As notificações que ainda apontem para ele
  -- saem junto (ON DELETE CASCADE).
  DELETE FROM mesa.sla_alerta a
   WHERE a.id IN (SELECT s.id FROM mesa.sla_alerta s
                    JOIN mesa.tarefa t ON t.id = s.tarefa_id
                   WHERE t.status IN ('concluido', 'cancelado') AND t.atualizado_em < now() - interval '180 days'
                   ORDER BY s.gerado_em, s.id
                   LIMIT p_limite
                   FOR UPDATE OF s SKIP LOCKED);
  GET DIAGNOSTICS v_alertas = ROW_COUNT;

  RETURN QUERY SELECT v_notificacoes, v_alertas;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.retencao_manter(integer) FROM PUBLIC;

-- 6. O que o notificador pode ------------------------------------------------------------------------------------------
-- USAGE em mesa só para resolver o nome das duas funções: sem GRANT em tabela nenhuma de mesa, core ou auditoria.
GRANT USAGE ON SCHEMA mesa TO app_notificador;
GRANT EXECUTE ON FUNCTION mesa.sla_alertas_gerar(integer), mesa.retencao_manter(integer) TO app_notificador;
