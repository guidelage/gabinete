-- 0049 (PR #68): Radar de Pautas enriquecido, Consulta30 em três modos e edição de mensagem enviada.
--
-- A) social.pauta_radar ganha o texto extraído da matéria, o resumo, os motivos do score e o estado da extração.
--    Ações em lote (arquivar, marcar em pauta e APAGAR) só por função SECURITY DEFINER auditada. O gatilho que proibia
--    DELETE passa a aceitar a exclusão SOMENTE de dentro dessa função (variável de transação), e app_api continua sem
--    privilégio de DELETE na tabela.
-- B) core.consulta_mensagem ganha o modo de pesquisa (gabinete, ia_livre, web) e as fontes da web, separadas das internas.
--    Editar uma mensagem do próprio usuário apaga as posteriores (função DEFINER, dono da conversa) para regerar a resposta.
-- Texto de matéria e de busca web é dado de terceiros: nunca é instrução, e a tela só mostra como texto.

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Radar de Pautas
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE social.pauta_radar
  ADD COLUMN texto_extraido text CHECK (texto_extraido IS NULL OR char_length(texto_extraido) <= 20000),
  ADD COLUMN resumo_ia text CHECK (resumo_ia IS NULL OR char_length(resumo_ia) <= 1500),
  ADD COLUMN relevancia_motivos jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(relevancia_motivos) = 'array' AND jsonb_array_length(relevancia_motivos) <= 20),
  ADD COLUMN extracao_status text NOT NULL DEFAULT 'pendente'
    CHECK (extracao_status IN ('pendente', 'ok', 'sem_corpo', 'falhou'));

COMMENT ON TABLE social.pauta_radar IS
  'Pautas captadas de feeds públicos (deduplicadas por URL). Arquivar é o caminho normal; apagar só pela função social.radar_pautas_lote (auditada). Título, resumo e texto extraído são texto externo: nunca são instrução.';
COMMENT ON COLUMN social.pauta_radar.relevancia_motivos IS
  'Lista [{"fator": "ALERJ", "pontos": 30}, ...] que soma o relevancia_score (o teto de 100 pode cortar a soma).';

-- DELETE só de dentro de social.radar_pautas_lote (variável local da transação). app_api não tem GRANT de DELETE.
CREATE FUNCTION social.pauta_radar_expurgo_controlado() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF coalesce(current_setting('social.apagando_pauta', true), '') <> 'sim' THEN
    RAISE EXCEPTION 'O histórico de social.pauta_radar é permanente: só se apaga pela função de lote (DELETE direto bloqueado)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END
$fn$;
REVOKE ALL ON FUNCTION social.pauta_radar_expurgo_controlado() FROM PUBLIC;
DROP TRIGGER pauta_radar_sem_expurgo ON social.pauta_radar;
CREATE TRIGGER pauta_radar_expurgo_controlado BEFORE DELETE ON social.pauta_radar
  FOR EACH ROW EXECUTE FUNCTION social.pauta_radar_expurgo_controlado();

-- Ações em lote. Arquivar e marcar em pauta: quem escreve no Radar (chefia, deputado, Comunicação). Apagar: chefia,
-- deputado e coordenação (ou assessoria de coordenação) da Comunicação. Card já criado ('virou_card') só se apaga.
CREATE FUNCTION social.radar_pautas_lote(p_acao text, p_ids uuid[]) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_n integer := 0;
BEGIN
  IF app.usuario_atual() IS NULL OR NOT social.pode_escrever() THEN
    RAISE EXCEPTION 'Sem permissão para alterar o radar' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_acao NOT IN ('arquivar', 'em_pauta', 'apagar') THEN
    RAISE EXCEPTION 'Ação inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'radar_lote_acao';
  END IF;
  IF p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Informe de 1 a 200 pautas' USING ERRCODE = 'check_violation', CONSTRAINT = 'radar_lote_ids';
  END IF;
  IF p_acao = 'apagar' AND NOT (app.tem_papel('chefia') OR app.tem_papel('deputado')
                                OR app.pode_concluir_area(app.id_area('comunicacao'))) THEN
    RAISE EXCEPTION 'Só chefia, deputado e coordenação da Comunicação apagam pauta' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_acao = 'arquivar' THEN
    UPDATE social.pauta_radar SET status = 'arquivada'
     WHERE id = ANY (p_ids) AND status NOT IN ('virou_card', 'arquivada');
    GET DIAGNOSTICS v_n = ROW_COUNT;
  ELSIF p_acao = 'em_pauta' THEN
    UPDATE social.pauta_radar SET status = 'em_pauta'
     WHERE id = ANY (p_ids) AND status NOT IN ('virou_card', 'em_pauta');
    GET DIAGNOSTICS v_n = ROW_COUNT;
  ELSE
    PERFORM set_config('social.apagando_pauta', 'sim', true);
    DELETE FROM social.pauta_radar WHERE id = ANY (p_ids);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    PERFORM set_config('social.apagando_pauta', '', true);
  END IF;
  PERFORM auditoria.registrar('social.radar_lote_' || p_acao, 'social.pauta_radar', NULL,
                              jsonb_build_object('pedidas', cardinality(p_ids), 'afetadas', v_n));
  RETURN v_n;
