-- Migration 0042 (PR #62, ajuste): COMPROMISSO da agenda, AVISO do mural e ESCALA passam a ser encaminháveis pelo chat da
-- equipe (estende o Encaminhar da 0040; ADR 0017), e nasce a ESCALA POR REGRA (equipe.escala_regra).
--
-- A) ESCALA POR REGRA (primeira seção deste arquivo). Quem está no gabinete, em home office, de plantão, em evento, de férias
--    ou de folga por pessoa e dia, sem cadastrar dia por dia e sem poluir a grade da Agenda nem o KPI "Aguardando
--    resposta" (a escala NÃO é compromisso e não tem RSVP). Uma regra é recorrente (dias da semana + vigência, ex.:
--    "gabinete toda sexta por 90 dias") ou pontual/período (ex.: férias de 15 dias). Precedência por pessoa e dia: a
--    pontual SEMPRE vence a recorrente; empate no mesmo grupo, a mais recente. Todo membro ativo lê; criar, editar,
--    renovar e encerrar são de chefia, deputado e coordenador (só das pessoas das áreas que coordena), só por funções
--    SECURITY DEFINER (o app_api tem SELECT nas colunas, sem a observação). Criar avisa a pessoa com UMA notificação.
--
-- Regra única: o que a pessoa vê na agenda e no mural é o que o banco deixa encaminhar a ela.
--   compromisso -> escopo 'equipe' = toda pessoa ativa; 'pessoal' = só quem criou e os convidados;
--   mural       -> aviso para todos = toda pessoa ativa; aviso de área = chefia, deputado, membros da área e quem criou.
-- A visibilidade por usuário (as funções 0041 usam a sessão) vira variante interna `_..._visivel_por(p_usuario, ...)`
-- e as públicas passam a chamá-la: uma fonte só, sem regra divergente.
-- A mensagem guarda só o ponteiro. A prévia (na LEITURA, sob o acesso de quem lê) leva SÓ título, categoria + dia e
-- situação: nunca descrição, local, link do Meet, participantes nem o conteúdo do aviso.

