-- 0061 — Disk30: um protocolo, um card VIVO (PR #114).
--
-- Antes, qualquer card (mesmo cancelado, que é terminal) prendia o protocolo em 'encaminhada' para sempre. Agora o
-- card cancelado continua ligado ao protocolo (histórico e dossiê do CRM30) e não conta para a unicidade: a equipe
-- pode encaminhar para um card novo. Assinaturas e privilégios não mudam (CREATE OR REPLACE preserva os GRANTs).
--
-- cards_vinculados() passa a devolver o card vivo primeiro; quem quer "o card do protocolo" pega a primeira linha.

DROP INDEX mesa.tarefa_demanda_unica_idx;
CREATE UNIQUE INDEX tarefa_demanda_unica_idx ON mesa.tarefa (demanda_id)
  WHERE demanda_id IS NOT NULL AND status <> 'cancelado';

CREATE OR REPLACE FUNCTION atendimento.encaminhar_para_mesa(
  p_demanda_id       uuid,
  p_area_id          uuid,
  p_titulo           text,
  p_descricao        text DEFAULT '',
  p_prioridade       text DEFAULT 'media',
  p_prazo_conclusao  date DEFAULT NULL,
  p_responsavel_id   uuid DEFAULT NULL,
  p_areas_apoio_ids  uuid[] DEFAULT '{}',
  p_envolvidos_ids   uuid[] DEFAULT '{}'
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_status text;
  v_titulo text;
  v_tipo_id uuid;
  v_card_id uuid;
  v_apoio uuid[];
  v_envolvidos uuid[];
BEGIN
  IF v_ator IS NULL THEN
    RAISE EXCEPTION 'Encaminhamento exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (app.tem_papel('chefia') OR app.escreve_disk30()) THEN
    RAISE EXCEPTION 'Sem permissão para encaminhar demanda' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT d.status_publico INTO v_status
    FROM atendimento.demanda d
   WHERE d.id = p_demanda_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Demanda não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_status = 'arquivada' THEN
    RAISE EXCEPTION 'Demanda arquivada não pode ser encaminhada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'demanda_arquivada_sem_encaminhar';
  END IF;
  IF EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.demanda_id = p_demanda_id AND t.status <> 'cancelado') THEN
    RAISE EXCEPTION 'A demanda já tem card no Flow30 (um protocolo, um card)'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'tarefa_demanda_unica';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM core.area a WHERE a.id = p_area_id AND a.ativa) THEN
    RAISE EXCEPTION 'Área de destino inexistente ou inativa' USING ERRCODE = 'foreign_key_violation';
  END IF;

  v_titulo := btrim(coalesce(p_titulo, ''));
  IF length(v_titulo) < 1 OR length(v_titulo) > 200 THEN
    RAISE EXCEPTION 'Título operacional inválido'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tarefa_titulo_invalido';
  END IF;
  IF p_prioridade NOT IN ('baixa', 'media', 'alta', 'urgente') THEN
    RAISE EXCEPTION 'Prioridade inválida'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tarefa_prioridade_valida';
  END IF;
  IF p_responsavel_id IS NOT NULL AND NOT mesa.pode_ser_responsavel(p_responsavel_id, p_area_id) THEN
    RAISE EXCEPTION 'Responsável fora da área de destino'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tarefa_responsavel_invalido';
  END IF;

  SELECT coalesce(array_agg(DISTINCT x), '{}'::uuid[]) INTO v_apoio
    FROM unnest(coalesce(p_areas_apoio_ids, '{}'::uuid[])) x WHERE x IS NOT NULL AND x <> p_area_id;
  IF cardinality(v_apoio) > 8
     OR (SELECT count(*) FROM core.area a WHERE a.id = ANY (v_apoio) AND a.ativa) <> cardinality(v_apoio) THEN
    RAISE EXCEPTION 'Áreas de apoio inválidas' USING ERRCODE = 'foreign_key_violation';
  END IF;
  SELECT coalesce(array_agg(DISTINCT x), '{}'::uuid[]) INTO v_envolvidos
    FROM unnest(coalesce(p_envolvidos_ids, '{}'::uuid[])) x WHERE x IS NOT NULL AND x <> v_ator;
  IF cardinality(v_envolvidos) > 20
     OR (SELECT count(*) FROM core.usuario u WHERE u.id = ANY (v_envolvidos) AND u.ativo) <> cardinality(v_envolvidos) THEN
    RAISE EXCEPTION 'Pessoas envolvidas inválidas' USING ERRCODE = 'foreign_key_violation';
  END IF;

  -- A equipe do atendimento acompanha o card que criou: a área de atendimento entra como apoio (só leitura) quando o
  -- destino é outra área.
  IF p_area_id <> app.id_area('atendimento') THEN
    v_apoio := (SELECT array_agg(DISTINCT x) FROM unnest(v_apoio || app.id_area('atendimento')) x);
  END IF;

  -- Se o destino for a própria área de atendimento, aplica o tipo padrão 'Demanda de cidadão' (exige_revisao = true).
  IF p_area_id = app.id_area('atendimento') THEN
    SELECT td.id INTO v_tipo_id
      FROM mesa.tipo_demanda td
      JOIN mesa.politica_sla ps ON ps.id = td.politica_sla_id
     WHERE td.area_id = p_area_id AND ps.nome = 'atendimento_demanda'
     LIMIT 1;
  END IF;

  -- O card espelho nasce 'interno': contato e endereço do cidadão ficam cifrados em atendimento.contato, nunca no card.
  INSERT INTO mesa.tarefa (
    titulo, descricao, area_id, tipo_demanda_id, origem, demanda_id, responsavel_id,
    status, prioridade, prazo_interno, confidencialidade, criado_por
  ) VALUES (
    v_titulo, coalesce(p_descricao, ''), p_area_id, v_tipo_id, 'demanda', p_demanda_id, p_responsavel_id,
    'backlog', p_prioridade, p_prazo_conclusao, 'interno', v_ator
  )
  RETURNING id INTO v_card_id;

  INSERT INTO mesa.compartilhamento (tarefa_id, area_id, compartilhado_por)
  SELECT v_card_id, x, v_ator FROM unnest(v_apoio) x;
  INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por)
  SELECT v_card_id, x, v_ator FROM unnest(v_envolvidos) x;

  IF v_status IN ('recebida', 'em_analise') THEN
    UPDATE atendimento.demanda SET status_publico = 'encaminhada' WHERE id = p_demanda_id;
  END IF;

  INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id, card_id)
  VALUES (p_demanda_id, 'encaminhada', v_ator, v_card_id);

  PERFORM auditoria.registrar(
    'atendimento.demanda_encaminhar',
    'atendimento.demanda',
    p_demanda_id::text,
    jsonb_build_object(
      'card_id', v_card_id,
      'area_id', p_area_id,
      'confidencialidade', 'interno',
      'prioridade', p_prioridade,
      'tem_responsavel', p_responsavel_id IS NOT NULL,
      'areas_apoio', cardinality(v_apoio),
      'envolvidos', cardinality(v_envolvidos)
    )
  );
  RETURN v_card_id;
