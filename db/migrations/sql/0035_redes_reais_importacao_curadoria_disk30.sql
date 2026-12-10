-- Migration 0035: Redes reais (@costenarorj), histórico permanente e importação CSV, entrega da resposta no Disk30,
-- curadoria do catálogo de órgãos do RJ e fim do ruído de auditoria da listagem (E16). PR #58.
--
-- 1. social.canal: os quatro canais oficiais ganham o @handle e o link reais. O histórico já salvo é preservado (só o
--    cadastro do canal muda; nenhuma linha de métrica ou publicação é tocada).
-- 2. Histórico PERMANENTE: não existe TTL, expurgo ou job de retenção sobre social.*. Para travar isso no banco, o
--    app_api perde o DELETE de social.publicacao (a API nunca expôs a remoção) e social.importacao_lote nasce sem
--    UPDATE e sem DELETE. Métrica diária nunca teve DELETE.
-- 3. social.importacao_lote: um registro por importação confirmada de CSV (Meta Business Suite), sob FORCE ROW LEVEL
--    SECURITY. social.publicacao.chave_externa (permalink normalizado) + índice único parcial por canal tornam a
--    reimportação de janelas sobrepostas um upsert idempotente. social.metrica_diaria.seguidores_liquidos guarda o
--    ganho (ou a perda) diário que o CSV de Resultados traz.
-- 4. atendimento.demanda: fechamento da resposta entregue ao cidadão. Só depois da resposta aprovada, uma única vez,
--    com andamento imutável na linha do tempo. A regra mora num gatilho (vale também para UPDATE direto).
-- 5. core.orgao_rj: referências municipais do Rio que faltavam (SMS-Rio, Clínicas da Família, SEOP, CET-Rio, SMTR) e
--    concessionárias de saneamento (Iguá Rio, Rio+Saneamento). Nenhum registro existente é removido ou renomeado.
-- 6. atendimento.ver_contatos_lote(): leitura em lote para a listagem, com UM evento `contato.listar` (só a contagem).
--    A abertura do detalhe segue pelo atendimento.ver_contato(), que grava `contato.ver` por protocolo.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Canais oficiais
-- ---------------------------------------------------------------------------------------------------------------------
UPDATE social.canal SET handle = 'costenarorj', url = 'https://www.instagram.com/costenarorj/' WHERE rede = 'instagram';
UPDATE social.canal SET handle = 'costenarorj', url = 'https://www.youtube.com/@costenarorj' WHERE rede = 'youtube';
UPDATE social.canal SET handle = 'costenarorj', url = 'https://x.com/costenarorj' WHERE rede = 'x';
UPDATE social.canal SET handle = 'costenarorj', url = 'https://www.tiktok.com/@costenarorj' WHERE rede = 'tiktok';

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Histórico permanente
-- ---------------------------------------------------------------------------------------------------------------------
DROP POLICY publicacao_remover ON social.publicacao;
REVOKE DELETE ON social.publicacao FROM app_api;
COMMENT ON TABLE social.publicacao IS
  'Publicações do mandato. HISTÓRICO PERMANENTE: sem TTL, sem expurgo e sem DELETE para a aplicação (migration 0035).';
COMMENT ON TABLE social.metrica_diaria IS
  'Um snapshot por rede e dia. seguidores = total acumulado no dia; os demais = valor do dia. HISTÓRICO PERMANENTE: sem TTL e sem expurgo.';

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Importação CSV
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE social.metrica_diaria
  ADD COLUMN seguidores_liquidos bigint CHECK (seguidores_liquidos IS NULL OR seguidores_liquidos BETWEEN -10000000000 AND 10000000000);
COMMENT ON COLUMN social.metrica_diaria.seguidores_liquidos IS
  'Ganho (positivo) ou perda (negativo) líquido de seguidores no dia, quando a fonte informa (CSV de Resultados).';

ALTER TABLE social.publicacao
  ADD COLUMN chave_externa text CHECK (chave_externa IS NULL OR length(btrim(chave_externa)) BETWEEN 1 AND 300);
COMMENT ON COLUMN social.publicacao.chave_externa IS
  'Identidade estável da publicação na rede: permalink normalizado (host sem www, sem query e sem barra final). Base do upsert da importação.';