-- =====================================================================================================================
-- A) ESCALA POR REGRA
-- =====================================================================================================================
-- Dias da semana no padrão ISO do Postgres (isodow): 1 = segunda ... 7 = domingo. Sem repetição, de 1 a 7 itens.
CREATE FUNCTION equipe._escala_dias_ok(p_dias smallint[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT p_dias IS NOT NULL
     AND cardinality(p_dias) BETWEEN 1 AND 7
     AND p_dias <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]
     AND cardinality(p_dias) = (SELECT count(DISTINCT x) FROM unnest(p_dias) AS x)
$fn$;

CREATE TABLE equipe.escala_regra (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id    uuid NOT NULL REFERENCES core.usuario (id),
  tipo          text NOT NULL,
  recorrente    boolean NOT NULL DEFAULT false,
  dias_semana   smallint[],
  data_inicio   date NOT NULL,
  data_fim      date NOT NULL,
  observacao    text,
  criado_por    uuid NOT NULL REFERENCES core.usuario (id),
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  ativa         boolean NOT NULL DEFAULT true,
  CONSTRAINT escala_regra_tipo_valido CHECK (
    tipo IN ('gabinete', 'home_office', 'plantao', 'evento', 'ferias', 'folga')),
  CONSTRAINT escala_regra_dias_semana_valido CHECK (
    CASE WHEN recorrente THEN equipe._escala_dias_ok(dias_semana) ELSE dias_semana IS NULL END),
  CONSTRAINT escala_regra_periodo_valido CHECK (data_fim >= data_inicio),
  CONSTRAINT escala_regra_duracao_max CHECK (data_fim - data_inicio <= 366),
  CONSTRAINT escala_regra_observacao_valida CHECK (
    observacao IS NULL OR (length(observacao) BETWEEN 1 AND 200 AND observacao !~ '[\x01-\x1F\x7F]'))
);
CREATE INDEX escala_regra_pessoa_idx ON equipe.escala_regra (usuario_id, data_inicio, data_fim) WHERE ativa;
COMMENT ON TABLE equipe.escala_regra IS
  'Escala por regra (recorrente ou pontual). Não é compromisso: sem RSVP, fora da grade horária. Escrita só pelas funções equipe.escala_*.';
COMMENT ON COLUMN equipe.escala_regra.observacao IS
  'Texto livre de quem gere a escala. O app_api NÃO lê a coluna direto: só as funções devolvem, e só a quem gere a pessoa.';

ALTER TABLE equipe.escala_regra ENABLE ROW LEVEL SECURITY;
ALTER TABLE equipe.escala_regra FORCE ROW LEVEL SECURITY;
CREATE POLICY escala_regra_ler ON equipe.escala_regra FOR SELECT TO app_api
  USING (equipe.usuario_ativo(app.usuario_atual()));
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY escala_regra_dono ON equipe.escala_regra TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON equipe.escala_regra FROM PUBLIC;
-- Colunas explícitas: a observação fica de fora (escrita só pelas funções; leitura só por elas, a quem gere a pessoa).
GRANT SELECT (id, usuario_id, tipo, recorrente, dias_semana, data_inicio, data_fim, criado_por, criado_em, atualizado_em, ativa)
  ON equipe.escala_regra TO app_api;

-- Sininho: UMA notificação consolidada por escala lançada (só ponteiro: nunca tipo, dia nem observação gravados nela).
ALTER TABLE mesa.notificacao
  ADD COLUMN escala_regra_id uuid REFERENCES equipe.escala_regra (id) ON DELETE CASCADE;
ALTER TABLE mesa.notificacao DROP CONSTRAINT notificacao_tipo_check;
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_tipo_check
  CHECK (tipo IN ('atribuicao', 'mencao', 'comentario', 'status', 'sla_atencao', 'sla_estourado',
                  'mensagem', 'mencao_mural', 'convite_agenda', 'escala_atualizada'));
ALTER TABLE mesa.notificacao DROP CONSTRAINT notificacao_origem_coerente;
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_origem_coerente CHECK (
  CASE WHEN tipo IN ('mensagem', 'mencao_mural')
         THEN tarefa_id IS NULL AND mensagem_id IS NOT NULL AND autor_id IS NOT NULL AND comentario_id IS NULL
              AND compromisso_id IS NULL AND escala_regra_id IS NULL
       WHEN tipo = 'convite_agenda'
         THEN tarefa_id IS NULL AND mensagem_id IS NULL AND comentario_id IS NULL
              AND compromisso_id IS NOT NULL AND autor_id IS NOT NULL AND escala_regra_id IS NULL
       WHEN tipo = 'escala_atualizada'
         THEN tarefa_id IS NULL AND mensagem_id IS NULL AND comentario_id IS NULL
              AND compromisso_id IS NULL AND escala_regra_id IS NOT NULL AND autor_id IS NOT NULL
       ELSE tarefa_id IS NOT NULL AND mensagem_id IS NULL AND compromisso_id IS NULL AND escala_regra_id IS NULL
  END);
CREATE INDEX notificacao_escala_idx ON mesa.notificacao (escala_regra_id) WHERE escala_regra_id IS NOT NULL;
COMMENT ON COLUMN mesa.notificacao.escala_regra_id IS
  'Âncora do aviso de escala (tipo escala_atualizada). Só o id: a tela abre o Calendário na aba Escala.';

DROP POLICY notificacao_ler ON mesa.notificacao;
CREATE POLICY notificacao_ler ON mesa.notificacao FOR SELECT TO app_api USING (
  usuario_id = app.usuario_atual()
  AND ((tarefa_id IS NOT NULL AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = notificacao.tarefa_id))
       OR (mensagem_id IS NOT NULL AND EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = notificacao.mensagem_id))
       OR (compromisso_id IS NOT NULL AND equipe.compromisso_visivel_id(compromisso_id))
       OR (escala_regra_id IS NOT NULL AND EXISTS (SELECT 1 FROM equipe.escala_regra e WHERE e.id = notificacao.escala_regra_id))));
DROP POLICY notificacao_marcar_lida ON mesa.notificacao;
CREATE POLICY notificacao_marcar_lida ON mesa.notificacao FOR UPDATE TO app_api
  USING (usuario_id = app.usuario_atual()
         AND ((tarefa_id IS NOT NULL AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = notificacao.tarefa_id))
              OR (mensagem_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = notificacao.mensagem_id))
              OR (compromisso_id IS NOT NULL AND equipe.compromisso_visivel_id(compromisso_id))
              OR (escala_regra_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM equipe.escala_regra e WHERE e.id = notificacao.escala_regra_id))))
  WITH CHECK (usuario_id = app.usuario_atual());

