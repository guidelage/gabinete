-- 0057 (Motor Eleitoral TSE v2): votação por local de votação (colégio eleitoral) e % local/colocação por linha.
--
-- Expand-contract: nada some e nenhuma assinatura muda. `territorio.importar_votacao(jsonb)` e `territorio.apagar_ano(integer)`
-- continuam com a MESMA assinatura (CREATE OR REPLACE) e os mesmos GRANTs; a versão anterior da API segue funcionando.
--  A) `territorio.votacao_eleitoral` ganha `votos_validos_local` e `colocacao_local` (opcionais): só vêm preenchidos quando o
--     arquivo do TSE traz todos os candidatos do cargo (daí sai o "% local" e a colocação).
--  B) `territorio.votacao_local`: o mesmo dado agregado e público no nível do local de votação (escola). Zero dado de eleitor:
--     só totais de votos e a contagem de eleitores APTOS do colégio. FORCE RLS; app_api só LÊ; a escrita e a limpeza passam por
--     funções SECURITY DEFINER (mesmos portões da 0052: pode_importar e e_gestor) com UM evento de auditoria por lote, só contagens.
--  C) `territorio.apagar_ano(integer)` limpa também `votacao_local` do ano e devolve o total de linhas removidas (as duas tabelas).
--  D) `cockpit.eleitoral_resumo()` (0053) escolhia o candidato com `sum(votos)` bruto: uma carga bruta do TSE grava a linha do
--     município (`bairro = ''`) E as linhas de bairro, e esses votos contavam em dobro. Passa a usar a mesma deduplicação por
--     município do ranking do painel (`_CANDIDATOS` em `territorio/rotas.py`). Mesma assinatura, mesmos GRANTs.

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Colunas opcionais em votacao_eleitoral
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE territorio.votacao_eleitoral
  ADD COLUMN votos_validos_local integer
    CONSTRAINT votacao_eleitoral_validos_positivo CHECK (votos_validos_local IS NULL OR votos_validos_local > 0),
  ADD COLUMN colocacao_local integer
    CONSTRAINT votacao_eleitoral_colocacao_positiva CHECK (colocacao_local IS NULL OR colocacao_local > 0);
COMMENT ON COLUMN territorio.votacao_eleitoral.votos_validos_local IS
  'Votos válidos de TODOS os candidatos do cargo na mesma praça (município ou bairro). Nulo se o arquivo era de um candidato só.';
COMMENT ON COLUMN territorio.votacao_eleitoral.colocacao_local IS
  'Colocação do candidato na mesma praça (1 = mais votado). Nulo se o arquivo era de um candidato só.';

