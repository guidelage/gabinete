-- Migration 0038: CRM30 (base unificada de cidadãos), reuso de denunciantes no Disk30 e organograma da equipe.
--
-- A) CRM30. Schema `crm` novo, FORCE RLS em todas as tabelas, SEM nenhum GRANT de tabela para ninguém: o app_api só
--    entra por funções SECURITY DEFINER (search_path fixo), que conferem o papel e auditam, no padrão de
--    atendimento.ver_contato() (ADR 0005). app_worker, app_notificador, app_intake e app_auditor nem têm USAGE no schema.
--    - crm.pessoa guarda nome, telefone, e-mail, endereço e observação CIFRADOS pelo app (envelope próprio: DEK por
--      pessoa embrulhada em RSA-OAEP-256, AAD = 'gabinete:crm.pessoa:v1' + pessoa_id + coluna). O banco só vê bytes e
--      os índices cegos HMAC (telefone_hmac, email_hmac, crm.pessoa_termo_idx) usados na busca e na deduplicação.
--    - Metadados estruturados NÃO sensíveis (categoria, situação, município, bairro, origem) ficam em claro.
--    - Quem lê: chefia, deputado e membros da área atendimento (mesma regra do contato do Disk30). Quem escreve: chefia e
--      membros da área atendimento (mesma regra de abrir protocolo). O mascaramento do estagiário é da API (ADR 0005).
--    - Auditoria só com ids, contagens e NOMES de campo: crm.listar (1 evento por listagem), crm.ver (abertura do
--      dossiê), crm.sugerir, crm.criar, crm.editar, crm.vincular, crm.sincronizar, crm.hidratar, crm.exportar.
--
-- B) VÍNCULO DISK30 <-> CRM30. atendimento.demanda ganha pessoa_id. Protocolo aberto pela equipe: a API reutiliza a
--    pessoa (por id escolhido ou por hmac do telefone/e-mail) ou cria uma. Protocolo que já existe, ou que entra pelo
--    worker/intake (entrada automática), NÃO ganha acesso ao crm: o vínculo é preguiçoso, feito por crm.sincronizar(),
--    que só copia os índices cegos do contato (nunca texto) e cria a pessoa "casca" (cifra_pendente = true). A cifra do
--    contato é amarrada ao id da demanda (AAD), então o banco não consegue copiá-la: a API "hidrata" a casca (decifra
--    pelo atendimento.ver_contatos_lote(), recifra no envelope da pessoa) na primeira vez que o CRM30 a mostra.
--    O backfill desta migration roda crm._sincronizar() uma vez.
--
-- C) ORGANOGRAMA. core.usuario ganha titulo_cargo e gestor_id (CHECK gestor <> próprio + gatilho anti-ciclo). Não mexe em
--    login nem em RBAC: papel, área e RLS seguem sendo a autorização. A gestão (chefia/deputado) edita pelos mesmos
--    caminhos seguros da 0034: equipe.gestao_hierarquia() recusa quem não é chefia/deputado e respeita as travas
--    (chefia/deputado só o deputado altera; auditor e admin_identidade intocáveis; conta de serviço não existe).
--    equipe.organograma() e equipe.cargos_contagem() são leitura para qualquer pessoa ativa (como o diretório).

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Schema e tabelas do CRM
-- ---------------------------------------------------------------------------------------------------------------------
CREATE SCHEMA crm;
COMMENT ON SCHEMA crm IS 'CRM30: base unificada de cidadãos e lideranças. Dados pessoais cifrados no app (ADR 0005). Só funções SECURITY DEFINER.';
REVOKE ALL ON SCHEMA crm FROM PUBLIC;
GRANT USAGE ON SCHEMA crm TO app_api;

-- Campo cifrado válido (mesmo formato da 0013): versão 1 do formato e 30 bytes ou mais.
CREATE FUNCTION crm._blob_ok(p_blob bytea) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT p_blob IS NULL OR (octet_length(p_blob) >= 30 AND get_byte(p_blob, 0) = 1) $fn$;

CREATE TABLE crm.pessoa (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome_cifrado       bytea,
  telefone_cifrado   bytea,
  email_cifrado      bytea,
  endereco_cifrado   bytea,
  observacao_cifrada bytea,
  dek_cifrada        bytea,
  chave_versao       smallint,
  indice_versao      smallint NOT NULL,
  telefone_hmac      bytea CHECK (telefone_hmac IS NULL OR octet_length(telefone_hmac) = 32),
  email_hmac         bytea CHECK (email_hmac IS NULL OR octet_length(email_hmac) = 32),
  -- Casca criada a partir do índice cego do contato do Disk30: ainda sem cifra própria (a API hidrata).
  cifra_pendente     boolean NOT NULL DEFAULT false,
  categoria          text NOT NULL DEFAULT 'cidadao'
                     CHECK (categoria IN ('cidadao', 'lideranca', 'servidor', 'entidade', 'imprensa', 'outro')),
  situacao           text NOT NULL DEFAULT 'ativo' CHECK (situacao IN ('ativo', 'aguardando_retorno', 'arquivado')),
  municipio_ibge     text CHECK (municipio_ibge ~ '^[0-9]{7}$'),
  bairro             text CHECK (bairro IS NULL OR char_length(bairro) <= 120),
  origem_principal   text CHECK (origem_principal IN
                       ('formulario', 'whatsapp_business', 'presencial', 'telefone', 'email', 'manual')),
  criado_por         uuid REFERENCES core.usuario (id),
  criado_em          timestamptz NOT NULL DEFAULT now(),
  atualizado_em      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pessoa_cifra_coerente CHECK (
    (cifra_pendente AND dek_cifrada IS NULL AND chave_versao IS NULL AND nome_cifrado IS NULL
       AND telefone_cifrado IS NULL AND email_cifrado IS NULL AND endereco_cifrado IS NULL
       AND observacao_cifrada IS NULL)
    OR (NOT cifra_pendente AND dek_cifrada IS NOT NULL AND octet_length(dek_cifrada) > 0
        AND chave_versao IS NOT NULL)),
  CONSTRAINT pessoa_campos_cifrados_ok CHECK (
    crm._blob_ok(nome_cifrado) AND crm._blob_ok(telefone_cifrado) AND crm._blob_ok(email_cifrado)
    AND crm._blob_ok(endereco_cifrado) AND crm._blob_ok(observacao_cifrada)),
  CONSTRAINT pessoa_telefone_hmac_coerente CHECK (telefone_hmac IS NULL OR cifra_pendente OR telefone_cifrado IS NOT NULL),
  CONSTRAINT pessoa_email_hmac_coerente CHECK (email_hmac IS NULL OR cifra_pendente OR email_cifrado IS NOT NULL)
);
CREATE UNIQUE INDEX pessoa_telefone_hmac_uq ON crm.pessoa (telefone_hmac) WHERE telefone_hmac IS NOT NULL;
CREATE UNIQUE INDEX pessoa_email_hmac_uq ON crm.pessoa (email_hmac) WHERE email_hmac IS NOT NULL;
CREATE INDEX pessoa_categoria_idx ON crm.pessoa (categoria);
CREATE INDEX pessoa_situacao_idx ON crm.pessoa (situacao);
CREATE INDEX pessoa_municipio_idx ON crm.pessoa (municipio_ibge) WHERE municipio_ibge IS NOT NULL;
CREATE INDEX pessoa_criado_em_idx ON crm.pessoa (criado_em DESC);
CREATE INDEX pessoa_pendente_idx ON crm.pessoa (id) WHERE cifra_pendente;
COMMENT ON TABLE crm.pessoa IS
  'Cidadão, liderança ou entidade. Dados pessoais cifrados pelo app (AES-256-GCM, AAD com o id da pessoa); índices cegos HMAC para busca e deduplicação. Nunca texto em claro, nunca acesso direto.';
COMMENT ON COLUMN crm.pessoa.cifra_pendente IS
  'Casca criada pelo vínculo preguiçoso com o contato do Disk30 (só índices cegos). A API hidrata (decifra o contato do protocolo mais antigo e recifra aqui) na primeira exibição.';

-- Termos do nome (HMAC do nome inteiro e de cada palavra), no padrão de atendimento.contato_termo_idx.
CREATE TABLE crm.pessoa_termo_idx (
  pessoa_id uuid NOT NULL REFERENCES crm.pessoa (id) ON DELETE CASCADE,
  termo_idx bytea NOT NULL CHECK (octet_length(termo_idx) = 32),
  PRIMARY KEY (pessoa_id, termo_idx)
);
CREATE INDEX pessoa_termo_idx_termo_idx ON crm.pessoa_termo_idx (termo_idx);

