-- 0062 — Disk30 + CRM30 (PR #116): corrigir o contato do protocolo, exportar um grupo e "Aguardando retorno" calculado.
--
-- 1. atendimento.atualizar_contato(): troca o contato cifrado de um protocolo que já o tem (registrar_contato só insere).
-- 2. crm.exportar_pessoas_grupo(): o CSV do recorte de um grupo, com os mesmos filtros e portões da exportação geral.
-- 3. A situação do cidadão passa a sair dos protocolos: só "arquivado" é marcado à mão. A visão crm.pessoa_ficha
--    calcula o valor, então lista, grupo, dossiê, CSV e cartão encaminhado leem a mesma fonte sem mudar de assinatura.

CREATE FUNCTION atendimento.atualizar_contato(
  p_id                  uuid,
  p_demanda_id          uuid,
  p_nome_cifrado        bytea,
  p_telefone_cifrado    bytea,
  p_email_cifrado       bytea,
  p_telefone_idx        bytea,
  p_email_idx           bytea,
  p_chave_versao        smallint,
  p_indice_versao       smallint,
  p_dek_cifrada         bytea,
  p_logradouro_cifrado  bytea DEFAULT NULL,
  p_complemento_cifrado bytea DEFAULT NULL,
  p_cep_cifrado         bytea DEFAULT NULL,
  p_termos              bytea[] DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_termos bytea[] := coalesce(p_termos, '{}'::bytea[]);
BEGIN
  IF app.usuario_atual() IS NULL THEN
    RAISE EXCEPTION 'Alteração de contato exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (app.tem_papel('chefia') OR app.escreve_disk30()) THEN
    RAISE EXCEPTION 'Sem permissão para alterar contato de cidadão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF cardinality(v_termos) > 24
     OR EXISTS (SELECT 1 FROM unnest(v_termos) t WHERE t IS NULL OR octet_length(t) <> 32) THEN
    RAISE EXCEPTION 'Termos de busca inválidos' USING ERRCODE = 'check_violation';
  END IF;

  UPDATE atendimento.contato SET
    id = p_id, nome_cifrado = p_nome_cifrado, telefone_cifrado = p_telefone_cifrado, email_cifrado = p_email_cifrado,
    telefone_idx = p_telefone_idx, email_idx = p_email_idx, chave_versao = p_chave_versao,
    indice_versao = p_indice_versao, dek_cifrada = p_dek_cifrada, logradouro_cifrado = p_logradouro_cifrado,
    complemento_cifrado = p_complemento_cifrado, cep_cifrado = p_cep_cifrado
   WHERE demanda_id = p_demanda_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Contato inexistente' USING ERRCODE = 'no_data_found';
  END IF;

  DELETE FROM atendimento.contato_termo_idx x WHERE x.demanda_id = p_demanda_id;
  INSERT INTO atendimento.contato_termo_idx (demanda_id, termo_idx)
  SELECT DISTINCT p_demanda_id, t FROM unnest(v_termos) t;

  PERFORM auditoria.registrar(
    'contato.atualizar',
    'atendimento.contato',
    p_demanda_id::text,
    jsonb_build_object(
      'tem_nome', p_nome_cifrado IS NOT NULL,
      'tem_telefone', p_telefone_cifrado IS NOT NULL,
      'tem_email', p_email_cifrado IS NOT NULL,
      'tem_endereco', num_nonnulls(p_logradouro_cifrado, p_complemento_cifrado, p_cep_cifrado) > 0
    )
  );
  RETURN p_id;
END
$fn$;

-- Exportação de um grupo. Os filtros vêm de crm._listar (definição única); o grupo recorta o resultado. Sem segmento:
-- a lista do grupo também não o aplica.
CREATE FUNCTION crm.exportar_pessoas_grupo(
  p_grupo uuid, p_telefone_hmac bytea, p_email_hmac bytea, p_termos bytea[], p_categoria text, p_situacao text,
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
  IF NOT EXISTS (SELECT 1 FROM crm.grupo g WHERE g.id = p_grupo) THEN
    RAISE EXCEPTION 'Grupo não encontrado' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT count(*) INTO v_total FROM crm.grupo_membro gm WHERE gm.grupo_id = p_grupo;
  IF v_total > 50000 THEN
    RAISE EXCEPTION 'Exportação grande demais' USING ERRCODE = 'check_violation', CONSTRAINT = 'crm_exportacao_grande';
  END IF;
  RETURN QUERY
  SELECT x.* FROM crm._listar(p_telefone_hmac, p_email_hmac, p_termos, p_categoria, p_situacao, NULL, p_municipio,
                              p_etiqueta, 'recente', 2147483647, 0) x
   WHERE EXISTS (SELECT 1 FROM crm.grupo_membro gm WHERE gm.grupo_id = p_grupo AND gm.pessoa_id = x.o_id);
  GET DIAGNOSTICS v_total = ROW_COUNT;
  PERFORM auditoria.registrar('crm.exportar', 'crm.grupo', p_grupo::text,
    jsonb_build_object('total', v_total, 'incluir_contato', coalesce(p_incluir_contato, false)));
END
$fn$;

REVOKE ALL ON FUNCTION
  atendimento.atualizar_contato(uuid, uuid, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea, bytea, bytea, bytea, bytea[]),
  crm.exportar_pessoas_grupo(uuid, bytea, bytea, bytea[], text, text, text, text, boolean)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  atendimento.atualizar_contato(uuid, uuid, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea, bytea, bytea, bytea, bytea[]),
  crm.exportar_pessoas_grupo(uuid, bytea, bytea, bytea[], text, text, text, text, boolean)
  TO app_api;

-- O "Aguardando retorno" marcado à mão deixa de existir: o valor gravado volta a "ativo".
UPDATE crm.pessoa SET situacao = 'ativo' WHERE situacao = 'aguardando_retorno';

-- Mesmas colunas, na mesma ordem. Só mudam `situacao` (calculada) e `seg_aguardando_retorno` (arquivado prevalece).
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
     FROM atendimento.demanda d WHERE d.pessoa_id = p.id) m;

-- O cartão de cidadão encaminhado pelo chat lia a coluna crua: passa a ler a ficha. Troca pontual sobre a definição
-- VIGENTE (a função já foi redefinida várias vezes), e a migration falha se o trecho não estiver lá.
DO $do$
DECLARE
  v_antes text := 'SELECT c.situacao FROM crm.pessoa c WHERE c.id = r.id';
  v_def text := pg_get_functiondef('equipe.referencias_previas(text[], uuid[])'::regprocedure);
BEGIN
  IF position(v_antes IN v_def) = 0 THEN
    RAISE EXCEPTION 'equipe.referencias_previas mudou: trecho da situação do cidadão não encontrado';
  END IF;
  EXECUTE replace(v_def, v_antes, 'SELECT c.situacao FROM crm.pessoa_ficha c WHERE c.id = r.id');
END
$do$;