-- Backfill: o que já tem link ganha a chave pelo mesmo desenho que a API usa (host em minúsculas, sem www., sem
-- query/fragmento, sem barra final). O primeiro registro de cada chave a leva; duplicata fica sem chave.
WITH base AS (
  SELECT id, canal_id, criado_em,
         regexp_replace(regexp_replace(regexp_replace(url_externa, '^https://', ''), '[?#].*$', ''), '/+$', '') AS sem_esquema
    FROM social.publicacao WHERE url_externa IS NOT NULL
), chaves AS (
  SELECT id, canal_id, criado_em,
         regexp_replace(lower(split_part(sem_esquema, '/', 1)), '^www\.', '')
           || substr(sem_esquema, length(split_part(sem_esquema, '/', 1)) + 1) AS chave
    FROM base
), ordenadas AS (
  SELECT id, chave, row_number() OVER (PARTITION BY canal_id, chave ORDER BY criado_em, id) AS n FROM chaves
)
UPDATE social.publicacao p SET chave_externa = o.chave
  FROM ordenadas o WHERE o.id = p.id AND o.n = 1 AND length(o.chave) BETWEEN 1 AND 300;

CREATE UNIQUE INDEX publicacao_canal_chave_externa_idx ON social.publicacao (canal_id, chave_externa)
  WHERE chave_externa IS NOT NULL;

CREATE TABLE social.importacao_lote (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  canal_id           uuid NOT NULL REFERENCES social.canal (id),
  tipo               text NOT NULL CHECK (tipo IN ('conteudo', 'resultados')),
  arquivo_nome       text NOT NULL CHECK (length(btrim(arquivo_nome)) BETWEEN 1 AND 200),
  periodo_inicio     date,
  periodo_fim        date,
  linhas_lidas       integer NOT NULL CHECK (linhas_lidas >= 0),
  linhas_inseridas   integer NOT NULL CHECK (linhas_inseridas >= 0),
  linhas_atualizadas integer NOT NULL CHECK (linhas_atualizadas >= 0),
  criado_por         uuid NOT NULL REFERENCES core.usuario (id),
  criado_em          timestamptz NOT NULL DEFAULT now(),
  CHECK (linhas_inseridas + linhas_atualizadas <= linhas_lidas)
);
CREATE INDEX importacao_lote_criado_idx ON social.importacao_lote (criado_em DESC);
COMMENT ON TABLE social.importacao_lote IS
  'Um registro por importação confirmada de CSV do Meta Business Suite. Só contagens e o nome do arquivo (Nível 1); imutável e permanente.';

ALTER TABLE social.importacao_lote ENABLE ROW LEVEL SECURITY;
ALTER TABLE social.importacao_lote FORCE ROW LEVEL SECURITY;
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY importacao_lote_dono ON social.importacao_lote TO %I USING (true) WITH CHECK (true)', current_user);
END $bloco$;
CREATE POLICY importacao_lote_ler ON social.importacao_lote FOR SELECT TO app_api USING (social.pode_ler());
CREATE POLICY importacao_lote_inserir ON social.importacao_lote FOR INSERT TO app_api
  WITH CHECK (social.pode_escrever() AND criado_por = app.usuario_atual());
REVOKE ALL ON social.importacao_lote FROM PUBLIC;
GRANT SELECT ON social.importacao_lote TO app_api;
GRANT INSERT (canal_id, tipo, arquivo_nome, periodo_inicio, periodo_fim, linhas_lidas, linhas_inseridas,
              linhas_atualizadas, criado_por)
  ON social.importacao_lote TO app_api;

CREATE FUNCTION social.importacao_imutavel() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  RAISE EXCEPTION 'social.importacao_lote é imutável (% bloqueado)', TG_OP USING ERRCODE = 'insufficient_privilege';
END
$fn$;
REVOKE ALL ON FUNCTION social.importacao_imutavel() FROM PUBLIC;
CREATE TRIGGER importacao_lote_imutavel BEFORE UPDATE OR DELETE ON social.importacao_lote
  FOR EACH ROW EXECUTE FUNCTION social.importacao_imutavel();
CREATE TRIGGER importacao_lote_auditar AFTER INSERT ON social.importacao_lote
  FOR EACH ROW EXECUTE FUNCTION social.auditar();

