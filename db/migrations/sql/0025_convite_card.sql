-- 0025_convite_card: colaboração cruzada segura por convite explícito em card interno (PR #44, ADR 0013).
--
-- Princípios:
-- 1. Convite explícito por pessoa (`mesa.convite_card`): só para cards `interno`, concedido e revogado apenas por quem
--    escreve na área dona do card. Sem UPDATE: concede-se com INSERT e revoga-se com DELETE.
-- 2. Bloqueio absoluto para `restrito`, na escrita (RLS + gatilho BEFORE INSERT, inclusive para o dono das tabelas) e na
--    leitura (`tarefa_ler` e `mesa.usuario_ve_card` só consultam `mesa.convite_card` dentro de `confidencialidade =
--    'interno'`). Se um card interno com convites virar `restrito`, o acesso dos convidados cessa NA HORA (no card, nas
--    subtabelas, na Minha fila, no sininho e no outbox de e-mail) sem apagar as linhas (ADR 0008, decisão 7).
-- 3. Menção (`@handle`) NUNCA concede acesso: `comentario_sanear_mencoes` continua cortando quem não passa em
--    `mesa.usuario_ve_card`, que segue SEM EXECUTE para `app_api` (sem oráculo).
-- 4. Permissão do convidado: lê e comenta (e passa a seguir automaticamente por `mesa.seguir_auto` com origem `convite`,
--    sem reativar quem já silenciou), mas NÃO escreve no card nem em suas subtabelas de escrita, não convida terceiros e
--    não vê os demais convidados (`convite_card_ler` expõe apenas a própria linha ao convidado, usando os auxiliares
--    SECURITY DEFINER existentes para quebrar qualquer ciclo de RLS com `mesa.tarefa`).
-- 5. Teto de 20 convites por card sob `pg_advisory_xact_lock` e auditoria `tarefa.convidar` / `tarefa.revogar_convite`
--    só com UUIDs (sem nome, @handle ou e-mail). Zero acesso para `app_worker`, `app_notificador`, `app_intake` e
--    `app_auditor`.
--
-- Namespaces de pg_advisory_xact_lock(int, int) do projeto (o primeiro inteiro):
--   7001  mesa: WIP por responsável (0007)
--   7002  mesa: teto de links por card (0014)
--   7003  mesa: tetos de etiquetas e de anexos por card (0015, 0016)
--   7004  mesa: teto de observadores por card (0018)
--   7005  mesa: rodadas periódicas do worker (0019, 0020)
--   7006  mesa: tetos e reordenação de checklists por card (0021)
--   7007  mesa: teto de convites por card (segundo inteiro: hashtext(tarefa_id::text))

-- 1. Tabela de convites -----------------------------------------------------------------------------------------------
CREATE TABLE mesa.convite_card (
  tarefa_id     uuid NOT NULL REFERENCES mesa.tarefa (id),
  usuario_id    uuid NOT NULL REFERENCES core.usuario (id),
  concedido_por uuid NOT NULL REFERENCES core.usuario (id),
  origem        text NOT NULL DEFAULT 'manual'
                  CONSTRAINT convite_card_origem_valida CHECK (origem IN ('manual')),
  criado_em     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tarefa_id, usuario_id),
  CONSTRAINT convite_card_nao_a_si_mesmo CHECK (usuario_id <> concedido_por)
);
CREATE INDEX convite_card_usuario_idx ON mesa.convite_card (usuario_id);
COMMENT ON TABLE mesa.convite_card IS
  'Convites explícitos de leitura e comentário por pessoa, restritos a cards internos (até 20 por card). Zero texto livre; auditoria só com ids.';

-- Origem de auto-seguir ao receber convite (sem reativar quem silenciou).
ALTER TABLE mesa.observador
  DROP CONSTRAINT observador_origem_check,
  ADD CONSTRAINT observador_origem_check
    CHECK (origem IN ('manual', 'criador', 'responsavel', 'comentario', 'mencao', 'convite'));

