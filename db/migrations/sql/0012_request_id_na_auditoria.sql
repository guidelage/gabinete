-- 0012_request_id_na_auditoria: o evento de auditoria leva o request_id da requisição HTTP que o causou, inclusive
-- quando quem grava é um gatilho do banco (tarefa.criar, tarefa.mover, tarefa.editar, contato.ver, sla.recalcular).
--
-- O BFF grava `app.request_id` na transação (set_config local, junto com app.usuario_id). registrar() usa:
--   1. o p_request_id explícito, se vier;
--   2. senão, app.request_id, SÓ se tiver o formato exato de UUID;
--   3. senão, NULL.
-- Ausente, vazio ou lixo vira NULL, sem erro de conversão: migration, seed, app_migrator, worker e testes gravam
-- normalmente, sem sessão HTTP. O request_id é só correlação com o log da API (mesma confiança do app.usuario_id: quem
-- grava é o processo da API). Ele já entra no hash da cadeia (0001), então não pode ser trocado depois.
--
-- Fora isso, registrar() fica idêntica à da 0003 (recusa de dado pessoal antes do INSERT e regra do ator da 0002).
-- CREATE OR REPLACE mantém o dono, o SECURITY DEFINER e os GRANTs.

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
DECLARE
  v_usuario uuid := app.usuario_atual();
  v_detalhe jsonb := coalesce(p_detalhe, '{}'::jsonb);
  v_tipo text;
  v_id bigint;
  v_request_id uuid := p_request_id;
  v_texto text;
BEGIN
  IF v_usuario IS NOT NULL AND coalesce(p_ator_tipo, 'usuario') <> 'usuario' THEN
    RAISE EXCEPTION 'Com usuário na transação, o evento é do usuário (ator_tipo % recusado)', p_ator_tipo
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF auditoria.detalhe_tem_dado_pessoal(v_detalhe) THEN
    RAISE EXCEPTION 'O detalhe da auditoria não pode ter dado pessoal em claro (e-mail ou telefone)'
      USING ERRCODE = 'check_violation', HINT = 'Registre o id do recurso, nunca o contato.';
  END IF;
  IF v_request_id IS NULL THEN
    v_texto := btrim(coalesce(current_setting('app.request_id', true), ''));
    IF v_texto ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_request_id := v_texto::uuid;
    END IF;
  END IF;
  v_tipo := coalesce(p_ator_tipo, CASE WHEN v_usuario IS NOT NULL THEN 'usuario' ELSE 'servico' END);
  INSERT INTO auditoria.evento (ator_id, ator_tipo, acao, recurso, recurso_id, detalhe, request_id)
  VALUES (CASE WHEN v_tipo = 'usuario' THEN v_usuario END, v_tipo, p_acao, p_recurso, p_recurso_id, v_detalhe,
          v_request_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$fn$;