CREATE TABLE crm.etiqueta (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome       text NOT NULL CHECK (char_length(nome) BETWEEN 2 AND 40 AND nome = btrim(nome) AND nome !~ '[[:cntrl:]]'),
  nome_chave text GENERATED ALWAYS AS (lower(nome)) STORED,
  criada_por uuid REFERENCES core.usuario (id),
  criada_em  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX etiqueta_nome_chave_uq ON crm.etiqueta (nome_chave);

CREATE TABLE crm.pessoa_etiqueta (
  pessoa_id   uuid NOT NULL REFERENCES crm.pessoa (id) ON DELETE CASCADE,
  etiqueta_id uuid NOT NULL REFERENCES crm.etiqueta (id) ON DELETE CASCADE,
  criada_em   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pessoa_id, etiqueta_id)
);
CREATE INDEX pessoa_etiqueta_etiqueta_idx ON crm.pessoa_etiqueta (etiqueta_id);

-- FORCE RLS em tudo. Só o dono (que executa as funções SECURITY DEFINER) tem política; ninguém mais alcança as linhas.
ALTER TABLE crm.pessoa ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.pessoa FORCE ROW LEVEL SECURITY;
ALTER TABLE crm.pessoa_termo_idx ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.pessoa_termo_idx FORCE ROW LEVEL SECURITY;
ALTER TABLE crm.etiqueta ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.etiqueta FORCE ROW LEVEL SECURITY;
ALTER TABLE crm.pessoa_etiqueta ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.pessoa_etiqueta FORCE ROW LEVEL SECURITY;
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY pessoa_dono ON crm.pessoa TO %I USING (true) WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY pessoa_termo_idx_dono ON crm.pessoa_termo_idx TO %I USING (true) WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY etiqueta_dono ON crm.etiqueta TO %I USING (true) WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY pessoa_etiqueta_dono ON crm.pessoa_etiqueta TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;
REVOKE ALL ON crm.pessoa, crm.pessoa_termo_idx, crm.etiqueta, crm.pessoa_etiqueta FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Vínculo no Disk30
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE atendimento.demanda ADD COLUMN pessoa_id uuid REFERENCES crm.pessoa (id);
CREATE INDEX demanda_pessoa_idx ON atendimento.demanda (pessoa_id) WHERE pessoa_id IS NOT NULL;
COMMENT ON COLUMN atendimento.demanda.pessoa_id IS
  'Cidadão do CRM30 (crm.pessoa). NULL = protocolo anônimo, ou ainda não sincronizado (crm.sincronizar()). Gravado só por funções do crm.';

-- Ligar o protocolo ao cidadão não é "atividade" do protocolo: não mexe em atualizada_em (ordena a fila e o prazo).
CREATE OR REPLACE FUNCTION atendimento._demanda_antes_update() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF (to_jsonb(NEW) - 'pessoa_id' - 'atualizada_em') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'pessoa_id' - 'atualizada_em') THEN
    NEW.atualizada_em := OLD.atualizada_em;
  ELSE
    NEW.atualizada_em := now();
  END IF;
  RETURN NEW;
END
$fn$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Portões e visões internas (sem GRANT)
-- ---------------------------------------------------------------------------------------------------------------------
-- Quem entra no CRM30: chefia e deputado (papéis globais) ou membro ativo das áreas atendimento (rótulo "Mobilização") e
-- articulacao (rótulo "Articulação Política"). A escrita e o contato completo seguem o papel na área (estagiário não escreve
-- e vê contato mascarado). Comunicação, administrativo etc. continuam sem acesso.
CREATE FUNCTION crm._area_com_acesso() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT app.membro_da_area('atendimento') OR app.membro_da_area('articulacao')
$fn$;

CREATE FUNCTION crm._exigir_leitura() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := app.usuario_atual();
BEGIN
  IF v_ator IS NULL
     OR NOT (app.tem_papel('chefia') OR app.tem_papel('deputado') OR crm._area_com_acesso()) THEN
    RAISE EXCEPTION 'Sem permissão para o CRM30' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_ator;
END
$fn$;

CREATE FUNCTION crm._exigir_escrita() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := app.usuario_atual();
BEGIN
  IF v_ator IS NULL
     OR NOT (app.tem_papel('chefia') OR (app.pode_escrever_area(app.id_area('atendimento')) OR app.pode_escrever_area(app.id_area('articulacao')))) THEN
    RAISE EXCEPTION 'Sem permissão para alterar o CRM30' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_ator;
END
$fn$;

-- Ficha: a pessoa com as métricas e os segmentos. Uma definição só, usada na lista, no resumo e nas amostras.
-- Segmentos: recorrentes (2+ protocolos), novos 30 dias, aguardando retorno (protocolo aberto sem resposta entregue),
-- lideranças e entidades, sem interação há 60 dias (e não arquivado) e origem WhatsApp ou presencial.
CREATE VIEW crm.pessoa_ficha AS
SELECT p.*,
       m.total_protocolos,
       coalesce(m.ultima, p.criado_em) AS ultima_interacao,
       m.retorno_entregue,
       (m.total_protocolos >= 2) AS seg_recorrentes,
       (p.criado_em >= now() - interval '30 days') AS seg_novos_30d,
       m.aguardando AS seg_aguardando_retorno,
       (p.categoria IN ('lideranca', 'entidade')) AS seg_liderancas,
       (p.situacao <> 'arquivado' AND coalesce(m.ultima, p.criado_em) < now() - interval '60 days') AS seg_sem_interacao_60d,
       (p.origem_principal IN ('whatsapp_business', 'presencial')) AS seg_canal_whatsapp_presencial
  FROM crm.pessoa p
 CROSS JOIN LATERAL (
   SELECT count(*)::integer AS total_protocolos,
          max(d.atualizada_em) AS ultima,
          coalesce(bool_or(d.status_publico NOT IN ('respondida', 'arquivada') AND d.resposta_entregue_em IS NULL), false) AS aguardando,
          coalesce(bool_or(d.resposta_entregue_em IS NOT NULL), false) AS retorno_entregue
     FROM atendimento.demanda d WHERE d.pessoa_id = p.id) m;
REVOKE ALL ON crm.pessoa_ficha FROM PUBLIC;

