-- Migration 0030: preferência de som de notificação do sininho (PR #50).
--
-- Mantém zero localStorage para preferências de conta: `som_notificacao` (boolean, padrão true) mora na linha da própria
-- pessoa em `core.preferencia_silencio`, sob a mesma RLS estrita (`usuario_id = app.usuario_atual()`) e auditoria sem PII
-- (`perfil.preferencias_alterar` com apenas `usuario_id`).

ALTER TABLE core.preferencia_silencio
  ADD COLUMN som_notificacao boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN core.preferencia_silencio.som_notificacao IS
  'Se o sininho emite aviso sonoro curto (Web Audio API) quando chega notificação nova. Sem linha vale true.';

GRANT INSERT (som_notificacao), UPDATE (som_notificacao) ON core.preferencia_silencio TO app_api;

-- Leitura rápida da preferência de som da pessoa da sessão (true por padrão).
CREATE FUNCTION core.som_notificacao_do_usuario() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE
    WHEN app.usuario_atual() IS NULL THEN NULL
    ELSE coalesce(
      (SELECT s.som_notificacao FROM core.preferencia_silencio s WHERE s.usuario_id = app.usuario_atual()),
      true
    )
  END
$fn$;
REVOKE ALL ON FUNCTION core.som_notificacao_do_usuario() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.som_notificacao_do_usuario() TO app_api;

-- Atalho atômico do botão de silenciar/ativar som no cabeçalho do Sininho (SECURITY INVOKER: RLS + GRANT por coluna).
CREATE FUNCTION core.preferencia_som_salvar(p_ativo boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_usuario uuid := app.usuario_atual();
BEGIN
  IF v_usuario IS NULL THEN
    RAISE EXCEPTION 'Sem usuário na sessão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_ativo IS NULL THEN
    RAISE EXCEPTION 'Preferência de som inválida' USING ERRCODE = 'not_null_violation';
  END IF;
  INSERT INTO core.preferencia_silencio (
    usuario_id, inicio, fim, furar_se_urgente, resumo_hora, resumo_so_dias_uteis, som_notificacao
  )
  VALUES (
    v_usuario, time '20:00', time '07:00', false, time '07:30', true, p_ativo
  )
  ON CONFLICT (usuario_id) DO UPDATE SET som_notificacao = EXCLUDED.som_notificacao;
  PERFORM auditoria.registrar('perfil.preferencias_alterar', 'core.preferencia_silencio', v_usuario::text,
    jsonb_build_object('usuario_id', v_usuario));
  RETURN p_ativo;
END
$fn$;
REVOKE ALL ON FUNCTION core.preferencia_som_salvar(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.preferencia_som_salvar(boolean) TO app_api;

-- Atualiza `core.preferencias_salvar` aceitando `p_som_notificacao` opcional (NULL preserva o valor já gravado ou true).
DROP FUNCTION core.preferencias_salvar(jsonb, time, time, boolean, time, boolean);

CREATE FUNCTION core.preferencias_salvar(
  p_matriz jsonb,
  p_inicio time,
  p_fim time,
  p_furar_se_urgente boolean,
  p_resumo_hora time,
  p_resumo_so_dias_uteis boolean,
  p_som_notificacao boolean DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_usuario uuid := app.usuario_atual();
BEGIN
  IF v_usuario IS NULL THEN
    RAISE EXCEPTION 'Sem usuário na sessão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_matriz) IS DISTINCT FROM 'array' OR jsonb_array_length(p_matriz) > 20 THEN
    RAISE EXCEPTION 'Matriz de preferências inválida' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'preferencia_matriz_invalida';
  END IF;
  INSERT INTO core.preferencia_notificacao (usuario_id, tipo, canal, ativo)
  SELECT v_usuario, m.tipo, m.canal, m.ativo
    FROM jsonb_to_recordset(p_matriz) AS m (tipo text, canal text, ativo boolean)
  ON CONFLICT (usuario_id, tipo, canal) DO UPDATE SET ativo = EXCLUDED.ativo;
  INSERT INTO core.preferencia_silencio (
    usuario_id, inicio, fim, furar_se_urgente, resumo_hora, resumo_so_dias_uteis, som_notificacao
  )
  VALUES (
    v_usuario, p_inicio, p_fim, p_furar_se_urgente, p_resumo_hora, p_resumo_so_dias_uteis,
    coalesce(p_som_notificacao, true)
  )
  ON CONFLICT (usuario_id) DO UPDATE
     SET inicio = EXCLUDED.inicio,
         fim = EXCLUDED.fim,
         furar_se_urgente = EXCLUDED.furar_se_urgente,
         resumo_hora = EXCLUDED.resumo_hora,
         resumo_so_dias_uteis = EXCLUDED.resumo_so_dias_uteis,
         som_notificacao = coalesce(p_som_notificacao, core.preferencia_silencio.som_notificacao);
  PERFORM auditoria.registrar('perfil.preferencias_alterar', 'core.preferencia_notificacao', v_usuario::text,
    jsonb_build_object('usuario_id', v_usuario));
END
$fn$;
REVOKE ALL ON FUNCTION core.preferencias_salvar(jsonb, time, time, boolean, time, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.preferencias_salvar(jsonb, time, time, boolean, time, boolean, boolean) TO app_api;
