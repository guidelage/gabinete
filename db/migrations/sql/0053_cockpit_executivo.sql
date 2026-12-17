-- 0053 (Cockpit Executivo do Mandato): painel estratégico de chefia e deputado sobre todos os módulos do Base30.
--
-- Schema `cockpit`. Quem acessa TUDO daqui: só chefia e deputado (`cockpit.e_gestor()`), nas funções e nas políticas de RLS.
--
-- A) Metas do ano (`cockpit.meta_mandato`): uma por (ano, indicador), upsert idempotente por função auditada.
-- B) Snapshots (`cockpit.snapshot_executivo`): fotografia IMUTÁVEL dos agregados no momento do congelamento. Só nasce e só
--    morre por função auditada (a gestão corrige um snapshot de teste apagando); UPDATE é barrado por gatilho.
-- C) Agregações de leitura (`cockpit.fluxo_mensal`, `seguidores_mensal`, `estoque_crm`, `eleitoral_resumo`,
--    `imprensa_veiculos`): SECURITY DEFINER, SÓ CONTAGENS E SOMAS. Nenhum nome, contato, título, protocolo, texto de
--    card ou de comentário sai daqui (o mesmo princípio de `territorio.presenca_por_municipio`). O app_api continua sem
--    acesso direto às tabelas de origem por causa do Cockpit: quem lê é a função, depois do portão `e_gestor`.
--    O "mês" de cada evento é o mês de Brasília (`core.data_local`); os limites do ano são calculados em
--    `America/Sao_Paulo` e usam intervalo (`>= início AND < fim`), então os índices existentes servem.
--
-- Fluxo (atividade produzida no período) e estoque (base acumulada) saem de funções diferentes de propósito.

CREATE SCHEMA cockpit;
COMMENT ON SCHEMA cockpit IS 'Cockpit Executivo do Mandato: metas, snapshots e agregações (só contagens) para chefia e deputado.';
REVOKE ALL ON SCHEMA cockpit FROM PUBLIC;
GRANT USAGE ON SCHEMA cockpit TO app_api;

CREATE FUNCTION cockpit.e_gestor() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(app.usuario_atual()) AND (app.tem_papel('chefia') OR app.tem_papel('deputado'))
$fn$;
REVOKE ALL ON FUNCTION cockpit.e_gestor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cockpit.e_gestor() TO app_api;

