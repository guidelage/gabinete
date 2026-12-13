-- 0045 (PR #64): Consulta30 (histórico pessoal), cache das APIs públicas e Fluxograma de Automações.
-- A 0044 já pertence ao PR #63 (Sininho do Disk30 Conversas); por isso esta é a 0045.
--
-- A) core.consulta_historico: cada pessoa lê e apaga SÓ o próprio histórico (FORCE RLS). A escrita passa por função
--    que audita só o modo, os escopos e as contagens, nunca a pergunta nem a resposta.
-- B) core.api_publica_cache: dado público oficial (BrasilAPI, PNCP, Câmara, Senado, DataJud). Sem PII do gabinete; só o
--    app_api lê e grava (via função), com expiração.
-- C) core.automacao_fluxo / core.automacao_execucao: gatilhos, condições e ações TIPADAS num grafo JSON validado no
--    banco. Zero expressão livre. Membros ativos veem os fluxos ativos; só chefia e deputado criam, editam, ativam e
--    simulam, sempre por função auditada. As ações do motor são funções fechadas (notificar, criar card, etiqueta,
--    responsável), com limite anti-loop por fluxo e deduplicação por evento.

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Histórico da Consulta30
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE core.consulta_historico (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id     uuid NOT NULL REFERENCES core.usuario (id),
  pergunta       text NOT NULL CHECK (length(btrim(pergunta)) BETWEEN 1 AND 500),
  resposta_texto text NOT NULL CHECK (length(resposta_texto) BETWEEN 1 AND 8000),
  modo           text NOT NULL CHECK (modo IN ('local', 'byok')),
  escopos        text[] NOT NULL CHECK (cardinality(escopos) BETWEEN 1 AND 8),
  fontes_json    jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(fontes_json) = 'array'
                                                          AND jsonb_array_length(fontes_json) <= 60),
  criado_em      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consulta_historico_usuario_idx ON core.consulta_historico (usuario_id, criado_em DESC);
COMMENT ON TABLE core.consulta_historico IS
  'Histórico pessoal da Consulta30. Cada pessoa vê só o seu. A resposta cita registros por título e link interno, nunca nome, telefone nem texto de cidadão.';

ALTER TABLE core.consulta_historico ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.consulta_historico FORCE ROW LEVEL SECURITY;
CREATE POLICY consulta_historico_ler ON core.consulta_historico FOR SELECT TO app_api
  USING (usuario_id = app.usuario_atual());
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY consulta_historico_dono ON core.consulta_historico TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON core.consulta_historico FROM PUBLIC;
GRANT SELECT ON core.consulta_historico TO app_api;  -- escrita só pelas funções