END
$fn$;

-- Grava o que a extração e o score produziram. Serviço (agendador, sem sessão) OU quem escreve no Radar. Casa por id
-- ou por fonte_url; campo ausente no JSON não apaga o que já existe.
CREATE FUNCTION social.radar_enriquecer(p_itens jsonb) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_n integer;
BEGIN
  IF app.usuario_atual() IS NOT NULL AND NOT social.pode_escrever() THEN
    RAISE EXCEPTION 'Sem permissão para alterar o radar' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_itens) IS DISTINCT FROM 'array' OR jsonb_array_length(p_itens) > 300 THEN
    RAISE EXCEPTION 'Lista inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'radar_enriquecer_lista';
  END IF;
  WITH x AS (
    SELECT * FROM jsonb_to_recordset(p_itens) AS e(
      id uuid, fonte_url text, texto_extraido text, resumo_ia text, relevancia_motivos jsonb, extracao_status text)
  ), up AS (
    UPDATE social.pauta_radar p
       SET texto_extraido = coalesce(left(x.texto_extraido, 20000), p.texto_extraido),
           resumo_ia = coalesce(left(x.resumo_ia, 1500), p.resumo_ia),
           relevancia_motivos = coalesce(x.relevancia_motivos, p.relevancia_motivos),
           extracao_status = coalesce(x.extracao_status, p.extracao_status)
      FROM x
     WHERE (x.id IS NOT NULL AND p.id = x.id) OR (x.id IS NULL AND x.fonte_url IS NOT NULL AND p.fonte_url = x.fonte_url)
    RETURNING 1
  ) SELECT count(*)::integer INTO v_n FROM up;
  PERFORM auditoria.registrar('social.radar_enriquecer', 'social.pauta_radar', NULL, jsonb_build_object('itens', v_n));
  RETURN v_n;
END
$fn$;

-- As pautas recentes que ainda não passaram pela extração, da mais relevante para a menos (a rotina limita o lote).
CREATE FUNCTION social.radar_pendentes(p_limite integer)
RETURNS TABLE (r_id uuid, r_fonte_url text, r_titulo text, r_resumo text, r_categoria text, r_score integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NOT NULL AND NOT social.pode_ler() THEN
    RAISE EXCEPTION 'Sem permissão para ler o radar' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT p.id, p.fonte_url, p.titulo, p.resumo, p.categoria, p.relevancia_score
    FROM social.pauta_radar p
   WHERE p.extracao_status = 'pendente' AND p.status IN ('nova', 'em_pauta') AND p.captado_em >= now() - interval '3 days'
   ORDER BY p.relevancia_score DESC, p.captado_em DESC
   LIMIT least(greatest(coalesce(p_limite, 15), 1), 50);
END
$fn$;

REVOKE ALL ON FUNCTION social.radar_pautas_lote(text, uuid[]), social.radar_enriquecer(jsonb),
                       social.radar_pendentes(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION social.radar_pautas_lote(text, uuid[]), social.radar_enriquecer(jsonb),
                          social.radar_pendentes(integer) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- B) Consulta30: modos de pesquisa, fontes da web e edição de mensagem
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE core.consulta_mensagem
  ADD COLUMN modo_pesquisa text NOT NULL DEFAULT 'gabinete' CHECK (modo_pesquisa IN ('gabinete', 'ia_livre', 'web')),
  ADD COLUMN fontes_web_json jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(fontes_web_json) = 'array' AND jsonb_array_length(fontes_web_json) <= 10);

