-- 0060_mesa_revisor: revisor definido no card e aviso automático ao entrar em "em revisão" (Flow30, PR #111).
--
-- 1. mesa.tarefa.revisor_id (opcional). Só pode ser escolhido quem consegue APROVAR o card (concluir): chefia, deputado
--    na área "chefia", coordenador ou assessor ativo da área. Assim nunca se atribui um revisor que depois não conclui.
--    É uma designação, não uma trava: quem já podia concluir continua podendo.
-- 2. "Quem revisa este card" tem uma fonte só (mesa.revisores_do_card), usada pelo aviso e pelo filtro "Para revisar":
--    o revisor definido e ainda elegível; senão, a coordenação da área; sem coordenador ativo, a chefia.
-- 3. Tipos novos de aviso: "revisao" (aguarda a sua revisão) e "devolucao" (devolvido para ajustes, ao responsável).
--    Continuam sendo ponteiros (ADR 0008): o motivo da devolução é lido ao vivo de mesa.evento_tarefa.
--    E-mail (ADR 0010): os dois seguem a preferência de e-mail de "status"; o Sininho sempre recebe.
--
-- Expand: a versão anterior da API continua funcionando (não envia revisor_id).

ALTER TABLE mesa.tarefa ADD COLUMN revisor_id uuid;
ALTER TABLE mesa.tarefa ADD CONSTRAINT tarefa_revisor_fk
  FOREIGN KEY (revisor_id) REFERENCES core.usuario (id) NOT VALID;
ALTER TABLE mesa.tarefa VALIDATE CONSTRAINT tarefa_revisor_fk;
CREATE INDEX tarefa_revisor_idx ON mesa.tarefa (revisor_id, status) WHERE revisor_id IS NOT NULL;
COMMENT ON COLUMN mesa.tarefa.revisor_id IS
  'Quem deve revisar o card. NULL: a coordenação da área (ou a chefia, se a área não tiver coordenador ativo).';
GRANT INSERT (revisor_id), UPDATE (revisor_id) ON mesa.tarefa TO app_api;

-- A mesma alçada de app.pode_concluir_area (0001), para QUALQUER pessoa.
CREATE FUNCTION mesa.pode_revisar(p_usuario uuid, p_area uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM core.usuario u WHERE u.id = p_usuario AND u.ativo)
     AND (app.usuario_tem_papel(p_usuario, 'chefia')
          OR (app.usuario_tem_papel(p_usuario, 'deputado') AND p_area = app.id_area('chefia'))
          OR EXISTS (SELECT 1 FROM core.membro_area m
                      WHERE m.usuario_id = p_usuario AND m.area_id = p_area AND m.ativo
                        AND m.papel_na_area IN ('coordenador', 'assessor')))
$fn$;
REVOKE ALL ON FUNCTION mesa.pode_revisar(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.pode_revisar(uuid, uuid) TO app_api;

-- Quem revisa um card da área p_area cujo revisor definido é p_revisor. Interna: sem EXECUTE para a aplicação.
CREATE FUNCTION mesa.revisores_do_card(p_area uuid, p_revisor uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  WITH definido AS (
    SELECT p_revisor AS id WHERE p_revisor IS NOT NULL AND mesa.pode_revisar(p_revisor, p_area)
  ), coordenacao AS (
    SELECT m.usuario_id AS id
      FROM core.membro_area m JOIN core.usuario u ON u.id = m.usuario_id
     WHERE m.area_id = p_area AND m.ativo AND u.ativo AND m.papel_na_area = 'coordenador'
  ), chefia AS (
    SELECT g.usuario_id AS id
      FROM core.papel_global g JOIN core.usuario u ON u.id = g.usuario_id
     WHERE g.papel = 'chefia' AND g.ativo AND u.ativo
  )
  SELECT id FROM definido
  UNION
  SELECT id FROM coordenacao WHERE NOT EXISTS (SELECT 1 FROM definido)
  UNION
  SELECT id FROM chefia WHERE NOT EXISTS (SELECT 1 FROM definido) AND NOT EXISTS (SELECT 1 FROM coordenacao)
$fn$;
REVOKE ALL ON FUNCTION mesa.revisores_do_card(uuid, uuid) FROM PUBLIC;

-- O filtro "Para revisar": responde só sobre a própria pessoa da sessão.
CREATE FUNCTION mesa.aguarda_minha_revisao(p_area uuid, p_revisor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce(app.usuario_atual() IN (SELECT r FROM mesa.revisores_do_card(p_area, p_revisor) AS r), false)
$fn$;
REVOKE ALL ON FUNCTION mesa.aguarda_minha_revisao(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.aguarda_minha_revisao(uuid, uuid) TO app_api;

-- Quem de fato revisa o card, para a tela dizer os nomes: a mesma regra do aviso, só com quem enxerga o card (quem
-- não enxerga não é avisado). Vazio: ninguém. Só responde sobre card que a pessoa da sessão vê.
CREATE FUNCTION mesa.revisores_efetivos(p_tarefa uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'nome', p.nome) ORDER BY lower(p.nome), p.id), '[]'::jsonb)
    FROM mesa.tarefa t
    CROSS JOIN LATERAL mesa.revisores_do_card(t.area_id, t.revisor_id) AS r(id)
    JOIN core.pessoa p ON p.id = r.id
   WHERE t.id = p_tarefa
     AND mesa.usuario_ve_card(app.usuario_atual(), t.id)
     AND mesa.usuario_ve_card(r.id, t.id)
$fn$;
REVOKE ALL ON FUNCTION mesa.revisores_efetivos(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.revisores_efetivos(uuid) TO app_api;

-- Elegibilidade: conferida só quando o revisor (ou a área) muda, para um revisor que saiu da área não travar o card.
CREATE FUNCTION mesa.tarefa_revisor() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NEW.revisor_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.revisor_id IS DISTINCT FROM OLD.revisor_id OR NEW.area_id <> OLD.area_id)
     AND NOT mesa.pode_revisar(NEW.revisor_id, NEW.area_id) THEN
    RAISE EXCEPTION 'O revisor precisa poder aprovar cards desta área'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tarefa_revisor_elegivel';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.tarefa_revisor() FROM PUBLIC;
CREATE TRIGGER tarefa_revisor_gravar BEFORE INSERT OR UPDATE ON mesa.tarefa
  FOR EACH ROW EXECUTE FUNCTION mesa.tarefa_revisor();

-- Tipos novos -----------------------------------------------------------------------------------------------------
ALTER TABLE mesa.notificacao DROP CONSTRAINT notificacao_tipo_check;
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_tipo_check
  CHECK (tipo IN ('atribuicao', 'mencao', 'comentario', 'status', 'sla_atencao', 'sla_estourado',
                  'mensagem', 'mencao_mural', 'convite_agenda', 'escala_atualizada',
                  'mencao_conversa', 'conversa_atribuida', 'automacao', 'revisao', 'devolucao')) NOT VALID;
ALTER TABLE mesa.notificacao VALIDATE CONSTRAINT notificacao_tipo_check;
ALTER TABLE mesa.saida_externa DROP CONSTRAINT saida_externa_tipo_check;
ALTER TABLE mesa.saida_externa ADD CONSTRAINT saida_externa_tipo_check
  CHECK (tipo IN ('atribuicao', 'mencao', 'comentario', 'status', 'sla_atencao', 'sla_estourado', 'resumo_diario',
                  'revisao', 'devolucao')) NOT VALID;
ALTER TABLE mesa.saida_externa VALIDATE CONSTRAINT saida_externa_tipo_check;

-- A fila "Para revisar" percorre só os cards em revisão, na ordem em que a API os devolve.
CREATE INDEX tarefa_em_revisao_idx ON mesa.tarefa (criado_em DESC, id DESC) WHERE status = 'em_revisao';

-- Uma linha não lida por (pessoa, card, tipo): entrar, sair e voltar à revisão não empilha avisos.
DROP INDEX mesa.notificacao_agrupada_uq;
CREATE UNIQUE INDEX notificacao_agrupada_uq ON mesa.notificacao (usuario_id, tarefa_id, tipo)
  WHERE lida_em IS NULL AND tipo IN ('comentario', 'status', 'revisao', 'devolucao');

-- "revisao" e "devolucao" não têm linha própria de preferência: o Sininho sempre recebe, o e-mail segue o de "status".
CREATE OR REPLACE FUNCTION core.preferencia_ativa(p_usuario uuid, p_tipo text, p_canal text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE WHEN p_tipo IN ('revisao', 'devolucao') AND p_canal = 'sininho' THEN true
              ELSE coalesce((SELECT p.ativo FROM core.preferencia_notificacao p
                              WHERE p.usuario_id = p_usuario AND p.canal = p_canal
                                AND p.tipo = CASE WHEN p_tipo IN ('revisao', 'devolucao') THEN 'status' ELSE p_tipo END),
                            p_canal = 'sininho' AND p_tipo <> 'resumo_diario')
         END
$fn$;

-- Corpo da 0020; muda só a lista de tipos que se fundem.
CREATE OR REPLACE FUNCTION mesa.notificar(p_destinatario uuid, p_tipo text, p_tarefa uuid, p_autor uuid, p_comentario uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF p_destinatario IS NULL OR p_destinatario IS NOT DISTINCT FROM p_autor THEN RETURN; END IF;
  IF NOT mesa.usuario_ve_card(p_destinatario, p_tarefa) THEN RETURN; END IF;
  IF core.preferencia_ativa(p_destinatario, p_tipo, 'sininho') THEN
    IF p_tipo IN ('comentario', 'status', 'revisao', 'devolucao') THEN
      INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, comentario_id)
      VALUES (p_destinatario, p_tipo, p_tarefa, p_autor, p_comentario)
      ON CONFLICT (usuario_id, tarefa_id, tipo)
        WHERE lida_em IS NULL AND tipo IN ('comentario', 'status', 'revisao', 'devolucao')
      DO UPDATE SET contagem = least(mesa.notificacao.contagem + 1, 999),
                    autor_id = EXCLUDED.autor_id,
                    comentario_id = EXCLUDED.comentario_id,
                    atualizada_em = clock_timestamp();
    ELSE
      INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, comentario_id)
      VALUES (p_destinatario, p_tipo, p_tarefa, p_autor, p_comentario);
    END IF;
    PERFORM mesa.notificacao_podar(p_destinatario);
  END IF;
  PERFORM mesa.saida_enfileirar(
    p_destinatario, p_tipo, p_tarefa,
    'evt:' || p_tipo || ':' || p_tarefa || ':' || p_destinatario || ':' || coalesce(p_comentario::text, txid_current()::text),
    coalesce((SELECT t.prioridade = 'urgente' FROM mesa.tarefa t WHERE t.id = p_tarefa), false));
END
$fn$;

-- O aviso que deixou de valer: lido no Sininho e tirado da fila de e-mail (o que um worker já reservou, fica).
CREATE FUNCTION mesa.aviso_dispensar(p_tarefa uuid, p_tipo text, p_manter uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  UPDATE mesa.notificacao n SET lida_em = clock_timestamp()
   WHERE n.tarefa_id = p_tarefa AND n.tipo = p_tipo AND n.lida_em IS NULL AND NOT (n.usuario_id = ANY (p_manter));
  UPDATE mesa.saida_externa s SET estado = 'descartado', motivo = 'substituido', concluido_em = app.agora()
   WHERE s.tarefa_id = p_tarefa AND s.tipo = p_tipo AND s.estado = 'pendente' AND s.reserva IS NULL
     AND NOT (s.usuario_id = ANY (p_manter));
END
$fn$;
REVOKE ALL ON FUNCTION mesa.aviso_dispensar(uuid, text, uuid[]) FROM PUBLIC;

-- Corpo da 0018 mais a revisão e a devolução. Quem recebe o aviso específico não recebe também o de "status".
CREATE OR REPLACE FUNCTION mesa.tarefa_notificar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_atribuido uuid;
  v_devolvido uuid;
  v_revisores uuid[] := '{}';
  v_ja_avisados uuid[] := '{}';
  v_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM mesa.seguir_auto(NEW.id, NEW.criado_por, 'criador');
    IF NEW.responsavel_id IS NOT NULL THEN v_atribuido := NEW.responsavel_id; END IF;
  ELSIF NEW.responsavel_id IS NOT NULL AND NEW.responsavel_id IS DISTINCT FROM OLD.responsavel_id THEN
    v_atribuido := NEW.responsavel_id;
  END IF;

  IF v_atribuido IS NOT NULL THEN
    PERFORM mesa.seguir_auto(NEW.id, v_atribuido, 'responsavel');
    PERFORM mesa.notificar(v_atribuido, 'atribuicao', NEW.id, v_ator, NULL);
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Entrou em revisão, ou o revisor (ou a área) mudou com o card já em revisão: aí só quem é novo é avisado.
    IF NEW.status = 'em_revisao'
       AND (OLD.status <> 'em_revisao' OR NEW.revisor_id IS DISTINCT FROM OLD.revisor_id
            OR NEW.area_id <> OLD.area_id) THEN
      IF OLD.status = 'em_revisao' THEN
        v_ja_avisados := ARRAY(SELECT r FROM mesa.revisores_do_card(OLD.area_id, OLD.revisor_id) AS r);
      END IF;
      v_revisores := ARRAY(SELECT r FROM mesa.revisores_do_card(NEW.area_id, NEW.revisor_id) AS r ORDER BY r);
      PERFORM mesa.aviso_dispensar(NEW.id, 'revisao', v_revisores);
      PERFORM mesa.aviso_dispensar(NEW.id, 'devolucao', '{}');
      FOREACH v_id IN ARRAY v_revisores LOOP
        IF NOT (v_id = ANY (v_ja_avisados)) THEN
          PERFORM mesa.notificar(v_id, 'revisao', NEW.id, v_ator, NULL);  -- o próprio autor é ignorado lá
        END IF;
      END LOOP;
    ELSIF OLD.status = 'em_revisao' AND NEW.status <> 'em_revisao' THEN
      PERFORM mesa.aviso_dispensar(NEW.id, 'revisao', '{}');
      IF NEW.status IN ('backlog', 'a_fazer', 'em_andamento') AND NEW.responsavel_id IS DISTINCT FROM v_ator THEN
        v_devolvido := NEW.responsavel_id;
        PERFORM mesa.notificar(v_devolvido, 'devolucao', NEW.id, v_ator, NULL);
      END IF;
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status THEN
      FOR v_id IN
        SELECT o.usuario_id FROM mesa.observador o
         WHERE o.tarefa_id = NEW.id AND o.seguindo
           AND o.usuario_id IS DISTINCT FROM v_ator
           AND o.usuario_id IS DISTINCT FROM v_atribuido  -- já recebeu a atribuição neste mesmo UPDATE
           AND o.usuario_id IS DISTINCT FROM v_devolvido
           AND NOT (o.usuario_id = ANY (v_revisores))
         ORDER BY o.usuario_id
      LOOP
        PERFORM mesa.notificar(v_id, 'status', NEW.id, v_ator, NULL);
      END LOOP;
    END IF;
  END IF;
  RETURN NULL;
END
$fn$;

-- Auditoria da edição (corpo da 0021) com o revisor: só ids.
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
    IF NEW.revisor_id IS DISTINCT FROM OLD.revisor_id THEN v_campos := array_append(v_campos, 'revisor_id'); END IF;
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
      IF NEW.revisor_id IS DISTINCT FROM OLD.revisor_id THEN
        v_detalhe := v_detalhe || jsonb_build_object('revisor', jsonb_build_object(
          'de', OLD.revisor_id, 'para', NEW.revisor_id));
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

-- Corpo da 0020 mais o descarte do aviso vencido: um item já reservado (ou em nova tentativa) escapa de
-- mesa.aviso_dispensar, então o estado do card é conferido de novo na hora de enviar.
CREATE OR REPLACE FUNCTION mesa.saida_preparar(p_id uuid, p_token uuid)
RETURNS TABLE (r_tipo text, r_email text, r_tarefa uuid, r_vencendo_hoje integer, r_atrasados integer,
               r_prazos_externos integer, r_nao_lidas integer, r_links text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_agora timestamptz := app.agora();
  s mesa.saida_externa%ROWTYPE;
  v_ativo boolean; v_email text; v_status text;
  v_motivo text; v_ate timestamptz; v_resumo record;
BEGIN
  SELECT x.* INTO s FROM mesa.saida_externa x
   WHERE x.id = p_id AND x.reserva = p_token AND x.estado = 'pendente' AND x.reservado_ate >= v_agora
   FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT u.ativo, u.email INTO v_ativo, v_email FROM core.usuario u WHERE u.id = s.usuario_id;
  IF v_ativo IS NOT TRUE THEN
    v_motivo := 'inativo';
  ELSIF NOT core.preferencia_ativa(s.usuario_id, s.tipo, 'email') THEN
    v_motivo := 'preferencia_desligada';
  ELSIF s.tipo <> 'resumo_diario' THEN
    SELECT t.status INTO v_status FROM mesa.tarefa t WHERE t.id = s.tarefa_id;
    IF v_status IS NULL OR NOT mesa.usuario_ve_card(s.usuario_id, s.tarefa_id) THEN
      v_motivo := 'sem_acesso';
    ELSIF (s.tipo = 'revisao' AND v_status <> 'em_revisao')
          OR (s.tipo = 'devolucao' AND v_status IN ('em_revisao', 'concluido', 'cancelado')) THEN
      v_motivo := 'substituido';  -- o aviso venceu enquanto esperava (nova tentativa, silêncio)
    ELSIF v_status IN ('concluido', 'cancelado') THEN
      v_motivo := 'card_encerrado';
    END IF;
  ELSE
    SELECT * INTO v_resumo FROM mesa.resumo_do_dia(s.usuario_id);
    IF v_resumo.vencendo_hoje + v_resumo.atrasados + v_resumo.prazos_externos + v_resumo.nao_lidas = 0 THEN
      v_motivo := 'vazio';  -- nunca sai resumo vazio
    END IF;
  END IF;

  IF v_motivo IS NOT NULL THEN
    UPDATE mesa.saida_externa SET estado = 'descartado', motivo = v_motivo, concluido_em = v_agora,
           reserva = NULL, reservado_ate = NULL WHERE id = s.id;
    PERFORM auditoria.registrar('saida.descartar', 'mesa.saida_externa', s.id::text,
      jsonb_build_object('saida_id', s.id, 'tipo', s.tipo, 'motivo', v_motivo, 'papel_banco', session_user));
    RETURN;
  END IF;

  -- O silêncio de novo: a pessoa pode ter mudado a faixa depois que o item entrou na fila. Adia (e devolve a tentativa).
  v_ate := core.silencio_ate(s.usuario_id, v_agora, s.urgente);
  IF v_ate > v_agora THEN
    UPDATE mesa.saida_externa SET disponivel_em = v_ate, reserva = NULL, reservado_ate = NULL,
           tentativas = greatest(tentativas - 1, 0) WHERE id = s.id;
    RETURN;
  END IF;

  IF s.tipo = 'resumo_diario' THEN
    RETURN QUERY SELECT s.tipo, v_email, NULL::uuid, v_resumo.vencendo_hoje, v_resumo.atrasados,
                        v_resumo.prazos_externos, v_resumo.nao_lidas, v_resumo.links;
  ELSE
    RETURN QUERY SELECT s.tipo, v_email, s.tarefa_id, NULL::integer, NULL::integer, NULL::integer, NULL::integer,
                        NULL::text[];
  END IF;
END
$fn$;
