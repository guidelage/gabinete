-- 0041 (PR #62): Agenda e compromissos da equipe, Mural oficial com confirmação de leitura, conexão Google Calendar/Meet
-- (tokens cifrados), preferências do Meu Perfil e backup operacional da unidade.
--
-- A) AGENDA. equipe.compromisso e equipe.compromisso_participante, FORCE ROW LEVEL SECURITY.
--    Visibilidade (uma só fonte, equipe.compromisso_visivel): escopo 'equipe' = todo membro ativo; escopo 'pessoal' = só
--    quem criou e quem foi convidado (nem chefia nem deputado leem o compromisso pessoal alheio).
--    ESCRITA só pelas funções SECURITY DEFINER abaixo (o app_api tem só SELECT nas tabelas): criar, editar e cancelar
--    são de quem criou, da chefia e do deputado; cada convidado responde só por si (equipe.compromisso_responder). O
--    convite cai no sininho (mesa.notificacao ganha 'convite_agenda', só ponteiro: nunca título nem texto).
--    link_meet e google_event_id só entram por equipe.compromisso_definir_meet (a API depois de falar com o Google).
--
-- B) MURAL OFICIAL. equipe.mural_aviso e equipe.mural_leitura (ciência do comunicado). Leitura: membro ativo, e aviso
--    direcionado a uma área só para a própria área, chefia, deputado e quem escreveu. Publicar, fixar, editar e arquivar:
--    chefia, deputado e COORDENADOR da área do aviso (aviso para todos, sem área, é só de chefia e deputado).
--    Não confundir com o "mural" de bate-papo de equipe.mensagem (0033), que segue como está.
--
-- C) PERFIL. core.perfil (a tabela que a própria pessoa edita, 0017) ganha telefone_pessoal, assinatura_mensagem,
--    aviso_whatsapp_urgente (só PREFERÊNCIA gravada: nada é enviado por WhatsApp, ADR 0010) e animacoes_ativas.
--    core.usuario continua sem escrita pelo app_api.
--
-- D) GOOGLE. core.integracao_google: uma linha por pessoa, tokens OAuth2 SÓ cifrados (envelope do ADR 0005: DEK por
--    linha, AES-256-GCM por campo com AAD, DEK embrulhada em RSA-OAEP-256). A RLS devolve só a própria linha.
--
-- E) BACKUP. equipe.backup_unidade(): só chefia e deputado; JSON de configuração e dado operacional não sensível, sem
--    token, chave, hash nem dado pessoal; grava UM evento de auditoria com as contagens.

-- ---------------------------------------------------------------------------------------------------------------------
-- C) Perfil
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE core.perfil
  ADD COLUMN telefone_pessoal text,
  ADD COLUMN assinatura_mensagem text,
  ADD COLUMN aviso_whatsapp_urgente boolean NOT NULL DEFAULT false,
  ADD COLUMN animacoes_ativas boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT perfil_telefone_valido CHECK (
    telefone_pessoal IS NULL OR (telefone_pessoal ~ '^(\+|\()?[0-9][0-9 ()-]{6,18}[0-9]$')),
  ADD CONSTRAINT perfil_assinatura_valida CHECK (
    assinatura_mensagem IS NULL OR (
      char_length(assinatura_mensagem) BETWEEN 1 AND 120
      AND assinatura_mensagem = btrim(assinatura_mensagem)
      AND assinatura_mensagem !~ '[\x01-\x1F\x7F]'));
COMMENT ON COLUMN core.perfil.telefone_pessoal IS
  'Telefone que a própria pessoa informa (opcional). Não vai para log, auditoria nem notificação.';
COMMENT ON COLUMN core.perfil.aviso_whatsapp_urgente IS
  'Preferência registrada. O sistema NÃO envia WhatsApp na Onda 0 (ADR 0010): a chave só vale depois do aval jurídico e da Meta.';
GRANT INSERT (telefone_pessoal, assinatura_mensagem, aviso_whatsapp_urgente, animacoes_ativas) ON core.perfil TO app_api;
GRANT UPDATE (telefone_pessoal, assinatura_mensagem, aviso_whatsapp_urgente, animacoes_ativas) ON core.perfil TO app_api;

