-- 0021_checklists_nomeados: vários checklists com título por card, em tabelas (PR #38, ADR 0011).
--
-- Até a 0020 o card tinha UM checklist livre: a coluna jsonb mesa.tarefa.checklist (0009). Marcar um item regravava o
-- card inteiro (PATCH com a versão), subia mesa.tarefa.versao e fazia duas pessoas no mesmo card se baterem em 409.
-- Agora cada checklist e cada item são linhas: marcar, incluir ou remover um item não mexe na versão do card.
--
--   mesa.checklist       título (1 a 80), posição (definida pelo banco) e o card.
--   mesa.checklist_item  texto (1 a 200), feito e posição (definida pelo banco), com o card repetido na linha para a
--                        RLS e para o teto por card (chave estrangeira composta: item nunca aponta para outro card).
--
-- Tetos, todos no banco (a API também confere, mas esta é a linha de defesa que vale; advisory lock 7006 contra a
-- corrida entre duas inclusões no mesmo card):
--   - 10 checklists por card;
--   - 50 itens por checklist;
--   - 200 itens por card.
--
-- Quem pode o quê (mesma regra dos links e anexos, 0014 e 0016): lê quem VÊ o card (herda a regra do `restrito`);
-- inclui, renomeia, marca e remove quem ESCREVE na área, inclusive em card encerrado (como links e anexos). Antes, o
-- checklist ia pelo UPDATE de mesa.tarefa, que em card concluído exigia também poder concluir: essa exigência some.
--
-- Auditoria só com ids; o título e o texto NUNCA vão para a trilha (podem ter dado pessoal):
--   tarefa.checklist_criar, _renomear, _reordenar, _remover (com o total de itens que saiu);
--   tarefa.checklist_item_incluir, _editar (texto), _marcar (com feito) e _remover.
-- Remover um checklist remove os itens em cascata e grava UM evento, não um por item.
--
-- A posição de checklist só muda pela função mesa.checklist_reordenar (SECURITY DEFINER, confere que a lista é
-- exatamente o conjunto atual): o app_api não tem UPDATE na coluna.
--
-- Migração sem perda: cada card com itens em mesa.tarefa.checklist ganha um checklist "Checklist" com os mesmos itens,
-- na mesma ordem. O bloco confere as contagens e ABORTA se divergirem. Só depois a coluna jsonb e o CHECK saem (e a
-- função mesa.checklist_valido), e o gatilho de auditoria do card deixa de olhar o campo.
-- O checklist_marcado (definição de "pronto" do tipo de card, 0001) segue como está.
--
-- Namespaces de pg_advisory_xact_lock(int, int) do projeto (o primeiro inteiro):
--   7001 WIP (0007) | 7002 links (0014) | 7003 etiquetas e anexos (0015, 0016) | 7004 notificações (0018)
--   7005 worker (0019, 0020) | 7006 checklists por card (segundo inteiro: hashtext(tarefa_id::text))

CREATE TABLE mesa.checklist (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tarefa_id  uuid NOT NULL REFERENCES mesa.tarefa (id),
  -- Ao menos um caractere que não seja branco e nenhum caractere de controle.
  titulo     text NOT NULL CHECK (char_length(titulo) BETWEEN 1 AND 80 AND titulo ~ '[^[:space:]]' AND titulo !~ '[[:cntrl:]]'),
  posicao    integer NOT NULL CHECK (posicao >= 0),
  criado_por uuid NOT NULL REFERENCES core.usuario (id),
  criado_em  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT checklist_id_tarefa_uq UNIQUE (id, tarefa_id),
  -- Deferrable: a reordenação troca posições numa instrução só.
  CONSTRAINT checklist_posicao_uq UNIQUE (tarefa_id, posicao) DEFERRABLE INITIALLY DEFERRED
);
COMMENT ON TABLE mesa.checklist IS
  'Checklists nomeados do card (até 10 por card, 50 itens cada, 200 por card). Auditoria só com ids.';

CREATE TABLE mesa.checklist_item (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  checklist_id uuid NOT NULL,
  tarefa_id    uuid NOT NULL,
  texto        text NOT NULL CHECK (char_length(texto) BETWEEN 1 AND 200 AND texto ~ '[^[:space:]]'),
  feito        boolean NOT NULL DEFAULT false,
  posicao      integer NOT NULL CHECK (posicao >= 0),
  criado_por   uuid NOT NULL REFERENCES core.usuario (id),
  criado_em    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT checklist_item_checklist_fk FOREIGN KEY (checklist_id, tarefa_id)
    REFERENCES mesa.checklist (id, tarefa_id) ON DELETE CASCADE
);
CREATE INDEX checklist_item_checklist_idx ON mesa.checklist_item (checklist_id, posicao, id);
-- Contagem do cartão do quadro (total e feitos por card).
CREATE INDEX checklist_item_tarefa_idx ON mesa.checklist_item (tarefa_id) INCLUDE (feito);
COMMENT ON TABLE mesa.checklist_item IS
  'Itens dos checklists do card. O texto é dado livre: nunca vai para log nem para a auditoria.';

-- Migração dos dados ------------------------------------------------------------------------------------------------
-- Ainda sem gatilhos nas tabelas novas: a carga não passa por teto, posição automática nem auditoria.
INSERT INTO mesa.checklist (id, tarefa_id, titulo, posicao, criado_por, criado_em)
SELECT gen_random_uuid(), t.id, 'Checklist', 0, t.criado_por, t.criado_em
  FROM mesa.tarefa t
 WHERE jsonb_array_length(t.checklist) > 0;

INSERT INTO mesa.checklist_item (checklist_id, tarefa_id, texto, feito, posicao, criado_por, criado_em)
SELECT c.id, t.id, btrim(e.item ->> 'texto'), (e.item -> 'feito') = 'true'::jsonb, (e.ordem - 1)::integer,
       t.criado_por, t.criado_em
  FROM mesa.tarefa t
  JOIN mesa.checklist c ON c.tarefa_id = t.id
 CROSS JOIN LATERAL jsonb_array_elements(t.checklist) WITH ORDINALITY AS e(item, ordem)
 WHERE jsonb_array_length(t.checklist) > 0;

DO $bloco$
DECLARE v_cards integer; v_itens integer; v_feitos integer;
BEGIN
  IF (SELECT count(*) FROM mesa.checklist)
       IS DISTINCT FROM (SELECT count(*) FROM mesa.tarefa t WHERE jsonb_array_length(t.checklist) > 0) THEN
    RAISE EXCEPTION '0021: a quantidade de checklists migrados diverge dos cards com checklist';
  END IF;
  SELECT coalesce(sum(jsonb_array_length(t.checklist)), 0) INTO v_itens FROM mesa.tarefa t;
  IF (SELECT count(*) FROM mesa.checklist_item) <> v_itens THEN
    RAISE EXCEPTION '0021: a quantidade de itens migrados diverge dos itens do checklist antigo';
  END IF;
  SELECT coalesce(sum((SELECT count(*) FROM jsonb_array_elements(t.checklist) AS e(item)
                        WHERE e.item -> 'feito' = 'true'::jsonb)), 0) INTO v_feitos FROM mesa.tarefa t;
  IF (SELECT count(*) FROM mesa.checklist_item WHERE feito) <> v_feitos THEN
    RAISE EXCEPTION '0021: a quantidade de itens marcados diverge do checklist antigo';
  END IF;
  SELECT count(*) INTO v_cards FROM mesa.tarefa t WHERE jsonb_array_length(t.checklist) > 50;
  IF v_cards > 0 THEN
    RAISE EXCEPTION '0021: card com mais de 50 itens no checklist antigo';
  END IF;
END
$bloco$;

-- O gatilho de auditoria do card sem o campo "checklist" (função da 0011, o resto igual) ------------------------------
CREATE OR REPLACE FUNCTION mesa.tarefa_depois() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_de text; v_motivo text; v_campos text[] := '{}'; v_detalhe jsonb;
BEGIN
  v_de := CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END;
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    v_motivo := nullif(current_setting('app.motivo', true), '');
    INSERT INTO mesa.evento_tarefa (tarefa_id, de, para, quem, motivo, quando)
    VALUES (NEW.id, v_de, NEW.status, app.usuario_atual(), v_motivo,
            CASE WHEN TG_OP = 'INSERT' THEN NEW.criado_em ELSE NEW.atualizado_em END);
    PERFORM auditoria.registrar(
      CASE WHEN TG_OP = 'INSERT' THEN 'tarefa.criar' ELSE 'tarefa.mover' END,
      'mesa.tarefa', NEW.id::text,
      jsonb_build_object('de', v_de, 'para', NEW.status, 'area_id', NEW.area_id));
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.titulo IS DISTINCT FROM OLD.titulo THEN v_campos := array_append(v_campos, 'titulo'); END IF;
    IF NEW.descricao IS DISTINCT FROM OLD.descricao THEN v_campos := array_append(v_campos, 'descricao'); END IF;
    IF NEW.responsavel_id IS DISTINCT FROM OLD.responsavel_id THEN v_campos := array_append(v_campos, 'responsavel_id'); END IF;
    IF NEW.prioridade IS DISTINCT FROM OLD.prioridade THEN v_campos := array_append(v_campos, 'prioridade'); END IF;
    IF NEW.tamanho IS DISTINCT FROM OLD.tamanho THEN v_campos := array_append(v_campos, 'tamanho'); END IF;
    IF NEW.prazo_interno IS DISTINCT FROM OLD.prazo_interno THEN v_campos := array_append(v_campos, 'prazo_interno'); END IF;
    IF (NEW.prazo_externo, NEW.prazo_externo_base_legal, NEW.prazo_externo_url)
       IS DISTINCT FROM (OLD.prazo_externo, OLD.prazo_externo_base_legal, OLD.prazo_externo_url) THEN
      v_campos := array_append(v_campos, 'prazo_externo');
    END IF;
    IF NEW.checklist_marcado IS DISTINCT FROM OLD.checklist_marcado THEN v_campos := array_append(v_campos, 'checklist_marcado'); END IF;
    IF NEW.confidencialidade IS DISTINCT FROM OLD.confidencialidade THEN
      v_campos := array_append(v_campos, 'confidencialidade');
    END IF;
    IF cardinality(v_campos) > 0 THEN
      v_detalhe := jsonb_build_object('campos', to_jsonb(v_campos), 'area_id', NEW.area_id);
      IF NEW.responsavel_id IS DISTINCT FROM OLD.responsavel_id THEN
        v_detalhe := v_detalhe || jsonb_build_object('responsavel', jsonb_build_object(
          'de', OLD.responsavel_id, 'para', NEW.responsavel_id));
      END IF;
      IF NEW.confidencialidade IS DISTINCT FROM OLD.confidencialidade THEN
        v_detalhe := v_detalhe || jsonb_build_object('confidencialidade', jsonb_build_object(
          'de', OLD.confidencialidade, 'para', NEW.confidencialidade));
      END IF;
      PERFORM auditoria.registrar('tarefa.editar', 'mesa.tarefa', NEW.id::text, v_detalhe);
    END IF;
  END IF;
  RETURN NULL;
END
$fn$;

-- A coluna antiga sai (o CHECK tarefa_checklist_valido e o GRANT de coluna vão junto) -----------------------------------
ALTER TABLE mesa.tarefa DROP COLUMN checklist;
DROP FUNCTION mesa.checklist_valido(jsonb);

-- Tetos e posição automática ---------------------------------------------------------------------------------------
CREATE FUNCTION mesa.checklist_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(7006, hashtext(NEW.tarefa_id::text));
  IF (SELECT count(*) FROM mesa.checklist c WHERE c.tarefa_id = NEW.tarefa_id) >= 10 THEN
    RAISE EXCEPTION 'Limite de 10 checklists por card' USING ERRCODE = 'check_violation', CONSTRAINT = 'checklist_teto_por_card';
  END IF;
  -- A posição é do banco: a pessoa nunca a escolhe (o app_api nem tem o INSERT dessa coluna).
  NEW.posicao := (SELECT coalesce(max(c.posicao) + 1, 0) FROM mesa.checklist c WHERE c.tarefa_id = NEW.tarefa_id);
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.checklist_antes() FROM PUBLIC;
CREATE TRIGGER checklist_antes_inserir BEFORE INSERT ON mesa.checklist
  FOR EACH ROW EXECUTE FUNCTION mesa.checklist_antes();

CREATE FUNCTION mesa.checklist_item_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(7006, hashtext(NEW.tarefa_id::text));
  IF (SELECT count(*) FROM mesa.checklist_item i WHERE i.checklist_id = NEW.checklist_id) >= 50 THEN
    RAISE EXCEPTION 'Limite de 50 itens por checklist'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'checklist_item_teto_por_checklist';
  END IF;
  IF (SELECT count(*) FROM mesa.checklist_item i WHERE i.tarefa_id = NEW.tarefa_id) >= 200 THEN
    RAISE EXCEPTION 'Limite de 200 itens por card' USING ERRCODE = 'check_violation', CONSTRAINT = 'checklist_item_teto_por_card';
  END IF;
  NEW.posicao := (SELECT coalesce(max(i.posicao) + 1, 0) FROM mesa.checklist_item i WHERE i.checklist_id = NEW.checklist_id);
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.checklist_item_antes() FROM PUBLIC;
CREATE TRIGGER checklist_item_antes_inserir BEFORE INSERT ON mesa.checklist_item
  FOR EACH ROW EXECUTE FUNCTION mesa.checklist_item_antes();

-- Auditoria (só ids) ------------------------------------------------------------------------------------------------
CREATE FUNCTION mesa.auditar_checklist() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v mesa.checklist; v_itens integer;
BEGIN
  IF TG_OP = 'DELETE' THEN v := OLD; ELSE v := NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.titulo IS NOT DISTINCT FROM OLD.titulo THEN
    RETURN NULL;  -- só a posição mudou: quem audita é mesa.checklist_reordenar
  END IF;
  IF TG_OP = 'DELETE' THEN
    -- Em cascata os itens já saíram; o total que saiu vem da conta feita antes (variável de transação).
    v_itens := coalesce(nullif(current_setting('app.checklist_itens_removidos', true), '')::integer, 0);
  END IF;
  PERFORM auditoria.registrar(
    CASE TG_OP WHEN 'INSERT' THEN 'tarefa.checklist_criar' WHEN 'UPDATE' THEN 'tarefa.checklist_renomear'
               ELSE 'tarefa.checklist_remover' END,
    'mesa.checklist', v.id::text,
    jsonb_build_object('tarefa_id', v.tarefa_id, 'area_id', mesa.area_da_tarefa(v.tarefa_id))
      || CASE WHEN TG_OP = 'DELETE' THEN jsonb_build_object('itens', v_itens) ELSE '{}'::jsonb END);
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.auditar_checklist() FROM PUBLIC;
CREATE TRIGGER checklist_auditar AFTER INSERT OR UPDATE OR DELETE ON mesa.checklist
  FOR EACH ROW EXECUTE FUNCTION mesa.auditar_checklist();

-- Antes de apagar o checklist, conta os itens que vão junto (a cascata roda depois da linha do pai).
CREATE FUNCTION mesa.checklist_antes_remover() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM set_config('app.checklist_itens_removidos',
                     (SELECT count(*) FROM mesa.checklist_item i WHERE i.checklist_id = OLD.id)::text, true);
  RETURN OLD;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.checklist_antes_remover() FROM PUBLIC;
CREATE TRIGGER checklist_antes_remover BEFORE DELETE ON mesa.checklist
  FOR EACH ROW EXECUTE FUNCTION mesa.checklist_antes_remover();

CREATE FUNCTION mesa.auditar_checklist_item() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v mesa.checklist_item; v_acao text; v_extra jsonb := '{}'::jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v := OLD;
    -- Item que sai junto com o checklist (cascata): o evento do checklist já diz quantos foram.
    IF NOT EXISTS (SELECT 1 FROM mesa.checklist c WHERE c.id = OLD.checklist_id) THEN
      RETURN NULL;
    END IF;
    v_acao := 'tarefa.checklist_item_remover';
  ELSIF TG_OP = 'INSERT' THEN
    v := NEW;
    v_acao := 'tarefa.checklist_item_incluir';
  ELSE
    v := NEW;
    IF NEW.feito IS DISTINCT FROM OLD.feito THEN
      PERFORM auditoria.registrar('tarefa.checklist_item_marcar', 'mesa.checklist_item', v.id::text,
        jsonb_build_object('tarefa_id', v.tarefa_id, 'area_id', mesa.area_da_tarefa(v.tarefa_id),
                           'checklist_id', v.checklist_id, 'feito', NEW.feito));
    END IF;
    IF NEW.texto IS DISTINCT FROM OLD.texto THEN
      v_acao := 'tarefa.checklist_item_editar';
    ELSE
      RETURN NULL;
    END IF;
  END IF;
  PERFORM auditoria.registrar(v_acao, 'mesa.checklist_item', v.id::text,
    jsonb_build_object('tarefa_id', v.tarefa_id, 'area_id', mesa.area_da_tarefa(v.tarefa_id),
                       'checklist_id', v.checklist_id) || v_extra);
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.auditar_checklist_item() FROM PUBLIC;
CREATE TRIGGER checklist_item_auditar AFTER INSERT OR UPDATE OR DELETE ON mesa.checklist_item
  FOR EACH ROW EXECUTE FUNCTION mesa.auditar_checklist_item();

-- Reordenar os checklists do card ---------------------------------------------------------------------------------------
-- SECURITY DEFINER porque o app_api não tem UPDATE em `posicao`. Confere SOZINHA quem pode: escreve na área do card.
-- A lista tem de ser EXATAMENTE o conjunto atual de checklists do card (sem repetido, sem faltar, sem sobrar).
CREATE FUNCTION mesa.checklist_reordenar(p_tarefa uuid, p_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_area uuid;
BEGIN
  v_area := mesa.area_da_tarefa(p_tarefa);
  IF v_area IS NULL OR NOT app.pode_escrever_area(v_area) THEN
    RAISE EXCEPTION 'Sem permissão para reordenar os checklists deste card' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(7006, hashtext(p_tarefa::text));
  IF p_ids IS NULL
     OR (SELECT coalesce(array_agg(c.id ORDER BY c.id), '{}') FROM mesa.checklist c WHERE c.tarefa_id = p_tarefa)
        IS DISTINCT FROM (SELECT coalesce(array_agg(x ORDER BY x), '{}') FROM unnest(p_ids) AS x) THEN
    RAISE EXCEPTION 'A lista de checklists não confere com a do card'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'checklist_ordem_invalida';
  END IF;
  UPDATE mesa.checklist c SET posicao = o.ordem - 1
    FROM unnest(p_ids) WITH ORDINALITY AS o(id, ordem)
   WHERE c.id = o.id AND c.tarefa_id = p_tarefa AND c.posicao IS DISTINCT FROM o.ordem - 1;
  PERFORM auditoria.registrar('tarefa.checklist_reordenar', 'mesa.tarefa', p_tarefa::text,
    jsonb_build_object('tarefa_id', p_tarefa, 'area_id', v_area, 'checklists', to_jsonb(p_ids)));
END
$fn$;
REVOKE ALL ON FUNCTION mesa.checklist_reordenar(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.checklist_reordenar(uuid, uuid[]) TO app_api;

-- RLS e privilégios --------------------------------------------------------------------------------------------------
ALTER TABLE mesa.checklist ENABLE ROW LEVEL SECURITY;
CREATE POLICY checklist_ler ON mesa.checklist FOR SELECT TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = checklist.tarefa_id));
CREATE POLICY checklist_inserir ON mesa.checklist FOR INSERT TO app_api WITH CHECK (
  criado_por = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = checklist.tarefa_id AND app.pode_escrever_area(t.area_id)));
