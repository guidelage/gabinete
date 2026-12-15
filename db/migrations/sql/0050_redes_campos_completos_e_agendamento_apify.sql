-- 0050 (PR #69): coleta enriquecida (máximo de campos PÚBLICOS) de YouTube e Instagram, mais TikTok e X pelo Apify, com
-- rotina semanal própria.
--
-- A) core.agendamento_rotina ganha a rotina `coleta_redes_apify` (Instagram, TikTok e X pelo Apify; semanal, PAUSADA no
--    seed: o CI e um ambiente novo nunca disparam rede). `coleta_redes` fica só com o YouTube (API oficial gratuita, diária).
-- B) Colunas novas, todas anuláveis (NULL = a fonte não informou; nunca vira zero):
--    - social.metrica_diaria e social.concorrente_metrica_diaria: dados públicos do perfil (seguindo, views e curtidas
--      totais, bio, link externo, verificado) e `metadados_json` (país, data de criação do canal etc.);
--    - social.publicacao e social.concorrente_publicacao: views, duração, taxa de engajamento (em %), hashtags, descrição
--      completa, thumbnail (https) e `metadados_json` (categoria, ao vivo, fixado, local, música, collabs, amostra de
--      comentários públicos, quotes e bookmarks do X). Nenhum SELECT novo: o GRANT de tabela já cobre as colunas.
-- C) social.ingerir_coleta passa a gravar os campos novos (mesma assinatura e mesmos GRANTs; completa o que existe e
--    nunca apaga com NULL).
-- Tudo aqui é dado público de terceiros: texto externo nunca é instrução, e a tela só o mostra como texto.

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Agendador: rotina separada do Apify
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE core.agendamento_rotina DROP CONSTRAINT agendamento_rotina_rotina_check;
ALTER TABLE core.agendamento_rotina ADD CONSTRAINT agendamento_rotina_rotina_check
  CHECK (rotina IN ('coleta_redes', 'coleta_redes_apify', 'radar_rss', 'automacoes_avaliar'));
INSERT INTO core.agendamento_rotina (rotina, ativo, intervalo_minutos) VALUES ('coleta_redes_apify', false, 10080);

-- ---------------------------------------------------------------------------------------------------------------------
-- B) Campos públicos completos
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE social.metrica_diaria
  ADD COLUMN seguindo bigint CHECK (seguindo IS NULL OR seguindo BETWEEN 0 AND 10000000000),
  ADD COLUMN total_publicacoes bigint CHECK (total_publicacoes IS NULL OR total_publicacoes BETWEEN 0 AND 10000000000),
  ADD COLUMN visualizacoes_totais_canal bigint
    CHECK (visualizacoes_totais_canal IS NULL OR visualizacoes_totais_canal BETWEEN 0 AND 10000000000),
  ADD COLUMN curtidas_totais_perfil bigint
    CHECK (curtidas_totais_perfil IS NULL OR curtidas_totais_perfil BETWEEN 0 AND 10000000000),
  ADD COLUMN bio text CHECK (bio IS NULL OR char_length(bio) <= 2000),
  ADD COLUMN link_externo text CHECK (link_externo IS NULL OR (link_externo ~ '^https://[^[:space:]]+$' AND length(link_externo) <= 500)),
  ADD COLUMN verificado boolean,
  ADD COLUMN metadados_json jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadados_json) = 'object' AND octet_length(metadados_json::text) <= 20000);

ALTER TABLE social.concorrente_metrica_diaria
  ADD COLUMN seguindo bigint CHECK (seguindo IS NULL OR seguindo BETWEEN 0 AND 10000000000),
  ADD COLUMN visualizacoes_totais_canal bigint
    CHECK (visualizacoes_totais_canal IS NULL OR visualizacoes_totais_canal BETWEEN 0 AND 10000000000),
  ADD COLUMN curtidas_totais_perfil bigint
    CHECK (curtidas_totais_perfil IS NULL OR curtidas_totais_perfil BETWEEN 0 AND 10000000000),
  ADD COLUMN bio text CHECK (bio IS NULL OR char_length(bio) <= 2000),
  ADD COLUMN link_externo text CHECK (link_externo IS NULL OR (link_externo ~ '^https://[^[:space:]]+$' AND length(link_externo) <= 500)),
  ADD COLUMN verificado boolean,
  ADD COLUMN metadados_json jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadados_json) = 'object' AND octet_length(metadados_json::text) <= 20000);

