-- 0028_atendimento_nucleo: núcleo do módulo Atende30 (PR #48 — Triagem e LGPD).
--
-- 1. Alinha políticas de escrita de atendimento.demanda a chefia ou app.pode_escrever_area(app.id_area('atendimento')).
-- 2. Gatilhos em atendimento.demanda: atualizada_em automática e auditoria imutável sem PII (atendimento.demanda_criar
--    e atendimento.demanda_atualizar).
-- 3. atendimento.registrar_contato() (SECURITY DEFINER): permite que app_api grave o contato já cifrado (ADR 0005 / 0013)
--    mantendo app_api SEM SELECT e SEM INSERT direto na tabela atendimento.contato.
-- 4. atendimento.buscar_demandas_por_indice() (SECURITY DEFINER): busca exata por índice cego HMAC-SHA-256 retornando
--    apenas demanda_id e gravando auditoria anti-enumeração (atendimento.busca_contato) com campo e contagem, sem PII
--    nem hash no detalhe (STRIDE E14).

DROP POLICY IF EXISTS demanda_inserir ON atendimento.demanda;
CREATE POLICY demanda_inserir ON atendimento.demanda FOR INSERT TO app_api
  WITH CHECK (app.tem_papel('chefia') OR app.pode_escrever_area(app.id_area('atendimento')));

DROP POLICY IF EXISTS demanda_atualizar ON atendimento.demanda;
CREATE POLICY demanda_atualizar ON atendimento.demanda FOR UPDATE TO app_api
  USING (app.tem_papel('chefia') OR app.pode_escrever_area(app.id_area('atendimento')))
  WITH CHECK (app.tem_papel('chefia') OR app.pode_escrever_area(app.id_area('atendimento')));

CREATE INDEX IF NOT EXISTS demanda_status_criada_idx
  ON atendimento.demanda (status_publico, criada_em DESC, id DESC);

CREATE FUNCTION atendimento._demanda_antes_update() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  NEW.atualizada_em := now();
  RETURN NEW;
END
$fn$;

CREATE TRIGGER trg_demanda_antes_update
  BEFORE UPDATE ON atendimento.demanda
  FOR EACH ROW EXECUTE FUNCTION atendimento._demanda_antes_update();

CREATE FUNCTION atendimento._demanda_auditar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_campos text[] := '{}';
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM auditoria.registrar(
      'atendimento.demanda_criar',
      'atendimento.demanda',
      NEW.id::text,
      jsonb_build_object(
        'canal', NEW.canal,
        'status_publico', NEW.status_publico,
        'tem_municipio', NEW.municipio_ibge IS NOT NULL,
        'tem_bairro', NEW.bairro IS NOT NULL,
        'tem_tema', NEW.tema IS NOT NULL
      )
    );
    RETURN NEW;
  END IF;

  IF NEW.status_publico IS DISTINCT FROM OLD.status_publico THEN v_campos := array_append(v_campos, 'status_publico'); END IF;
  IF NEW.municipio_ibge IS DISTINCT FROM OLD.municipio_ibge THEN v_campos := array_append(v_campos, 'municipio_ibge'); END IF;
  IF NEW.bairro IS DISTINCT FROM OLD.bairro THEN v_campos := array_append(v_campos, 'bairro'); END IF;
  IF NEW.tema IS DISTINCT FROM OLD.tema THEN v_campos := array_append(v_campos, 'tema'); END IF;
  IF NEW.relato IS DISTINCT FROM OLD.relato THEN v_campos := array_append(v_campos, 'relato'); END IF;
  IF NEW.pauta_id IS DISTINCT FROM OLD.pauta_id THEN v_campos := array_append(v_campos, 'pauta_id'); END IF;

  IF array_length(v_campos, 1) IS NOT NULL THEN
    PERFORM auditoria.registrar(
      'atendimento.demanda_atualizar',
      'atendimento.demanda',
      NEW.id::text,
      jsonb_build_object(
        'status_de', OLD.status_publico,
        'status_para', NEW.status_publico,
        'campos', to_jsonb(v_campos)
      )
    );
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER trg_demanda_auditar
  AFTER INSERT OR UPDATE ON atendimento.demanda
  FOR EACH ROW EXECUTE FUNCTION atendimento._demanda_auditar();

-- Grava contato já cifrado (envelope ADR 0005 / 0013) para uma demanda existente.
-- Mantém app_api sem INSERT/SELECT direto em atendimento.contato.
CREATE FUNCTION atendimento.registrar_contato(
  p_id               uuid,
  p_demanda_id       uuid,
  p_nome_cifrado     bytea,
  p_telefone_cifrado bytea,
  p_email_cifrado    bytea,
  p_telefone_idx     bytea,
  p_email_idx        bytea,
  p_chave_versao     smallint,
  p_indice_versao    smallint,
  p_dek_cifrada      bytea
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NULL THEN
    RAISE EXCEPTION 'Registro de contato exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (app.tem_papel('chefia') OR app.pode_escrever_area(app.id_area('atendimento'))) THEN
    RAISE EXCEPTION 'Sem permissão para registrar contato de cidadão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM atendimento.demanda d WHERE d.id = p_demanda_id) THEN
    RAISE EXCEPTION 'Demanda inexistente' USING ERRCODE = 'foreign_key_violation';
  END IF;

  INSERT INTO atendimento.contato (
    id, demanda_id, nome_cifrado, telefone_cifrado, email_cifrado,
    telefone_idx, email_idx, chave_versao, indice_versao, dek_cifrada
  ) VALUES (
    p_id, p_demanda_id, p_nome_cifrado, p_telefone_cifrado, p_email_cifrado,
    p_telefone_idx, p_email_idx, p_chave_versao, p_indice_versao, p_dek_cifrada
  );

  PERFORM auditoria.registrar(
    'contato.registrar',
    'atendimento.contato',
    p_demanda_id::text,
    jsonb_build_object(
      'tem_nome', p_nome_cifrado IS NOT NULL,
      'tem_telefone', p_telefone_cifrado IS NOT NULL,
      'tem_email', p_email_cifrado IS NOT NULL
    )
  );
  RETURN p_id;
END
$fn$;

-- Busca exata por índice cego HMAC-SHA-256 (telefone ou email), devolvendo apenas demanda_id.
-- Audita toda busca com campo e contagem (sem PII nem hash) para mitigar enumeração (STRIDE E14).
CREATE FUNCTION atendimento.buscar_demandas_por_indice(p_campo text, p_idx bytea)
RETURNS TABLE (demanda_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ids uuid[];
  v_total integer;
BEGIN
  IF app.usuario_atual() IS NULL THEN
    RAISE EXCEPTION 'Busca por contato exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('atendimento')) THEN
    RAISE EXCEPTION 'Sem permissão para buscar demandas por contato' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_campo NOT IN ('telefone', 'email') THEN
    RAISE EXCEPTION 'Campo de busca inválido' USING ERRCODE = 'check_violation';
  END IF;
  IF p_idx IS NULL OR octet_length(p_idx) <> 32 THEN
    RAISE EXCEPTION 'Índice cego inválido' USING ERRCODE = 'check_violation';
  END IF;

  IF p_campo = 'telefone' THEN
    SELECT coalesce(array_agg(s.demanda_id), '{}'::uuid[]) INTO v_ids
      FROM (
        SELECT c.demanda_id
          FROM atendimento.contato c
          JOIN atendimento.demanda d ON d.id = c.demanda_id
         WHERE c.telefone_idx = p_idx
         ORDER BY d.criada_em DESC, d.id DESC
         LIMIT 50
      ) s;
  ELSE
    SELECT coalesce(array_agg(s.demanda_id), '{}'::uuid[]) INTO v_ids
      FROM (
        SELECT c.demanda_id
          FROM atendimento.contato c
          JOIN atendimento.demanda d ON d.id = c.demanda_id
         WHERE c.email_idx = p_idx
         ORDER BY d.criada_em DESC, d.id DESC
         LIMIT 50
      ) s;
  END IF;

  v_total := coalesce(array_length(v_ids, 1), 0);
  PERFORM auditoria.registrar(
    'atendimento.busca_contato',
    'atendimento.contato',
    NULL,
    jsonb_build_object('campo', p_campo, 'total', v_total)
  );

  RETURN QUERY SELECT unnest(v_ids);
END
$fn$;

REVOKE ALL ON FUNCTION atendimento._demanda_antes_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION atendimento._demanda_auditar() FROM PUBLIC;
REVOKE ALL ON FUNCTION atendimento.registrar_contato(uuid, uuid, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION atendimento.buscar_demandas_por_indice(text, bytea) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION atendimento.registrar_contato(uuid, uuid, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea) TO app_api;
GRANT EXECUTE ON FUNCTION atendimento.buscar_demandas_por_indice(text, bytea) TO app_api;
