-- 0008_auditoria_identidade_externa: todo vínculo com o IdP deixa rastro (pendência do ADR 0002, antes do revínculo
-- em lote da migração Zitadel -> Google Workspace).
--
-- Eventos, sempre por auditoria.registrar() (ADR 0004), com recurso 'core.identidade_externa' e recurso_id = id do
-- vínculo (identificador técnico, uuid):
--   identidade.vincular     INSERT
--   identidade.alterar      UPDATE (só quando algum campo muda)
--   identidade.desvincular  DELETE
--   identidade.truncar      TRUNCATE (um evento por comando)
--
-- O que vai no `detalhe`: operação, usuario_id, emissor (URL do IdP, não é dado pessoal), os NOMES dos campos alterados
-- e de/para de usuario_id e emissor quando mudam, e o papel de banco que executou (`papel_banco`).
-- O `sub` NÃO vai, nem em hash: é dado pessoal da equipe (classificação, core), a trilha é imutável (não daria para
-- apagar depois) e um SHA-256 simples de um identificador sequencial do IdP se reverte por força bruta. Um HMAC com
-- chave do Key Vault é o caminho se um dia precisar correlacionar o `sub` (política de chaves, S3/S4). Para rastrear
-- o revínculo basta o id do vínculo, o usuário, o emissor e o fato de o `sub` ter mudado ("campos": ["sub"]).
--
-- Quem executou:
--   * com usuário na transação (BFF, app.usuario_id), registrar() grava ator_tipo 'usuario' e o ator_id da pessoa;
--   * sem usuário (migration, seed, lote do app_migrator), registrar() grava ator_tipo 'servico', e o `papel_banco`
--     diz qual papel de banco rodou o comando.
-- Por isso a função do gatilho é SECURITY INVOKER: dentro de uma SECURITY DEFINER, current_user seria sempre o dono.
-- Ela não lê nem escreve tabela nenhuma: só chama registrar() (SECURITY DEFINER, EXECUTE já concedido a quem escreve
-- nesta tabela). search_path fixo e nomes qualificados, como as demais. Nada muda na RLS nem nos GRANTs da 0006: o
-- app_api continua sem DELETE.

CREATE FUNCTION core.auditar_identidade_externa() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_campos text[] := '{}';
  v_detalhe jsonb;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    PERFORM auditoria.registrar('identidade.truncar', 'core.identidade_externa', NULL,
      jsonb_build_object('operacao', TG_OP, 'papel_banco', current_user));
    RETURN NULL;
  END IF;

  IF TG_OP = 'INSERT' THEN
    PERFORM auditoria.registrar('identidade.vincular', 'core.identidade_externa', NEW.id::text,
      jsonb_build_object('operacao', TG_OP, 'usuario_id', NEW.usuario_id, 'emissor', NEW.emissor,
                         'papel_banco', current_user));
    RETURN NULL;
  END IF;

  IF TG_OP = 'DELETE' THEN
    PERFORM auditoria.registrar('identidade.desvincular', 'core.identidade_externa', OLD.id::text,
      jsonb_build_object('operacao', TG_OP, 'usuario_id', OLD.usuario_id, 'emissor', OLD.emissor,
                         'papel_banco', current_user));
    RETURN NULL;
  END IF;

  -- UPDATE
  IF NEW.id IS DISTINCT FROM OLD.id THEN v_campos := array_append(v_campos, 'id'); END IF;
  IF NEW.usuario_id IS DISTINCT FROM OLD.usuario_id THEN v_campos := array_append(v_campos, 'usuario_id'); END IF;
  IF NEW.emissor IS DISTINCT FROM OLD.emissor THEN v_campos := array_append(v_campos, 'emissor'); END IF;
  IF NEW.sub IS DISTINCT FROM OLD.sub THEN v_campos := array_append(v_campos, 'sub'); END IF;
  IF NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN v_campos := array_append(v_campos, 'criado_em'); END IF;
  IF cardinality(v_campos) = 0 THEN
    RETURN NULL;  -- UPDATE sem mudança: nada a registrar
  END IF;
  v_detalhe := jsonb_build_object('operacao', TG_OP, 'usuario_id', NEW.usuario_id, 'emissor', NEW.emissor,
                                  'campos', to_jsonb(v_campos), 'papel_banco', current_user);
  IF NEW.usuario_id IS DISTINCT FROM OLD.usuario_id THEN
    v_detalhe := v_detalhe || jsonb_build_object('usuario', jsonb_build_object('de', OLD.usuario_id, 'para', NEW.usuario_id));
  END IF;
  IF NEW.emissor IS DISTINCT FROM OLD.emissor THEN
    v_detalhe := v_detalhe || jsonb_build_object('emissor_mudou', jsonb_build_object('de', OLD.emissor, 'para', NEW.emissor));
  END IF;
  PERFORM auditoria.registrar('identidade.alterar', 'core.identidade_externa', NEW.id::text, v_detalhe);
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION core.auditar_identidade_externa() FROM PUBLIC;

CREATE TRIGGER identidade_externa_auditar AFTER INSERT OR UPDATE OR DELETE ON core.identidade_externa
  FOR EACH ROW EXECUTE FUNCTION core.auditar_identidade_externa();
CREATE TRIGGER identidade_externa_auditar_truncate AFTER TRUNCATE ON core.identidade_externa
  FOR EACH STATEMENT EXECUTE FUNCTION core.auditar_identidade_externa();