-- As colunas novas entram nos GRANTs de coluna (a API grava a chave e o ganho líquido).
GRANT INSERT (seguidores_liquidos), UPDATE (seguidores_liquidos) ON social.metrica_diaria TO app_api;
GRANT INSERT (chave_externa), UPDATE (chave_externa) ON social.publicacao TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. Entrega da resposta ao cidadão (Disk30)
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE atendimento.demanda
  ADD COLUMN resposta_entregue_em    timestamptz,
  ADD COLUMN resposta_entregue_canal text,
  ADD COLUMN resposta_entregue_por   uuid REFERENCES core.usuario (id),
  ADD CONSTRAINT demanda_entrega_coerente CHECK (
    (resposta_entregue_em IS NULL) = (resposta_entregue_canal IS NULL)
    AND (resposta_entregue_em IS NULL) = (resposta_entregue_por IS NULL)
    AND (resposta_entregue_canal IS NULL
         OR resposta_entregue_canal IN ('whatsapp', 'email', 'telefone', 'presencial', 'outro')));
COMMENT ON COLUMN atendimento.demanda.resposta_entregue_em IS
  'Quando a resposta aprovada foi entregue ao cidadão. Uma vez só, depois da aprovação (gatilho trg_demanda_entrega).';

ALTER TABLE atendimento.andamento DROP CONSTRAINT andamento_tipo_check;
ALTER TABLE atendimento.andamento ADD CONSTRAINT andamento_tipo_check CHECK (tipo IN (
  'criada', 'triagem', 'encaminhada', 'nota_interna',
  'resposta_rascunho', 'resposta_revisao', 'resposta_devolvida',
  'resposta_aprovada', 'arquivada',
  'flow_movido', 'flow_reatribuido', 'flow_concluido', 'flow_vinculo',
  'resposta_entregue'
));

-- Integridade da entrega, valendo para qualquer caminho (função ou UPDATE direto): só com resposta aprovada, só uma
-- vez, quem e quando vêm do banco (nunca do cliente).
CREATE FUNCTION atendimento._demanda_entrega_antes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NEW.resposta_entregue_em IS NOT DISTINCT FROM OLD.resposta_entregue_em
     AND NEW.resposta_entregue_canal IS NOT DISTINCT FROM OLD.resposta_entregue_canal
     AND NEW.resposta_entregue_por IS NOT DISTINCT FROM OLD.resposta_entregue_por THEN
    RETURN NEW;
  END IF;
  IF OLD.resposta_entregue_em IS NOT NULL THEN
    RAISE EXCEPTION 'A entrega da resposta já foi registrada e não pode ser alterada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'resposta_ja_entregue';
  END IF;
  IF NEW.resposta_entregue_canal IS NULL THEN
    RAISE EXCEPTION 'Entrega sem canal' USING ERRCODE = 'check_violation', CONSTRAINT = 'demanda_entrega_coerente';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM atendimento.resposta r WHERE r.demanda_id = NEW.id AND r.status = 'aprovada') THEN
    RAISE EXCEPTION 'A entrega só pode ser registrada depois da resposta aprovada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'entrega_exige_resposta_aprovada';
  END IF;
  NEW.resposta_entregue_em := now();
  NEW.resposta_entregue_por := app.usuario_atual();
  IF NEW.resposta_entregue_por IS NULL THEN
    RAISE EXCEPTION 'Entrega exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION atendimento._demanda_entrega_antes() FROM PUBLIC;
CREATE TRIGGER trg_demanda_entrega_antes BEFORE UPDATE ON atendimento.demanda
  FOR EACH ROW EXECUTE FUNCTION atendimento._demanda_entrega_antes();

CREATE FUNCTION atendimento._demanda_entrega_depois() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF OLD.resposta_entregue_em IS NULL AND NEW.resposta_entregue_em IS NOT NULL THEN
    INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id, nota)
    VALUES (NEW.id, 'resposta_entregue', NEW.resposta_entregue_por,
            'Resposta entregue ao cidadão via ' || CASE NEW.resposta_entregue_canal
              WHEN 'whatsapp' THEN 'WhatsApp' WHEN 'email' THEN 'e-mail' WHEN 'telefone' THEN 'telefone'
              WHEN 'presencial' THEN 'atendimento presencial' ELSE 'outro canal' END);
  END IF;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION atendimento._demanda_entrega_depois() FROM PUBLIC;
CREATE TRIGGER trg_demanda_entrega_depois AFTER UPDATE ON atendimento.demanda
  FOR EACH ROW EXECUTE FUNCTION atendimento._demanda_entrega_depois();

