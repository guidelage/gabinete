-- 0032_entrada_automatica_e_territorio: entrada automática de denúncias (Formulário, E-mail e WhatsApp Cloud API) e
-- agregação territorial do Disk30 (PR #55, ADR 0015).
--
-- 1. core.municipio_rj: referência (Nível 1) dos 92 municípios do RJ com a Região de Governo (8 regiões). Base do mapa e
--    da agregação por região; dado público, sem dado pessoal.
-- 2. atendimento.entrada ganha canal, origem_externa_id (idempotência por canal) e demanda_id; o status 'erro' guarda a
--    falha de uma tentativa sem conteúdo nenhum (payload vazio, só um código fixo).
-- 3. atendimento.ingerir_entrada_automatica(): UMA transação promove a entrada em quarentena para
--    atendimento.demanda + atendimento.contato (já cifrado pela API) + card 1:1 no Flow30 (área atendimento, backlog,
--    'interno'), com o andamento inicial "Recebida automaticamente via {canal}". Idempotente por (canal, origem externa)
--    sob pg_advisory_xact_lock. Só o app_api executa, e SÓ sem usuário na transação (é caminho de serviço, não de pessoa).
--    Teto de entradas por hora no próprio banco (por IP em hash e por canal): vale entre réplicas, sem estado na API.
-- 4. atendimento.registrar_erro_entrada(): a tentativa que falhou fica registrada (código fixo, zero conteúdo).
-- 5. Usuário de serviço inativo 'Entrada automática' (core.usuario) como autor do card espelho: nunca loga (sem
--    identidade externa, inativo).
-- O card nasce 'interno' e sem relato, contato ou endereço (regra do Disk30: dado de cidadão só em atendimento.*).

-- ---------------------------------------------------------------------------------------------
-- 1. Municípios e Regiões de Governo do RJ
-- ---------------------------------------------------------------------------------------------
CREATE TABLE core.municipio_rj (
  ibge   text PRIMARY KEY CHECK (ibge ~ '^33[0-9]{5}$'),
  nome   text NOT NULL UNIQUE CHECK (length(btrim(nome)) BETWEEN 1 AND 100),
  regiao text NOT NULL CHECK (regiao IN (
           'metropolitana', 'noroeste_fluminense', 'norte_fluminense', 'serrana',
           'baixadas_litoraneas', 'medio_paraiba', 'centro_sul_fluminense', 'costa_verde'))
);
COMMENT ON TABLE core.municipio_rj IS
  'Referência (Nível 1): os 92 municípios do RJ e a Região de Governo de cada um. Dado público, sem dado pessoal.';

INSERT INTO core.municipio_rj (ibge, nome, regiao) VALUES
  ('3300100', 'Angra dos Reis', 'costa_verde'),
  ('3300159', 'Aperibé', 'noroeste_fluminense'),
  ('3300209', 'Araruama', 'baixadas_litoraneas'),
  ('3300225', 'Areal', 'centro_sul_fluminense'),
  ('3300233', 'Armação dos Búzios', 'baixadas_litoraneas'),
  ('3300258', 'Arraial do Cabo', 'baixadas_litoraneas'),
  ('3300308', 'Barra do Piraí', 'medio_paraiba'),
  ('3300407', 'Barra Mansa', 'medio_paraiba'),
  ('3300456', 'Belford Roxo', 'metropolitana'),
  ('3300506', 'Bom Jardim', 'serrana'),
  ('3300605', 'Bom Jesus do Itabapoana', 'noroeste_fluminense'),
  ('3300704', 'Cabo Frio', 'baixadas_litoraneas'),
  ('3300803', 'Cachoeiras de Macacu', 'metropolitana'),
  ('3300902', 'Cambuci', 'noroeste_fluminense'),
  ('3300936', 'Carapebus', 'norte_fluminense'),
  ('3300951', 'Comendador Levy Gasparian', 'centro_sul_fluminense'),
  ('3301009', 'Campos dos Goytacazes', 'norte_fluminense'),
  ('3301108', 'Cantagalo', 'serrana'),
  ('3301157', 'Cardoso Moreira', 'norte_fluminense'),
  ('3301207', 'Carmo', 'serrana'),
  ('3301306', 'Casimiro de Abreu', 'baixadas_litoraneas'),
  ('3301405', 'Conceição de Macabu', 'norte_fluminense'),
  ('3301504', 'Cordeiro', 'serrana'),
  ('3301603', 'Duas Barras', 'serrana'),
  ('3301702', 'Duque de Caxias', 'metropolitana'),
  ('3301801', 'Engenheiro Paulo de Frontin', 'centro_sul_fluminense'),
  ('3301850', 'Guapimirim', 'metropolitana'),
  ('3301876', 'Iguaba Grande', 'baixadas_litoraneas'),
  ('3301900', 'Itaboraí', 'metropolitana'),
  ('3302007', 'Itaguaí', 'metropolitana'),
  ('3302056', 'Italva', 'noroeste_fluminense'),
  ('3302106', 'Itaocara', 'noroeste_fluminense'),
  ('3302205', 'Itaperuna', 'noroeste_fluminense'),
  ('3302254', 'Itatiaia', 'medio_paraiba'),
  ('3302270', 'Japeri', 'metropolitana'),
  ('3302304', 'Laje do Muriaé', 'noroeste_fluminense'),
  ('3302403', 'Macaé', 'norte_fluminense'),
  ('3302452', 'Macuco', 'serrana'),
  ('3302502', 'Magé', 'metropolitana'),
  ('3302601', 'Mangaratiba', 'costa_verde'),
  ('3302700', 'Maricá', 'metropolitana'),
  ('3302809', 'Mendes', 'centro_sul_fluminense'),
  ('3302858', 'Mesquita', 'metropolitana'),
  ('3302908', 'Miguel Pereira', 'centro_sul_fluminense'),
  ('3303005', 'Miracema', 'noroeste_fluminense'),
  ('3303104', 'Natividade', 'noroeste_fluminense'),
  ('3303203', 'Nilópolis', 'metropolitana'),
  ('3303302', 'Niterói', 'metropolitana'),
  ('3303401', 'Nova Friburgo', 'serrana'),
  ('3303500', 'Nova Iguaçu', 'metropolitana'),
  ('3303609', 'Paracambi', 'metropolitana'),
  ('3303708', 'Paraíba do Sul', 'centro_sul_fluminense'),
  ('3303807', 'Paraty', 'costa_verde'),
  ('3303856', 'Paty do Alferes', 'centro_sul_fluminense'),
  ('3303906', 'Petrópolis', 'serrana'),
  ('3303955', 'Pinheiral', 'medio_paraiba'),
  ('3304003', 'Piraí', 'medio_paraiba'),
  ('3304102', 'Porciúncula', 'noroeste_fluminense'),
  ('3304110', 'Porto Real', 'medio_paraiba'),
  ('3304128', 'Quatis', 'medio_paraiba'),
  ('3304144', 'Queimados', 'metropolitana'),
  ('3304151', 'Quissamã', 'norte_fluminense'),
  ('3304201', 'Resende', 'medio_paraiba'),
  ('3304300', 'Rio Bonito', 'metropolitana'),
  ('3304409', 'Rio Claro', 'medio_paraiba'),
  ('3304508', 'Rio das Flores', 'medio_paraiba'),
  ('3304524', 'Rio das Ostras', 'baixadas_litoraneas'),
  ('3304557', 'Rio de Janeiro', 'metropolitana'),
  ('3304607', 'Santa Maria Madalena', 'serrana'),
  ('3304706', 'Santo Antônio de Pádua', 'noroeste_fluminense'),
  ('3304755', 'São Fidélis', 'norte_fluminense'),
  ('3304805', 'São Francisco de Itabapoana', 'norte_fluminense'),
  ('3304904', 'São Gonçalo', 'metropolitana'),
  ('3305000', 'São João da Barra', 'norte_fluminense'),
  ('3305109', 'São João de Meriti', 'metropolitana'),
  ('3305133', 'São José de Ubá', 'noroeste_fluminense'),
  ('3305158', 'São José do Vale do Rio Preto', 'serrana'),
  ('3305208', 'São Pedro da Aldeia', 'baixadas_litoraneas'),
  ('3305307', 'São Sebastião do Alto', 'serrana'),
  ('3305406', 'Sapucaia', 'centro_sul_fluminense'),
  ('3305505', 'Saquarema', 'baixadas_litoraneas'),
  ('3305554', 'Seropédica', 'metropolitana'),
  ('3305604', 'Silva Jardim', 'baixadas_litoraneas'),
  ('3305703', 'Sumidouro', 'serrana'),
  ('3305752', 'Tanguá', 'metropolitana'),
  ('3305802', 'Teresópolis', 'serrana'),
  ('3305901', 'Trajano de Moraes', 'serrana'),
  ('3306008', 'Três Rios', 'centro_sul_fluminense'),
  ('3306107', 'Valença', 'medio_paraiba'),
  ('3306156', 'Varre-Sai', 'noroeste_fluminense'),
  ('3306206', 'Vassouras', 'centro_sul_fluminense'),
  ('3306305', 'Volta Redonda', 'medio_paraiba');

DO $bloco$
BEGIN
  IF (SELECT count(*) FROM core.municipio_rj) <> 92 THEN
    RAISE EXCEPTION 'core.municipio_rj deve ter os 92 municípios do RJ';
  END IF;
END $bloco$;

REVOKE ALL ON core.municipio_rj FROM PUBLIC;
GRANT SELECT ON core.municipio_rj TO app_api;

-- ---------------------------------------------------------------------------------------------
-- 2. Quarentena: canal, origem externa idempotente, vínculo com a demanda e status 'erro'
-- ---------------------------------------------------------------------------------------------
ALTER TABLE atendimento.entrada
  ADD COLUMN canal text CHECK (canal IN ('formulario', 'email', 'whatsapp_business')),
  ADD COLUMN origem_externa_id text CHECK (origem_externa_id IS NULL OR length(origem_externa_id) BETWEEN 1 AND 256),
  ADD COLUMN demanda_id uuid REFERENCES atendimento.demanda (id),
  ALTER COLUMN protocolo DROP NOT NULL,
  ALTER COLUMN codigo_consulta_hash DROP NOT NULL;

ALTER TABLE atendimento.entrada DROP CONSTRAINT entrada_status_check;
ALTER TABLE atendimento.entrada
  ADD CONSTRAINT entrada_status_check CHECK (status IN ('nova', 'promovida', 'rejeitada', 'erro')),
  ADD CONSTRAINT entrada_erro_ou_completa CHECK (
    status = 'erro' OR (protocolo IS NOT NULL AND codigo_consulta_hash IS NOT NULL)),
  ADD CONSTRAINT entrada_origem_so_com_canal CHECK (origem_externa_id IS NULL OR canal IS NOT NULL);

-- Um webhook reenviado (retry da Meta, do provedor de e-mail) nunca vira dois protocolos. A tentativa em 'erro' não
-- ocupa a chave: o retry seguinte ainda pode promover.
CREATE UNIQUE INDEX entrada_origem_externa_uq ON atendimento.entrada (canal, origem_externa_id)
  WHERE origem_externa_id IS NOT NULL AND status <> 'erro';
CREATE INDEX entrada_canal_recebida_idx ON atendimento.entrada (canal, recebida_em DESC) WHERE canal IS NOT NULL;
CREATE INDEX entrada_ip_recente_idx ON atendimento.entrada (ip_hash, recebida_em) WHERE ip_hash IS NOT NULL;

COMMENT ON COLUMN atendimento.entrada.origem_externa_id IS
  'Chave de idempotência do canal: Message-ID do e-mail, wamid do WhatsApp. Nulo no formulário público.';
COMMENT ON COLUMN atendimento.entrada.payload IS
  'Só metadados (canal, tamanho do relato, se há contato). O texto e o contato do cidadão vão para atendimento.demanda e atendimento.contato (cifrado), nunca para cá.';

-- Índices de leitura do Território e do painel de Canais (as consultas filtram por município, órgão, canal e janela).
CREATE INDEX demanda_municipio_idx ON atendimento.demanda (municipio_ibge) WHERE municipio_ibge IS NOT NULL;
CREATE INDEX demanda_canal_criada_idx ON atendimento.demanda (canal, criada_em DESC);

-- ---------------------------------------------------------------------------------------------
-- 5. Autor do card espelho da entrada automática (conta de serviço: inativa, sem identidade externa)
-- ---------------------------------------------------------------------------------------------
INSERT INTO core.usuario (nome, email, ativo, desativado_em)
VALUES ('Entrada automática', 'entrada-automatica@sistema.invalid', false, now());

-- ---------------------------------------------------------------------------------------------
-- Andamento inicial com a nota do canal. A nota vem de uma variável de transação, e só passa se for EXATAMENTE uma das
-- três frases de sistema (quem controla a variável não consegue escrever texto livre no andamento).
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION atendimento._demanda_registrar_andamento_criada() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_nota text := nullif(current_setting('app.andamento_nota_inicial', true), '');
BEGIN
  IF v_nota IS NOT NULL AND v_nota NOT IN (
       'Recebida automaticamente via Formulário',
       'Recebida automaticamente via E-mail',
       'Recebida automaticamente via WhatsApp') THEN
    v_nota := NULL;
  END IF;
  INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id, nota)
  VALUES (NEW.id, 'criada', app.usuario_atual(), v_nota);
  RETURN NEW;