-- Índices que as agregações precisam em tabelas que crescem (a consulta usa intervalo sobre estas colunas).
CREATE INDEX demanda_criada_idx ON atendimento.demanda (criada_em);
CREATE INDEX tarefa_concluido_idx ON mesa.tarefa (concluido_em) WHERE concluido_em IS NOT NULL;
CREATE INDEX dossie_criado_idx ON fiscal.dossie (criado_em);

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Metas
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE cockpit.meta_mandato (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ano              smallint NOT NULL CHECK (ano BETWEEN 2020 AND 2100),
  chave_indicador  text NOT NULL CHECK (chave_indicador IN ('instagram_seguidores', 'youtube_inscritos',
                     'base_crm_leads', 'demandas_atendidas', 'fiscalizacoes_realizadas', 'veiculacoes_imprensa',
                     'atividades_agenda')),
  valor_meta       integer NOT NULL CHECK (valor_meta > 0),
  observacao       text CHECK (observacao IS NULL OR (char_length(observacao) <= 500
                                                      AND observacao !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]')),
  atualizado_por   uuid NOT NULL REFERENCES core.usuario (id),
  atualizado_em    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX meta_mandato_ano_indicador_uq ON cockpit.meta_mandato (ano, chave_indicador);
COMMENT ON TABLE cockpit.meta_mandato IS
  'Meta anual por indicador (meta de seguidores, de base, de entregas). Só cockpit.definir_metas escreve.';

-- ---------------------------------------------------------------------------------------------------------------------
-- B) Snapshots
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE cockpit.snapshot_executivo (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo              text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 3 AND 120 AND titulo !~ '[[:cntrl:]]'),
  ano                 smallint NOT NULL CHECK (ano BETWEEN 2020 AND 2100),
  recorte             text NOT NULL CHECK (recorte IN ('Q1', 'Q2', 'Q3', 'ANUAL')),
  data_referencia     date NOT NULL,
  resumo_json         jsonb NOT NULL CHECK (jsonb_typeof(resumo_json) = 'object'
                                            AND octet_length(resumo_json::text) <= 262144),
  leitura_estrategica text CHECK (leitura_estrategica IS NULL OR char_length(leitura_estrategica) <= 8000),
  criado_por          uuid NOT NULL REFERENCES core.usuario (id),
  criado_em           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX snapshot_executivo_criado_idx ON cockpit.snapshot_executivo (criado_em DESC, id);
COMMENT ON TABLE cockpit.snapshot_executivo IS
  'Fotografia imutável dos agregados do Cockpit. Só números agregados: nenhum dado de cidadão. Não há UPDATE.';

CREATE FUNCTION cockpit.snapshot_imutavel() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  RAISE EXCEPTION 'Snapshot executivo é imutável' USING ERRCODE = 'insufficient_privilege';
END
$fn$;
REVOKE ALL ON FUNCTION cockpit.snapshot_imutavel() FROM PUBLIC;
CREATE TRIGGER snapshot_executivo_sem_update BEFORE UPDATE ON cockpit.snapshot_executivo
  FOR EACH ROW EXECUTE FUNCTION cockpit.snapshot_imutavel();

-- RLS: leitura só da gestão; ninguém escreve direto (o app_api não tem INSERT, UPDATE nem DELETE).
DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['meta_mandato', 'snapshot_executivo'] LOOP
    EXECUTE format('ALTER TABLE cockpit.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE cockpit.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON cockpit.%I TO %I USING (true) WITH CHECK (true)', t || '_dono', t, current_user);
    EXECUTE format('REVOKE ALL ON cockpit.%I FROM PUBLIC', t);
    EXECUTE format('CREATE POLICY %I ON cockpit.%I FOR SELECT TO app_api USING (cockpit.e_gestor())', t || '_ler', t);
    EXECUTE format('GRANT SELECT ON cockpit.%I TO app_api', t);
  END LOOP;
END
$rls$;

-- Metas do ano em lote. Cada item: {chave_indicador, valor_meta, observacao}. `valor_meta` nulo REMOVE a meta do indicador
-- (limpar o campo na tela). Idempotente. A trilha leva só ano, chaves e contagens (nunca a observação).
CREATE FUNCTION cockpit.definir_metas(p_ano integer, p_metas jsonb) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_item jsonb;
  v_chaves text[] := '{}';
  v_removidas text[] := '{}';
  v_valor integer;
BEGIN
  IF NOT cockpit.e_gestor() THEN
    RAISE EXCEPTION 'Só a chefia e o deputado definem metas' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_ano IS NULL OR p_ano NOT BETWEEN 2020 AND 2100 THEN
    RAISE EXCEPTION 'Ano inválido' USING ERRCODE = 'check_violation';
  END IF;
  IF p_metas IS NULL OR jsonb_typeof(p_metas) <> 'array' OR jsonb_array_length(p_metas) = 0
     OR jsonb_array_length(p_metas) > 20 THEN
    RAISE EXCEPTION 'Lista de metas inválida (1 a 20 itens)' USING ERRCODE = 'check_violation';
  END IF;
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_metas) LOOP
    IF jsonb_typeof(v_item) <> 'object' OR jsonb_typeof(v_item -> 'chave_indicador') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'Meta inválida' USING ERRCODE = 'check_violation';
    END IF;
    IF jsonb_typeof(v_item -> 'valor_meta') IS NULL OR jsonb_typeof(v_item -> 'valor_meta') = 'null' THEN
      DELETE FROM cockpit.meta_mandato WHERE ano = p_ano AND chave_indicador = v_item ->> 'chave_indicador';
      v_removidas := v_removidas || (v_item ->> 'chave_indicador');
    ELSE
      IF jsonb_typeof(v_item -> 'valor_meta') <> 'number' THEN
        RAISE EXCEPTION 'Valor de meta inválido' USING ERRCODE = 'check_violation';
      END IF;
      v_valor := (v_item ->> 'valor_meta')::integer;
      INSERT INTO cockpit.meta_mandato AS m (ano, chave_indicador, valor_meta, observacao, atualizado_por)
      VALUES (p_ano, v_item ->> 'chave_indicador', v_valor, nullif(btrim(v_item ->> 'observacao'), ''), v_ator)
      ON CONFLICT (ano, chave_indicador)
        DO UPDATE SET valor_meta = EXCLUDED.valor_meta, observacao = EXCLUDED.observacao,
                      atualizado_por = EXCLUDED.atualizado_por, atualizado_em = now();
      v_chaves := v_chaves || (v_item ->> 'chave_indicador');
    END IF;
  END LOOP;
  PERFORM auditoria.registrar('cockpit.metas_definir', 'cockpit.meta_mandato', p_ano::text,
    jsonb_build_object('ano', p_ano, 'definidas', to_jsonb(v_chaves), 'removidas', to_jsonb(v_removidas)));
  RETURN cardinality(v_chaves) + cardinality(v_removidas);
