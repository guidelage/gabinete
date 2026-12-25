-- 0059_mesa_troca_de_tipo: o tipo de um card passa a poder ser trocado depois de criado (Flow30, PR #110).
--
-- 1. O app_api ganha UPDATE (tipo_demanda_id). Até aqui o tipo só era escolhido na criação.
-- 2. Card concluído ou cancelado não troca de tipo (o resultado do SLA e a conclusão já são história).
-- 3. Sair de um tipo com revisão obrigatória para um sem revisão (ou sem tipo) é só da coordenação da área: sem isso,
--    bastaria trocar o tipo para concluir direto, sem passar por "em revisão". Vale para quem age como pessoa.
-- 4. O prazo automático (SLA) é refeito com a política do tipo novo, ancorado na CRIAÇÃO do card e reaplicando os
--    eventos gravados (primeira ação e pausas continuam contando). O prazo interno e o externo nunca são tocados.
--    As datas novas saem num passo só, sem passar por NULL: data que não muda não dispensa alerta não lido.
-- 5. Auditoria: `tarefa.mudar_tipo`, só com ids, área e as duas bandeiras de revisão.
-- 6. Alerta de SLA dispensado porque o vencimento mudou pode voltar: se a mesma data voltar a valer (tipo A, B e A de
--    novo, ou calendário desfeito), a rodada notifica outra vez. A linha do livro fica, e com ela o que já foi lido.
--
-- Expand: a versão anterior da API continua funcionando (ela não envia tipo_demanda_id no PATCH).

GRANT UPDATE (tipo_demanda_id) ON mesa.tarefa TO app_api;

-- A conta do SLA sobre uma LINHA (e não sobre o card já gravado), para o gatilho BEFORE usar a mesma regra do recálculo.
-- Repete os passos de mesa.tarefa_sla sobre os eventos gravados. p_de/p_para/p_quando: a transição do próprio UPDATE em
-- curso, que ainda não tem evento. SECURITY INVOKER: a RLS de mesa.evento_tarefa vale para quem chama.
CREATE FUNCTION mesa.sla_recalcular_linha(t mesa.tarefa, p_de text DEFAULT NULL, p_para text DEFAULT NULL,
                                          p_quando timestamptz DEFAULT NULL)
RETURNS TABLE (sla_vence_em date, sla_primeira_acao_vence_em date, sla_primeira_acao_em timestamptz,
               sla_primeira_acao_resultado text, sla_pausado_du integer, sla_pausado_desde timestamptz,
               sla_resultado text)
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  ev record; v_base date; v_hoje date; v_p integer;
  r_vence date; r_pvence date; r_pem timestamptz; r_pres text; r_pausa integer := 0; r_desde timestamptz; r_res text;
BEGIN
  IF t.sla_iniciado_em IS NOT NULL THEN
    v_base := core.primeiro_dia_util(core.data_local(t.sla_iniciado_em));
    IF t.sla_conclusao_du IS NOT NULL THEN r_vence := core.somar_dias_uteis(v_base, t.sla_conclusao_du); END IF;
    IF t.sla_primeira_acao_du IS NOT NULL THEN r_pvence := core.somar_dias_uteis(v_base, t.sla_primeira_acao_du); END IF;
  END IF;

  FOR ev IN SELECT x.de, x.para, x.quando
              FROM (SELECT e.de, e.para, e.quando, e.id, 0 AS ordem FROM mesa.evento_tarefa e
                     WHERE e.tarefa_id = t.id AND e.de IS NOT NULL
                    UNION ALL
                    SELECT p_de, p_para, p_quando, NULL, 1 WHERE p_para IS NOT NULL) x
             ORDER BY x.ordem, x.quando, x.id LOOP
    v_hoje := core.data_local(ev.quando);
    IF ev.de = 'aguardando_terceiro' AND r_desde IS NOT NULL THEN                                   -- (a)
      v_p := core.dias_uteis_entre(core.data_local(r_desde), v_hoje);
      r_pausa := r_pausa + v_p;
      IF r_vence IS NOT NULL THEN r_vence := core.somar_dias_uteis(r_vence, v_p); END IF;
      r_desde := NULL;
    END IF;
    IF ev.para = 'aguardando_terceiro' THEN r_desde := ev.quando; END IF;                           -- (b)
    IF ev.para = 'em_andamento' AND r_pem IS NULL THEN                                              -- (c)
      r_pem := ev.quando;
      IF r_pvence IS NOT NULL THEN r_pres := CASE WHEN v_hoje <= r_pvence THEN 'no_prazo' ELSE 'estourado' END; END IF;
    END IF;
    IF ev.para = 'concluido' AND r_vence IS NOT NULL THEN                                           -- (d)
      r_res := CASE WHEN v_hoje <= r_vence THEN 'no_prazo' ELSE 'estourado' END;
    END IF;
    IF ev.para = 'cancelado' THEN
      IF t.sla_politica_id IS NOT NULL THEN r_res := 'cancelado'; END IF;
      IF r_pem IS NULL AND r_pvence IS NOT NULL THEN r_pres := 'cancelado'; END IF;
    END IF;
  END LOOP;

  RETURN QUERY SELECT r_vence, r_pvence, r_pem, r_pres, r_pausa, r_desde, r_res;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.sla_recalcular_linha(mesa.tarefa, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.sla_recalcular_linha(mesa.tarefa, text, text, timestamptz) TO app_api;

-- mesa.sla_recalcular (0011) passa a ser a mesma conta sobre o card gravado. Assinatura e GRANTs não mudam.
CREATE OR REPLACE FUNCTION mesa.sla_recalcular(p_tarefa uuid)
RETURNS TABLE (sla_vence_em date, sla_primeira_acao_vence_em date, sla_primeira_acao_em timestamptz,
               sla_primeira_acao_resultado text, sla_pausado_du integer, sla_pausado_desde timestamptz,
               sla_resultado text)
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE t mesa.tarefa%ROWTYPE;
BEGIN
  SELECT * INTO t FROM mesa.tarefa x WHERE x.id = p_tarefa;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Card não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN QUERY SELECT * FROM mesa.sla_recalcular_linha(t);
END
$fn$;

-- Antes de gravar. Roda depois de "tarefa_antes", "tarefa_regras" e "tarefa_sla" (ordem alfabética dos gatilhos BEFORE):
-- já vê a versão nova, fotografa a política do tipo novo, como o INSERT faz, e calcula as datas. SECURITY DEFINER para o
-- recálculo ler o histórico inteiro do card.
CREATE FUNCTION mesa.tarefa_tipo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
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
  NEW.sla_alerta_pct := NULL; NEW.sla_iniciado_em := NULL;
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
  SELECT n.sla_vence_em, n.sla_primeira_acao_vence_em, n.sla_primeira_acao_em, n.sla_primeira_acao_resultado,
         n.sla_pausado_du, n.sla_pausado_desde, n.sla_resultado
    INTO NEW.sla_vence_em, NEW.sla_primeira_acao_vence_em, NEW.sla_primeira_acao_em, NEW.sla_primeira_acao_resultado,
         NEW.sla_pausado_du, NEW.sla_pausado_desde, NEW.sla_resultado
    FROM mesa.sla_recalcular_linha(
           NEW,
           CASE WHEN NEW.status IS DISTINCT FROM OLD.status THEN OLD.status END,
           CASE WHEN NEW.status IS DISTINCT FROM OLD.status THEN NEW.status END,
           NEW.atualizado_em) n;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.tarefa_tipo() FROM PUBLIC;
CREATE TRIGGER tarefa_tipo_gravar BEFORE UPDATE ON mesa.tarefa
  FOR EACH ROW WHEN (OLD.tipo_demanda_id IS DISTINCT FROM NEW.tipo_demanda_id)
  EXECUTE FUNCTION mesa.tarefa_tipo();

-- Depois de gravar: só a auditoria.
CREATE FUNCTION mesa.tarefa_tipo_depois() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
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

-- Alerta que pode voltar --------------------------------------------------------------------------------------------
-- Antes, a linha do livro bloqueava para sempre o mesmo (card, relógio, nível, vencimento). Apagá-la levaria em cascata
-- as notificações já lidas: em vez disso, ela é marcada, e a rodada seguinte a reaproveita.
ALTER TABLE mesa.sla_alerta ADD COLUMN dispensado_em timestamptz;
COMMENT ON COLUMN mesa.sla_alerta.dispensado_em IS
  'Quando o vencimento deste alerta deixou de valer. Se voltar a valer, mesa.sla_alertas_gerar notifica de novo.';

CREATE OR REPLACE FUNCTION mesa.tarefa_dispensar_alertas() RETURNS trigger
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
  -- O alerta do vencimento que deixou de valer pode sair de novo se a mesma data voltar (0059).
  UPDATE mesa.sla_alerta a SET dispensado_em = app.agora()
   WHERE a.tarefa_id = NEW.id AND a.dispensado_em IS NULL
     AND ((a.relogio = 'primeira_acao' AND NEW.sla_primeira_acao_vence_em IS DISTINCT FROM OLD.sla_primeira_acao_vence_em
           AND a.vence_em IS DISTINCT FROM NEW.sla_primeira_acao_vence_em)
       OR (a.relogio = 'conclusao' AND NEW.sla_vence_em IS DISTINCT FROM OLD.sla_vence_em
           AND a.vence_em IS DISTINCT FROM NEW.sla_vence_em));
  RETURN NULL;
END
$fn$;

CREATE OR REPLACE FUNCTION mesa.sla_alertas_gerar(p_limite integer DEFAULT 500) RETURNS integer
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

    v_alerta := NULL;
    INSERT INTO mesa.sla_alerta AS a (tarefa_id, relogio, nivel, vence_em, gerado_em)
    VALUES (t.id, v_relogio, v_situacao, v_vence, app.agora())
    ON CONFLICT (tarefa_id, relogio, nivel, vence_em)
      DO UPDATE SET gerado_em = app.agora(), dispensado_em = NULL WHERE a.dispensado_em IS NOT NULL
    RETURNING a.id INTO v_alerta;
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