ALTER TABLE social.publicacao
  ADD COLUMN visualizacoes bigint CHECK (visualizacoes IS NULL OR visualizacoes BETWEEN 0 AND 10000000000),
  ADD COLUMN duracao_segundos integer CHECK (duracao_segundos IS NULL OR duracao_segundos BETWEEN 0 AND 86400),
  ADD COLUMN taxa_engajamento numeric(8,4) CHECK (taxa_engajamento IS NULL OR taxa_engajamento BETWEEN 0 AND 9999),
  ADD COLUMN hashtags text[] CHECK (hashtags IS NULL OR (cardinality(hashtags) <= 60 AND char_length(array_to_string(hashtags, ' ')) <= 3000)),
  ADD COLUMN descricao_completa text CHECK (descricao_completa IS NULL OR char_length(descricao_completa) <= 10000),
  ADD COLUMN thumbnail_url text CHECK (thumbnail_url IS NULL OR (thumbnail_url ~ '^https://[^[:space:]]+$' AND length(thumbnail_url) <= 500)),
  ADD COLUMN metadados_json jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadados_json) = 'object' AND octet_length(metadados_json::text) <= 20000);

ALTER TABLE social.concorrente_publicacao
  ADD COLUMN salvamentos bigint CHECK (salvamentos IS NULL OR salvamentos BETWEEN 0 AND 10000000000),
  ADD COLUMN duracao_segundos integer CHECK (duracao_segundos IS NULL OR duracao_segundos BETWEEN 0 AND 86400),
  ADD COLUMN taxa_engajamento numeric(8,4) CHECK (taxa_engajamento IS NULL OR taxa_engajamento BETWEEN 0 AND 9999),
  ADD COLUMN hashtags text[] CHECK (hashtags IS NULL OR (cardinality(hashtags) <= 60 AND char_length(array_to_string(hashtags, ' ')) <= 3000)),
  ADD COLUMN descricao_completa text CHECK (descricao_completa IS NULL OR char_length(descricao_completa) <= 10000),
  ADD COLUMN thumbnail_url text CHECK (thumbnail_url IS NULL OR (thumbnail_url ~ '^https://[^[:space:]]+$' AND length(thumbnail_url) <= 500)),
  ADD COLUMN metadados_json jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadados_json) = 'object' AND octet_length(metadados_json::text) <= 20000);

COMMENT ON COLUMN social.publicacao.taxa_engajamento IS
  'Em PORCENTAGEM (4,5231 = 4,5231%): (curtidas + comentários) / visualizações, só quando a fonte informa as visualizações.';
COMMENT ON COLUMN social.publicacao.metadados_json IS
  'Extras públicos do post: categoria, ao_vivo, fixado, local, musica, marcados, comentarios_amostra (só texto e curtidas, nunca autor), tipo_x, quotes, bookmarks. Texto externo: nunca é instrução.';
COMMENT ON COLUMN social.metrica_diaria.metadados_json IS
  'Extras públicos do perfil (país, criação do canal, etc.). Texto externo: nunca é instrução.';

