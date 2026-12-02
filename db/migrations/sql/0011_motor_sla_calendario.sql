-- 0011_motor_sla_calendario: calendário oficial com fonte em cada linha e o motor de SLA da Mesa, todo no banco.
--
-- 1. core.calendario ganha abrangência, natureza e a fonte legal (texto e link) em cada linha. core.calendario_ano
--    marca os anos carregados: SLA que cai num ano sem carga é "calendário provisório", nunca um dia útil inventado.
--    Toda mudança no calendário vira evento de auditoria e recalcula o SLA dos cards ABERTOS (nunca os encerrados).
-- 2. Dia = data em America/Sao_Paulo; vira à meia-noite de São Paulo; sem corte por horário de expediente.
--    Dia-base = primeiro dia útil igual ou posterior à data de criação; vencimento = base + n dias úteis.
-- 3. Relógios do card, com a política FOTOGRAFADA na criação (mudar a política depois só vale para cards novos):
--    primeira ação (cumprida na primeira entrada em "em_andamento") e conclusão. "Aguardando terceiro" pausa a
--    conclusão: ao sair da pausa, somam-se os dias úteis em (data da pausa, data da retomada] e o vencimento anda o
--    mesmo tanto. Prioridade não muda o SLA. Prazo externo (lei) nunca pausa e nunca é calculado aqui.
-- 4. O gatilho calcula passo a passo; mesa.sla_recalcular(tarefa) refaz tudo a partir de mesa.evento_tarefa
--    (imutável). As duas usam o MESMO relógio: o evento passa a gravar, em "quando", o carimbo que o gatilho usou.
-- 5. Situação do momento (no prazo, atenção, estourado, pausado) só por mesa.sla_situacao(), no banco: uma fonte só.
--    Atenção: dias úteis consumidos (n - restantes) >= teto(alerta_pct * n / 100), em que "restantes" são os dias
--    úteis depois de hoje até o vencimento. Assim n = 0, 1 ou 2 viram atenção no próprio dia do vencimento.
-- 6. Relógio simulado SÓ para testes: app.agora() lê app.agora_simulada apenas quando a sessão foi aberta por um
--    superusuário (session_user). O app_api loga como ele mesmo e nunca consegue mudar a hora do banco.
--
-- Os sla_* continuam fora dos GRANTs de coluna do app_api (0007): ninguém da aplicação escreve o SLA.

-- 1. Relógio -----------------------------------------------------------------------------------------------------
-- NULL fora de sessão de superusuário: o valor do GUC é ignorado (qualquer papel consegue escrever um GUC "app.*").
CREATE FUNCTION app.agora_simulada() RETURNS timestamptz
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v text := nullif(current_setting('app.agora_simulada', true), '');
BEGIN
  IF v IS NOT NULL AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = session_user AND r.rolsuper) THEN
    RETURN v::timestamptz;
  END IF;
  RETURN NULL;
END
$fn$;

CREATE FUNCTION app.agora() RETURNS timestamptz
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT coalesce(app.agora_simulada(), clock_timestamp()) $fn$;

CREATE FUNCTION core.data_local(ts timestamptz) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT (ts AT TIME ZONE 'America/Sao_Paulo')::date $fn$;

-- 2. Calendário ----------------------------------------------------------------------------------------------------
-- Falha de propósito se já houver linha sem fonte: toda data do calendário precisa de fonte citada.
ALTER TABLE core.calendario
  ADD COLUMN abrangencia text NOT NULL CHECK (abrangencia IN ('nacional', 'estadual_rj', 'municipal_rio', 'alerj')),
  ADD COLUMN natureza    text NOT NULL CHECK (natureza IN ('feriado', 'ponto_facultativo', 'dia_util_excepcional')),
  ADD COLUMN fonte       text NOT NULL CHECK (length(btrim(fonte)) BETWEEN 5 AND 500),
  ADD COLUMN fonte_url   text NOT NULL CHECK (fonte_url ~ '^https://[^[:space:]]+$'),
  ADD COLUMN carregado_em timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT calendario_util_coerente CHECK (util = (natureza = 'dia_util_excepcional'));
