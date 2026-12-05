-- 0022_atividade_e_moderacao_de_foto: última atividade do card (filtro por atividade e inatividade) e remoção da foto de
-- perfil por quem tem o papel `chefia` (PR #38, ADR 0011).
--
-- 1. mesa.tarefa_atividade (tarefa_id, ultima_em): UMA linha por card, mantida por gatilho. Fica em tabela à parte de
--    propósito: um UPDATE em mesa.tarefa dispara mesa.tarefa_antes, que sobe a versão e faria quem está editando levar
--    409. O que conta como atividade:
--      - criação do card; edição de campo, mudança de status ou de responsável (o gatilho do card só avisa quando a
--        versão sobe: o recálculo do SLA, que não sobe, não conta);
--      - comentário; anexo e link (incluir e remover); etiqueta (aplicar e remover);
--      - qualquer operação de checklist (criar, renomear, reordenar, remover, incluir, editar, marcar e remover item).
--    Não conta: leitura, seguir e silenciar, notificação, alerta de SLA e o próprio e-mail.
--    Só o BANCO escreve (gatilhos SECURITY DEFINER); o app_api só lê, e só dos cards que vê. A tabela guarda QUANDO,
--    nunca QUEM: não serve para medir pessoa, só card parado.
--    O relógio é app.agora(), o mesmo do SLA, para os testes andarem com app.agora_simulada.
-- 2. core.perfil_moderar_foto: remove a foto de OUTRA pessoa (ADR 0007, "remoção por terceiros"). Só `chefia`, com motivo
--    de lista fechada. Devolve a chave do objeto para a API apagá-lo do storage DEPOIS do COMMIT (melhor esforço; o
--    órfão fica para a conciliação). core.fotos_da_equipe lista quem tem foto, também só para `chefia`.
-- 3. Índice da listagem: mesa.tarefa (area_id, criado_em DESC, id DESC), a ordem exata do GET /mesa/cards (paginação por
--    cursor). Medido com 30 mil cards sintéticos (5 mil por área, sob RLS): a primeira página caía de ~200-370 ms para
--    ~40-80 ms, com ou sem filtro de atividade. Sem índice em tarefa_atividade além da chave: a consulta busca a última
--    atividade card a card (só dos cards da página, ou dos candidatos do filtro), e um índice em ultima_em não entra no plano.

-- 1. Atividade ---------------------------------------------------------------------------------------------------------
CREATE TABLE mesa.tarefa_atividade (
  tarefa_id uuid PRIMARY KEY REFERENCES mesa.tarefa (id),
  ultima_em timestamptz NOT NULL
);
COMMENT ON TABLE mesa.tarefa_atividade IS
  'Quando o card teve a última atividade (criação, edição, comentário, anexo, link, etiqueta, checklist). Só QUANDO, nunca QUEM. Escrita só por gatilho.';

-- Carga inicial: o que já existe (remoções passadas não deixam rastro e não entram).
INSERT INTO mesa.tarefa_atividade (tarefa_id, ultima_em)
SELECT t.id,
       greatest(t.criado_em, t.atualizado_em,
                (SELECT max(c.criado_em) FROM mesa.comentario c WHERE c.tarefa_id = t.id),
                (SELECT max(x.criado_em) FROM mesa.anexo x WHERE x.tarefa_id = t.id),
                (SELECT max(l.criado_em) FROM mesa.link_tarefa l WHERE l.tarefa_id = t.id),
                (SELECT max(e.criado_em) FROM mesa.tarefa_etiqueta e WHERE e.tarefa_id = t.id),
                (SELECT max(k.criado_em) FROM mesa.checklist k WHERE k.tarefa_id = t.id),
                (SELECT max(i.criado_em) FROM mesa.checklist_item i WHERE i.tarefa_id = t.id))
  FROM mesa.tarefa t;

CREATE FUNCTION mesa.atividade_tocar(p_tarefa uuid, p_quando timestamptz) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  INSERT INTO mesa.tarefa_atividade (tarefa_id, ultima_em) VALUES (p_tarefa, p_quando)
  ON CONFLICT (tarefa_id) DO UPDATE SET ultima_em = EXCLUDED.ultima_em
$fn$;
REVOKE ALL ON FUNCTION mesa.atividade_tocar(uuid, timestamptz) FROM PUBLIC;

-- O card: criação sempre; edição só quando a versão sobe (recálculo de SLA não conta).
CREATE FUNCTION mesa.atividade_do_card() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM mesa.atividade_tocar(NEW.id, CASE WHEN TG_OP = 'INSERT' THEN NEW.criado_em ELSE NEW.atualizado_em END);
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.atividade_do_card() FROM PUBLIC;
CREATE TRIGGER tarefa_atividade_criar AFTER INSERT ON mesa.tarefa
  FOR EACH ROW EXECUTE FUNCTION mesa.atividade_do_card();
CREATE TRIGGER tarefa_atividade_editar AFTER UPDATE ON mesa.tarefa
  FOR EACH ROW WHEN (OLD.versao IS DISTINCT FROM NEW.versao) EXECUTE FUNCTION mesa.atividade_do_card();

-- As tabelas filhas: todas têm tarefa_id.
CREATE FUNCTION mesa.atividade_da_filha() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM mesa.atividade_tocar(
    ((CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END) ->> 'tarefa_id')::uuid, app.agora());
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.atividade_da_filha() FROM PUBLIC;
CREATE TRIGGER comentario_atividade AFTER INSERT ON mesa.comentario
  FOR EACH ROW EXECUTE FUNCTION mesa.atividade_da_filha();
CREATE TRIGGER link_atividade AFTER INSERT OR DELETE ON mesa.link_tarefa
  FOR EACH ROW EXECUTE FUNCTION mesa.atividade_da_filha();
CREATE TRIGGER anexo_atividade AFTER INSERT OR DELETE ON mesa.anexo
  FOR EACH ROW EXECUTE FUNCTION mesa.atividade_da_filha();
CREATE TRIGGER tarefa_etiqueta_atividade AFTER INSERT OR DELETE ON mesa.tarefa_etiqueta
  FOR EACH ROW EXECUTE FUNCTION mesa.atividade_da_filha();
CREATE TRIGGER checklist_atividade AFTER INSERT OR UPDATE OR DELETE ON mesa.checklist
  FOR EACH ROW EXECUTE FUNCTION mesa.atividade_da_filha();
CREATE TRIGGER checklist_item_atividade AFTER INSERT OR UPDATE OR DELETE ON mesa.checklist_item
  FOR EACH ROW EXECUTE FUNCTION mesa.atividade_da_filha();

ALTER TABLE mesa.tarefa_atividade ENABLE ROW LEVEL SECURITY;
CREATE POLICY tarefa_atividade_ler ON mesa.tarefa_atividade FOR SELECT TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = tarefa_atividade.tarefa_id));
REVOKE ALL ON mesa.tarefa_atividade FROM PUBLIC;
GRANT SELECT ON mesa.tarefa_atividade TO app_api;