-- ---------------------------------------------------------------------------------------------------------------------
-- C) Ingestão da coleta (mesma função da 0039, com os campos novos)
-- ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION social.ingerir_coleta(p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_origem   text := p_payload ->> 'origem';
  v_chave    text;
  v_n_mc int := 0; v_n_pc int := 0; v_n_cm int := 0; v_n_cp int := 0; v_n_vi int := 0; v_n_pa int := 0;
  v_i_mc int := 0; v_i_pc int := 0; v_i_cm int := 0; v_i_cp int := 0; v_i_vi int := 0; v_i_pa int := 0;
  v_novos_vi int := 0; v_novas_pa int := 0;
  v_total    int;
  v_resultado jsonb;
BEGIN
  IF app.usuario_atual() IS NOT NULL THEN
    RAISE EXCEPTION 'A ingestão da coleta é caminho de serviço, não de uma sessão de pessoa'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Payload inválido' USING ERRCODE = 'check_violation';
  END IF;
  IF v_origem IS NULL OR v_origem NOT IN ('github_actions', 'local_cli', 'manual') THEN
    RAISE EXCEPTION 'Origem da coleta inválida' USING ERRCODE = 'check_violation';
  END IF;
  FOREACH v_chave IN ARRAY ARRAY['metricas_canal', 'publicacoes_canal', 'concorrentes_metricas',
                                 'concorrentes_publicacoes', 'videos', 'pautas', 'modulos'] LOOP
    IF p_payload -> v_chave IS NOT NULL AND (jsonb_typeof(p_payload -> v_chave) <> 'array'
                                             OR jsonb_array_length(p_payload -> v_chave) > 2000) THEN
      RAISE EXCEPTION 'Lista % inválida ou acima do limite', v_chave USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  -- 5.1 Métrica diária do canal do mandato (nunca zera o que o CSV já trouxe: greatest/coalesce).
  WITH x AS (
    SELECT DISTINCT ON (c.id, e.data) c.id AS canal_id, e.data, e.seguidores,
           e.seguidores_liquidos, coalesce(e.visualizacoes, 0) AS visualizacoes, coalesce(e.interacoes, 0) AS interacoes,
           e.seguindo, e.total_publicacoes, e.visualizacoes_totais_canal, e.curtidas_totais_perfil, e.bio,
           e.link_externo, e.verificado, coalesce(e.metadados_json, '{}'::jsonb) AS metadados_json
      FROM jsonb_to_recordset(coalesce(p_payload -> 'metricas_canal', '[]')) AS e(
             rede text, data date, seguidores bigint, seguidores_liquidos bigint, visualizacoes bigint, interacoes bigint,
             seguindo bigint, total_publicacoes bigint, visualizacoes_totais_canal bigint, curtidas_totais_perfil bigint,
             bio text, link_externo text, verificado boolean, metadados_json jsonb)
      JOIN social.canal c ON c.rede = e.rede
     ORDER BY c.id, e.data
  ), ins AS (
    INSERT INTO social.metrica_diaria AS m (canal_id, data, seguidores, seguidores_liquidos, visualizacoes, interacoes,
           seguindo, total_publicacoes, visualizacoes_totais_canal, curtidas_totais_perfil, bio, link_externo, verificado,
           metadados_json)
    SELECT canal_id, data, seguidores, seguidores_liquidos, visualizacoes, interacoes, seguindo, total_publicacoes,
           visualizacoes_totais_canal, curtidas_totais_perfil, bio, link_externo, verificado, metadados_json FROM x
    ON CONFLICT (canal_id, data) DO UPDATE
       SET seguidores = EXCLUDED.seguidores,
           seguidores_liquidos = coalesce(EXCLUDED.seguidores_liquidos, m.seguidores_liquidos),
           visualizacoes = greatest(m.visualizacoes, EXCLUDED.visualizacoes),
           interacoes = greatest(m.interacoes, EXCLUDED.interacoes),
           seguindo = coalesce(EXCLUDED.seguindo, m.seguindo),
           total_publicacoes = coalesce(EXCLUDED.total_publicacoes, m.total_publicacoes),
           visualizacoes_totais_canal = coalesce(EXCLUDED.visualizacoes_totais_canal, m.visualizacoes_totais_canal),
           curtidas_totais_perfil = coalesce(EXCLUDED.curtidas_totais_perfil, m.curtidas_totais_perfil),
           bio = coalesce(EXCLUDED.bio, m.bio),
           link_externo = coalesce(EXCLUDED.link_externo, m.link_externo),
           verificado = coalesce(EXCLUDED.verificado, m.verificado),
           metadados_json = m.metadados_json || EXCLUDED.metadados_json
    RETURNING 1
  ) SELECT count(*) INTO v_n_mc FROM ins;
  v_i_mc := jsonb_array_length(coalesce(p_payload -> 'metricas_canal', '[]')) - v_n_mc;

  -- 5.2 Publicações do canal do mandato (Instagram e X pelo Apify; só contadores públicos).
  WITH x AS (
    SELECT DISTINCT ON (c.id, e.chave_externa) c.id AS canal_id, e.chave_externa, e.titulo, e.formato, e.publicado_em,
           coalesce(e.curtidas, 0) AS curtidas, coalesce(e.comentarios, 0) AS comentarios,
           coalesce(e.compartilhamentos, 0) AS compartilhamentos, coalesce(e.salvamentos, 0) AS salvamentos,
           e.url_externa, e.visualizacoes, e.duracao_segundos, e.taxa_engajamento, e.hashtags, e.descricao_completa,
           e.thumbnail_url, coalesce(e.metadados_json, '{}'::jsonb) AS metadados_json
      FROM jsonb_to_recordset(coalesce(p_payload -> 'publicacoes_canal', '[]')) AS e(
             rede text, chave_externa text, titulo text, formato text, publicado_em timestamptz, curtidas bigint,
             comentarios bigint, compartilhamentos bigint, salvamentos bigint, url_externa text, visualizacoes bigint,
             duracao_segundos integer, taxa_engajamento numeric, hashtags text[], descricao_completa text,
             thumbnail_url text, metadados_json jsonb)
      JOIN social.canal c ON c.rede = e.rede
     ORDER BY c.id, e.chave_externa
  ), ins AS (
    INSERT INTO social.publicacao AS p (canal_id, chave_externa, titulo, formato, publicado_em, curtidas, comentarios,
                                        compartilhamentos, salvamentos, url_externa, visualizacoes, duracao_segundos,
                                        taxa_engajamento, hashtags, descricao_completa, thumbnail_url, metadados_json)
    SELECT canal_id, chave_externa, titulo, formato, publicado_em, curtidas, comentarios, compartilhamentos, salvamentos,
           url_externa, visualizacoes, duracao_segundos, taxa_engajamento, hashtags, descricao_completa, thumbnail_url,
           metadados_json
      FROM x
    ON CONFLICT (canal_id, chave_externa) WHERE chave_externa IS NOT NULL DO UPDATE
       SET curtidas = greatest(p.curtidas, EXCLUDED.curtidas),
           comentarios = greatest(p.comentarios, EXCLUDED.comentarios),
           compartilhamentos = greatest(p.compartilhamentos, EXCLUDED.compartilhamentos),
           salvamentos = greatest(p.salvamentos, EXCLUDED.salvamentos),
           visualizacoes = greatest(p.visualizacoes, EXCLUDED.visualizacoes),
           duracao_segundos = coalesce(EXCLUDED.duracao_segundos, p.duracao_segundos),
           taxa_engajamento = coalesce(EXCLUDED.taxa_engajamento, p.taxa_engajamento),
           hashtags = coalesce(EXCLUDED.hashtags, p.hashtags),
           descricao_completa = coalesce(EXCLUDED.descricao_completa, p.descricao_completa),
           thumbnail_url = coalesce(EXCLUDED.thumbnail_url, p.thumbnail_url),
           metadados_json = p.metadados_json || EXCLUDED.metadados_json
    RETURNING 1
  ) SELECT count(*) INTO v_n_pc FROM ins;
  v_i_pc := jsonb_array_length(coalesce(p_payload -> 'publicacoes_canal', '[]')) - v_n_pc;

  -- 5.3 Métrica diária dos concorrentes (NULL = não informado; o que já existe só é completado).
  WITH x AS (
    SELECT DISTINCT ON (c.id, e.data) c.id AS concorrente_id, e.data, e.seguidores, e.seguidores_liquidos,
           e.visualizacoes, e.interacoes, e.publicacoes_total, e.seguindo, e.visualizacoes_totais_canal,
           e.curtidas_totais_perfil, e.bio, e.link_externo, e.verificado, coalesce(e.metadados_json, '{}'::jsonb) AS metadados_json
      FROM jsonb_to_recordset(coalesce(p_payload -> 'concorrentes_metricas', '[]')) AS e(
             rede text, handle text, data date, seguidores bigint, seguidores_liquidos bigint, visualizacoes bigint,
             interacoes bigint, publicacoes_total bigint, seguindo bigint, visualizacoes_totais_canal bigint,
             curtidas_totais_perfil bigint, bio text, link_externo text, verificado boolean, metadados_json jsonb)
      JOIN social.concorrente c ON c.rede = e.rede AND lower(c.handle) = lower(e.handle) AND c.ativo
     ORDER BY c.id, e.data
  ), ins AS (
    INSERT INTO social.concorrente_metrica_diaria AS m (concorrente_id, data, seguidores, seguidores_liquidos,
                                                        visualizacoes, interacoes, publicacoes_total, fonte_coleta,
                                                        seguindo, visualizacoes_totais_canal, curtidas_totais_perfil, bio,
                                                        link_externo, verificado, metadados_json)
    SELECT concorrente_id, data, seguidores, seguidores_liquidos, visualizacoes, interacoes, publicacoes_total, v_origem,
           seguindo, visualizacoes_totais_canal, curtidas_totais_perfil, bio, link_externo, verificado, metadados_json
      FROM x
    ON CONFLICT (concorrente_id, data) DO UPDATE
       SET seguidores = coalesce(EXCLUDED.seguidores, m.seguidores),
           seguidores_liquidos = coalesce(EXCLUDED.seguidores_liquidos, m.seguidores_liquidos),
           visualizacoes = coalesce(EXCLUDED.visualizacoes, m.visualizacoes),
           interacoes = coalesce(EXCLUDED.interacoes, m.interacoes),
           publicacoes_total = coalesce(EXCLUDED.publicacoes_total, m.publicacoes_total),
           fonte_coleta = EXCLUDED.fonte_coleta,
           seguindo = coalesce(EXCLUDED.seguindo, m.seguindo),
           visualizacoes_totais_canal = coalesce(EXCLUDED.visualizacoes_totais_canal, m.visualizacoes_totais_canal),
           curtidas_totais_perfil = coalesce(EXCLUDED.curtidas_totais_perfil, m.curtidas_totais_perfil),
           bio = coalesce(EXCLUDED.bio, m.bio),
           link_externo = coalesce(EXCLUDED.link_externo, m.link_externo),
           verificado = coalesce(EXCLUDED.verificado, m.verificado),
           metadados_json = m.metadados_json || EXCLUDED.metadados_json
    RETURNING 1
  ) SELECT count(*) INTO v_n_cm FROM ins;
  v_i_cm := jsonb_array_length(coalesce(p_payload -> 'concorrentes_metricas', '[]')) - v_n_cm;

  -- 5.4 Publicações dos concorrentes.
  WITH x AS (
    SELECT DISTINCT ON (c.id, e.chave_externa) c.id AS concorrente_id, e.chave_externa, e.titulo,
           coalesce(e.formato, 'outro') AS formato, e.publicado_em, e.visualizacoes, e.curtidas, e.comentarios,
           e.compartilhamentos, e.url_externa, e.salvamentos, e.duracao_segundos, e.taxa_engajamento, e.hashtags,
           e.descricao_completa, e.thumbnail_url, coalesce(e.metadados_json, '{}'::jsonb) AS metadados_json
      FROM jsonb_to_recordset(coalesce(p_payload -> 'concorrentes_publicacoes', '[]')) AS e(
             rede text, handle text, chave_externa text, titulo text, formato text, publicado_em timestamptz,
             visualizacoes bigint, curtidas bigint, comentarios bigint, compartilhamentos bigint, url_externa text,
             salvamentos bigint, duracao_segundos integer, taxa_engajamento numeric, hashtags text[],
             descricao_completa text, thumbnail_url text, metadados_json jsonb)
      JOIN social.concorrente c ON c.rede = e.rede AND lower(c.handle) = lower(e.handle) AND c.ativo
     ORDER BY c.id, e.chave_externa
  ), ins AS (
    INSERT INTO social.concorrente_publicacao AS p (concorrente_id, chave_externa, titulo, formato, publicado_em,
                                                    visualizacoes, curtidas, comentarios, compartilhamentos, url_externa,
                                                    salvamentos, duracao_segundos, taxa_engajamento, hashtags,
                                                    descricao_completa, thumbnail_url, metadados_json)
    SELECT concorrente_id, chave_externa, titulo, formato, publicado_em, visualizacoes, curtidas, comentarios,
           compartilhamentos, url_externa, salvamentos, duracao_segundos, taxa_engajamento, hashtags,
           descricao_completa, thumbnail_url, metadados_json FROM x
    ON CONFLICT (concorrente_id, chave_externa) DO UPDATE
       SET visualizacoes = coalesce(EXCLUDED.visualizacoes, p.visualizacoes),
           curtidas = coalesce(EXCLUDED.curtidas, p.curtidas),
           comentarios = coalesce(EXCLUDED.comentarios, p.comentarios),
           compartilhamentos = coalesce(EXCLUDED.compartilhamentos, p.compartilhamentos),
           salvamentos = coalesce(EXCLUDED.salvamentos, p.salvamentos),
           duracao_segundos = coalesce(EXCLUDED.duracao_segundos, p.duracao_segundos),
           taxa_engajamento = coalesce(EXCLUDED.taxa_engajamento, p.taxa_engajamento),
           hashtags = coalesce(EXCLUDED.hashtags, p.hashtags),
           descricao_completa = coalesce(EXCLUDED.descricao_completa, p.descricao_completa),
           thumbnail_url = coalesce(EXCLUDED.thumbnail_url, p.thumbnail_url),
           metadados_json = p.metadados_json || EXCLUDED.metadados_json
    RETURNING 1
  ) SELECT count(*) INTO v_n_cp FROM ins;
  v_i_cp := jsonb_array_length(coalesce(p_payload -> 'concorrentes_publicacoes', '[]')) - v_n_cp;

  -- 5.5 Acervo de vídeos. A edição humana vence a automática: transcrição "manual" nunca é sobrescrita, e gancho, tema,
  -- formato e notas só entram quando estão vazios.
  WITH x AS (
    SELECT DISTINCT ON (e.rede, e.chave_externa) e.rede, e.chave_externa, e.titulo, e.url_externa, e.publicado_em,
           e.duracao_segundos, e.visualizacoes, e.curtidas, e.comentarios, e.compartilhamentos, e.transcricao_texto,
           e.transcricao_idioma, e.transcricao_fonte, e.gancho_abertura, e.tema_principal, e.formato_roteiro,
           coalesce(e.transcricao_status, 'pendente') AS transcricao_status,
           CASE WHEN e.alvo = 'canal' THEN c.id END AS canal_id,
           CASE WHEN e.alvo = 'concorrente' THEN k.id END AS concorrente_id
      FROM jsonb_to_recordset(coalesce(p_payload -> 'videos', '[]')) AS e(
             alvo text, rede text, handle text, chave_externa text, titulo text, url_externa text, publicado_em timestamptz,
             duracao_segundos integer, visualizacoes bigint, curtidas bigint, comentarios bigint, compartilhamentos bigint,
             transcricao_texto text, transcricao_idioma text, transcricao_status text, transcricao_fonte text,
             gancho_abertura text, tema_principal text, formato_roteiro text)
      LEFT JOIN social.canal c ON e.alvo = 'canal' AND c.rede = e.rede
      LEFT JOIN social.concorrente k ON e.alvo = 'concorrente' AND k.rede = e.rede AND lower(k.handle) = lower(e.handle)
                                    AND k.ativo
     WHERE (e.alvo = 'canal' AND c.id IS NOT NULL) OR (e.alvo = 'concorrente' AND k.id IS NOT NULL)
     ORDER BY e.rede, e.chave_externa
  ), ins AS (
    INSERT INTO social.video_acervo AS v (canal_id, concorrente_id, rede, chave_externa, titulo, url_externa, publicado_em,
           duracao_segundos, visualizacoes, curtidas, comentarios, compartilhamentos, transcricao_texto,
           transcricao_idioma, transcricao_status, transcricao_fonte, gancho_abertura, tema_principal, formato_roteiro)
    SELECT canal_id, concorrente_id, rede, chave_externa, titulo, url_externa, publicado_em, duracao_segundos,
           visualizacoes, curtidas, comentarios, compartilhamentos, transcricao_texto, transcricao_idioma,
           transcricao_status, transcricao_fonte, gancho_abertura, tema_principal, formato_roteiro FROM x
    ON CONFLICT (rede, chave_externa) DO UPDATE
       SET titulo = EXCLUDED.titulo,
           url_externa = coalesce(EXCLUDED.url_externa, v.url_externa),
           publicado_em = coalesce(EXCLUDED.publicado_em, v.publicado_em),
           duracao_segundos = coalesce(EXCLUDED.duracao_segundos, v.duracao_segundos),
           visualizacoes = coalesce(EXCLUDED.visualizacoes, v.visualizacoes),
           curtidas = coalesce(EXCLUDED.curtidas, v.curtidas),
           comentarios = coalesce(EXCLUDED.comentarios, v.comentarios),
           compartilhamentos = coalesce(EXCLUDED.compartilhamentos, v.compartilhamentos),
           transcricao_texto = CASE WHEN v.transcricao_fonte = 'manual' OR EXCLUDED.transcricao_texto IS NULL
                                    THEN v.transcricao_texto ELSE EXCLUDED.transcricao_texto END,
           transcricao_idioma = CASE WHEN v.transcricao_fonte = 'manual' OR EXCLUDED.transcricao_texto IS NULL
                                     THEN v.transcricao_idioma ELSE EXCLUDED.transcricao_idioma END,
           transcricao_fonte = CASE WHEN v.transcricao_fonte = 'manual' OR EXCLUDED.transcricao_texto IS NULL
                                    THEN v.transcricao_fonte ELSE EXCLUDED.transcricao_fonte END,
           transcricao_status = CASE WHEN v.transcricao_fonte = 'manual' OR v.transcricao_status = 'pronta'
                                          AND EXCLUDED.transcricao_texto IS NULL THEN v.transcricao_status
                                     ELSE EXCLUDED.transcricao_status END,
           gancho_abertura = coalesce(v.gancho_abertura, EXCLUDED.gancho_abertura),
           tema_principal = coalesce(v.tema_principal, EXCLUDED.tema_principal),
           formato_roteiro = coalesce(v.formato_roteiro, EXCLUDED.formato_roteiro)
    RETURNING (xmax = 0) AS novo
  ) SELECT count(*), count(*) FILTER (WHERE novo) INTO v_n_vi, v_novos_vi FROM ins;
  v_i_vi := jsonb_array_length(coalesce(p_payload -> 'videos', '[]')) - v_n_vi;

  -- 5.6 Radar de pautas (deduplicada por URL; o status que a equipe definiu nunca é desfeito).
  WITH x AS (
    SELECT DISTINCT ON (e.fonte_url) e.titulo, e.resumo, e.fonte_nome, e.fonte_url, e.publicado_em,
           coalesce(e.categoria, 'outro') AS categoria, coalesce(e.relevancia_score, 0) AS relevancia_score,
           coalesce(e.palavras_chave, '{}') AS palavras_chave
      FROM jsonb_to_recordset(coalesce(p_payload -> 'pautas', '[]')) AS e(
             titulo text, resumo text, fonte_nome text, fonte_url text, publicado_em timestamptz, categoria text,
             relevancia_score integer, palavras_chave text[])
     ORDER BY e.fonte_url
  ), ins AS (
    INSERT INTO social.pauta_radar AS p (titulo, resumo, fonte_nome, fonte_url, publicado_em, categoria,
                                         relevancia_score, palavras_chave)
    SELECT titulo, resumo, fonte_nome, fonte_url, publicado_em, categoria, relevancia_score, palavras_chave FROM x
    ON CONFLICT (fonte_url) DO UPDATE
       SET relevancia_score = EXCLUDED.relevancia_score,
           palavras_chave = EXCLUDED.palavras_chave,
           resumo = coalesce(EXCLUDED.resumo, p.resumo)
    RETURNING (xmax = 0) AS novo
  ) SELECT count(*), count(*) FILTER (WHERE novo) INTO v_n_pa, v_novas_pa FROM ins;
  v_i_pa := jsonb_array_length(coalesce(p_payload -> 'pautas', '[]')) - v_n_pa;

  v_total := v_n_mc + v_n_pc + v_n_cm + v_n_cp + v_n_vi + v_n_pa;

  -- 5.7 Log da execução (um registro por módulo; sem módulo informado, um registro geral).
  IF jsonb_array_length(coalesce(p_payload -> 'modulos', '[]')) = 0 THEN
    INSERT INTO social.coleta_execucao (origem, rede_ou_modulo, status, itens_processados)
    VALUES (v_origem, 'geral', 'ok', v_total);
  ELSE
    INSERT INTO social.coleta_execucao (origem, rede_ou_modulo, status, itens_processados, resumo)
    SELECT v_origem, left(btrim(m.nome), 60), m.status, coalesce(m.itens, 0), left(m.resumo, 500)
      FROM jsonb_to_recordset(p_payload -> 'modulos') AS m(nome text, status text, itens integer, resumo text);
  END IF;

  v_resultado := jsonb_build_object(
    'metricas_canal', v_n_mc, 'publicacoes_canal', v_n_pc, 'concorrentes_metricas', v_n_cm,
    'concorrentes_publicacoes', v_n_cp, 'videos', v_n_vi, 'videos_novos', v_novos_vi, 'pautas', v_n_pa,
    'pautas_novas', v_novas_pa,
    'ignorados', jsonb_build_object('metricas_canal', v_i_mc, 'publicacoes_canal', v_i_pc,
                                    'concorrentes_metricas', v_i_cm, 'concorrentes_publicacoes', v_i_cp,
                                    'videos', v_i_vi, 'pautas', v_i_pa));
  PERFORM auditoria.registrar('social.coleta', 'social.coleta_execucao', NULL,
                              jsonb_build_object('origem', v_origem, 'itens', v_total));
  RETURN v_resultado;
END
$fn$;
