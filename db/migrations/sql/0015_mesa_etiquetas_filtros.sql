-- 0015_mesa_etiquetas_filtros: Mesa v1, parte 2 (etiquetas e situação de prazo para os filtros).
--
-- 1. Etiquetas (mesa.etiqueta): da área (area_id) ou do gabinete inteiro (area_id nulo).
--    - Cria e desativa: a coordenação da área (app.coordena_area, que inclui a chefia) para a etiqueta da área; só a
--      chefia para a do gabinete. Ninguém apaga nem renomeia: etiqueta em uso é DESATIVADA (ativa = false). Deixa de
--      aparecer para novas marcações, mas continua nos cards que já a têm, e dali sai normalmente. Pode ser reativada.
--    - Nome de 1 a 40 caracteres, ao menos um que não seja branco, sem branco nas pontas, sem caractere de controle e
--      em NFC. Único por área SEM diferenciar maiúsculas, também entre as do gabinete: o índice usa NULLS NOT
--      DISTINCT (senão duas linhas com area_id nulo nunca colidem) e lower() com a colação pg_c_utf8, que conhece
--      maiúsculas fora do ASCII ("AÇÃO" e "ação" colidem em qualquer locale do servidor).
--    - Cor de uma lista fechada de 8 (os pares de tokens da IDENTIDADE). O nome sempre aparece escrito junto.
--    - Catálogo: todo usuário da API lê (como os tipos de card). O nome da etiqueta não é lugar de dado de cidadão.
-- 2. Etiquetas do card (mesa.tarefa_etiqueta): aplica e remove quem escreve na área do card; lê quem vê o card.
--    O banco recusa: etiqueta desativada, etiqueta de outra área (só a da área do card ou a do gabinete) e mais de 10
--    por card (advisory lock, namespace 7003, contra a corrida entre duas marcações).
-- 3. Auditoria só com ids (nunca o nome): etiqueta.criar, etiqueta.desativar, etiqueta.reativar,
--    tarefa.etiqueta_aplicar, tarefa.etiqueta_remover.
-- 4. mesa.situacao_prazo(tarefa): a situação de prazo dos filtros, calculada no banco para a listagem e o resumo
--    usarem a MESMA regra. Encerrado: nula. Aberto:
--    - 'sem_prazo': sem prazo interno, sem prazo externo e sem relógio de SLA;
--    - 'atrasado':  SLA estourado, ou o prazo mais cedo (interno ou externo) antes de hoje;
--    - 'atencao':   não atrasado, e SLA em atenção ou o prazo mais cedo de hoje até 2 dias corridos;
--    - 'em_dia':    o resto.
--    "Hoje" é core.data_local(app.agora()), o mesmo relógio do SLA.
--
-- Namespaces de pg_advisory_xact_lock(int, int) do projeto (o primeiro inteiro):
--   7001  mesa: WIP por responsável (0007)
--   7002  mesa: teto de links por card (0014)
--   7003  mesa: teto de etiquetas por card (segundo inteiro: hashtext(tarefa_id::text))

-- 1. Etiqueta ----------------------------------------------------------------------------------------------------
CREATE TABLE mesa.etiqueta (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  area_id    uuid REFERENCES core.area (id),
  nome       text NOT NULL,
  cor        text NOT NULL,
  ativa      boolean NOT NULL DEFAULT true,
  criado_por uuid NOT NULL REFERENCES core.usuario (id),
  criado_em  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT etiqueta_nome_valido CHECK (
    char_length(nome) BETWEEN 1 AND 40
    AND nome ~ '[^[:space:]]'
    AND nome !~ '^[[:space:]]|[[:space:]]$'
    AND nome !~ '[[:cntrl:]]'
    AND nome IS NFC NORMALIZED),
  CONSTRAINT etiqueta_cor_valida CHECK (
    cor IN ('cinza', 'azul', 'ciano', 'verde', 'amarelo', 'laranja', 'vermelho', 'roxo'))
);
CREATE UNIQUE INDEX etiqueta_nome_unico ON mesa.etiqueta (area_id, lower(btrim(nome) COLLATE "pg_c_utf8"))
  NULLS NOT DISTINCT;
