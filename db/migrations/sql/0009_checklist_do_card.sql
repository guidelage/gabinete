-- 0009_checklist_do_card: checklist livre do card (adicionar, marcar e remover itens), para a tela da Mesa (PR #24).
--
-- Por que uma coluna nova, e não checklist_marcado: checklist_marcado guarda os itens MARCADOS do checklist de pronto
-- do tipo de demanda (mesa.tipo_demanda.checklist_pronto), um array de textos que o gatilho da 0001 confere ao
-- concluir (checklist_marcado @> checklist_pronto). Um checklist livre, com itens que a equipe cria e desmarca, não
-- cabe nesse formato sem quebrar essa regra. Os dois convivem: checklist_marcado segue como está.
--
-- mesa.tarefa.checklist: array de {"texto": string de 1 a 200 caracteres (sem contar espaços nas pontas),
-- "feito": boolean}, com no máximo 50 itens e nenhuma outra chave. A regra mora num CHECK (vale para todo papel,
-- inclusive o dono e o worker), e a API repete o mesmo limite no esquema.
--
-- O app_api ganha INSERT e UPDATE só nessa coluna. A edição continua auditada como tarefa.editar, com o NOME do
-- campo ("checklist"); o texto dos itens nunca vai para a auditoria (pode ter dado pessoal).

CREATE FUNCTION mesa.checklist_valido(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT jsonb_typeof(p) = 'array'
     AND jsonb_array_length(p) <= 50
     AND NOT EXISTS (
       SELECT 1
         FROM jsonb_array_elements(p) AS e(item)
        WHERE jsonb_typeof(e.item) <> 'object'
           OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(e.item) AS k) IS DISTINCT FROM ARRAY['feito', 'texto']
           OR jsonb_typeof(e.item -> 'texto') <> 'string'
           OR length(btrim(e.item ->> 'texto')) NOT BETWEEN 1 AND 200
           OR jsonb_typeof(e.item -> 'feito') <> 'boolean')
$fn$;
REVOKE ALL ON FUNCTION mesa.checklist_valido(jsonb) FROM PUBLIC;
-- O CHECK roda com o privilégio de quem grava: os papéis que escrevem em mesa.tarefa precisam de EXECUTE.
GRANT EXECUTE ON FUNCTION mesa.checklist_valido(jsonb) TO app_api, app_worker;

ALTER TABLE mesa.tarefa ADD COLUMN checklist jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE mesa.tarefa ADD CONSTRAINT tarefa_checklist_valido CHECK (mesa.checklist_valido(checklist));

GRANT INSERT (checklist), UPDATE (checklist) ON mesa.tarefa TO app_api;

-- Auditoria de edição: a mesma função da 0007, mais o campo "checklist" (só o nome).
CREATE OR REPLACE FUNCTION mesa.tarefa_depois() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_de text; v_motivo text; v_campos text[] := '{}'; v_detalhe jsonb;
BEGIN
  v_de := CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END;
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    v_motivo := nullif(current_setting('app.motivo', true), '');
    INSERT INTO mesa.evento_tarefa (tarefa_id, de, para, quem, motivo)
    VALUES (NEW.id, v_de, NEW.status, app.usuario_atual(), v_motivo);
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
