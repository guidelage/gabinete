-- 0058 (Território Eleitoral): apagar UMA base (ano + candidato + cargo), sem derrubar o resto do ano.
--
-- Expand-contract: só ADICIONA. `territorio.apagar_ano(integer)` fica intocada (mesma assinatura, mesmo corpo da 0057) e a
-- versão anterior da API segue funcionando. A função nova existe porque o ano inteiro é grosso demais: quem importou a mesma
-- eleição duas vezes com grafias diferentes do candidato (`Costenaro`, `GABRIEL SOUZA COSTENARO`) precisa apagar só as
-- duplicadas, sem perder `GABRIEL COSTENARO DE SOUSA` do mesmo ano. O cargo entra na chave porque o inventário mostra uma
-- linha por (ano, candidato, cargo): apagar a linha de deputado não pode levar a de vereador do mesmo nome.
--
-- `territorio.apagar_base(p_ano, p_candidato, p_cargo)`: só gestão (chefia e deputado, `territorio.e_gestor()`), SECURITY DEFINER com
-- `search_path` travado, fora do alcance de PUBLIC. Apaga as linhas de `votacao_eleitoral` e de `votacao_local` da base exata
-- (ano, candidato_nome, cargo) e devolve o total removido nas duas tabelas. Base sem linha alguma = `no_data_found` (404 na
-- API). Um evento de auditoria por chamada, com a base e as contagens (nome de candidato é público; nenhum dado de eleitor).
--
-- O índice por (candidato_nome, ano_eleicao) atende o painel, que filtra pelo candidato: os índices da 0052 começam pelo ano.

CREATE INDEX votacao_eleitoral_candidato_idx ON territorio.votacao_eleitoral (candidato_nome, ano_eleicao);

CREATE FUNCTION territorio.apagar_base(p_ano integer, p_candidato text, p_cargo text) RETURNS integer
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
  IF p_cargo IS NULL OR p_cargo !~ '^[a-z][a-z_]{2,39}$' THEN
    RAISE EXCEPTION 'Cargo inválido' USING ERRCODE = 'check_violation';
  END IF;
  DELETE FROM territorio.votacao_eleitoral WHERE ano_eleicao = p_ano AND candidato_nome = p_candidato AND cargo = p_cargo;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM territorio.votacao_local WHERE ano_eleicao = p_ano AND candidato_nome = p_candidato AND cargo = p_cargo;
  GET DIAGNOSTICS v_locais = ROW_COUNT;
  IF v_n = 0 AND v_locais = 0 THEN
    RAISE EXCEPTION 'Base sem votação importada' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar('territorio.votacao_apagar_base', 'territorio.votacao_eleitoral', p_ano::text,
    jsonb_build_object('ano', p_ano, 'candidato', p_candidato, 'cargo', p_cargo, 'linhas', v_n, 'locais', v_locais));
  RETURN v_n + v_locais;
END
$fn$;

REVOKE ALL ON FUNCTION territorio.apagar_base(integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION territorio.apagar_base(integer, text, text) TO app_api;
