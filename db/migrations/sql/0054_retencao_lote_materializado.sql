-- 0054: retenção em lote determinística (corrige o bug da 0020, PR #37)
--
-- Problema. `mesa.retencao_manter` apagava em lotes com `DELETE ... WHERE id IN (SELECT ... LIMIT p_limite FOR UPDATE SKIP
-- LOCKED)`. O planejador pode transformar esse IN num Nested Loop Semi Join com o subselect no lado interno: ele é
-- reexecutado a cada linha externa, e o LockRows pula as linhas que o próprio comando já apagou, então cada rescan devolve
-- OUTRAS `p_limite` linhas e o comando passa do limite (7 linhas apagadas com limite 3, no plano forçado). Qual plano sai
-- depende das estatísticas da tabela (autovacuum), e por isso `test_retencao_do_outbox_em_lotes_e_com_limite_valido` falhava
-- de vez em quando com `[4, 3, 0, 0]` em vez de `[3, 3, 1, 0]`. O mesmo vale para o UPDATE que expira o outbox pendente.
--
-- Correção. O lote vira uma CTE `AS MATERIALIZED`: o subselect (com LIMIT e o lock) roda uma única vez, o resultado fica
-- fixo, e o DELETE/UPDATE só junta com ele. A assinatura e o tipo de retorno não mudam, então é CREATE OR REPLACE: o
-- `REVOKE FROM PUBLIC` e o `GRANT EXECUTE` do app_notificador (0019/0020) continuam valendo, e a matriz de privilégios não muda.
-- O comportamento (quem sai, em que ordem, o teto de 200 por pessoa, o lock de 7005/2) é o mesmo da 0020.

CREATE OR REPLACE FUNCTION mesa.retencao_manter(p_limite integer DEFAULT 1000)
RETURNS TABLE (notificacoes integer, alertas integer, saidas integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_notificacoes integer := 0; v_alertas integer := 0; v_saidas integer := 0; v_n integer;
        v_agora timestamptz := app.agora();
BEGIN
  IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'p_limite fora de 1 a 10000' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT pg_try_advisory_xact_lock(7005, 2) THEN
    RETURN QUERY SELECT 0, 0, 0;
    RETURN;
  END IF;

  -- Notificações vencidas (ADR 0008): lida há mais de 30 dias, ou qualquer uma com mais de 90.
  WITH alvo AS MATERIALIZED (
    SELECT x.id FROM mesa.notificacao x
     WHERE x.atualizada_em < now() - interval '90 days'
        OR (x.lida_em IS NOT NULL AND x.lida_em < now() - interval '30 days')
     ORDER BY x.atualizada_em, x.id
     LIMIT p_limite
       FOR UPDATE SKIP LOCKED
  )
  DELETE FROM mesa.notificacao AS n
   USING alvo
   WHERE n.id = alvo.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_notificacoes := v_n;

  -- Teto de 200 por pessoa: o que passa das 200 mais novas (a lista é lida SEM lock; só as excedentes travam).
  WITH alvo AS MATERIALIZED (
    SELECT x.id FROM mesa.notificacao x
     WHERE x.id IN (SELECT r.id
                      FROM (SELECT y.id, row_number() OVER (PARTITION BY y.usuario_id
                                                            ORDER BY y.atualizada_em DESC, y.id DESC) AS pos
                              FROM mesa.notificacao y) r
                     WHERE r.pos > 200)
     ORDER BY x.atualizada_em, x.id
     LIMIT p_limite
       FOR UPDATE SKIP LOCKED
  )
  DELETE FROM mesa.notificacao AS n
   USING alvo
   WHERE n.id = alvo.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_notificacoes := v_notificacoes + v_n;

  -- Livro de alertas de card encerrado há mais de 180 dias (prazo técnico). As notificações que ainda apontem para ele
  -- saem junto (ON DELETE CASCADE).
  WITH alvo AS MATERIALIZED (
    SELECT s.id FROM mesa.sla_alerta s
      JOIN mesa.tarefa t ON t.id = s.tarefa_id
     WHERE t.status IN ('concluido', 'cancelado') AND t.atualizado_em < now() - interval '180 days'
     ORDER BY s.gerado_em, s.id
     LIMIT p_limite
       FOR UPDATE OF s SKIP LOCKED
  )
  DELETE FROM mesa.sla_alerta AS a
   USING alvo
   WHERE a.id = alvo.id;
  GET DIAGNOSTICS v_alertas = ROW_COUNT;

  -- Saída externa pendente há mais de 2 dias expira (um aviso de dois dias atrás não serve mais, e é o que acontece quando o
  -- envio está desligado): vira `descartado` e sai com os demais depois dos 30 dias.
  WITH alvo AS MATERIALIZED (
    SELECT x.id FROM mesa.saida_externa x
     WHERE x.estado = 'pendente' AND x.criado_em < v_agora - interval '2 days'
       AND (x.reservado_ate IS NULL OR x.reservado_ate < v_agora)
     ORDER BY x.criado_em, x.id
     LIMIT p_limite
       FOR UPDATE SKIP LOCKED
  )
  UPDATE mesa.saida_externa AS s
     SET estado = 'descartado', motivo = 'expirado', concluido_em = v_agora, reserva = NULL, reservado_ate = NULL
    FROM alvo
   WHERE s.id = alvo.id;

  -- Enviado e descartado saem com 30 dias; falhou, com 90 (ficam mais tempo para quem investiga).
  WITH alvo AS MATERIALIZED (
    SELECT x.id FROM mesa.saida_externa x
     WHERE (x.estado IN ('enviado', 'descartado') AND x.concluido_em < v_agora - interval '30 days')
        OR (x.estado = 'falhou' AND x.concluido_em < v_agora - interval '90 days')
     ORDER BY x.concluido_em, x.id
     LIMIT p_limite
       FOR UPDATE SKIP LOCKED
  )
  DELETE FROM mesa.saida_externa AS s
   USING alvo
   WHERE s.id = alvo.id;
  GET DIAGNOSTICS v_saidas = ROW_COUNT;

  RETURN QUERY SELECT v_notificacoes, v_alertas, v_saidas;
END
$fn$;
