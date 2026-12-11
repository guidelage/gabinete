-- 0040 (PR #61): organograma editável (ordem entre irmãos + mover em lote atômico) e encaminhamento de itens internos
-- no chat da equipe (card do Flow30, protocolo do Disk30, cidadão do CRM30, pauta do Radar).
--
-- A) ORGANOGRAMA (grafo livre). core.usuario ganha `ordem_organograma` (posição entre irmãos do mesmo gestor) e a posição
--    livre no quadro, `organograma_x`/`organograma_y` (pixels do canvas; os dois juntos ou nenhum; NULL = posição
--    automática). Tudo é rótulo visual: não concede nenhum acesso.
--    equipe.organograma_mover() troca o gestor, reordena os irmãos e/ou posiciona a pessoa em UMA transação, com as mesmas
--    travas da equipe.gestao_hierarquia (0038): só chefia/deputado; auditor e admin_identidade intocáveis; chefia e
--    deputado só o deputado move (ou a própria pessoa); ciclo recusado pelo gatilho anti-ciclo. Só vincula pessoa
--    JÁ ATIVA: nunca cria conta. equipe.organograma_posicoes() grava as posições de várias pessoas de uma vez (botão
--    "Auto-organizar"; x e y NULL devolvem a pessoa ao layout automático), com a mesma regra por pessoa.
--    equipe.organograma_edicao() diz, por nó, se a sessão pode movê-lo e onde ele está (a tela só habilita).
--
-- B) ENCAMINHAMENTO. equipe.mensagem ganha a referência tipada `ref_tipo`/`ref_id` (sem texto, sem snapshot de PII). Os
--    dois campos NÃO entram no GRANT de INSERT do app_api: só equipe.encaminhar() (SECURITY DEFINER) grava, depois de
--    conferir AS DUAS PONTAS (quem envia e quem recebe) com equipe._pode_ver_item(), uma só fonte da regra de acesso:
--      card     -> mesa.usuario_ve_card (confidencialidade, área, compartilhamento, convite);
--      protocolo/cidadao -> chefia, deputado ou membro ativo de Mobilização/Articulação Política (Disk30 e CRM30);
--      pauta    -> toda pessoa ativa (Radar, como social.pode_ler).
--    Canal de área e mural: recusa se QUALQUER pessoa que veria a mensagem não vê o item.
--    A prévia do cartão é resolvida na LEITURA (equipe.referencias_previas), do ponto de vista de quem lê: sem acesso
--    (ou item apagado), volta "indisponível" sem nenhum dado. Nada do item é copiado para a mensagem.

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Organograma
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE core.usuario
  ADD COLUMN ordem_organograma integer NOT NULL DEFAULT 0
    CONSTRAINT usuario_ordem_organograma_faixa CHECK (ordem_organograma BETWEEN 0 AND 10000);
CREATE INDEX usuario_gestor_ordem_idx ON core.usuario (gestor_id, ordem_organograma);
-- Posição livre no quadro (canto superior esquerdo do cartão, em pixels do canvas). NaN e infinito caem fora da faixa.
ALTER TABLE core.usuario
  ADD COLUMN organograma_x double precision,
  ADD COLUMN organograma_y double precision,
  ADD CONSTRAINT usuario_organograma_posicao_par CHECK ((organograma_x IS NULL) = (organograma_y IS NULL)),
  ADD CONSTRAINT usuario_organograma_posicao_faixa CHECK (
    organograma_x BETWEEN -100000 AND 100000 AND organograma_y BETWEEN -100000 AND 100000);
COMMENT ON COLUMN core.usuario.organograma_x IS
  'Posição horizontal livre da pessoa no quadro do organograma (NULL = layout automático). Rótulo visual: não concede acesso.';
COMMENT ON COLUMN core.usuario.ordem_organograma IS
  'Posição entre irmãos do mesmo gestor no organograma (0 = sem ordem definida). Rótulo visual: não concede nenhum acesso.';

-- Quem pode mover quem (para a tela habilitar). Não levanta erro: quem não é chefia/deputado recebe tudo falso.
CREATE FUNCTION equipe.organograma_edicao()
RETURNS TABLE (o_id uuid, o_ordem integer, o_pode_mover boolean, o_x double precision, o_y double precision)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_gestao boolean;
  v_deputado boolean;
