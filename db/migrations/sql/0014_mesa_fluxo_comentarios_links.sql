-- 0014_mesa_fluxo_comentarios_links: Mesa v1, parte 1 (fluxo e colaboração).
--
-- 1. Transição nova backlog -> em_andamento. O limite de WIP (tarefa_regras, 0007), a exceção auditada
--    (tarefa.wip_excedido) e a 1ª ação do SLA (tarefa_sla, 0011) já reagem a QUALQUER entrada em em_andamento: nada
--    muda neles.
-- 2. Comentário (mesa.comentario, 0001): continua imutável e sob a mesma RLS (comenta quem vê o card, também encerrado,
--    também áreas compartilhadas e deputado). Ganha teto de 2000 caracteres e auditoria por gatilho, `tarefa.comentar`,
--    com os ids da tarefa e da área, NUNCA o texto.
-- 3. Links do card (mesa.link_tarefa): título e URL https, para apontar pasta ou documento do Google Drive e outras
--    referências, sem storage de arquivo. O banco recusa:
--    - título vazio ou só espaços, ou com mais de 120 caracteres;
--    - URL que não seja https, com host vazio, com credenciais (`usuario:senha@`), com espaço ou caractere de controle,
--      ou com mais de 2000 caracteres;
--    - mais de 50 links por card (advisory lock, namespace 7002, contra a corrida entre duas inclusões).
--    Lê quem vê o card; inclui e remove quem escreve na área. Auditoria `tarefa.link_incluir` e `tarefa.link_remover`
--    só com o domínio, nunca a URL inteira (o caminho de um link do Drive carrega o id do arquivo).
--
-- Namespaces de pg_advisory_xact_lock(int, int) do projeto (o primeiro inteiro):
--   7001  mesa: WIP por responsável (0007)
--   7002  mesa: teto de links por card (segundo inteiro: hashtext(tarefa_id::text))

-- 1. Transição ---------------------------------------------------------------------------------------------------
INSERT INTO mesa.transicao_permitida (de, para) VALUES ('backlog', 'em_andamento');

-- 2. Comentário --------------------------------------------------------------------------------------------------
-- O CHECK da 0001 usa btrim(), que só tira o espaço comum: um texto feito só de quebras de linha ou tabulações
-- passava. Agora é preciso ao menos um caractere que não seja branco.
ALTER TABLE mesa.comentario
  ADD CONSTRAINT comentario_texto_tamanho CHECK (char_length(texto) <= 2000),
  ADD CONSTRAINT comentario_texto_nao_branco CHECK (texto ~ '[^[:space:]]');
CREATE INDEX comentario_tarefa_quando_idx ON mesa.comentario (tarefa_id, criado_em, id);

CREATE FUNCTION mesa.auditar_comentario() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM auditoria.registrar('tarefa.comentar', 'mesa.comentario', NEW.id::text,
    jsonb_build_object('tarefa_id', NEW.tarefa_id, 'area_id', mesa.area_da_tarefa(NEW.tarefa_id)));
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.auditar_comentario() FROM PUBLIC;
CREATE TRIGGER comentario_auditar AFTER INSERT ON mesa.comentario
  FOR EACH ROW EXECUTE FUNCTION mesa.auditar_comentario();

-- 3. Links -------------------------------------------------------------------------------------------------------
CREATE TABLE mesa.link_tarefa (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tarefa_id  uuid NOT NULL REFERENCES mesa.tarefa (id),
  -- Ao menos um caractere que não seja branco (btrim só tira espaço comum) e nenhum caractere de controle.
  titulo     text NOT NULL CHECK (char_length(titulo) <= 120 AND titulo ~ '[^[:space:]]' AND titulo !~ '[[:cntrl:]]'),
  url        text NOT NULL,
  -- O host, em minúsculas, para mostrar ao lado do título e para a auditoria.
  dominio    text GENERATED ALWAYS AS (lower(substring(url FROM '^https://([^/?#:]+)'))) STORED,
  criado_por uuid NOT NULL REFERENCES core.usuario (id),
  criado_em  timestamptz NOT NULL DEFAULT now(),
  -- https, autoridade sem "@" (credenciais) e não vazia, e nenhum espaço ou caractere de controle em parte alguma.
  CONSTRAINT link_url_valida CHECK (
    char_length(url) <= 2000
    AND url ~ '^https://[^/?#@\\[:space:][:cntrl:]]+([/?#][^[:space:][:cntrl:]]*)?$')
);
CREATE INDEX link_tarefa_idx ON mesa.link_tarefa (tarefa_id, criado_em, id);
COMMENT ON TABLE mesa.link_tarefa IS
  'Links do card (Drive e outras referências). Só https, sem credenciais; até 50 por card. Auditoria só com o domínio.';

CREATE FUNCTION mesa.link_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(7002, hashtext(NEW.tarefa_id::text));
  IF (SELECT count(*) FROM mesa.link_tarefa l WHERE l.tarefa_id = NEW.tarefa_id) >= 50 THEN
    RAISE EXCEPTION 'Limite de 50 links por card' USING ERRCODE = 'check_violation', CONSTRAINT = 'link_teto_por_card';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.link_antes() FROM PUBLIC;
CREATE TRIGGER link_antes_inserir BEFORE INSERT ON mesa.link_tarefa
  FOR EACH ROW EXECUTE FUNCTION mesa.link_antes();

CREATE FUNCTION mesa.auditar_link() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v mesa.link_tarefa;
BEGIN
  IF TG_OP = 'DELETE' THEN v := OLD; ELSE v := NEW; END IF;
  PERFORM auditoria.registrar(
    CASE TG_OP WHEN 'INSERT' THEN 'tarefa.link_incluir' ELSE 'tarefa.link_remover' END,
    'mesa.link_tarefa', v.id::text,
    jsonb_build_object('tarefa_id', v.tarefa_id, 'area_id', mesa.area_da_tarefa(v.tarefa_id), 'dominio', v.dominio));
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION mesa.auditar_link() FROM PUBLIC;
CREATE TRIGGER link_auditar AFTER INSERT OR DELETE ON mesa.link_tarefa
  FOR EACH ROW EXECUTE FUNCTION mesa.auditar_link();

ALTER TABLE mesa.link_tarefa ENABLE ROW LEVEL SECURITY;
CREATE POLICY link_ler ON mesa.link_tarefa FOR SELECT TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = link_tarefa.tarefa_id));
CREATE POLICY link_inserir ON mesa.link_tarefa FOR INSERT TO app_api WITH CHECK (
  criado_por = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = link_tarefa.tarefa_id AND app.pode_escrever_area(t.area_id)));
CREATE POLICY link_remover ON mesa.link_tarefa FOR DELETE TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = link_tarefa.tarefa_id AND app.pode_escrever_area(t.area_id)));

REVOKE ALL ON mesa.link_tarefa FROM PUBLIC;
GRANT SELECT, DELETE ON mesa.link_tarefa TO app_api;
GRANT INSERT (tarefa_id, titulo, url, criado_por) ON mesa.link_tarefa TO app_api;