END
$fn$;

CREATE OR REPLACE FUNCTION atendimento.atualizar_vinculo_flow(
  p_demanda_id      uuid,
  p_areas_apoio_ids uuid[] DEFAULT '{}',
  p_envolvidos_ids  uuid[] DEFAULT '{}'
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_card uuid;
  v_area uuid;
  v_conf text;
  v_apoio uuid[];
  v_envolvidos uuid[];
  v_novas_areas integer;
  v_novas_pessoas integer;
BEGIN
  IF v_ator IS NULL THEN
    RAISE EXCEPTION 'Vínculo com o Flow30 exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (app.tem_papel('chefia') OR app.escreve_disk30()) THEN
    RAISE EXCEPTION 'Sem permissão para alterar o vínculo com o Flow30' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT t.id, t.area_id, t.confidencialidade INTO v_card, v_area, v_conf
    FROM mesa.tarefa t WHERE t.demanda_id = p_demanda_id AND t.status <> 'cancelado' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A demanda ainda não tem card no Flow30' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_conf <> 'interno' THEN
    RAISE EXCEPTION 'Card restrito não aceita áreas de apoio nem envolvidos'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'convite_card_apenas_interno';
  END IF;

  SELECT coalesce(array_agg(DISTINCT x), '{}'::uuid[]) INTO v_apoio
    FROM unnest(coalesce(p_areas_apoio_ids, '{}'::uuid[])) x WHERE x IS NOT NULL AND x <> v_area;
  IF (SELECT count(*) FROM core.area a WHERE a.id = ANY (v_apoio) AND a.ativa) <> cardinality(v_apoio) THEN
    RAISE EXCEPTION 'Áreas de apoio inválidas' USING ERRCODE = 'foreign_key_violation';
  END IF;
  SELECT coalesce(array_agg(DISTINCT x), '{}'::uuid[]) INTO v_envolvidos
    FROM unnest(coalesce(p_envolvidos_ids, '{}'::uuid[])) x WHERE x IS NOT NULL AND x <> v_ator;
  IF (SELECT count(*) FROM core.usuario u WHERE u.id = ANY (v_envolvidos) AND u.ativo) <> cardinality(v_envolvidos) THEN
    RAISE EXCEPTION 'Pessoas envolvidas inválidas' USING ERRCODE = 'foreign_key_violation';
  END IF;

  PERFORM pg_advisory_xact_lock(7007, hashtext(v_card::text));
  IF (SELECT count(*) FROM mesa.convite_card c WHERE c.tarefa_id = v_card)
     + (SELECT count(*) FROM unnest(v_envolvidos) x
         WHERE NOT EXISTS (SELECT 1 FROM mesa.convite_card c WHERE c.tarefa_id = v_card AND c.usuario_id = x)) > 20 THEN
    RAISE EXCEPTION 'Limite de 20 convites por card'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'convite_card_teto_por_card';
  END IF;

  WITH novas AS (
    INSERT INTO mesa.compartilhamento (tarefa_id, area_id, compartilhado_por)
    SELECT v_card, x, v_ator FROM unnest(v_apoio) x
    ON CONFLICT DO NOTHING RETURNING 1)
  SELECT count(*) INTO v_novas_areas FROM novas;
  WITH novos AS (
    INSERT INTO mesa.convite_card (tarefa_id, usuario_id, concedido_por)
    SELECT v_card, x, v_ator FROM unnest(v_envolvidos) x
    ON CONFLICT DO NOTHING RETURNING 1)
  SELECT count(*) INTO v_novas_pessoas FROM novos;

  IF v_novas_areas + v_novas_pessoas > 0 THEN
    INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id, card_id, nota)
    VALUES (p_demanda_id, 'flow_vinculo', v_ator, v_card,
            format('Flow30: %s área(s) de apoio e %s pessoa(s) envolvida(s) incluída(s)', v_novas_areas, v_novas_pessoas));
    PERFORM auditoria.registrar(
      'atendimento.vinculo_flow_atualizar', 'atendimento.demanda', p_demanda_id::text,
      jsonb_build_object('card_id', v_card, 'areas_apoio', v_novas_areas, 'envolvidos', v_novas_pessoas));
  END IF;
  RETURN v_card;