CREATE FUNCTION core.consulta_registrar(p_pergunta text, p_resposta text, p_modo text, p_escopos text[], p_fontes jsonb)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_u uuid := app.usuario_atual(); v_id uuid;
BEGIN
  IF v_u IS NULL THEN
    RAISE EXCEPTION 'Sem sessão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO core.consulta_historico (usuario_id, pergunta, resposta_texto, modo, escopos, fontes_json)
  VALUES (v_u, p_pergunta, p_resposta, p_modo, p_escopos, coalesce(p_fontes, '[]'::jsonb))
  RETURNING id INTO v_id;
  -- Teto de 100 por pessoa: o excedente mais antigo sai.
  DELETE FROM core.consulta_historico h
   WHERE h.usuario_id = v_u
     AND h.id IN (SELECT x.id FROM core.consulta_historico x WHERE x.usuario_id = v_u
                   ORDER BY x.criado_em DESC, x.id DESC OFFSET 100);
  PERFORM auditoria.registrar('consulta.perguntar', 'core.consulta_historico', v_id::text,
    jsonb_build_object('modo', p_modo, 'escopos', to_jsonb(p_escopos), 'fontes', jsonb_array_length(coalesce(p_fontes, '[]'::jsonb))));
  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION core.consulta_registrar(text, text, text, text[], jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.consulta_registrar(text, text, text, text[], jsonb) TO app_api;

CREATE FUNCTION core.consulta_apagar(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_u uuid := app.usuario_atual();
BEGIN
  IF v_u IS NULL THEN
    RAISE EXCEPTION 'Sem sessão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM core.consulta_historico WHERE id = p_id AND usuario_id = v_u;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Consulta não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar('consulta.apagar', 'core.consulta_historico', p_id::text, '{}'::jsonb);
END
$fn$;
REVOKE ALL ON FUNCTION core.consulta_apagar(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.consulta_apagar(uuid) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- B) Cache das APIs públicas oficiais
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE core.api_publica_cache (
  chave_hash    text PRIMARY KEY CHECK (chave_hash ~ '^[0-9a-f]{64}$'),
  fonte         text NOT NULL CHECK (fonte IN ('brasilapi', 'pncp', 'camara', 'senado', 'datajud')),
  payload_json  jsonb NOT NULL CHECK (pg_column_size(payload_json) <= 1048576),
  consultado_em timestamptz NOT NULL,
  expira_em     timestamptz NOT NULL,
  CHECK (expira_em > consultado_em)
);
CREATE INDEX api_publica_cache_expira_idx ON core.api_publica_cache (expira_em);
COMMENT ON TABLE core.api_publica_cache IS
  'Cache de respostas de APIs públicas oficiais (allowlist fixa). A chave é o SHA-256 da consulta; nunca dado privado do gabinete.';

ALTER TABLE core.api_publica_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.api_publica_cache FORCE ROW LEVEL SECURITY;
CREATE POLICY api_publica_cache_ler ON core.api_publica_cache FOR SELECT TO app_api
  USING (app.usuario_atual() IS NOT NULL AND expira_em > now());
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY api_publica_cache_dono ON core.api_publica_cache TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON core.api_publica_cache FROM PUBLIC;
GRANT SELECT ON core.api_publica_cache TO app_api;

CREATE FUNCTION core.api_publica_cache_gravar(p_chave text, p_fonte text, p_payload jsonb, p_ttl_segundos integer)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NULL THEN
    RAISE EXCEPTION 'Sem sessão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_ttl_segundos IS NULL OR p_ttl_segundos NOT BETWEEN 30 AND 86400 THEN
    RAISE EXCEPTION 'TTL inválido' USING ERRCODE = 'check_violation';
  END IF;
  DELETE FROM core.api_publica_cache WHERE expira_em < now() - interval '1 day';
  INSERT INTO core.api_publica_cache (chave_hash, fonte, payload_json, consultado_em, expira_em)
  VALUES (p_chave, p_fonte, p_payload, now(), now() + make_interval(secs => p_ttl_segundos))
  ON CONFLICT (chave_hash) DO UPDATE
     SET payload_json = EXCLUDED.payload_json, consultado_em = EXCLUDED.consultado_em, expira_em = EXCLUDED.expira_em;
END
$fn$;
REVOKE ALL ON FUNCTION core.api_publica_cache_gravar(text, text, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.api_publica_cache_gravar(text, text, jsonb, integer) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- C) Fluxograma de Automações
-- ---------------------------------------------------------------------------------------------------------------------
-- Forma do grafo: {"nos":[{"id","tipo","x","y","config"}], "arestas":[{"de","para"}]}. O banco confere a FORMA (tipos,
-- limites, ids, arestas que existem, um único gatilho, só ações da lista fechada). A semântica por gatilho (campos e
-- operadores permitidos) e a ausência de ciclo são conferidas na API, e o motor ainda tem teto de passos e conjunto de
-- visitados (dupla defesa).
CREATE FUNCTION core.automacao_grafo_valido(p_grafo jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_no jsonb; v_a jsonb; v_ids text[] := '{}'; v_id text; v_tipo text; v_gatilhos integer := 0; v_gatilho_id text;
BEGIN
  IF p_grafo IS NULL OR jsonb_typeof(p_grafo) <> 'object' OR pg_column_size(p_grafo) > 65536
     OR (p_grafo - 'nos' - 'arestas') <> '{}'::jsonb
     OR jsonb_typeof(p_grafo -> 'nos') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_grafo -> 'arestas') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_grafo -> 'nos') NOT BETWEEN 1 AND 30
     OR jsonb_array_length(p_grafo -> 'arestas') > 60 THEN
    RETURN false;
  END IF;
  FOR v_no IN SELECT * FROM jsonb_array_elements(p_grafo -> 'nos') LOOP
    IF jsonb_typeof(v_no) <> 'object' OR (v_no - 'id' - 'tipo' - 'x' - 'y' - 'config') <> '{}'::jsonb
       OR jsonb_typeof(v_no -> 'id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_no -> 'tipo') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_no -> 'x') IS DISTINCT FROM 'number'
       OR jsonb_typeof(v_no -> 'y') IS DISTINCT FROM 'number'
       OR jsonb_typeof(v_no -> 'config') IS DISTINCT FROM 'object'
       OR abs((v_no ->> 'x')::numeric) > 20000 OR abs((v_no ->> 'y')::numeric) > 20000
       OR length((v_no -> 'config')::text) > 2000 THEN
      RETURN false;
    END IF;
    v_id := v_no ->> 'id';
    v_tipo := v_no ->> 'tipo';
    IF v_id !~ '^[a-z0-9_-]{1,24}$' OR v_id = ANY (v_ids) OR v_tipo NOT IN ('gatilho', 'condicao', 'acao') THEN
      RETURN false;
    END IF;
    v_ids := v_ids || v_id;
    IF v_tipo = 'gatilho' THEN
      v_gatilhos := v_gatilhos + 1;
      v_gatilho_id := v_id;
    ELSIF v_tipo = 'acao'
          AND coalesce(v_no -> 'config' ->> 'acao', '') NOT IN ('notificar', 'criar_card', 'aplicar_etiqueta', 'atribuir_responsavel') THEN
      RETURN false;
    END IF;
  END LOOP;
  IF v_gatilhos <> 1 THEN
    RETURN false;
  END IF;
  FOR v_a IN SELECT * FROM jsonb_array_elements(p_grafo -> 'arestas') LOOP
    IF jsonb_typeof(v_a) <> 'object' OR (v_a - 'de' - 'para') <> '{}'::jsonb
       OR jsonb_typeof(v_a -> 'de') IS DISTINCT FROM 'string' OR jsonb_typeof(v_a -> 'para') IS DISTINCT FROM 'string'
       OR NOT ((v_a ->> 'de') = ANY (v_ids)) OR NOT ((v_a ->> 'para') = ANY (v_ids))
       OR (v_a ->> 'de') = (v_a ->> 'para') OR (v_a ->> 'para') = v_gatilho_id THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END
$fn$;

CREATE FUNCTION core.automacao_tem_acao(p_grafo jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(p_grafo -> 'nos') n WHERE n ->> 'tipo' = 'acao')
$fn$;

CREATE TABLE core.automacao_fluxo (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome         text NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 80),
  descricao    text CHECK (descricao IS NULL OR length(descricao) <= 400),
  ativo        boolean NOT NULL DEFAULT false,
  gatilho_tipo text NOT NULL CHECK (gatilho_tipo IN ('nova_conversa_disk30', 'novo_protocolo_urgente',
                                                      'card_parado_flow30', 'pauta_radar_alta', 'escala_vencendo')),
  grafo_json   jsonb NOT NULL CHECK (core.automacao_grafo_valido(grafo_json)),
  criado_por   uuid NOT NULL REFERENCES core.usuario (id),
  criado_em    timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT ativo OR core.automacao_tem_acao(grafo_json))
);
CREATE INDEX automacao_fluxo_gatilho_idx ON core.automacao_fluxo (gatilho_tipo) WHERE ativo;