END
$fn$;

CREATE FUNCTION cockpit.criar_snapshot(p_titulo text, p_ano integer, p_recorte text, p_data_referencia date,
                                       p_resumo jsonb, p_leitura text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  IF NOT cockpit.e_gestor() THEN
    RAISE EXCEPTION 'Só a chefia e o deputado congelam snapshots' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO cockpit.snapshot_executivo (titulo, ano, recorte, data_referencia, resumo_json, leitura_estrategica, criado_por)
  VALUES (btrim(p_titulo), p_ano, p_recorte, p_data_referencia, p_resumo, nullif(btrim(p_leitura), ''), app.usuario_atual())
  RETURNING id INTO v_id;
  PERFORM auditoria.registrar('cockpit.snapshot_criar', 'cockpit.snapshot_executivo', v_id::text,
    jsonb_build_object('ano', p_ano, 'recorte', p_recorte, 'com_leitura', nullif(btrim(p_leitura), '') IS NOT NULL));
  RETURN v_id;
END
$fn$;

CREATE FUNCTION cockpit.apagar_snapshot(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ano smallint;
  v_recorte text;
BEGIN
  IF NOT cockpit.e_gestor() THEN
    RAISE EXCEPTION 'Só a chefia e o deputado apagam snapshots' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM cockpit.snapshot_executivo WHERE id = p_id RETURNING ano, recorte INTO v_ano, v_recorte;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Snapshot inexistente' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar('cockpit.snapshot_apagar', 'cockpit.snapshot_executivo', p_id::text,
    jsonb_build_object('ano', v_ano, 'recorte', v_recorte));
END
$fn$;
REVOKE ALL ON FUNCTION cockpit.definir_metas(integer, jsonb),
  cockpit.criar_snapshot(text, integer, text, date, jsonb, text), cockpit.apagar_snapshot(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cockpit.definir_metas(integer, jsonb),
  cockpit.criar_snapshot(text, integer, text, date, jsonb, text), cockpit.apagar_snapshot(uuid) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- C) Agregações (só contagens e somas)
-- ---------------------------------------------------------------------------------------------------------------------
-- Fluxo mensal de um ano civil de Brasília. Uma linha por (fonte, chave, mês) COM registro: mês sem linha = sem registro
-- (a API devolve null, nunca zero inventado). Chaves:
--   FLOW30   demandas_concluidas (card concluído; rotina administrativa fica de fora)
--   DISK30   protocolos (demandas recebidas)
--   CRM30    novos_contatos (cadastrados no mês, mesmo que depois arquivados)
--   FISCAL30 dossies_abertos | dossies_concluidos (mês da ÚLTIMA ATUALIZAÇÃO do dossiê concluído: o Fiscal30 não guarda a
--            data de conclusão) | encaminhamentos | tipo:<tipo> | destino:<destino> (só enviados: data_envio preenchida e
--            status diferente de rascunho e de arquivado)
--   IMPRENSA total | formato:<f> | tier:<t>
--   AGENDA   total | categoria:<c> (só escopo equipe; plantão e folga são escala, não atividade)
--   SOCIAL   publicacoes:<rede> | visualizacoes:<rede> (soma do campo `visualizacoes`; nula se nenhuma publicação do mês o
--            informa)
CREATE FUNCTION cockpit.fluxo_mensal(p_ano integer)
RETURNS TABLE (o_fonte text, o_chave text, o_mes smallint, o_valor bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ini timestamptz;
  v_fim timestamptz;
BEGIN
  IF NOT cockpit.e_gestor() THEN
    RAISE EXCEPTION 'Sem permissão para o Cockpit' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_ano IS NULL OR p_ano NOT BETWEEN 2020 AND 2100 THEN
    RAISE EXCEPTION 'Ano inválido' USING ERRCODE = 'check_violation';
  END IF;
  v_ini := make_timestamptz(p_ano, 1, 1, 0, 0, 0, 'America/Sao_Paulo');
  v_fim := make_timestamptz(p_ano + 1, 1, 1, 0, 0, 0, 'America/Sao_Paulo');

  RETURN QUERY
  SELECT 'FLOW30'::text, 'demandas_concluidas'::text,
         extract(month FROM core.data_local(t.concluido_em))::smallint, count(*)::bigint
    FROM mesa.tarefa t
   WHERE t.status = 'concluido' AND NOT t.rotina_administrativa AND t.concluido_em >= v_ini AND t.concluido_em < v_fim
   GROUP BY 3;

  RETURN QUERY
  SELECT 'DISK30'::text, 'protocolos'::text,
         extract(month FROM core.data_local(d.criada_em))::smallint, count(*)::bigint
    FROM atendimento.demanda d WHERE d.criada_em >= v_ini AND d.criada_em < v_fim GROUP BY 3;

  RETURN QUERY
  SELECT 'CRM30'::text, 'novos_contatos'::text,
         extract(month FROM core.data_local(p.criado_em))::smallint, count(*)::bigint
    FROM crm.pessoa p WHERE p.criado_em >= v_ini AND p.criado_em < v_fim GROUP BY 3;

  RETURN QUERY
  SELECT 'FISCAL30'::text, 'dossies_abertos'::text,
         extract(month FROM core.data_local(d.criado_em))::smallint, count(*)::bigint
    FROM fiscal.dossie d WHERE d.criado_em >= v_ini AND d.criado_em < v_fim GROUP BY 3;

  RETURN QUERY
  SELECT 'FISCAL30'::text, 'dossies_concluidos'::text,
         extract(month FROM core.data_local(d.atualizado_em))::smallint, count(*)::bigint
    FROM fiscal.dossie d
   WHERE d.status = 'concluido' AND d.atualizado_em >= v_ini AND d.atualizado_em < v_fim GROUP BY 3;

  RETURN QUERY
  WITH enviados AS (
    SELECT e.tipo, e.destino, extract(month FROM e.data_envio)::smallint AS mes
      FROM fiscal.encaminhamento e
     WHERE e.data_envio >= make_date(p_ano, 1, 1) AND e.data_envio <= make_date(p_ano, 12, 31)
       AND e.status NOT IN ('rascunho', 'arquivado')
  )
  SELECT 'FISCAL30'::text, 'encaminhamentos'::text, mes, count(*)::bigint FROM enviados GROUP BY mes
  UNION ALL
  SELECT 'FISCAL30'::text, 'tipo:' || tipo, mes, count(*)::bigint FROM enviados GROUP BY tipo, mes
  UNION ALL
  SELECT 'FISCAL30'::text, 'destino:' || destino, mes, count(*)::bigint FROM enviados GROUP BY destino, mes;

  RETURN QUERY
  WITH v AS (
    SELECT i.formato, i.tier, extract(month FROM i.data_publicacao)::smallint AS mes
      FROM social.veiculacao_imprensa i
     WHERE i.data_publicacao >= make_date(p_ano, 1, 1) AND i.data_publicacao <= make_date(p_ano, 12, 31)
  )
  SELECT 'IMPRENSA'::text, 'total'::text, mes, count(*)::bigint FROM v GROUP BY mes
  UNION ALL
  SELECT 'IMPRENSA'::text, 'formato:' || formato, mes, count(*)::bigint FROM v GROUP BY formato, mes
  UNION ALL
  SELECT 'IMPRENSA'::text, 'tier:' || tier, mes, count(*)::bigint FROM v GROUP BY tier, mes;

  RETURN QUERY
  WITH a AS (
    SELECT c.categoria_atividade AS cat, extract(month FROM core.data_local(c.inicio_em))::smallint AS mes
      FROM equipe.compromisso c
     WHERE c.inicio_em >= v_ini AND c.inicio_em < v_fim AND c.escopo = 'equipe'
       AND c.categoria NOT IN ('plantao', 'folga')
  )
  SELECT 'AGENDA'::text, 'total'::text, mes, count(*)::bigint FROM a GROUP BY mes
  UNION ALL
  SELECT 'AGENDA'::text, 'categoria:' || cat, mes, count(*)::bigint FROM a GROUP BY cat, mes;

  RETURN QUERY
  SELECT 'SOCIAL'::text, 'publicacoes:' || c.rede,
         extract(month FROM core.data_local(p.publicado_em))::smallint, count(*)::bigint
    FROM social.publicacao p JOIN social.canal c ON c.id = p.canal_id
   WHERE p.publicado_em >= v_ini AND p.publicado_em < v_fim GROUP BY c.rede, 3
  UNION ALL
  SELECT 'SOCIAL'::text, 'visualizacoes:' || c.rede,
         extract(month FROM core.data_local(p.publicado_em))::smallint, sum(p.visualizacoes)::bigint
    FROM social.publicacao p JOIN social.canal c ON c.id = p.canal_id
   WHERE p.publicado_em >= v_ini AND p.publicado_em < v_fim GROUP BY c.rede, 3;
END
$fn$;

-- Seguidores no FIM de cada mês: o último snapshot diário coletado dentro do mês (mês sem coleta não tem linha).
CREATE FUNCTION cockpit.seguidores_mensal(p_ano integer)
RETURNS TABLE (o_rede text, o_mes smallint, o_data date, o_seguidores bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NOT cockpit.e_gestor() THEN
    RAISE EXCEPTION 'Sem permissão para o Cockpit' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_ano IS NULL OR p_ano NOT BETWEEN 2020 AND 2100 THEN
    RAISE EXCEPTION 'Ano inválido' USING ERRCODE = 'check_violation';
  END IF;
  RETURN QUERY
  SELECT DISTINCT ON (c.rede, extract(month FROM m.data))
         c.rede, extract(month FROM m.data)::smallint, m.data, m.seguidores
    FROM social.metrica_diaria m JOIN social.canal c ON c.id = m.canal_id
   WHERE m.data >= make_date(p_ano, 1, 1) AND m.data <= make_date(p_ano, 12, 31)
   ORDER BY c.rede, extract(month FROM m.data), m.data DESC;
END
$fn$;

-- Estoque do CRM30 (base acumulada, NÃO fluxo): contatos cadastrados até a data e hoje não arquivados, e grupos ativos.
-- Grupos ativos só têm contagem rigorosa para HOJE: `crm.grupo` guarda só o último `arquivado_em` (reativar o põe de volta
-- em NULL, sem histórico), então o estado de um grupo numa data passada não se reconstrói. Para `p_ate` anterior ao dia
-- de hoje (Brasília) `o_grupos` é NULL (a tela mostra —), nunca a contagem de hoje sob o rótulo de uma data passada.
CREATE FUNCTION cockpit.estoque_crm(p_ate date)
RETURNS TABLE (o_contatos bigint, o_grupos bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NOT cockpit.e_gestor() THEN
    RAISE EXCEPTION 'Sem permissão para o Cockpit' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_ate IS NULL THEN
    RAISE EXCEPTION 'Data inválida' USING ERRCODE = 'check_violation';
  END IF;
  RETURN QUERY
  SELECT (SELECT count(*) FROM crm.pessoa p
           WHERE p.situacao <> 'arquivado' AND p.criado_em < ((p_ate + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')),
         CASE WHEN p_ate >= (now() AT TIME ZONE 'America/Sao_Paulo')::date
              THEN (SELECT count(*) FROM crm.grupo g WHERE g.arquivado_em IS NULL) END;
END
$fn$;

-- Eleitoral: eleição mais recente do candidato com mais votos importados; total e concentração dos 10 maiores municípios.
CREATE FUNCTION cockpit.eleitoral_resumo()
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
  SELECT v.candidato_nome INTO v_candidato
    FROM territorio.votacao_eleitoral v GROUP BY v.candidato_nome ORDER BY sum(v.votos) DESC, v.candidato_nome LIMIT 1;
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

-- Veículos de imprensa mais frequentes no período (nome do veículo é dado público do clipping, não de cidadão).
CREATE FUNCTION cockpit.imprensa_veiculos(p_inicio date, p_fim date, p_limite integer DEFAULT 5)
RETURNS TABLE (o_veiculo text, o_total bigint, o_tier_1 bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NOT cockpit.e_gestor() THEN
    RAISE EXCEPTION 'Sem permissão para o Cockpit' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_inicio IS NULL OR p_fim IS NULL OR p_fim < p_inicio THEN
    RAISE EXCEPTION 'Período inválido' USING ERRCODE = 'check_violation';
  END IF;
  RETURN QUERY
  SELECT i.veiculo, count(*)::bigint, (count(*) FILTER (WHERE i.tier = 'tier_1'))::bigint
    FROM social.veiculacao_imprensa i
   WHERE i.data_publicacao >= p_inicio AND i.data_publicacao <= p_fim
   GROUP BY i.veiculo
   ORDER BY 2 DESC, 1
   LIMIT least(greatest(coalesce(p_limite, 5), 1), 20);
END
$fn$;

REVOKE ALL ON FUNCTION cockpit.fluxo_mensal(integer), cockpit.seguidores_mensal(integer), cockpit.estoque_crm(date),
  cockpit.eleitoral_resumo(), cockpit.imprensa_veiculos(date, date, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cockpit.fluxo_mensal(integer), cockpit.seguidores_mensal(integer), cockpit.estoque_crm(date),
  cockpit.eleitoral_resumo(), cockpit.imprensa_veiculos(date, date, integer) TO app_api;