END
$fn$;

CREATE OR REPLACE FUNCTION atendimento.cards_vinculados(p_demanda_id uuid)
RETURNS TABLE (
  id               uuid,
  titulo           text,
  area_id          uuid,
  area_nome        text,
  status           text,
  prioridade       text,
  prazo_conclusao  date,
  responsavel_id   uuid,
  responsavel_nome text,
  areas_apoio      jsonb,
  envolvidos       jsonb,
  pode_abrir       boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
BEGIN
  IF v_ator IS NULL
     OR NOT (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.area_disk30()) THEN
    RAISE EXCEPTION 'Sem permissão para consultar cards vinculados' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT t.id,
         t.titulo,
         t.area_id,
         a.nome AS area_nome,
         t.status,
         t.prioridade,
         coalesce(t.prazo_externo, t.prazo_interno, t.sla_vence_em) AS prazo_conclusao,
         t.responsavel_id,
         pr.nome AS responsavel_nome,
         coalesce((SELECT jsonb_agg(jsonb_build_object('id', ca.id, 'nome', ca.nome) ORDER BY ca.nome)
                     FROM mesa.compartilhamento c JOIN core.area ca ON ca.id = c.area_id
                    WHERE c.tarefa_id = t.id), '[]'::jsonb) AS areas_apoio,
         coalesce((SELECT jsonb_agg(jsonb_build_object('id', pe.id, 'nome', pe.nome) ORDER BY pe.nome)
                     FROM mesa.convite_card cv JOIN core.pessoa pe ON pe.id = cv.usuario_id
                    WHERE cv.tarefa_id = t.id), '[]'::jsonb) AS envolvidos,
         mesa.usuario_ve_card(v_ator, t.id) AS pode_abrir
    FROM mesa.tarefa t
    JOIN core.area a ON a.id = t.area_id
    LEFT JOIN core.pessoa pr ON pr.id = t.responsavel_id
   WHERE t.demanda_id = p_demanda_id
   ORDER BY (t.status = 'cancelado'), t.criado_em DESC, t.id DESC;
END
$fn$;

CREATE OR REPLACE FUNCTION atendimento.ingerir_entrada_automatica(
  p_canal                text,
  p_origem_externa_id    text,
  p_demanda_id           uuid,
  p_relato               text,
  p_municipio_ibge       text,
  p_bairro               text,
  p_tema                 text,
  p_orgao_rj_id          uuid,
  p_codigo_consulta_hash bytea,
  p_ip_hash              bytea,
  p_contato_id           uuid,
  p_nome_cifrado         bytea,
  p_telefone_cifrado     bytea,
  p_email_cifrado        bytea,
  p_telefone_idx         bytea,
  p_email_idx            bytea,
  p_chave_versao         smallint,
  p_indice_versao        smallint,
  p_dek_cifrada          bytea,
  p_logradouro_cifrado   bytea DEFAULT NULL,
  p_complemento_cifrado  bytea DEFAULT NULL,
  p_cep_cifrado          bytea DEFAULT NULL,
  p_termos               bytea[] DEFAULT NULL
) RETURNS TABLE (r_demanda_id uuid, r_protocolo text, r_card_id uuid, r_duplicada boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_entrada   uuid := gen_random_uuid();
  v_protocolo text;
  v_card      uuid;
  v_area      uuid;
  v_tipo      uuid;
  v_sistema   uuid;
  v_rotulo    text;
  v_relato    text := btrim(coalesce(p_relato, ''));
  v_termos    bytea[] := coalesce(p_termos, '{}'::bytea[]);
  v_tem_contato boolean;
  v_teto      integer;
BEGIN
  IF app.usuario_atual() IS NOT NULL THEN
    RAISE EXCEPTION 'A entrada automática é caminho de serviço, não de uma sessão de pessoa'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_canal IS NULL OR p_canal NOT IN ('formulario', 'email', 'whatsapp_business') THEN
    RAISE EXCEPTION 'Canal inválido' USING ERRCODE = 'check_violation';
  END IF;
  IF p_canal <> 'formulario' AND p_origem_externa_id IS NULL THEN
    RAISE EXCEPTION 'E-mail e WhatsApp exigem a origem externa (idempotência)' USING ERRCODE = 'check_violation';
  END IF;
  IF p_origem_externa_id IS NOT NULL AND length(p_origem_externa_id) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'Origem externa inválida' USING ERRCODE = 'check_violation';
  END IF;
  IF length(v_relato) NOT BETWEEN 3 AND 8000 THEN
    RAISE EXCEPTION 'Relato inválido' USING ERRCODE = 'check_violation';
  END IF;
  IF p_demanda_id IS NULL
     OR p_codigo_consulta_hash IS NULL OR octet_length(p_codigo_consulta_hash) <> 32
     OR (p_ip_hash IS NOT NULL AND octet_length(p_ip_hash) <> 32) THEN
    RAISE EXCEPTION 'Identificador ou hash inválido' USING ERRCODE = 'check_violation';
  END IF;
  IF p_municipio_ibge IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM core.municipio_rj m WHERE m.ibge = p_municipio_ibge) THEN
    RAISE EXCEPTION 'Município fora do RJ' USING ERRCODE = 'check_violation';
  END IF;
  IF p_orgao_rj_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM core.orgao_rj o WHERE o.id = p_orgao_rj_id AND o.ativo) THEN
    RAISE EXCEPTION 'Órgão inexistente ou inativo' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF cardinality(v_termos) > 24
     OR EXISTS (SELECT 1 FROM unnest(v_termos) t WHERE t IS NULL OR octet_length(t) <> 32) THEN
    RAISE EXCEPTION 'Termos de busca inválidos' USING ERRCODE = 'check_violation';
  END IF;

  v_tem_contato := num_nonnulls(p_nome_cifrado, p_telefone_cifrado, p_email_cifrado,
                                p_logradouro_cifrado, p_complemento_cifrado, p_cep_cifrado) > 0;
  IF v_tem_contato AND (p_contato_id IS NULL OR p_dek_cifrada IS NULL OR p_chave_versao IS NULL
                        OR p_indice_versao IS NULL) THEN
    RAISE EXCEPTION 'Contato sem envelope de cifra' USING ERRCODE = 'check_violation';
  END IF;

  v_area := app.id_area('atendimento');
  v_rotulo := CASE p_canal WHEN 'formulario' THEN 'Formulário' WHEN 'email' THEN 'E-mail' ELSE 'WhatsApp' END;

  -- Idempotência: o mesmo Message-ID / wamid, reenviado ou em corrida, devolve o protocolo que já existe.
  IF p_origem_externa_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('entrada:' || p_canal || ':' || p_origem_externa_id, 0));
    SELECT e.demanda_id, d.protocolo INTO r_demanda_id, r_protocolo
      FROM atendimento.entrada e
      JOIN atendimento.demanda d ON d.id = e.demanda_id
     WHERE e.canal = p_canal AND e.origem_externa_id = p_origem_externa_id AND e.status = 'promovida';
    IF FOUND THEN
      SELECT t.id INTO r_card_id FROM mesa.tarefa t
       WHERE t.demanda_id = r_demanda_id AND t.status <> 'cancelado';
      r_duplicada := true;
      RETURN NEXT;
      RETURN;
    END IF;
  END IF;

  -- Teto de entradas por hora, no banco (vale para todas as réplicas da API): por IP (em hash) e por canal.
  IF p_ip_hash IS NOT NULL AND (
       SELECT count(*) FROM atendimento.entrada e
        WHERE e.ip_hash = p_ip_hash AND e.recebida_em > now() - interval '1 hour' AND e.status <> 'erro') >= 5 THEN
    RAISE EXCEPTION 'Limite de envios por hora atingido' USING ERRCODE = 'configuration_limit_exceeded';
  END IF;
  v_teto := CASE p_canal WHEN 'formulario' THEN 200 ELSE 600 END;
  IF (SELECT count(*) FROM atendimento.entrada e
       WHERE e.canal = p_canal AND e.recebida_em > now() - interval '1 hour' AND e.status <> 'erro') >= v_teto THEN
    RAISE EXCEPTION 'Limite do canal por hora atingido' USING ERRCODE = 'configuration_limit_exceeded';
  END IF;

  v_protocolo := atendimento.novo_protocolo();

  INSERT INTO atendimento.entrada (id, protocolo, codigo_consulta_hash, payload, ip_hash, status, canal, origem_externa_id)
  VALUES (v_entrada, v_protocolo, p_codigo_consulta_hash,
          jsonb_build_object('canal', p_canal, 'tamanho_relato', length(v_relato), 'tem_contato', v_tem_contato),
          p_ip_hash, 'nova', p_canal, p_origem_externa_id);

  PERFORM set_config('app.andamento_nota_inicial', 'Recebida automaticamente via ' || v_rotulo, true);
  INSERT INTO atendimento.demanda
    (id, entrada_id, protocolo, codigo_consulta_hash, canal, municipio_ibge, bairro, tema, relato, orgao_rj_id)
  VALUES (p_demanda_id, v_entrada, v_protocolo, p_codigo_consulta_hash, p_canal, p_municipio_ibge,
          left(nullif(btrim(coalesce(p_bairro, '')), ''), 120),
          left(nullif(btrim(coalesce(p_tema, '')), ''), 120),
          v_relato, p_orgao_rj_id);
  PERFORM set_config('app.andamento_nota_inicial', '', true);

  IF v_tem_contato THEN
    INSERT INTO atendimento.contato (
      id, demanda_id, nome_cifrado, telefone_cifrado, email_cifrado,
      telefone_idx, email_idx, chave_versao, indice_versao, dek_cifrada,
      logradouro_cifrado, complemento_cifrado, cep_cifrado
    ) VALUES (
      p_contato_id, p_demanda_id, p_nome_cifrado, p_telefone_cifrado, p_email_cifrado,
      p_telefone_idx, p_email_idx, p_chave_versao, p_indice_versao, p_dek_cifrada,
      p_logradouro_cifrado, p_complemento_cifrado, p_cep_cifrado
    );
    INSERT INTO atendimento.contato_termo_idx (demanda_id, termo_idx)
    SELECT DISTINCT p_demanda_id, t FROM unnest(v_termos) t;
    PERFORM auditoria.registrar(
      'contato.registrar', 'atendimento.contato', p_demanda_id::text,
      jsonb_build_object('tem_nome', p_nome_cifrado IS NOT NULL, 'tem_telefone', p_telefone_cifrado IS NOT NULL,
                         'tem_email', p_email_cifrado IS NOT NULL,
                         'tem_endereco', num_nonnulls(p_logradouro_cifrado, p_complemento_cifrado, p_cep_cifrado) > 0));
  END IF;

  -- Card 1:1 na triagem do Atendimento: título só com protocolo e canal, descrição sem relato nem contato.
  SELECT td.id INTO v_tipo
    FROM mesa.tipo_demanda td
    JOIN mesa.politica_sla ps ON ps.id = td.politica_sla_id
   WHERE td.area_id = v_area AND ps.nome = 'atendimento_demanda'
   LIMIT 1;
  SELECT u.id INTO v_sistema FROM core.usuario u WHERE u.email = 'entrada-automatica@sistema.invalid';
  IF v_sistema IS NULL THEN
    RAISE EXCEPTION 'Conta de serviço da entrada automática ausente' USING ERRCODE = 'no_data_found';
  END IF;

  INSERT INTO mesa.tarefa (
    titulo, descricao, area_id, tipo_demanda_id, origem, demanda_id, status, prioridade, confidencialidade, criado_por
  ) VALUES (
    left(v_protocolo || ' — Entrada via ' || v_rotulo, 200),
    'Protocolo ' || v_protocolo || ' recebido automaticamente (' || v_rotulo || '). Revisar no Disk30: os dados do denunciante ficam só lá.',
    v_area, v_tipo, 'demanda', p_demanda_id, 'backlog', 'media', 'interno', v_sistema
  ) RETURNING id INTO v_card;

  INSERT INTO atendimento.andamento (demanda_id, tipo, card_id, nota)
  VALUES (p_demanda_id, 'encaminhada', v_card, 'Card de triagem criado automaticamente no Flow30');

  UPDATE atendimento.entrada
     SET status = 'promovida', processada_em = now(), demanda_id = p_demanda_id
   WHERE id = v_entrada;

  PERFORM auditoria.registrar(
    'atendimento.entrada_promover', 'atendimento.entrada', v_entrada::text,
    jsonb_build_object('canal', p_canal, 'demanda_id', p_demanda_id, 'card_id', v_card, 'tem_contato', v_tem_contato));

  r_demanda_id := p_demanda_id;
  r_protocolo := v_protocolo;
  r_card_id := v_card;
  r_duplicada := false;
  RETURN NEXT;
END
$fn$;
