-- 0056 (PR #87): canário da chave de cifra, verificado na subida da API.
--
-- Problema. Se a API sobe com um conjunto de chaves que não é o dono dos dados (chave regerada em dev, variável trocada
-- no deploy, restauração de backup sem o cofre), nada falha na subida: o erro só aparece, linha a linha, quando alguém
-- abre o CRM30 ou o Disk30. O canário fecha isso: um registro cifrado pela chave ATIVA que a API tenta abrir ao subir.
-- Se não abrir, a API não sobe (ChaveCifraIncompativel), em vez de servir uma base ilegível.
--
-- Como. `core.cifra_canario` guarda UMA linha por `chave_versao` já ativa: a DEK de um envelope próprio embrulhada com a
-- chave pública (RSA-OAEP-256, ADR 0005) e um texto de verificação (constante, sem segredo) cifrado com essa DEK em
-- AES-256-GCM, com AAD próprio. Nenhum segredo fica em claro: abrir o canário exige a chave PRIVADA, que só a API tem.
-- A linha é imutável (sem UPDATE nem DELETE por função): rotação de chave cria a linha da versão nova, e a antiga
-- continua valendo enquanto a privada antiga estiver no ambiente.
--
-- Quem acessa. O app_api NÃO tem permissão direta na tabela (FORCE RLS, só o dono): três funções SECURITY DEFINER, só
-- para o app_api e só no caminho de serviço (sem usuário de sessão, ou seja, a subida, nunca uma requisição):
--   - core.cifra_canario_ler(versao): a linha de uma versão (DEK embrulhada e texto cifrado, nada em claro);
--   - core.cifra_canario_gravar(...): grava de forma idempotente (ON CONFLICT DO NOTHING; duas réplicas subindo juntas
--     não brigam) e audita só a versão, na primeira gravação;
--   - core.cifra_canario_amostra(): até 5 linhas por tabela cifrada (crm.pessoa, atendimento.contato,
--     atendimento.conversa) com id, versão e a DEK EMBRULHADA, nunca campo de contato nem texto. Serve para a API conferir,
--     ANTES de gravar o primeiro canário (upgrade de um banco que já tem dados), que o conjunto de chaves atual abre o
--     que já está gravado: sem isso, um canário gravado com a chave errada "validaria" a chave errada. Leitura de rotina
--     de DEK embrulhada, não de contato (por isso não passa por ver_contato() e não audita, como cofre_resolver).
-- A amostra usa a chave primária de cada tabela (`ORDER BY id LIMIT 5`): sem varredura nem índice novo.
--
-- Sem alteração de função existente e sem tabela existente tocada: a versão anterior da API continua funcionando.

CREATE TABLE core.cifra_canario (
  chave_versao        integer PRIMARY KEY CHECK (chave_versao BETWEEN 1 AND 9999),
  dek_cifrada         bytea NOT NULL CHECK (octet_length(dek_cifrada) BETWEEN 256 AND 512),
  verificacao_cifrada bytea NOT NULL CHECK (octet_length(verificacao_cifrada) >= 30 AND get_byte(verificacao_cifrada, 0) = 1),
  criado_em           timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE core.cifra_canario IS
  'Canário da chave de cifra (PR #87): DEK embrulhada + texto de verificação cifrado, uma linha por chave_versao. A API o abre na subida; se não abrir, não sobe. Sem permissão direta para o app_api: core.cifra_canario_*.';

ALTER TABLE core.cifra_canario ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.cifra_canario FORCE ROW LEVEL SECURITY;
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY cifra_canario_dono ON core.cifra_canario TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON core.cifra_canario FROM PUBLIC;

-- Só o caminho de serviço (subida da API): com usuário de sessão, recusa.
CREATE FUNCTION core._cifra_canario_exigir_servico() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NOT NULL THEN
    RAISE EXCEPTION 'O canário da cifra só é acessível no caminho de serviço' USING ERRCODE = 'insufficient_privilege';
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION core._cifra_canario_exigir_servico() FROM PUBLIC;

CREATE FUNCTION core.cifra_canario_ler(p_chave_versao integer)
RETURNS TABLE (o_chave_versao integer, o_dek_cifrada bytea, o_verificacao_cifrada bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM core._cifra_canario_exigir_servico();
  RETURN QUERY
    SELECT c.chave_versao, c.dek_cifrada, c.verificacao_cifrada
      FROM core.cifra_canario c WHERE c.chave_versao = p_chave_versao;
END
$fn$;

-- Devolve true se gravou agora, false se a versão já tinha canário (outra réplica chegou antes): quem perde a corrida
-- relê a linha vencedora e a confere com a própria chave.
CREATE FUNCTION core.cifra_canario_gravar(p_chave_versao integer, p_dek_cifrada bytea, p_verificacao_cifrada bytea)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_n integer;
BEGIN
  PERFORM core._cifra_canario_exigir_servico();
  INSERT INTO core.cifra_canario (chave_versao, dek_cifrada, verificacao_cifrada)
  VALUES (p_chave_versao, p_dek_cifrada, p_verificacao_cifrada)
  ON CONFLICT (chave_versao) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN false;
  END IF;
  -- Só a versão: nunca a DEK nem o texto cifrado.
  PERFORM auditoria.registrar('cifra.canario_gravar', 'core.cifra_canario', p_chave_versao::text,
    jsonb_build_object('chave_versao', p_chave_versao), 'servico');
  RETURN true;
END
$fn$;

CREATE FUNCTION core.cifra_canario_amostra()
RETURNS TABLE (o_origem text, o_id uuid, o_chave_versao integer, o_dek_cifrada bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM core._cifra_canario_exigir_servico();
  RETURN QUERY
    (SELECT 'crm.pessoa'::text, p.id, p.chave_versao::integer, p.dek_cifrada
       FROM crm.pessoa p WHERE p.dek_cifrada IS NOT NULL ORDER BY p.id LIMIT 5)
    UNION ALL
    (SELECT 'atendimento.contato'::text, c.id, c.chave_versao::integer, c.dek_cifrada
       FROM atendimento.contato c WHERE c.dek_cifrada IS NOT NULL ORDER BY c.id LIMIT 5)
    UNION ALL
    (SELECT 'atendimento.conversa'::text, v.id, v.chave_versao, v.dek_cifrada
       FROM atendimento.conversa v ORDER BY v.id LIMIT 5);
END
$fn$;

REVOKE ALL ON FUNCTION core.cifra_canario_ler(integer), core.cifra_canario_gravar(integer, bytea, bytea),
  core.cifra_canario_amostra() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.cifra_canario_ler(integer), core.cifra_canario_gravar(integer, bytea, bytea),
  core.cifra_canario_amostra() TO app_api;
