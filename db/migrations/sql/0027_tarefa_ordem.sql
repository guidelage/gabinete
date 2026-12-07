-- 0027_tarefa_ordem: ordenação posicional persistida por coluna no Kanban do Flow30 (PR #46).
--
-- 1. Coluna `ordem integer NOT NULL DEFAULT 0` em `mesa.tarefa` (`CHECK (ordem >= 0)`), com backfill determinístico
--    preservando a ordem anterior (`criado_em DESC, id DESC`) por `(area_id, status)` e índice composto para listagem
--    posicional (`ORDER BY ordem ASC, criado_em DESC, id DESC`).
-- 2. `mesa.tarefa_antes()` passa a tratar `ordem` como metadado de posicionamento (igual ao recálculo de SLA): mudar
--    apenas `ordem` não incrementa `versao` nem `atualizado_em`, evitando invalidar edições concorrentes de outros
--    cards da mesma coluna durante a reindexação.
-- 3. `app_api` NÃO recebe `GRANT UPDATE (ordem)`: toda reordenação passa por `mesa.posicionar(p_tarefa, p_posicao)`,
--    que roda como `SECURITY DEFINER` com `search_path = pg_catalog, pg_temp`, aplica exatamente as mesmas regras de
--    leitura (`mesa.usuario_ve_card`) e escrita (`app.pode_escrever_area` + `app.pode_ver_card_restrito`) da RLS de
--    `mesa.tarefa`, serializa a coluna sob `pg_advisory_xact_lock(7008, ...)`, reindexa atomicamente `ordem = 0..N-1`
--    e audita `tarefa.reordenar` apenas com ids, status e posição (zero PII).

ALTER TABLE mesa.tarefa
  ADD COLUMN ordem integer NOT NULL DEFAULT 0
  CONSTRAINT tarefa_ordem_nao_negativa CHECK (ordem >= 0);

-- Atualiza `mesa.tarefa_antes()` ANTES do backfill para não incrementar `versao`, `atualizado_em` nem `tarefa_atividade`
-- quando apenas `ordem` (ou SLA) muda.
CREATE OR REPLACE FUNCTION mesa.tarefa_antes() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_exige_revisao boolean; v_checklist jsonb;
  c_sem_versao constant text[] := ARRAY[
    'ordem',
    'sla_vence_em', 'sla_primeira_acao_vence_em', 'sla_primeira_acao_em',
    'sla_primeira_acao_resultado', 'sla_pausado_du', 'sla_pausado_desde', 'sla_resultado'
  ];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('backlog', 'a_fazer') THEN
      RAISE EXCEPTION 'Card novo começa em backlog ou a_fazer' USING ERRCODE = 'check_violation';
    END IF;
    -- Relógio simulado (só em sessão de superusuário, nos testes): a criação também anda com ele.
    NEW.criado_em := coalesce(app.agora_simulada(), NEW.criado_em);
    RETURN NEW;
  END IF;

  IF to_jsonb(NEW) <> to_jsonb(OLD) AND (to_jsonb(NEW) - c_sem_versao) = (to_jsonb(OLD) - c_sem_versao) THEN
    RETURN NEW;  -- só ordem ou SLA mudou: sem versão nova
  END IF;

  NEW.versao := OLD.versao + 1;
  NEW.atualizado_em := app.agora();

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT EXISTS (SELECT 1 FROM mesa.transicao_permitida t WHERE t.de = OLD.status AND t.para = NEW.status) THEN
      RAISE EXCEPTION 'Transição de status não permitida: % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'concluido' THEN
      SELECT td.exige_revisao, td.checklist_pronto INTO v_exige_revisao, v_checklist
        FROM mesa.tipo_demanda td WHERE td.id = NEW.tipo_demanda_id;
      IF coalesce(v_exige_revisao, false) AND OLD.status <> 'em_revisao' THEN
        RAISE EXCEPTION 'Este tipo de card só conclui depois de "em revisão" (nada sai sem aprovação humana)'
          USING ERRCODE = 'check_violation';
      END IF;
      IF v_checklist IS NOT NULL AND jsonb_array_length(v_checklist) > 0 AND NOT (NEW.checklist_marcado @> v_checklist) THEN
        RAISE EXCEPTION 'Checklist de pronto incompleto para este tipo de card' USING ERRCODE = 'check_violation';
      END IF;
      NEW.concluido_em := NEW.atualizado_em;  -- sempre o relógio do banco: ninguém retroage a data de conclusão
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

-- Backfill determinístico preservando a ordem atual do quadro (mais recente no topo).
WITH numerados AS (
  SELECT id,
         (row_number() OVER (PARTITION BY area_id, status ORDER BY criado_em DESC, id DESC) - 1)::integer AS pos
    FROM mesa.tarefa
)
UPDATE mesa.tarefa t
   SET ordem = n.pos
  FROM numerados n
 WHERE t.id = n.id
   AND t.ordem IS DISTINCT FROM n.pos;

CREATE INDEX tarefa_area_status_ordem_idx
  ON mesa.tarefa (area_id, status, ordem ASC, criado_em DESC, id DESC);

-- Reposicionamento posicional atômico por coluna (`SECURITY DEFINER` com `search_path` fixo):
--   check_violation        p_posicao negativa (`tarefa_ordem_invalida`);
--   no_data_found          o card não existe ou não é visível (404 uniforme);
--   insufficient_privilege vê o card mas não escreve na área (403).
CREATE FUNCTION mesa.posicionar(p_tarefa uuid, p_posicao integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_usuario uuid := app.usuario_atual();
  v_area uuid;
  v_status text;
  v_conf text;
  v_resp uuid;
  v_criador uuid;
  v_outros uuid[];
  v_total integer;
  v_pos integer;
  v_ordenados uuid[];
BEGIN
  IF p_posicao IS NULL OR p_posicao < 0 THEN
    RAISE EXCEPTION 'Posição inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'tarefa_ordem_invalida';
  END IF;

  SELECT t.area_id, t.status, t.confidencialidade, t.responsavel_id, t.criado_por
    INTO v_area, v_status, v_conf, v_resp, v_criador
    FROM mesa.tarefa t
   WHERE t.id = p_tarefa;

  IF NOT FOUND OR v_usuario IS NULL OR NOT mesa.usuario_ve_card(v_usuario, p_tarefa) THEN
    RAISE EXCEPTION 'Card não encontrado' USING ERRCODE = 'no_data_found';
  END IF;

  IF NOT (app.pode_escrever_area(v_area)
          AND (v_conf = 'interno' OR app.pode_ver_card_restrito(v_area, v_resp, v_criador))) THEN
    RAISE EXCEPTION 'Sem permissão para reordenar este card' USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM pg_advisory_xact_lock(7008, hashtext(v_area::text || ':' || v_status));

  -- Releitura após o lock da coluna garante consistência caso outro movimento concorrente tenha mudado a coluna.
  SELECT t.area_id, t.status INTO v_area, v_status
    FROM mesa.tarefa t
   WHERE t.id = p_tarefa
     FOR UPDATE;

  SELECT coalesce(
    array_agg(t.id ORDER BY t.ordem ASC, t.criado_em DESC, t.id DESC),
    ARRAY[]::uuid[]
  )
    INTO v_outros
    FROM mesa.tarefa t
   WHERE t.area_id = v_area AND t.status = v_status AND t.id <> p_tarefa;

  v_total := coalesce(array_length(v_outros, 1), 0);
  v_pos := greatest(0, least(p_posicao, v_total));

  IF v_pos = 0 THEN
    v_ordenados := array_prepend(p_tarefa, v_outros);
  ELSIF v_pos >= v_total THEN
    v_ordenados := array_append(v_outros, p_tarefa);
  ELSE
    v_ordenados := v_outros[1:v_pos] || p_tarefa || v_outros[(v_pos + 1):v_total];
  END IF;

  UPDATE mesa.tarefa t
     SET ordem = (u.idx - 1)::integer
    FROM unnest(v_ordenados) WITH ORDINALITY AS u(id, idx)
   WHERE t.id = u.id
     AND t.ordem IS DISTINCT FROM (u.idx - 1)::integer;

  PERFORM auditoria.registrar(
    'tarefa.reordenar', 'mesa.tarefa', p_tarefa::text,
    jsonb_build_object('area_id', v_area, 'status', v_status, 'posicao', v_pos)
  );

  RETURN v_pos;
END
$fn$;

REVOKE ALL ON FUNCTION mesa.posicionar(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.posicionar(uuid, integer) TO app_api;
