-- 0052 (Território Eleitoral + Imprensa + Agenda categorizada): base viva para o futuro Cockpit Executivo do Mandato.
--
-- A) Schema `territorio`: votação eleitoral AGREGADA e PÚBLICA do TSE (município/bairro/ano/cargo/candidato). Nenhum dado
--    de eleitor: só totais de votos. FORCE RLS; app_api só LÊ por GRANT e escreve por funções SECURITY DEFINER auditadas
--    (uma importação inteira vira UM evento de auditoria, só contagens). Reimportar é idempotente (UPSERT por chave).
--    Quem lê: chefia, deputado e as áreas Mobilização (`atendimento`) e Articulação Política (`articulacao`).
--    Quem importa: chefia, deputado e `articulacao`. Quem apaga uma carga errada (um ano inteiro): só chefia e deputado.
-- B) social.veiculacao_imprensa: clipping (Imprensa) com formato, tier e tom; vínculo opcional e único com a pauta do
--    Radar que a originou. Leitura para todo membro ativo (social.pode_ler); escrita de chefia, deputado e comunicação
--    (social.pode_escrever). Cada escrita deixa rastro só com ids e classificação (nunca título, URL nem observação).
-- C) Agenda: a coluna `categoria` existente (reuniao, treinamento, plantao, folga, externo, outro) é o TIPO OPERACIONAL
--    do calendário e alimenta o resumo da semana e a escala: NÃO se mexe nela. A classificação institucional do Cockpit
--    entra em coluna nova (`categoria_atividade`), com default `agenda_politica` (retrocompatível) e função própria,
--    sem alterar a assinatura de criar/editar.

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Território Eleitoral
-- ---------------------------------------------------------------------------------------------------------------------
CREATE SCHEMA territorio;
COMMENT ON SCHEMA territorio IS 'Território Eleitoral: votação agregada pública (TSE) por município e bairro. Zero dado de eleitor.';
REVOKE ALL ON SCHEMA territorio FROM PUBLIC;
GRANT USAGE ON SCHEMA territorio TO app_api;

CREATE FUNCTION territorio.pode_ler() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(app.usuario_atual())
     AND (app.tem_papel('chefia') OR app.tem_papel('deputado')
          OR app.membro_da_area('atendimento') OR app.membro_da_area('articulacao'))
$fn$;
CREATE FUNCTION territorio.pode_importar() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(app.usuario_atual())
     AND (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('articulacao'))
$fn$;
CREATE FUNCTION territorio.e_gestor() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(app.usuario_atual()) AND (app.tem_papel('chefia') OR app.tem_papel('deputado'))
$fn$;
REVOKE ALL ON FUNCTION territorio.pode_ler(), territorio.pode_importar(), territorio.e_gestor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION territorio.pode_ler(), territorio.pode_importar(), territorio.e_gestor() TO app_api;