CREATE TABLE core.automacao_execucao (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fluxo_id     uuid NOT NULL REFERENCES core.automacao_fluxo (id) ON DELETE CASCADE,
  modo         text NOT NULL CHECK (modo IN ('real', 'simulacao')),
  status       text NOT NULL CHECK (status IN ('ok', 'ignorado', 'erro')),
  resumo       text NOT NULL CHECK (length(resumo) BETWEEN 1 AND 500),
  executado_em timestamptz NOT NULL DEFAULT now(),
  chave_evento text CHECK (chave_evento IS NULL OR length(chave_evento) BETWEEN 1 AND 120)
);
CREATE INDEX automacao_execucao_fluxo_idx ON core.automacao_execucao (fluxo_id, executado_em DESC);
-- Deduplicação por evento: o mesmo evento (conversa, protocolo, card, pauta) dispara o mesmo fluxo uma vez só.
CREATE UNIQUE INDEX automacao_execucao_evento_uq ON core.automacao_execucao (fluxo_id, chave_evento)
  WHERE modo = 'real' AND chave_evento IS NOT NULL AND status = 'ok';
COMMENT ON TABLE core.automacao_execucao IS
  'Registro de cada execução (real ou simulada) de um fluxo. Só o resumo curto e a chave do evento (ids), nunca PII nem segredo.';

ALTER TABLE core.automacao_fluxo ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.automacao_fluxo FORCE ROW LEVEL SECURITY;
ALTER TABLE core.automacao_execucao ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.automacao_execucao FORCE ROW LEVEL SECURITY;
CREATE POLICY automacao_fluxo_ler ON core.automacao_fluxo FOR SELECT TO app_api
  USING (app.usuario_atual() IS NOT NULL AND (ativo OR app.tem_papel('chefia') OR app.tem_papel('deputado')));
CREATE POLICY automacao_execucao_ler ON core.automacao_execucao FOR SELECT TO app_api
  USING (app.usuario_atual() IS NOT NULL
         AND EXISTS (SELECT 1 FROM core.automacao_fluxo f WHERE f.id = automacao_execucao.fluxo_id));
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY automacao_fluxo_dono ON core.automacao_fluxo TO %I USING (true) WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY automacao_execucao_dono ON core.automacao_execucao TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON core.automacao_fluxo, core.automacao_execucao FROM PUBLIC;
GRANT SELECT ON core.automacao_fluxo, core.automacao_execucao TO app_api;  -- escrita só pelas funções