CREATE FUNCTION atendimento.registrar_entrega_resposta(p_demanda_id uuid, p_canal text)
RETURNS atendimento.demanda
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_demanda atendimento.demanda;
BEGIN
  IF app.usuario_atual() IS NULL THEN
    RAISE EXCEPTION 'Entrega exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.pode_escrever_area(app.id_area('atendimento'))) THEN
    RAISE EXCEPTION 'Sem permissão para registrar a entrega da resposta' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_canal IS NULL OR p_canal NOT IN ('whatsapp', 'email', 'telefone', 'presencial', 'outro') THEN
    RAISE EXCEPTION 'Canal de entrega inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'demanda_entrega_coerente';
  END IF;
  PERFORM 1 FROM atendimento.demanda WHERE id = p_demanda_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Demanda não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE atendimento.demanda SET resposta_entregue_canal = p_canal, resposta_entregue_em = now(),
         resposta_entregue_por = app.usuario_atual()
   WHERE id = p_demanda_id
   RETURNING * INTO v_demanda;
  RETURN v_demanda;
END
$fn$;
REVOKE ALL ON FUNCTION atendimento.registrar_entrega_resposta(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION atendimento.registrar_entrega_resposta(uuid, text) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. Curadoria do catálogo de órgãos do RJ
-- ---------------------------------------------------------------------------------------------------------------------
-- Auditoria do catálogo: os hospitais estaduais já cadastrados estão corretos (esfera estadual). O catálogo não traz UPA
-- individual: a gestão real de cada unidade (estadual, municipal ou por organização social) não é inventada aqui; a
-- equipe cadastra a unidade quando confirmar a fonte. Entram só referências de rede.
INSERT INTO core.orgao_rj (sigla, nome, categoria, esfera, municipio_ibge) VALUES
  ('SMS-Rio', 'Secretaria Municipal de Saúde do Rio de Janeiro', 'secretaria_municipal', 'municipal', '3304557'),
  ('Clínicas da Família', 'Clínicas da Família (Atenção Primária, SMS-Rio)', 'upa_clinica', 'municipal', '3304557'),
  ('SEOP-Rio', 'Secretaria Municipal de Ordem Pública do Rio de Janeiro', 'secretaria_municipal', 'municipal', '3304557'),
  ('CET-Rio', 'Companhia de Engenharia de Tráfego do Rio de Janeiro', 'transporte', 'municipal', '3304557'),
  ('SMTR-Rio', 'Secretaria Municipal de Transportes do Rio de Janeiro', 'transporte', 'municipal', '3304557'),
  ('Iguá Rio', 'Iguá Rio de Janeiro (água e esgoto)', 'concessionaria', 'concessionaria', NULL),
  ('Rio+Saneamento', 'Rio+Saneamento (água e esgoto)', 'concessionaria', 'concessionaria', NULL)
ON CONFLICT (nome) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. E16: leitura de contato em lote, um evento
-- ---------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION atendimento.ver_contatos_lote(p_demandas uuid[])
RETURNS SETOF atendimento.contato
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NULL THEN
    RAISE EXCEPTION 'Leitura de contato exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (app.membro_da_area('atendimento') OR app.tem_papel('chefia') OR app.tem_papel('deputado')) THEN
    RAISE EXCEPTION 'Sem permissão para ver contato de cidadão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_demandas IS NULL OR cardinality(p_demandas) = 0 THEN
    RETURN;
  END IF;
  IF cardinality(p_demandas) > 5000 THEN
    RAISE EXCEPTION 'Lote de contatos acima do limite' USING ERRCODE = 'check_violation', CONSTRAINT = 'contato_lote_limite';
  END IF;
  -- Um único evento por leitura em lote: só a contagem de protocolos (nunca ids de cidadão nem dado de contato).
  PERFORM auditoria.registrar('contato.listar', 'atendimento.contato', NULL,
                              jsonb_build_object('total', cardinality(p_demandas)));
  RETURN QUERY SELECT c.* FROM atendimento.contato c WHERE c.demanda_id = ANY (p_demandas);
END
$fn$;
REVOKE ALL ON FUNCTION atendimento.ver_contatos_lote(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION atendimento.ver_contatos_lote(uuid[]) TO app_api;