CREATE TABLE territorio.votacao_eleitoral (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ano_eleicao        smallint NOT NULL CHECK (ano_eleicao BETWEEN 1994 AND 2100),
  cargo              text NOT NULL DEFAULT 'deputado_estadual'
                     CHECK (cargo ~ '^[a-z][a-z_]{2,39}$'),
  candidato_nome     text NOT NULL CHECK (char_length(btrim(candidato_nome)) BETWEEN 1 AND 120
                                          AND candidato_nome !~ '[[:cntrl:]]'),
  municipio_ibge     text NOT NULL REFERENCES core.municipio_rj (ibge),
  municipio_nome     text NOT NULL CHECK (char_length(btrim(municipio_nome)) BETWEEN 1 AND 100),
  bairro             text NOT NULL DEFAULT '' CHECK (char_length(bairro) <= 120 AND bairro !~ '[[:cntrl:]]'),
  votos              integer NOT NULL CHECK (votos >= 0),
  fonte              text NOT NULL DEFAULT 'TSE' CHECK (char_length(fonte) BETWEEN 1 AND 60),
  importacao_lote_id uuid,
  criado_por         uuid NOT NULL REFERENCES core.usuario (id),
  criado_em          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX votacao_eleitoral_chave_uq
  ON territorio.votacao_eleitoral (ano_eleicao, cargo, candidato_nome, municipio_ibge, bairro);
CREATE INDEX votacao_eleitoral_ano_idx ON territorio.votacao_eleitoral (ano_eleicao, municipio_ibge);
COMMENT ON TABLE territorio.votacao_eleitoral IS
  'Votação agregada pública do TSE. bairro vazio = consolidado no município. Só funções territorio.* escrevem.';

ALTER TABLE territorio.votacao_eleitoral ENABLE ROW LEVEL SECURITY;
ALTER TABLE territorio.votacao_eleitoral FORCE ROW LEVEL SECURITY;
DO $dono$
BEGIN
  EXECUTE format('CREATE POLICY votacao_eleitoral_dono ON territorio.votacao_eleitoral TO %I USING (true) WITH CHECK (true)', current_user);
END
$dono$;
CREATE POLICY votacao_eleitoral_ler ON territorio.votacao_eleitoral FOR SELECT TO app_api USING (territorio.pode_ler());
REVOKE ALL ON territorio.votacao_eleitoral FROM PUBLIC;
GRANT SELECT ON territorio.votacao_eleitoral TO app_api;

-- Importação em lote (UPSERT idempotente). Cada item: {ano_eleicao, cargo, candidato_nome, municipio_ibge, bairro, votos}.
-- O nome do município vem SEMPRE da tabela oficial (nunca do CSV). Devolve {inseridos, atualizados, lote_id}.
CREATE FUNCTION territorio.importar_votacao(p_itens jsonb) RETURNS jsonb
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
           x.municipio_ibge, btrim(coalesce(x.bairro, '')) AS bairro, sum(x.votos)::integer AS votos
      FROM jsonb_to_recordset(p_itens) AS x(ano_eleicao smallint, cargo text, candidato_nome text, municipio_ibge text,
                                            bairro text, votos bigint)
     GROUP BY 1, 2, 3, 4, 5
  ), gravadas AS (
    INSERT INTO territorio.votacao_eleitoral AS v
           (ano_eleicao, cargo, candidato_nome, municipio_ibge, municipio_nome, bairro, votos, importacao_lote_id, criado_por)
    SELECT e.ano_eleicao, e.cargo, e.candidato_nome, m.ibge, m.nome, e.bairro, e.votos, v_lote, v_ator
      FROM entrada e JOIN core.municipio_rj m ON m.ibge = e.municipio_ibge
    ON CONFLICT (ano_eleicao, cargo, candidato_nome, municipio_ibge, bairro)
      DO UPDATE SET votos = EXCLUDED.votos, importacao_lote_id = EXCLUDED.importacao_lote_id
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

-- Corrige uma carga errada: apaga UM ano inteiro (só gestão). Devolve quantas linhas saíram.
CREATE FUNCTION territorio.apagar_ano(p_ano integer) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_n integer;
BEGIN
  IF NOT territorio.e_gestor() THEN
    RAISE EXCEPTION 'Só a chefia e o deputado apagam uma carga' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM territorio.votacao_eleitoral WHERE ano_eleicao = p_ano;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RAISE EXCEPTION 'Ano sem votação importada' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar('territorio.votacao_apagar_ano', 'territorio.votacao_eleitoral', p_ano::text,
    jsonb_build_object('ano', p_ano, 'linhas', v_n));
  RETURN v_n;
END
$fn$;
REVOKE ALL ON FUNCTION territorio.importar_votacao(jsonb), territorio.apagar_ano(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION territorio.importar_votacao(jsonb), territorio.apagar_ano(integer) TO app_api;

-- Presença do mandato por município: SÓ CONTAGENS (leads do CRM30 não arquivados e demandas do Disk30). Quem pode ler
-- o Território (chefia, deputado, Mobilização e Articulação) é exatamente quem alcança o CRM30 e o Disk30, então o
-- agregado não amplia o acesso; nenhum nome, contato ou protocolo sai daqui.
CREATE FUNCTION territorio.presenca_por_municipio()
RETURNS TABLE (o_municipio_ibge text, o_leads bigint, o_demandas bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NOT territorio.pode_ler() THEN
    RAISE EXCEPTION 'Sem permissão para o Território' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT m.ibge,
         (SELECT count(*) FROM crm.pessoa p WHERE p.municipio_ibge = m.ibge AND p.situacao <> 'arquivado'),
         (SELECT count(*) FROM atendimento.demanda d WHERE d.municipio_ibge = m.ibge)
    FROM core.municipio_rj m
   ORDER BY m.ibge;
END
$fn$;
REVOKE ALL ON FUNCTION territorio.presenca_por_municipio() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION territorio.presenca_por_municipio() TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- B) Imprensa / Clipping
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE social.veiculacao_imprensa (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo          text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 1 AND 300 AND titulo !~ '[[:cntrl:]]'),
  veiculo         text NOT NULL CHECK (char_length(btrim(veiculo)) BETWEEN 1 AND 120 AND veiculo !~ '[[:cntrl:]]'),
  formato         text NOT NULL CHECK (formato IN ('site', 'tv', 'radio', 'papel', 'podcast')),
  tier            text NOT NULL DEFAULT 'tier_2' CHECK (tier IN ('tier_1', 'tier_2', 'tier_3')),
  data_publicacao date NOT NULL,
  url             text CHECK (url IS NULL OR (url ~ '^https://[^[:space:][:cntrl:]]+$' AND char_length(url) <= 500)),
  tom             text NOT NULL DEFAULT 'neutro' CHECK (tom IN ('positivo', 'neutro', 'critico')),
  pauta_radar_id  uuid REFERENCES social.pauta_radar (id) ON DELETE SET NULL,
  observacao      text CHECK (observacao IS NULL OR (char_length(observacao) <= 2000 AND observacao !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]')),
  criado_por      uuid NOT NULL REFERENCES core.usuario (id),
  criado_em       timestamptz NOT NULL DEFAULT now(),
  atualizado_em   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX veiculacao_imprensa_data_idx ON social.veiculacao_imprensa (data_publicacao DESC, id);
CREATE UNIQUE INDEX veiculacao_imprensa_pauta_uq ON social.veiculacao_imprensa (pauta_radar_id) WHERE pauta_radar_id IS NOT NULL;
COMMENT ON TABLE social.veiculacao_imprensa IS
  'Clipping: veiculação do mandato na imprensa. Quadrimestre (Q1 jan-abr, Q2 mai-ago, Q3 set-dez) sai de data_publicacao. A URL é sempre https.';

CREATE TRIGGER veiculacao_imprensa_atualizada BEFORE UPDATE ON social.veiculacao_imprensa
  FOR EACH ROW EXECUTE FUNCTION social.atualizado_em_antes();

-- Rastro: só ids e classificação. Nunca título, URL nem observação.
CREATE FUNCTION social.auditar_imprensa() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_linha jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
BEGIN
  PERFORM auditoria.registrar('imprensa.veiculacao_' || lower(TG_OP), 'social.veiculacao_imprensa', v_linha ->> 'id',
    jsonb_build_object('formato', v_linha ->> 'formato', 'tier', v_linha ->> 'tier', 'tom', v_linha ->> 'tom',
                       'pauta_radar_id', v_linha ->> 'pauta_radar_id'));
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION social.auditar_imprensa() FROM PUBLIC;
CREATE TRIGGER veiculacao_imprensa_auditar AFTER INSERT OR UPDATE OR DELETE ON social.veiculacao_imprensa
  FOR EACH ROW EXECUTE FUNCTION social.auditar_imprensa();

ALTER TABLE social.veiculacao_imprensa ENABLE ROW LEVEL SECURITY;
ALTER TABLE social.veiculacao_imprensa FORCE ROW LEVEL SECURITY;
DO $dono$
BEGIN
  EXECUTE format('CREATE POLICY veiculacao_imprensa_dono ON social.veiculacao_imprensa TO %I USING (true) WITH CHECK (true)', current_user);
END
$dono$;
REVOKE ALL ON social.veiculacao_imprensa FROM PUBLIC;
CREATE POLICY veiculacao_imprensa_ler ON social.veiculacao_imprensa FOR SELECT TO app_api USING (social.pode_ler());
CREATE POLICY veiculacao_imprensa_inserir ON social.veiculacao_imprensa FOR INSERT TO app_api
  WITH CHECK (social.pode_escrever() AND criado_por = app.usuario_atual());
CREATE POLICY veiculacao_imprensa_atualizar ON social.veiculacao_imprensa FOR UPDATE TO app_api
  USING (social.pode_escrever()) WITH CHECK (social.pode_escrever());
CREATE POLICY veiculacao_imprensa_remover ON social.veiculacao_imprensa FOR DELETE TO app_api
  USING (social.pode_escrever());
GRANT SELECT, DELETE ON social.veiculacao_imprensa TO app_api;
GRANT INSERT (titulo, veiculo, formato, tier, data_publicacao, url, tom, pauta_radar_id, observacao, criado_por)
  ON social.veiculacao_imprensa TO app_api;
GRANT UPDATE (titulo, veiculo, formato, tier, data_publicacao, url, tom, observacao) ON social.veiculacao_imprensa TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- C) Agenda categorizada (classificação institucional, sem tocar em `categoria`)
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE equipe.compromisso
  ADD COLUMN categoria_atividade text NOT NULL DEFAULT 'agenda_politica'
  CONSTRAINT compromisso_categoria_atividade_valida CHECK (categoria_atividade IN (
    'agenda_politica', 'reuniao_tecnica_externa', 'reuniao_tecnica_interna', 'evento_palestra', 'imprensa',
    'fiscalizacao', 'audiencia_publica', 'podcast', 'solenidade', 'outros'));
COMMENT ON COLUMN equipe.compromisso.categoria_atividade IS
  'Classificação institucional (Cockpit Executivo). Diferente de `categoria`, que é o tipo operacional do calendário.';

CREATE FUNCTION equipe.compromisso_definir_atividade(p_id uuid, p_atividade text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_c equipe.compromisso%ROWTYPE;
BEGIN
  v_c := equipe._compromisso_exigir_edicao(p_id);
  IF p_atividade IS NULL OR p_atividade NOT IN ('agenda_politica', 'reuniao_tecnica_externa', 'reuniao_tecnica_interna',
       'evento_palestra', 'imprensa', 'fiscalizacao', 'audiencia_publica', 'podcast', 'solenidade', 'outros') THEN
    RAISE EXCEPTION 'Categoria de atividade inválida' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'compromisso_categoria_atividade_valida';
  END IF;
  IF p_atividade IS DISTINCT FROM v_c.categoria_atividade THEN
    UPDATE equipe.compromisso SET categoria_atividade = p_atividade, atualizado_em = now() WHERE id = p_id;
    PERFORM auditoria.registrar('agenda.compromisso_atividade', 'equipe.compromisso', p_id::text,
      jsonb_build_object('compromisso_id', p_id, 'categoria_atividade', p_atividade));
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.compromisso_definir_atividade(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.compromisso_definir_atividade(uuid, text) TO app_api;
