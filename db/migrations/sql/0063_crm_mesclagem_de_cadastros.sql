-- 0063 — CRM30 (PR #119): detecção e mesclagem de cadastros duplicados.
--
-- 1. O cadastro absorvido não é apagado: fica arquivado com o ponteiro `mesclada_em_id` (sempre um salto só), fora de
--    listas, contagens e buscas. Os dados dele seguem cifrados no envelope original.
-- 2. Telefone e e-mail que não ficam no principal viram `crm.indice_antigo`: protocolo, conversa, cadastro e busca
--    continuam chegando ao principal, e o mesmo contato não recria a duplicata.
-- 3. crm.mesclar_pessoas() faz tudo numa transação: trava os dois registros em ordem de id, confere que nada mudou desde
--    a prévia, reaponta os vínculos e audita só ids, contagens e nomes de campo.
-- 4. Funções existentes mudam por troca pontual sobre a definição VIGENTE; a migration aborta se o trecho não estiver lá.

ALTER TABLE crm.pessoa
  ADD COLUMN mesclada_em_id uuid,
  ADD COLUMN mesclada_em    timestamptz,
  ADD COLUMN mesclada_por   uuid;

ALTER TABLE crm.pessoa
  ADD CONSTRAINT pessoa_mesclada_em_id_fkey FOREIGN KEY (mesclada_em_id) REFERENCES crm.pessoa (id) NOT VALID,
  ADD CONSTRAINT pessoa_mesclada_por_fkey FOREIGN KEY (mesclada_por) REFERENCES core.usuario (id) NOT VALID,
  ADD CONSTRAINT pessoa_mesclagem_coerente CHECK (
    (mesclada_em_id IS NULL AND mesclada_em IS NULL AND mesclada_por IS NULL)
    OR (mesclada_em_id IS NOT NULL AND mesclada_em_id <> id AND mesclada_em IS NOT NULL
        AND telefone_hmac IS NULL AND email_hmac IS NULL)
  ) NOT VALID;
ALTER TABLE crm.pessoa VALIDATE CONSTRAINT pessoa_mesclada_em_id_fkey;
ALTER TABLE crm.pessoa VALIDATE CONSTRAINT pessoa_mesclada_por_fkey;
ALTER TABLE crm.pessoa VALIDATE CONSTRAINT pessoa_mesclagem_coerente;
CREATE INDEX pessoa_mesclada_idx ON crm.pessoa (mesclada_em_id) WHERE mesclada_em_id IS NOT NULL;

CREATE TABLE crm.indice_antigo (
  tipo          text NOT NULL CHECK (tipo IN ('telefone', 'email')),
  hmac          bytea NOT NULL CHECK (octet_length(hmac) = 32),
  indice_versao smallint NOT NULL,
  pessoa_id     uuid NOT NULL REFERENCES crm.pessoa (id) ON DELETE CASCADE,
  origem_id     uuid NOT NULL REFERENCES crm.pessoa (id) ON DELETE CASCADE,
  criado_em     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT indice_antigo_pkey PRIMARY KEY (tipo, hmac)
);
CREATE INDEX indice_antigo_pessoa_idx ON crm.indice_antigo (pessoa_id);
ALTER TABLE crm.indice_antigo ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.indice_antigo FORCE ROW LEVEL SECURITY;
CREATE POLICY indice_antigo_dono ON crm.indice_antigo TO app_migrator USING (true) WITH CHECK (true);

-- --- auxiliares (sem GRANT: só as funções do dono chamam) ---------------------------------------------------------

CREATE FUNCTION crm._vigente(p_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT coalesce((SELECT p.mesclada_em_id FROM crm.pessoa p WHERE p.id = p_id), p_id) $fn$;

-- Telefone antes de e-mail; em cada um, o cadastro vivo antes do índice antigo.
CREATE FUNCTION crm._pessoa_por_indice(p_telefone_hmac bytea, p_email_hmac bytea) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce(
    (SELECT p.id FROM crm.pessoa p WHERE p.telefone_hmac = p_telefone_hmac),
    (SELECT k.pessoa_id FROM crm.indice_antigo k WHERE k.tipo = 'telefone' AND k.hmac = p_telefone_hmac),
    (SELECT p.id FROM crm.pessoa p WHERE p.email_hmac = p_email_hmac),
    (SELECT k.pessoa_id FROM crm.indice_antigo k WHERE k.tipo = 'email' AND k.hmac = p_email_hmac))
$fn$;

-- Edição de contato: índice antigo de OUTRA pessoa é duplicidade; o da própria volta a ser o principal.
CREATE FUNCTION crm._assumir_indices(p_id uuid, p_telefone_hmac bytea, p_email_hmac bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM crm.indice_antigo k
              WHERE k.pessoa_id <> p_id
                AND ((k.tipo = 'telefone' AND k.hmac = p_telefone_hmac) OR (k.tipo = 'email' AND k.hmac = p_email_hmac))) THEN
    RAISE EXCEPTION 'Contato já pertence a outro cadastro'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'indice_antigo_pkey';
  END IF;
  DELETE FROM crm.indice_antigo k
   WHERE k.pessoa_id = p_id
     AND ((k.tipo = 'telefone' AND k.hmac = p_telefone_hmac) OR (k.tipo = 'email' AND k.hmac = p_email_hmac));
END
$fn$;

-- Quem resolveu a pessoa antes de uma mesclagem e grava depois não prende o vínculo no cadastro arquivado:
-- FOR KEY SHARE espera o FOR UPDATE da mesclagem e relê a linha já confirmada.
CREATE FUNCTION crm._vinculo_vigente() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_destino uuid;
BEGIN
  IF NEW.pessoa_id IS NOT NULL THEN
    SELECT p.mesclada_em_id INTO v_destino FROM crm.pessoa p WHERE p.id = NEW.pessoa_id FOR KEY SHARE;
    IF v_destino IS NOT NULL THEN
      NEW.pessoa_id := v_destino;
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER trg_demanda_vinculo_vigente BEFORE INSERT OR UPDATE OF pessoa_id ON atendimento.demanda
  FOR EACH ROW EXECUTE FUNCTION crm._vinculo_vigente();
CREATE TRIGGER trg_conversa_vinculo_vigente BEFORE INSERT OR UPDATE OF pessoa_id ON atendimento.conversa
  FOR EACH ROW EXECUTE FUNCTION crm._vinculo_vigente();
CREATE TRIGGER trg_grupo_membro_vinculo_vigente BEFORE INSERT OR UPDATE OF pessoa_id ON crm.grupo_membro
  FOR EACH ROW EXECUTE FUNCTION crm._vinculo_vigente();

-- --- mesclagem ----------------------------------------------------------------------------------------------------

-- Mais estreito que escrever no CRM30: exige escrever E ver o contato inteiro (fora estagiário e deputado).
CREATE FUNCTION crm.pode_mesclar() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT app.usuario_atual() IS NOT NULL
     AND (app.tem_papel('chefia')
          OR app.pode_concluir_area(app.id_area('atendimento'))
          OR app.pode_concluir_area(app.id_area('articulacao')))
$fn$;

CREATE FUNCTION crm._exigir_mesclagem() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NOT coalesce(crm.pode_mesclar(), false) THEN
    RAISE EXCEPTION 'Sem permissão para mesclar cadastros' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN app.usuario_atual();
END
$fn$;

CREATE FUNCTION crm.vigente(p_id uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM crm._exigir_leitura();
  RETURN crm._vigente(p_id);
END
$fn$;

-- O que a prévia precisa além de ver_pessoa: a versão (para recusar mesclagem sobre dado velho) e as conversas.
CREATE FUNCTION crm.dados_da_mesclagem(p_id uuid) RETURNS TABLE (o_atualizado_em timestamptz, o_conversas integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM crm._exigir_mesclagem();
  RETURN QUERY
  SELECT p.atualizado_em, (SELECT count(*)::integer FROM atendimento.conversa c WHERE c.pessoa_id = p.id)
    FROM crm.pessoa p WHERE p.id = p_id AND p.mesclada_em_id IS NULL;
END
$fn$;

-- Possíveis duplicatas: o mesmo conjunto de índices de nome (mesmas palavras e mesmo nome completo). Nome de uma
-- palavra só não conta. Telefone e e-mail iguais não chegam aqui: o banco já os recusa.
CREATE FUNCTION crm.homonimos(p_id uuid) RETURNS TABLE (
  o_id uuid, o_nome_cifrado bytea, o_telefone_cifrado bytea, o_email_cifrado bytea, o_dek_cifrada bytea,
  o_chave_versao smallint, o_cifra_pendente boolean, o_municipio_ibge text, o_bairro text, o_total_protocolos integer
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_termos bytea[];
  v_total integer;
BEGIN
  PERFORM crm._exigir_mesclagem();
  v_termos := ARRAY(SELECT t.termo_idx FROM crm.pessoa_termo_idx t WHERE t.pessoa_id = p_id);
  IF cardinality(v_termos) < 2 THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT f.id, f.nome_cifrado, f.telefone_cifrado, f.email_cifrado, f.dek_cifrada, f.chave_versao, f.cifra_pendente,
         f.municipio_ibge, f.bairro, f.total_protocolos
    FROM (SELECT t.pessoa_id FROM crm.pessoa_termo_idx t
           WHERE t.termo_idx = ANY (v_termos) AND t.pessoa_id <> p_id
           GROUP BY t.pessoa_id HAVING count(*) = cardinality(v_termos)) i
    JOIN crm.pessoa_ficha f ON f.id = i.pessoa_id
   WHERE (SELECT count(*) FROM crm.pessoa_termo_idx x WHERE x.pessoa_id = f.id) = cardinality(v_termos)
   ORDER BY f.ultima_interacao DESC, f.id
   LIMIT 5;
  GET DIAGNOSTICS v_total = ROW_COUNT;
  IF v_total > 0 THEN
    PERFORM auditoria.registrar('crm.sugerir', 'crm.pessoa', p_id::text,
      jsonb_build_object('campo', 'homonimo', 'total', v_total));
  END IF;
END
$fn$;

CREATE FUNCTION crm.mesclar_pessoas(
  p_origem uuid, p_destino uuid, p_origem_versao timestamptz, p_destino_versao timestamptz,
  p_nome_cifrado bytea, p_telefone_cifrado bytea, p_email_cifrado bytea, p_endereco_cifrado bytea,
  p_observacao_cifrada bytea, p_dek_cifrada bytea, p_chave_versao smallint, p_indice_versao smallint,
  p_telefone_hmac bytea, p_email_hmac bytea, p_termos bytea[], p_categoria text, p_municipio_ibge text,
  p_bairro text, p_campos_do_absorvido text[]
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid;
  v_origem crm.pessoa%ROWTYPE;
  v_destino crm.pessoa%ROWTYPE;
  v_termos bytea[] := coalesce(p_termos, '{}'::bytea[]);
  v_campos text[] := coalesce(p_campos_do_absorvido, '{}'::text[]);
  v_protocolos integer;
  v_conversas integer;
  v_grupos integer;
  v_etiquetas integer;
  v_contagens jsonb;
BEGIN
  v_ator := crm._exigir_mesclagem();
  IF p_origem IS NULL OR p_destino IS NULL OR p_origem = p_destino THEN
    RAISE EXCEPTION 'Não dá para mesclar um cadastro com ele mesmo'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_mesclar_mesmo';
  END IF;
  IF cardinality(v_termos) > 24 OR EXISTS (SELECT 1 FROM unnest(v_termos) t WHERE t IS NULL OR octet_length(t) <> 32) THEN
    RAISE EXCEPTION 'Termos inválidos' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_termos_invalidos';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_campos) c
              WHERE c IS NULL OR c NOT IN ('nome', 'telefone', 'email', 'endereco', 'observacao', 'categoria',
                                           'municipio_ibge', 'bairro')) THEN
    RAISE EXCEPTION 'Campo inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_campo_invalido';
  END IF;

  -- Ordem fixa de travas (menor id primeiro): duas mesclagens cruzadas não travam uma à outra.
  PERFORM 1 FROM crm.pessoa p WHERE p.id = least(p_origem, p_destino) FOR UPDATE;
  PERFORM 1 FROM crm.pessoa p WHERE p.id = greatest(p_origem, p_destino) FOR UPDATE;
  SELECT * INTO v_origem FROM crm.pessoa p WHERE p.id = p_origem;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT * INTO v_destino FROM crm.pessoa p WHERE p.id = p_destino;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_origem.mesclada_em_id IS NOT NULL OR v_destino.mesclada_em_id IS NOT NULL THEN
    RAISE EXCEPTION 'Cadastro já mesclado' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_ja_mesclado';
  END IF;
  IF v_origem.cifra_pendente OR v_destino.cifra_pendente THEN
    RAISE EXCEPTION 'Contato ainda não foi aberto' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_contato_ilegivel';
  END IF;
  IF v_origem.atualizado_em IS DISTINCT FROM p_origem_versao
     OR v_destino.atualizado_em IS DISTINCT FROM p_destino_versao THEN
    RAISE EXCEPTION 'Cadastro alterado desde a prévia'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_mesclar_conflito';
  END IF;
  IF (SELECT count(DISTINCT pe.etiqueta_id) FROM crm.pessoa_etiqueta pe WHERE pe.pessoa_id IN (p_origem, p_destino)) > 20 THEN
    RAISE EXCEPTION 'Etiquetas demais' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_etiquetas_limite';
  END IF;

  UPDATE atendimento.demanda SET pessoa_id = p_destino WHERE pessoa_id = p_origem;
  GET DIAGNOSTICS v_protocolos = ROW_COUNT;
  UPDATE atendimento.conversa SET pessoa_id = p_destino WHERE pessoa_id = p_origem;
  GET DIAGNOSTICS v_conversas = ROW_COUNT;

  INSERT INTO crm.grupo_membro (grupo_id, pessoa_id, origem_nota, adicionado_por, adicionado_em)
  SELECT m.grupo_id, p_destino, m.origem_nota, m.adicionado_por, m.adicionado_em
    FROM crm.grupo_membro m WHERE m.pessoa_id = p_origem
  ON CONFLICT DO NOTHING;
  DELETE FROM crm.grupo_membro WHERE pessoa_id = p_origem;
  GET DIAGNOSTICS v_grupos = ROW_COUNT;

  INSERT INTO crm.pessoa_etiqueta (pessoa_id, etiqueta_id, criada_em)
  SELECT p_destino, pe.etiqueta_id, pe.criada_em FROM crm.pessoa_etiqueta pe WHERE pe.pessoa_id = p_origem
  ON CONFLICT DO NOTHING;
  DELETE FROM crm.pessoa_etiqueta WHERE pessoa_id = p_origem;
  GET DIAGNOSTICS v_etiquetas = ROW_COUNT;

  -- O absorvido solta os índices únicos antes de o principal assumir o que foi escolhido.
  UPDATE crm.pessoa SET telefone_hmac = NULL, email_hmac = NULL, mesclada_em_id = p_destino, mesclada_em = now(),
         mesclada_por = v_ator, atualizado_em = now()
   WHERE id = p_origem;
  UPDATE crm.pessoa SET mesclada_em_id = p_destino WHERE mesclada_em_id = p_origem;
  UPDATE crm.indice_antigo SET pessoa_id = p_destino WHERE pessoa_id = p_origem;
  INSERT INTO crm.indice_antigo (tipo, hmac, indice_versao, pessoa_id, origem_id)
  SELECT v.tipo, v.hmac, v.versao, p_destino, v.de
    FROM (VALUES ('telefone', v_origem.telefone_hmac, v_origem.indice_versao, p_origem),
                 ('email', v_origem.email_hmac, v_origem.indice_versao, p_origem),
                 ('telefone', v_destino.telefone_hmac, v_destino.indice_versao, p_destino),
                 ('email', v_destino.email_hmac, v_destino.indice_versao, p_destino)) AS v (tipo, hmac, versao, de)
   WHERE v.hmac IS NOT NULL
  ON CONFLICT (tipo, hmac) DO UPDATE SET pessoa_id = excluded.pessoa_id;
  DELETE FROM crm.indice_antigo k
   WHERE (k.tipo = 'telefone' AND k.hmac = p_telefone_hmac) OR (k.tipo = 'email' AND k.hmac = p_email_hmac);

  UPDATE crm.pessoa SET
      nome_cifrado = p_nome_cifrado, telefone_cifrado = p_telefone_cifrado, email_cifrado = p_email_cifrado,
      endereco_cifrado = p_endereco_cifrado, observacao_cifrada = p_observacao_cifrada,
      dek_cifrada = p_dek_cifrada, chave_versao = p_chave_versao, indice_versao = p_indice_versao,
      telefone_hmac = p_telefone_hmac, email_hmac = p_email_hmac,
      categoria = coalesce(p_categoria, categoria),
      -- Arquivado só se os dois estavam: senão um protocolo aberto sumiria de "Aguardando retorno".
      situacao = CASE WHEN v_origem.situacao = 'arquivado' AND v_destino.situacao = 'arquivado'
                      THEN 'arquivado' ELSE 'ativo' END,
      municipio_ibge = p_municipio_ibge, bairro = nullif(btrim(p_bairro), ''),
      origem_principal = coalesce(v_destino.origem_principal, v_origem.origem_principal),
      criado_em = least(v_origem.criado_em, v_destino.criado_em), atualizado_em = now()
   WHERE id = p_destino;

  DELETE FROM crm.pessoa_termo_idx WHERE pessoa_id IN (p_origem, p_destino);
  INSERT INTO crm.pessoa_termo_idx (pessoa_id, termo_idx) SELECT DISTINCT p_destino, t FROM unnest(v_termos) t;

  v_contagens := jsonb_build_object('protocolos', v_protocolos, 'conversas', v_conversas, 'grupos', v_grupos,
                                    'etiquetas', v_etiquetas);
  PERFORM auditoria.registrar('crm.mesclar', 'crm.pessoa', p_destino::text,
    v_contagens || jsonb_build_object('origem_id', p_origem, 'campos_do_absorvido', to_jsonb(v_campos)));
  RETURN v_contagens;
END
$fn$;

REVOKE ALL ON FUNCTION
  crm._vigente(uuid),
  crm._pessoa_por_indice(bytea, bytea),
  crm._assumir_indices(uuid, bytea, bytea),
  crm._vinculo_vigente(),
  crm._exigir_mesclagem(),
  crm.pode_mesclar(),
  crm.vigente(uuid),
  crm.dados_da_mesclagem(uuid),
  crm.homonimos(uuid),
  crm.mesclar_pessoas(uuid, uuid, timestamptz, timestamptz, bytea, bytea, bytea, bytea, bytea, bytea, smallint,
                      smallint, bytea, bytea, bytea[], text, text, text, text[])
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  crm.pode_mesclar(),
  crm.vigente(uuid),
  crm.dados_da_mesclagem(uuid),
  crm.homonimos(uuid),
  crm.mesclar_pessoas(uuid, uuid, timestamptz, timestamptz, bytea, bytea, bytea, bytea, bytea, bytea, smallint,
                      smallint, bytea, bytea, bytea[], text, text, text, text[])
  TO app_api;

-- Lista, grupo, dossiê, resumo e CSV leem a ficha: o absorvido some de todos de uma vez. Mesmas colunas.
CREATE OR REPLACE VIEW crm.pessoa_ficha AS
SELECT p.id, p.nome_cifrado, p.telefone_cifrado, p.email_cifrado, p.endereco_cifrado, p.observacao_cifrada,
       p.dek_cifrada, p.chave_versao, p.indice_versao, p.telefone_hmac, p.email_hmac, p.cifra_pendente, p.categoria,
       CASE WHEN p.situacao = 'arquivado' THEN 'arquivado'
            WHEN m.aguardando THEN 'aguardando_retorno'
            ELSE 'ativo' END AS situacao,
       p.municipio_ibge, p.bairro, p.origem_principal, p.criado_por, p.criado_em, p.atualizado_em,
       m.total_protocolos,
       coalesce(m.ultima, p.criado_em) AS ultima_interacao,
       m.retorno_entregue,
       (m.total_protocolos >= 2) AS seg_recorrentes,
       (p.criado_em >= now() - interval '30 days') AS seg_novos_30d,
       (p.situacao <> 'arquivado' AND m.aguardando) AS seg_aguardando_retorno,
       (p.categoria IN ('lideranca', 'entidade')) AS seg_liderancas,
       (p.situacao <> 'arquivado' AND coalesce(m.ultima, p.criado_em) < now() - interval '60 days') AS seg_sem_interacao_60d,
       (p.origem_principal IN ('whatsapp_business', 'presencial')) AS seg_canal_whatsapp_presencial
  FROM crm.pessoa p
 CROSS JOIN LATERAL (
   SELECT count(*)::integer AS total_protocolos,
          max(d.atualizada_em) AS ultima,
          coalesce(bool_or(d.status_publico NOT IN ('respondida', 'arquivada') AND d.resposta_entregue_em IS NULL), false) AS aguardando,
          coalesce(bool_or(d.resposta_entregue_em IS NOT NULL), false) AS retorno_entregue
     FROM atendimento.demanda d WHERE d.pessoa_id = p.id) m
 WHERE p.mesclada_em_id IS NULL;

DO $do$
DECLARE
  r record;
  v_def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- protocolo, conversa e cadastro novos chegam ao principal também pelo contato antigo
    ('atendimento.conversa_receber(uuid, text, bytea, bytea, bytea, bytea, integer, uuid, text, bytea, bytea, integer)',
     $a$SELECT p.id INTO v_pessoa FROM crm.pessoa p WHERE p.telefone_hmac = p_contato_hmac;$a$,
     $b$v_pessoa := crm._pessoa_por_indice(p_contato_hmac, NULL);$b$),
    ('atendimento.conversa_receber(uuid, text, bytea, bytea, bytea, bytea, integer, uuid, text, bytea, bytea, integer)',
     $a$SET pessoa_id = (SELECT p.id FROM crm.pessoa p WHERE p.telefone_hmac = c.contato_hmac)$a$,
     $b$SET pessoa_id = crm._pessoa_por_indice(c.contato_hmac, NULL)$b$),
    ('crm._sincronizar(uuid, boolean)',
     $a$SELECT p.id INTO v_pessoa FROM crm.pessoa p WHERE p.telefone_hmac = r.telefone_idx;$a$,
     $b$v_pessoa := crm._pessoa_por_indice(r.telefone_idx, NULL);$b$),
    ('crm._sincronizar(uuid, boolean)',
     $a$SELECT p.id INTO v_pessoa FROM crm.pessoa p WHERE p.email_hmac = r.email_idx;$a$,
     $b$v_pessoa := crm._pessoa_por_indice(NULL, r.email_idx);$b$),
    ('crm.registrar_pessoa(uuid, bytea, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea, bytea, bytea[], text, text, text, text, text, text[])',
     $a$SELECT p.id INTO v_existente FROM crm.pessoa p WHERE p.telefone_hmac = p_telefone_hmac;$a$,
     $b$v_existente := crm._pessoa_por_indice(p_telefone_hmac, NULL);$b$),
    ('crm.registrar_pessoa(uuid, bytea, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea, bytea, bytea[], text, text, text, text, text, text[])',
     $a$SELECT p.id INTO v_existente FROM crm.pessoa p WHERE p.email_hmac = p_email_hmac;$a$,
     $b$v_existente := crm._pessoa_por_indice(NULL, p_email_hmac);$b$),
    -- busca por telefone ou e-mail antigo
    ('crm._listar(bytea, bytea, bytea[], text, text, text, text, text, text, integer, integer)',
     $a$f.telefone_hmac = p_telefone_hmac)$a$,
     $b$f.telefone_hmac = p_telefone_hmac OR EXISTS (SELECT 1 FROM crm.indice_antigo k WHERE k.tipo = 'telefone' AND k.hmac = p_telefone_hmac AND k.pessoa_id = f.id))$b$),
    ('crm._listar(bytea, bytea, bytea[], text, text, text, text, text, text, integer, integer)',
     $a$f.email_hmac = p_email_hmac)$a$,
     $b$f.email_hmac = p_email_hmac OR EXISTS (SELECT 1 FROM crm.indice_antigo k WHERE k.tipo = 'email' AND k.hmac = p_email_hmac AND k.pessoa_id = f.id))$b$),
    ('crm.listar_pessoas_grupo(uuid, bytea, bytea, bytea[], text, text, text, text, text, integer, integer)',
     $a$f.telefone_hmac = p_telefone_hmac)$a$,
     $b$f.telefone_hmac = p_telefone_hmac OR EXISTS (SELECT 1 FROM crm.indice_antigo k WHERE k.tipo = 'telefone' AND k.hmac = p_telefone_hmac AND k.pessoa_id = f.id))$b$),
    ('crm.listar_pessoas_grupo(uuid, bytea, bytea, bytea[], text, text, text, text, text, integer, integer)',
     $a$f.email_hmac = p_email_hmac)$a$,
     $b$f.email_hmac = p_email_hmac OR EXISTS (SELECT 1 FROM crm.indice_antigo k WHERE k.tipo = 'email' AND k.hmac = p_email_hmac AND k.pessoa_id = f.id))$b$),
    ('crm.listar_pessoas(bytea, bytea, bytea[], text, text, text, text, text, text, integer, integer)',
     $a$SELECT count(*) INTO v_total FROM crm.pessoa;$a$,
     $b$SELECT count(*) INTO v_total FROM crm.pessoa WHERE mesclada_em_id IS NULL;$b$),
    -- o arquivado não recebe escrita
    ('crm.atualizar_pessoa(uuid, bytea, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea, bytea, bytea[], text, text, text, text, text, text[], text[])',
     $a$UPDATE crm.pessoa SET$a$,
     $b$PERFORM crm._assumir_indices(p_id, p_telefone_hmac, p_email_hmac);
  UPDATE crm.pessoa SET$b$),
    ('crm.atualizar_pessoa(uuid, bytea, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea, bytea, bytea[], text, text, text, text, text, text[], text[])',
     $a$WHERE id = p_id;$a$,
     $b$WHERE id = p_id AND mesclada_em_id IS NULL;$b$),
    ('crm.ver_pessoa(uuid, text)',
     $a$FROM crm.pessoa p WHERE p.id = p_id)$a$,
     $b$FROM crm.pessoa p WHERE p.id = p_id AND p.mesclada_em_id IS NULL)$b$),
    ('crm.vincular_demanda(uuid, uuid)',
     $a$FROM crm.pessoa p WHERE p.id = p_pessoa)$a$,
     $b$FROM crm.pessoa p WHERE p.id = p_pessoa AND p.mesclada_em_id IS NULL)$b$),
    ('crm.grupo_membros_adicionar(uuid, uuid[], text)',
     $a$FROM crm.pessoa p WHERE p.id = ANY (p_pessoas)$a$,
     $b$FROM crm.pessoa p WHERE p.id = ANY (p_pessoas) AND p.mesclada_em_id IS NULL$b$),
    -- contagens
    ('cockpit.estoque_crm(date)',
     $a$WHERE p.situacao <> 'arquivado' AND p.criado_em$a$,
     $b$WHERE p.mesclada_em_id IS NULL AND p.situacao <> 'arquivado' AND p.criado_em$b$),
    ('cockpit.fluxo_mensal(integer)',
     $a$FROM crm.pessoa p WHERE p.criado_em >= v_ini$a$,
     $b$FROM crm.pessoa p WHERE p.mesclada_em_id IS NULL AND p.criado_em >= v_ini$b$),
    ('territorio.presenca_por_municipio()',
     $a$WHERE p.municipio_ibge = m.ibge AND p.situacao <> 'arquivado'$a$,
     $b$WHERE p.municipio_ibge = m.ibge AND p.mesclada_em_id IS NULL AND p.situacao <> 'arquivado'$b$),
    -- cartão encaminhado pelo chat (a mensagem é imutável): mostra o cadastro que ficou
    ('equipe.referencias_previas(text[], uuid[])',
     $a$SELECT c.categoria FROM crm.pessoa c WHERE c.id = r.id$a$,
     $b$SELECT c.categoria FROM crm.pessoa c WHERE c.id = crm._vigente(r.id)$b$),
    ('equipe.referencias_previas(text[], uuid[])',
     $a$SELECT c.situacao FROM crm.pessoa_ficha c WHERE c.id = r.id$a$,
     $b$SELECT c.situacao FROM crm.pessoa_ficha c WHERE c.id = crm._vigente(r.id)$b$)
  ) AS t (fn, de, para)
  LOOP
    v_def := pg_get_functiondef(r.fn::regprocedure);
    IF length(v_def) - length(replace(v_def, r.de, '')) <> length(r.de) THEN
      RAISE EXCEPTION '% mudou: o trecho "%" não aparece exatamente uma vez', r.fn, r.de;
    END IF;
    EXECUTE replace(v_def, r.de, r.para);
  END LOOP;
END
$do$;