-- Mesmo gatilho da 0037, mais o evento das preferências (só ids e NOMES de campo, nunca telefone nem assinatura).
CREATE OR REPLACE FUNCTION core.auditar_perfil() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_nome_antes text; v_chave_antes uuid; v_tema_antes text; v_paleta_antes text; v_campos text[] := '{}';
  v_chamado_antes text; v_dados text[] := '{}';
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_nome_antes := OLD.nome_exibicao;
    v_chave_antes := OLD.avatar_chave;
    v_tema_antes := OLD.tema_preferido;
    v_paleta_antes := OLD.paleta_preferida;
    v_chamado_antes := OLD.chamado_como;
    IF NEW.handle IS DISTINCT FROM OLD.handle AND OLD.handle IS NOT NULL THEN
      PERFORM auditoria.registrar('perfil.handle_alterar', 'core.perfil', NEW.usuario_id::text,
        jsonb_build_object('usuario_id', NEW.usuario_id, 'versao', NEW.handle_versao));
    END IF;
    IF NEW.telefone_pessoal IS DISTINCT FROM OLD.telefone_pessoal THEN
      v_dados := array_append(v_dados, 'contato');
    END IF;
    IF NEW.assinatura_mensagem IS DISTINCT FROM OLD.assinatura_mensagem THEN
      v_dados := array_append(v_dados, 'assinatura');
    END IF;
    IF NEW.aviso_whatsapp_urgente IS DISTINCT FROM OLD.aviso_whatsapp_urgente THEN
      v_dados := array_append(v_dados, 'aviso_urgente');
    END IF;
    IF NEW.animacoes_ativas IS DISTINCT FROM OLD.animacoes_ativas THEN
      v_dados := array_append(v_dados, 'animacoes');
    END IF;
  END IF;
  IF NEW.nome_exibicao IS DISTINCT FROM v_nome_antes THEN
    PERFORM auditoria.registrar('perfil.nome_alterar', 'core.perfil', NEW.usuario_id::text,
      jsonb_build_object('usuario_id', NEW.usuario_id,
                         'operacao', CASE WHEN NEW.nome_exibicao IS NULL THEN 'limpar' ELSE 'definir' END));
  END IF;
  IF NEW.chamado_como IS DISTINCT FROM v_chamado_antes THEN
    PERFORM auditoria.registrar('perfil.chamado_como_alterar', 'core.perfil', NEW.usuario_id::text,
      jsonb_build_object('usuario_id', NEW.usuario_id,
                         'operacao', CASE WHEN NEW.chamado_como IS NULL THEN 'limpar' ELSE 'definir' END));
  END IF;
  IF NEW.avatar_chave IS DISTINCT FROM v_chave_antes THEN
    PERFORM auditoria.registrar(
      CASE WHEN NEW.avatar_chave IS NULL THEN 'perfil.avatar_remover' ELSE 'perfil.avatar_trocar' END,
      'core.perfil', NEW.usuario_id::text,
      jsonb_build_object('usuario_id', NEW.usuario_id, 'versao', NEW.avatar_versao));
  END IF;
  IF NEW.tema_preferido IS DISTINCT FROM v_tema_antes THEN
    v_campos := array_append(v_campos, 'tema');
  END IF;
  IF NEW.paleta_preferida IS DISTINCT FROM v_paleta_antes THEN
    v_campos := array_append(v_campos, 'paleta');
  END IF;
  IF cardinality(v_campos) > 0 THEN
    PERFORM auditoria.registrar('perfil.aparencia_alterar', 'core.perfil', NEW.usuario_id::text,
      jsonb_build_object('usuario_id', NEW.usuario_id, 'campos', to_jsonb(v_campos)));
  END IF;
  IF cardinality(v_dados) > 0 THEN
    PERFORM auditoria.registrar('perfil.dados_alterar', 'core.perfil', NEW.usuario_id::text,
      jsonb_build_object('usuario_id', NEW.usuario_id, 'campos', to_jsonb(v_dados)));
  END IF;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION core.auditar_perfil() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Agenda: tabelas
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE equipe.compromisso (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo        text NOT NULL,
  descricao     text,
  categoria     text NOT NULL,
  escopo        text NOT NULL,
  area_id       uuid REFERENCES core.area (id),
  inicio_em     timestamptz NOT NULL,
  fim_em        timestamptz NOT NULL,
  dia_inteiro   boolean NOT NULL DEFAULT false,
  local_texto   text,
  link_meet     text,
  google_event_id text,
  criado_por    uuid NOT NULL REFERENCES core.usuario (id),
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT compromisso_titulo_valido CHECK (
    length(btrim(titulo)) BETWEEN 1 AND 200 AND titulo !~ '[\x01-\x1F\x7F]'),
  CONSTRAINT compromisso_descricao_valida CHECK (
    descricao IS NULL OR (length(descricao) <= 2000 AND descricao !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]')),
  CONSTRAINT compromisso_categoria_valida CHECK (
    categoria IN ('reuniao', 'treinamento', 'plantao', 'folga', 'externo', 'outro')),
  CONSTRAINT compromisso_escopo_valido CHECK (escopo IN ('pessoal', 'equipe')),
  CONSTRAINT compromisso_area_so_na_equipe CHECK (area_id IS NULL OR escopo = 'equipe'),
  CONSTRAINT compromisso_periodo_valido CHECK (fim_em > inicio_em),
  CONSTRAINT compromisso_duracao_max CHECK (fim_em - inicio_em <= interval '31 days'),
  CONSTRAINT compromisso_local_valido CHECK (
    local_texto IS NULL OR (length(local_texto) BETWEEN 1 AND 200 AND local_texto !~ '[\x01-\x1F\x7F]')),
  CONSTRAINT compromisso_link_meet_https CHECK (
    link_meet IS NULL OR (link_meet ~ '^https://[^[:space:]]+$' AND length(link_meet) <= 500)),
  CONSTRAINT compromisso_google_event_valido CHECK (
    google_event_id IS NULL OR (length(google_event_id) BETWEEN 1 AND 1024 AND google_event_id !~ '[[:space:]]'))
);
CREATE INDEX compromisso_periodo_idx ON equipe.compromisso (inicio_em, fim_em);
CREATE INDEX compromisso_criador_idx ON equipe.compromisso (criado_por, inicio_em);
COMMENT ON TABLE equipe.compromisso IS
  'Agenda da equipe. Compromisso pessoal só aparece para quem criou e para os convidados. Escrita só pelas funções equipe.compromisso_*.';

CREATE TABLE equipe.compromisso_participante (
  compromisso_id uuid NOT NULL REFERENCES equipe.compromisso (id) ON DELETE CASCADE,
  usuario_id     uuid NOT NULL REFERENCES core.usuario (id),
  resposta       text NOT NULL DEFAULT 'pendente',
  respondido_em  timestamptz,
  PRIMARY KEY (compromisso_id, usuario_id),
  CONSTRAINT participante_resposta_valida CHECK (resposta IN ('pendente', 'confirmado', 'recusado')),
  CONSTRAINT participante_resposta_coerente CHECK ((resposta = 'pendente') = (respondido_em IS NULL))
);
CREATE INDEX compromisso_participante_usuario_idx ON equipe.compromisso_participante (usuario_id);

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Agenda: visibilidade (uma só fonte) e RLS
-- ---------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION equipe.compromisso_visivel(p_id uuid, p_escopo text, p_criado_por uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(app.usuario_atual())
     AND (p_escopo = 'equipe'
          OR p_criado_por = app.usuario_atual()
          OR EXISTS (SELECT 1 FROM equipe.compromisso_participante p
                      WHERE p.compromisso_id = p_id AND p.usuario_id = app.usuario_atual()))
$fn$;
REVOKE ALL ON FUNCTION equipe.compromisso_visivel(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.compromisso_visivel(uuid, text, uuid) TO app_api;

CREATE FUNCTION equipe.compromisso_visivel_id(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce((SELECT equipe.compromisso_visivel(c.id, c.escopo, c.criado_por)
                     FROM equipe.compromisso c WHERE c.id = p_id), false)
$fn$;
REVOKE ALL ON FUNCTION equipe.compromisso_visivel_id(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.compromisso_visivel_id(uuid) TO app_api;

ALTER TABLE equipe.compromisso ENABLE ROW LEVEL SECURITY;
ALTER TABLE equipe.compromisso FORCE ROW LEVEL SECURITY;
ALTER TABLE equipe.compromisso_participante ENABLE ROW LEVEL SECURITY;
ALTER TABLE equipe.compromisso_participante FORCE ROW LEVEL SECURITY;
CREATE POLICY compromisso_ler ON equipe.compromisso FOR SELECT TO app_api
  USING (equipe.compromisso_visivel(id, escopo, criado_por));
CREATE POLICY participante_ler ON equipe.compromisso_participante FOR SELECT TO app_api
  USING (equipe.compromisso_visivel_id(compromisso_id));
-- O dono (migrator, seeds e as funções SECURITY DEFINER) precisa de política própria porque as tabelas são FORCE.
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY compromisso_dono ON equipe.compromisso TO %I USING (true) WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY participante_dono ON equipe.compromisso_participante TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON equipe.compromisso, equipe.compromisso_participante FROM PUBLIC;
GRANT SELECT ON equipe.compromisso, equipe.compromisso_participante TO app_api;  -- escrita só pelas funções

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Sininho: convite de agenda (só ponteiro)
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE mesa.notificacao
  ADD COLUMN compromisso_id uuid REFERENCES equipe.compromisso (id) ON DELETE CASCADE;
ALTER TABLE mesa.notificacao DROP CONSTRAINT notificacao_tipo_check;
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_tipo_check
  CHECK (tipo IN ('atribuicao', 'mencao', 'comentario', 'status', 'sla_atencao', 'sla_estourado',
                  'mensagem', 'mencao_mural', 'convite_agenda'));
ALTER TABLE mesa.notificacao DROP CONSTRAINT notificacao_origem_coerente;
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_origem_coerente CHECK (
  CASE WHEN tipo IN ('mensagem', 'mencao_mural')
         THEN tarefa_id IS NULL AND mensagem_id IS NOT NULL AND autor_id IS NOT NULL AND comentario_id IS NULL
              AND compromisso_id IS NULL
       WHEN tipo = 'convite_agenda'
         THEN tarefa_id IS NULL AND mensagem_id IS NULL AND comentario_id IS NULL
              AND compromisso_id IS NOT NULL AND autor_id IS NOT NULL
       ELSE tarefa_id IS NOT NULL AND mensagem_id IS NULL AND compromisso_id IS NULL
  END);
CREATE INDEX notificacao_compromisso_idx ON mesa.notificacao (compromisso_id) WHERE compromisso_id IS NOT NULL;
COMMENT ON COLUMN mesa.notificacao.compromisso_id IS
  'Âncora do convite de agenda (tipo convite_agenda). Só o id: nunca título nem horário gravados na notificação.';

DROP POLICY notificacao_ler ON mesa.notificacao;
CREATE POLICY notificacao_ler ON mesa.notificacao FOR SELECT TO app_api USING (
  usuario_id = app.usuario_atual()
  AND ((tarefa_id IS NOT NULL AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = notificacao.tarefa_id))
       OR (mensagem_id IS NOT NULL AND EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = notificacao.mensagem_id))
       OR (compromisso_id IS NOT NULL AND equipe.compromisso_visivel_id(compromisso_id))));
DROP POLICY notificacao_marcar_lida ON mesa.notificacao;
CREATE POLICY notificacao_marcar_lida ON mesa.notificacao FOR UPDATE TO app_api
  USING (usuario_id = app.usuario_atual()
         AND ((tarefa_id IS NOT NULL AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = notificacao.tarefa_id))
              OR (mensagem_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = notificacao.mensagem_id))
              OR (compromisso_id IS NOT NULL AND equipe.compromisso_visivel_id(compromisso_id))))
  WITH CHECK (usuario_id = app.usuario_atual());

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Agenda: funções (únicas que escrevem)
-- ---------------------------------------------------------------------------------------------------------------------
-- Valida e normaliza a lista de convidados: ativos, sem a conta de serviço, sem quem cria, sem repetição, até 50.
CREATE FUNCTION equipe._compromisso_convidados(p_autor uuid, p_convidados uuid[]) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_lista uuid[]; v_ok integer;
BEGIN
  SELECT coalesce(array_agg(DISTINCT x), '{}') INTO v_lista
    FROM unnest(coalesce(p_convidados, '{}')) x WHERE x IS NOT NULL AND x <> p_autor;
  IF cardinality(v_lista) > 50 THEN
    RAISE EXCEPTION 'Convidados demais' USING ERRCODE = 'check_violation', CONSTRAINT = 'compromisso_participante_invalido';
  END IF;
  SELECT count(*) INTO v_ok FROM core.usuario u
   WHERE u.id = ANY (v_lista) AND u.ativo AND NOT equipe.gestao_conta_de_servico(u.email);
  IF v_ok <> cardinality(v_lista) THEN
    RAISE EXCEPTION 'Convidado inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'compromisso_participante_invalido';
  END IF;
  RETURN v_lista;
END
$fn$;
REVOKE ALL ON FUNCTION equipe._compromisso_convidados(uuid, uuid[]) FROM PUBLIC;

CREATE FUNCTION equipe._compromisso_exigir_area(p_area uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF p_area IS NOT NULL AND NOT EXISTS (SELECT 1 FROM core.area a WHERE a.id = p_area AND a.ativa) THEN
    RAISE EXCEPTION 'Área inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'compromisso_area_invalida';
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION equipe._compromisso_exigir_area(uuid) FROM PUBLIC;

CREATE FUNCTION equipe._compromisso_convidar(p_id uuid, p_autor uuid, p_usuario uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, compromisso_id)
  VALUES (p_usuario, 'convite_agenda', NULL, p_autor, p_id);
  PERFORM mesa.notificacao_podar(p_usuario);
END
$fn$;
REVOKE ALL ON FUNCTION equipe._compromisso_convidar(uuid, uuid, uuid) FROM PUBLIC;

CREATE FUNCTION equipe.compromisso_criar(
  p_titulo text, p_descricao text, p_categoria text, p_escopo text, p_area uuid,
  p_inicio timestamptz, p_fim timestamptz, p_dia_inteiro boolean, p_local text, p_convidados uuid[])
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_lista uuid[];
  v_id uuid;
  v_u uuid;
BEGIN
  PERFORM equipe.exigir_observador();
  PERFORM equipe._compromisso_exigir_area(p_area);
  v_lista := equipe._compromisso_convidados(v_ator, p_convidados);
  INSERT INTO equipe.compromisso (titulo, descricao, categoria, escopo, area_id, inicio_em, fim_em, dia_inteiro,
                                  local_texto, criado_por)
  VALUES (p_titulo, p_descricao, p_categoria, p_escopo, p_area, p_inicio, p_fim, coalesce(p_dia_inteiro, false),
          p_local, v_ator)
  RETURNING id INTO v_id;
  FOREACH v_u IN ARRAY v_lista LOOP
    INSERT INTO equipe.compromisso_participante (compromisso_id, usuario_id) VALUES (v_id, v_u);
    PERFORM equipe._compromisso_convidar(v_id, v_ator, v_u);
  END LOOP;
  PERFORM auditoria.registrar('agenda.compromisso_criar', 'equipe.compromisso', v_id::text,
    jsonb_build_object('compromisso_id', v_id, 'escopo', p_escopo, 'categoria', p_categoria,
                       'convidados', cardinality(v_lista)));
  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.compromisso_criar(text, text, text, text, uuid, timestamptz, timestamptz, boolean, text, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.compromisso_criar(text, text, text, text, uuid, timestamptz, timestamptz, boolean, text, uuid[]) TO app_api;

-- Quem pode editar e cancelar: quem criou, a chefia e o deputado. Quem não vê o compromisso recebe o mesmo 404 de um
-- compromisso que não existe (sem oráculo); quem vê e não pode recebe 42501 (403).
CREATE FUNCTION equipe._compromisso_exigir_edicao(p_id uuid) RETURNS equipe.compromisso
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_c equipe.compromisso%ROWTYPE;
BEGIN
  PERFORM equipe.exigir_observador();
  SELECT * INTO v_c FROM equipe.compromisso c WHERE c.id = p_id;
  IF NOT FOUND OR NOT equipe.compromisso_visivel(v_c.id, v_c.escopo, v_c.criado_por) THEN
    RAISE EXCEPTION 'Compromisso não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_c.criado_por <> app.usuario_atual() AND NOT (app.tem_papel('chefia') OR app.tem_papel('deputado')) THEN
    RAISE EXCEPTION 'Só quem criou, a chefia e o deputado alteram o compromisso' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_c;
END
$fn$;
REVOKE ALL ON FUNCTION equipe._compromisso_exigir_edicao(uuid) FROM PUBLIC;

-- Pode editar? (para a tela habilitar o botão). Não levanta erro.
CREATE FUNCTION equipe.compromisso_pode_editar(p_criado_por uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(app.usuario_atual())
     AND (p_criado_por = app.usuario_atual() OR app.tem_papel('chefia') OR app.tem_papel('deputado'))
$fn$;
REVOKE ALL ON FUNCTION equipe.compromisso_pode_editar(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.compromisso_pode_editar(uuid) TO app_api;

-- Edita o compromisso e SINCRONIZA os convidados: quem sai é removido, quem entra é convidado (e notificado). Se o
-- período mudar, as respostas voltam a "pendente" e todos os convidados são avisados de novo.
CREATE FUNCTION equipe.compromisso_editar(
  p_id uuid, p_titulo text, p_descricao text, p_categoria text, p_escopo text, p_area uuid,
  p_inicio timestamptz, p_fim timestamptz, p_dia_inteiro boolean, p_local text, p_convidados uuid[])
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_c equipe.compromisso%ROWTYPE;
  v_lista uuid[];
  v_u uuid;
  v_periodo_mudou boolean;
BEGIN
  v_c := equipe._compromisso_exigir_edicao(p_id);
  PERFORM equipe._compromisso_exigir_area(p_area);
  -- O convidado só é validado em quem criou: a chefia que edita não vira "autor" do convite alheio.
  v_lista := equipe._compromisso_convidados(v_c.criado_por, p_convidados);
  v_periodo_mudou := p_inicio IS DISTINCT FROM v_c.inicio_em OR p_fim IS DISTINCT FROM v_c.fim_em;
  UPDATE equipe.compromisso
     SET titulo = p_titulo, descricao = p_descricao, categoria = p_categoria, escopo = p_escopo, area_id = p_area,
         inicio_em = p_inicio, fim_em = p_fim, dia_inteiro = coalesce(p_dia_inteiro, false), local_texto = p_local,
         atualizado_em = now()
   WHERE id = p_id;
  DELETE FROM equipe.compromisso_participante WHERE compromisso_id = p_id AND usuario_id <> ALL (v_lista);
  FOREACH v_u IN ARRAY v_lista LOOP
    IF NOT EXISTS (SELECT 1 FROM equipe.compromisso_participante WHERE compromisso_id = p_id AND usuario_id = v_u) THEN
      INSERT INTO equipe.compromisso_participante (compromisso_id, usuario_id) VALUES (p_id, v_u);
      PERFORM equipe._compromisso_convidar(p_id, v_ator, v_u);
    ELSIF v_periodo_mudou THEN
      UPDATE equipe.compromisso_participante SET resposta = 'pendente', respondido_em = NULL
       WHERE compromisso_id = p_id AND usuario_id = v_u;
      PERFORM equipe._compromisso_convidar(p_id, v_ator, v_u);
    END IF;
  END LOOP;
  PERFORM auditoria.registrar('agenda.compromisso_editar', 'equipe.compromisso', p_id::text,
    jsonb_build_object('compromisso_id', p_id, 'escopo', p_escopo, 'categoria', p_categoria,
                       'convidados', cardinality(v_lista), 'periodo_mudou', v_periodo_mudou));
END
$fn$;
REVOKE ALL ON FUNCTION equipe.compromisso_editar(uuid, text, text, text, text, uuid, timestamptz, timestamptz, boolean, text, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.compromisso_editar(uuid, text, text, text, text, uuid, timestamptz, timestamptz, boolean, text, uuid[]) TO app_api;

CREATE FUNCTION equipe.compromisso_cancelar(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_c equipe.compromisso%ROWTYPE;
BEGIN
  v_c := equipe._compromisso_exigir_edicao(p_id);
  DELETE FROM equipe.compromisso WHERE id = p_id;  -- participantes e convites saem em cascata
  PERFORM auditoria.registrar('agenda.compromisso_cancelar', 'equipe.compromisso', p_id::text,
    jsonb_build_object('compromisso_id', p_id, 'escopo', v_c.escopo, 'categoria', v_c.categoria));
END
$fn$;
REVOKE ALL ON FUNCTION equipe.compromisso_cancelar(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.compromisso_cancelar(uuid) TO app_api;

CREATE FUNCTION equipe.compromisso_responder(p_id uuid, p_resposta text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM equipe.exigir_observador();
  IF p_resposta IS NULL OR p_resposta NOT IN ('confirmado', 'recusado') THEN
    RAISE EXCEPTION 'Resposta inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'participante_resposta_valida';
  END IF;
  UPDATE equipe.compromisso_participante
     SET resposta = p_resposta, respondido_em = now()
   WHERE compromisso_id = p_id AND usuario_id = app.usuario_atual();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Convite não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar('agenda.compromisso_responder', 'equipe.compromisso', p_id::text,
    jsonb_build_object('compromisso_id', p_id, 'resposta', p_resposta));
END
$fn$;
REVOKE ALL ON FUNCTION equipe.compromisso_responder(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.compromisso_responder(uuid, text) TO app_api;

-- Só quem criou grava o link do Meet e o id do evento (a API chama depois de falar com o Google).
CREATE FUNCTION equipe.compromisso_definir_meet(p_id uuid, p_link text, p_evento text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_c equipe.compromisso%ROWTYPE;
BEGIN
  v_c := equipe._compromisso_exigir_edicao(p_id);
  IF v_c.criado_por <> app.usuario_atual() THEN
    RAISE EXCEPTION 'O Meet é da conta Google de quem criou' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE equipe.compromisso SET link_meet = p_link, google_event_id = p_evento, atualizado_em = now() WHERE id = p_id;
  PERFORM auditoria.registrar('agenda.meet_gerar', 'equipe.compromisso', p_id::text,
    jsonb_build_object('compromisso_id', p_id, 'com_link', p_link IS NOT NULL));
END
$fn$;
REVOKE ALL ON FUNCTION equipe.compromisso_definir_meet(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.compromisso_definir_meet(uuid, text, text) TO app_api;

-- Pessoas que podem ser convidadas (ativas, sem a conta de serviço, sem e-mail).
CREATE FUNCTION equipe.agenda_pessoas()
RETURNS TABLE (id uuid, nome text, handle text, avatar_versao integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM equipe.exigir_observador();
  RETURN QUERY
  SELECT p.id, p.nome, p.handle, p.avatar_versao
    FROM core.pessoa p JOIN core.usuario u ON u.id = p.id
   WHERE u.ativo AND NOT equipe.gestao_conta_de_servico(u.email)
   ORDER BY lower(p.nome), p.id;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.agenda_pessoas() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.agenda_pessoas() TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- B) Mural oficial
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE equipe.mural_aviso (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo        text NOT NULL,
  conteudo      text NOT NULL,
  categoria     text NOT NULL DEFAULT 'geral',
  fixado        boolean NOT NULL DEFAULT false,
  area_id       uuid REFERENCES core.area (id),
  criado_por    uuid NOT NULL REFERENCES core.usuario (id),
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  arquivado_em  timestamptz,
  CONSTRAINT mural_titulo_valido CHECK (length(btrim(titulo)) BETWEEN 1 AND 160 AND titulo !~ '[\x01-\x1F\x7F]'),
  CONSTRAINT mural_conteudo_valido CHECK (
    length(btrim(conteudo)) BETWEEN 1 AND 4000 AND conteudo !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'),
  CONSTRAINT mural_categoria_valida CHECK (categoria IN ('comunicado', 'escala', 'plenario', 'urgente', 'geral'))
);
CREATE INDEX mural_aviso_ordem_idx ON equipe.mural_aviso (fixado DESC, criado_em DESC, id DESC) WHERE arquivado_em IS NULL;
COMMENT ON TABLE equipe.mural_aviso IS
  'Mural oficial do gabinete (comunicados). O texto é conteúdo interno: nunca vai para log, auditoria, e-mail ou notificação.';

CREATE TABLE equipe.mural_leitura (
  aviso_id   uuid NOT NULL REFERENCES equipe.mural_aviso (id) ON DELETE CASCADE,
  usuario_id uuid NOT NULL REFERENCES core.usuario (id),
  lido_em    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (aviso_id, usuario_id)
);

CREATE FUNCTION equipe.mural_visivel(p_area uuid, p_criado_por uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(app.usuario_atual())
     AND (p_area IS NULL
          OR p_criado_por = app.usuario_atual()
          OR app.tem_papel('chefia') OR app.tem_papel('deputado')
          OR EXISTS (SELECT 1 FROM core.membro_area m
                      WHERE m.usuario_id = app.usuario_atual() AND m.area_id = p_area AND m.ativo))
$fn$;
REVOKE ALL ON FUNCTION equipe.mural_visivel(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.mural_visivel(uuid, uuid) TO app_api;

CREATE FUNCTION equipe.mural_visivel_id(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce((SELECT equipe.mural_visivel(a.area_id, a.criado_por) FROM equipe.mural_aviso a WHERE a.id = p_id), false)
$fn$;
REVOKE ALL ON FUNCTION equipe.mural_visivel_id(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.mural_visivel_id(uuid) TO app_api;

-- Quem publica, fixa, edita e arquiva num aviso daquela área (NULL = para todos): chefia, deputado e o coordenador da área.
CREATE FUNCTION equipe.mural_pode_gerir(p_area uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT equipe.usuario_ativo(app.usuario_atual())
     AND (app.tem_papel('chefia') OR app.tem_papel('deputado') OR (p_area IS NOT NULL AND app.coordena_area(p_area)))
$fn$;
REVOKE ALL ON FUNCTION equipe.mural_pode_gerir(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.mural_pode_gerir(uuid) TO app_api;

ALTER TABLE equipe.mural_aviso ENABLE ROW LEVEL SECURITY;
ALTER TABLE equipe.mural_aviso FORCE ROW LEVEL SECURITY;
ALTER TABLE equipe.mural_leitura ENABLE ROW LEVEL SECURITY;
ALTER TABLE equipe.mural_leitura FORCE ROW LEVEL SECURITY;
CREATE POLICY mural_aviso_ler ON equipe.mural_aviso FOR SELECT TO app_api
  USING (equipe.mural_visivel(area_id, criado_por));
CREATE POLICY mural_leitura_ler ON equipe.mural_leitura FOR SELECT TO app_api
  USING (equipe.mural_visivel_id(aviso_id));
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY mural_aviso_dono ON equipe.mural_aviso TO %I USING (true) WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY mural_leitura_dono ON equipe.mural_leitura TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON equipe.mural_aviso, equipe.mural_leitura FROM PUBLIC;
GRANT SELECT ON equipe.mural_aviso, equipe.mural_leitura TO app_api;  -- escrita só pelas funções

CREATE FUNCTION equipe.mural_publicar(p_titulo text, p_conteudo text, p_categoria text, p_fixado boolean, p_area uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_id uuid;
BEGIN
  PERFORM equipe.exigir_observador();
  IF NOT equipe.mural_pode_gerir(p_area) THEN
    RAISE EXCEPTION 'Só a chefia, o deputado e o coordenador da área publicam no mural' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM equipe._compromisso_exigir_area(p_area);
  INSERT INTO equipe.mural_aviso (titulo, conteudo, categoria, fixado, area_id, criado_por)
  VALUES (p_titulo, p_conteudo, coalesce(p_categoria, 'geral'), coalesce(p_fixado, false), p_area, app.usuario_atual())
  RETURNING id INTO v_id;
  PERFORM auditoria.registrar('mural.aviso_publicar', 'equipe.mural_aviso', v_id::text,
    jsonb_build_object('aviso_id', v_id, 'categoria', coalesce(p_categoria, 'geral'), 'fixado', coalesce(p_fixado, false),
                       'direcionado', p_area IS NOT NULL));
  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.mural_publicar(text, text, text, boolean, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.mural_publicar(text, text, text, boolean, uuid) TO app_api;

-- NULL = não muda. p_arquivar true arquiva, false desarquiva. A área do aviso não muda.
CREATE FUNCTION equipe.mural_editar(
  p_id uuid, p_titulo text, p_conteudo text, p_categoria text, p_fixado boolean, p_arquivar boolean)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_a equipe.mural_aviso%ROWTYPE; v_campos text[] := '{}';
BEGIN
  PERFORM equipe.exigir_observador();
  SELECT * INTO v_a FROM equipe.mural_aviso a WHERE a.id = p_id;
  IF NOT FOUND OR NOT equipe.mural_visivel(v_a.area_id, v_a.criado_por) THEN
    RAISE EXCEPTION 'Aviso não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT equipe.mural_pode_gerir(v_a.area_id) THEN
    RAISE EXCEPTION 'Só a chefia, o deputado e o coordenador da área alteram o mural' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_titulo IS NOT NULL THEN v_campos := array_append(v_campos, 'titulo'); END IF;
  IF p_conteudo IS NOT NULL THEN v_campos := array_append(v_campos, 'conteudo'); END IF;
  IF p_categoria IS NOT NULL THEN v_campos := array_append(v_campos, 'categoria'); END IF;
  IF p_fixado IS NOT NULL THEN v_campos := array_append(v_campos, 'fixado'); END IF;
  IF p_arquivar IS NOT NULL THEN v_campos := array_append(v_campos, 'arquivo'); END IF;
  UPDATE equipe.mural_aviso
     SET titulo = coalesce(p_titulo, titulo), conteudo = coalesce(p_conteudo, conteudo),
         categoria = coalesce(p_categoria, categoria), fixado = coalesce(p_fixado, fixado),
         arquivado_em = CASE WHEN p_arquivar IS NULL THEN arquivado_em WHEN p_arquivar THEN coalesce(arquivado_em, now())
                             ELSE NULL END,
         atualizado_em = now()
   WHERE id = p_id;
  PERFORM auditoria.registrar('mural.aviso_editar', 'equipe.mural_aviso', p_id::text,
    jsonb_build_object('aviso_id', p_id, 'campos', to_jsonb(v_campos)));
END
$fn$;
REVOKE ALL ON FUNCTION equipe.mural_editar(uuid, text, text, text, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.mural_editar(uuid, text, text, text, boolean, boolean) TO app_api;

CREATE FUNCTION equipe.mural_confirmar_leitura(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_n integer;
BEGIN
  PERFORM equipe.exigir_observador();
  IF NOT equipe.mural_visivel_id(p_id) THEN
    RAISE EXCEPTION 'Aviso não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO equipe.mural_leitura (aviso_id, usuario_id) VALUES (p_id, app.usuario_atual()) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN
    PERFORM auditoria.registrar('mural.leitura_confirmar', 'equipe.mural_aviso', p_id::text,
      jsonb_build_object('aviso_id', p_id));
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.mural_confirmar_leitura(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.mural_confirmar_leitura(uuid) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- D) Conexão Google (tokens cifrados)
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE core.integracao_google (
  usuario_id             uuid PRIMARY KEY REFERENCES core.usuario (id) ON DELETE CASCADE,
  email_google           text NOT NULL,
  -- Envelope do ADR 0005: 0x01 + nonce (12) + texto cifrado + tag (16), AES-256-GCM, AAD por (usuário, coluna).
  access_token_cifrado   bytea NOT NULL,
  refresh_token_cifrado  bytea NOT NULL,
  dek_cifrada            bytea NOT NULL,
  chave_versao           smallint NOT NULL,
  expira_em              timestamptz NOT NULL,
  escopo                 text NOT NULL,
  conectado_em           timestamptz NOT NULL DEFAULT now(),
  atualizado_em          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT integracao_google_email_valido CHECK (
    length(email_google) BETWEEN 3 AND 320 AND email_google ~ '^[^[:space:]@]+@[^[:space:]@]+$'),
  CONSTRAINT integracao_google_access_cifrado CHECK (
    length(access_token_cifrado) >= 30 AND get_byte(access_token_cifrado, 0) = 1),
  CONSTRAINT integracao_google_refresh_cifrado CHECK (
    length(refresh_token_cifrado) >= 30 AND get_byte(refresh_token_cifrado, 0) = 1),
  CONSTRAINT integracao_google_dek_tamanho CHECK (length(dek_cifrada) >= 256),
  CONSTRAINT integracao_google_versao_valida CHECK (chave_versao >= 1),
  CONSTRAINT integracao_google_escopo_valido CHECK (length(escopo) BETWEEN 1 AND 1000 AND escopo !~ '[\x01-\x1F\x7F]')
);
COMMENT ON TABLE core.integracao_google IS
  'Conexão Google Calendar de cada pessoa. Tokens SÓ cifrados (ADR 0005); a API nunca os devolve. Só a própria linha é visível.';

CREATE FUNCTION core.integracao_google_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  NEW.atualizado_em := now();
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION core.integracao_google_antes() FROM PUBLIC;
CREATE TRIGGER integracao_google_antes_atualizar BEFORE UPDATE ON core.integracao_google
  FOR EACH ROW EXECUTE FUNCTION core.integracao_google_antes();

-- Auditoria: só o id da pessoa (nunca e-mail, token ou escopo). Conectar e desconectar; a renovação do access token não
-- é evento (só mudou access_token_cifrado e expira_em).
CREATE FUNCTION core.auditar_integracao_google() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM auditoria.registrar('integracao.google_desconectar', 'core.integracao_google', OLD.usuario_id::text,
      jsonb_build_object('usuario_id', OLD.usuario_id));
  ELSIF TG_OP = 'INSERT' OR NEW.refresh_token_cifrado IS DISTINCT FROM OLD.refresh_token_cifrado THEN
    PERFORM auditoria.registrar('integracao.google_conectar', 'core.integracao_google', NEW.usuario_id::text,
      jsonb_build_object('usuario_id', NEW.usuario_id));
  END IF;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION core.auditar_integracao_google() FROM PUBLIC;
CREATE TRIGGER integracao_google_auditar AFTER INSERT OR UPDATE OR DELETE ON core.integracao_google
  FOR EACH ROW EXECUTE FUNCTION core.auditar_integracao_google();

ALTER TABLE core.integracao_google ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.integracao_google FORCE ROW LEVEL SECURITY;
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY integracao_google_dono ON core.integracao_google TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
CREATE POLICY integracao_google_ler ON core.integracao_google FOR SELECT TO app_api
  USING (usuario_id = app.usuario_atual());
CREATE POLICY integracao_google_inserir ON core.integracao_google FOR INSERT TO app_api
  WITH CHECK (usuario_id = app.usuario_atual());
CREATE POLICY integracao_google_atualizar ON core.integracao_google FOR UPDATE TO app_api
  USING (usuario_id = app.usuario_atual()) WITH CHECK (usuario_id = app.usuario_atual());
CREATE POLICY integracao_google_apagar ON core.integracao_google FOR DELETE TO app_api
  USING (usuario_id = app.usuario_atual());
REVOKE ALL ON core.integracao_google FROM PUBLIC;
GRANT SELECT, DELETE ON core.integracao_google TO app_api;
GRANT INSERT (usuario_id, email_google, access_token_cifrado, refresh_token_cifrado, dek_cifrada, chave_versao,
              expira_em, escopo) ON core.integracao_google TO app_api;
GRANT UPDATE (email_google, access_token_cifrado, refresh_token_cifrado, dek_cifrada, chave_versao, expira_em, escopo)
  ON core.integracao_google TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- E) Backup operacional da unidade
-- ---------------------------------------------------------------------------------------------------------------------
-- Só chefia e deputado (o banco decide). Entra: áreas, etiquetas, avisos do mural, compromissos de ESCOPO EQUIPE (sem
-- convidados, sem link de Meet, sem id do Google) e pautas do radar. Fica de fora, de propósito: token e conta Google,
-- chave, hash, sessão, e-mail e telefone de qualquer pessoa, compromisso pessoal, o que é de cidadão (crm.*, atendimento.*)
-- e o texto de cards e mensagens. Uma linha na auditoria, com as contagens.
CREATE FUNCTION equipe.backup_unidade() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_areas jsonb; v_etiquetas jsonb; v_mural jsonb; v_agenda jsonb; v_pautas jsonb;
BEGIN
  PERFORM equipe.gestao_exigir();
  SELECT coalesce(jsonb_agg(jsonb_build_object('codigo', a.codigo, 'nome', a.nome, 'ativa', a.ativa) ORDER BY a.codigo), '[]')
    INTO v_areas FROM core.area a;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'nome', e.nome, 'cor', e.cor, 'ativa', e.ativa, 'area', ar.codigo) ORDER BY ar.codigo NULLS FIRST, e.nome), '[]')
    INTO v_etiquetas FROM mesa.etiqueta e LEFT JOIN core.area ar ON ar.id = e.area_id;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'titulo', m.titulo, 'conteudo', m.conteudo, 'categoria', m.categoria, 'fixado', m.fixado,
           'area', ar.codigo, 'criado_em', m.criado_em, 'arquivado_em', m.arquivado_em) ORDER BY m.criado_em, m.id), '[]')
    INTO v_mural FROM equipe.mural_aviso m LEFT JOIN core.area ar ON ar.id = m.area_id;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'titulo', c.titulo, 'descricao', c.descricao, 'categoria', c.categoria, 'area', ar.codigo,
           'inicio_em', c.inicio_em, 'fim_em', c.fim_em, 'dia_inteiro', c.dia_inteiro, 'local', c.local_texto)
           ORDER BY c.inicio_em, c.id), '[]')
    INTO v_agenda FROM equipe.compromisso c LEFT JOIN core.area ar ON ar.id = c.area_id WHERE c.escopo = 'equipe';
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'titulo', p.titulo, 'resumo', p.resumo, 'fonte', p.fonte_nome, 'url', p.fonte_url,
           'publicado_em', p.publicado_em, 'categoria', p.categoria, 'status', p.status,
           'relevancia', p.relevancia_score, 'palavras_chave', to_jsonb(p.palavras_chave)) ORDER BY p.captado_em, p.id), '[]')
    INTO v_pautas FROM social.pauta_radar p;
  PERFORM auditoria.registrar('perfil.backup_exportar', 'equipe.backup_unidade', NULL,
    jsonb_build_object('areas', jsonb_array_length(v_areas), 'etiquetas', jsonb_array_length(v_etiquetas),
                       'mural', jsonb_array_length(v_mural), 'agenda', jsonb_array_length(v_agenda),
                       'pautas', jsonb_array_length(v_pautas)));
  RETURN jsonb_build_object(
    'formato', 'gabinete-backup-unidade', 'versao_formato', 1, 'migration', '0041', 'gerado_em', now(),
    'excluido', jsonb_build_array('tokens e contas Google', 'chaves e hashes', 'sessões',
                                  'e-mail e telefone de pessoas', 'compromissos pessoais', 'dados de cidadãos (crm, atendimento)',
                                  'texto de cards, comentários e mensagens'),
    'areas', v_areas, 'etiquetas', v_etiquetas, 'mural', v_mural, 'agenda', v_agenda, 'pautas_radar', v_pautas);
END
$fn$;
REVOKE ALL ON FUNCTION equipe.backup_unidade() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.backup_unidade() TO app_api;
