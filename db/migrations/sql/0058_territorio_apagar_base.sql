-- 0058 (Território Eleitoral): apagar UMA base (ano + candidato), sem derrubar o resto do ano.
--
-- Expand-contract: só ADICIONA. `territorio.apagar_ano(integer)` fica intocada (mesma assinatura, mesmo corpo da 0057) e a
-- versão anterior da API segue funcionando. A função nova existe porque o ano inteiro é grosso demais: quem importou a mesma
-- eleição duas vezes com grafias diferentes do candidato (`Costenaro`, `GABRIEL SOUZA COSTENARO`) precisa apagar só as
-- duplicadas, sem perder `GABRIEL COSTENARO DE SOUSA` do mesmo ano.
--
-- `territorio.apagar_base(p_ano, p_candidato)`: só gestão (chefia e deputado, `territorio.e_gestor()`), SECURITY DEFINER com
-- `search_path` travado, fora do alcance de PUBLIC. Apaga as linhas de `votacao_eleitoral` e de `votacao_local` do PAR exato
-- (ano, candidato_nome) e devolve o total removido nas duas tabelas. Par sem linha alguma = `no_data_found` (404 na API).
-- Um evento de auditoria por chamada, com o par e as contagens (nome de candidato é público; nenhum dado de eleitor).

CREATE FUNCTION territorio.apagar_base(p_ano integer, p_candidato text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_n integer; v_locais integer;
BEGIN
  IF NOT territorio.e_gestor() THEN
    RAISE EXCEPTION 'Só a chefia e o deputado apagam uma carga' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_ano IS NULL OR p_ano NOT BETWEEN 1994 AND 2100 THEN
    RAISE EXCEPTION 'Ano inválido' USING ERRCODE = 'check_violation';
  END IF;
  IF p_candidato IS NULL OR char_length(btrim(p_candidato)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Candidato inválido' USING ERRCODE = 'check_violation';
  END IF;
  DELETE FROM territorio.votacao_eleitoral WHERE ano_eleicao = p_ano AND candidato_nome = p_candidato;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM territorio.votacao_local WHERE ano_eleicao = p_ano AND candidato_nome = p_candidato;
  GET DIAGNOSTICS v_locais = ROW_COUNT;
  IF v_n = 0 AND v_locais = 0 THEN
    RAISE EXCEPTION 'Base sem votação importada' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar('territorio.votacao_apagar_base', 'territorio.votacao_eleitoral', p_ano::text,
    jsonb_build_object('ano', p_ano, 'candidato', p_candidato, 'linhas', v_n, 'locais', v_locais));
  RETURN v_n + v_locais;
END
$fn$;

REVOKE ALL ON FUNCTION territorio.apagar_base(integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION territorio.apagar_base(integer, text) TO app_api;