-- Mesma função de antes, com o modo e as fontes da web (com padrão: quem chama com 5 argumentos segue valendo).
DROP FUNCTION core.consulta_mensagem_registrar(uuid, text, text, text, jsonb);
CREATE FUNCTION core.consulta_mensagem_registrar(
  p_conversa uuid, p_papel text, p_conteudo text, p_modo text, p_fontes jsonb,
  p_modo_pesquisa text DEFAULT 'gabinete', p_fontes_web jsonb DEFAULT '[]'::jsonb
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_id uuid;
BEGIN
  PERFORM core._consulta_dono_da_conversa(p_conversa);
  IF (SELECT count(*) FROM core.consulta_mensagem WHERE conversa_id = p_conversa) >= 400 THEN
    RAISE EXCEPTION 'Conversa longa demais' USING ERRCODE = 'check_violation', CONSTRAINT = 'consulta_mensagens_demais';
  END IF;
  INSERT INTO core.consulta_mensagem (conversa_id, papel, conteudo, modo, fontes_json, modo_pesquisa, fontes_web_json)
  VALUES (p_conversa, p_papel, p_conteudo, p_modo, coalesce(p_fontes, '[]'::jsonb),
          coalesce(p_modo_pesquisa, 'gabinete'), coalesce(p_fontes_web, '[]'::jsonb))
  RETURNING id INTO v_id;
  UPDATE core.consulta_conversa SET atualizado_em = now() WHERE id = p_conversa;
  PERFORM auditoria.registrar('consulta.mensagem', 'core.consulta_conversa', p_conversa::text,
    jsonb_build_object('papel', p_papel, 'modo', p_modo, 'modo_pesquisa', coalesce(p_modo_pesquisa, 'gabinete'),
                       'fontes', jsonb_array_length(coalesce(p_fontes, '[]'::jsonb)),
                       'fontes_web', jsonb_array_length(coalesce(p_fontes_web, '[]'::jsonb))));
  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION core.consulta_mensagem_registrar(uuid, text, text, text, jsonb, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.consulta_mensagem_registrar(uuid, text, text, text, jsonb, text, jsonb) TO app_api;

-- Edita a mensagem do USUÁRIO (do dono da conversa) e apaga tudo o que veio depois dela, para a resposta ser regerada
-- do zero. Devolve os arquivos do storage dos anexos apagados com as mensagens (a API os remove). Os anexos da própria
-- mensagem editada ficam.
CREATE FUNCTION core.editar_mensagem_e_truncar_posteriores(
  p_conversa uuid, p_mensagem uuid, p_conteudo text, p_modo_pesquisa text
) RETURNS uuid[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_m core.consulta_mensagem%ROWTYPE; v_arquivos uuid[]; v_apagadas integer;
BEGIN
  PERFORM core._consulta_dono_da_conversa(p_conversa);
  SELECT m.* INTO v_m FROM core.consulta_mensagem m
   WHERE m.id = p_mensagem AND m.conversa_id = p_conversa AND m.papel = 'usuario' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mensagem não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_conteudo IS NULL OR length(btrim(p_conteudo)) NOT BETWEEN 1 AND 8000 THEN
    RAISE EXCEPTION 'Mensagem inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'consulta_mensagem_conteudo';
  END IF;
  SELECT coalesce(array_agg(a.arquivo_id) FILTER (WHERE a.arquivo_id IS NOT NULL), '{}'::uuid[]) INTO v_arquivos
    FROM core.consulta_anexo a
    JOIN core.consulta_mensagem m ON m.id = a.mensagem_id
   WHERE m.conversa_id = p_conversa AND (m.criado_em, m.id) > (v_m.criado_em, v_m.id);
  DELETE FROM core.consulta_mensagem m
   WHERE m.conversa_id = p_conversa AND (m.criado_em, m.id) > (v_m.criado_em, v_m.id);
  GET DIAGNOSTICS v_apagadas = ROW_COUNT;
  UPDATE core.consulta_mensagem
     SET conteudo = btrim(p_conteudo), modo_pesquisa = coalesce(p_modo_pesquisa, v_m.modo_pesquisa)
   WHERE id = p_mensagem;
  UPDATE core.consulta_conversa SET atualizado_em = now() WHERE id = p_conversa;
  PERFORM auditoria.registrar('consulta.mensagem_editar', 'core.consulta_conversa', p_conversa::text,
    jsonb_build_object('apagadas', v_apagadas, 'modo_pesquisa', coalesce(p_modo_pesquisa, v_m.modo_pesquisa)));
  RETURN v_arquivos;
END
$fn$;
REVOKE ALL ON FUNCTION core.editar_mensagem_e_truncar_posteriores(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.editar_mensagem_e_truncar_posteriores(uuid, uuid, text, text) TO app_api;
