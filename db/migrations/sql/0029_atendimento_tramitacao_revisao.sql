-- 0029_atendimento_tramitacao_revisao: Fase 2 do Atende30 (PR #49 — Tramitação, Ponte Segura com Flow30 e Portão em_revisao).
--
-- 1. atendimento.pode_aprovar_resposta(): espelha a alçada de aprovação de em_revisao do Flow30 para o Atende30:
--    chefia, deputado ou coordenador ativo da área atendimento (estagiário e assessor não aprovam).
-- 2. atendimento.andamento (Nível 3 — Restrito, FORCE ROW LEVEL SECURITY): linha do tempo operacional imutável.
--    app_api tem apenas SELECT e INSERT (sem UPDATE nem DELETE); gatilho BEFORE UPDATE/DELETE reforça imutabilidade.
--    Auditoria leva apenas UUIDs e tipo (nunca nota).
-- 3. atendimento.resposta (Nível 3 — Restrito, FORCE ROW LEVEL SECURITY): rascunho e revisão da resposta ao cidadão.
--    - Respostas aprovadas ou devolvidas são imutáveis (novas tentativas criam versão seguinte).
--    - Apenas perfis aprovadores (atendimento.pode_aprovar_resposta()) podem transicionar em_revisao -> aprovada | devolvida.
--    - Devolução exige motivo_devolucao com >= 5 caracteres úteis.
--    - Gatilho em atendimento.demanda bloqueia status_publico = 'respondida' sem resposta em status = 'aprovada'.
--    - Função atendimento.revisar_resposta() (SECURITY DEFINER) executa aprovação/devolução atomicamente, inclusive
--      para deputado (que não edita triagem, mas aprova respostas), atualizando demanda -> 'respondida' na aprovação
--      e gravando o andamento correspondente (Onda 0 / ADR 0010: sem disparo externo).
--    - Auditoria leva apenas UUIDs, versao e status (nunca texto nem motivo_devolucao).
-- 4. Ponte segura com o Flow30:
--    - atendimento.encaminhar_para_mesa() (SECURITY DEFINER): checa escrita no atendimento, valida área destino ativa,
--      cria card restrito no backlog (origem = 'demanda', demanda_id, confidencialidade = 'restrito') sem afrouxar a
--      RLS de mesa.tarefa, atualiza demanda -> 'encaminhada', registra andamento e audita só com UUIDs e metadados.
--    - atendimento.cards_vinculados() (SECURITY DEFINER): expõe metadados seguros (sem PII) dos cards vinculados a uma
--      demanda para leitores do Atende30, calculando pode_abrir via mesa.usuario_ve_card sem expor a função a app_api.

-- ---------------------------------------------------------------------------------------------
-- 1. Alçada de aprovação de resposta ao cidadão
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION atendimento.pode_aprovar_resposta() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT app.tem_papel('chefia')
      OR app.tem_papel('deputado')
      OR EXISTS (
           SELECT 1
             FROM core.membro_area m
             JOIN core.usuario u ON u.id = m.usuario_id
            WHERE m.usuario_id = app.usuario_atual()
              AND m.ativo
              AND u.ativo
              AND m.area_id = app.id_area('atendimento')
              AND m.papel_na_area = 'coordenador'
         )
$fn$;

-- ---------------------------------------------------------------------------------------------
-- 2. atendimento.andamento (Nível 3 — Restrito, imutável)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE atendimento.andamento (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  demanda_id uuid NOT NULL REFERENCES atendimento.demanda (id),
  tipo       text NOT NULL CHECK (tipo IN (
               'criada', 'triagem', 'encaminhada', 'nota_interna',
               'resposta_rascunho', 'resposta_revisao', 'resposta_devolvida',
               'resposta_aprovada', 'arquivada'
             )),
  ator_id    uuid REFERENCES core.usuario (id),
  card_id    uuid REFERENCES mesa.tarefa (id),
  nota       text CHECK (nota IS NULL OR length(btrim(nota)) BETWEEN 1 AND 2000),
  criado_em  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX andamento_demanda_idx ON atendimento.andamento (demanda_id, criado_em ASC, id ASC);

COMMENT ON TABLE atendimento.andamento IS
  'Linha do tempo operacional imutável da demanda do Atende30 (Nível 3 — Restrito). Sem UPDATE/DELETE; auditoria apenas com UUIDs e tipo.';

CREATE FUNCTION atendimento._andamento_imutavel() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION 'atendimento.andamento é imutável (% bloqueado)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$fn$;

CREATE TRIGGER trg_andamento_imutavel
  BEFORE UPDATE OR DELETE ON atendimento.andamento
  FOR EACH ROW EXECUTE FUNCTION atendimento._andamento_imutavel();

CREATE FUNCTION atendimento._andamento_auditar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM auditoria.registrar(
    'atendimento.andamento_criar',
    'atendimento.andamento',
    NEW.id::text,
    jsonb_build_object(
      'demanda_id', NEW.demanda_id,
      'tipo', NEW.tipo,
      'card_id', NEW.card_id
    )
  );
  RETURN NEW;
END
$fn$;

CREATE TRIGGER trg_andamento_auditar
  AFTER INSERT ON atendimento.andamento
  FOR EACH ROW EXECUTE FUNCTION atendimento._andamento_auditar();

ALTER TABLE atendimento.andamento ENABLE ROW LEVEL SECURITY;
ALTER TABLE atendimento.andamento FORCE ROW LEVEL SECURITY;

DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY andamento_dono ON atendimento.andamento TO %I USING (true) WITH CHECK (true)', current_user);
END $bloco$;

CREATE POLICY andamento_ler ON atendimento.andamento FOR SELECT TO app_api USING (
  app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('atendimento')
);

CREATE POLICY andamento_inserir ON atendimento.andamento FOR INSERT TO app_api WITH CHECK (
  ator_id = app.usuario_atual()
  AND (app.tem_papel('chefia') OR app.pode_escrever_area(app.id_area('atendimento')))
);

-- Registra andamento inicial 'criada' ao criar demanda.
CREATE FUNCTION atendimento._demanda_registrar_andamento_criada() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id)
  VALUES (NEW.id, 'criada', app.usuario_atual());
  RETURN NEW;
END
$fn$;

CREATE TRIGGER trg_demanda_andamento_criada
  AFTER INSERT ON atendimento.demanda
  FOR EACH ROW EXECUTE FUNCTION atendimento._demanda_registrar_andamento_criada();

-- ---------------------------------------------------------------------------------------------
-- 3. atendimento.resposta (Nível 3 — Restrito, portão em_revisao)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE atendimento.resposta (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  demanda_id       uuid NOT NULL REFERENCES atendimento.demanda (id),
  versao           integer NOT NULL CHECK (versao >= 1),
  texto            text NOT NULL CHECK (length(btrim(texto)) BETWEEN 1 AND 8000),
  status           text NOT NULL DEFAULT 'rascunho'
                     CHECK (status IN ('rascunho', 'em_revisao', 'aprovada', 'devolvida')),
  autor_id         uuid NOT NULL REFERENCES core.usuario (id),
  revisor_id       uuid REFERENCES core.usuario (id),
  motivo_devolucao text,
  criada_em        timestamptz NOT NULL DEFAULT now(),
  atualizada_em    timestamptz NOT NULL DEFAULT now(),
  aprovada_em      timestamptz,
  UNIQUE (demanda_id, versao),
  CONSTRAINT resposta_devolucao_com_motivo CHECK (
    status <> 'devolvida' OR length(btrim(coalesce(motivo_devolucao, ''))) >= 5
  ),
  CONSTRAINT resposta_aprovada_coerente CHECK (
    (status = 'aprovada') = (aprovada_em IS NOT NULL)
  ),
  CONSTRAINT resposta_revisor_coerente CHECK (
    status NOT IN ('aprovada', 'devolvida') OR revisor_id IS NOT NULL
  )
);

CREATE INDEX resposta_demanda_idx ON atendimento.resposta (demanda_id, versao DESC);
CREATE UNIQUE INDEX resposta_uma_ativa_por_demanda_idx
  ON atendimento.resposta (demanda_id)
  WHERE status IN ('rascunho', 'em_revisao');
CREATE UNIQUE INDEX resposta_uma_aprovada_por_demanda_idx
  ON atendimento.resposta (demanda_id)
  WHERE status = 'aprovada';

COMMENT ON TABLE atendimento.resposta IS
  'Rascunho e revisão da resposta ao cidadão (Nível 3 — Restrito). Portão em_revisao imposto no banco; auditoria apenas com UUIDs, versão e status.';

CREATE FUNCTION atendimento._resposta_antes_gravar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'rascunho' THEN
      RAISE EXCEPTION 'Nova resposta deve iniciar como rascunho'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'resposta_inicio_rascunho';
    END IF;
    IF EXISTS (
      SELECT 1 FROM atendimento.resposta r
       WHERE r.demanda_id = NEW.demanda_id AND r.status = 'aprovada'
    ) THEN
      RAISE EXCEPTION 'Demanda já possui resposta aprovada'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'resposta_ja_aprovada';
    END IF;
    NEW.revisor_id := NULL;
    NEW.motivo_devolucao := NULL;
    NEW.aprovada_em := NULL;
    NEW.atualizada_em := now();
    RETURN NEW;
  END IF;

  -- UPDATE: imutabilidade de respostas finalizadas (aprovada ou devolvida).
  IF OLD.status IN ('aprovada', 'devolvida') THEN
    RAISE EXCEPTION 'Resposta em status % é imutável (crie uma nova versão)', OLD.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.demanda_id IS DISTINCT FROM OLD.demanda_id
     OR NEW.versao IS DISTINCT FROM OLD.versao
     OR NEW.autor_id IS DISTINCT FROM OLD.autor_id THEN
    RAISE EXCEPTION 'Metadados imutáveis da resposta não podem ser alterados'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF OLD.status = 'rascunho' THEN
    IF app.usuario_atual() IS NOT NULL
       AND NOT (app.tem_papel('chefia') OR app.pode_escrever_area(app.id_area('atendimento'))) THEN
      RAISE EXCEPTION 'Sem permissão para editar rascunho de resposta'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status NOT IN ('rascunho', 'em_revisao') THEN
      RAISE EXCEPTION 'Rascunho só pode avançar para em_revisao (nunca direto para %)', NEW.status
        USING ERRCODE = 'check_violation', CONSTRAINT = 'resposta_transicao_invalida';
    END IF;
    NEW.revisor_id := NULL;
    NEW.motivo_devolucao := NULL;
    NEW.aprovada_em := NULL;
  ELSIF OLD.status = 'em_revisao' THEN
    IF NEW.texto IS DISTINCT FROM OLD.texto THEN
      RAISE EXCEPTION 'Texto em revisão não pode ser editado diretamente (devolva para nova versão)'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'resposta_em_revisao_somente_leitura';
    END IF;
    IF NEW.status NOT IN ('aprovada', 'devolvida') THEN
      RAISE EXCEPTION 'Resposta em revisão só pode ser aprovada ou devolvida'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'resposta_transicao_invalida';
    END IF;
    IF app.usuario_atual() IS NOT NULL AND NOT atendimento.pode_aprovar_resposta() THEN
      RAISE EXCEPTION 'Apenas perfis aprovadores (chefia, deputado ou coordenador do atendimento) podem revisar resposta'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.revisor_id := coalesce(app.usuario_atual(), NEW.revisor_id);
    IF NEW.status = 'aprovada' THEN
      NEW.motivo_devolucao := NULL;
      NEW.aprovada_em := now();
    ELSE
      IF length(btrim(coalesce(NEW.motivo_devolucao, ''))) < 5 THEN
        RAISE EXCEPTION 'Devolução exige motivo com pelo menos 5 caracteres'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'resposta_devolucao_com_motivo';
      END IF;
      NEW.motivo_devolucao := btrim(NEW.motivo_devolucao);
      NEW.aprovada_em := NULL;
    END IF;
  END IF;

  NEW.atualizada_em := now();
  RETURN NEW;
END
$fn$;

CREATE TRIGGER trg_resposta_antes_gravar
  BEFORE INSERT OR UPDATE ON atendimento.resposta
  FOR EACH ROW EXECUTE FUNCTION atendimento._resposta_antes_gravar();

CREATE FUNCTION atendimento._resposta_imutavel_delete() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION 'atendimento.resposta não pode ser removida'
    USING ERRCODE = 'insufficient_privilege';
END
$fn$;

CREATE TRIGGER trg_resposta_sem_delete
  BEFORE DELETE ON atendimento.resposta
  FOR EACH ROW EXECUTE FUNCTION atendimento._resposta_imutavel_delete();

CREATE FUNCTION atendimento._resposta_auditar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM auditoria.registrar(
      'atendimento.resposta_criar',
      'atendimento.resposta',
      NEW.id::text,
      jsonb_build_object(
        'demanda_id', NEW.demanda_id,
        'versao', NEW.versao,
        'status', NEW.status
      )
    );
    RETURN NEW;
  END IF;

  PERFORM auditoria.registrar(
    'atendimento.resposta_atualizar',
    'atendimento.resposta',
    NEW.id::text,
    jsonb_build_object(
      'demanda_id', NEW.demanda_id,
      'versao', NEW.versao,
      'status_de', OLD.status,
      'status_para', NEW.status,
      'revisor_id', NEW.revisor_id
    )
  );
  RETURN NEW;
END
$fn$;

CREATE TRIGGER trg_resposta_auditar
  AFTER INSERT OR UPDATE ON atendimento.resposta
  FOR EACH ROW EXECUTE FUNCTION atendimento._resposta_auditar();

ALTER TABLE atendimento.resposta ENABLE ROW LEVEL SECURITY;
ALTER TABLE atendimento.resposta FORCE ROW LEVEL SECURITY;

DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY resposta_dono ON atendimento.resposta TO %I USING (true) WITH CHECK (true)', current_user);
END $bloco$;

CREATE POLICY resposta_ler ON atendimento.resposta FOR SELECT TO app_api USING (
  app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('atendimento')
);

CREATE POLICY resposta_inserir ON atendimento.resposta FOR INSERT TO app_api WITH CHECK (
  autor_id = app.usuario_atual()
  AND status = 'rascunho'
  AND (app.tem_papel('chefia') OR app.pode_escrever_area(app.id_area('atendimento')))
);

CREATE POLICY resposta_atualizar ON atendimento.resposta FOR UPDATE TO app_api
  USING (
    app.tem_papel('chefia')
    OR app.pode_escrever_area(app.id_area('atendimento'))
    OR atendimento.pode_aprovar_resposta()
  )
  WITH CHECK (
    app.tem_papel('chefia')
    OR app.pode_escrever_area(app.id_area('atendimento'))
    OR atendimento.pode_aprovar_resposta()
  );

-- ---------------------------------------------------------------------------------------------
-- 4. Portão em_revisao em atendimento.demanda: 'respondida' exige resposta aprovada
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION atendimento._demanda_exigir_resposta_aprovada() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NEW.status_publico = 'respondida'
     AND (TG_OP = 'INSERT' OR OLD.status_publico IS DISTINCT FROM 'respondida') THEN
    IF NOT EXISTS (
      SELECT 1
        FROM atendimento.resposta r
       WHERE r.demanda_id = NEW.id
         AND r.status = 'aprovada'
    ) THEN
      RAISE EXCEPTION 'Demanda só pode virar respondida após resposta aprovada em revisão'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'demanda_respondida_exige_aprovacao';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER trg_demanda_exigir_resposta_aprovada
  BEFORE INSERT OR UPDATE ON atendimento.demanda
  FOR EACH ROW EXECUTE FUNCTION atendimento._demanda_exigir_resposta_aprovada();

-- ---------------------------------------------------------------------------------------------
-- 5. Revisão atômica de resposta (aprovar ou devolver)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION atendimento.revisar_resposta(
  p_resposta_id      uuid,
  p_decisao          text,
  p_motivo_devolucao text DEFAULT NULL
) RETURNS atendimento.resposta
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_resp atendimento.resposta;
  v_motivo text;
BEGIN
  IF v_ator IS NULL THEN
    RAISE EXCEPTION 'Revisão exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT atendimento.pode_aprovar_resposta() THEN
    RAISE EXCEPTION 'Sem permissão para aprovar ou devolver resposta' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_decisao NOT IN ('aprovar', 'devolver') THEN
    RAISE EXCEPTION 'Decisão inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'resposta_decisao_invalida';
  END IF;

  SELECT * INTO v_resp
    FROM atendimento.resposta
   WHERE id = p_resposta_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Resposta não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_resp.status <> 'em_revisao' THEN
    RAISE EXCEPTION 'Apenas respostas em revisão podem ser avaliadas'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'resposta_nao_em_revisao';
  END IF;

  IF p_decisao = 'aprovar' THEN
    UPDATE atendimento.resposta
       SET status = 'aprovada',
           revisor_id = v_ator,
           aprovada_em = now()
     WHERE id = p_resposta_id
     RETURNING * INTO v_resp;

    UPDATE atendimento.demanda
       SET status_publico = 'respondida'
     WHERE id = v_resp.demanda_id;

    INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id)
    VALUES (v_resp.demanda_id, 'resposta_aprovada', v_ator);
  ELSE
    v_motivo := btrim(coalesce(p_motivo_devolucao, ''));
    IF length(v_motivo) < 5 THEN
      RAISE EXCEPTION 'Devolução exige motivo com pelo menos 5 caracteres'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'resposta_devolucao_com_motivo';
    END IF;

    UPDATE atendimento.resposta
       SET status = 'devolvida',
           revisor_id = v_ator,
           motivo_devolucao = v_motivo
     WHERE id = p_resposta_id
     RETURNING * INTO v_resp;

    INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id, nota)
    VALUES (v_resp.demanda_id, 'resposta_devolvida', v_ator, v_motivo);
  END IF;

  RETURN v_resp;
