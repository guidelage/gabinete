-- 0026_etiqueta_editar_excluir: permite renomear, trocar a cor e excluir etiquetas da Mesa.
--
-- 1. `app_api` passa a poder atualizar `nome` e `cor` (além de `ativa`) e excluir em `mesa.etiqueta`, sempre sob a RLS
--    existente (`mesa.pode_gerir_etiqueta(area_id)`: coordenação na área, chefia no gabinete). `area_id` continua
--    imutável (sem GRANT UPDATE nele).
-- 2. `mesa.tarefa_etiqueta.etiqueta_id` ganha `ON DELETE CASCADE` para desvincular com segurança todos os cards que
--    usavam a etiqueta excluída (o gatilho `auditar_tarefa_etiqueta` segue registrando a desvinculação só com ids).
-- 3. `mesa.auditar_etiqueta()` registra `etiqueta.editar` (só com `area_id`, `cor` e flags booleanas, nunca o nome) e
--    `etiqueta.excluir` (só com `area_id` e `cor`).

GRANT UPDATE (nome, cor), DELETE ON mesa.etiqueta TO app_api;

CREATE POLICY etiqueta_excluir ON mesa.etiqueta FOR DELETE TO app_api
  USING (mesa.pode_gerir_etiqueta(area_id));

ALTER TABLE mesa.tarefa_etiqueta
  DROP CONSTRAINT tarefa_etiqueta_etiqueta_id_fkey,
  ADD CONSTRAINT tarefa_etiqueta_etiqueta_id_fkey
    FOREIGN KEY (etiqueta_id) REFERENCES mesa.etiqueta (id) ON DELETE CASCADE;

COMMENT ON TABLE mesa.etiqueta IS
  'Etiquetas da Mesa: da área ou do gabinete (area_id nulo). Nome único por área sem caixa; quem gere cria, edita, desativa ou exclui.';

CREATE OR REPLACE FUNCTION mesa.auditar_etiqueta() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM auditoria.registrar(
      'etiqueta.criar', 'mesa.etiqueta', NEW.id::text,
      jsonb_build_object('area_id', NEW.area_id, 'cor', NEW.cor));
    RETURN NULL;
  END IF;

  IF TG_OP = 'DELETE' THEN
    PERFORM auditoria.registrar(
      'etiqueta.excluir', 'mesa.etiqueta', OLD.id::text,
      jsonb_build_object('area_id', OLD.area_id, 'cor', OLD.cor));
    RETURN NULL;
  END IF;

  IF NEW.ativa IS DISTINCT FROM OLD.ativa THEN
    PERFORM auditoria.registrar(
      CASE WHEN NEW.ativa THEN 'etiqueta.reativar' ELSE 'etiqueta.desativar' END,
      'mesa.etiqueta', NEW.id::text,
      jsonb_build_object('area_id', NEW.area_id, 'cor', NEW.cor));
  END IF;

  IF NEW.nome IS DISTINCT FROM OLD.nome OR NEW.cor IS DISTINCT FROM OLD.cor THEN
    PERFORM auditoria.registrar(
      'etiqueta.editar', 'mesa.etiqueta', NEW.id::text,
      jsonb_build_object(
        'area_id', NEW.area_id,
        'cor', NEW.cor,
        'renomeada', NEW.nome IS DISTINCT FROM OLD.nome,
        'cor_mudou', NEW.cor IS DISTINCT FROM OLD.cor));
  END IF;

  RETURN NULL;
END
$fn$;

DROP TRIGGER etiqueta_auditar ON mesa.etiqueta;
CREATE TRIGGER etiqueta_auditar AFTER INSERT OR UPDATE OR DELETE ON mesa.etiqueta
  FOR EACH ROW EXECUTE FUNCTION mesa.auditar_etiqueta();
