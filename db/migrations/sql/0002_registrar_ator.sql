-- 0002_registrar_ator: auditoria.registrar() não deixa esconder o autor do evento (achado A1 do modelo de ameaças,
-- docs/seguranca/ameacas-stride.md).
--
-- Antes: com usuário na transação, quem chamava podia passar p_ator_tipo = 'servico' (ou 'sistema'), e o evento saía
-- com ator_id nulo. Agora, com usuário na transação, o evento é sempre dele: outro ator_tipo é recusado com
-- insufficient_privilege, e a ação inteira volta junto (falha fechado, nada acontece sem o autor certo na trilha).
-- Sem usuário na transação (worker, seeds, tarefas do sistema), nada muda.
--
-- CREATE OR REPLACE mantém o dono, o SECURITY DEFINER e os GRANTs da 0001: o ACL da função não muda.
-- Rodar pelo Alembic, como app_migrator (dono da função).

CREATE OR REPLACE FUNCTION auditoria.registrar(
  p_acao text,
  p_recurso text,
  p_recurso_id text DEFAULT NULL,
  p_detalhe jsonb DEFAULT '{}'::jsonb,
  p_ator_tipo text DEFAULT NULL,
  p_request_id uuid DEFAULT NULL
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_usuario uuid := app.usuario_atual(); v_tipo text; v_id bigint;
BEGIN
  IF v_usuario IS NOT NULL AND coalesce(p_ator_tipo, 'usuario') <> 'usuario' THEN
    RAISE EXCEPTION 'Com usuário na transação, o evento é do usuário (ator_tipo % recusado)', p_ator_tipo
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_tipo := coalesce(p_ator_tipo, CASE WHEN v_usuario IS NOT NULL THEN 'usuario' ELSE 'servico' END);
  INSERT INTO auditoria.evento (ator_id, ator_tipo, acao, recurso, recurso_id, detalhe, request_id)
  VALUES (CASE WHEN v_tipo = 'usuario' THEN v_usuario END, v_tipo, p_acao, p_recurso, p_recurso_id,
          coalesce(p_detalhe, '{}'::jsonb), p_request_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$fn$;