END
$fn$;

-- ---------------------------------------------------------------------------------------------
-- 6. Ponte segura com o Flow30 (card restrito vinculado, zero PII)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION atendimento.encaminhar_para_mesa(
  p_demanda_id    uuid,
  p_area_id       uuid,
  p_titulo        text,
  p_descricao     text DEFAULT '',
  p_prioridade    text DEFAULT 'media',
  p_prazo_interno date DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_status text;
  v_titulo text;
  v_tipo_id uuid;
  v_card_id uuid;
BEGIN
  IF v_ator IS NULL THEN
    RAISE EXCEPTION 'Encaminhamento exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (app.tem_papel('chefia') OR app.pode_escrever_area(app.id_area('atendimento'))) THEN
    RAISE EXCEPTION 'Sem permissão para encaminhar demanda' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT d.status_publico INTO v_status
    FROM atendimento.demanda d
   WHERE d.id = p_demanda_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Demanda não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_status = 'arquivada' THEN
    RAISE EXCEPTION 'Demanda arquivada não pode ser encaminhada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'demanda_arquivada_sem_encaminhar';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM core.area a WHERE a.id = p_area_id AND a.ativa) THEN
    RAISE EXCEPTION 'Área de destino inexistente ou inativa'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  v_titulo := btrim(coalesce(p_titulo, ''));
  IF length(v_titulo) < 1 OR length(v_titulo) > 200 THEN
    RAISE EXCEPTION 'Título operacional inválido'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tarefa_titulo_invalido';
  END IF;
  IF p_prioridade NOT IN ('baixa', 'media', 'alta', 'urgente') THEN
    RAISE EXCEPTION 'Prioridade inválida'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tarefa_prioridade_valida';
  END IF;

  -- Se o destino for a própria área de atendimento, aplica o tipo padrão 'Demanda de cidadão' (exige_revisao = true).
  IF p_area_id = app.id_area('atendimento') THEN
    SELECT td.id INTO v_tipo_id
      FROM mesa.tipo_demanda td
      JOIN mesa.politica_sla ps ON ps.id = td.politica_sla_id
     WHERE td.area_id = p_area_id AND ps.nome = 'atendimento_demanda'
     LIMIT 1;
  END IF;

  -- Card nasce obrigatoriamente restrito no backlog, vinculado à demanda e sem PII no detalhe de auditoria.
  INSERT INTO mesa.tarefa (
    titulo, descricao, area_id, tipo_demanda_id, origem, demanda_id,
    status, prioridade, prazo_interno, confidencialidade, criado_por
  ) VALUES (
    v_titulo,
    coalesce(p_descricao, ''),
    p_area_id,
    v_tipo_id,
    'demanda',
    p_demanda_id,
    'backlog',
    p_prioridade,
    p_prazo_interno,
    'restrito',
    v_ator
  )
  RETURNING id INTO v_card_id;

  IF v_status IN ('recebida', 'em_analise') THEN
    UPDATE atendimento.demanda
       SET status_publico = 'encaminhada'
     WHERE id = p_demanda_id;
  END IF;

  INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id, card_id)
  VALUES (p_demanda_id, 'encaminhada', v_ator, v_card_id);

  PERFORM auditoria.registrar(
    'atendimento.demanda_encaminhar',
    'atendimento.demanda',
    p_demanda_id::text,
    jsonb_build_object(
      'card_id', v_card_id,
      'area_id', p_area_id,
      'confidencialidade', 'restrito',
      'prioridade', p_prioridade
    )
  );

  RETURN v_card_id;