-- Gatilho de integridade e teto (SECURITY DEFINER para enxergar o card e todos os convites dele ao contar os 20).
-- Quando há usuário na sessão sem escrita no card, retorna sem levantar regra de domínio para a RLS recusar com
-- insufficient_privilege (sem oráculo sobre card restrito ou lotado).
CREATE FUNCTION mesa.convite_card_antes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_area uuid;
  v_conf text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'mesa.convite_card é imutável (revogue e crie outro)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT t.area_id, t.confidencialidade
    INTO v_area, v_conf
    FROM mesa.tarefa t WHERE t.id = NEW.tarefa_id;
  IF NOT FOUND THEN
    RETURN NEW;  -- a chave estrangeira ou a RLS de inserir recusa sem detalhe extra
  END IF;

  IF app.usuario_atual() IS NOT NULL
     AND (NOT app.pode_escrever_area(v_area)
          OR NOT mesa.usuario_ve_card(app.usuario_atual(), NEW.tarefa_id)) THEN
    RETURN NEW;  -- deixa a RLS de inserir recusar com insufficient_privilege
  END IF;

  IF v_conf IS DISTINCT FROM 'interno' THEN
    RAISE EXCEPTION 'Card restrito não aceita convite'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'convite_card_apenas_interno';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM core.usuario u WHERE u.id = NEW.usuario_id AND u.ativo) THEN
    RAISE EXCEPTION 'Apenas usuário ativo pode receber convite'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'convite_card_usuario_inativo';
  END IF;

  PERFORM pg_advisory_xact_lock(7007, hashtext(NEW.tarefa_id::text));
  IF (SELECT count(*) FROM mesa.convite_card c WHERE c.tarefa_id = NEW.tarefa_id) >= 20
     AND NOT EXISTS (SELECT 1 FROM mesa.convite_card c
                      WHERE c.tarefa_id = NEW.tarefa_id AND c.usuario_id = NEW.usuario_id) THEN
    RAISE EXCEPTION 'Limite de 20 convites por card'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'convite_card_teto_por_card';
  END IF;

  NEW.criado_em := now();
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.convite_card_antes() FROM PUBLIC;
CREATE TRIGGER convite_card_antes_gravar BEFORE INSERT OR UPDATE ON mesa.convite_card
  FOR EACH ROW EXECUTE FUNCTION mesa.convite_card_antes();

-- Auditoria só com UUIDs (nunca nome, @handle ou e-mail).
CREATE FUNCTION mesa.auditar_convite_card() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v mesa.convite_card;
BEGIN
  IF TG_OP = 'DELETE' THEN v := OLD; ELSE v := NEW; END IF;
  PERFORM auditoria.registrar(
    CASE TG_OP WHEN 'INSERT' THEN 'tarefa.convidar' ELSE 'tarefa.revogar_convite' END,
    'mesa.convite_card', v.tarefa_id::text,
    jsonb_build_object('tarefa_id', v.tarefa_id, 'area_id', mesa.area_da_tarefa(v.tarefa_id),
                       'convidado_id', v.usuario_id));
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.auditar_convite_card() FROM PUBLIC;
CREATE TRIGGER convite_card_auditar AFTER INSERT OR DELETE ON mesa.convite_card
  FOR EACH ROW EXECUTE FUNCTION mesa.auditar_convite_card();

-- RLS de mesa.convite_card --------------------------------------------------------------------------------------------
-- Atenção: convite_card_ler NÃO consulta mesa.tarefa diretamente, porque tarefa_ler consulta mesa.convite_card e o
-- Postgres recusaria a recursão entre políticas. Os auxiliares SECURITY DEFINER da 0001/0005 quebram o ciclo.
ALTER TABLE mesa.convite_card ENABLE ROW LEVEL SECURITY;

CREATE POLICY convite_card_ler ON mesa.convite_card FOR SELECT TO app_api USING (
  (usuario_id = app.usuario_atual()
   OR app.pode_escrever_area(mesa.area_da_tarefa(tarefa_id)))
  AND mesa.card_visivel_pela_confidencialidade(tarefa_id));

