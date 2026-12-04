-- 0020_preferencias_e_saida_externa: preferências de notificação, horário de silêncio, outbox de saída externa e resumo
-- matinal (ADR 0010). Primeiro canal de saída da equipe: e-mail. Sem WhatsApp, sem dado de cidadão.
--
-- 1. core.preferencia_notificacao (usuario_id, tipo, canal, ativo): o que cada pessoa quer receber, por tipo de aviso e por
--    canal. Só guarda o que a pessoa ESCOLHEU; sem linha vale o padrão: sininho ligado, e-mail desligado até o opt-in
--    (core.preferencia_ativa). O resumo diário é um "tipo" só de e-mail. RLS estrita: cada pessoa lê e grava só a própria.
-- 2. core.preferencia_silencio: faixa de silêncio (padrão 20:00 a 07:00, avaliada em America/Sao_Paulo, aceita faixa que
--    cruza a meia-noite; início = fim é "sem silêncio"), "furar se urgente" (padrão desligado) e o resumo (07:30, só em dias
--    úteis do calendário oficial da 0011). O silêncio vale para a SAÍDA EXTERNA (e-mail): o sininho é passivo e não incomoda.
-- 3. mesa.saida_externa: o outbox. Uma linha por mensagem a enviar, com `chave_idempotencia` UNIQUE (a mesma chave nunca vira
--    duas mensagens), reserva concorrente com FOR UPDATE SKIP LOCKED + lease, backoff exponencial, teto de 5 tentativas
--    (item que derruba o worker várias vezes vira `falhou` em vez de travar a fila para sempre) e estados finais enviado,
--    descartado e falhou. A linha só tem ids, o tipo e carimbos: NUNCA título, texto de comentário, e-mail nem dado de
--    cidadão. O endereço é lido de core.usuario.email NA HORA do envio, e o resumo é montado na hora do envio.
-- 4. Revalidação na hora do envio (mesa.saida_preparar): usuário ainda ativo, preferência ainda ligada, card ainda aberto e
--    ainda visível a quem vai receber (mesa.usuario_ve_card), silêncio de novo (a preferência pode ter mudado). Qualquer
--    falha descarta SEM enviar; o silêncio adia.
-- 5. mesa.resumo_do_dia(usuario): contagens (vencendo hoje, atrasados, prazos externos próximos, não lidas) e até 10 links
--    `#/mesa/card/<uuid>` dos cards que a pessoa É responsável e VÊ. Nunca título, descrição, área nem texto livre. Interna:
--    ninguém a executa direto, só mesa.saida_preparar.
-- 6. O app_notificador (worker) ganha quatro funções SECURITY DEFINER (reservar, preparar, concluir e enfileirar o resumo)
--    e continua SEM SELECT em tabela da aplicação. A auditoria é gravada de dentro delas (saida.enviar, saida.descartar,
--    saida.falhar, só com ids e o motivo); ele não tem EXECUTE em auditoria.registrar().
-- 7. mesa.notificar e mesa.notificar_sla (0018, 0019) passam a respeitar a preferência de SININHO e a alimentar o outbox
--    quando a de E-MAIL está ligada. A chave de idempotência do e-mail de SLA é
--    sla:{card}:{relógio}:{nível}:{vencimento}:{destinatário}:email; a dos demais, evt:{tipo}:{card}:{destinatário}:{comentário
--    ou transação}. O e-mail de "atenção" ainda pendente é substituído pelo de "estourado" (mesmo relógio).
-- 8. Retenção (mesa.retencao_manter): pendente há mais de 2 dias expira; enviado e descartado saem com 30 dias, falhou com 90.
--
-- Namespaces de pg_advisory_xact_lock(int, int) do projeto: 7005 = worker (segundo inteiro 1 = alertas, 2 = retenção,
-- 3 = enfileirar o resumo); só try-lock, nunca espera.

-- 1. Preferências -----------------------------------------------------------------------------------------------------
CREATE TABLE core.preferencia_notificacao (
  usuario_id    uuid NOT NULL REFERENCES core.usuario (id),
  tipo          text NOT NULL CHECK (tipo IN ('atribuicao', 'mencao', 'comentario', 'status', 'sla_atencao', 'sla_estourado',
                                              'resumo_diario')),
  canal         text NOT NULL CHECK (canal IN ('sininho', 'email')),
  ativo         boolean NOT NULL,
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (usuario_id, tipo, canal),
  -- O resumo diário só existe por e-mail: o sininho já é a lista viva.
  CONSTRAINT preferencia_resumo_so_email CHECK (tipo <> 'resumo_diario' OR canal = 'email')
);
COMMENT ON TABLE core.preferencia_notificacao IS
  'O que cada pessoa escolheu receber, por tipo e canal. Sem linha vale o padrão (sininho ligado, e-mail desligado).';