END
$fn$;

-- ---------------------------------------------------------------------------------------------
-- 3. Promoção atômica da entrada automática
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION atendimento.ingerir_entrada_automatica(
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
      SELECT t.id INTO r_card_id FROM mesa.tarefa t WHERE t.demanda_id = r_demanda_id;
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

-- ---------------------------------------------------------------------------------------------
-- 4. A tentativa que falhou fica registrada, sem conteúdo
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION atendimento.registrar_erro_entrada(p_canal text, p_origem_externa_id text, p_codigo text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NOT NULL THEN
    RAISE EXCEPTION 'O registro de erro da entrada automática é caminho de serviço' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_canal IS NULL OR p_canal NOT IN ('formulario', 'email', 'whatsapp_business') THEN
    RAISE EXCEPTION 'Canal inválido' USING ERRCODE = 'check_violation';
  END IF;
  IF p_codigo IS NULL OR p_codigo NOT IN ('dados_invalidos', 'cifra_indisponivel', 'falha_interna') THEN
    RAISE EXCEPTION 'Código de erro inválido' USING ERRCODE = 'check_violation';
  END IF;
  -- Falha em laço não vira inundação da tabela: depois de 200 erros por canal na hora, o resto só vai para o log.
  IF (SELECT count(*) FROM atendimento.entrada e
       WHERE e.canal = p_canal AND e.status = 'erro' AND e.recebida_em > now() - interval '1 hour') >= 200 THEN
    RETURN;
  END IF;
  INSERT INTO atendimento.entrada (id, payload, status, canal, origem_externa_id, processada_em, erro)
  VALUES (gen_random_uuid(), '{}'::jsonb, 'erro', p_canal,
          CASE WHEN length(p_origem_externa_id) BETWEEN 1 AND 256 THEN p_origem_externa_id END, now(), p_codigo);
END
$fn$;

-- ---------------------------------------------------------------------------------------------
-- Privilégios (mínimo): só o app_api, e só sem usuário na transação (conferido dentro das funções)
-- ---------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION
  atendimento.ingerir_entrada_automatica(text, text, uuid, text, text, text, text, uuid, bytea, bytea, uuid, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea, bytea, bytea, bytea, bytea[]),
  atendimento.registrar_erro_entrada(text, text, text),
  atendimento._demanda_registrar_andamento_criada()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  atendimento.ingerir_entrada_automatica(text, text, uuid, text, text, text, text, uuid, bytea, bytea, uuid, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea, bytea, bytea, bytea, bytea[]),
  atendimento.registrar_erro_entrada(text, text, text)
  TO app_api;