-- Normaliza e aplica a lista de etiquetas (substitui o conjunto). NULL = não mexe.
CREATE FUNCTION crm._definir_etiquetas(p_pessoa uuid, p_nomes text[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_nome text; v_ids uuid[] := '{}'; v_id uuid; v_vistos text[] := '{}';
BEGIN
  IF p_nomes IS NULL THEN
    RETURN;
  END IF;
  IF cardinality(p_nomes) > 20 THEN
    RAISE EXCEPTION 'Etiquetas demais' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_etiquetas_limite';
  END IF;
  FOREACH v_nome IN ARRAY p_nomes LOOP
    v_nome := btrim(regexp_replace(coalesce(v_nome, ''), '\s+', ' ', 'g'));
    IF char_length(v_nome) NOT BETWEEN 2 AND 40 OR v_nome ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'Etiqueta inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_etiqueta_invalida';
    END IF;
    CONTINUE WHEN lower(v_nome) = ANY (v_vistos);
    v_vistos := v_vistos || lower(v_nome);
    SELECT e.id INTO v_id FROM crm.etiqueta e WHERE e.nome_chave = lower(v_nome);
    IF v_id IS NULL THEN
      INSERT INTO crm.etiqueta (nome, criada_por) VALUES (v_nome, app.usuario_atual()) RETURNING crm.etiqueta.id INTO v_id;
    END IF;
    v_ids := v_ids || v_id;
  END LOOP;
  DELETE FROM crm.pessoa_etiqueta pe WHERE pe.pessoa_id = p_pessoa AND NOT (pe.etiqueta_id = ANY (v_ids));
  INSERT INTO crm.pessoa_etiqueta (pessoa_id, etiqueta_id)
  SELECT p_pessoa, x FROM unnest(v_ids) x ON CONFLICT DO NOTHING;
END
$fn$;

-- Vínculo preguiçoso e backfill: cria a pessoa "casca" a partir dos ÍNDICES do contato (nunca de texto) e liga o protocolo.
-- Casa por telefone e, depois, por e-mail. Contato só com nome gera uma casca por protocolo (sem como deduplicar).
CREATE FUNCTION crm._sincronizar(p_demanda uuid, p_auditar boolean) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  r record;
  v_pessoa uuid;
  v_ligadas integer := 0;
  v_criadas integer := 0;
BEGIN
  FOR r IN
    SELECT d.id AS demanda_id, d.criada_em, d.canal, d.municipio_ibge, d.bairro,
           c.telefone_idx, c.email_idx, c.indice_versao
      FROM atendimento.demanda d
      JOIN atendimento.contato c ON c.demanda_id = d.id
     WHERE d.pessoa_id IS NULL
       AND (p_demanda IS NULL OR d.id = p_demanda)
       AND (c.telefone_idx IS NOT NULL OR c.email_idx IS NOT NULL OR c.nome_cifrado IS NOT NULL)
     ORDER BY d.criada_em, d.id
  LOOP
    v_pessoa := NULL;
    IF r.telefone_idx IS NOT NULL THEN
      SELECT p.id INTO v_pessoa FROM crm.pessoa p WHERE p.telefone_hmac = r.telefone_idx;
    END IF;
    IF v_pessoa IS NULL AND r.email_idx IS NOT NULL THEN
      SELECT p.id INTO v_pessoa FROM crm.pessoa p WHERE p.email_hmac = r.email_idx;
    END IF;
    IF v_pessoa IS NULL THEN
      INSERT INTO crm.pessoa (cifra_pendente, indice_versao, telefone_hmac, email_hmac, municipio_ibge, bairro,
                              origem_principal, criado_em)
      VALUES (true, r.indice_versao, r.telefone_idx, r.email_idx, r.municipio_ibge, r.bairro, r.canal, r.criada_em)
      RETURNING crm.pessoa.id INTO v_pessoa;
      INSERT INTO crm.pessoa_termo_idx (pessoa_id, termo_idx)
      SELECT v_pessoa, t.termo_idx FROM atendimento.contato_termo_idx t WHERE t.demanda_id = r.demanda_id
      ON CONFLICT DO NOTHING;
      v_criadas := v_criadas + 1;
    END IF;
    UPDATE atendimento.demanda SET pessoa_id = v_pessoa WHERE id = r.demanda_id;
    v_ligadas := v_ligadas + 1;
  END LOOP;
  IF p_auditar AND v_ligadas > 0 THEN
    PERFORM auditoria.registrar('crm.sincronizar', 'crm.pessoa', NULL,
      jsonb_build_object('protocolos_ligados', v_ligadas, 'pessoas_criadas', v_criadas));
  END IF;
  RETURN v_ligadas;
END
$fn$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. Funções do CRM (todas com portão, todas auditadas quando tocam dado pessoal)
-- ---------------------------------------------------------------------------------------------------------------------
-- O que a tela precisa saber do acesso (a decisão de recusar é de cada função; isto só alimenta a máscara e os botões).
-- contato_completo: quem vê telefone e e-mail inteiros (chefia, deputado e quem conclui na área atendimento). Os demais
-- da área (estagiário) veem mascarado, como no Disk30.
CREATE FUNCTION crm.acesso() RETURNS TABLE (o_pode_ler boolean, o_pode_escrever boolean, o_contato_completo boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT app.usuario_atual() IS NOT NULL
         AND (app.tem_papel('chefia') OR app.tem_papel('deputado') OR crm._area_com_acesso()),
         app.usuario_atual() IS NOT NULL
         AND (app.tem_papel('chefia') OR (app.pode_escrever_area(app.id_area('atendimento')) OR app.pode_escrever_area(app.id_area('articulacao')))),
         app.usuario_atual() IS NOT NULL
         AND (app.tem_papel('chefia') OR app.tem_papel('deputado') OR (app.pode_concluir_area(app.id_area('atendimento')) OR app.pode_concluir_area(app.id_area('articulacao'))))
$fn$;

CREATE FUNCTION crm.sincronizar(p_demanda uuid DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM crm._exigir_leitura();
  RETURN crm._sincronizar(p_demanda, true);
END
$fn$;

-- Cria a pessoa (já cifrada pela API) ou devolve a que já existe com o mesmo telefone ou e-mail (o_criada = false).
CREATE FUNCTION crm.registrar_pessoa(
  p_id uuid, p_nome_cifrado bytea, p_telefone_cifrado bytea, p_email_cifrado bytea, p_endereco_cifrado bytea,
  p_observacao_cifrada bytea, p_dek_cifrada bytea, p_chave_versao smallint, p_indice_versao smallint,
  p_telefone_hmac bytea, p_email_hmac bytea, p_termos bytea[], p_categoria text, p_situacao text,
  p_municipio_ibge text, p_bairro text, p_origem text, p_etiquetas text[]
) RETURNS TABLE (o_id uuid, o_criada boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid; v_existente uuid; v_termos bytea[] := coalesce(p_termos, '{}'::bytea[]);
BEGIN
  v_ator := crm._exigir_escrita();
  IF cardinality(v_termos) > 24 OR EXISTS (SELECT 1 FROM unnest(v_termos) t WHERE t IS NULL OR octet_length(t) <> 32) THEN
    RAISE EXCEPTION 'Termos inválidos' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_termos_invalidos';
  END IF;
  IF p_telefone_hmac IS NOT NULL THEN
    SELECT p.id INTO v_existente FROM crm.pessoa p WHERE p.telefone_hmac = p_telefone_hmac;
  END IF;
  IF v_existente IS NULL AND p_email_hmac IS NOT NULL THEN
    SELECT p.id INTO v_existente FROM crm.pessoa p WHERE p.email_hmac = p_email_hmac;
  END IF;
  IF v_existente IS NOT NULL THEN
    PERFORM auditoria.registrar('crm.criar', 'crm.pessoa', v_existente::text,
      jsonb_build_object('criada', false, 'motivo', 'duplicidade'));
    o_id := v_existente; o_criada := false;
    RETURN NEXT;
    RETURN;
  END IF;
  INSERT INTO crm.pessoa (id, nome_cifrado, telefone_cifrado, email_cifrado, endereco_cifrado, observacao_cifrada,
                          dek_cifrada, chave_versao, indice_versao, telefone_hmac, email_hmac, categoria, situacao,
                          municipio_ibge, bairro, origem_principal, criado_por)
  VALUES (p_id, p_nome_cifrado, p_telefone_cifrado, p_email_cifrado, p_endereco_cifrado, p_observacao_cifrada,
          p_dek_cifrada, p_chave_versao, p_indice_versao, p_telefone_hmac, p_email_hmac,
          coalesce(p_categoria, 'cidadao'), coalesce(p_situacao, 'ativo'), p_municipio_ibge, nullif(btrim(p_bairro), ''),
          p_origem, v_ator);
  INSERT INTO crm.pessoa_termo_idx (pessoa_id, termo_idx) SELECT p_id, t FROM unnest(v_termos) t ON CONFLICT DO NOTHING;
  PERFORM crm._definir_etiquetas(p_id, p_etiquetas);
  PERFORM auditoria.registrar('crm.criar', 'crm.pessoa', p_id::text,
    jsonb_build_object('criada', true, 'categoria', coalesce(p_categoria, 'cidadao'),
                       'tem_telefone', p_telefone_hmac IS NOT NULL, 'tem_email', p_email_hmac IS NOT NULL,
                       'etiquetas', coalesce(cardinality(p_etiquetas), 0)));
  o_id := p_id; o_criada := true;
  RETURN NEXT;
END
$fn$;

-- Troca TODOS os campos (a API decifra, aplica a mudança e recifra com DEK nova). p_alterados = só NOMES de campo.
CREATE FUNCTION crm.atualizar_pessoa(
  p_id uuid, p_nome_cifrado bytea, p_telefone_cifrado bytea, p_email_cifrado bytea, p_endereco_cifrado bytea,
  p_observacao_cifrada bytea, p_dek_cifrada bytea, p_chave_versao smallint, p_indice_versao smallint,
  p_telefone_hmac bytea, p_email_hmac bytea, p_termos bytea[], p_categoria text, p_situacao text,
  p_municipio_ibge text, p_bairro text, p_origem text, p_etiquetas text[], p_alterados text[]
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_termos bytea[] := coalesce(p_termos, '{}'::bytea[]); v_alterados text[] := coalesce(p_alterados, '{}'::text[]);
BEGIN
  PERFORM crm._exigir_escrita();
  IF cardinality(v_termos) > 24 OR EXISTS (SELECT 1 FROM unnest(v_termos) t WHERE t IS NULL OR octet_length(t) <> 32) THEN
    RAISE EXCEPTION 'Termos inválidos' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_termos_invalidos';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_alterados) c
              WHERE c IS NULL OR c NOT IN ('nome', 'telefone', 'email', 'endereco', 'observacao', 'categoria',
                                           'situacao', 'municipio_ibge', 'bairro', 'origem_principal', 'etiquetas')) THEN
    RAISE EXCEPTION 'Campo inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_campo_invalido';
  END IF;
  UPDATE crm.pessoa SET
      nome_cifrado = p_nome_cifrado, telefone_cifrado = p_telefone_cifrado, email_cifrado = p_email_cifrado,
      endereco_cifrado = p_endereco_cifrado, observacao_cifrada = p_observacao_cifrada,
      dek_cifrada = p_dek_cifrada, chave_versao = p_chave_versao, indice_versao = p_indice_versao,
      telefone_hmac = p_telefone_hmac, email_hmac = p_email_hmac, cifra_pendente = false,
      categoria = coalesce(p_categoria, categoria), situacao = coalesce(p_situacao, situacao),
      municipio_ibge = p_municipio_ibge, bairro = nullif(btrim(p_bairro), ''),
      origem_principal = coalesce(p_origem, origem_principal), atualizado_em = now()
    WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  DELETE FROM crm.pessoa_termo_idx WHERE pessoa_id = p_id;
  INSERT INTO crm.pessoa_termo_idx (pessoa_id, termo_idx) SELECT p_id, t FROM unnest(v_termos) t ON CONFLICT DO NOTHING;
  PERFORM crm._definir_etiquetas(p_id, p_etiquetas);
  PERFORM auditoria.registrar('crm.editar', 'crm.pessoa', p_id::text, jsonb_build_object('campos', to_jsonb(v_alterados)));
END
$fn$;

-- Hidratação das cascas (lote, arrays paralelos). Só mexe em casca pendente, e só quando os índices cegos da casca
-- conferem com os do contato de um protocolo vinculado a ela (a cifra vem da API, que a fez a partir desse contato).
CREATE FUNCTION crm.hidratar_lote(
  p_ids uuid[], p_nome bytea[], p_telefone bytea[], p_email bytea[], p_endereco bytea[], p_dek bytea[],
  p_chave_versao smallint[]
) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_total integer;
BEGIN
  PERFORM crm._exigir_leitura();
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN
    RETURN 0;
  END IF;
  IF cardinality(p_ids) > 1000 THEN
    RAISE EXCEPTION 'Lote acima do limite' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_lote_limite';
  END IF;
  UPDATE crm.pessoa p SET
      nome_cifrado = h.nome, telefone_cifrado = h.telefone, email_cifrado = h.email, endereco_cifrado = h.endereco,
      dek_cifrada = h.dek, chave_versao = h.chave_versao, cifra_pendente = false
    FROM unnest(p_ids, p_nome, p_telefone, p_email, p_endereco, p_dek, p_chave_versao)
         AS h (id, nome, telefone, email, endereco, dek, chave_versao)
   WHERE p.id = h.id AND p.cifra_pendente
     AND EXISTS (SELECT 1 FROM atendimento.demanda d JOIN atendimento.contato c ON c.demanda_id = d.id
                  WHERE d.pessoa_id = p.id
                    AND c.telefone_idx IS NOT DISTINCT FROM p.telefone_hmac
                    AND c.email_idx IS NOT DISTINCT FROM p.email_hmac);
  GET DIAGNOSTICS v_total = ROW_COUNT;
  IF v_total > 0 THEN
    PERFORM auditoria.registrar('crm.hidratar', 'crm.pessoa', NULL, jsonb_build_object('total', v_total));
  END IF;
  RETURN v_total;
END
$fn$;

-- Para cada casca pedida, o protocolo mais antigo com contato (a API lê o contato por atendimento.ver_contatos_lote()).
CREATE FUNCTION crm.demandas_para_hidratar(p_ids uuid[]) RETURNS TABLE (o_pessoa_id uuid, o_demanda_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM crm._exigir_leitura();
  RETURN QUERY
  SELECT p.id, (SELECT d.id FROM atendimento.demanda d JOIN atendimento.contato c ON c.demanda_id = d.id
                 WHERE d.pessoa_id = p.id ORDER BY d.criada_em, d.id LIMIT 1)
    FROM crm.pessoa p WHERE p.id = ANY (p_ids) AND p.cifra_pendente;
END
$fn$;

-- Contato (ainda cifrado, no envelope do Disk30) dos protocolos ligados a cascas pendentes, só para a API recifrar no
-- envelope da pessoa. A alçada é a do CRM (chefia, deputado, Mobilização ou Articulação Política), NÃO a do Disk30:
-- atendimento.ver_contatos_lote continua fechado para quem não é do Disk30. Só devolve contato de protocolo cuja pessoa
-- é uma casca pendente (nunca de quem já foi hidratada) e grava UM evento com a contagem (sem id nem dado de contato).
CREATE FUNCTION crm.contatos_para_hidratar(p_demandas uuid[]) RETURNS SETOF atendimento.contato
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_total integer;
BEGIN
  PERFORM crm._exigir_leitura();
  IF p_demandas IS NULL OR cardinality(p_demandas) = 0 THEN
    RETURN;
  END IF;
  IF cardinality(p_demandas) > 1000 THEN
    RAISE EXCEPTION 'Lote acima do limite' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_lote_limite';
  END IF;
  SELECT count(*) INTO v_total
    FROM atendimento.demanda d JOIN crm.pessoa p ON p.id = d.pessoa_id
   WHERE d.id = ANY (p_demandas) AND p.cifra_pendente;
  IF v_total > 0 THEN
    PERFORM auditoria.registrar('crm.hidratar_ler', 'crm.pessoa', NULL, jsonb_build_object('total', v_total));
  END IF;
  RETURN QUERY
  SELECT c.* FROM atendimento.contato c
    JOIN atendimento.demanda d ON d.id = c.demanda_id
    JOIN crm.pessoa p ON p.id = d.pessoa_id
   WHERE c.demanda_id = ANY (p_demandas) AND p.cifra_pendente;
END
$fn$;

-- Ids das cascas pendentes (para hidratar uma exportação inteira, em partes).
CREATE FUNCTION crm.pendentes(p_limite integer DEFAULT 500) RETURNS TABLE (o_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM crm._exigir_leitura();
  RETURN QUERY SELECT p.id FROM crm.pessoa p WHERE p.cifra_pendente ORDER BY p.criado_em, p.id
    LIMIT least(greatest(coalesce(p_limite, 500), 1), 1000);
END
$fn$;

-- Consulta única de listagem. Sem portão e sem auditoria: quem chama (listar, exportar, sugerir) faz as duas coisas.
CREATE FUNCTION crm._listar(
  p_telefone_hmac bytea, p_email_hmac bytea, p_termos bytea[], p_categoria text, p_situacao text, p_segmento text,
  p_municipio text, p_etiqueta text, p_ordem text, p_limite integer, p_offset integer
) RETURNS TABLE (
  o_id uuid, o_nome_cifrado bytea, o_telefone_cifrado bytea, o_email_cifrado bytea, o_endereco_cifrado bytea,
  o_observacao_cifrada bytea, o_dek_cifrada bytea, o_chave_versao smallint, o_cifra_pendente boolean,
  o_categoria text, o_situacao text, o_municipio_ibge text, o_bairro text, o_origem_principal text,
  o_etiquetas jsonb, o_total_protocolos integer, o_ultima_interacao timestamptz, o_criado_em timestamptz,
  o_total bigint
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF p_segmento IS NOT NULL AND p_segmento NOT IN ('recorrentes', 'novos_30d', 'aguardando_retorno', 'liderancas',
                                                   'sem_interacao_60d', 'canal_whatsapp_presencial') THEN
    RAISE EXCEPTION 'Segmento inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_segmento_invalido';
  END IF;
  RETURN QUERY
  SELECT f.id, f.nome_cifrado, f.telefone_cifrado, f.email_cifrado, f.endereco_cifrado, f.observacao_cifrada,
         f.dek_cifrada, f.chave_versao, f.cifra_pendente, f.categoria, f.situacao, f.municipio_ibge, f.bairro,
         f.origem_principal,
         coalesce((SELECT jsonb_agg(jsonb_build_object('id', e.id, 'nome', e.nome) ORDER BY e.nome_chave)
                     FROM crm.pessoa_etiqueta pe JOIN crm.etiqueta e ON e.id = pe.etiqueta_id
                    WHERE pe.pessoa_id = f.id), '[]'::jsonb),
         f.total_protocolos, f.ultima_interacao, f.criado_em,
         count(*) OVER ()
    FROM crm.pessoa_ficha f
   WHERE (p_telefone_hmac IS NULL OR f.telefone_hmac = p_telefone_hmac)
     AND (p_email_hmac IS NULL OR f.email_hmac = p_email_hmac)
     AND (p_termos IS NULL OR cardinality(p_termos) = 0
          OR (SELECT count(*) FROM crm.pessoa_termo_idx x WHERE x.pessoa_id = f.id AND x.termo_idx = ANY (p_termos))
             = cardinality(p_termos))
     AND (p_categoria IS NULL OR f.categoria = p_categoria)
     AND (p_situacao IS NULL OR f.situacao = p_situacao)
     AND (p_municipio IS NULL OR f.municipio_ibge = p_municipio)
     AND (p_etiqueta IS NULL OR EXISTS (SELECT 1 FROM crm.pessoa_etiqueta pe JOIN crm.etiqueta e ON e.id = pe.etiqueta_id
                                         WHERE pe.pessoa_id = f.id AND e.nome_chave = lower(p_etiqueta)))
     AND (p_segmento IS NULL OR CASE p_segmento
            WHEN 'recorrentes' THEN f.seg_recorrentes
            WHEN 'novos_30d' THEN f.seg_novos_30d
            WHEN 'aguardando_retorno' THEN f.seg_aguardando_retorno
            WHEN 'liderancas' THEN f.seg_liderancas
            WHEN 'sem_interacao_60d' THEN f.seg_sem_interacao_60d
            ELSE f.seg_canal_whatsapp_presencial END)
   ORDER BY CASE WHEN p_ordem = 'protocolos' THEN f.total_protocolos END DESC NULLS LAST,
            f.ultima_interacao DESC, f.id
   LIMIT greatest(coalesce(p_limite, 50), 1) OFFSET greatest(coalesce(p_offset, 0), 0);
END
$fn$;

-- Listagem paginada: UM evento crm.listar por chamada (só contagem e NOMES dos filtros; E16).
CREATE FUNCTION crm.listar_pessoas(
  p_telefone_hmac bytea, p_email_hmac bytea, p_termos bytea[], p_categoria text, p_situacao text, p_segmento text,
  p_municipio text, p_etiqueta text, p_ordem text, p_limite integer, p_offset integer
) RETURNS TABLE (
  o_id uuid, o_nome_cifrado bytea, o_telefone_cifrado bytea, o_email_cifrado bytea, o_endereco_cifrado bytea,
  o_observacao_cifrada bytea, o_dek_cifrada bytea, o_chave_versao smallint, o_cifra_pendente boolean,
  o_categoria text, o_situacao text, o_municipio_ibge text, o_bairro text, o_origem_principal text,
  o_etiquetas jsonb, o_total_protocolos integer, o_ultima_interacao timestamptz, o_criado_em timestamptz,
  o_total bigint
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_limite integer := least(greatest(coalesce(p_limite, 50), 1), 100); v_total bigint; v_filtros text[] := '{}';
BEGIN
  PERFORM crm._exigir_leitura();
  IF p_telefone_hmac IS NOT NULL OR p_email_hmac IS NOT NULL OR cardinality(coalesce(p_termos, '{}'::bytea[])) > 0 THEN
    v_filtros := array_append(v_filtros, 'busca');
  END IF;
  IF p_categoria IS NOT NULL THEN v_filtros := array_append(v_filtros, 'categoria'); END IF;
  IF p_situacao IS NOT NULL THEN v_filtros := array_append(v_filtros, 'situacao'); END IF;
  IF p_segmento IS NOT NULL THEN v_filtros := array_append(v_filtros, 'segmento'); END IF;
  IF p_municipio IS NOT NULL THEN v_filtros := array_append(v_filtros, 'municipio'); END IF;
  IF p_etiqueta IS NOT NULL THEN v_filtros := array_append(v_filtros, 'etiqueta'); END IF;
  RETURN QUERY SELECT * FROM crm._listar(p_telefone_hmac, p_email_hmac, p_termos, p_categoria, p_situacao, p_segmento,
                                         p_municipio, p_etiqueta, p_ordem, v_limite, p_offset);
  SELECT count(*) INTO v_total FROM crm.pessoa;
  PERFORM auditoria.registrar('crm.listar', 'crm.pessoa', NULL,
    jsonb_build_object('filtros', to_jsonb(v_filtros), 'limite', v_limite, 'base', v_total));
END
$fn$;

-- Autocomplete do "Novo protocolo": no máximo 8, auditado como busca (E14): só o tipo de campo e a contagem.
CREATE FUNCTION crm.sugerir(p_telefone_hmac bytea, p_email_hmac bytea, p_termos bytea[], p_campo text)
RETURNS TABLE (
  o_id uuid, o_nome_cifrado bytea, o_telefone_cifrado bytea, o_email_cifrado bytea, o_endereco_cifrado bytea,
  o_observacao_cifrada bytea, o_dek_cifrada bytea, o_chave_versao smallint, o_cifra_pendente boolean,
  o_categoria text, o_situacao text, o_municipio_ibge text, o_bairro text, o_origem_principal text,
  o_etiquetas jsonb, o_total_protocolos integer, o_ultima_interacao timestamptz, o_criado_em timestamptz,
  o_total bigint
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ids uuid[]; v_total integer;
BEGIN
  PERFORM crm._exigir_leitura();
  IF p_campo NOT IN ('telefone', 'email', 'nome') THEN
    RAISE EXCEPTION 'Campo de busca inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_campo_invalido';
  END IF;
  IF p_telefone_hmac IS NULL AND p_email_hmac IS NULL AND cardinality(coalesce(p_termos, '{}'::bytea[])) = 0 THEN
    RAISE EXCEPTION 'Busca vazia' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_busca_vazia';
  END IF;
  SELECT least(coalesce(max(x.o_total), 0), 8)::integer INTO v_total
    FROM crm._listar(p_telefone_hmac, p_email_hmac, p_termos, NULL, NULL, NULL, NULL, NULL, 'protocolos', 1, 0) x;
  PERFORM auditoria.registrar('crm.sugerir', 'crm.pessoa', NULL, jsonb_build_object('campo', p_campo, 'total', v_total));
  RETURN QUERY SELECT * FROM crm._listar(p_telefone_hmac, p_email_hmac, p_termos, NULL, NULL, NULL, NULL, NULL,
                                         'protocolos', 8, 0);
END
$fn$;

-- Dossiê: a pessoa. p_motivo 'ver' (audita crm.ver) ou 'editar' (exige escrita; o crm.editar posterior é o registro).
CREATE FUNCTION crm.ver_pessoa(p_id uuid, p_motivo text DEFAULT 'ver')
RETURNS TABLE (
  o_id uuid, o_nome_cifrado bytea, o_telefone_cifrado bytea, o_email_cifrado bytea, o_endereco_cifrado bytea,
  o_observacao_cifrada bytea, o_dek_cifrada bytea, o_chave_versao smallint, o_cifra_pendente boolean,
  o_categoria text, o_situacao text, o_municipio_ibge text, o_bairro text, o_origem_principal text,
  o_etiquetas jsonb, o_total_protocolos integer, o_ultima_interacao timestamptz, o_criado_em timestamptz,
  o_total bigint
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF p_motivo = 'editar' THEN
    PERFORM crm._exigir_escrita();
  ELSIF p_motivo = 'ver' THEN
    PERFORM crm._exigir_leitura();
  ELSE
    RAISE EXCEPTION 'Motivo inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_motivo_invalido';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM crm.pessoa p WHERE p.id = p_id) THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_motivo = 'ver' THEN
    PERFORM auditoria.registrar('crm.ver', 'crm.pessoa', p_id::text, '{}'::jsonb);
  END IF;
  RETURN QUERY
  SELECT f.id, f.nome_cifrado, f.telefone_cifrado, f.email_cifrado, f.endereco_cifrado, f.observacao_cifrada,
         f.dek_cifrada, f.chave_versao, f.cifra_pendente, f.categoria, f.situacao, f.municipio_ibge, f.bairro,
         f.origem_principal,
         coalesce((SELECT jsonb_agg(jsonb_build_object('id', e.id, 'nome', e.nome) ORDER BY e.nome_chave)
                     FROM crm.pessoa_etiqueta pe JOIN crm.etiqueta e ON e.id = pe.etiqueta_id
                    WHERE pe.pessoa_id = f.id), '[]'::jsonb),
         f.total_protocolos, f.ultima_interacao, f.criado_em, 1::bigint
    FROM crm.pessoa_ficha f WHERE f.id = p_id;
END
$fn$;

CREATE FUNCTION crm.protocolos_da_pessoa(p_id uuid)
RETURNS TABLE (o_id uuid, o_protocolo text, o_tema text, o_status_publico text, o_canal text, o_municipio_ibge text,
               o_criada_em timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM crm._exigir_leitura();
  RETURN QUERY
  SELECT d.id, d.protocolo, d.tema, d.status_publico, d.canal, d.municipio_ibge, d.criada_em
    FROM atendimento.demanda d WHERE d.pessoa_id = p_id ORDER BY d.criada_em DESC, d.id DESC;
END
$fn$;

-- Cards do Flow30 ligados aos protocolos da pessoa, para o dossiê. Alçada do CRM (não a do Disk30: cards_vinculados
-- continua fechado a quem não é do Disk30). Só devolve o card que quem consulta já pode abrir (mesa.usuario_ve_card);
-- card restrito ou fora da sua visão não aparece nem como contagem.
CREATE FUNCTION crm.cards_da_pessoa(p_id uuid)
RETURNS TABLE (o_id uuid, o_titulo text, o_area_nome text, o_status text, o_protocolo text, o_criado_em timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM crm._exigir_leitura();
  RETURN QUERY
  SELECT t.id, t.titulo, a.nome, t.status, d.protocolo, t.criado_em
    FROM atendimento.demanda d
    JOIN mesa.tarefa t ON t.demanda_id = d.id
    JOIN core.area a ON a.id = t.area_id
   WHERE d.pessoa_id = p_id AND mesa.usuario_ve_card(app.usuario_atual(), t.id)
   ORDER BY t.criado_em ASC, t.id ASC;
END
$fn$;

CREATE FUNCTION crm.etiquetas() RETURNS TABLE (o_id uuid, o_nome text, o_total integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM crm._exigir_leitura();
  RETURN QUERY
  SELECT e.id, e.nome, (SELECT count(*)::integer FROM crm.pessoa_etiqueta pe WHERE pe.etiqueta_id = e.id)
    FROM crm.etiqueta e ORDER BY e.nome_chave;
END
$fn$;

-- Contagens do topo da tela e dos segmentos (agregados; sem dado pessoal, sem auditoria própria).
CREATE FUNCTION crm.resumo()
RETURNS TABLE (o_base_total bigint, o_novos_30d bigint, o_retorno_entregue bigint, o_recorrentes bigint,
               o_protocolos_vinculados bigint, o_aguardando_retorno bigint, o_liderancas bigint,
               o_sem_interacao_60d bigint, o_canal_whatsapp_presencial bigint, o_com_protocolo bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM crm._exigir_leitura();
  RETURN QUERY
  SELECT count(*), count(*) FILTER (WHERE f.seg_novos_30d), count(*) FILTER (WHERE f.retorno_entregue),
         count(*) FILTER (WHERE f.seg_recorrentes), coalesce(sum(f.total_protocolos), 0)::bigint,
         count(*) FILTER (WHERE f.seg_aguardando_retorno), count(*) FILTER (WHERE f.seg_liderancas),
         count(*) FILTER (WHERE f.seg_sem_interacao_60d), count(*) FILTER (WHERE f.seg_canal_whatsapp_presencial),
         count(*) FILTER (WHERE f.total_protocolos >= 1)
    FROM crm.pessoa_ficha f;
END
$fn$;

-- Até p_por pessoas por segmento (iniciais de amostra na aba Segmentos). UM evento crm.listar.
CREATE FUNCTION crm.amostras_segmentos(p_por integer DEFAULT 3)
RETURNS TABLE (o_segmento text, o_id uuid, o_nome_cifrado bytea, o_dek_cifrada bytea, o_chave_versao smallint,
               o_cifra_pendente boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_por integer := least(greatest(coalesce(p_por, 3), 1), 6);
BEGIN
  PERFORM crm._exigir_leitura();
  PERFORM auditoria.registrar('crm.listar', 'crm.pessoa', NULL, jsonb_build_object('escopo', 'resumo', 'por_segmento', v_por));
  RETURN QUERY
  SELECT s.seg, x.id, x.nome_cifrado, x.dek_cifrada, x.chave_versao, x.cifra_pendente
    FROM (VALUES ('recorrentes'), ('novos_30d'), ('aguardando_retorno'), ('liderancas'), ('sem_interacao_60d'),
                 ('canal_whatsapp_presencial')) AS s (seg)
   CROSS JOIN LATERAL (
     SELECT f.id, f.nome_cifrado, f.dek_cifrada, f.chave_versao, f.cifra_pendente
       FROM crm.pessoa_ficha f
      WHERE CASE s.seg WHEN 'recorrentes' THEN f.seg_recorrentes WHEN 'novos_30d' THEN f.seg_novos_30d
                       WHEN 'aguardando_retorno' THEN f.seg_aguardando_retorno WHEN 'liderancas' THEN f.seg_liderancas
                       WHEN 'sem_interacao_60d' THEN f.seg_sem_interacao_60d
                       ELSE f.seg_canal_whatsapp_presencial END
      ORDER BY f.ultima_interacao DESC, f.id LIMIT v_por) x;
END
$fn$;

-- Exportação: mesmos filtros da lista, sem paginação (teto 50.000). Incluir contato exige ver contato inteiro.
CREATE FUNCTION crm.exportar_pessoas(
  p_telefone_hmac bytea, p_email_hmac bytea, p_termos bytea[], p_categoria text, p_situacao text, p_segmento text,
  p_municipio text, p_etiqueta text, p_incluir_contato boolean
) RETURNS TABLE (
  o_id uuid, o_nome_cifrado bytea, o_telefone_cifrado bytea, o_email_cifrado bytea, o_endereco_cifrado bytea,
  o_observacao_cifrada bytea, o_dek_cifrada bytea, o_chave_versao smallint, o_cifra_pendente boolean,
  o_categoria text, o_situacao text, o_municipio_ibge text, o_bairro text, o_origem_principal text,
  o_etiquetas jsonb, o_total_protocolos integer, o_ultima_interacao timestamptz, o_criado_em timestamptz,
  o_total bigint
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_total bigint;
BEGIN
  PERFORM crm._exigir_leitura();
  IF coalesce(p_incluir_contato, false)
     AND NOT (app.tem_papel('chefia') OR app.tem_papel('deputado')
              OR (app.pode_concluir_area(app.id_area('atendimento')) OR app.pode_concluir_area(app.id_area('articulacao')))) THEN
    RAISE EXCEPTION 'Sem permissão para exportar contato de cidadão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT coalesce(max(x.o_total), 0) INTO v_total
    FROM crm._listar(p_telefone_hmac, p_email_hmac, p_termos, p_categoria, p_situacao, p_segmento, p_municipio,
                     p_etiqueta, 'recente', 1, 0) x;
  IF v_total > 50000 THEN
    RAISE EXCEPTION 'Exportação grande demais' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_exportacao_grande';
  END IF;
  PERFORM auditoria.registrar('crm.exportar', 'crm.pessoa', NULL,
    jsonb_build_object('total', v_total, 'incluir_contato', coalesce(p_incluir_contato, false)));
  RETURN QUERY SELECT * FROM crm._listar(p_telefone_hmac, p_email_hmac, p_termos, p_categoria, p_situacao, p_segmento,
                                         p_municipio, p_etiqueta, 'recente', 50000, 0);
END
$fn$;

-- Liga o protocolo ao cidadão (uma vez só). Devolve quantos protocolos o cidadão tem agora.
CREATE FUNCTION crm.vincular_demanda(p_demanda uuid, p_pessoa uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_total integer;
BEGIN
  PERFORM crm._exigir_escrita();
  IF NOT EXISTS (SELECT 1 FROM crm.pessoa p WHERE p.id = p_pessoa) THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE atendimento.demanda SET pessoa_id = p_pessoa WHERE id = p_demanda AND pessoa_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Protocolo inexistente ou já vinculado' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'crm_demanda_nao_vinculavel';
  END IF;
  SELECT count(*)::integer INTO v_total FROM atendimento.demanda d WHERE d.pessoa_id = p_pessoa;
  PERFORM auditoria.registrar('crm.vincular', 'atendimento.demanda', p_demanda::text,
    jsonb_build_object('pessoa_id', p_pessoa));
  RETURN v_total;
END
$fn$;

-- Revogação e concessão: tudo fechado para PUBLIC; o app_api só executa as funções públicas (sem "_" no nome).
DO $bloco$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS assinatura, p.proname FROM pg_proc p WHERE p.pronamespace = 'crm'::regnamespace LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.assinatura);
    IF left(f.proname, 1) <> '_' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_api', f.assinatura);
    END IF;
  END LOOP;
END
$bloco$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. Organograma: cargo funcional e gestor
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE core.usuario
  ADD COLUMN titulo_cargo text,
  ADD COLUMN gestor_id uuid REFERENCES core.usuario (id),
  ADD CONSTRAINT usuario_titulo_cargo_valido CHECK (
    titulo_cargo IS NULL OR (char_length(titulo_cargo) BETWEEN 2 AND 80 AND titulo_cargo = btrim(titulo_cargo)
                             AND titulo_cargo !~ '[[:cntrl:]]')),
  ADD CONSTRAINT usuario_gestor_nao_proprio CHECK (gestor_id IS NULL OR gestor_id <> id);
CREATE INDEX usuario_gestor_idx ON core.usuario (gestor_id) WHERE gestor_id IS NOT NULL;
COMMENT ON COLUMN core.usuario.titulo_cargo IS 'Cargo funcional exibido no organograma (ex.: Chefe de Gabinete). Rótulo: não concede nenhum acesso.';
COMMENT ON COLUMN core.usuario.gestor_id IS 'A quem a pessoa reporta no organograma. Rótulo hierárquico: não concede nenhum acesso (papel, área e RLS é que mandam).';

-- Valores iniciais coerentes (só onde ainda está vazio; não toca login nem papel). O gatilho anti-ciclo nasce DEPOIS.
UPDATE core.usuario u SET titulo_cargo = x.titulo
  FROM (
    SELECT u2.id,
           CASE
             WHEN EXISTS (SELECT 1 FROM core.papel_global g WHERE g.usuario_id = u2.id AND g.ativo AND g.papel = 'deputado')
               THEN 'Deputado Estadual'
             WHEN EXISTS (SELECT 1 FROM core.papel_global g WHERE g.usuario_id = u2.id AND g.ativo AND g.papel = 'chefia')
               THEN 'Chefe de Gabinete'
             WHEN EXISTS (SELECT 1 FROM core.papel_global g WHERE g.usuario_id = u2.id AND g.ativo AND g.papel = 'auditor')
               THEN 'Auditoria Interna'
             WHEN EXISTS (SELECT 1 FROM core.papel_global g WHERE g.usuario_id = u2.id AND g.ativo AND g.papel = 'admin_identidade')
               THEN 'Administração de Identidade'
             ELSE (SELECT CASE m.papel_na_area WHEN 'coordenador' THEN 'Coordenação de ' WHEN 'assessor' THEN 'Assessoria de '
                                               ELSE 'Apoio em ' END || a.nome
                     FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                    WHERE m.usuario_id = u2.id AND m.ativo
                    ORDER BY CASE m.papel_na_area WHEN 'coordenador' THEN 1 WHEN 'assessor' THEN 2 ELSE 3 END, a.nome
                    LIMIT 1)
           END AS titulo
      FROM core.usuario u2
  ) x
 WHERE u.id = x.id AND x.titulo IS NOT NULL AND u.titulo_cargo IS NULL AND u.email NOT LIKE '%@sistema.invalid';

-- gestor: coordenador e chefia reportam ao deputado/chefia; assessor e estagiário, ao coordenador da mesma área.
WITH base AS (
  SELECT (SELECT g.usuario_id FROM core.papel_global g JOIN core.usuario d ON d.id = g.usuario_id
           WHERE g.papel = 'deputado' AND g.ativo AND d.ativo ORDER BY d.criado_em, d.id LIMIT 1) AS deputado,
         (SELECT g.usuario_id FROM core.papel_global g JOIN core.usuario d ON d.id = g.usuario_id
           WHERE g.papel = 'chefia' AND g.ativo AND d.ativo ORDER BY d.criado_em, d.id LIMIT 1) AS chefia
)
UPDATE core.usuario u SET gestor_id = alvo.gestor
  FROM (
    SELECT u2.id,
           CASE
             WHEN EXISTS (SELECT 1 FROM core.papel_global g WHERE g.usuario_id = u2.id AND g.ativo
                             AND g.papel IN ('deputado', 'auditor', 'admin_identidade')) THEN NULL
             WHEN EXISTS (SELECT 1 FROM core.papel_global g WHERE g.usuario_id = u2.id AND g.ativo AND g.papel = 'chefia')
               THEN (SELECT b.deputado FROM base b)
             ELSE coalesce(
                    (SELECT c.usuario_id
                       FROM core.membro_area mu
                       JOIN core.membro_area c ON c.area_id = mu.area_id AND c.ativo AND c.papel_na_area = 'coordenador'
                                              AND c.usuario_id <> u2.id
                       JOIN core.usuario cu ON cu.id = c.usuario_id AND cu.ativo
                      WHERE mu.usuario_id = u2.id AND mu.ativo AND mu.papel_na_area <> 'coordenador'
                      ORDER BY cu.criado_em, cu.id LIMIT 1),
                    (SELECT b.chefia FROM base b))
           END AS gestor
      FROM core.usuario u2
  ) alvo
 WHERE u.id = alvo.id AND u.gestor_id IS NULL AND alvo.gestor IS NOT NULL AND alvo.gestor <> u.id
   AND u.email NOT LIKE '%@sistema.invalid';

-- Gatilho anti-ciclo: sobe a cadeia de gestores a partir do novo gestor; se chegar na própria pessoa, é ciclo.
CREATE FUNCTION core.usuario_gestor_sem_ciclo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_atual uuid := NEW.gestor_id; v_passos integer := 0;
BEGIN
  IF NEW.gestor_id IS NULL THEN
    RETURN NEW;
  END IF;
  WHILE v_atual IS NOT NULL LOOP
    IF v_atual = NEW.id THEN
      RAISE EXCEPTION 'A hierarquia não pode ter ciclo' USING ERRCODE = 'check_violation', CONSTRAINT = 'usuario_gestor_ciclo';
    END IF;
    v_passos := v_passos + 1;
    IF v_passos > 32 THEN
      RAISE EXCEPTION 'Hierarquia funda demais' USING ERRCODE = 'check_violation', CONSTRAINT = 'usuario_hierarquia_funda';
    END IF;
    SELECT u.gestor_id INTO v_atual FROM core.usuario u WHERE u.id = v_atual;
  END LOOP;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION core.usuario_gestor_sem_ciclo() FROM PUBLIC;
CREATE TRIGGER usuario_gestor_sem_ciclo BEFORE INSERT OR UPDATE OF gestor_id ON core.usuario
  FOR EACH ROW EXECUTE FUNCTION core.usuario_gestor_sem_ciclo();

-- Cargo e nível de uma pessoa (precedência: N1 > especiais > coordenador > assessor > estagiário/apoio).
CREATE FUNCTION equipe._cargo(p_usuario uuid, OUT o_nivel text, OUT o_papel text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM core.papel_global g WHERE g.usuario_id = p_usuario AND g.ativo AND g.papel = 'deputado') THEN
    o_nivel := 'N1'; o_papel := 'deputado';
  ELSIF EXISTS (SELECT 1 FROM core.papel_global g WHERE g.usuario_id = p_usuario AND g.ativo AND g.papel = 'chefia') THEN
    o_nivel := 'N1'; o_papel := 'chefia';
  ELSIF EXISTS (SELECT 1 FROM core.papel_global g WHERE g.usuario_id = p_usuario AND g.ativo AND g.papel = 'auditor') THEN
    o_nivel := 'ESP_AUDITORIA'; o_papel := 'auditor';
  ELSIF EXISTS (SELECT 1 FROM core.papel_global g WHERE g.usuario_id = p_usuario AND g.ativo AND g.papel = 'admin_identidade') THEN
    o_nivel := 'ESP_ADMIN'; o_papel := 'admin_identidade';
  ELSIF EXISTS (SELECT 1 FROM core.membro_area m WHERE m.usuario_id = p_usuario AND m.ativo AND m.papel_na_area = 'coordenador') THEN
    o_nivel := 'N2'; o_papel := 'coordenador';
  ELSIF EXISTS (SELECT 1 FROM core.membro_area m WHERE m.usuario_id = p_usuario AND m.ativo AND m.papel_na_area = 'assessor') THEN
    o_nivel := 'N3'; o_papel := 'assessor';
  ELSIF EXISTS (SELECT 1 FROM core.membro_area m WHERE m.usuario_id = p_usuario AND m.ativo AND m.papel_na_area = 'estagiario') THEN
    o_nivel := 'N4'; o_papel := 'estagiario';
  ELSE
    o_nivel := 'N4'; o_papel := 'sem_area';
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION equipe._cargo(uuid) FROM PUBLIC;

-- Leitura do organograma: pessoas ATIVAS (sem a conta de serviço), como o diretório da 0033. Sem e-mail.
-- gestor_id só aparece quando o gestor também está ativo (a árvore nunca aponta para quem saiu).
CREATE FUNCTION equipe.organograma()
RETURNS TABLE (o_id uuid, o_nome text, o_handle text, o_avatar_versao integer, o_online boolean, o_nivel text,
               o_papel text, o_titulo_cargo text, o_areas jsonb, o_gestor_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM equipe.exigir_observador();
  RETURN QUERY
  SELECT p.id, p.nome, pf.handle, p.avatar_versao,
         coalesce(u.ultimo_acesso_em >= app.agora() - interval '15 minutes', false),
         c.o_nivel, c.o_papel, u.titulo_cargo,
         coalesce((SELECT jsonb_agg(jsonb_build_object('codigo', a.codigo, 'nome', a.nome) ORDER BY a.nome)
                     FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                    WHERE m.usuario_id = p.id AND m.ativo), '[]'::jsonb),
         (SELECT g.id FROM core.usuario g WHERE g.id = u.gestor_id AND g.ativo
             AND NOT equipe.gestao_conta_de_servico(g.email))
    FROM core.pessoa p
    JOIN core.usuario u ON u.id = p.id
    LEFT JOIN core.perfil pf ON pf.usuario_id = p.id
    CROSS JOIN LATERAL equipe._cargo(p.id) c
   WHERE u.ativo AND NOT equipe.gestao_conta_de_servico(u.email)
   ORDER BY c.o_nivel, lower(p.nome), p.id;
END
$fn$;

CREATE FUNCTION equipe.cargos_contagem() RETURNS TABLE (o_nivel text, o_membros integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM equipe.exigir_observador();
  RETURN QUERY
  SELECT c.o_nivel, count(*)::integer
    FROM core.usuario u CROSS JOIN LATERAL equipe._cargo(u.id) c
   WHERE u.ativo AND NOT equipe.gestao_conta_de_servico(u.email)
   GROUP BY c.o_nivel;
END
$fn$;

-- Hierarquia na gestão: lista (só chefia/deputado) e edição. p_campos diz o que mexer ('titulo_cargo', 'gestor_id'), para
-- que NULL possa limpar. Mesmas travas da gestao_editar (0034): chefia/deputado só o deputado altera (ou a própria
-- pessoa); auditor e admin_identidade são intocáveis; ciclo é recusado pelo gatilho.
CREATE FUNCTION equipe.gestao_hierarquia_listar()
RETURNS TABLE (o_id uuid, o_titulo_cargo text, o_gestor_id uuid, o_gestor_nome text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM equipe.gestao_exigir();
  RETURN QUERY
  SELECT u.id, u.titulo_cargo, u.gestor_id, g.nome
    FROM core.usuario u LEFT JOIN core.usuario g ON g.id = u.gestor_id
   WHERE NOT equipe.gestao_conta_de_servico(u.email);
END
$fn$;

CREATE FUNCTION equipe.gestao_hierarquia(p_id uuid, p_titulo_cargo text, p_gestor_id uuid, p_campos text[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid;
  v_deputado boolean;
  v_alvo core.usuario%ROWTYPE;
  v_gestor core.usuario%ROWTYPE;
  v_titulo text;
  v_campos text[] := coalesce(p_campos, '{}'::text[]);
  v_gestor_de uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(7011, 0);
  v_ator := equipe.gestao_exigir();
  v_deputado := app.usuario_tem_papel(v_ator, 'deputado');
  IF cardinality(v_campos) = 0 OR EXISTS (SELECT 1 FROM unnest(v_campos) c WHERE c IS NULL OR c NOT IN ('titulo_cargo', 'gestor_id')) THEN
    RAISE EXCEPTION 'Campos inválidos' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_hierarquia_campos';
  END IF;
  SELECT * INTO v_alvo FROM core.usuario u WHERE u.id = p_id FOR UPDATE;
  IF NOT FOUND OR equipe.gestao_conta_de_servico(v_alvo.email) THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF equipe.gestao_protegido(p_id) THEN
    RAISE EXCEPTION 'Esta conta é gerida só pela administração de identidade' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF equipe.gestao_eh_chefe(p_id) AND p_id <> v_ator AND NOT v_deputado THEN
    RAISE EXCEPTION 'Só o deputado altera chefia e deputado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_gestor_de := v_alvo.gestor_id;

  IF 'titulo_cargo' = ANY (v_campos) THEN
    v_titulo := nullif(btrim(regexp_replace(coalesce(p_titulo_cargo, ''), '\s+', ' ', 'g')), '');
    IF v_titulo IS NOT NULL AND (char_length(v_titulo) NOT BETWEEN 2 AND 80 OR v_titulo ~ '[[:cntrl:]]') THEN
      RAISE EXCEPTION 'Cargo inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_titulo_invalido';
    END IF;
    UPDATE core.usuario SET titulo_cargo = v_titulo WHERE id = p_id;
  END IF;
  IF 'gestor_id' = ANY (v_campos) THEN
    IF p_gestor_id IS NOT NULL THEN
      SELECT * INTO v_gestor FROM core.usuario g WHERE g.id = p_gestor_id;
      IF NOT FOUND OR NOT v_gestor.ativo OR equipe.gestao_conta_de_servico(v_gestor.email) OR p_gestor_id = p_id THEN
        RAISE EXCEPTION 'Gestor inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_gestor_invalido';
      END IF;
    END IF;
    UPDATE core.usuario SET gestor_id = p_gestor_id WHERE id = p_id;
  END IF;

  PERFORM auditoria.registrar('equipe.gestao_hierarquia', 'core.usuario', p_id::text,
    jsonb_build_object('usuario_id', p_id, 'campos', to_jsonb(v_campos),
                       'gestor_de', v_gestor_de,
                       'gestor_para', CASE WHEN 'gestor_id' = ANY (v_campos) THEN p_gestor_id ELSE v_gestor_de END));
END
$fn$;

REVOKE ALL ON FUNCTION equipe.organograma(), equipe.cargos_contagem(), equipe.gestao_hierarquia_listar(),
  equipe.gestao_hierarquia(uuid, text, uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.organograma(), equipe.cargos_contagem(), equipe.gestao_hierarquia_listar(),
  equipe.gestao_hierarquia(uuid, text, uuid, text[]) TO app_api;

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. Backfill: protocolos que já têm contato viram (ou reaproveitam) cascas do CRM. Anônimos ficam com pessoa_id NULL.
-- ---------------------------------------------------------------------------------------------------------------------
SELECT crm._sincronizar(NULL, true);

-- ---------------------------------------------------------------------------------------------------------------------
-- Rótulos das áreas (o slug nunca muda: as políticas e as migrations históricas usam o código).
-- atendimento passa a se chamar "Mobilização" (a área mobilizacao, que nasceu vazia na 0001, sai de cena para não haver dois
-- nomes iguais); articulacao passa a "Articulação Política".
-- ---------------------------------------------------------------------------------------------------------------------
UPDATE core.area SET nome = 'Mobilização' WHERE codigo = 'atendimento';
UPDATE core.area SET ativa = false
 WHERE codigo = 'mobilizacao'
   AND NOT EXISTS (SELECT 1 FROM core.membro_area m WHERE m.area_id = core.area.id AND m.ativo);
UPDATE core.area SET nome = 'Articulação Política' WHERE codigo = 'articulacao';