COMMENT ON TABLE core.calendario IS
  'Exceções ao calendário (sem linha = segunda a sexta úteis). Cada linha cita a norma e o link. Ponto facultativo só com ato da ALERJ.';

CREATE TABLE core.calendario_ano (
  ano          smallint PRIMARY KEY CHECK (ano BETWEEN 2000 AND 2100),
  fontes       text NOT NULL CHECK (length(btrim(fontes)) > 0),
  observacao   text NOT NULL DEFAULT '',
  carregado_em timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE core.calendario_ano IS 'Anos com o calendário carregado. Vencimento em ano ausente = calendário provisório.';
GRANT SELECT ON core.calendario_ano TO app_api, app_worker;

CREATE FUNCTION core.primeiro_dia_util(d date) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT CASE WHEN core.eh_dia_util(d) THEN d ELSE core.somar_dias_uteis(d, 1) END $fn$;

-- Dias úteis em (a, b]: exclui a, inclui b. Zero quando b <= a.
CREATE FUNCTION core.dias_uteis_entre(a date, b date) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT count(*)::integer
    FROM generate_series((a + 1)::timestamp, b::timestamp, interval '1 day') AS g(dia)
   WHERE core.eh_dia_util(g.dia::date)
$fn$;

CREATE FUNCTION core.calendario_confirmado(de date, ate date) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT de IS NULL OR ate IS NULL OR NOT EXISTS (
    SELECT 1 FROM generate_series(extract(year FROM least(de, ate))::integer, extract(year FROM greatest(de, ate))::integer) AS a(ano)
     WHERE NOT EXISTS (SELECT 1 FROM core.calendario_ano c WHERE c.ano = a.ano))
$fn$;

REVOKE ALL ON FUNCTION app.agora_simulada(), app.agora(), core.data_local(timestamptz), core.primeiro_dia_util(date),
  core.dias_uteis_entre(date, date), core.calendario_confirmado(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agora_simulada(), app.agora(), core.data_local(timestamptz), core.primeiro_dia_util(date),
  core.dias_uteis_entre(date, date), core.calendario_confirmado(date, date) TO app_api, app_worker;

-- 3. Colunas novas do SLA no card -----------------------------------------------------------------------------------
ALTER TABLE mesa.tarefa
  ADD COLUMN sla_conclusao_du            integer CHECK (sla_conclusao_du >= 0),
  ADD COLUMN sla_primeira_acao_du        integer CHECK (sla_primeira_acao_du >= 0),
  ADD COLUMN sla_alerta_pct              smallint CHECK (sla_alerta_pct BETWEEN 1 AND 100),
  ADD COLUMN sla_primeira_acao_vence_em  date,
  ADD COLUMN sla_primeira_acao_em        timestamptz,
  ADD COLUMN sla_primeira_acao_resultado text CHECK (sla_primeira_acao_resultado IN ('no_prazo', 'estourado', 'cancelado')),
  ADD COLUMN sla_pausado_du              integer NOT NULL DEFAULT 0 CHECK (sla_pausado_du >= 0),
  ADD COLUMN sla_resultado               text CHECK (sla_resultado IN ('no_prazo', 'estourado', 'cancelado'));

-- 4. Gatilhos do card ----------------------------------------------------------------------------------------------
-- tarefa_antes (0001), com duas mudanças: o carimbo vem de app.agora() (o mesmo que o evento grava), e um UPDATE que
-- só mexe no SLA (recálculo do banco depois de mudar o calendário) não sobe a versão nem o carimbo. A pausa saiu
-- daqui e foi para mesa.tarefa_sla.
CREATE OR REPLACE FUNCTION mesa.tarefa_antes() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_exige_revisao boolean; v_checklist jsonb;
  c_sla constant text[] := ARRAY['sla_vence_em', 'sla_primeira_acao_vence_em', 'sla_primeira_acao_em',
                                 'sla_primeira_acao_resultado', 'sla_pausado_du', 'sla_pausado_desde', 'sla_resultado'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('backlog', 'a_fazer') THEN
      RAISE EXCEPTION 'Card novo começa em backlog ou a_fazer' USING ERRCODE = 'check_violation';
    END IF;
    -- Relógio simulado (só em sessão de superusuário, nos testes): a criação também anda com ele.
    NEW.criado_em := coalesce(app.agora_simulada(), NEW.criado_em);
    RETURN NEW;
  END IF;

  IF to_jsonb(NEW) <> to_jsonb(OLD) AND (to_jsonb(NEW) - c_sla) = (to_jsonb(OLD) - c_sla) THEN
    RETURN NEW;  -- só o SLA mudou: recálculo do banco, sem versão nova
  END IF;

  NEW.versao := OLD.versao + 1;
  NEW.atualizado_em := app.agora();

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT EXISTS (SELECT 1 FROM mesa.transicao_permitida t WHERE t.de = OLD.status AND t.para = NEW.status) THEN
      RAISE EXCEPTION 'Transição de status não permitida: % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'concluido' THEN
      SELECT td.exige_revisao, td.checklist_pronto INTO v_exige_revisao, v_checklist
        FROM mesa.tipo_demanda td WHERE td.id = NEW.tipo_demanda_id;
      IF coalesce(v_exige_revisao, false) AND OLD.status <> 'em_revisao' THEN
        RAISE EXCEPTION 'Este tipo de card só conclui depois de "em revisão" (nada sai sem aprovação humana)'
          USING ERRCODE = 'check_violation';
      END IF;
      IF v_checklist IS NOT NULL AND jsonb_array_length(v_checklist) > 0 AND NOT (NEW.checklist_marcado @> v_checklist) THEN
        RAISE EXCEPTION 'Checklist de pronto incompleto para este tipo de card' USING ERRCODE = 'check_violation';
      END IF;
      NEW.concluido_em := NEW.atualizado_em;  -- sempre o relógio do banco: ninguém retroage a data de conclusão
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

-- O passo do SLA. Roda por último entre os BEFORE ("tarefa_antes" < "tarefa_regras" < "tarefa_sla"): já vê a transição
-- validada e o carimbo. mesa.sla_recalcular repete exatamente estes passos sobre os eventos gravados.
CREATE FUNCTION mesa.tarefa_sla() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_area uuid; v_pol mesa.politica_sla%ROWTYPE; v_base date; v_hoje date; v_p integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- O SLA é sempre do banco: o que vier no INSERT é descartado.
    NEW.sla_politica_id := NULL; NEW.sla_conclusao_du := NULL; NEW.sla_primeira_acao_du := NULL;
    NEW.sla_alerta_pct := NULL; NEW.sla_iniciado_em := NULL; NEW.sla_vence_em := NULL;
    NEW.sla_primeira_acao_vence_em := NULL; NEW.sla_primeira_acao_em := NULL; NEW.sla_primeira_acao_resultado := NULL;
    NEW.sla_pausado_du := 0; NEW.sla_pausado_desde := NULL; NEW.sla_resultado := NULL;
    IF NEW.tipo_demanda_id IS NOT NULL THEN
      SELECT td.area_id INTO v_area FROM mesa.tipo_demanda td WHERE td.id = NEW.tipo_demanda_id;
      IF v_area IS DISTINCT FROM NEW.area_id THEN
        RAISE EXCEPTION 'O tipo de card é de outra área' USING ERRCODE = 'check_violation', CONSTRAINT = 'tarefa_tipo_da_area';
      END IF;
      SELECT p.* INTO v_pol
        FROM mesa.tipo_demanda td JOIN mesa.politica_sla p ON p.id = td.politica_sla_id
       WHERE td.id = NEW.tipo_demanda_id AND p.ativa;
      IF FOUND AND (v_pol.conclusao_du IS NOT NULL OR v_pol.primeira_acao_du IS NOT NULL) THEN
        v_base := core.primeiro_dia_util(core.data_local(NEW.criado_em));
        NEW.sla_politica_id := v_pol.id;
        NEW.sla_conclusao_du := v_pol.conclusao_du;
        NEW.sla_primeira_acao_du := v_pol.primeira_acao_du;
        NEW.sla_alerta_pct := v_pol.alerta_pct;
        NEW.sla_iniciado_em := NEW.criado_em;
        IF v_pol.conclusao_du IS NOT NULL THEN NEW.sla_vence_em := core.somar_dias_uteis(v_base, v_pol.conclusao_du); END IF;
        IF v_pol.primeira_acao_du IS NOT NULL THEN
          NEW.sla_primeira_acao_vence_em := core.somar_dias_uteis(v_base, v_pol.primeira_acao_du);
        END IF;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  v_hoje := core.data_local(NEW.atualizado_em);

  -- (a) Saída da pausa: os dias úteis em (data da pausa, data de hoje] empurram o vencimento da conclusão.
  IF OLD.status = 'aguardando_terceiro' AND OLD.sla_pausado_desde IS NOT NULL THEN
    v_p := core.dias_uteis_entre(core.data_local(OLD.sla_pausado_desde), v_hoje);
    NEW.sla_pausado_du := OLD.sla_pausado_du + v_p;
    IF OLD.sla_vence_em IS NOT NULL THEN NEW.sla_vence_em := core.somar_dias_uteis(OLD.sla_vence_em, v_p); END IF;
    NEW.sla_pausado_desde := NULL;
  END IF;
  -- (b) Entrada na pausa.
  IF NEW.status = 'aguardando_terceiro' THEN
    NEW.sla_pausado_desde := NEW.atualizado_em;
  END IF;
  -- (c) Primeira ação: a primeira entrada em andamento.
  IF NEW.status = 'em_andamento' AND OLD.sla_primeira_acao_em IS NULL THEN
    NEW.sla_primeira_acao_em := NEW.atualizado_em;
    IF OLD.sla_primeira_acao_vence_em IS NOT NULL THEN
      NEW.sla_primeira_acao_resultado :=
        CASE WHEN v_hoje <= OLD.sla_primeira_acao_vence_em THEN 'no_prazo' ELSE 'estourado' END;
    END IF;
  END IF;
  -- (d) Encerramento: congela. Cancelar fecha também a primeira ação que nunca aconteceu (não fica pendente).
  IF NEW.status = 'concluido' AND NEW.sla_vence_em IS NOT NULL THEN
    NEW.sla_resultado := CASE WHEN v_hoje <= NEW.sla_vence_em THEN 'no_prazo' ELSE 'estourado' END;
  END IF;
  IF NEW.status = 'cancelado' THEN
    IF OLD.sla_politica_id IS NOT NULL THEN NEW.sla_resultado := 'cancelado'; END IF;
    IF OLD.sla_primeira_acao_em IS NULL AND OLD.sla_primeira_acao_vence_em IS NOT NULL THEN
      NEW.sla_primeira_acao_resultado := 'cancelado';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER tarefa_sla_gravar BEFORE INSERT OR UPDATE ON mesa.tarefa
  FOR EACH ROW EXECUTE FUNCTION mesa.tarefa_sla();

-- tarefa_depois (0009), com uma mudança: o evento grava em "quando" o mesmo carimbo do card (criado_em ou
-- atualizado_em), para o recálculo partir exatamente do relógio que o gatilho usou.
CREATE OR REPLACE FUNCTION mesa.tarefa_depois() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_de text; v_motivo text; v_campos text[] := '{}'; v_detalhe jsonb;
BEGIN
  v_de := CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END;
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    v_motivo := nullif(current_setting('app.motivo', true), '');
    INSERT INTO mesa.evento_tarefa (tarefa_id, de, para, quem, motivo, quando)
    VALUES (NEW.id, v_de, NEW.status, app.usuario_atual(), v_motivo,
            CASE WHEN TG_OP = 'INSERT' THEN NEW.criado_em ELSE NEW.atualizado_em END);
    PERFORM auditoria.registrar(
      CASE WHEN TG_OP = 'INSERT' THEN 'tarefa.criar' ELSE 'tarefa.mover' END,
      'mesa.tarefa', NEW.id::text,
      jsonb_build_object('de', v_de, 'para', NEW.status, 'area_id', NEW.area_id));
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.titulo IS DISTINCT FROM OLD.titulo THEN v_campos := array_append(v_campos, 'titulo'); END IF;
    IF NEW.descricao IS DISTINCT FROM OLD.descricao THEN v_campos := array_append(v_campos, 'descricao'); END IF;
    IF NEW.responsavel_id IS DISTINCT FROM OLD.responsavel_id THEN v_campos := array_append(v_campos, 'responsavel_id'); END IF;
    IF NEW.prioridade IS DISTINCT FROM OLD.prioridade THEN v_campos := array_append(v_campos, 'prioridade'); END IF;
    IF NEW.tamanho IS DISTINCT FROM OLD.tamanho THEN v_campos := array_append(v_campos, 'tamanho'); END IF;
    IF NEW.prazo_interno IS DISTINCT FROM OLD.prazo_interno THEN v_campos := array_append(v_campos, 'prazo_interno'); END IF;
    IF (NEW.prazo_externo, NEW.prazo_externo_base_legal, NEW.prazo_externo_url)
       IS DISTINCT FROM (OLD.prazo_externo, OLD.prazo_externo_base_legal, OLD.prazo_externo_url) THEN
      v_campos := array_append(v_campos, 'prazo_externo');
    END IF;
    IF NEW.checklist_marcado IS DISTINCT FROM OLD.checklist_marcado THEN v_campos := array_append(v_campos, 'checklist_marcado'); END IF;
    IF NEW.checklist IS DISTINCT FROM OLD.checklist THEN v_campos := array_append(v_campos, 'checklist'); END IF;
    IF NEW.confidencialidade IS DISTINCT FROM OLD.confidencialidade THEN
      v_campos := array_append(v_campos, 'confidencialidade');
    END IF;
    IF cardinality(v_campos) > 0 THEN
      v_detalhe := jsonb_build_object('campos', to_jsonb(v_campos), 'area_id', NEW.area_id);
      IF NEW.responsavel_id IS DISTINCT FROM OLD.responsavel_id THEN
        v_detalhe := v_detalhe || jsonb_build_object('responsavel', jsonb_build_object(
          'de', OLD.responsavel_id, 'para', NEW.responsavel_id));
      END IF;
      IF NEW.confidencialidade IS DISTINCT FROM OLD.confidencialidade THEN
        v_detalhe := v_detalhe || jsonb_build_object('confidencialidade', jsonb_build_object(
          'de', OLD.confidencialidade, 'para', NEW.confidencialidade));
      END IF;
      PERFORM auditoria.registrar('tarefa.editar', 'mesa.tarefa', NEW.id::text, v_detalhe);
    END IF;
  END IF;
  RETURN NULL;
END
$fn$;

-- 5. Recálculo a partir dos eventos ---------------------------------------------------------------------------------
-- SECURITY INVOKER: quem chama só recalcula card que vê (RLS de mesa.tarefa e mesa.evento_tarefa).
CREATE FUNCTION mesa.sla_recalcular(p_tarefa uuid)
RETURNS TABLE (sla_vence_em date, sla_primeira_acao_vence_em date, sla_primeira_acao_em timestamptz,
               sla_primeira_acao_resultado text, sla_pausado_du integer, sla_pausado_desde timestamptz,
               sla_resultado text)
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  t mesa.tarefa%ROWTYPE; ev record; v_base date; v_hoje date; v_p integer;
  r_vence date; r_pvence date; r_pem timestamptz; r_pres text; r_pausa integer := 0; r_desde timestamptz; r_res text;
BEGIN
  SELECT * INTO t FROM mesa.tarefa x WHERE x.id = p_tarefa;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Card não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  IF t.sla_iniciado_em IS NOT NULL THEN
    v_base := core.primeiro_dia_util(core.data_local(t.sla_iniciado_em));
    IF t.sla_conclusao_du IS NOT NULL THEN r_vence := core.somar_dias_uteis(v_base, t.sla_conclusao_du); END IF;
    IF t.sla_primeira_acao_du IS NOT NULL THEN r_pvence := core.somar_dias_uteis(v_base, t.sla_primeira_acao_du); END IF;
  END IF;

  FOR ev IN SELECT e.de, e.para, e.quando FROM mesa.evento_tarefa e
             WHERE e.tarefa_id = p_tarefa AND e.de IS NOT NULL ORDER BY e.quando, e.id LOOP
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

-- Qual relógio vale agora: a primeira ação enquanto não acontece, depois a conclusão.
CREATE FUNCTION mesa.sla_relogio(t mesa.tarefa) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE
    WHEN t.sla_politica_id IS NULL OR t.status IN ('concluido', 'cancelado') THEN NULL
    WHEN t.sla_primeira_acao_vence_em IS NOT NULL AND t.sla_primeira_acao_em IS NULL THEN 'primeira_acao'
    WHEN t.sla_vence_em IS NOT NULL THEN 'conclusao'
  END
$fn$;

-- Situação do relógio que vale agora. Encerrado ou sem política: NULL (o resultado fica em sla_*_resultado).
CREATE FUNCTION mesa.sla_situacao(t mesa.tarefa) RETURNS text
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_relogio text := mesa.sla_relogio(t); v_vence date; v_n integer; v_hoje date; v_restantes integer;
BEGIN
  IF v_relogio IS NULL THEN RETURN NULL; END IF;
  IF t.status = 'aguardando_terceiro' THEN RETURN 'pausado'; END IF;
  IF v_relogio = 'primeira_acao' THEN
    v_vence := t.sla_primeira_acao_vence_em; v_n := t.sla_primeira_acao_du;
  ELSE
    v_vence := t.sla_vence_em; v_n := t.sla_conclusao_du;
  END IF;
  v_hoje := core.data_local(app.agora());
  IF v_hoje > v_vence THEN RETURN 'estourado'; END IF;
  v_restantes := core.dias_uteis_entre(v_hoje, v_vence);
  IF v_n - v_restantes >= ceil(t.sla_alerta_pct * v_n / 100.0) THEN RETURN 'atencao'; END IF;
  RETURN 'no_prazo';
END
$fn$;

REVOKE ALL ON FUNCTION mesa.sla_recalcular(uuid), mesa.sla_relogio(mesa.tarefa), mesa.sla_situacao(mesa.tarefa) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.sla_recalcular(uuid), mesa.sla_relogio(mesa.tarefa), mesa.sla_situacao(mesa.tarefa)
  TO app_api, app_worker;

-- 6. Calendário mudou: recalcula os cards abertos e audita -----------------------------------------------------------
-- SECURITY DEFINER (dono das tabelas, política tarefa_dono): o recálculo alcança todo card aberto, de qualquer área.
-- Só os sla_* mudam, então tarefa_antes não sobe a versão. Encerrados nunca são tocados.
CREATE FUNCTION mesa.sla_recalcular_abertos() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_n integer;
BEGIN
  WITH novo AS (
    SELECT t.id, r.*
      FROM mesa.tarefa t, LATERAL mesa.sla_recalcular(t.id) r
     WHERE t.sla_politica_id IS NOT NULL AND t.status NOT IN ('concluido', 'cancelado'))
  UPDATE mesa.tarefa t
     SET sla_vence_em = n.sla_vence_em,
         sla_primeira_acao_vence_em = n.sla_primeira_acao_vence_em,
         sla_primeira_acao_em = n.sla_primeira_acao_em,
         sla_primeira_acao_resultado = n.sla_primeira_acao_resultado,
         sla_pausado_du = n.sla_pausado_du,
         sla_pausado_desde = n.sla_pausado_desde,
         sla_resultado = n.sla_resultado
    FROM novo n
   WHERE t.id = n.id
     AND (t.sla_vence_em, t.sla_primeira_acao_vence_em, t.sla_primeira_acao_em, t.sla_primeira_acao_resultado,
          t.sla_pausado_du, t.sla_pausado_desde, t.sla_resultado)
         IS DISTINCT FROM
         (n.sla_vence_em, n.sla_primeira_acao_vence_em, n.sla_primeira_acao_em, n.sla_primeira_acao_resultado,
          n.sla_pausado_du, n.sla_pausado_desde, n.sla_resultado);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN
    PERFORM auditoria.registrar('sla.recalcular', 'mesa.tarefa', NULL,
      jsonb_build_object('motivo', 'calendario', 'cards', v_n, 'papel_banco', session_user));
  END IF;
  RETURN v_n;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.sla_recalcular_abertos() FROM PUBLIC;

-- Auditoria de cada linha do calendário (a norma e o link são públicos: vão no detalhe) e recálculo por comando.
CREATE FUNCTION core.auditar_calendario() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_linha jsonb;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    PERFORM auditoria.registrar('calendario.truncar', TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME, NULL,
      jsonb_build_object('operacao', TG_OP, 'papel_banco', current_user));
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN
    v_linha := to_jsonb(OLD);
  ELSE
    v_linha := to_jsonb(NEW);
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'carregado_em') = (to_jsonb(OLD) - 'carregado_em') THEN
    RETURN NULL;  -- recarga idêntica: nada a registrar
  END IF;
  PERFORM auditoria.registrar(
    CASE TG_OP WHEN 'INSERT' THEN 'calendario.incluir' WHEN 'UPDATE' THEN 'calendario.alterar' ELSE 'calendario.remover' END,
    TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME,
    coalesce(v_linha ->> 'data', v_linha ->> 'ano'),
    jsonb_build_object('operacao', TG_OP, 'papel_banco', current_user) || (v_linha - 'carregado_em' - 'observacao'));
  RETURN NULL;
END
$fn$;

CREATE FUNCTION core.calendario_mudou() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM mesa.sla_recalcular_abertos();
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION core.auditar_calendario(), core.calendario_mudou() FROM PUBLIC;

CREATE TRIGGER calendario_auditar AFTER INSERT OR UPDATE OR DELETE ON core.calendario
  FOR EACH ROW EXECUTE FUNCTION core.auditar_calendario();
CREATE TRIGGER calendario_auditar_truncate AFTER TRUNCATE ON core.calendario
  FOR EACH STATEMENT EXECUTE FUNCTION core.auditar_calendario();
CREATE TRIGGER calendario_ano_auditar AFTER INSERT OR UPDATE OR DELETE ON core.calendario_ano
  FOR EACH ROW EXECUTE FUNCTION core.auditar_calendario();
CREATE TRIGGER calendario_ano_auditar_truncate AFTER TRUNCATE ON core.calendario_ano
  FOR EACH STATEMENT EXECUTE FUNCTION core.auditar_calendario();
CREATE TRIGGER calendario_recalcular_sla AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON core.calendario
  FOR EACH STATEMENT EXECUTE FUNCTION core.calendario_mudou();