END
$fn$;

-- Metadados seguros dos cards vinculados a uma demanda (sem expor mesa.usuario_ve_card diretamente a app_api).
CREATE FUNCTION atendimento.cards_vinculados(p_demanda_id uuid)
RETURNS TABLE (
  id              uuid,
  titulo          text,
  area_id         uuid,
  area_nome       text,
  status          text,
  prazo_conclusao date,
  pode_abrir      boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
BEGIN
  IF v_ator IS NULL
     OR NOT (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('atendimento')) THEN
    RAISE EXCEPTION 'Sem permissão para consultar cards vinculados' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT t.id,
         t.titulo,
         t.area_id,
         a.nome AS area_nome,
         t.status,
         coalesce(t.prazo_externo, t.prazo_interno, t.sla_vence_em) AS prazo_conclusao,
         mesa.usuario_ve_card(v_ator, t.id) AS pode_abrir
    FROM mesa.tarefa t
    JOIN core.area a ON a.id = t.area_id
   WHERE t.demanda_id = p_demanda_id
   ORDER BY t.criado_em ASC, t.id ASC;
END
$fn$;

-- ---------------------------------------------------------------------------------------------
-- 7. Privilégios explícitos (mínimo privilégio)
-- ---------------------------------------------------------------------------------------------
REVOKE ALL ON atendimento.andamento, atendimento.resposta FROM PUBLIC;
GRANT SELECT, INSERT ON atendimento.andamento TO app_api;
GRANT SELECT, INSERT, UPDATE ON atendimento.resposta TO app_api;

REVOKE ALL ON FUNCTION
  atendimento.pode_aprovar_resposta(),
  atendimento._andamento_imutavel(),
  atendimento._andamento_auditar(),
  atendimento._demanda_registrar_andamento_criada(),
  atendimento._resposta_antes_gravar(),
  atendimento._resposta_imutavel_delete(),
  atendimento._resposta_auditar(),
  atendimento._demanda_exigir_resposta_aprovada(),
  atendimento.revisar_resposta(uuid, text, text),
  atendimento.encaminhar_para_mesa(uuid, uuid, text, text, text, date),
  atendimento.cards_vinculados(uuid)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  atendimento.pode_aprovar_resposta(),
  atendimento.revisar_resposta(uuid, text, text),
  atendimento.encaminhar_para_mesa(uuid, uuid, text, text, text, date),
  atendimento.cards_vinculados(uuid)
  TO app_api;
