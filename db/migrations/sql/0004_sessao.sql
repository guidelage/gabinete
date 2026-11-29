-- 0004_sessao: sessão no servidor (ASVS V7). Agnóstica ao IdP: o BFF cria a sessão depois de validar o login, seja
-- qual for o provedor (ADR 0002).
--
-- Desenho:
--   * core.sessao guarda só o HASH SHA-256 do token (32 bytes). O token bruto vive só no cookie do navegador; quem
--     ler a tabela não consegue entrar com nada que estiver nela.
--   * Nenhum papel de aplicação lê ou grava a tabela (sem GRANT, RLS com FORCE). O app_api só entra por funções
--     SECURITY DEFINER mínimas, com search_path fixo, que recebem o hash e devolvem o mínimo:
--       core.sessao_criar(usuario, hash, hash_anterior)  -> id da sessão nova (rotação: revoga a anterior)
--       core.sessao_validar(hash)                         -> usuario_id ou NULL (e renova a última atividade)
--       core.sessao_revogar(hash)                         -> se revogou (logout)
--       core.sessao_revogar_todas(usuario)                -> quantas revogou (o próprio usuário ou o admin de
--                                                            identidade, com usuário na transação; auditado)
--     Isso resolve o "ovo e galinha": na validação ainda não há app.usuario_id na transação, e mesmo assim o app_api
--     não ganha leitura livre da tabela, só a resposta para o hash que ele tem.
--   * Política de tempo no banco, que é quem decide: inatividade de 30 min e vida máxima de 12 h, valendo o que vencer
--     primeiro. São a proposta inicial do plano (ASVS 7.1.1, 7.3.1, 7.3.2); mudar é uma migration nova.
--   * Usuário desativado não valida sessão nenhuma (ASVS 7.4.2), na hora.

CREATE TABLE core.sessao (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id          uuid NOT NULL REFERENCES core.usuario (id),
  token_hash          bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  criada_em           timestamptz NOT NULL DEFAULT now(),
  ultima_atividade_em timestamptz NOT NULL DEFAULT now(),
  expira_em           timestamptz NOT NULL,
  revogada_em         timestamptz,
  motivo_revogacao    text CHECK (motivo_revogacao IN ('logout', 'rotacao', 'revogacao_em_massa')),
  CONSTRAINT sessao_revogacao_coerente CHECK ((revogada_em IS NULL) = (motivo_revogacao IS NULL)),
  CONSTRAINT sessao_expira_depois CHECK (expira_em > criada_em)
);
CREATE INDEX sessao_usuario_ativa_idx ON core.sessao (usuario_id) WHERE revogada_em IS NULL;
COMMENT ON TABLE core.sessao IS
  'Sessões do BFF. Só o hash SHA-256 do token; nenhum papel de aplicação acessa a tabela, só as funções core.sessao_*.';

ALTER TABLE core.sessao ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.sessao FORCE ROW LEVEL SECURITY;
-- O dono (quem roda a migration) só entra pelas funções SECURITY DEFINER; o papel de login do app nunca é o dono.
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY sessao_dono ON core.sessao TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON core.sessao FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- Funções. Todas SECURITY DEFINER com search_path fixo e nomes qualificados (ADR 0003).
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION core.sessao_criar(p_usuario uuid, p_token_hash bytea, p_token_hash_anterior bytea DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_id uuid;
BEGIN
  IF p_token_hash IS NULL OR octet_length(p_token_hash) <> 32 THEN
    RAISE EXCEPTION 'Hash de sessão inválido' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.usuario u WHERE u.id = p_usuario AND u.ativo) THEN
    RAISE EXCEPTION 'Usuário inexistente ou desativado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Sessão nova a cada login (ASVS 7.2.4): a que o navegador trazia, se houver, deixa de valer.
  IF p_token_hash_anterior IS NOT NULL THEN
    UPDATE core.sessao s SET revogada_em = now(), motivo_revogacao = 'rotacao'
     WHERE s.token_hash = p_token_hash_anterior AND s.revogada_em IS NULL;
  END IF;
  INSERT INTO core.sessao (usuario_id, token_hash, expira_em)
  VALUES (p_usuario, p_token_hash, now() + interval '12 hours')
  RETURNING id INTO v_id;
  RETURN v_id;
END
$fn$;

CREATE FUNCTION core.sessao_validar(p_token_hash bytea) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_usuario uuid;
BEGIN
  UPDATE core.sessao s SET ultima_atividade_em = now()
    FROM core.usuario u
   WHERE s.token_hash = p_token_hash
     AND s.revogada_em IS NULL
     AND now() < s.expira_em                                  -- vida máxima de 12 h
     AND now() < s.ultima_atividade_em + interval '30 minutes' -- inatividade de 30 min
     AND u.id = s.usuario_id AND u.ativo                       -- usuário desativado perde a sessão na hora
  RETURNING s.usuario_id INTO v_usuario;
  RETURN v_usuario;  -- NULL para inexistente, adulterado, revogado, expirado ou de usuário desativado
END
$fn$;

CREATE FUNCTION core.sessao_revogar(p_token_hash bytea) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  WITH r AS (
    UPDATE core.sessao s SET revogada_em = now(), motivo_revogacao = 'logout'
     WHERE s.token_hash = p_token_hash AND s.revogada_em IS NULL
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM r)
$fn$;

CREATE FUNCTION core.sessao_revogar_todas(p_usuario uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_n integer;
BEGIN
  -- "Sair de todos os dispositivos" (o próprio usuário) ou encerrar as sessões de alguém (admin de identidade,
  -- ASVS 7.4.5). Exige usuário na transação, ou seja, uma sessão já validada.
  IF app.usuario_atual() IS NULL
     OR NOT (app.usuario_atual() = p_usuario OR app.tem_papel('admin_identidade')) THEN
    RAISE EXCEPTION 'Sem permissão para encerrar as sessões deste usuário' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE core.sessao s SET revogada_em = now(), motivo_revogacao = 'revogacao_em_massa'
   WHERE s.usuario_id = p_usuario AND s.revogada_em IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM auditoria.registrar('sessao.revogar_todas', 'core.sessao', p_usuario::text,
                              jsonb_build_object('quantidade', v_n));
  RETURN v_n;
END
$fn$;

REVOKE ALL ON FUNCTION core.sessao_criar(uuid, bytea, bytea), core.sessao_validar(bytea), core.sessao_revogar(bytea),
  core.sessao_revogar_todas(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.sessao_criar(uuid, bytea, bytea), core.sessao_validar(bytea), core.sessao_revogar(bytea),
  core.sessao_revogar_todas(uuid) TO app_api;