CREATE TABLE core.preferencia_silencio (
  usuario_id           uuid PRIMARY KEY REFERENCES core.usuario (id),
  -- Horário de relógio de São Paulo, em minutos cheios. inicio = fim significa "sem silêncio".
  inicio               time NOT NULL CHECK (extract(second FROM inicio) = 0),
  fim                  time NOT NULL CHECK (extract(second FROM fim) = 0),
  furar_se_urgente     boolean NOT NULL,
  resumo_hora          time NOT NULL CHECK (extract(second FROM resumo_hora) = 0),
  resumo_so_dias_uteis boolean NOT NULL,
  atualizado_em        timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE core.preferencia_silencio IS
  'Faixa de silêncio da saída externa e horário do resumo. Sem linha vale o padrão (20:00-07:00, resumo 07:30 em dia útil).';

CREATE FUNCTION core.preferencia_atualizada() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  NEW.atualizado_em := clock_timestamp();
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION core.preferencia_atualizada() FROM PUBLIC;
CREATE TRIGGER preferencia_notificacao_atualizada BEFORE INSERT OR UPDATE ON core.preferencia_notificacao
  FOR EACH ROW EXECUTE FUNCTION core.preferencia_atualizada();
CREATE TRIGGER preferencia_silencio_atualizada BEFORE INSERT OR UPDATE ON core.preferencia_silencio
  FOR EACH ROW EXECUTE FUNCTION core.preferencia_atualizada();

-- RLS estrita: cada pessoa só alcança a própria linha. Sem DELETE (desligar é UPDATE) e nenhum acesso para os demais papéis.
ALTER TABLE core.preferencia_notificacao ENABLE ROW LEVEL SECURITY;
CREATE POLICY preferencia_notificacao_ler ON core.preferencia_notificacao FOR SELECT TO app_api
  USING (usuario_id = app.usuario_atual());
CREATE POLICY preferencia_notificacao_inserir ON core.preferencia_notificacao FOR INSERT TO app_api
  WITH CHECK (usuario_id = app.usuario_atual());
CREATE POLICY preferencia_notificacao_atualizar ON core.preferencia_notificacao FOR UPDATE TO app_api
  USING (usuario_id = app.usuario_atual()) WITH CHECK (usuario_id = app.usuario_atual());
REVOKE ALL ON core.preferencia_notificacao FROM PUBLIC;
GRANT SELECT ON core.preferencia_notificacao TO app_api;
GRANT INSERT (usuario_id, tipo, canal, ativo) ON core.preferencia_notificacao TO app_api;
GRANT UPDATE (ativo) ON core.preferencia_notificacao TO app_api;

ALTER TABLE core.preferencia_silencio ENABLE ROW LEVEL SECURITY;
CREATE POLICY preferencia_silencio_ler ON core.preferencia_silencio FOR SELECT TO app_api
  USING (usuario_id = app.usuario_atual());
CREATE POLICY preferencia_silencio_inserir ON core.preferencia_silencio FOR INSERT TO app_api
  WITH CHECK (usuario_id = app.usuario_atual());
CREATE POLICY preferencia_silencio_atualizar ON core.preferencia_silencio FOR UPDATE TO app_api
  USING (usuario_id = app.usuario_atual()) WITH CHECK (usuario_id = app.usuario_atual());
REVOKE ALL ON core.preferencia_silencio FROM PUBLIC;
GRANT SELECT ON core.preferencia_silencio TO app_api;
GRANT INSERT (usuario_id, inicio, fim, furar_se_urgente, resumo_hora, resumo_so_dias_uteis) ON core.preferencia_silencio
  TO app_api;
GRANT UPDATE (inicio, fim, furar_se_urgente, resumo_hora, resumo_so_dias_uteis) ON core.preferencia_silencio TO app_api;

-- A preferência valendo agora (com o padrão para o que a pessoa nunca escolheu). Interna: sem EXECUTE para ninguém.
CREATE FUNCTION core.preferencia_ativa(p_usuario uuid, p_tipo text, p_canal text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce((SELECT p.ativo FROM core.preferencia_notificacao p
                    WHERE p.usuario_id = p_usuario AND p.tipo = p_tipo AND p.canal = p_canal),
                  p_canal = 'sininho' AND p_tipo <> 'resumo_diario')
$fn$;
REVOKE ALL ON FUNCTION core.preferencia_ativa(uuid, text, text) FROM PUBLIC;

-- O silêncio e o resumo valendo agora, com os padrões escritos num lugar só. Interna.
CREATE FUNCTION core.silencio_efetivo(p_usuario uuid)
RETURNS TABLE (inicio time, fim time, furar_se_urgente boolean, resumo_hora time, resumo_so_dias_uteis boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce(s.inicio, time '20:00'), coalesce(s.fim, time '07:00'), coalesce(s.furar_se_urgente, false),
         coalesce(s.resumo_hora, time '07:30'), coalesce(s.resumo_so_dias_uteis, true)
    FROM (SELECT 1) x
    LEFT JOIN core.preferencia_silencio s ON s.usuario_id = p_usuario
$fn$;
REVOKE ALL ON FUNCTION core.silencio_efetivo(uuid) FROM PUBLIC;

-- Quando a mensagem pode sair: o próprio instante, ou o FIM da faixa de silêncio em que ele cai (fuso de São Paulo, faixa
-- que cruza a meia-noite incluída). Urgente fura o silêncio só se a pessoa pediu. Interna.
CREATE FUNCTION core.silencio_ate(p_usuario uuid, p_instante timestamptz, p_urgente boolean DEFAULT false)
RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE s record; v_local timestamp; v_hora time; v_dia date; v_fim timestamp;
BEGIN
  SELECT * INTO s FROM core.silencio_efetivo(p_usuario);
  IF (p_urgente AND s.furar_se_urgente) OR s.inicio = s.fim THEN RETURN p_instante; END IF;
  v_local := p_instante AT TIME ZONE 'America/Sao_Paulo';
  v_hora := v_local::time;
  v_dia := v_local::date;
  IF s.inicio < s.fim THEN                       -- faixa no mesmo dia (ex.: 12:00 a 14:00)
    IF v_hora >= s.inicio AND v_hora < s.fim THEN v_fim := v_dia + s.fim; ELSE RETURN p_instante; END IF;
  ELSIF v_hora >= s.inicio THEN                  -- cruza a meia-noite, já depois do início: acaba amanhã
    v_fim := (v_dia + 1) + s.fim;
  ELSIF v_hora < s.fim THEN                      -- cruza a meia-noite, já depois da meia-noite: acaba hoje
    v_fim := v_dia + s.fim;
  ELSE
    RETURN p_instante;
  END IF;
  RETURN v_fim AT TIME ZONE 'America/Sao_Paulo';
END
$fn$;
REVOKE ALL ON FUNCTION core.silencio_ate(uuid, timestamptz, boolean) FROM PUBLIC;

-- O que a tela mostra: a matriz inteira (com os padrões) e o silêncio, SÓ da pessoa da sessão.
CREATE FUNCTION core.preferencias_do_usuario() RETURNS TABLE (tipo text, canal text, ativo boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT c.tipo, c.canal, core.preferencia_ativa(app.usuario_atual(), c.tipo, c.canal)
    FROM (VALUES ('atribuicao', 'sininho'), ('atribuicao', 'email'), ('mencao', 'sininho'), ('mencao', 'email'),
                 ('comentario', 'sininho'), ('comentario', 'email'), ('status', 'sininho'), ('status', 'email'),
                 ('sla_atencao', 'sininho'), ('sla_atencao', 'email'), ('sla_estourado', 'sininho'),
                 ('sla_estourado', 'email'), ('resumo_diario', 'email')) AS c (tipo, canal)
   WHERE app.usuario_atual() IS NOT NULL
$fn$;
REVOKE ALL ON FUNCTION core.preferencias_do_usuario() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.preferencias_do_usuario() TO app_api;

CREATE FUNCTION core.silencio_do_usuario()
RETURNS TABLE (inicio time, fim time, furar_se_urgente boolean, resumo_hora time, resumo_so_dias_uteis boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT e.* FROM core.silencio_efetivo(app.usuario_atual()) e WHERE app.usuario_atual() IS NOT NULL
$fn$;
REVOKE ALL ON FUNCTION core.silencio_do_usuario() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.silencio_do_usuario() TO app_api;

-- Grava a matriz e o silêncio da pessoa da sessão e audita UMA vez, só com o id. SECURITY INVOKER: a RLS e os GRANTs por
-- coluna valem (a pessoa não escolhe de quem é a linha). `p_matriz` é uma lista de {tipo, canal, ativo}; tipo, canal e
-- combinação inválidos caem nos CHECKs.
CREATE FUNCTION core.preferencias_salvar(p_matriz jsonb, p_inicio time, p_fim time, p_furar_se_urgente boolean,
                                         p_resumo_hora time, p_resumo_so_dias_uteis boolean)
RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_usuario uuid := app.usuario_atual();
BEGIN
  IF v_usuario IS NULL THEN
    RAISE EXCEPTION 'Sem usuário na sessão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_matriz) IS DISTINCT FROM 'array' OR jsonb_array_length(p_matriz) > 20 THEN
    RAISE EXCEPTION 'Matriz de preferências inválida' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'preferencia_matriz_invalida';
  END IF;
  INSERT INTO core.preferencia_notificacao (usuario_id, tipo, canal, ativo)
  SELECT v_usuario, m.tipo, m.canal, m.ativo
    FROM jsonb_to_recordset(p_matriz) AS m (tipo text, canal text, ativo boolean)
  ON CONFLICT (usuario_id, tipo, canal) DO UPDATE SET ativo = EXCLUDED.ativo;
  INSERT INTO core.preferencia_silencio (usuario_id, inicio, fim, furar_se_urgente, resumo_hora, resumo_so_dias_uteis)
  VALUES (v_usuario, p_inicio, p_fim, p_furar_se_urgente, p_resumo_hora, p_resumo_so_dias_uteis)
  ON CONFLICT (usuario_id) DO UPDATE
     SET inicio = EXCLUDED.inicio, fim = EXCLUDED.fim, furar_se_urgente = EXCLUDED.furar_se_urgente,
         resumo_hora = EXCLUDED.resumo_hora, resumo_so_dias_uteis = EXCLUDED.resumo_so_dias_uteis;
  PERFORM auditoria.registrar('perfil.preferencias_alterar', 'core.preferencia_notificacao', v_usuario::text,
    jsonb_build_object('usuario_id', v_usuario));
END
$fn$;
REVOKE ALL ON FUNCTION core.preferencias_salvar(jsonb, time, time, boolean, time, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.preferencias_salvar(jsonb, time, time, boolean, time, boolean) TO app_api;

-- 2. Outbox ------------------------------------------------------------------------------------------------------------
CREATE TABLE mesa.saida_externa (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chave_idempotencia   text NOT NULL UNIQUE CHECK (char_length(chave_idempotencia) BETWEEN 8 AND 200),
  canal                text NOT NULL CHECK (canal = 'email'),
  tipo                 text NOT NULL CHECK (tipo IN ('atribuicao', 'mencao', 'comentario', 'status', 'sla_atencao',
                                                     'sla_estourado', 'resumo_diario')),
  usuario_id           uuid NOT NULL REFERENCES core.usuario (id),
  tarefa_id            uuid REFERENCES mesa.tarefa (id),
  urgente              boolean NOT NULL DEFAULT false,
  estado               text NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente', 'enviado', 'descartado', 'falhou')),
  motivo               text CHECK (motivo IN ('vazio', 'inativo', 'sem_acesso', 'card_encerrado', 'preferencia_desligada',
                                              'expirado', 'substituido', 'tentativas_esgotadas')),
  -- A partir de quando pode sair (fim do silêncio) e a partir de quando tenta de novo (backoff). Sempre no relógio do banco
  -- (app.agora), o mesmo do SLA.
  disponivel_em        timestamptz NOT NULL,
  proxima_tentativa_em timestamptz NOT NULL,
  tentativas           smallint NOT NULL DEFAULT 0 CHECK (tentativas BETWEEN 0 AND 10),
  -- Reserva (lease): quem a tem é o único que prepara e conclui. Vence sozinha: worker morto não trava o item.
  reserva              uuid,
  reservado_ate        timestamptz,
  criado_em            timestamptz NOT NULL,
  concluido_em         timestamptz,
  CONSTRAINT saida_tarefa_coerente CHECK ((tipo = 'resumo_diario') = (tarefa_id IS NULL)),
  CONSTRAINT saida_estado_coerente CHECK (
    (estado = 'pendente' AND concluido_em IS NULL AND motivo IS NULL)
    OR (estado = 'enviado' AND concluido_em IS NOT NULL AND motivo IS NULL AND reserva IS NULL)
    OR (estado IN ('descartado', 'falhou') AND concluido_em IS NOT NULL AND motivo IS NOT NULL AND reserva IS NULL)),
  CONSTRAINT saida_reserva_coerente CHECK ((reserva IS NULL) = (reservado_ate IS NULL))
);
CREATE INDEX saida_pendente_idx ON mesa.saida_externa (disponivel_em, id) WHERE estado = 'pendente';
CREATE INDEX saida_usuario_pendente_idx ON mesa.saida_externa (usuario_id) WHERE estado = 'pendente';
CREATE INDEX saida_concluida_idx ON mesa.saida_externa (concluido_em) WHERE estado <> 'pendente';
COMMENT ON TABLE mesa.saida_externa IS
  'Outbox de e-mail da equipe: só ids, tipo e carimbos. Nunca título, texto, e-mail nem dado de cidadão. Sem GRANT: só funções DEFINER.';
-- Sem política e sem GRANT para ninguém: só o dono (as funções DEFINER abaixo) alcança, como o livro de alertas (0019).
ALTER TABLE mesa.saida_externa ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mesa.saida_externa FROM PUBLIC;

-- Teto de mensagens pendentes por pessoa: um defeito (ou abuso) que gerasse eventos em laço não vira uma caixa de entrada
-- inundada. Passou do teto, o item novo é descartado em silêncio (o sininho continua mostrando tudo).
-- Enfileira UMA mensagem. Interna.
CREATE FUNCTION mesa.saida_enfileirar(p_usuario uuid, p_tipo text, p_tarefa uuid, p_chave text, p_urgente boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_agora timestamptz := app.agora();
BEGIN
  IF p_usuario IS NULL OR NOT core.preferencia_ativa(p_usuario, p_tipo, 'email') THEN RETURN; END IF;
  IF p_tarefa IS NOT NULL AND NOT mesa.usuario_ve_card(p_usuario, p_tarefa) THEN RETURN; END IF;
  IF (SELECT count(*) FROM mesa.saida_externa s WHERE s.usuario_id = p_usuario AND s.estado = 'pendente') >= 100 THEN
    RETURN;
  END IF;
  INSERT INTO mesa.saida_externa (chave_idempotencia, canal, tipo, usuario_id, tarefa_id, urgente, disponivel_em,
                                  proxima_tentativa_em, criado_em)
  VALUES (p_chave, 'email', p_tipo, p_usuario, p_tarefa, p_urgente, core.silencio_ate(p_usuario, v_agora, p_urgente),
          v_agora, v_agora)
  ON CONFLICT (chave_idempotencia) DO NOTHING;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.saida_enfileirar(uuid, text, uuid, text, boolean) FROM PUBLIC;

-- 3. Notificar passa a respeitar o sininho e a alimentar o outbox ---------------------------------------------------------
-- (mesmas assinaturas e mesmo corpo da 0018 e da 0019; só o que está marcado é novo.)
CREATE OR REPLACE FUNCTION mesa.notificar(p_destinatario uuid, p_tipo text, p_tarefa uuid, p_autor uuid, p_comentario uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF p_destinatario IS NULL OR p_destinatario IS NOT DISTINCT FROM p_autor THEN RETURN; END IF;
  IF NOT mesa.usuario_ve_card(p_destinatario, p_tarefa) THEN RETURN; END IF;
  -- NOVO: quem desligou o sininho deste tipo não recebe a notificação (o e-mail é decidido abaixo, à parte).
  IF core.preferencia_ativa(p_destinatario, p_tipo, 'sininho') THEN
    IF p_tipo IN ('comentario', 'status') THEN
      INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, comentario_id)
      VALUES (p_destinatario, p_tipo, p_tarefa, p_autor, p_comentario)
      ON CONFLICT (usuario_id, tarefa_id, tipo) WHERE lida_em IS NULL AND tipo IN ('comentario', 'status')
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
  -- NOVO: o outbox. Só ids na chave; o card urgente fura o silêncio de quem pediu.
  PERFORM mesa.saida_enfileirar(
    p_destinatario, p_tipo, p_tarefa,
    'evt:' || p_tipo || ':' || p_tarefa || ':' || p_destinatario || ':' || coalesce(p_comentario::text, txid_current()::text),
    coalesce((SELECT t.prioridade = 'urgente' FROM mesa.tarefa t WHERE t.id = p_tarefa), false));
END
$fn$;

CREATE OR REPLACE FUNCTION mesa.notificar_sla(p_destinatario uuid, p_tipo text, p_tarefa uuid, p_relogio text, p_alerta uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_vence date;
BEGIN
  IF p_destinatario IS NULL OR NOT mesa.usuario_ve_card(p_destinatario, p_tarefa) THEN RETURN; END IF;
  -- NOVO: o sininho só se a pessoa não o desligou.
  IF core.preferencia_ativa(p_destinatario, p_tipo, 'sininho') THEN
    DELETE FROM mesa.notificacao n
     WHERE n.usuario_id = p_destinatario AND n.tarefa_id = p_tarefa AND n.relogio = p_relogio
       AND n.sla_alerta_id IS NOT NULL AND n.lida_em IS NULL;
    INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, comentario_id, relogio, sla_alerta_id)
    VALUES (p_destinatario, p_tipo, p_tarefa, NULL, NULL, p_relogio, p_alerta);
    PERFORM mesa.notificacao_podar(p_destinatario);
  END IF;
  -- NOVO: o e-mail. O de "estourado" substitui o de "atenção" ainda pendente do mesmo relógio (sem duas mensagens na
  -- mesma manhã); o que já está em mãos de um worker (reserva) fica.
  IF p_tipo = 'sla_estourado' THEN
    UPDATE mesa.saida_externa s
       SET estado = 'descartado', motivo = 'substituido', concluido_em = app.agora()
     WHERE s.usuario_id = p_destinatario AND s.tarefa_id = p_tarefa AND s.tipo = 'sla_atencao'
       AND s.estado = 'pendente' AND s.reserva IS NULL;
  END IF;
  SELECT a.vence_em INTO v_vence FROM mesa.sla_alerta a WHERE a.id = p_alerta;
  PERFORM mesa.saida_enfileirar(
    p_destinatario, p_tipo, p_tarefa,
    'sla:' || p_tarefa || ':' || p_relogio || ':' || substr(p_tipo, 5) || ':' || v_vence || ':' || p_destinatario
      || ':email',
    p_tipo = 'sla_estourado');
END
$fn$;

-- 4. Resumo do dia ----------------------------------------------------------------------------------------------------
-- Os cards que a pessoa é RESPONSÁVEL, abertos e que ela VÊ agora. Atrasado = situação de prazo `atrasado` (0015: SLA
-- estourado ou prazo vencido). Vencendo hoje = prazo interno ou vencimento do SLA hoje (SLA pausado não conta), sem repetir
-- o atrasado. Prazo externo próximo = de hoje a 7 dias. Não lidas = notificações não lidas de card que ela ainda vê. Os
-- links (até 10, atrasados primeiro) são só o fragmento `#/mesa/card/<uuid>`: nunca título, descrição, área nem texto.
CREATE FUNCTION mesa.resumo_do_dia(p_usuario uuid)
RETURNS TABLE (vencendo_hoje integer, atrasados integer, prazos_externos integer, nao_lidas integer, links text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  WITH hoje AS (SELECT core.data_local(app.agora()) AS d),
  meus AS (
    SELECT t.id,
           (mesa.situacao_prazo(t) = 'atrasado') AS atrasado,
           (mesa.situacao_prazo(t) IS DISTINCT FROM 'atrasado'
            AND (t.prazo_interno = h.d
                 OR (t.sla_vence_em = h.d AND mesa.sla_situacao(t) IS DISTINCT FROM 'pausado'))) AS vence_hoje,
           (t.prazo_externo BETWEEN h.d AND h.d + 7) AS externo,
           least(t.prazo_interno, t.prazo_externo, t.sla_vence_em) AS ordem
      FROM mesa.tarefa t CROSS JOIN hoje h
     WHERE t.responsavel_id = p_usuario AND t.status NOT IN ('concluido', 'cancelado')
       AND mesa.usuario_ve_card(p_usuario, t.id)),
  nl AS (
    SELECT n.tarefa_id AS id FROM mesa.notificacao n
     WHERE n.usuario_id = p_usuario AND n.lida_em IS NULL AND mesa.usuario_ve_card(p_usuario, n.tarefa_id)),
  escolhidos AS (
    SELECT DISTINCT ON (x.id) x.id, x.posicao, x.ordem
      FROM (SELECT m.id, 1 AS posicao, m.ordem FROM meus m WHERE m.atrasado
            UNION ALL SELECT m.id, 2, m.ordem FROM meus m WHERE m.vence_hoje
            UNION ALL SELECT m.id, 3, m.ordem FROM meus m WHERE m.externo
            UNION ALL SELECT n.id, 4, NULL::date FROM nl n) x
     ORDER BY x.id, x.posicao),
  primeiros AS (SELECT e.id, e.posicao, e.ordem FROM escolhidos e ORDER BY e.posicao, e.ordem NULLS LAST, e.id LIMIT 10)
  SELECT (SELECT count(*) FROM meus WHERE vence_hoje)::integer,
         (SELECT count(*) FROM meus WHERE atrasado)::integer,
         (SELECT count(*) FROM meus WHERE externo)::integer,
         (SELECT count(*) FROM nl)::integer,
         coalesce((SELECT array_agg('#/mesa/card/' || p.id ORDER BY p.posicao, p.ordem NULLS LAST, p.id) FROM primeiros p),
                  '{}'::text[])
$fn$;
REVOKE ALL ON FUNCTION mesa.resumo_do_dia(uuid) FROM PUBLIC;

-- Uma mensagem de resumo por pessoa e por dia local, para quem optou (o opt-in é a linha `resumo_diario`/`email` ativa).
-- Roda a cada poucos minutos: passou da hora do resumo no dia de hoje, enfileira (catch-up no mesmo dia se o worker ficou
-- fora); a chave `resumo:{pessoa}:{dia}` garante UMA vez. Dia não útil do calendário oficial: pula, para quem pediu só dias
-- úteis. O silêncio adia o envio para o fim da faixa. Vazio nunca sai (decidido na hora do envio).
CREATE FUNCTION mesa.resumo_enfileirar(p_limite integer DEFAULT 500) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_agora timestamptz := app.agora();
  v_dia date := core.data_local(app.agora());
  v_hora time := (app.agora() AT TIME ZONE 'America/Sao_Paulo')::time;
  v_n integer := 0; v_linhas integer; u record;
BEGIN
  IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'p_limite fora de 1 a 5000' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT pg_try_advisory_xact_lock(7005, 3) THEN RETURN 0; END IF;
  FOR u IN
    SELECT p.usuario_id AS id, e.resumo_hora, e.resumo_so_dias_uteis AS so_uteis
      FROM core.preferencia_notificacao p
      JOIN core.usuario c ON c.id = p.usuario_id AND c.ativo
     CROSS JOIN LATERAL core.silencio_efetivo(p.usuario_id) e
     WHERE p.tipo = 'resumo_diario' AND p.canal = 'email' AND p.ativo
     ORDER BY p.usuario_id
  LOOP
    CONTINUE WHEN v_hora < u.resumo_hora;
    CONTINUE WHEN u.so_uteis AND NOT core.eh_dia_util(v_dia);
    INSERT INTO mesa.saida_externa (chave_idempotencia, canal, tipo, usuario_id, tarefa_id, urgente, disponivel_em,
                                    proxima_tentativa_em, criado_em)
    VALUES ('resumo:' || u.id || ':' || v_dia, 'email', 'resumo_diario', u.id, NULL, false,
            core.silencio_ate(u.id, v_agora, false), v_agora, v_agora)
    ON CONFLICT (chave_idempotencia) DO NOTHING;
    GET DIAGNOSTICS v_linhas = ROW_COUNT;
    v_n := v_n + v_linhas;
    EXIT WHEN v_n >= p_limite;
  END LOOP;
  RETURN v_n;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.resumo_enfileirar(integer) FROM PUBLIC;

-- 5. O que o worker faz com o outbox ----------------------------------------------------------------------------------------
-- 5.1 Reserva um lote. Só item pendente, já liberado (fim do silêncio) e fora do backoff; FOR UPDATE SKIP LOCKED: dois
-- workers nunca pegam o mesmo item. Cada reserva soma uma tentativa (inclusive se o worker morrer depois): o item que
-- chegou a 5 tentativas sem concluir vira `falhou`, em vez de derrubar o worker para sempre (job venenoso).
CREATE FUNCTION mesa.saida_reservar(p_limite integer DEFAULT 20, p_lease_s integer DEFAULT 120)
RETURNS TABLE (saida_id uuid, token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_agora timestamptz := app.agora(); v_esgotados record;
BEGIN
  IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'p_limite fora de 1 a 100' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_lease_s IS NULL OR p_lease_s NOT BETWEEN 30 AND 900 THEN
    RAISE EXCEPTION 'p_lease_s fora de 30 a 900' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR v_esgotados IN
    SELECT s.id, s.tipo FROM mesa.saida_externa s
     WHERE s.estado = 'pendente' AND s.tentativas >= 5 AND (s.reservado_ate IS NULL OR s.reservado_ate < v_agora)
     ORDER BY s.id LIMIT p_limite FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE mesa.saida_externa SET estado = 'falhou', motivo = 'tentativas_esgotadas', concluido_em = v_agora,
           reserva = NULL, reservado_ate = NULL WHERE id = v_esgotados.id;
    PERFORM auditoria.registrar('saida.falhar', 'mesa.saida_externa', v_esgotados.id::text,
      jsonb_build_object('saida_id', v_esgotados.id, 'tipo', v_esgotados.tipo, 'motivo', 'tentativas_esgotadas',
                         'papel_banco', session_user));
  END LOOP;
  RETURN QUERY
  WITH alvo AS (
    SELECT s.id FROM mesa.saida_externa s
     WHERE s.estado = 'pendente' AND s.disponivel_em <= v_agora AND s.proxima_tentativa_em <= v_agora
       AND (s.reservado_ate IS NULL OR s.reservado_ate < v_agora)
     ORDER BY s.disponivel_em, s.id LIMIT p_limite FOR UPDATE SKIP LOCKED),
  reservado AS (
    UPDATE mesa.saida_externa s
       SET reserva = gen_random_uuid(), reservado_ate = v_agora + make_interval(secs => p_lease_s),
           tentativas = s.tentativas + 1
      FROM alvo WHERE s.id = alvo.id
    RETURNING s.id AS rid, s.reserva AS rtoken)
  SELECT r.rid, r.rtoken FROM reservado r;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.saida_reservar(integer, integer) FROM PUBLIC;

-- 5.2 Revalida e entrega o que o worker precisa para montar a mensagem, ou descarta/adia SEM devolver nada. É chamada
-- imediatamente antes de cada envio. Só quem tem a reserva (o token) alcança o item. O e-mail do destinatário sai SÓ daqui,
-- de core.usuario.email, e só enquanto o item está reservado.
CREATE FUNCTION mesa.saida_preparar(p_id uuid, p_token uuid)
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
REVOKE ALL ON FUNCTION mesa.saida_preparar(uuid, uuid) FROM PUBLIC;

-- 5.3 Conclui: enviado, ou falha com backoff (2, 4, 8, 16 minutos; no máximo 1 hora) até o teto de 5 tentativas.
CREATE FUNCTION mesa.saida_concluir(p_id uuid, p_token uuid, p_ok boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_agora timestamptz := app.agora(); s mesa.saida_externa%ROWTYPE;
BEGIN
  IF p_ok IS NULL THEN
    RAISE EXCEPTION 'p_ok obrigatório' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT x.* INTO s FROM mesa.saida_externa x
   WHERE x.id = p_id AND x.reserva = p_token AND x.estado = 'pendente' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_ok THEN
    UPDATE mesa.saida_externa SET estado = 'enviado', concluido_em = v_agora, reserva = NULL, reservado_ate = NULL
     WHERE id = s.id;
    PERFORM auditoria.registrar('saida.enviar', 'mesa.saida_externa', s.id::text,
      jsonb_build_object('saida_id', s.id, 'tipo', s.tipo, 'tentativas', s.tentativas, 'papel_banco', session_user));
  ELSIF s.tentativas >= 5 THEN
    UPDATE mesa.saida_externa SET estado = 'falhou', motivo = 'tentativas_esgotadas', concluido_em = v_agora,
           reserva = NULL, reservado_ate = NULL WHERE id = s.id;
    PERFORM auditoria.registrar('saida.falhar', 'mesa.saida_externa', s.id::text,
      jsonb_build_object('saida_id', s.id, 'tipo', s.tipo, 'motivo', 'tentativas_esgotadas', 'papel_banco', session_user));
  ELSE
    UPDATE mesa.saida_externa
       SET proxima_tentativa_em = v_agora + least(interval '1 hour', make_interval(mins => power(2, s.tentativas)::integer)),
           reserva = NULL, reservado_ate = NULL
     WHERE id = s.id;
  END IF;
  RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.saida_concluir(uuid, uuid, boolean) FROM PUBLIC;

-- 6. Retenção ganha o outbox ------------------------------------------------------------------------------------------------
-- Muda o tipo de retorno (uma coluna a mais): a função é recriada e o EXECUTE do notificador, dado de novo.
DROP FUNCTION mesa.retencao_manter(integer);
CREATE FUNCTION mesa.retencao_manter(p_limite integer DEFAULT 1000)
RETURNS TABLE (notificacoes integer, alertas integer, saidas integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_notificacoes integer := 0; v_alertas integer := 0; v_saidas integer := 0; v_n integer;
        v_agora timestamptz := app.agora();
BEGIN
  IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'p_limite fora de 1 a 10000' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT pg_try_advisory_xact_lock(7005, 2) THEN
    RETURN QUERY SELECT 0, 0, 0;
    RETURN;
  END IF;

  -- Notificações vencidas (ADR 0008): lida há mais de 30 dias, ou qualquer uma com mais de 90.
  DELETE FROM mesa.notificacao n
   WHERE n.id IN (SELECT x.id FROM mesa.notificacao x
                   WHERE x.atualizada_em < now() - interval '90 days'
                      OR (x.lida_em IS NOT NULL AND x.lida_em < now() - interval '30 days')
                   ORDER BY x.atualizada_em, x.id
                   LIMIT p_limite
                   FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_notificacoes := v_n;

  -- Teto de 200 por pessoa: o que passa das 200 mais novas (a lista é lida SEM lock; só as excedentes travam).
  DELETE FROM mesa.notificacao n
   WHERE n.id IN (SELECT x.id FROM mesa.notificacao x
                   WHERE x.id IN (SELECT r.id
                                    FROM (SELECT y.id, row_number() OVER (PARTITION BY y.usuario_id
                                                                          ORDER BY y.atualizada_em DESC, y.id DESC) AS pos
                                            FROM mesa.notificacao y) r
                                   WHERE r.pos > 200)
                   ORDER BY x.atualizada_em, x.id
                   LIMIT p_limite
                   FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_notificacoes := v_notificacoes + v_n;

  -- Livro de alertas de card encerrado há mais de 180 dias (prazo técnico). As notificações que ainda apontem para ele
  -- saem junto (ON DELETE CASCADE).
  DELETE FROM mesa.sla_alerta a
   WHERE a.id IN (SELECT s.id FROM mesa.sla_alerta s
                    JOIN mesa.tarefa t ON t.id = s.tarefa_id
                   WHERE t.status IN ('concluido', 'cancelado') AND t.atualizado_em < now() - interval '180 days'
                   ORDER BY s.gerado_em, s.id
                   LIMIT p_limite
                   FOR UPDATE OF s SKIP LOCKED);
  GET DIAGNOSTICS v_alertas = ROW_COUNT;

  -- NOVO. Saída externa pendente há mais de 2 dias expira (um aviso de dois dias atrás não serve mais, e é o que acontece
  -- quando o envio está desligado): vira `descartado` e sai com os demais depois dos 30 dias.
  UPDATE mesa.saida_externa s SET estado = 'descartado', motivo = 'expirado', concluido_em = v_agora,
         reserva = NULL, reservado_ate = NULL
   WHERE s.id IN (SELECT x.id FROM mesa.saida_externa x
                   WHERE x.estado = 'pendente' AND x.criado_em < v_agora - interval '2 days'
                     AND (x.reservado_ate IS NULL OR x.reservado_ate < v_agora)
                   ORDER BY x.criado_em, x.id LIMIT p_limite FOR UPDATE SKIP LOCKED);
  -- Enviado e descartado saem com 30 dias; falhou, com 90 (ficam mais tempo para quem investiga).
  DELETE FROM mesa.saida_externa s
   WHERE s.id IN (SELECT x.id FROM mesa.saida_externa x
                   WHERE (x.estado IN ('enviado', 'descartado') AND x.concluido_em < v_agora - interval '30 days')
                      OR (x.estado = 'falhou' AND x.concluido_em < v_agora - interval '90 days')
                   ORDER BY x.concluido_em, x.id LIMIT p_limite FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_saidas = ROW_COUNT;

  RETURN QUERY SELECT v_notificacoes, v_alertas, v_saidas;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.retencao_manter(integer) FROM PUBLIC;

-- 7. O que o notificador pode -----------------------------------------------------------------------------------------------
-- Continua sem SELECT em tabela da aplicação: só funções SECURITY DEFINER (as duas da 0019 e as quatro novas).
GRANT EXECUTE ON FUNCTION mesa.retencao_manter(integer), mesa.saida_reservar(integer, integer),
  mesa.saida_preparar(uuid, uuid), mesa.saida_concluir(uuid, uuid, boolean), mesa.resumo_enfileirar(integer)
  TO app_notificador;
