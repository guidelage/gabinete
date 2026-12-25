-- 0059_mesa_troca_de_tipo: o tipo de um card passa a poder ser trocado depois de criado (Flow30, PR #110).
--
-- 1. O app_api ganha UPDATE (tipo_demanda_id). Até aqui o tipo só era escolhido na criação.
-- 2. Card concluído ou cancelado não troca de tipo (o resultado do SLA e a conclusão já são história).
-- 3. Sair de um tipo com revisão obrigatória para um sem revisão (ou sem tipo) é só da coordenação da área: sem isso,
--    bastaria trocar o tipo para concluir direto, sem passar por "em revisão". Vale para quem age como pessoa.
-- 4. O prazo automático (SLA) é refeito com a política do tipo novo, ancorado na CRIAÇÃO do card e reaplicando os
--    eventos gravados (primeira ação e pausas continuam contando). O prazo interno e o externo nunca são tocados.
-- 5. Auditoria: `tarefa.mudar_tipo`, só com ids, área e as duas bandeiras de revisão.
--
-- Expand: a versão anterior da API continua funcionando (ela não envia tipo_demanda_id no PATCH).

GRANT UPDATE (tipo_demanda_id) ON mesa.tarefa TO app_api;

-- Antes de gravar. Roda depois de "tarefa_antes", "tarefa_regras" e "tarefa_sla" (ordem alfabética dos gatilhos BEFORE):
-- já vê a versão nova e fotografa a política do tipo novo, como o INSERT faz. As datas saem no gatilho de depois.
CREATE FUNCTION mesa.tarefa_tipo() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_area uuid; v_revisava boolean; v_revisa boolean := false; v_pol mesa.politica_sla%ROWTYPE;
BEGIN
  IF OLD.status IN ('concluido', 'cancelado') THEN
    RAISE EXCEPTION 'Card encerrado não troca de tipo' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'tarefa_tipo_encerrado';
  END IF;
  IF NEW.tipo_demanda_id IS NOT NULL THEN
    SELECT td.area_id, td.exige_revisao INTO v_area, v_revisa
      FROM mesa.tipo_demanda td WHERE td.id = NEW.tipo_demanda_id;
    IF v_area IS DISTINCT FROM NEW.area_id THEN
      RAISE EXCEPTION 'O tipo de card é de outra área' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'tarefa_tipo_da_area';
    END IF;
  END IF;
  SELECT td.exige_revisao INTO v_revisava FROM mesa.tipo_demanda td WHERE td.id = OLD.tipo_demanda_id;
  IF coalesce(v_revisava, false) AND NOT coalesce(v_revisa, false)
     AND app.usuario_atual() IS NOT NULL AND NOT app.coordena_area(OLD.area_id) THEN
    RAISE EXCEPTION 'Só a coordenação da área tira a revisão obrigatória do card'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  NEW.sla_politica_id := NULL; NEW.sla_conclusao_du := NULL; NEW.sla_primeira_acao_du := NULL;
  NEW.sla_alerta_pct := NULL; NEW.sla_iniciado_em := NULL; NEW.sla_vence_em := NULL;
  NEW.sla_primeira_acao_vence_em := NULL;
  SELECT p.* INTO v_pol
    FROM mesa.tipo_demanda td JOIN mesa.politica_sla p ON p.id = td.politica_sla_id
   WHERE td.id = NEW.tipo_demanda_id AND p.ativa;
  IF FOUND AND (v_pol.conclusao_du IS NOT NULL OR v_pol.primeira_acao_du IS NOT NULL) THEN
    NEW.sla_politica_id := v_pol.id;
    NEW.sla_conclusao_du := v_pol.conclusao_du;
    NEW.sla_primeira_acao_du := v_pol.primeira_acao_du;
    NEW.sla_alerta_pct := v_pol.alerta_pct;
    NEW.sla_iniciado_em := NEW.criado_em;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.tarefa_tipo() FROM PUBLIC;
CREATE TRIGGER tarefa_tipo_gravar BEFORE UPDATE ON mesa.tarefa
  FOR EACH ROW WHEN (OLD.tipo_demanda_id IS DISTINCT FROM NEW.tipo_demanda_id)
  EXECUTE FUNCTION mesa.tarefa_tipo();

-- Depois de gravar: as datas do SLA saem de mesa.sla_recalcular (a mesma conta do recálculo de calendário). SECURITY
-- DEFINER porque o app_api não grava coluna sla_*. O WHERE evita um UPDATE sem mudança, que subiria a versão.
CREATE FUNCTION mesa.tarefa_tipo_depois() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  UPDATE mesa.tarefa t
     SET sla_vence_em = n.sla_vence_em,
         sla_primeira_acao_vence_em = n.sla_primeira_acao_vence_em,
         sla_primeira_acao_em = n.sla_primeira_acao_em,
         sla_primeira_acao_resultado = n.sla_primeira_acao_resultado,
         sla_pausado_du = n.sla_pausado_du,
         sla_pausado_desde = n.sla_pausado_desde,
         sla_resultado = n.sla_resultado
    FROM mesa.sla_recalcular(NEW.id) n
   WHERE t.id = NEW.id
     AND (t.sla_vence_em, t.sla_primeira_acao_vence_em, t.sla_primeira_acao_em, t.sla_primeira_acao_resultado,
          t.sla_pausado_du, t.sla_pausado_desde, t.sla_resultado)
         IS DISTINCT FROM
         (n.sla_vence_em, n.sla_primeira_acao_vence_em, n.sla_primeira_acao_em, n.sla_primeira_acao_resultado,
          n.sla_pausado_du, n.sla_pausado_desde, n.sla_resultado);
  PERFORM auditoria.registrar('tarefa.mudar_tipo', 'mesa.tarefa', NEW.id::text, jsonb_build_object(
    'area_id', NEW.area_id, 'de', OLD.tipo_demanda_id, 'para', NEW.tipo_demanda_id,
    'exige_revisao_de', coalesce((SELECT td.exige_revisao FROM mesa.tipo_demanda td WHERE td.id = OLD.tipo_demanda_id), false),
    'exige_revisao_para', coalesce((SELECT td.exige_revisao FROM mesa.tipo_demanda td WHERE td.id = NEW.tipo_demanda_id), false)));
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.tarefa_tipo_depois() FROM PUBLIC;
CREATE TRIGGER tarefa_tipo_depois AFTER UPDATE ON mesa.tarefa
  FOR EACH ROW WHEN (OLD.tipo_demanda_id IS DISTINCT FROM NEW.tipo_demanda_id)
  EXECUTE FUNCTION mesa.tarefa_tipo_depois();