COMMENT ON TABLE mesa.etiqueta IS
  'Etiquetas da Mesa: da área ou do gabinete (area_id nulo). Desativa, nunca apaga. Nome único por área sem caixa.';

CREATE FUNCTION mesa.auditar_etiqueta() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.ativa IS NOT DISTINCT FROM OLD.ativa THEN
    RETURN NULL;
  END IF;
  PERFORM auditoria.registrar(
    CASE WHEN TG_OP = 'INSERT' THEN 'etiqueta.criar'
         WHEN NEW.ativa THEN 'etiqueta.reativar'
         ELSE 'etiqueta.desativar' END,
    'mesa.etiqueta', NEW.id::text,
    jsonb_build_object('area_id', NEW.area_id, 'cor', NEW.cor));
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.auditar_etiqueta() FROM PUBLIC;
CREATE TRIGGER etiqueta_auditar AFTER INSERT OR UPDATE ON mesa.etiqueta
  FOR EACH ROW EXECUTE FUNCTION mesa.auditar_etiqueta();

-- Quem gere a etiqueta (cria, desativa, reativa): a do gabinete, só a chefia; a da área, quem coordena a área.
CREATE FUNCTION mesa.pode_gerir_etiqueta(p_area uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE WHEN p_area IS NULL THEN app.tem_papel('chefia') ELSE app.coordena_area(p_area) END
$fn$;
REVOKE ALL ON FUNCTION mesa.pode_gerir_etiqueta(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.pode_gerir_etiqueta(uuid) TO app_api, app_worker;

ALTER TABLE mesa.etiqueta ENABLE ROW LEVEL SECURITY;
CREATE POLICY etiqueta_ler ON mesa.etiqueta FOR SELECT TO app_api USING (true);
CREATE POLICY etiqueta_criar ON mesa.etiqueta FOR INSERT TO app_api WITH CHECK (
  criado_por = app.usuario_atual() AND mesa.pode_gerir_etiqueta(area_id));
CREATE POLICY etiqueta_mudar ON mesa.etiqueta FOR UPDATE TO app_api
  USING (mesa.pode_gerir_etiqueta(area_id)) WITH CHECK (mesa.pode_gerir_etiqueta(area_id));

REVOKE ALL ON mesa.etiqueta FROM PUBLIC;
GRANT SELECT ON mesa.etiqueta TO app_api;
GRANT INSERT (area_id, nome, cor, criado_por), UPDATE (ativa) ON mesa.etiqueta TO app_api;

-- 2. Etiquetas do card -------------------------------------------------------------------------------------------
CREATE TABLE mesa.tarefa_etiqueta (
  tarefa_id   uuid NOT NULL REFERENCES mesa.tarefa (id),
  etiqueta_id uuid NOT NULL REFERENCES mesa.etiqueta (id),
  criado_por  uuid NOT NULL REFERENCES core.usuario (id),
  criado_em   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tarefa_id, etiqueta_id)
);
-- O filtro por etiqueta parte da etiqueta (EXISTS ... etiqueta_id = ANY): índice pelo outro lado da chave.
CREATE INDEX tarefa_etiqueta_etiqueta_idx ON mesa.tarefa_etiqueta (etiqueta_id, tarefa_id);
COMMENT ON TABLE mesa.tarefa_etiqueta IS
  'Etiquetas aplicadas ao card: só ativas, da área do card ou do gabinete; até 10 por card.';

-- SECURITY INVOKER de propósito: o card é lido sob a RLS de quem marca. Card que a pessoa não vê não passa por
-- nenhuma regra aqui (a RLS de inserir recusa depois), para o erro não revelar a área de um card invisível.
CREATE FUNCTION mesa.tarefa_etiqueta_antes() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_area uuid; v_etiqueta mesa.etiqueta;
BEGIN
  SELECT t.area_id INTO v_area FROM mesa.tarefa t WHERE t.id = NEW.tarefa_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_etiqueta FROM mesa.etiqueta e WHERE e.id = NEW.etiqueta_id;
  IF NOT FOUND THEN
    RETURN NEW; -- a chave estrangeira recusa
  END IF;
  IF NOT v_etiqueta.ativa THEN
    RAISE EXCEPTION 'Etiqueta desativada não marca card novo'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tarefa_etiqueta_ativa';
  END IF;
  IF v_etiqueta.area_id IS NOT NULL AND v_etiqueta.area_id <> v_area THEN
    RAISE EXCEPTION 'Etiqueta de outra área'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tarefa_etiqueta_mesma_area';
  END IF;
  PERFORM pg_advisory_xact_lock(7003, hashtext(NEW.tarefa_id::text));
  IF (SELECT count(*) FROM mesa.tarefa_etiqueta te WHERE te.tarefa_id = NEW.tarefa_id) >= 10 THEN
    RAISE EXCEPTION 'Limite de 10 etiquetas por card'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tarefa_etiqueta_teto';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.tarefa_etiqueta_antes() FROM PUBLIC;
CREATE TRIGGER tarefa_etiqueta_antes_inserir BEFORE INSERT ON mesa.tarefa_etiqueta
  FOR EACH ROW EXECUTE FUNCTION mesa.tarefa_etiqueta_antes();

CREATE FUNCTION mesa.auditar_tarefa_etiqueta() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v mesa.tarefa_etiqueta;
BEGIN
  IF TG_OP = 'DELETE' THEN v := OLD; ELSE v := NEW; END IF;
  PERFORM auditoria.registrar(
    CASE TG_OP WHEN 'INSERT' THEN 'tarefa.etiqueta_aplicar' ELSE 'tarefa.etiqueta_remover' END,
    'mesa.tarefa_etiqueta', v.tarefa_id::text,
    jsonb_build_object('tarefa_id', v.tarefa_id, 'area_id', mesa.area_da_tarefa(v.tarefa_id),
                       'etiqueta_id', v.etiqueta_id));
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.auditar_tarefa_etiqueta() FROM PUBLIC;
CREATE TRIGGER tarefa_etiqueta_auditar AFTER INSERT OR DELETE ON mesa.tarefa_etiqueta
  FOR EACH ROW EXECUTE FUNCTION mesa.auditar_tarefa_etiqueta();

ALTER TABLE mesa.tarefa_etiqueta ENABLE ROW LEVEL SECURITY;
CREATE POLICY tarefa_etiqueta_ler ON mesa.tarefa_etiqueta FOR SELECT TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = tarefa_etiqueta.tarefa_id));
CREATE POLICY tarefa_etiqueta_aplicar ON mesa.tarefa_etiqueta FOR INSERT TO app_api WITH CHECK (
  criado_por = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t
               WHERE t.id = tarefa_etiqueta.tarefa_id AND app.pode_escrever_area(t.area_id)));