-- Quem gere a escala de p_alvo: chefia e deputado (qualquer pessoa) e o coordenador de uma área da qual p_alvo é membro
-- ativo. Interna (sem GRANT): as funções públicas passam a sessão.
CREATE FUNCTION equipe._escala_pode_gerir_por(p_ator uuid, p_alvo uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(p_ator)
     AND (app.usuario_tem_papel(p_ator, 'chefia') OR app.usuario_tem_papel(p_ator, 'deputado')
          OR EXISTS (SELECT 1
                       FROM core.membro_area c
                       JOIN core.membro_area a ON a.area_id = c.area_id AND a.ativo
                      WHERE c.usuario_id = p_ator AND c.ativo AND c.papel_na_area = 'coordenador'
                        AND a.usuario_id = p_alvo))
$fn$;
REVOKE ALL ON FUNCTION equipe._escala_pode_gerir_por(uuid, uuid) FROM PUBLIC;

CREATE FUNCTION equipe._escala_tipo_legivel(p_tipo text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE p_tipo WHEN 'gabinete' THEN 'Gabinete' WHEN 'home_office' THEN 'Home office' WHEN 'plantao' THEN 'Plantão'
                     WHEN 'evento' THEN 'Evento' WHEN 'ferias' THEN 'Férias' WHEN 'folga' THEN 'Folga' ELSE 'Escala' END
$fn$;
REVOKE ALL ON FUNCTION equipe._escala_tipo_legivel(text) FROM PUBLIC;

-- A regra como a API devolve (com a observação: só quem gere a pessoa chega aqui).
CREATE FUNCTION equipe._escala_regra_json(p equipe.escala_regra, p_hoje date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT jsonb_build_object('id', p.id, 'tipo', p.tipo, 'recorrente', p.recorrente, 'dias_semana', to_jsonb(p.dias_semana),
                            'data_inicio', p.data_inicio, 'data_fim', p.data_fim, 'observacao', p.observacao,
                            'ativa', p.ativa, 'dias_restantes', p.data_fim - p_hoje)
$fn$;
REVOKE ALL ON FUNCTION equipe._escala_regra_json(equipe.escala_regra, date) FROM PUBLIC;

CREATE FUNCTION equipe._escala_sem_permissao() RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  RAISE EXCEPTION 'Só a chefia, o deputado e o coordenador da área gerem a escala' USING ERRCODE = 'check_violation',
    CONSTRAINT = 'escala_sem_permissao';
END
$fn$;
REVOKE ALL ON FUNCTION equipe._escala_sem_permissao() FROM PUBLIC;

-- A semana resolvida, pessoa x dia. Precedência: a regra PONTUAL vence a recorrente (a mais recente desempata no grupo);
-- a recorrente só vale nos seus dias da semana. `vigencia` = a recorrente ativa com a data final mais distante (só se não
-- venceu); `regras` (com observação) só para quem gere a pessoa.
CREATE FUNCTION equipe.escala_semana(p_inicio date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_inicio date := coalesce(p_inicio, date_trunc('week', (now() AT TIME ZONE 'America/Sao_Paulo')::date)::date);
BEGIN
  PERFORM equipe.exigir_observador();
  RETURN (
    WITH pessoas AS (
      SELECT p.id, p.nome, p.handle, p.avatar_versao, equipe._escala_pode_gerir_por(v_ator, p.id) AS gerir
        FROM core.pessoa p JOIN core.usuario u ON u.id = p.id
       WHERE u.ativo AND NOT equipe.gestao_conta_de_servico(u.email)),
    dias AS (SELECT (v_inicio + g)::date AS dia FROM generate_series(0, 6) AS g),
    resolvido AS (
      SELECT p.id AS usuario_id, d.dia, r.id AS regra_id, r.tipo,
             CASE WHEN r.id IS NULL THEN NULL WHEN r.recorrente THEN 'recorrente' ELSE 'excecao' END AS origem
        FROM pessoas p CROSS JOIN dias d
        LEFT JOIN LATERAL (
          SELECT x.id, x.tipo, x.recorrente
            FROM equipe.escala_regra x
           WHERE x.usuario_id = p.id AND x.ativa AND d.dia BETWEEN x.data_inicio AND x.data_fim
             AND (NOT x.recorrente OR extract(isodow FROM d.dia)::smallint = ANY (x.dias_semana))
           ORDER BY x.recorrente, x.criado_em DESC, x.id DESC
           LIMIT 1) r ON true),
    vig AS (
      SELECT DISTINCT ON (x.usuario_id) x.usuario_id, x.id, x.data_fim
        FROM equipe.escala_regra x
       WHERE x.ativa AND x.recorrente AND x.data_fim >= v_hoje
       ORDER BY x.usuario_id, x.data_fim DESC, x.criado_em DESC, x.id DESC)
    SELECT jsonb_build_object(
      'inicio', v_inicio,
      'fim', v_inicio + 6,
      'dias', (SELECT jsonb_agg(d.dia ORDER BY d.dia) FROM dias d),
      'hoje', v_hoje,
      'pode_gerir', coalesce(bool_or(p.gerir), false),
      'pessoas', coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'nome', p.nome, 'handle', p.handle, 'avatar_versao', p.avatar_versao, 'pode_gerir', p.gerir,
        'dias', (SELECT jsonb_agg(jsonb_build_object('dia', r.dia, 'tipo', r.tipo, 'origem', r.origem, 'regra_id', r.regra_id)
                                  ORDER BY r.dia)
                   FROM resolvido r WHERE r.usuario_id = p.id),
        'vigencia', (SELECT jsonb_build_object('regra_id', v.id, 'data_fim', v.data_fim,
                                               'dias_restantes', v.data_fim - v_hoje,
                                               'vence_em_breve', (v.data_fim - v_hoje) <= 14)
                       FROM vig v WHERE v.usuario_id = p.id),
        'regras', CASE WHEN p.gerir THEN
                    coalesce((SELECT jsonb_agg(equipe._escala_regra_json(e, v_hoje) ORDER BY e.data_inicio, e.criado_em, e.id)
                                FROM equipe.escala_regra e
                               WHERE e.usuario_id = p.id AND e.ativa AND e.data_fim >= v_hoje), '[]'::jsonb)
                  ELSE '[]'::jsonb END
      ) ORDER BY lower(p.nome), p.id), '[]'::jsonb))
    FROM pessoas p);
END
$fn$;
REVOKE ALL ON FUNCTION equipe.escala_semana(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.escala_semana(date) TO app_api;

-- Cria de 1 a 7 regras para UMA pessoa, todas ou nenhuma, e avisa a pessoa UMA vez (sem RSVP). Quem lança a própria
-- escala (chefia, deputado ou coordenador) não se avisa.
CREATE FUNCTION equipe.escala_criar(p_usuario uuid, p_regras jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_ids uuid[] := '{}';
  v_tipos text[] := '{}';
  v_id uuid;
  v_r record;
BEGIN
  PERFORM equipe.exigir_observador();
  IF NOT equipe._escala_pode_gerir_por(v_ator, p_usuario) THEN
    PERFORM equipe._escala_sem_permissao();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.usuario u
                  WHERE u.id = p_usuario AND u.ativo AND NOT equipe.gestao_conta_de_servico(u.email)) THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_regras IS NULL OR jsonb_typeof(p_regras) <> 'array' OR jsonb_array_length(p_regras) NOT BETWEEN 1 AND 7 THEN
    RAISE EXCEPTION 'Escala inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'escala_regra_invalida';
  END IF;
  FOR v_r IN
    SELECT * FROM jsonb_to_recordset(p_regras)
      AS x(tipo text, recorrente boolean, dias_semana integer[], data_inicio date, data_fim date, observacao text)
  LOOP
    IF v_r.tipo IS NULL OR v_r.data_inicio IS NULL OR v_r.data_fim IS NULL THEN
      RAISE EXCEPTION 'Escala inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'escala_regra_invalida';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(coalesce(v_r.dias_semana, '{}')) AS d WHERE d NOT BETWEEN 1 AND 7) THEN
      RAISE EXCEPTION 'Dia da semana inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'escala_regra_dias_semana_valido';
    END IF;
    INSERT INTO equipe.escala_regra (usuario_id, tipo, recorrente, dias_semana, data_inicio, data_fim, observacao, criado_por)
    VALUES (p_usuario, v_r.tipo, coalesce(v_r.recorrente, false), v_r.dias_semana::smallint[], v_r.data_inicio,
            v_r.data_fim, nullif(btrim(v_r.observacao), ''), v_ator)
    RETURNING id INTO v_id;
    v_ids := v_ids || v_id;
    v_tipos := v_tipos || v_r.tipo;
  END LOOP;
  IF v_ator <> p_usuario THEN
    INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, escala_regra_id)
    VALUES (p_usuario, 'escala_atualizada', NULL, v_ator, v_ids[1]);
    PERFORM mesa.notificacao_podar(p_usuario);
  END IF;
  PERFORM auditoria.registrar('agenda.escala_criar', 'equipe.escala_regra', v_ids[1]::text,
    jsonb_build_object('usuario_id', p_usuario, 'regras', to_jsonb(v_ids), 'tipos', to_jsonb(v_tipos)));
  RETURN (SELECT coalesce(jsonb_agg(equipe._escala_regra_json(e, v_hoje) ORDER BY e.data_inicio, e.criado_em, e.id), '[]'::jsonb)
            FROM equipe.escala_regra e WHERE e.id = ANY (v_ids));
END
$fn$;
REVOKE ALL ON FUNCTION equipe.escala_criar(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.escala_criar(uuid, jsonb) TO app_api;

-- Edita ou renova. `p_patch` é um objeto jsonb: o que NÃO vem fica como está (a API não lê a observação atual; quem
-- manda `null` limpa `dias_semana`/`observacao`). Só mudar a data final (renovar) NÃO avisa; mudar tipo, dias da semana ou
-- início avisa a pessoa (uma notificação).
CREATE FUNCTION equipe.escala_editar(p_id uuid, p_patch jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_antes equipe.escala_regra;
  v_novo equipe.escala_regra;
  v_tipo text;
  v_dias smallint[];
  v_inicio date;
  v_fim date;
  v_obs text;
  v_avisou boolean := false;
BEGIN
  PERFORM equipe.exigir_observador();
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'Escala inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'escala_regra_invalida';
  END IF;
  SELECT * INTO v_antes FROM equipe.escala_regra WHERE id = p_id AND ativa FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Regra não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT equipe._escala_pode_gerir_por(v_ator, v_antes.usuario_id) THEN
    PERFORM equipe._escala_sem_permissao();
  END IF;
  v_tipo := CASE WHEN p_patch ? 'tipo' THEN p_patch ->> 'tipo' ELSE v_antes.tipo END;
  v_inicio := CASE WHEN p_patch ? 'data_inicio' THEN (p_patch ->> 'data_inicio')::date ELSE v_antes.data_inicio END;
  v_fim := CASE WHEN p_patch ? 'data_fim' THEN (p_patch ->> 'data_fim')::date ELSE v_antes.data_fim END;
  v_obs := CASE WHEN p_patch ? 'observacao' THEN p_patch ->> 'observacao' ELSE v_antes.observacao END;
  IF p_patch ? 'dias_semana' THEN
    -- valor fora de 1..7 vira 99 e cai no CHECK nomeado (nunca estoura o smallint)
    v_dias := CASE WHEN jsonb_typeof(p_patch -> 'dias_semana') = 'array'
                   THEN ARRAY(SELECT least(greatest(d::numeric, 0), 99)::smallint
                                FROM jsonb_array_elements_text(p_patch -> 'dias_semana') AS d)
                   ELSE NULL END;
  ELSE
    v_dias := v_antes.dias_semana;
  END IF;
  IF v_tipo IS NULL OR v_inicio IS NULL OR v_fim IS NULL THEN
    RAISE EXCEPTION 'Escala inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'escala_regra_invalida';
  END IF;
  UPDATE equipe.escala_regra
     SET tipo = v_tipo, dias_semana = v_dias, data_inicio = v_inicio, data_fim = v_fim,
         observacao = nullif(btrim(v_obs), ''), atualizado_em = now()
   WHERE id = p_id
   RETURNING * INTO v_novo;
  IF v_ator <> v_antes.usuario_id
     AND (v_novo.tipo, v_novo.dias_semana, v_novo.data_inicio)
         IS DISTINCT FROM (v_antes.tipo, v_antes.dias_semana, v_antes.data_inicio) THEN
    INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, escala_regra_id)
    VALUES (v_antes.usuario_id, 'escala_atualizada', NULL, v_ator, p_id);
    PERFORM mesa.notificacao_podar(v_antes.usuario_id);
    v_avisou := true;
  END IF;
  PERFORM auditoria.registrar('agenda.escala_editar', 'equipe.escala_regra', p_id::text,
    jsonb_build_object('regra_id', p_id, 'usuario_id', v_antes.usuario_id, 'tipo', v_novo.tipo,
                       'data_inicio', v_novo.data_inicio, 'data_fim', v_novo.data_fim, 'avisou', v_avisou));
  RETURN equipe._escala_regra_json(v_novo, v_hoje);
END
$fn$;
REVOKE ALL ON FUNCTION equipe.escala_editar(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.escala_editar(uuid, jsonb) TO app_api;

CREATE FUNCTION equipe.escala_encerrar(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_regra equipe.escala_regra;
BEGIN
  PERFORM equipe.exigir_observador();
  SELECT * INTO v_regra FROM equipe.escala_regra WHERE id = p_id AND ativa FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Regra não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT equipe._escala_pode_gerir_por(v_ator, v_regra.usuario_id) THEN
    PERFORM equipe._escala_sem_permissao();
  END IF;
  UPDATE equipe.escala_regra SET ativa = false, atualizado_em = now() WHERE id = p_id;
  PERFORM auditoria.registrar('agenda.escala_encerrar', 'equipe.escala_regra', p_id::text,
    jsonb_build_object('regra_id', p_id, 'usuario_id', v_regra.usuario_id, 'tipo', v_regra.tipo));
END
$fn$;
REVOKE ALL ON FUNCTION equipe.escala_encerrar(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.escala_encerrar(uuid) TO app_api;

-- =====================================================================================================================
-- B) Encaminhar: compromisso, aviso do mural e escala
-- =====================================================================================================================

ALTER TABLE equipe.mensagem DROP CONSTRAINT mensagem_ref_tipo_valido;
ALTER TABLE equipe.mensagem ADD CONSTRAINT mensagem_ref_tipo_valido
  CHECK (ref_tipo IN ('card', 'protocolo', 'cidadao', 'pauta', 'compromisso', 'mural', 'escala'));
COMMENT ON COLUMN equipe.mensagem.ref_id IS
  'Item encaminhado (card, protocolo, cidadão, pauta, compromisso da agenda, aviso do mural ou regra de escala). Só o ponteiro: a prévia é resolvida na leitura, sob o acesso de quem lê.';

CREATE FUNCTION equipe._compromisso_visivel_por(p_usuario uuid, p_id uuid, p_escopo text, p_criado_por uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(p_usuario)
     AND (p_escopo = 'equipe'
          OR p_criado_por = p_usuario
          OR EXISTS (SELECT 1 FROM equipe.compromisso_participante p
                      WHERE p.compromisso_id = p_id AND p.usuario_id = p_usuario))
$fn$;
REVOKE ALL ON FUNCTION equipe._compromisso_visivel_por(uuid, uuid, text, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION equipe.compromisso_visivel(p_id uuid, p_escopo text, p_criado_por uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe._compromisso_visivel_por(app.usuario_atual(), p_id, p_escopo, p_criado_por)
$fn$;

CREATE FUNCTION equipe._mural_visivel_por(p_usuario uuid, p_area uuid, p_criado_por uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(p_usuario)
     AND (p_area IS NULL
          OR p_criado_por = p_usuario
          OR app.usuario_tem_papel(p_usuario, 'chefia') OR app.usuario_tem_papel(p_usuario, 'deputado')
          OR EXISTS (SELECT 1 FROM core.membro_area m
                      WHERE m.usuario_id = p_usuario AND m.area_id = p_area AND m.ativo))
$fn$;
REVOKE ALL ON FUNCTION equipe._mural_visivel_por(uuid, uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION equipe.mural_visivel(p_area uuid, p_criado_por uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe._mural_visivel_por(app.usuario_atual(), p_area, p_criado_por)
$fn$;

-- Rótulo legível da categoria (compromisso e mural), só para a prévia.
CREATE FUNCTION equipe._categoria_legivel(p_categoria text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE p_categoria
    WHEN 'reuniao' THEN 'Reunião' WHEN 'treinamento' THEN 'Treinamento' WHEN 'plantao' THEN 'Plantão'
    WHEN 'folga' THEN 'Folga' WHEN 'externo' THEN 'Externo' WHEN 'outro' THEN 'Outro'
    WHEN 'comunicado' THEN 'Comunicado' WHEN 'escala' THEN 'Escala' WHEN 'plenario' THEN 'Plenário'
    WHEN 'urgente' THEN 'Urgente' WHEN 'geral' THEN 'Geral' ELSE 'Outro' END
$fn$;
REVOKE ALL ON FUNCTION equipe._categoria_legivel(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION equipe._pode_ver_item(p_usuario uuid, p_tipo text, p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce((
    SELECT u.ativo AND CASE p_tipo
      WHEN 'card' THEN mesa.usuario_ve_card(p_usuario, p_id)
      WHEN 'protocolo' THEN EXISTS (SELECT 1 FROM atendimento.demanda d WHERE d.id = p_id)
        AND (app.usuario_tem_papel(p_usuario, 'chefia') OR app.usuario_tem_papel(p_usuario, 'deputado')
             OR EXISTS (SELECT 1 FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                         WHERE m.usuario_id = p_usuario AND m.ativo AND a.codigo IN ('atendimento', 'articulacao')))
      WHEN 'cidadao' THEN EXISTS (SELECT 1 FROM crm.pessoa c WHERE c.id = p_id)
        AND (app.usuario_tem_papel(p_usuario, 'chefia') OR app.usuario_tem_papel(p_usuario, 'deputado')
             OR EXISTS (SELECT 1 FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                         WHERE m.usuario_id = p_usuario AND m.ativo AND a.codigo IN ('atendimento', 'articulacao')))
      WHEN 'pauta' THEN EXISTS (SELECT 1 FROM social.pauta_radar r WHERE r.id = p_id)
      WHEN 'compromisso' THEN coalesce((SELECT equipe._compromisso_visivel_por(p_usuario, c.id, c.escopo, c.criado_por)
                                          FROM equipe.compromisso c WHERE c.id = p_id), false)
      WHEN 'mural' THEN coalesce((SELECT equipe._mural_visivel_por(p_usuario, a.area_id, a.criado_por)
                                    FROM equipe.mural_aviso a WHERE a.id = p_id), false)
      WHEN 'escala' THEN EXISTS (SELECT 1 FROM equipe.escala_regra e WHERE e.id = p_id)  -- a escala é da equipe toda
      ELSE false
    END
      FROM core.usuario u WHERE u.id = p_usuario), false)
$fn$;


CREATE OR REPLACE FUNCTION equipe.encaminhar(p_tipo text, p_id uuid, p_destinatario uuid, p_area uuid, p_comentario text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_texto text := coalesce(btrim(p_comentario), '');
  v_novo uuid;
BEGIN
  PERFORM equipe.exigir_observador();
  IF p_tipo IS NULL OR p_tipo NOT IN ('card', 'protocolo', 'cidadao', 'pauta', 'compromisso', 'mural', 'escala') OR p_id IS NULL
     OR (p_destinatario IS NOT NULL AND p_area IS NOT NULL)
     OR char_length(v_texto) > 500 OR v_texto ~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]' THEN
    RAISE EXCEPTION 'Encaminhamento inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'encaminhar_invalido';
  END IF;
  IF NOT equipe._pode_ver_item(v_ator, p_tipo, p_id)
     OR (p_tipo = 'escala' AND NOT EXISTS (SELECT 1 FROM equipe.escala_regra e WHERE e.id = p_id AND e.ativa)) THEN
    RAISE EXCEPTION 'Item não encontrado' USING ERRCODE = 'no_data_found';  -- regra encerrada não se encaminha
  END IF;

  IF p_destinatario IS NOT NULL THEN
    IF p_destinatario = v_ator OR NOT equipe.usuario_ativo(p_destinatario) THEN
      RAISE EXCEPTION 'Destinatário inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'mensagem_sem_autoenvio';
    END IF;
    IF NOT equipe._pode_ver_item(p_destinatario, p_tipo, p_id) THEN
      RAISE EXCEPTION 'O destinatário não tem acesso a este item' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'encaminhar_destinatario_sem_acesso';
    END IF;
  ELSE
    IF p_area IS NOT NULL AND NOT equipe.pode_ver_mensagem(v_ator, v_ator, NULL, p_area) THEN
      RAISE EXCEPTION 'Sem acesso à área' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- Canal (área ou mural): TODA pessoa que veria a mensagem precisa ver o item.
    IF EXISTS (SELECT 1 FROM core.usuario v
                WHERE v.ativo AND NOT equipe.gestao_conta_de_servico(v.email)
                  AND equipe.pode_ver_mensagem(v.id, v_ator, NULL, p_area)
                  AND NOT equipe._pode_ver_item(v.id, p_tipo, p_id)) THEN
      RAISE EXCEPTION 'Há quem veja este canal sem acesso ao item' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'encaminhar_canal_sem_acesso';
    END IF;
  END IF;

  INSERT INTO equipe.mensagem (autor_id, destinatario_id, area_id, texto, ref_tipo, ref_id)
  VALUES (v_ator, p_destinatario, p_area, v_texto, p_tipo, p_id)
  RETURNING id INTO v_novo;
  RETURN v_novo;
END
$fn$;

CREATE OR REPLACE FUNCTION equipe.encaminhar_destinatarios(p_tipo text, p_id uuid)
RETURNS TABLE (o_id uuid, o_nome text, o_handle text, o_avatar_versao integer, o_nivel text, o_titulo_cargo text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := app.usuario_atual();
BEGIN
  PERFORM equipe.exigir_observador();
  IF p_tipo IS NULL OR p_tipo NOT IN ('card', 'protocolo', 'cidadao', 'pauta', 'compromisso', 'mural', 'escala') OR p_id IS NULL THEN
    RAISE EXCEPTION 'Encaminhamento inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'encaminhar_invalido';
  END IF;
  IF NOT equipe._pode_ver_item(v_ator, p_tipo, p_id)
     OR (p_tipo = 'escala' AND NOT EXISTS (SELECT 1 FROM equipe.escala_regra e WHERE e.id = p_id AND e.ativa)) THEN
    RAISE EXCEPTION 'Item não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN QUERY
  SELECT p.id, p.nome, pf.handle, p.avatar_versao, c.o_nivel, u.titulo_cargo
    FROM core.pessoa p
    JOIN core.usuario u ON u.id = p.id
    LEFT JOIN core.perfil pf ON pf.usuario_id = p.id
    CROSS JOIN LATERAL equipe._cargo(p.id) c
   WHERE u.ativo AND NOT equipe.gestao_conta_de_servico(u.email) AND p.id <> v_ator
     AND equipe._pode_ver_item(p.id, p_tipo, p_id)
   ORDER BY lower(p.nome), p.id;
END
$fn$;

CREATE OR REPLACE FUNCTION equipe.referencias_previas(p_tipos text[], p_ids uuid[])
RETURNS TABLE (o_tipo text, o_id uuid, o_disponivel boolean, o_titulo text, o_subtitulo text, o_status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := app.usuario_atual();
BEGIN
  PERFORM equipe.exigir_observador();
  IF cardinality(p_tipos) IS DISTINCT FROM cardinality(p_ids) OR cardinality(p_ids) > 100 THEN
    RAISE EXCEPTION 'Referências inválidas' USING ERRCODE = 'check_violation', CONSTRAINT = 'encaminhar_invalido';
  END IF;
  RETURN QUERY
  SELECT r.tipo, r.id, ok.v,
         CASE WHEN ok.v THEN CASE r.tipo
           WHEN 'card' THEN (SELECT t.titulo FROM mesa.tarefa t WHERE t.id = r.id)
           WHEN 'protocolo' THEN (SELECT d.protocolo FROM atendimento.demanda d WHERE d.id = r.id)
           WHEN 'cidadao' THEN 'Cidadão do CRM30'
           WHEN 'pauta' THEN (SELECT s.titulo FROM social.pauta_radar s WHERE s.id = r.id)
           WHEN 'compromisso' THEN (SELECT c.titulo FROM equipe.compromisso c WHERE c.id = r.id)
           WHEN 'mural' THEN (SELECT m.titulo FROM equipe.mural_aviso m WHERE m.id = r.id)
           WHEN 'escala' THEN (SELECT 'Escala: ' || equipe._escala_tipo_legivel(e.tipo) FROM equipe.escala_regra e WHERE e.id = r.id)
         END END,
         CASE WHEN ok.v THEN CASE r.tipo
           WHEN 'card' THEN (SELECT a.nome FROM mesa.tarefa t JOIN core.area a ON a.id = t.area_id WHERE t.id = r.id)
           WHEN 'protocolo' THEN (SELECT d.tema FROM atendimento.demanda d WHERE d.id = r.id)
           WHEN 'cidadao' THEN (SELECT c.categoria FROM crm.pessoa c WHERE c.id = r.id)
           WHEN 'pauta' THEN (SELECT s.fonte_nome FROM social.pauta_radar s WHERE s.id = r.id)
           WHEN 'compromisso' THEN (SELECT equipe._categoria_legivel(c.categoria) || ' · '
                                           || to_char(c.inicio_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI')
                                      FROM equipe.compromisso c WHERE c.id = r.id)
           WHEN 'mural' THEN (SELECT equipe._categoria_legivel(m.categoria) FROM equipe.mural_aviso m WHERE m.id = r.id)
           WHEN 'escala' THEN (SELECT p.nome || ' · ' || to_char(e.data_inicio, 'DD/MM') || ' a ' || to_char(e.data_fim, 'DD/MM')
                                 FROM equipe.escala_regra e JOIN core.pessoa p ON p.id = e.usuario_id WHERE e.id = r.id)
         END END,
         CASE WHEN ok.v THEN CASE r.tipo
           WHEN 'card' THEN (SELECT t.status FROM mesa.tarefa t WHERE t.id = r.id)
           WHEN 'protocolo' THEN (SELECT d.status_publico FROM atendimento.demanda d WHERE d.id = r.id)
           WHEN 'cidadao' THEN (SELECT c.situacao FROM crm.pessoa c WHERE c.id = r.id)
           WHEN 'pauta' THEN (SELECT s.status FROM social.pauta_radar s WHERE s.id = r.id)
           WHEN 'compromisso' THEN (SELECT c.escopo FROM equipe.compromisso c WHERE c.id = r.id)
           WHEN 'mural' THEN (SELECT CASE WHEN m.arquivado_em IS NOT NULL THEN 'arquivado' WHEN m.fixado THEN 'fixado' ELSE 'ativo' END
                                FROM equipe.mural_aviso m WHERE m.id = r.id)
           WHEN 'escala' THEN (SELECT CASE WHEN e.ativa THEN 'ativa' ELSE 'encerrada' END
                                 FROM equipe.escala_regra e WHERE e.id = r.id)
         END END
    FROM unnest(p_tipos, p_ids) AS r(tipo, id)
   CROSS JOIN LATERAL (SELECT equipe._pode_ver_item(v_ator, r.tipo, r.id) AS v) ok;
END
$fn$;

REVOKE ALL ON FUNCTION equipe.encaminhar(text, uuid, uuid, uuid, text), equipe.encaminhar_destinatarios(text, uuid),
  equipe.referencias_previas(text[], uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.encaminhar(text, uuid, uuid, uuid, text), equipe.encaminhar_destinatarios(text, uuid),
  equipe.referencias_previas(text[], uuid[]) TO app_api;
REVOKE ALL ON FUNCTION equipe._pode_ver_item(uuid, text, uuid) FROM PUBLIC;