BEGIN
  PERFORM equipe.exigir_observador();
  v_gestao := app.usuario_tem_papel(v_ator, 'chefia') OR app.usuario_tem_papel(v_ator, 'deputado');
  v_deputado := app.usuario_tem_papel(v_ator, 'deputado');
  RETURN QUERY
  SELECT u.id, u.ordem_organograma,
         v_gestao AND NOT equipe.gestao_protegido(u.id)
           AND (NOT equipe.gestao_eh_chefe(u.id) OR v_deputado OR u.id = v_ator),
         u.organograma_x, u.organograma_y
    FROM core.usuario u
   WHERE u.ativo AND NOT equipe.gestao_conta_de_servico(u.email);
END
$fn$;

-- Move uma pessoa (p_usuario) e/ou reordena os irmãos, atomicamente.
--   p_gestor_informado = false: o gestor não muda (só reordena). true: p_gestor é o novo gestor (NULL = sem gestor).
--   p_irmaos: a lista COMPLETA e ordenada dos irmãos sob o gestor final (inclui p_usuario). NULL: se mudou de gestor, vai
--   para o fim; se não mudou, nada é reordenado.
--   p_posicao_informada = false: a posição livre não muda. true: (p_x, p_y) é a nova posição (os dois NULL = volta ao
--   layout automático, "retirar do quadro").
-- A renumeração dos OUTROS irmãos é só visual (posição 1..n) e não exige poder sobre eles; o poder exigido é sobre p_usuario.
CREATE FUNCTION equipe.organograma_mover(
  p_usuario uuid, p_gestor_informado boolean, p_gestor uuid, p_irmaos uuid[],
  p_posicao_informada boolean DEFAULT false, p_x double precision DEFAULT NULL, p_y double precision DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid;
  v_deputado boolean;
  v_alvo core.usuario%ROWTYPE;
  v_gestor core.usuario%ROWTYPE;
  v_gestor_final uuid;
  v_gestor_de uuid;
  v_irmaos uuid[] := p_irmaos;
  v_n integer;
BEGIN
  PERFORM pg_advisory_xact_lock(7011, 0);
  v_ator := equipe.gestao_exigir();
  v_deputado := app.usuario_tem_papel(v_ator, 'deputado');
  SELECT * INTO v_alvo FROM core.usuario u WHERE u.id = p_usuario FOR UPDATE;
  IF NOT FOUND OR equipe.gestao_conta_de_servico(v_alvo.email) THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT v_alvo.ativo THEN
    RAISE EXCEPTION 'O organograma só move pessoa ativa' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'organograma_usuario_inativo';
  END IF;
  IF equipe.gestao_protegido(p_usuario) THEN
    RAISE EXCEPTION 'Esta conta é gerida só pela administração de identidade' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF equipe.gestao_eh_chefe(p_usuario) AND p_usuario <> v_ator AND NOT v_deputado THEN
    RAISE EXCEPTION 'Só o deputado altera chefia e deputado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_gestor_de := v_alvo.gestor_id;
  v_gestor_final := v_alvo.gestor_id;

  IF p_gestor_informado THEN
    IF p_gestor IS NOT NULL THEN
      SELECT * INTO v_gestor FROM core.usuario g WHERE g.id = p_gestor;
      IF NOT FOUND OR equipe.gestao_conta_de_servico(v_gestor.email) OR p_gestor = p_usuario THEN
        RAISE EXCEPTION 'Gestor inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_gestor_invalido';
      END IF;
      IF NOT v_gestor.ativo THEN
        RAISE EXCEPTION 'O gestor precisa estar ativo' USING ERRCODE = 'check_violation',
          CONSTRAINT = 'organograma_usuario_inativo';
      END IF;
    END IF;
    v_gestor_final := p_gestor;
    IF v_gestor_final IS DISTINCT FROM v_gestor_de THEN
      -- O gatilho usuario_gestor_sem_ciclo recusa o ciclo; a posição inicial é o fim da fila do novo gestor.
      UPDATE core.usuario
         SET gestor_id = v_gestor_final,
             ordem_organograma = coalesce((SELECT max(i.ordem_organograma) FROM core.usuario i
                                            WHERE i.gestor_id IS NOT DISTINCT FROM v_gestor_final
                                              AND i.id <> p_usuario AND i.ativo), 0) + 1
       WHERE id = p_usuario;
    END IF;
  END IF;

  IF v_irmaos IS NOT NULL THEN
    v_n := coalesce(cardinality(v_irmaos), 0);
    IF v_n < 1 OR v_n > 200
       OR EXISTS (SELECT 1 FROM unnest(v_irmaos) x WHERE x IS NULL)
       OR (SELECT count(DISTINCT x) FROM unnest(v_irmaos) x) <> v_n
       OR NOT (p_usuario = ANY (v_irmaos)) THEN
      RAISE EXCEPTION 'Lista de irmãos inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'organograma_irmaos_invalidos';
    END IF;
    -- Todos precisam ser pessoas ativas (não de serviço) sob o mesmo gestor final.
    IF EXISTS (
         SELECT 1 FROM unnest(v_irmaos) x
          WHERE NOT EXISTS (SELECT 1 FROM core.usuario i
                             WHERE i.id = x AND i.ativo AND NOT equipe.gestao_conta_de_servico(i.email)
                               AND i.gestor_id IS NOT DISTINCT FROM v_gestor_final)) THEN
      RAISE EXCEPTION 'Os irmãos precisam ser pessoas ativas do mesmo gestor' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'organograma_irmaos_invalidos';
    END IF;
    UPDATE core.usuario u
       SET ordem_organograma = o.pos
      FROM unnest(v_irmaos) WITH ORDINALITY AS o(id, pos)
     WHERE u.id = o.id AND u.ordem_organograma <> o.pos;
  END IF;

  IF p_posicao_informada THEN
    IF (p_x IS NULL) <> (p_y IS NULL) THEN
      RAISE EXCEPTION 'Posição incompleta' USING ERRCODE = 'check_violation', CONSTRAINT = 'usuario_organograma_posicao_par';
    END IF;
    -- A faixa é conferida pela própria constraint da coluna (NaN e infinito também caem fora).
    UPDATE core.usuario SET organograma_x = p_x, organograma_y = p_y WHERE id = p_usuario;
  END IF;

  PERFORM auditoria.registrar('equipe.organograma_mover', 'core.usuario', p_usuario::text,
    jsonb_build_object('usuario_id', p_usuario, 'gestor_de', v_gestor_de, 'gestor_para', v_gestor_final,
                       'irmaos', coalesce(cardinality(v_irmaos), 0), 'posicao', p_posicao_informada));
END
$fn$;

-- Grava a posição livre de várias pessoas numa transação só (botão "Auto-organizar"). Arrays paralelos: p_xs[i]/p_ys[i]
-- são a posição de p_ids[i]; os dois NULL devolvem a pessoa ao layout automático. A regra por pessoa é a do mover (só
-- chefia/deputado; auditor e admin intocáveis; chefia e deputado só o deputado move): a tela só manda quem a sessão pode mexer.
CREATE FUNCTION equipe.organograma_posicoes(p_ids uuid[], p_xs double precision[], p_ys double precision[])
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid;
  v_deputado boolean;
  v_n integer := coalesce(cardinality(p_ids), 0);
  v_alvo core.usuario%ROWTYPE;
  v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(7011, 0);
  v_ator := equipe.gestao_exigir();
  v_deputado := app.usuario_tem_papel(v_ator, 'deputado');
  IF v_n < 1 OR v_n > 200 OR cardinality(p_xs) IS DISTINCT FROM v_n OR cardinality(p_ys) IS DISTINCT FROM v_n
     OR EXISTS (SELECT 1 FROM unnest(p_ids) x WHERE x IS NULL)
     OR (SELECT count(DISTINCT x) FROM unnest(p_ids) x) <> v_n THEN
    RAISE EXCEPTION 'Lista de posições inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'organograma_posicoes_invalidas';
  END IF;
  FOREACH v_id IN ARRAY p_ids LOOP
    SELECT * INTO v_alvo FROM core.usuario u WHERE u.id = v_id FOR UPDATE;
    IF NOT FOUND OR equipe.gestao_conta_de_servico(v_alvo.email) THEN
      RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
    END IF;
    IF NOT v_alvo.ativo THEN
      RAISE EXCEPTION 'O organograma só move pessoa ativa' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'organograma_usuario_inativo';
    END IF;
    IF equipe.gestao_protegido(v_id) OR (equipe.gestao_eh_chefe(v_id) AND v_id <> v_ator AND NOT v_deputado) THEN
      RAISE EXCEPTION 'Sem permissão para posicionar esta pessoa' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;
  -- Antes do UPDATE em lote: x sem y (ou o contrário) é recusado com o código fixo, não pelo CHECK genérico.
  IF EXISTS (SELECT 1 FROM unnest(p_xs, p_ys) AS p(x, y) WHERE (p.x IS NULL) <> (p.y IS NULL)) THEN
    RAISE EXCEPTION 'Posição incompleta' USING ERRCODE = 'check_violation', CONSTRAINT = 'usuario_organograma_posicao_par';
  END IF;
  UPDATE core.usuario u SET organograma_x = p.x, organograma_y = p.y
    FROM unnest(p_ids, p_xs, p_ys) AS p(id, x, y)
   WHERE u.id = p.id;
  PERFORM auditoria.registrar('equipe.organograma_posicoes', 'core.usuario', NULL,
    jsonb_build_object('pessoas', v_n));
  RETURN v_n;
END
$fn$;

REVOKE ALL ON FUNCTION equipe.organograma_edicao(),
  equipe.organograma_mover(uuid, boolean, uuid, uuid[], boolean, double precision, double precision),
  equipe.organograma_posicoes(uuid[], double precision[], double precision[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.organograma_edicao(),
  equipe.organograma_mover(uuid, boolean, uuid, uuid[], boolean, double precision, double precision),
  equipe.organograma_posicoes(uuid[], double precision[], double precision[]) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- B) Encaminhamento de itens internos
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE equipe.mensagem
  ADD COLUMN ref_tipo text CONSTRAINT mensagem_ref_tipo_valido CHECK (ref_tipo IN ('card', 'protocolo', 'cidadao', 'pauta')),
  ADD COLUMN ref_id uuid,
  ADD CONSTRAINT mensagem_ref_coerente CHECK ((ref_tipo IS NULL) = (ref_id IS NULL));
-- Item encaminhado pode ir sem comentário: o texto vazio só vale quando há referência.
ALTER TABLE equipe.mensagem DROP CONSTRAINT mensagem_texto_tamanho;
ALTER TABLE equipe.mensagem ADD CONSTRAINT mensagem_texto_tamanho CHECK (
  length(texto) <= 1000 AND (length(btrim(texto)) >= 1 OR ref_tipo IS NOT NULL));
CREATE INDEX mensagem_ref_idx ON equipe.mensagem (ref_tipo, ref_id) WHERE ref_id IS NOT NULL;
COMMENT ON COLUMN equipe.mensagem.ref_id IS
  'Item encaminhado (card, protocolo, cidadão ou pauta). Só o ponteiro: a prévia é resolvida na leitura, sob o acesso de quem lê.';

-- Uma regra só de "esta pessoa vê este item". Interna (sem GRANT).
CREATE FUNCTION equipe._pode_ver_item(p_usuario uuid, p_tipo text, p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce((
    SELECT u.ativo AND CASE p_tipo
      WHEN 'card' THEN mesa.usuario_ve_card(p_usuario, p_id)
      WHEN 'protocolo' THEN EXISTS (SELECT 1 FROM atendimento.demanda d WHERE d.id = p_id)
        AND (app.usuario_tem_papel(p_usuario, 'chefia') OR app.usuario_tem_papel(p_usuario, 'deputado')
             OR EXISTS (SELECT 1 FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                         WHERE m.usuario_id = p_usuario AND m.ativo AND a.codigo IN ('atendimento', 'articulacao')))
      WHEN 'cidadao' THEN EXISTS (SELECT 1 FROM crm.pessoa c WHERE c.id = p_id)
        AND (app.usuario_tem_papel(p_usuario, 'chefia') OR app.usuario_tem_papel(p_usuario, 'deputado')
             OR EXISTS (SELECT 1 FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                         WHERE m.usuario_id = p_usuario AND m.ativo AND a.codigo IN ('atendimento', 'articulacao')))
      WHEN 'pauta' THEN EXISTS (SELECT 1 FROM social.pauta_radar r WHERE r.id = p_id)
      ELSE false
    END
      FROM core.usuario u WHERE u.id = p_usuario), false)
$fn$;
REVOKE ALL ON FUNCTION equipe._pode_ver_item(uuid, text, uuid) FROM PUBLIC;

-- Encaminha. Destino: p_destinatario (direta), p_area (recado de área) ou nenhum (mural). Devolve o id da mensagem.
-- Falhas (todas sem dado do item): sem acesso de quem envia = P0002 (o mesmo "não encontrado" de item inexistente);
-- destinatário sem acesso = check encaminhar_destinatario_sem_acesso; canal com alguém sem acesso = encaminhar_canal_sem_acesso.
CREATE FUNCTION equipe.encaminhar(p_tipo text, p_id uuid, p_destinatario uuid, p_area uuid, p_comentario text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_texto text := coalesce(btrim(p_comentario), '');
  v_novo uuid;
BEGIN
  PERFORM equipe.exigir_observador();
  IF p_tipo IS NULL OR p_tipo NOT IN ('card', 'protocolo', 'cidadao', 'pauta') OR p_id IS NULL
     OR (p_destinatario IS NOT NULL AND p_area IS NOT NULL)
     OR char_length(v_texto) > 500 OR v_texto ~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]' THEN
    RAISE EXCEPTION 'Encaminhamento inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'encaminhar_invalido';
  END IF;
  IF NOT equipe._pode_ver_item(v_ator, p_tipo, p_id) THEN
    RAISE EXCEPTION 'Item não encontrado' USING ERRCODE = 'no_data_found';
  END IF;

  IF p_destinatario IS NOT NULL THEN
    IF p_destinatario = v_ator OR NOT equipe.usuario_ativo(p_destinatario) THEN
      RAISE EXCEPTION 'Destinatário inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'mensagem_sem_autoenvio';
    END IF;
    IF NOT equipe._pode_ver_item(p_destinatario, p_tipo, p_id) THEN
      RAISE EXCEPTION 'O destinatário não tem acesso a este item' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'encaminhar_destinatario_sem_acesso';
    END IF;
  ELSE
    IF p_area IS NOT NULL AND NOT equipe.pode_ver_mensagem(v_ator, v_ator, NULL, p_area) THEN
      RAISE EXCEPTION 'Sem acesso à área' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- Canal (área ou mural): TODA pessoa que veria a mensagem precisa ver o item.
    IF EXISTS (SELECT 1 FROM core.usuario v
                WHERE v.ativo AND NOT equipe.gestao_conta_de_servico(v.email)
                  AND equipe.pode_ver_mensagem(v.id, v_ator, NULL, p_area)
                  AND NOT equipe._pode_ver_item(v.id, p_tipo, p_id)) THEN
      RAISE EXCEPTION 'Há quem veja este canal sem acesso ao item' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'encaminhar_canal_sem_acesso';
    END IF;
  END IF;

  INSERT INTO equipe.mensagem (autor_id, destinatario_id, area_id, texto, ref_tipo, ref_id)
  VALUES (v_ator, p_destinatario, p_area, v_texto, p_tipo, p_id)
  RETURNING id INTO v_novo;
  RETURN v_novo;
END
$fn$;

-- Quem pode receber este item em conversa direta: colegas ativos com acesso real (a tela só mostra estes).
CREATE FUNCTION equipe.encaminhar_destinatarios(p_tipo text, p_id uuid)
RETURNS TABLE (o_id uuid, o_nome text, o_handle text, o_avatar_versao integer, o_nivel text, o_titulo_cargo text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := app.usuario_atual();
BEGIN
  PERFORM equipe.exigir_observador();
  IF p_tipo IS NULL OR p_tipo NOT IN ('card', 'protocolo', 'cidadao', 'pauta') OR p_id IS NULL THEN
    RAISE EXCEPTION 'Encaminhamento inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'encaminhar_invalido';
  END IF;
  IF NOT equipe._pode_ver_item(v_ator, p_tipo, p_id) THEN
    RAISE EXCEPTION 'Item não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN QUERY
  SELECT p.id, p.nome, pf.handle, p.avatar_versao, c.o_nivel, u.titulo_cargo
    FROM core.pessoa p
    JOIN core.usuario u ON u.id = p.id
    LEFT JOIN core.perfil pf ON pf.usuario_id = p.id
    CROSS JOIN LATERAL equipe._cargo(p.id) c
   WHERE u.ativo AND NOT equipe.gestao_conta_de_servico(u.email) AND p.id <> v_ator
     AND equipe._pode_ver_item(p.id, p_tipo, p_id)
   ORDER BY lower(p.nome), p.id;
END
$fn$;

-- Prévia segura, na leitura, sob o acesso de QUEM LÊ. Sem acesso ou item inexistente: o_disponivel = false e nada mais.
-- CRM30: nunca nome nem contato (o nome só existe cifrado no app); só categoria e situação.
CREATE FUNCTION equipe.referencias_previas(p_tipos text[], p_ids uuid[])
RETURNS TABLE (o_tipo text, o_id uuid, o_disponivel boolean, o_titulo text, o_subtitulo text, o_status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := app.usuario_atual();
BEGIN
  PERFORM equipe.exigir_observador();
  IF cardinality(p_tipos) IS DISTINCT FROM cardinality(p_ids) OR cardinality(p_ids) > 100 THEN
    RAISE EXCEPTION 'Referências inválidas' USING ERRCODE = 'check_violation', CONSTRAINT = 'encaminhar_invalido';
  END IF;
  RETURN QUERY
  SELECT r.tipo, r.id, ok.v,
         CASE WHEN ok.v THEN CASE r.tipo
           WHEN 'card' THEN (SELECT t.titulo FROM mesa.tarefa t WHERE t.id = r.id)
           WHEN 'protocolo' THEN (SELECT d.protocolo FROM atendimento.demanda d WHERE d.id = r.id)
           WHEN 'cidadao' THEN 'Cidadão do CRM30'
           WHEN 'pauta' THEN (SELECT s.titulo FROM social.pauta_radar s WHERE s.id = r.id)
         END END,
         CASE WHEN ok.v THEN CASE r.tipo
           WHEN 'card' THEN (SELECT a.nome FROM mesa.tarefa t JOIN core.area a ON a.id = t.area_id WHERE t.id = r.id)
           WHEN 'protocolo' THEN (SELECT d.tema FROM atendimento.demanda d WHERE d.id = r.id)
           WHEN 'cidadao' THEN (SELECT c.categoria FROM crm.pessoa c WHERE c.id = r.id)
           WHEN 'pauta' THEN (SELECT s.fonte_nome FROM social.pauta_radar s WHERE s.id = r.id)
         END END,
         CASE WHEN ok.v THEN CASE r.tipo
           WHEN 'card' THEN (SELECT t.status FROM mesa.tarefa t WHERE t.id = r.id)
           WHEN 'protocolo' THEN (SELECT d.status_publico FROM atendimento.demanda d WHERE d.id = r.id)
           WHEN 'cidadao' THEN (SELECT c.situacao FROM crm.pessoa c WHERE c.id = r.id)
           WHEN 'pauta' THEN (SELECT s.status FROM social.pauta_radar s WHERE s.id = r.id)
         END END
    FROM unnest(p_tipos, p_ids) AS r(tipo, id)
   CROSS JOIN LATERAL (SELECT equipe._pode_ver_item(v_ator, r.tipo, r.id) AS v) ok;
END
$fn$;

REVOKE ALL ON FUNCTION equipe.encaminhar(text, uuid, uuid, uuid, text), equipe.encaminhar_destinatarios(text, uuid),
  equipe.referencias_previas(text[], uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.encaminhar(text, uuid, uuid, uuid, text), equipe.encaminhar_destinatarios(text, uuid),
  equipe.referencias_previas(text[], uuid[]) TO app_api;

-- A auditoria da mensagem passa a levar também o TIPO e o id do item (ponteiro, nunca título nem texto).
CREATE OR REPLACE FUNCTION equipe.mensagem_depois() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_alvo uuid;
BEGIN
  PERFORM auditoria.registrar(
    'equipe.mensagem_enviar', 'equipe.mensagem', NEW.id::text,
    jsonb_strip_nulls(jsonb_build_object(
      'escopo', CASE WHEN NEW.destinatario_id IS NOT NULL THEN 'direta'
                     WHEN NEW.area_id IS NOT NULL THEN 'area' ELSE 'mural' END,
      'autor_id', NEW.autor_id, 'destinatario_id', NEW.destinatario_id, 'area_id', NEW.area_id,
      'ref_tipo', NEW.ref_tipo, 'ref_id', NEW.ref_id)));
  IF NEW.destinatario_id IS NOT NULL THEN
    PERFORM equipe.notificar_mensagem(NEW.destinatario_id, 'mensagem', NEW.id, NEW.autor_id);
  ELSE
    FOR v_alvo IN
      SELECT p.usuario_id
        FROM core.perfil p
       WHERE p.handle IN (SELECT DISTINCT m[1]
                            FROM regexp_matches(lower(NEW.texto), '(?:^|[^a-z0-9._-])@([a-z0-9][a-z0-9._-]{1,28}[a-z0-9])', 'g') AS m)
         AND p.usuario_id <> NEW.autor_id
         AND equipe.pode_ver_mensagem(p.usuario_id, NEW.autor_id, NEW.destinatario_id, NEW.area_id)
       ORDER BY p.usuario_id
       LIMIT 10
    LOOP
      PERFORM equipe.notificar_mensagem(v_alvo, 'mencao_mural', NEW.id, NEW.autor_id);
    END LOOP;
  END IF;
  RETURN NULL;
END
$fn$;