CREATE FUNCTION core._automacao_exigir_gestao() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_u uuid := app.usuario_atual();
BEGIN
  IF v_u IS NULL OR NOT (app.tem_papel('chefia') OR app.tem_papel('deputado')) THEN
    RAISE EXCEPTION 'Só chefia e deputado gerenciam automações' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_u;
END
$fn$;
REVOKE ALL ON FUNCTION core._automacao_exigir_gestao() FROM PUBLIC;

CREATE FUNCTION core.automacao_pode_gerir() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT app.usuario_atual() IS NOT NULL AND (app.tem_papel('chefia') OR app.tem_papel('deputado')) $fn$;
REVOKE ALL ON FUNCTION core.automacao_pode_gerir() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_pode_gerir() TO app_api;

CREATE FUNCTION core.automacao_fluxo_gravar(p_id uuid, p_nome text, p_descricao text, p_gatilho text, p_grafo jsonb)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_u uuid := core._automacao_exigir_gestao(); v_id uuid := p_id;
BEGIN
  IF v_id IS NULL THEN
    IF (SELECT count(*) FROM core.automacao_fluxo) >= 50 THEN
      RAISE EXCEPTION 'Limite de 50 fluxos' USING ERRCODE = 'check_violation', CONSTRAINT = 'automacao_limite_fluxos';
    END IF;
    INSERT INTO core.automacao_fluxo (nome, descricao, gatilho_tipo, grafo_json, criado_por)
    VALUES (p_nome, p_descricao, p_gatilho, p_grafo, v_u) RETURNING id INTO v_id;
    PERFORM auditoria.registrar('automacao.criar', 'core.automacao_fluxo', v_id::text,
      jsonb_build_object('gatilho', p_gatilho, 'nos', jsonb_array_length(p_grafo -> 'nos')));
  ELSE
    UPDATE core.automacao_fluxo
       SET nome = p_nome, descricao = p_descricao, gatilho_tipo = p_gatilho, grafo_json = p_grafo,
           atualizado_em = now(),
           -- editar o desenho de um fluxo ativo o pausa: nada muda sem ser revisado de novo
           ativo = false
     WHERE id = v_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Fluxo não encontrado' USING ERRCODE = 'no_data_found';
    END IF;
    PERFORM auditoria.registrar('automacao.editar', 'core.automacao_fluxo', v_id::text,
      jsonb_build_object('gatilho', p_gatilho, 'nos', jsonb_array_length(p_grafo -> 'nos')));
  END IF;
  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION core.automacao_fluxo_gravar(uuid, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_fluxo_gravar(uuid, text, text, text, jsonb) TO app_api;

CREATE FUNCTION core.automacao_fluxo_ativar(p_id uuid, p_ativo boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM core._automacao_exigir_gestao();
  UPDATE core.automacao_fluxo SET ativo = p_ativo, atualizado_em = now() WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Fluxo não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar(CASE WHEN p_ativo THEN 'automacao.ativar' ELSE 'automacao.pausar' END,
    'core.automacao_fluxo', p_id::text, '{}'::jsonb);
END
$fn$;
REVOKE ALL ON FUNCTION core.automacao_fluxo_ativar(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_fluxo_ativar(uuid, boolean) TO app_api;

CREATE FUNCTION core.automacao_fluxo_apagar(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM core._automacao_exigir_gestao();
  DELETE FROM core.automacao_fluxo WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Fluxo não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar('automacao.apagar', 'core.automacao_fluxo', p_id::text, '{}'::jsonb);
END
$fn$;
REVOKE ALL ON FUNCTION core.automacao_fluxo_apagar(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_fluxo_apagar(uuid) TO app_api;

-- Simulação: só registra o fato (modo 'simulacao'), sem nenhuma ação. Só chefia e deputado.
CREATE FUNCTION core.automacao_simulacao_registrar(p_id uuid, p_resumo text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM core._automacao_exigir_gestao();
  IF NOT EXISTS (SELECT 1 FROM core.automacao_fluxo WHERE id = p_id) THEN
    RAISE EXCEPTION 'Fluxo não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO core.automacao_execucao (fluxo_id, modo, status, resumo) VALUES (p_id, 'simulacao', 'ok', left(p_resumo, 500));
  DELETE FROM core.automacao_execucao e
   WHERE e.fluxo_id = p_id AND e.id IN (SELECT x.id FROM core.automacao_execucao x WHERE x.fluxo_id = p_id
                                          ORDER BY x.executado_em DESC, x.id DESC OFFSET 200);
  PERFORM auditoria.registrar('automacao.simular', 'core.automacao_fluxo', p_id::text, '{}'::jsonb);
END
$fn$;
REVOKE ALL ON FUNCTION core.automacao_simulacao_registrar(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_simulacao_registrar(uuid, text) TO app_api;

-- ---- Motor: leitura dos fluxos ativos e registro de execução (rodam sem usuário: webhook e rotinas) -----------------
-- O criador do fluxo precisa continuar ativo e com papel de chefia/deputado: sem isso o fluxo não dispara.
CREATE FUNCTION core._automacao_autor_valido(p_usuario uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM core.usuario u WHERE u.id = p_usuario AND u.ativo)
     AND (app.usuario_tem_papel(p_usuario, 'chefia') OR app.usuario_tem_papel(p_usuario, 'deputado'))
$fn$;
REVOKE ALL ON FUNCTION core._automacao_autor_valido(uuid) FROM PUBLIC;

CREATE FUNCTION core.automacao_fluxos_para_disparo(p_gatilho text)
RETURNS TABLE (o_id uuid, o_nome text, o_grafo jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT f.id, f.nome, f.grafo_json FROM core.automacao_fluxo f
   WHERE f.ativo AND f.gatilho_tipo = p_gatilho AND core._automacao_autor_valido(f.criado_por)
   ORDER BY f.criado_em, f.id
   LIMIT 20
$fn$;
REVOKE ALL ON FUNCTION core.automacao_fluxos_para_disparo(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_fluxos_para_disparo(text) TO app_api;

-- Anti-loop: no máximo 10 execuções reais por minuto e 120 por hora por fluxo. Devolve false se estourou.
CREATE FUNCTION core.automacao_dentro_do_limite(p_fluxo uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT (SELECT count(*) FROM core.automacao_execucao e WHERE e.fluxo_id = p_fluxo AND e.modo = 'real'
             AND e.executado_em > now() - interval '1 minute') < 10
     AND (SELECT count(*) FROM core.automacao_execucao e WHERE e.fluxo_id = p_fluxo AND e.modo = 'real'
             AND e.executado_em > now() - interval '1 hour') < 120
$fn$;
REVOKE ALL ON FUNCTION core.automacao_dentro_do_limite(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_dentro_do_limite(uuid) TO app_api;

-- Registra a execução real. Devolve false se a chave do evento já foi executada com sucesso (evento repetido).
CREATE FUNCTION core.automacao_execucao_registrar(p_fluxo uuid, p_status text, p_resumo text, p_chave text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF p_status NOT IN ('ok', 'ignorado', 'erro') THEN
    RAISE EXCEPTION 'Status inválido' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.automacao_fluxo f WHERE f.id = p_fluxo AND f.ativo) THEN
    RAISE EXCEPTION 'Fluxo inativo' USING ERRCODE = 'no_data_found';
  END IF;
  BEGIN
    INSERT INTO core.automacao_execucao (fluxo_id, modo, status, resumo, chave_evento)
    VALUES (p_fluxo, 'real', p_status, left(p_resumo, 500), p_chave);
  EXCEPTION WHEN unique_violation THEN
    RETURN false;
  END;
  DELETE FROM core.automacao_execucao e
   WHERE e.fluxo_id = p_fluxo AND e.id IN (SELECT x.id FROM core.automacao_execucao x WHERE x.fluxo_id = p_fluxo
                                             ORDER BY x.executado_em DESC, x.id DESC OFFSET 200);
  PERFORM auditoria.registrar('automacao.executar', 'core.automacao_fluxo', p_fluxo::text,
    jsonb_build_object('status', p_status));
  RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION core.automacao_execucao_registrar(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_execucao_registrar(uuid, text, text, text) TO app_api;

-- Já executou este evento (antes de gastar ações)?
CREATE FUNCTION core.automacao_evento_ja_executado(p_fluxo uuid, p_chave text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM core.automacao_execucao e WHERE e.fluxo_id = p_fluxo AND e.chave_evento = p_chave
                    AND e.modo = 'real' AND e.status = 'ok')
$fn$;
REVOKE ALL ON FUNCTION core.automacao_evento_ja_executado(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_evento_ja_executado(uuid, text) TO app_api;

-- ---- Sininho da automação (só ponteiro: o fluxo) ---------------------------------------------------------------------
ALTER TABLE mesa.notificacao ADD COLUMN fluxo_id uuid REFERENCES core.automacao_fluxo (id) ON DELETE CASCADE;
ALTER TABLE mesa.notificacao DROP CONSTRAINT notificacao_tipo_check;
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_tipo_check
  CHECK (tipo IN ('atribuicao', 'mencao', 'comentario', 'status', 'sla_atencao', 'sla_estourado',
                  'mensagem', 'mencao_mural', 'convite_agenda', 'escala_atualizada',
                  'mencao_conversa', 'conversa_atribuida', 'automacao'));
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_fluxo_coerente CHECK (
  (tipo = 'automacao') = (fluxo_id IS NOT NULL)
  AND (tipo <> 'automacao' OR (tarefa_id IS NULL AND mensagem_id IS NULL AND comentario_id IS NULL
                               AND compromisso_id IS NULL AND escala_regra_id IS NULL AND conversa_id IS NULL
                               AND sla_alerta_id IS NULL AND relogio IS NULL)));
-- As demais regras de origem não se aplicam à automação: o ELSE (card) exigiria tarefa_id.
ALTER TABLE mesa.notificacao DROP CONSTRAINT notificacao_origem_coerente;
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_origem_coerente CHECK (
  CASE WHEN tipo = 'automacao' THEN true
       WHEN tipo IN ('mensagem', 'mencao_mural')
         THEN tarefa_id IS NULL AND mensagem_id IS NOT NULL AND autor_id IS NOT NULL AND comentario_id IS NULL
              AND compromisso_id IS NULL AND escala_regra_id IS NULL AND conversa_id IS NULL
       WHEN tipo = 'convite_agenda'
         THEN tarefa_id IS NULL AND mensagem_id IS NULL AND comentario_id IS NULL
              AND compromisso_id IS NOT NULL AND autor_id IS NOT NULL AND escala_regra_id IS NULL AND conversa_id IS NULL
       WHEN tipo = 'escala_atualizada'
         THEN tarefa_id IS NULL AND mensagem_id IS NULL AND comentario_id IS NULL
              AND compromisso_id IS NULL AND escala_regra_id IS NOT NULL AND autor_id IS NOT NULL AND conversa_id IS NULL
       WHEN tipo IN ('mencao_conversa', 'conversa_atribuida')
         THEN tarefa_id IS NULL AND mensagem_id IS NULL AND comentario_id IS NULL
              AND compromisso_id IS NULL AND escala_regra_id IS NULL AND conversa_id IS NOT NULL AND autor_id IS NOT NULL
       ELSE tarefa_id IS NOT NULL AND mensagem_id IS NULL AND compromisso_id IS NULL AND escala_regra_id IS NULL
            AND conversa_id IS NULL
  END);
CREATE INDEX notificacao_fluxo_idx ON mesa.notificacao (fluxo_id) WHERE fluxo_id IS NOT NULL;
COMMENT ON COLUMN mesa.notificacao.fluxo_id IS
  'Âncora do aviso de automação (tipo automacao). Só o id do fluxo: nenhum texto de cidadão ou de card é gravado.';

CREATE FUNCTION core.automacao_fluxo_visivel_id(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT app.usuario_atual() IS NOT NULL AND EXISTS (SELECT 1 FROM core.automacao_fluxo f WHERE f.id = p_id)
$fn$;
REVOKE ALL ON FUNCTION core.automacao_fluxo_visivel_id(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_fluxo_visivel_id(uuid) TO app_api;

DROP POLICY notificacao_ler ON mesa.notificacao;
CREATE POLICY notificacao_ler ON mesa.notificacao FOR SELECT TO app_api USING (
  usuario_id = app.usuario_atual()
  AND ((tarefa_id IS NOT NULL AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = notificacao.tarefa_id))
       OR (mensagem_id IS NOT NULL AND EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = notificacao.mensagem_id))
       OR (compromisso_id IS NOT NULL AND equipe.compromisso_visivel_id(compromisso_id))
       OR (escala_regra_id IS NOT NULL AND EXISTS (SELECT 1 FROM equipe.escala_regra e WHERE e.id = notificacao.escala_regra_id))
       OR (conversa_id IS NOT NULL AND atendimento.conversa_visivel_id(conversa_id))
       OR (fluxo_id IS NOT NULL AND core.automacao_fluxo_visivel_id(fluxo_id))));
DROP POLICY notificacao_marcar_lida ON mesa.notificacao;
CREATE POLICY notificacao_marcar_lida ON mesa.notificacao FOR UPDATE TO app_api
  USING (usuario_id = app.usuario_atual()
         AND ((tarefa_id IS NOT NULL AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = notificacao.tarefa_id))
              OR (mensagem_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = notificacao.mensagem_id))
              OR (compromisso_id IS NOT NULL AND equipe.compromisso_visivel_id(compromisso_id))
              OR (escala_regra_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM equipe.escala_regra e WHERE e.id = notificacao.escala_regra_id))
              OR (conversa_id IS NOT NULL AND atendimento.conversa_visivel_id(conversa_id))
              OR (fluxo_id IS NOT NULL AND core.automacao_fluxo_visivel_id(fluxo_id))))
  WITH CHECK (usuario_id = app.usuario_atual());

-- ---- Ações do motor (funções FECHADAS: nada de SQL nem expressão vinda do grafo) ------------------------------------
-- Cada uma só roda para um fluxo ATIVO cujo autor ainda é chefia/deputado ativo, e audita só ids e contagens.
CREATE FUNCTION core._automacao_fluxo_ativo(p_fluxo uuid) RETURNS core.automacao_fluxo
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_f core.automacao_fluxo;
BEGIN
  SELECT * INTO v_f FROM core.automacao_fluxo f WHERE f.id = p_fluxo AND f.ativo;
  IF NOT FOUND OR NOT core._automacao_autor_valido(v_f.criado_por) THEN
    RAISE EXCEPTION 'Fluxo inativo' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN v_f;
END
$fn$;
REVOKE ALL ON FUNCTION core._automacao_fluxo_ativo(uuid) FROM PUBLIC;

-- Avisa pessoas (até 30) e/ou todos os membros ativos de uma área. Devolve quantas pessoas foram avisadas.
CREATE FUNCTION core.automacao_acao_notificar(p_fluxo uuid, p_usuarios uuid[], p_area text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_f core.automacao_fluxo := core._automacao_fluxo_ativo(p_fluxo); v_alvos uuid[]; v_u uuid; v_n integer := 0;
BEGIN
  IF coalesce(cardinality(p_usuarios), 0) > 30 THEN
    RAISE EXCEPTION 'Destinatários demais' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(array_agg(DISTINCT x), '{}') INTO v_alvos FROM (
    SELECT u.id AS x FROM core.usuario u WHERE u.ativo AND u.id = ANY (coalesce(p_usuarios, '{}'))
    UNION
    SELECT m.usuario_id FROM core.membro_area m JOIN core.usuario u ON u.id = m.usuario_id AND u.ativo
      JOIN core.area a ON a.id = m.area_id
     WHERE p_area IS NOT NULL AND a.codigo = p_area AND m.ativo
  ) q;
  FOREACH v_u IN ARRAY v_alvos LOOP
    EXIT WHEN v_n >= 30;
    INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, fluxo_id)
    VALUES (v_u, 'automacao', NULL, NULL, v_f.id);
    PERFORM mesa.notificacao_podar(v_u);
    v_n := v_n + 1;
  END LOOP;
  PERFORM auditoria.registrar('automacao.acao_notificar', 'core.automacao_fluxo', p_fluxo::text,
    jsonb_build_object('avisados', v_n));
  RETURN v_n;
END
$fn$;
REVOKE ALL ON FUNCTION core.automacao_acao_notificar(uuid, uuid[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_acao_notificar(uuid, uuid[], text) TO app_api;

CREATE FUNCTION core.automacao_acao_criar_card(p_fluxo uuid, p_area text, p_titulo text, p_descricao text,
                                               p_prioridade text, p_referencia text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_f core.automacao_fluxo := core._automacao_fluxo_ativo(p_fluxo); v_area uuid; v_id uuid; v_titulo text;
BEGIN
  SELECT a.id INTO v_area FROM core.area a WHERE a.codigo = p_area AND a.ativa;
  IF v_area IS NULL THEN
    RAISE EXCEPTION 'Área inválida' USING ERRCODE = 'check_violation';
  END IF;
  IF p_prioridade NOT IN ('baixa', 'media', 'alta', 'urgente') THEN
    RAISE EXCEPTION 'Prioridade inválida' USING ERRCODE = 'check_violation';
  END IF;
  v_titulo := left(btrim(p_titulo) || CASE WHEN p_referencia IS NULL OR btrim(p_referencia) = '' THEN ''
                                           ELSE ' · ' || btrim(p_referencia) END, 200);
  INSERT INTO mesa.tarefa (titulo, descricao, area_id, origem, rotina_descricao, status, prioridade, criado_por)
  VALUES (v_titulo, coalesce(nullif(left(btrim(coalesce(p_descricao, '')), 4000), ''), 'Card criado por automação.'), v_area, 'rotina',
          left('Automação: ' || v_f.nome, 200), 'a_fazer', p_prioridade, v_f.criado_por)
  RETURNING id INTO v_id;
  PERFORM auditoria.registrar('automacao.acao_criar_card', 'core.automacao_fluxo', p_fluxo::text,
    jsonb_build_object('tarefa_id', v_id, 'area_id', v_area));
  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION core.automacao_acao_criar_card(uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_acao_criar_card(uuid, text, text, text, text, text) TO app_api;

CREATE FUNCTION core.automacao_acao_aplicar_etiqueta(p_fluxo uuid, p_tarefa uuid, p_etiqueta uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_f core.automacao_fluxo := core._automacao_fluxo_ativo(p_fluxo);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = p_tarefa AND t.confidencialidade = 'interno') THEN
    RAISE EXCEPTION 'Card inválido' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO mesa.tarefa_etiqueta (tarefa_id, etiqueta_id, criado_por) VALUES (p_tarefa, p_etiqueta, v_f.criado_por)
  ON CONFLICT DO NOTHING;
  PERFORM auditoria.registrar('automacao.acao_etiqueta', 'core.automacao_fluxo', p_fluxo::text,
    jsonb_build_object('tarefa_id', p_tarefa, 'etiqueta_id', p_etiqueta));
END
$fn$;
REVOKE ALL ON FUNCTION core.automacao_acao_aplicar_etiqueta(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_acao_aplicar_etiqueta(uuid, uuid, uuid) TO app_api;

CREATE FUNCTION core.automacao_acao_atribuir(p_fluxo uuid, p_tarefa uuid, p_usuario uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_f core.automacao_fluxo := core._automacao_fluxo_ativo(p_fluxo);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = p_tarefa AND t.confidencialidade = 'interno'
                    AND t.status IN ('backlog', 'a_fazer', 'em_andamento', 'aguardando_terceiro', 'em_revisao')) THEN
    RAISE EXCEPTION 'Card inválido' USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE mesa.tarefa SET responsavel_id = p_usuario WHERE id = p_tarefa;  -- o gatilho confere se é membro ativo da área
  PERFORM auditoria.registrar('automacao.acao_atribuir', 'core.automacao_fluxo', p_fluxo::text,
    jsonb_build_object('tarefa_id', p_tarefa, 'para', p_usuario, 'autor_fluxo', v_f.criado_por));
END
$fn$;
REVOKE ALL ON FUNCTION core.automacao_acao_atribuir(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_acao_atribuir(uuid, uuid, uuid) TO app_api;

-- ---- Eventos periódicos (cards parados, pautas quentes, escalas que vencem) -------------------------------------------
-- Só dados que NÃO são restritos nem de cidadão: id, área, prioridade e dias.
CREATE FUNCTION core.automacao_cards_parados(p_dias integer)
RETURNS TABLE (o_tarefa uuid, o_area text, o_prioridade text, o_dias integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT t.id, a.codigo, t.prioridade, floor(extract(epoch FROM (now() - t.atualizado_em)) / 86400)::integer
    FROM mesa.tarefa t JOIN core.area a ON a.id = t.area_id
   WHERE t.confidencialidade = 'interno' AND t.status IN ('em_andamento', 'aguardando_terceiro', 'em_revisao')
     AND t.atualizado_em < now() - make_interval(days => greatest(p_dias, 1))
   ORDER BY t.atualizado_em LIMIT 100
$fn$;
REVOKE ALL ON FUNCTION core.automacao_cards_parados(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_cards_parados(integer) TO app_api;

CREATE FUNCTION core.automacao_pautas_quentes(p_minimo integer)
RETURNS TABLE (o_pauta uuid, o_titulo text, o_categoria text, o_score integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT p.id, left(p.titulo, 160), p.categoria, p.relevancia_score::integer
    FROM social.pauta_radar p
   WHERE p.relevancia_score >= p_minimo AND p.status IN ('nova', 'em_pauta') AND p.captado_em > now() - interval '3 days'
   ORDER BY p.relevancia_score DESC, p.captado_em DESC LIMIT 50
$fn$;
REVOKE ALL ON FUNCTION core.automacao_pautas_quentes(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_pautas_quentes(integer) TO app_api;

CREATE FUNCTION core.automacao_escalas_vencendo(p_dias integer)
RETURNS TABLE (o_regra uuid, o_usuario uuid, o_tipo text, o_dias integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT e.id, e.usuario_id, e.tipo, (e.data_fim - current_date)::integer
    FROM equipe.escala_regra e
   WHERE e.ativa AND e.data_fim IS NOT NULL AND e.data_fim >= current_date AND e.data_fim <= current_date + greatest(p_dias, 0)
   ORDER BY e.data_fim LIMIT 100
$fn$;
REVOKE ALL ON FUNCTION core.automacao_escalas_vencendo(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.automacao_escalas_vencendo(integer) TO app_api;

-- ---- Saúde das integrações: última coleta real de Redes e Radar (só leitura, para quem é da casa) ---------------------
CREATE FUNCTION core.integracoes_ultima_coleta()
RETURNS TABLE (o_modulo text, o_status text, o_itens integer, o_executado_em timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT DISTINCT ON (c.rede_ou_modulo) c.rede_ou_modulo, c.status, c.itens_processados, c.executado_em
    FROM social.coleta_execucao c WHERE app.usuario_atual() IS NOT NULL
   ORDER BY c.rede_ou_modulo, c.executado_em DESC
$fn$;
REVOKE ALL ON FUNCTION core.integracoes_ultima_coleta() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.integracoes_ultima_coleta() TO app_api;

-- Funções puras de validação: ninguém além do dono precisa executá-las (o CHECK roda como dono, dentro das funções).
REVOKE ALL ON FUNCTION core.automacao_grafo_valido(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.automacao_tem_acao(jsonb) FROM PUBLIC;