-- ---------------------------------------------------------------------------------------------------------------------
-- B) Votação por local de votação
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE territorio.votacao_local (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ano_eleicao         smallint NOT NULL CHECK (ano_eleicao BETWEEN 1994 AND 2100),
  cargo               text NOT NULL DEFAULT 'deputado_estadual' CHECK (cargo ~ '^[a-z][a-z_]{2,39}$'),
  candidato_nome      text NOT NULL CHECK (char_length(btrim(candidato_nome)) BETWEEN 1 AND 120
                                           AND candidato_nome !~ '[[:cntrl:]]'),
  municipio_ibge      text NOT NULL REFERENCES core.municipio_rj (ibge),
  municipio_nome      text NOT NULL CHECK (char_length(btrim(municipio_nome)) BETWEEN 1 AND 100),
  nr_zona             integer NOT NULL CHECK (nr_zona BETWEEN 1 AND 999),
  nr_local_votacao    integer NOT NULL CHECK (nr_local_votacao BETWEEN 0 AND 99999999),
  nm_local_votacao    text NOT NULL DEFAULT '' CHECK (char_length(nm_local_votacao) <= 200 AND nm_local_votacao !~ '[[:cntrl:]]'),
  endereco            text NOT NULL DEFAULT '' CHECK (char_length(endereco) <= 300 AND endereco !~ '[[:cntrl:]]'),
  bairro              text NOT NULL DEFAULT '' CHECK (char_length(bairro) <= 120 AND bairro !~ '[[:cntrl:]]'),
  latitude            numeric(9, 6) CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  longitude           numeric(9, 6) CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  votos               integer NOT NULL CHECK (votos >= 0),
  eleitores_aptos     integer CHECK (eleitores_aptos IS NULL OR eleitores_aptos >= 0),
  votos_validos_local integer CHECK (votos_validos_local IS NULL OR votos_validos_local > 0),
  colocacao_local     integer CHECK (colocacao_local IS NULL OR colocacao_local > 0),
  fonte               text NOT NULL DEFAULT 'TSE' CHECK (char_length(fonte) BETWEEN 1 AND 60),
  importacao_lote_id  uuid,
  criado_por          uuid NOT NULL REFERENCES core.usuario (id),
  criado_em           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX votacao_local_chave_uq
  ON territorio.votacao_local (ano_eleicao, cargo, candidato_nome, municipio_ibge, nr_zona, nr_local_votacao);
-- Painel: candidato + ano, depois município (filtro do nível `local`).
CREATE INDEX votacao_local_painel_idx ON territorio.votacao_local (candidato_nome, ano_eleicao, municipio_ibge);
-- apagar_ano filtra só por ano.
CREATE INDEX votacao_local_ano_idx ON territorio.votacao_local (ano_eleicao);
COMMENT ON TABLE territorio.votacao_local IS
  'Votação agregada pública do TSE por local de votação (zona + local). Só totais; nenhum eleitor. Só funções territorio.* escrevem.';

ALTER TABLE territorio.votacao_local ENABLE ROW LEVEL SECURITY;
ALTER TABLE territorio.votacao_local FORCE ROW LEVEL SECURITY;
DO $dono$
BEGIN
  EXECUTE format('CREATE POLICY votacao_local_dono ON territorio.votacao_local TO %I USING (true) WITH CHECK (true)', current_user);
END
$dono$;
CREATE POLICY votacao_local_ler ON territorio.votacao_local FOR SELECT TO app_api USING (territorio.pode_ler());
REVOKE ALL ON territorio.votacao_local FROM PUBLIC;
GRANT SELECT ON territorio.votacao_local TO app_api;

-- importar_votacao: MESMA assinatura. Os itens ganham dois campos opcionais (votos_validos_local, colocacao_local).
CREATE OR REPLACE FUNCTION territorio.importar_votacao(p_itens jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_lote uuid := gen_random_uuid();
  v_ins integer := 0;
  v_upd integer := 0;
  v_anos integer[];
BEGIN
  IF NOT territorio.pode_importar() THEN
    RAISE EXCEPTION 'Sem permissão para importar votação' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_itens IS NULL OR jsonb_typeof(p_itens) <> 'array' OR jsonb_array_length(p_itens) = 0
     OR jsonb_array_length(p_itens) > 20000 THEN
    RAISE EXCEPTION 'Lista de votação inválida (1 a 20000 linhas)' USING ERRCODE = 'check_violation';
  END IF;
  WITH entrada AS (
    SELECT x.ano_eleicao, coalesce(nullif(x.cargo, ''), 'deputado_estadual') AS cargo,
           btrim(coalesce(nullif(x.candidato_nome, ''), 'Mandato')) AS candidato_nome,
           x.municipio_ibge, btrim(coalesce(x.bairro, '')) AS bairro, sum(x.votos)::integer AS votos,
           max(x.votos_validos_local) AS votos_validos_local, min(x.colocacao_local) AS colocacao_local
      FROM jsonb_to_recordset(p_itens) AS x(ano_eleicao smallint, cargo text, candidato_nome text, municipio_ibge text,
                                            bairro text, votos bigint, votos_validos_local integer, colocacao_local integer)
     GROUP BY 1, 2, 3, 4, 5
  ), gravadas AS (
    INSERT INTO territorio.votacao_eleitoral AS v
           (ano_eleicao, cargo, candidato_nome, municipio_ibge, municipio_nome, bairro, votos, votos_validos_local,
            colocacao_local, importacao_lote_id, criado_por)
    SELECT e.ano_eleicao, e.cargo, e.candidato_nome, m.ibge, m.nome, e.bairro, e.votos, e.votos_validos_local,
           e.colocacao_local, v_lote, v_ator
      FROM entrada e JOIN core.municipio_rj m ON m.ibge = e.municipio_ibge
    ON CONFLICT (ano_eleicao, cargo, candidato_nome, municipio_ibge, bairro)
      DO UPDATE SET votos = EXCLUDED.votos,
                    -- reimportação legada/consolidada manda NULL aqui: não apaga o contexto que a carga bruta do TSE gravou
                    votos_validos_local = coalesce(EXCLUDED.votos_validos_local, v.votos_validos_local),
                    colocacao_local = coalesce(EXCLUDED.colocacao_local, v.colocacao_local),
                    importacao_lote_id = EXCLUDED.importacao_lote_id
    RETURNING (xmax = 0) AS inserida, v.ano_eleicao
  )
  SELECT count(*) FILTER (WHERE inserida), count(*) FILTER (WHERE NOT inserida),
         array_agg(DISTINCT ano_eleicao::integer)
    INTO v_ins, v_upd, v_anos
    FROM gravadas;
  PERFORM auditoria.registrar('territorio.votacao_importar', 'territorio.votacao_eleitoral', v_lote::text,
    jsonb_build_object('lote_id', v_lote, 'inseridos', v_ins, 'atualizados', v_upd, 'anos', to_jsonb(v_anos)));
  RETURN jsonb_build_object('lote_id', v_lote, 'inseridos', v_ins, 'atualizados', v_upd);
END
$fn$;

-- Importação por local (UPSERT idempotente). Cada item: {ano_eleicao, cargo, candidato_nome, municipio_ibge, nr_zona,
-- nr_local_votacao, nm_local_votacao, endereco, bairro, latitude, longitude, votos, eleitores_aptos, votos_validos_local,
-- colocacao_local}. O nome do município vem SEMPRE da tabela oficial. Devolve {inseridos, atualizados, lote_id}.
CREATE FUNCTION territorio.importar_votacao_local(p_itens jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_lote uuid := gen_random_uuid();
  v_ins integer := 0;
  v_upd integer := 0;
  v_anos integer[];
BEGIN
  IF NOT territorio.pode_importar() THEN
    RAISE EXCEPTION 'Sem permissão para importar votação' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_itens IS NULL OR jsonb_typeof(p_itens) <> 'array' OR jsonb_array_length(p_itens) = 0
     OR jsonb_array_length(p_itens) > 20000 THEN
    RAISE EXCEPTION 'Lista de locais inválida (1 a 20000 linhas)' USING ERRCODE = 'check_violation';
  END IF;
  WITH entrada AS (
    SELECT x.ano_eleicao, coalesce(nullif(x.cargo, ''), 'deputado_estadual') AS cargo,
           btrim(coalesce(nullif(x.candidato_nome, ''), 'Mandato')) AS candidato_nome,
           x.municipio_ibge, x.nr_zona, x.nr_local_votacao,
           max(btrim(coalesce(x.nm_local_votacao, ''))) AS nm_local_votacao,
           max(btrim(coalesce(x.endereco, ''))) AS endereco, max(btrim(coalesce(x.bairro, ''))) AS bairro,
           max(x.latitude) AS latitude, max(x.longitude) AS longitude, sum(x.votos)::integer AS votos,
           max(x.eleitores_aptos) AS eleitores_aptos, max(x.votos_validos_local) AS votos_validos_local,
           min(x.colocacao_local) AS colocacao_local
      FROM jsonb_to_recordset(p_itens) AS x(ano_eleicao smallint, cargo text, candidato_nome text, municipio_ibge text,
             nr_zona integer, nr_local_votacao integer, nm_local_votacao text, endereco text, bairro text,
             latitude numeric, longitude numeric, votos bigint, eleitores_aptos integer, votos_validos_local integer,
             colocacao_local integer)
     GROUP BY 1, 2, 3, 4, 5, 6
  ), gravadas AS (
    INSERT INTO territorio.votacao_local AS v
           (ano_eleicao, cargo, candidato_nome, municipio_ibge, municipio_nome, nr_zona, nr_local_votacao, nm_local_votacao,
            endereco, bairro, latitude, longitude, votos, eleitores_aptos, votos_validos_local, colocacao_local,
            importacao_lote_id, criado_por)
    SELECT e.ano_eleicao, e.cargo, e.candidato_nome, m.ibge, m.nome, e.nr_zona, e.nr_local_votacao, e.nm_local_votacao,
           e.endereco, e.bairro, e.latitude, e.longitude, e.votos, e.eleitores_aptos, e.votos_validos_local,
           e.colocacao_local, v_lote, v_ator
      FROM entrada e JOIN core.municipio_rj m ON m.ibge = e.municipio_ibge
    ON CONFLICT (ano_eleicao, cargo, candidato_nome, municipio_ibge, nr_zona, nr_local_votacao)
      DO UPDATE SET nm_local_votacao = EXCLUDED.nm_local_votacao, endereco = EXCLUDED.endereco, bairro = EXCLUDED.bairro,
                    latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude, votos = EXCLUDED.votos,
                    eleitores_aptos = EXCLUDED.eleitores_aptos, votos_validos_local = EXCLUDED.votos_validos_local,
                    colocacao_local = EXCLUDED.colocacao_local, importacao_lote_id = EXCLUDED.importacao_lote_id
    RETURNING (xmax = 0) AS inserida, v.ano_eleicao
  )
  SELECT count(*) FILTER (WHERE inserida), count(*) FILTER (WHERE NOT inserida),
         array_agg(DISTINCT ano_eleicao::integer)
    INTO v_ins, v_upd, v_anos
    FROM gravadas;
  PERFORM auditoria.registrar('territorio.votacao_local_importar', 'territorio.votacao_local', v_lote::text,
    jsonb_build_object('lote_id', v_lote, 'inseridos', v_ins, 'atualizados', v_upd, 'anos', to_jsonb(v_anos)));
  RETURN jsonb_build_object('lote_id', v_lote, 'inseridos', v_ins, 'atualizados', v_upd);
END
$fn$;
REVOKE ALL ON FUNCTION territorio.importar_votacao_local(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION territorio.importar_votacao_local(jsonb) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- C) apagar_ano: MESMA assinatura; agora limpa também a votação por local do ano.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION territorio.apagar_ano(p_ano integer) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_n integer; v_locais integer;
BEGIN
  IF NOT territorio.e_gestor() THEN
    RAISE EXCEPTION 'Só a chefia e o deputado apagam uma carga' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM territorio.votacao_eleitoral WHERE ano_eleicao = p_ano;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM territorio.votacao_local WHERE ano_eleicao = p_ano;
  GET DIAGNOSTICS v_locais = ROW_COUNT;
  IF v_n = 0 AND v_locais = 0 THEN
    RAISE EXCEPTION 'Ano sem votação importada' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar('territorio.votacao_apagar_ano', 'territorio.votacao_eleitoral', p_ano::text,
    jsonb_build_object('ano', p_ano, 'linhas', v_n, 'locais', v_locais));
  RETURN v_n + v_locais;
END
$fn$;

-- ---------------------------------------------------------------------------------------------------------------------
-- D) Cockpit: o candidato líder conta cada voto uma vez (linha do município OU soma dos bairros, nunca as duas).
-- ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cockpit.eleitoral_resumo()
RETURNS TABLE (o_ano smallint, o_total bigint, o_top10 bigint, o_municipios integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_candidato text;
  v_ano smallint;
BEGIN
  IF NOT cockpit.e_gestor() THEN
    RAISE EXCEPTION 'Sem permissão para o Cockpit' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT t.candidato_nome INTO v_candidato
    FROM (
      SELECT v.candidato_nome, v.ano_eleicao, v.municipio_ibge,
             CASE WHEN bool_or(v.bairro = '') THEN coalesce(sum(v.votos) FILTER (WHERE v.bairro = ''), 0)
                  ELSE sum(v.votos) END AS votos
        FROM territorio.votacao_eleitoral v
       GROUP BY v.candidato_nome, v.ano_eleicao, v.municipio_ibge
    ) t
   GROUP BY t.candidato_nome ORDER BY sum(t.votos) DESC, t.candidato_nome LIMIT 1;
  IF v_candidato IS NULL THEN
    RETURN;
  END IF;
  SELECT max(v.ano_eleicao) INTO v_ano FROM territorio.votacao_eleitoral v WHERE v.candidato_nome = v_candidato;
  RETURN QUERY
  WITH por_municipio AS (
    SELECT v.municipio_ibge,
           (CASE WHEN bool_or(v.bairro = '') THEN coalesce(sum(v.votos) FILTER (WHERE v.bairro = ''), 0)
                 ELSE sum(v.votos) END)::bigint AS votos
      FROM territorio.votacao_eleitoral v
     WHERE v.candidato_nome = v_candidato AND v.ano_eleicao = v_ano
     GROUP BY v.municipio_ibge
  ), ordenado AS (
    SELECT votos, row_number() OVER (ORDER BY votos DESC, municipio_ibge) AS pos FROM por_municipio
  )
  SELECT v_ano, coalesce(sum(votos), 0)::bigint, coalesce(sum(votos) FILTER (WHERE pos <= 10), 0)::bigint,
         count(*)::integer
    FROM ordenado;
END
$fn$;
