-- 0007_mesa_api: o que a API de cards do BFF (PR #20) precisa do banco para não depender só da camada de serviço.
--
-- 1. Colunas: o app_api só grava as colunas que a pessoa pode escolher (mass assignment, ASVS 15.3.3). Versão,
--    carimbos, conclusão, SLA, criador depois de criado, área depois de criado e finalidade não estão na lista; o que
--    o banco calcula (versao, atualizado_em, concluido_em, sla_pausado_desde) continua calculado pelo gatilho, que não
--    precisa de privilégio de coluna.
-- 2. Responsável: só quem é membro ativo da área do card, ou a chefia. A política de leitura abre o card para o
--    responsável; sem esta regra, atribuir o card a alguém de fora da área vazaria o card para essa pessoa.
-- 3. Confidencialidade: CRIAR como restrito segue a 0005 (quem escreve na área e vai ver o card restrito). MUDAR a
--    confidencialidade depois de criado, nos dois sentidos, só a coordenação da área (app.coordena_area): promover a
--    restrito tira o card das áreas com quem foi compartilhado e dos estagiários; desclassificar expõe o card a eles.
--    Nenhum dos dois é decisão de quem só escreve na área.
-- 4. Limite de WIP: no máximo 3 cards "em andamento" por responsável. Vale na mudança de status E na troca de
--    responsável de um card que já está em andamento. Passar do limite só com app.excecao_wip = 'on' pedido por quem
--    coordena a área, e vira evento `tarefa.wip_excedido`. Corrida entre duas transações: pg_advisory_xact_lock com
--    dois inteiros, namespace 7001 (ver abaixo) e a chave do responsável.
-- 5. mesa.mover(): a única transição de status da API, com lock otimista pela versão.
-- 6. Auditoria de edição: `tarefa.editar` com os NOMES dos campos alterados (e, para responsável e confidencialidade,
--    de/para). Nunca título, descrição ou motivo, que podem ter dado pessoal.
--
-- As regras 3 e 4 valem para quem age como pessoa (app.usuario_atual() não nulo, ou seja, o BFF). O dono das tabelas
-- e o worker (sem usuário na transação) não passam por regra de serviço; a regra 2 vale para todos.
--
-- Namespaces de pg_advisory_xact_lock(int, int) do projeto (o primeiro inteiro):
--   7001  mesa: WIP por responsável (segundo inteiro: hashtext(responsavel_id::text))

-- 1. Colunas ---------------------------------------------------------------------------------------------------------
REVOKE INSERT, UPDATE ON mesa.tarefa FROM app_api;
GRANT INSERT (titulo, descricao, area_id, responsavel_id, tipo_demanda_id, origem, iniciativa_id, rotina_descricao,
              rotina_administrativa, status, prioridade, tamanho, prazo_interno, prazo_externo,
              prazo_externo_base_legal, prazo_externo_url, confidencialidade, criado_por)
  ON mesa.tarefa TO app_api;
GRANT UPDATE (titulo, descricao, responsavel_id, prioridade, tamanho, prazo_interno, prazo_externo,
              prazo_externo_base_legal, prazo_externo_url, checklist_marcado, confidencialidade, status,
              cancelado_motivo)
  ON mesa.tarefa TO app_api;

-- 2 a 4. Funções de apoio ---------------------------------------------------------------------------------------------
-- Quem coordena a área: chefia, deputado na área "chefia" e coordenador ativo da área.
CREATE FUNCTION app.coordena_area(p_area uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT app.tem_papel('chefia')
      OR (app.tem_papel('deputado') AND p_area = app.id_area('chefia'))
      OR EXISTS (SELECT 1
                   FROM core.membro_area m
                   JOIN core.usuario u ON u.id = m.usuario_id
                  WHERE m.usuario_id = app.usuario_atual() AND m.ativo AND u.ativo
                    AND m.area_id = p_area AND m.papel_na_area = 'coordenador')
$fn$;

CREATE FUNCTION mesa.pode_ser_responsavel(p_usuario uuid, p_area uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM core.usuario u WHERE u.id = p_usuario AND u.ativo)
     AND (EXISTS (SELECT 1 FROM core.membro_area m
                   WHERE m.usuario_id = p_usuario AND m.area_id = p_area AND m.ativo)
          OR app.usuario_tem_papel(p_usuario, 'chefia'))
$fn$;

-- VOLATILE de propósito: depois do advisory lock, a contagem precisa de um snapshot novo (READ COMMITTED), que veja o
-- que a transação que segurava o lock acabou de gravar. Conta todos os cards, não só os visíveis a quem pergunta.
CREATE FUNCTION mesa.wip_em_andamento(p_usuario uuid, p_exceto uuid) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT count(*)::integer FROM mesa.tarefa t
   WHERE t.responsavel_id = p_usuario AND t.status = 'em_andamento' AND t.id IS DISTINCT FROM p_exceto
$fn$;

REVOKE ALL ON FUNCTION app.coordena_area(uuid), mesa.pode_ser_responsavel(uuid, uuid),
  mesa.wip_em_andamento(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.coordena_area(uuid), mesa.pode_ser_responsavel(uuid, uuid),
  mesa.wip_em_andamento(uuid, uuid) TO app_api, app_worker;

-- Gatilho das regras 2 a 4. Roda depois de mesa.tarefa_antes (ordem alfabética dos gatilhos BEFORE: "tarefa_antes_..."
-- < "tarefa_regras_..."), então já vê a transição validada.
CREATE FUNCTION mesa.tarefa_regras() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_pessoa boolean := app.usuario_atual() IS NOT NULL;
  v_n integer;
BEGIN
  -- 2. Responsável da área.
  IF NEW.responsavel_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.responsavel_id IS DISTINCT FROM OLD.responsavel_id OR NEW.area_id <> OLD.area_id)
     AND NOT mesa.pode_ser_responsavel(NEW.responsavel_id, NEW.area_id) THEN
    RAISE EXCEPTION 'Responsável precisa ser membro ativo da área do card' USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' AND v_pessoa THEN
    -- 3. Confidencialidade só muda pela coordenação da área.
    IF NEW.confidencialidade IS DISTINCT FROM OLD.confidencialidade AND NOT app.coordena_area(OLD.area_id) THEN
      RAISE EXCEPTION 'Só a coordenação da área muda a confidencialidade do card' USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- 4. WIP: entrar em andamento, ou trocar o responsável de um card que já está em andamento.
    IF NEW.status = 'em_andamento' AND NEW.responsavel_id IS NOT NULL
       AND (OLD.status IS DISTINCT FROM 'em_andamento' OR OLD.responsavel_id IS DISTINCT FROM NEW.responsavel_id) THEN
      PERFORM pg_advisory_xact_lock(7001, hashtext(NEW.responsavel_id::text));
      v_n := mesa.wip_em_andamento(NEW.responsavel_id, NEW.id);
      IF v_n >= 3 THEN
        IF coalesce(current_setting('app.excecao_wip', true), '') = 'on' AND app.coordena_area(NEW.area_id) THEN
          PERFORM auditoria.registrar('tarefa.wip_excedido', 'mesa.tarefa', NEW.id::text,
            jsonb_build_object('responsavel_id', NEW.responsavel_id, 'em_andamento', v_n + 1, 'area_id', NEW.area_id));
        ELSE
          RAISE EXCEPTION 'Limite de 3 cards em andamento por pessoa' USING ERRCODE = 'GBW01';
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER tarefa_regras_gravar BEFORE INSERT OR UPDATE ON mesa.tarefa
  FOR EACH ROW EXECUTE FUNCTION mesa.tarefa_regras();

-- 5. Transição de status com lock otimista ------------------------------------------------------------------------
-- SECURITY INVOKER: roda com a RLS e os GRANTs de quem chama. Erros:
--   no_data_found          o card não existe ou não é visível (o BFF responde 404 igual nos dois casos);
--   insufficient_privilege vê, mas não escreve;
--   GBV01                  versão desatualizada (o BFF responde 409);
--   check_violation        mesmo status, transição inválida, checklist, revisão, motivo do cancelamento;
--   GBW01                  limite de WIP.
CREATE FUNCTION mesa.mover(p_tarefa uuid, p_para text, p_versao integer, p_motivo text, p_cancelado_motivo text,
                           p_excecao_wip boolean) RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_status text; v_versao integer; v_nova integer;
BEGIN
  -- FOR UPDATE aplica também as políticas de UPDATE: só acha o card quem pode escrever nele.
  SELECT t.status, t.versao INTO v_status, v_versao FROM mesa.tarefa t WHERE t.id = p_tarefa FOR UPDATE;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = p_tarefa) THEN
      RAISE EXCEPTION 'Sem permissão para mover este card' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RAISE EXCEPTION 'Card não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_versao <> p_versao THEN
    RAISE EXCEPTION 'Versão desatualizada' USING ERRCODE = 'GBV01';
  END IF;
  IF v_status = p_para THEN
    RAISE EXCEPTION 'O card já está neste status' USING ERRCODE = 'check_violation';
  END IF;

  PERFORM set_config('app.motivo', coalesce(p_motivo, ''), true);
  PERFORM set_config('app.excecao_wip', CASE WHEN p_excecao_wip THEN 'on' ELSE '' END, true);
  UPDATE mesa.tarefa t
     SET status = p_para,
         cancelado_motivo = CASE WHEN p_para = 'cancelado' THEN p_cancelado_motivo ELSE t.cancelado_motivo END
   WHERE t.id = p_tarefa
  RETURNING t.versao INTO v_nova;
  PERFORM set_config('app.motivo', '', true);
  PERFORM set_config('app.excecao_wip', '', true);
  RETURN v_nova;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.mover(uuid, text, integer, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.mover(uuid, text, integer, text, text, boolean) TO app_api;

-- 6. Auditoria de edição (substitui a função da 0001: mesmo evento de status, mais o de edição) ----------------------
CREATE OR REPLACE FUNCTION mesa.tarefa_depois() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_de text; v_motivo text; v_campos text[] := '{}'; v_detalhe jsonb;
BEGIN
  v_de := CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END;
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    v_motivo := nullif(current_setting('app.motivo', true), '');
    INSERT INTO mesa.evento_tarefa (tarefa_id, de, para, quem, motivo)
    VALUES (NEW.id, v_de, NEW.status, app.usuario_atual(), v_motivo);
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
