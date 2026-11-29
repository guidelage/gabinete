-- 0006_login_oidc: o que o login OIDC do BFF precisa no banco, agnóstico ao IdP (ADR 0002 segue aberto).
--
-- 1. core.login_pendente: o estado transitório entre /auth/login e /auth/callback, no SERVIDOR.
--    * A chave é o HASH SHA-256 do `state` (o valor bruto fica só no cookie curto do navegador e na URL de volta).
--    * `nonce` e `code_verifier` (PKCE) nunca vão ao navegador: o BFF os guarda aqui e os lê de volta UMA vez.
--    * Uso único e curto: core.login_consumir() apaga a linha ao devolver (DELETE ... RETURNING), e só devolve se ainda
--      estiver no prazo de 10 minutos. Um `state` reusado ou vencido não acha nada.
--    * Nenhum papel de aplicação lê ou grava a tabela; o app_api só usa as duas funções (mesmo desenho da 0004).
--    * Teto de 10.000 logins pendentes: /auth/login não exige sessão, então quem chamar em laço não enche o banco.
--      Pendentes vencidos são apagados a cada login novo. O rate limit por IP fica para a S5.
--
-- 2. core.identidade_resolver(emissor, sub): quem é o usuário daquele vínculo, e se está ativo. É o que o callback usa
--    antes de existir app.usuario_id. Com ela, a leitura direta de core.identidade_externa deixa de ser livre: até a
--    0005 o app_api (e o app_worker) liam todos os vínculos de todos os usuários, sem precisar.
--    Agora: o admin de identidade lê todos, cada usuário lê os próprios, o app_worker não lê.
--
-- Todas as funções SECURITY DEFINER com search_path fixo e nomes qualificados; EXECUTE só para o app_api (ADR 0003).

CREATE TABLE core.login_pendente (
  state_hash    bytea PRIMARY KEY CHECK (octet_length(state_hash) = 32),
  nonce         text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{43,128}$'),
  -- RFC 7636, seção 4.1: 43 a 128 caracteres do conjunto "unreserved".
  code_verifier text NOT NULL CHECK (code_verifier ~ '^[A-Za-z0-9._~-]{43,128}$'),
  criado_em     timestamptz NOT NULL DEFAULT now(),
  expira_em     timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  CONSTRAINT login_pendente_expira_depois CHECK (expira_em > criado_em)
);
COMMENT ON TABLE core.login_pendente IS
  'Login OIDC em andamento (state, nonce, PKCE). Uso único, 10 min. Só pelas funções core.login_*.';

ALTER TABLE core.login_pendente ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.login_pendente FORCE ROW LEVEL SECURITY;
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY login_pendente_dono ON core.login_pendente TO %I USING (true) WITH CHECK (true)',
                 current_user);
END
$bloco$;
REVOKE ALL ON core.login_pendente FROM PUBLIC;

CREATE FUNCTION core.login_iniciar(p_state_hash bytea, p_nonce text, p_code_verifier text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF p_state_hash IS NULL OR octet_length(p_state_hash) <> 32 THEN
    RAISE EXCEPTION 'Hash de state inválido' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  DELETE FROM core.login_pendente l WHERE l.expira_em <= now();
  IF (SELECT count(*) FROM core.login_pendente) >= 10000 THEN
    RAISE EXCEPTION 'Logins pendentes demais' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  INSERT INTO core.login_pendente (state_hash, nonce, code_verifier) VALUES (p_state_hash, p_nonce, p_code_verifier);
END
$fn$;

CREATE FUNCTION core.login_consumir(p_state_hash bytea) RETURNS TABLE (nonce text, code_verifier text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  -- Apaga sempre (no prazo ou não) e só devolve se estiver no prazo: o mesmo state nunca serve duas vezes.
  WITH apagado AS (
    DELETE FROM core.login_pendente l WHERE l.state_hash = p_state_hash
    RETURNING l.nonce, l.code_verifier, l.expira_em)
  SELECT a.nonce, a.code_verifier FROM apagado a WHERE a.expira_em > now()
$fn$;

CREATE FUNCTION core.identidade_resolver(p_emissor text, p_sub text) RETURNS TABLE (usuario_id uuid, ativo boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  -- Igualdade exata nos dois campos (o emissor é o `iss` já validado; o sub, a claim configurada). Sem vínculo, nenhuma
  -- linha. Devolve `ativo` para o BFF auditar "desativado" separado de "desconhecido"; o cliente não vê a diferença.
  SELECT u.id, u.ativo
    FROM core.identidade_externa i JOIN core.usuario u ON u.id = i.usuario_id
   WHERE i.emissor = p_emissor AND i.sub = p_sub
$fn$;

REVOKE ALL ON FUNCTION core.login_iniciar(bytea, text, text), core.login_consumir(bytea),
  core.identidade_resolver(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.login_iniciar(bytea, text, text), core.login_consumir(bytea),
  core.identidade_resolver(text, text) TO app_api;

-- Leitura do vínculo: deixa de ser livre (o login agora passa por core.identidade_resolver).
DROP POLICY identidade_ler ON core.identidade_externa;
CREATE POLICY identidade_ler ON core.identidade_externa FOR SELECT TO app_api
  USING (app.tem_papel('admin_identidade') OR usuario_id = app.usuario_atual());
REVOKE SELECT ON core.identidade_externa FROM app_worker;