CREATE POLICY checklist_atualizar ON mesa.checklist FOR UPDATE TO app_api
  USING (EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = checklist.tarefa_id AND app.pode_escrever_area(t.area_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = checklist.tarefa_id AND app.pode_escrever_area(t.area_id)));
CREATE POLICY checklist_remover ON mesa.checklist FOR DELETE TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = checklist.tarefa_id AND app.pode_escrever_area(t.area_id)));

ALTER TABLE mesa.checklist_item ENABLE ROW LEVEL SECURITY;
CREATE POLICY checklist_item_ler ON mesa.checklist_item FOR SELECT TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = checklist_item.tarefa_id));
CREATE POLICY checklist_item_inserir ON mesa.checklist_item FOR INSERT TO app_api WITH CHECK (
  criado_por = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = checklist_item.tarefa_id AND app.pode_escrever_area(t.area_id)));
CREATE POLICY checklist_item_atualizar ON mesa.checklist_item FOR UPDATE TO app_api
  USING (EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = checklist_item.tarefa_id AND app.pode_escrever_area(t.area_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = checklist_item.tarefa_id AND app.pode_escrever_area(t.area_id)));
CREATE POLICY checklist_item_remover ON mesa.checklist_item FOR DELETE TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = checklist_item.tarefa_id AND app.pode_escrever_area(t.area_id)));

REVOKE ALL ON mesa.checklist, mesa.checklist_item FROM PUBLIC;
GRANT SELECT, DELETE ON mesa.checklist, mesa.checklist_item TO app_api;
GRANT INSERT (tarefa_id, titulo, criado_por) ON mesa.checklist TO app_api;
GRANT UPDATE (titulo) ON mesa.checklist TO app_api;
GRANT INSERT (checklist_id, tarefa_id, texto, feito, criado_por) ON mesa.checklist_item TO app_api;
GRANT UPDATE (texto, feito) ON mesa.checklist_item TO app_api;