-- 2. Moderação da foto -------------------------------------------------------------------------------------------------
-- Motivos (lista fechada, sem texto livre): conteudo_inadequado, nao_e_a_pessoa, pedido_da_pessoa, outro.
CREATE FUNCTION core.perfil_moderar_foto(p_usuario uuid, p_motivo text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_chave uuid;
BEGIN
  IF NOT app.tem_papel('chefia') THEN
    RAISE EXCEPTION 'Só a chefia remove a foto de outra pessoa' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_motivo IS NULL OR p_motivo NOT IN ('conteudo_inadequado', 'nao_e_a_pessoa', 'pedido_da_pessoa', 'outro') THEN
    RAISE EXCEPTION 'Motivo da remoção inválido'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'perfil_moderacao_motivo';
  END IF;
  SELECT p.avatar_chave INTO v_chave FROM core.perfil p WHERE p.usuario_id = p_usuario FOR UPDATE;
  IF v_chave IS NULL THEN
    RETURN NULL;  -- sem foto (ou pessoa sem perfil): nada a fazer, nada a auditar
  END IF;
  UPDATE core.perfil SET avatar_chave = NULL, avatar_sha256 = NULL WHERE usuario_id = p_usuario;
  PERFORM auditoria.registrar('perfil.avatar_moderar', 'core.perfil', p_usuario::text,
    jsonb_build_object('usuario_id', p_usuario, 'motivo', p_motivo));
  RETURN v_chave;
END
$fn$;
REVOKE ALL ON FUNCTION core.perfil_moderar_foto(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.perfil_moderar_foto(uuid, text) TO app_api;

-- Quem tem foto hoje (pessoas ativas), para a chefia escolher. Só id, nome e a versão da foto: nada de e-mail.
CREATE FUNCTION core.fotos_da_equipe() RETURNS TABLE (id uuid, nome text, avatar_versao integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NOT app.tem_papel('chefia') THEN
    RAISE EXCEPTION 'Só a chefia vê a lista de fotos da equipe' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT u.id, coalesce(p.nome_exibicao, u.nome), p.avatar_versao
      FROM core.usuario u JOIN core.perfil p ON p.usuario_id = u.id
     WHERE u.ativo AND p.avatar_chave IS NOT NULL
     ORDER BY coalesce(p.nome_exibicao, u.nome), u.id;
END
$fn$;
REVOKE ALL ON FUNCTION core.fotos_da_equipe() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.fotos_da_equipe() TO app_api;

-- 3. Índice da listagem ------------------------------------------------------------------------------------------------
CREATE INDEX tarefa_area_criado_idx ON mesa.tarefa (area_id, criado_em DESC, id DESC);