CREATE POLICY convite_card_inserir ON mesa.convite_card FOR INSERT TO app_api WITH CHECK (
  concedido_por = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t
               WHERE t.id = convite_card.tarefa_id
                 AND t.confidencialidade = 'interno'
                 AND app.pode_escrever_area(t.area_id))
  AND EXISTS (SELECT 1 FROM core.usuario u
               WHERE u.id = convite_card.usuario_id AND u.ativo));

CREATE POLICY convite_card_remover ON mesa.convite_card FOR DELETE TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t
           WHERE t.id = convite_card.tarefa_id AND app.pode_escrever_area(t.area_id)));

REVOKE ALL ON mesa.convite_card FROM PUBLIC;
GRANT SELECT, DELETE ON mesa.convite_card TO app_api;
GRANT INSERT (tarefa_id, usuario_id, concedido_por) ON mesa.convite_card TO app_api;

-- 2. Leitura do card e equivalência com mesa.usuario_ve_card ----------------------------------------------------------
DROP POLICY tarefa_ler ON mesa.tarefa;
CREATE POLICY tarefa_ler ON mesa.tarefa FOR SELECT TO app_api USING (
  (confidencialidade = 'interno' AND (
     app.tem_papel('chefia') OR app.tem_papel('deputado')
     OR area_id = ANY (app.minhas_areas())
     OR responsavel_id = app.usuario_atual()
     OR EXISTS (SELECT 1 FROM mesa.compartilhamento c
                 WHERE c.tarefa_id = tarefa.id AND c.area_id = ANY (app.minhas_areas()))
     OR EXISTS (SELECT 1 FROM mesa.convite_card cv
                 WHERE cv.tarefa_id = tarefa.id AND cv.usuario_id = app.usuario_atual())))
  OR (confidencialidade = 'restrito' AND app.pode_ver_card_restrito(area_id, responsavel_id, criado_por)));

-- Permanece SECURITY DEFINER com search_path fixo e SEM EXECUTE para app_api (nem para outro papel de aplicação).
CREATE OR REPLACE FUNCTION mesa.usuario_ve_card(p_usuario uuid, p_tarefa uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce(
    (SELECT u.ativo AND (
        app.usuario_tem_papel(p_usuario, 'chefia')
        OR app.usuario_tem_papel(p_usuario, 'deputado')
        OR (t.confidencialidade = 'interno' AND (
              t.responsavel_id = p_usuario
              OR EXISTS (SELECT 1 FROM core.membro_area m
                          WHERE m.usuario_id = p_usuario AND m.ativo
                            AND (m.area_id = t.area_id
                                 OR EXISTS (SELECT 1 FROM mesa.compartilhamento c
                                             WHERE c.tarefa_id = t.id AND c.area_id = m.area_id)))
              OR EXISTS (SELECT 1 FROM mesa.convite_card cv
                          WHERE cv.tarefa_id = t.id AND cv.usuario_id = p_usuario)))
        OR (t.confidencialidade = 'restrito' AND (
              t.responsavel_id = p_usuario
              OR t.criado_por = p_usuario
              OR EXISTS (SELECT 1 FROM core.membro_area m
                          WHERE m.usuario_id = p_usuario AND m.ativo AND m.area_id = t.area_id
                            AND m.papel_na_area IN ('coordenador', 'assessor')))))
       FROM mesa.tarefa t
       JOIN core.usuario u ON u.id = p_usuario
      WHERE t.id = p_tarefa),
    false)
$fn$;
REVOKE ALL ON FUNCTION mesa.usuario_ve_card(uuid, uuid) FROM PUBLIC;

-- Auto-seguir ao ser convidado (roda depois do INSERT: `usuario_ve_card` já enxerga o convite).
CREATE FUNCTION mesa.convite_card_seguir() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM mesa.seguir_auto(NEW.tarefa_id, NEW.usuario_id, 'convite');
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.convite_card_seguir() FROM PUBLIC;
CREATE TRIGGER convite_card_seguir_depois AFTER INSERT ON mesa.convite_card
  FOR EACH ROW EXECUTE FUNCTION mesa.convite_card_seguir();
