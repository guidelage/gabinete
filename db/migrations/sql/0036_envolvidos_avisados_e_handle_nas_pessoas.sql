-- 0036_envolvidos_avisados_e_handle_nas_pessoas: @menção de várias pessoas no novo protocolo do Disk30 (PR #58, ajuste 7).
--
-- 1. Quem entra como "pessoa envolvida" num card (mesa.convite_card) passa a receber uma notificação `mencao` no
--    Sininho. Antes só virava seguidora (recebia comentários e mudanças de status depois). Só ids: a notificação
--    nunca leva texto nem título (mesa.notificar). Quem concede não é avisado do que fez e quem não vê o card é
--    ignorado (as duas regras já moram em mesa.notificar).
-- 2. atendimento.pessoas_para_encaminhar() devolve também o @handle (core.pessoa.handle), para o autocomplete de "@" do
--    formulário filtrar por handle ou nome. Mesma regra de acesso de antes; só ids, nome e handle (sem e-mail).

CREATE FUNCTION mesa.convite_card_notificar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM mesa.notificar(NEW.usuario_id, 'mencao', NEW.tarefa_id, NEW.concedido_por, NULL);
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.convite_card_notificar() FROM PUBLIC;
CREATE TRIGGER convite_card_notificar_depois AFTER INSERT ON mesa.convite_card
  FOR EACH ROW EXECUTE FUNCTION mesa.convite_card_notificar();

DROP FUNCTION atendimento.pessoas_para_encaminhar(uuid);
CREATE FUNCTION atendimento.pessoas_para_encaminhar(p_area_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, nome text, pode_responsavel boolean, handle text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NULL
     OR NOT (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('atendimento')) THEN
    RAISE EXCEPTION 'Sem permissão para listar pessoas do encaminhamento' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT p.id, p.nome,
         (p_area_id IS NOT NULL AND mesa.pode_ser_responsavel(p.id, p_area_id)) AS pode_responsavel,
         p.handle
    FROM core.pessoa p
   WHERE p.ativo
   ORDER BY p.nome, p.id;
END
$fn$;
REVOKE ALL ON FUNCTION atendimento.pessoas_para_encaminhar(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION atendimento.pessoas_para_encaminhar(uuid) TO app_api;