CREATE POLICY tarefa_etiqueta_remover ON mesa.tarefa_etiqueta FOR DELETE TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t
           WHERE t.id = tarefa_etiqueta.tarefa_id AND app.pode_escrever_area(t.area_id)));

REVOKE ALL ON mesa.tarefa_etiqueta FROM PUBLIC;
GRANT SELECT, DELETE ON mesa.tarefa_etiqueta TO app_api;
GRANT INSERT (tarefa_id, etiqueta_id, criado_por) ON mesa.tarefa_etiqueta TO app_api;

-- 4. Situação de prazo -------------------------------------------------------------------------------------------
CREATE FUNCTION mesa.situacao_prazo(t mesa.tarefa) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_prazo date := least(t.prazo_interno, t.prazo_externo); v_sla text; v_hoje date;
BEGIN
  IF t.status IN ('concluido', 'cancelado') THEN RETURN NULL; END IF;
  IF v_prazo IS NULL AND mesa.sla_relogio(t) IS NULL THEN RETURN 'sem_prazo'; END IF;
  v_sla := mesa.sla_situacao(t);
  v_hoje := core.data_local(app.agora());
  IF v_sla = 'estourado' OR v_prazo < v_hoje THEN RETURN 'atrasado'; END IF;
  IF v_sla = 'atencao' OR v_prazo <= v_hoje + 2 THEN RETURN 'atencao'; END IF;
  RETURN 'em_dia';
END
$fn$;
REVOKE ALL ON FUNCTION mesa.situacao_prazo(mesa.tarefa) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.situacao_prazo(mesa.tarefa) TO app_api, app_worker;
