-- 0031_disk30_ponte_endereco_orgaos: desburocratização do Disk30, ponte 1:1 com o Flow30 e catálogo de órgãos do RJ (PR #54).
--
-- 1. Endereço cifrado no envelope de atendimento.contato (logradouro, complemento e CEP: mesmo AES-256-GCM, mesma DEK,
--    AAD por coluna), gravado por atendimento.registrar_contato() (nova assinatura).
-- 2. atendimento.ver_contato(): a equipe autorizada (atendimento, chefia, deputado) lê sem justificativa manual. O banco
--    continua gravando contato.ver na auditoria (silencioso); o parâmetro p_motivo segue aceito e é ignorado.
-- 3. atendimento.contato_termo_idx: HMAC-SHA-256 do nome normalizado e de cada palavra (nunca o texto), para busca por nome
--    sem texto em claro. app_api não alcança a tabela: grava por registrar_contato() e busca por
--    atendimento.buscar_demandas_por_termos(), que audita só campo e total (STRIDE E14).
-- 4. core.orgao_rj: catálogo de referência (Nível 1) de órgãos do RJ (estado, municípios, União e concessionárias);
--    atendimento.demanda ganha orgao_rj_id.
-- 5. Ponte 1:1: UNIQUE parcial em mesa.tarefa(demanda_id). O card espelho nasce 'interno' (não guarda contato nem
--    endereço do cidadão, que ficam cifrados), o que permite áreas de apoio (mesa.compartilhamento) e pessoas envolvidas
--    (mesa.convite_card). atendimento.encaminhar_para_mesa() ganha responsável, áreas de apoio e envolvidos;
--    atendimento.atualizar_vinculo_flow() inclui apoio e envolvidos no card que já existe, sem criar um segundo.
-- 6. Sincronização Flow30 -> Disk30: gatilho em mesa.tarefa grava atendimento.andamento a cada mudança de status, área ou
--    responsável do card vinculado (sem texto de cidadão), sem forçar 'respondida' (o portão da resposta aprovada fica).

-- ---------------------------------------------------------------------------------------------
-- 1. Endereço cifrado
-- ---------------------------------------------------------------------------------------------
ALTER TABLE atendimento.contato
  ADD COLUMN logradouro_cifrado bytea,
  ADD COLUMN complemento_cifrado bytea,
  ADD COLUMN cep_cifrado bytea;

ALTER TABLE atendimento.contato
  DROP CONSTRAINT contato_campos_no_formato,
  DROP CONSTRAINT contato_algum_campo;

ALTER TABLE atendimento.contato
  ADD CONSTRAINT contato_campos_no_formato CHECK (
        (nome_cifrado IS NULL OR (octet_length(nome_cifrado) >= 30 AND get_byte(nome_cifrado, 0) = 1))
    AND (telefone_cifrado IS NULL OR (octet_length(telefone_cifrado) >= 30 AND get_byte(telefone_cifrado, 0) = 1))
    AND (email_cifrado IS NULL OR (octet_length(email_cifrado) >= 30 AND get_byte(email_cifrado, 0) = 1))
    AND (logradouro_cifrado IS NULL
         OR (octet_length(logradouro_cifrado) >= 30 AND get_byte(logradouro_cifrado, 0) = 1))
    AND (complemento_cifrado IS NULL
         OR (octet_length(complemento_cifrado) >= 30 AND get_byte(complemento_cifrado, 0) = 1))
    AND (cep_cifrado IS NULL OR (octet_length(cep_cifrado) >= 30 AND get_byte(cep_cifrado, 0) = 1))),
  ADD CONSTRAINT contato_algum_campo CHECK (
    num_nonnulls(nome_cifrado, telefone_cifrado, email_cifrado, logradouro_cifrado, complemento_cifrado, cep_cifrado) >= 1);

COMMENT ON COLUMN atendimento.contato.logradouro_cifrado IS 'Logradouro (e número) cifrado no envelope (AAD = coluna).';
COMMENT ON COLUMN atendimento.contato.complemento_cifrado IS 'Complemento do endereço cifrado no envelope.';
COMMENT ON COLUMN atendimento.contato.cep_cifrado IS 'CEP cifrado no envelope.';

-- ---------------------------------------------------------------------------------------------
-- 2. ver_contato sem justificativa manual (a auditoria continua)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION atendimento.ver_contato(p_demanda_id uuid, p_motivo text DEFAULT NULL)
RETURNS atendimento.contato
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE r atendimento.contato;
BEGIN
  IF app.usuario_atual() IS NULL THEN
    RAISE EXCEPTION 'Leitura de contato exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (app.membro_da_area('atendimento') OR app.tem_papel('chefia') OR app.tem_papel('deputado')) THEN
    RAISE EXCEPTION 'Sem permissão para ver contato de cidadão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO r FROM atendimento.contato c WHERE c.demanda_id = p_demanda_id;
  PERFORM auditoria.registrar('contato.ver', 'atendimento.contato', p_demanda_id::text,
                              jsonb_build_object('encontrado', r.id IS NOT NULL));
  RETURN r;
END
$fn$;

-- ---------------------------------------------------------------------------------------------
-- 3. Índice de termos do nome (HMAC), sem texto em claro
-- ---------------------------------------------------------------------------------------------
CREATE TABLE atendimento.contato_termo_idx (
  demanda_id uuid NOT NULL REFERENCES atendimento.demanda (id),
  termo_idx  bytea NOT NULL CHECK (octet_length(termo_idx) = 32),
  PRIMARY KEY (demanda_id, termo_idx)
);
CREATE INDEX contato_termo_idx_termo_idx ON atendimento.contato_termo_idx (termo_idx);
COMMENT ON TABLE atendimento.contato_termo_idx IS
  'HMAC-SHA-256 do nome normalizado (minúsculas, sem acento) e de cada palavra com 2 caracteres ou mais (Nível 3 — Restrito). Sem texto em claro; app_api não tem acesso direto.';

ALTER TABLE atendimento.contato_termo_idx ENABLE ROW LEVEL SECURITY;
ALTER TABLE atendimento.contato_termo_idx FORCE ROW LEVEL SECURITY;
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY contato_termo_idx_dono ON atendimento.contato_termo_idx TO %I USING (true) WITH CHECK (true)', current_user);
END $bloco$;
REVOKE ALL ON atendimento.contato_termo_idx FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. Catálogo de órgãos do RJ
-- ---------------------------------------------------------------------------------------------
CREATE TABLE core.orgao_rj (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sigla          text NOT NULL CHECK (length(btrim(sigla)) BETWEEN 1 AND 40),
  nome           text NOT NULL UNIQUE CHECK (length(btrim(nome)) BETWEEN 1 AND 200),
  categoria      text NOT NULL CHECK (categoria IN (
                   'hospital', 'upa_clinica', 'secretaria_estadual', 'secretaria_municipal',
                   'concessionaria', 'orgao_controle', 'transporte', 'outro')),
  esfera         text NOT NULL CHECK (esfera IN ('estadual', 'municipal', 'federal', 'concessionaria')),
  municipio_ibge text CHECK (municipio_ibge ~ '^[0-9]{7}$'),
  ativo          boolean NOT NULL DEFAULT true
);
COMMENT ON TABLE core.orgao_rj IS
  'Referência (Nível 1): órgãos do RJ para a demanda do Disk30. Dado público, sem dado pessoal.';

INSERT INTO core.orgao_rj (sigla, nome, categoria, esfera, municipio_ibge) VALUES
  ('SES-RJ', 'Secretaria de Estado de Saúde', 'secretaria_estadual', 'estadual', NULL),
  ('SEEDUC-RJ', 'Secretaria de Estado de Educação', 'secretaria_estadual', 'estadual', NULL),
  ('SEPM', 'Secretaria de Estado de Polícia Militar', 'secretaria_estadual', 'estadual', NULL),
  ('SEPOL', 'Secretaria de Estado de Polícia Civil', 'secretaria_estadual', 'estadual', NULL),
  ('SEAP', 'Secretaria de Estado de Administração Penitenciária', 'secretaria_estadual', 'estadual', NULL),
  ('SETRANS', 'Secretaria de Estado de Transportes', 'secretaria_estadual', 'estadual', NULL),
  ('SEINFRA', 'Secretaria de Estado de Infraestrutura e Obras Públicas', 'secretaria_estadual', 'estadual', NULL),
  ('SEFAZ-RJ', 'Secretaria de Estado de Fazenda', 'secretaria_estadual', 'estadual', NULL),
  ('SEAS-RJ', 'Secretaria de Estado do Ambiente e Sustentabilidade', 'secretaria_estadual', 'estadual', NULL),
  ('SECEC', 'Secretaria de Estado de Cultura e Economia Criativa', 'secretaria_estadual', 'estadual', NULL),
  ('SEEL', 'Secretaria de Estado de Esporte e Lazer', 'secretaria_estadual', 'estadual', NULL),
  ('SECTI', 'Secretaria de Estado de Ciência, Tecnologia e Inovação', 'secretaria_estadual', 'estadual', NULL),
  ('SEDEERJ', 'Secretaria de Estado de Desenvolvimento Econômico', 'secretaria_estadual', 'estadual', NULL),
  ('SEPLAG-RJ', 'Secretaria de Estado de Planejamento e Gestão', 'secretaria_estadual', 'estadual', NULL),
  ('SETRAB-RJ', 'Secretaria de Estado do Trabalho e Renda', 'secretaria_estadual', 'estadual', NULL),
  ('SEAPPA', 'Secretaria de Estado de Agricultura, Pecuária, Pesca e Abastecimento', 'secretaria_estadual', 'estadual', NULL),
  ('SETUR-RJ', 'Secretaria de Estado de Turismo', 'secretaria_estadual', 'estadual', NULL),
  ('SEASDH', 'Secretaria de Estado de Assistência Social e Direitos Humanos', 'secretaria_estadual', 'estadual', NULL),
  ('SEMUL', 'Secretaria de Estado da Mulher', 'secretaria_estadual', 'estadual', NULL),
  ('SECCG', 'Secretaria de Estado da Casa Civil e Governança', 'secretaria_estadual', 'estadual', NULL),
  ('SEDEC-RJ', 'Secretaria de Estado de Defesa Civil', 'secretaria_estadual', 'estadual', NULL),
  ('SEHAB-RJ', 'Secretaria de Estado de Habitação', 'secretaria_estadual', 'estadual', NULL),
  ('Governo do Estado', 'Governo do Estado do Rio de Janeiro', 'outro', 'estadual', NULL),
  ('CBMERJ', 'Corpo de Bombeiros Militar do Estado do Rio de Janeiro', 'outro', 'estadual', NULL),
  ('DETRAN-RJ', 'Departamento de Trânsito do Estado do Rio de Janeiro', 'secretaria_estadual', 'estadual', NULL),
  ('DER-RJ', 'Departamento de Estradas de Rodagem do Estado do Rio de Janeiro', 'transporte', 'estadual', NULL),
  ('INEA', 'Instituto Estadual do Ambiente', 'outro', 'estadual', NULL),
  ('FAETEC', 'Fundação de Apoio à Escola Técnica', 'outro', 'estadual', NULL),
  ('UERJ', 'Universidade do Estado do Rio de Janeiro', 'outro', 'estadual', NULL),
  ('UENF', 'Universidade Estadual do Norte Fluminense', 'outro', 'estadual', NULL),
  ('UEZO', 'Centro Universitário Estadual da Zona Oeste', 'outro', 'estadual', NULL),
  ('RIOPREVIDÊNCIA', 'Instituto de Previdência dos Servidores do Estado do Rio de Janeiro', 'outro', 'estadual', NULL),
  ('Procon-RJ', 'Procon do Estado do Rio de Janeiro', 'orgao_controle', 'estadual', NULL),
  ('DPRJ', 'Defensoria Pública do Estado do Rio de Janeiro', 'orgao_controle', 'estadual', NULL),
  ('MPRJ', 'Ministério Público do Estado do Rio de Janeiro', 'orgao_controle', 'estadual', NULL),
  ('TJRJ', 'Tribunal de Justiça do Estado do Rio de Janeiro', 'orgao_controle', 'estadual', NULL),
  ('TCE-RJ', 'Tribunal de Contas do Estado do Rio de Janeiro', 'orgao_controle', 'estadual', NULL),
  ('ALERJ', 'Assembleia Legislativa do Estado do Rio de Janeiro', 'outro', 'estadual', NULL),
  ('PGE-RJ', 'Procuradoria-Geral do Estado do Rio de Janeiro', 'orgao_controle', 'estadual', NULL),
  ('CGE-RJ', 'Controladoria-Geral do Estado do Rio de Janeiro', 'orgao_controle', 'estadual', NULL),
  ('Fundação Saúde', 'Fundação Saúde do Estado do Rio de Janeiro', 'outro', 'estadual', NULL),
  ('Leão XIII', 'Fundação Leão XIII', 'outro', 'estadual', NULL),
  ('FIA', 'Fundação para a Infância e Adolescência', 'outro', 'estadual', NULL),
  ('DEGASE', 'Departamento Geral de Ações Socioeducativas', 'outro', 'estadual', NULL),
  ('ITERJ', 'Instituto de Terras e Cartografia do Estado do Rio de Janeiro', 'outro', 'estadual', NULL),
  ('CEPERJ', 'Fundação Centro Estadual de Estatísticas, Pesquisas e Formação de Servidores', 'outro', 'estadual', NULL),
  ('CEDAE', 'Companhia Estadual de Águas e Esgotos', 'concessionaria', 'estadual', NULL),
  ('Junta Comercial', 'Junta Comercial do Estado do Rio de Janeiro', 'outro', 'estadual', NULL),
  ('HEGV', 'Hospital Estadual Getúlio Vargas', 'hospital', 'estadual', '3304557'),
  ('HEAT', 'Hospital Estadual Alberto Torres', 'hospital', 'estadual', '3304904'),
  ('HEAL', 'Hospital Estadual Azevedo Lima', 'hospital', 'estadual', '3303302'),
  ('HEAPN', 'Hospital Estadual Adão Pereira Nunes', 'hospital', 'estadual', '3301702'),
  ('HEM', 'Hospital Estadual da Mãe', 'hospital', 'estadual', '3302858'),
  ('HEMC', 'Hospital Estadual Carlos Chagas', 'hospital', 'estadual', '3304557'),
  ('Prefeitura Rio de Janeiro', 'Prefeitura da Cidade do Rio de Janeiro', 'secretaria_municipal', 'municipal', '3304557'),
  ('Câmara Rio de Janeiro', 'Câmara Municipal de Rio de Janeiro', 'outro', 'municipal', '3304557'),
  ('Prefeitura Niterói', 'Prefeitura Municipal de Niterói', 'secretaria_municipal', 'municipal', '3303302'),
  ('Câmara Niterói', 'Câmara Municipal de Niterói', 'outro', 'municipal', '3303302'),
  ('SMS Niterói', 'Secretaria Municipal de Saúde de Niterói', 'secretaria_municipal', 'municipal', '3303302'),
  ('SME Niterói', 'Secretaria Municipal de Educação de Niterói', 'secretaria_municipal', 'municipal', '3303302'),
  ('SMO Niterói', 'Secretaria Municipal de Obras de Niterói', 'secretaria_municipal', 'municipal', '3303302'),
  ('SMT Niterói', 'Secretaria Municipal de Transportes e Trânsito de Niterói', 'secretaria_municipal', 'municipal', '3303302'),
  ('SMAS Niterói', 'Secretaria Municipal de Assistência Social de Niterói', 'secretaria_municipal', 'municipal', '3303302'),
  ('SMMA Niterói', 'Secretaria Municipal de Meio Ambiente de Niterói', 'secretaria_municipal', 'municipal', '3303302'),
  ('SMSP Niterói', 'Secretaria Municipal de Serviços Públicos de Niterói', 'secretaria_municipal', 'municipal', '3303302'),
  ('GM Niterói', 'Guarda Municipal de Niterói', 'secretaria_municipal', 'municipal', '3303302'),
  ('DC Niterói', 'Defesa Civil Municipal de Niterói', 'secretaria_municipal', 'municipal', '3303302'),
  ('Prefeitura São Gonçalo', 'Prefeitura Municipal de São Gonçalo', 'secretaria_municipal', 'municipal', '3304904'),
  ('Câmara São Gonçalo', 'Câmara Municipal de São Gonçalo', 'outro', 'municipal', '3304904'),
  ('SMS São Gonçalo', 'Secretaria Municipal de Saúde de São Gonçalo', 'secretaria_municipal', 'municipal', '3304904'),
  ('SME São Gonçalo', 'Secretaria Municipal de Educação de São Gonçalo', 'secretaria_municipal', 'municipal', '3304904'),
  ('SMO São Gonçalo', 'Secretaria Municipal de Obras de São Gonçalo', 'secretaria_municipal', 'municipal', '3304904'),
  ('SMT São Gonçalo', 'Secretaria Municipal de Transportes e Trânsito de São Gonçalo', 'secretaria_municipal', 'municipal', '3304904'),
  ('SMAS São Gonçalo', 'Secretaria Municipal de Assistência Social de São Gonçalo', 'secretaria_municipal', 'municipal', '3304904'),
  ('SMMA São Gonçalo', 'Secretaria Municipal de Meio Ambiente de São Gonçalo', 'secretaria_municipal', 'municipal', '3304904'),
  ('SMSP São Gonçalo', 'Secretaria Municipal de Serviços Públicos de São Gonçalo', 'secretaria_municipal', 'municipal', '3304904'),
  ('GM São Gonçalo', 'Guarda Municipal de São Gonçalo', 'secretaria_municipal', 'municipal', '3304904'),
  ('DC São Gonçalo', 'Defesa Civil Municipal de São Gonçalo', 'secretaria_municipal', 'municipal', '3304904'),
  ('Prefeitura Duque de Caxias', 'Prefeitura Municipal de Duque de Caxias', 'secretaria_municipal', 'municipal', '3301702'),
  ('Câmara Duque de Caxias', 'Câmara Municipal de Duque de Caxias', 'outro', 'municipal', '3301702'),
  ('SMS Duque de Caxias', 'Secretaria Municipal de Saúde de Duque de Caxias', 'secretaria_municipal', 'municipal', '3301702'),
  ('SME Duque de Caxias', 'Secretaria Municipal de Educação de Duque de Caxias', 'secretaria_municipal', 'municipal', '3301702'),
  ('SMO Duque de Caxias', 'Secretaria Municipal de Obras de Duque de Caxias', 'secretaria_municipal', 'municipal', '3301702'),
  ('SMT Duque de Caxias', 'Secretaria Municipal de Transportes e Trânsito de Duque de Caxias', 'secretaria_municipal', 'municipal', '3301702'),
  ('SMAS Duque de Caxias', 'Secretaria Municipal de Assistência Social de Duque de Caxias', 'secretaria_municipal', 'municipal', '3301702'),
  ('SMMA Duque de Caxias', 'Secretaria Municipal de Meio Ambiente de Duque de Caxias', 'secretaria_municipal', 'municipal', '3301702'),
  ('SMSP Duque de Caxias', 'Secretaria Municipal de Serviços Públicos de Duque de Caxias', 'secretaria_municipal', 'municipal', '3301702'),
  ('GM Duque de Caxias', 'Guarda Municipal de Duque de Caxias', 'secretaria_municipal', 'municipal', '3301702'),
  ('DC Duque de Caxias', 'Defesa Civil Municipal de Duque de Caxias', 'secretaria_municipal', 'municipal', '3301702'),
  ('Prefeitura Nova Iguaçu', 'Prefeitura Municipal de Nova Iguaçu', 'secretaria_municipal', 'municipal', '3303500'),
  ('Câmara Nova Iguaçu', 'Câmara Municipal de Nova Iguaçu', 'outro', 'municipal', '3303500'),
  ('SMS Nova Iguaçu', 'Secretaria Municipal de Saúde de Nova Iguaçu', 'secretaria_municipal', 'municipal', '3303500'),
  ('SME Nova Iguaçu', 'Secretaria Municipal de Educação de Nova Iguaçu', 'secretaria_municipal', 'municipal', '3303500'),
  ('SMO Nova Iguaçu', 'Secretaria Municipal de Obras de Nova Iguaçu', 'secretaria_municipal', 'municipal', '3303500'),
  ('SMT Nova Iguaçu', 'Secretaria Municipal de Transportes e Trânsito de Nova Iguaçu', 'secretaria_municipal', 'municipal', '3303500'),
  ('SMAS Nova Iguaçu', 'Secretaria Municipal de Assistência Social de Nova Iguaçu', 'secretaria_municipal', 'municipal', '3303500'),
  ('SMMA Nova Iguaçu', 'Secretaria Municipal de Meio Ambiente de Nova Iguaçu', 'secretaria_municipal', 'municipal', '3303500'),
  ('SMSP Nova Iguaçu', 'Secretaria Municipal de Serviços Públicos de Nova Iguaçu', 'secretaria_municipal', 'municipal', '3303500'),
  ('GM Nova Iguaçu', 'Guarda Municipal de Nova Iguaçu', 'secretaria_municipal', 'municipal', '3303500'),
  ('DC Nova Iguaçu', 'Defesa Civil Municipal de Nova Iguaçu', 'secretaria_municipal', 'municipal', '3303500'),
  ('Prefeitura Belford Roxo', 'Prefeitura Municipal de Belford Roxo', 'secretaria_municipal', 'municipal', '3300456'),
  ('Câmara Belford Roxo', 'Câmara Municipal de Belford Roxo', 'outro', 'municipal', '3300456'),
  ('SMS Belford Roxo', 'Secretaria Municipal de Saúde de Belford Roxo', 'secretaria_municipal', 'municipal', '3300456'),
  ('SME Belford Roxo', 'Secretaria Municipal de Educação de Belford Roxo', 'secretaria_municipal', 'municipal', '3300456'),
  ('SMO Belford Roxo', 'Secretaria Municipal de Obras de Belford Roxo', 'secretaria_municipal', 'municipal', '3300456'),
  ('SMT Belford Roxo', 'Secretaria Municipal de Transportes e Trânsito de Belford Roxo', 'secretaria_municipal', 'municipal', '3300456'),
  ('SMAS Belford Roxo', 'Secretaria Municipal de Assistência Social de Belford Roxo', 'secretaria_municipal', 'municipal', '3300456'),
  ('SMMA Belford Roxo', 'Secretaria Municipal de Meio Ambiente de Belford Roxo', 'secretaria_municipal', 'municipal', '3300456'),
  ('SMSP Belford Roxo', 'Secretaria Municipal de Serviços Públicos de Belford Roxo', 'secretaria_municipal', 'municipal', '3300456'),
  ('GM Belford Roxo', 'Guarda Municipal de Belford Roxo', 'secretaria_municipal', 'municipal', '3300456'),
  ('DC Belford Roxo', 'Defesa Civil Municipal de Belford Roxo', 'secretaria_municipal', 'municipal', '3300456'),
  ('Prefeitura São João de Meriti', 'Prefeitura Municipal de São João de Meriti', 'secretaria_municipal', 'municipal', '3305109'),
  ('Câmara São João de Meriti', 'Câmara Municipal de São João de Meriti', 'outro', 'municipal', '3305109'),
  ('SMS São João de Meriti', 'Secretaria Municipal de Saúde de São João de Meriti', 'secretaria_municipal', 'municipal', '3305109'),
  ('SME São João de Meriti', 'Secretaria Municipal de Educação de São João de Meriti', 'secretaria_municipal', 'municipal', '3305109'),
  ('SMO São João de Meriti', 'Secretaria Municipal de Obras de São João de Meriti', 'secretaria_municipal', 'municipal', '3305109'),
  ('SMT São João de Meriti', 'Secretaria Municipal de Transportes e Trânsito de São João de Meriti', 'secretaria_municipal', 'municipal', '3305109'),
  ('SMAS São João de Meriti', 'Secretaria Municipal de Assistência Social de São João de Meriti', 'secretaria_municipal', 'municipal', '3305109'),
  ('SMMA São João de Meriti', 'Secretaria Municipal de Meio Ambiente de São João de Meriti', 'secretaria_municipal', 'municipal', '3305109'),
  ('SMSP São João de Meriti', 'Secretaria Municipal de Serviços Públicos de São João de Meriti', 'secretaria_municipal', 'municipal', '3305109'),
  ('GM São João de Meriti', 'Guarda Municipal de São João de Meriti', 'secretaria_municipal', 'municipal', '3305109'),
  ('DC São João de Meriti', 'Defesa Civil Municipal de São João de Meriti', 'secretaria_municipal', 'municipal', '3305109'),
  ('Prefeitura Petrópolis', 'Prefeitura Municipal de Petrópolis', 'secretaria_municipal', 'municipal', '3303906'),
  ('Câmara Petrópolis', 'Câmara Municipal de Petrópolis', 'outro', 'municipal', '3303906'),
  ('SMS Petrópolis', 'Secretaria Municipal de Saúde de Petrópolis', 'secretaria_municipal', 'municipal', '3303906'),
  ('SME Petrópolis', 'Secretaria Municipal de Educação de Petrópolis', 'secretaria_municipal', 'municipal', '3303906'),
  ('SMO Petrópolis', 'Secretaria Municipal de Obras de Petrópolis', 'secretaria_municipal', 'municipal', '3303906'),
  ('SMT Petrópolis', 'Secretaria Municipal de Transportes e Trânsito de Petrópolis', 'secretaria_municipal', 'municipal', '3303906'),
  ('SMAS Petrópolis', 'Secretaria Municipal de Assistência Social de Petrópolis', 'secretaria_municipal', 'municipal', '3303906'),
  ('SMMA Petrópolis', 'Secretaria Municipal de Meio Ambiente de Petrópolis', 'secretaria_municipal', 'municipal', '3303906'),
  ('SMSP Petrópolis', 'Secretaria Municipal de Serviços Públicos de Petrópolis', 'secretaria_municipal', 'municipal', '3303906'),
  ('GM Petrópolis', 'Guarda Municipal de Petrópolis', 'secretaria_municipal', 'municipal', '3303906'),
  ('DC Petrópolis', 'Defesa Civil Municipal de Petrópolis', 'secretaria_municipal', 'municipal', '3303906'),
  ('Prefeitura Volta Redonda', 'Prefeitura Municipal de Volta Redonda', 'secretaria_municipal', 'municipal', '3306305'),
  ('Câmara Volta Redonda', 'Câmara Municipal de Volta Redonda', 'outro', 'municipal', '3306305'),
  ('SMS Volta Redonda', 'Secretaria Municipal de Saúde de Volta Redonda', 'secretaria_municipal', 'municipal', '3306305'),
  ('SME Volta Redonda', 'Secretaria Municipal de Educação de Volta Redonda', 'secretaria_municipal', 'municipal', '3306305'),
  ('SMO Volta Redonda', 'Secretaria Municipal de Obras de Volta Redonda', 'secretaria_municipal', 'municipal', '3306305'),
  ('SMT Volta Redonda', 'Secretaria Municipal de Transportes e Trânsito de Volta Redonda', 'secretaria_municipal', 'municipal', '3306305'),
  ('SMAS Volta Redonda', 'Secretaria Municipal de Assistência Social de Volta Redonda', 'secretaria_municipal', 'municipal', '3306305'),
  ('SMMA Volta Redonda', 'Secretaria Municipal de Meio Ambiente de Volta Redonda', 'secretaria_municipal', 'municipal', '3306305'),
  ('SMSP Volta Redonda', 'Secretaria Municipal de Serviços Públicos de Volta Redonda', 'secretaria_municipal', 'municipal', '3306305'),
  ('GM Volta Redonda', 'Guarda Municipal de Volta Redonda', 'secretaria_municipal', 'municipal', '3306305'),
  ('DC Volta Redonda', 'Defesa Civil Municipal de Volta Redonda', 'secretaria_municipal', 'municipal', '3306305'),
  ('Prefeitura Campos dos Goytacazes', 'Prefeitura Municipal de Campos dos Goytacazes', 'secretaria_municipal', 'municipal', '3301009'),
  ('Câmara Campos dos Goytacazes', 'Câmara Municipal de Campos dos Goytacazes', 'outro', 'municipal', '3301009'),
  ('SMS Campos dos Goytacazes', 'Secretaria Municipal de Saúde de Campos dos Goytacazes', 'secretaria_municipal', 'municipal', '3301009'),
  ('SME Campos dos Goytacazes', 'Secretaria Municipal de Educação de Campos dos Goytacazes', 'secretaria_municipal', 'municipal', '3301009'),
  ('SMO Campos dos Goytacazes', 'Secretaria Municipal de Obras de Campos dos Goytacazes', 'secretaria_municipal', 'municipal', '3301009'),
  ('SMT Campos dos Goytacazes', 'Secretaria Municipal de Transportes e Trânsito de Campos dos Goytacazes', 'secretaria_municipal', 'municipal', '3301009'),
  ('SMAS Campos dos Goytacazes', 'Secretaria Municipal de Assistência Social de Campos dos Goytacazes', 'secretaria_municipal', 'municipal', '3301009'),
  ('SMMA Campos dos Goytacazes', 'Secretaria Municipal de Meio Ambiente de Campos dos Goytacazes', 'secretaria_municipal', 'municipal', '3301009'),
  ('SMSP Campos dos Goytacazes', 'Secretaria Municipal de Serviços Públicos de Campos dos Goytacazes', 'secretaria_municipal', 'municipal', '3301009'),
  ('GM Campos dos Goytacazes', 'Guarda Municipal de Campos dos Goytacazes', 'secretaria_municipal', 'municipal', '3301009'),
  ('DC Campos dos Goytacazes', 'Defesa Civil Municipal de Campos dos Goytacazes', 'secretaria_municipal', 'municipal', '3301009'),
  ('Prefeitura Macaé', 'Prefeitura Municipal de Macaé', 'secretaria_municipal', 'municipal', '3302403'),
  ('Câmara Macaé', 'Câmara Municipal de Macaé', 'outro', 'municipal', '3302403'),
  ('SMS Macaé', 'Secretaria Municipal de Saúde de Macaé', 'secretaria_municipal', 'municipal', '3302403'),
  ('SME Macaé', 'Secretaria Municipal de Educação de Macaé', 'secretaria_municipal', 'municipal', '3302403'),
  ('SMO Macaé', 'Secretaria Municipal de Obras de Macaé', 'secretaria_municipal', 'municipal', '3302403'),
  ('SMT Macaé', 'Secretaria Municipal de Transportes e Trânsito de Macaé', 'secretaria_municipal', 'municipal', '3302403'),
  ('SMAS Macaé', 'Secretaria Municipal de Assistência Social de Macaé', 'secretaria_municipal', 'municipal', '3302403'),
  ('SMMA Macaé', 'Secretaria Municipal de Meio Ambiente de Macaé', 'secretaria_municipal', 'municipal', '3302403'),
  ('SMSP Macaé', 'Secretaria Municipal de Serviços Públicos de Macaé', 'secretaria_municipal', 'municipal', '3302403'),
  ('GM Macaé', 'Guarda Municipal de Macaé', 'secretaria_municipal', 'municipal', '3302403'),
  ('DC Macaé', 'Defesa Civil Municipal de Macaé', 'secretaria_municipal', 'municipal', '3302403'),
  ('Prefeitura Cabo Frio', 'Prefeitura Municipal de Cabo Frio', 'secretaria_municipal', 'municipal', '3300704'),
  ('Câmara Cabo Frio', 'Câmara Municipal de Cabo Frio', 'outro', 'municipal', '3300704'),
  ('SMS Cabo Frio', 'Secretaria Municipal de Saúde de Cabo Frio', 'secretaria_municipal', 'municipal', '3300704'),
  ('SME Cabo Frio', 'Secretaria Municipal de Educação de Cabo Frio', 'secretaria_municipal', 'municipal', '3300704'),
  ('SMO Cabo Frio', 'Secretaria Municipal de Obras de Cabo Frio', 'secretaria_municipal', 'municipal', '3300704'),
  ('SMT Cabo Frio', 'Secretaria Municipal de Transportes e Trânsito de Cabo Frio', 'secretaria_municipal', 'municipal', '3300704'),
  ('SMAS Cabo Frio', 'Secretaria Municipal de Assistência Social de Cabo Frio', 'secretaria_municipal', 'municipal', '3300704'),
  ('SMMA Cabo Frio', 'Secretaria Municipal de Meio Ambiente de Cabo Frio', 'secretaria_municipal', 'municipal', '3300704'),
  ('SMSP Cabo Frio', 'Secretaria Municipal de Serviços Públicos de Cabo Frio', 'secretaria_municipal', 'municipal', '3300704'),
  ('GM Cabo Frio', 'Guarda Municipal de Cabo Frio', 'secretaria_municipal', 'municipal', '3300704'),
  ('DC Cabo Frio', 'Defesa Civil Municipal de Cabo Frio', 'secretaria_municipal', 'municipal', '3300704'),
  ('Prefeitura Angra dos Reis', 'Prefeitura Municipal de Angra dos Reis', 'secretaria_municipal', 'municipal', '3300100'),
  ('Câmara Angra dos Reis', 'Câmara Municipal de Angra dos Reis', 'outro', 'municipal', '3300100'),
  ('SMS Angra dos Reis', 'Secretaria Municipal de Saúde de Angra dos Reis', 'secretaria_municipal', 'municipal', '3300100'),
  ('SME Angra dos Reis', 'Secretaria Municipal de Educação de Angra dos Reis', 'secretaria_municipal', 'municipal', '3300100'),
  ('SMO Angra dos Reis', 'Secretaria Municipal de Obras de Angra dos Reis', 'secretaria_municipal', 'municipal', '3300100'),
  ('SMT Angra dos Reis', 'Secretaria Municipal de Transportes e Trânsito de Angra dos Reis', 'secretaria_municipal', 'municipal', '3300100'),
  ('SMAS Angra dos Reis', 'Secretaria Municipal de Assistência Social de Angra dos Reis', 'secretaria_municipal', 'municipal', '3300100'),
  ('SMMA Angra dos Reis', 'Secretaria Municipal de Meio Ambiente de Angra dos Reis', 'secretaria_municipal', 'municipal', '3300100'),
  ('SMSP Angra dos Reis', 'Secretaria Municipal de Serviços Públicos de Angra dos Reis', 'secretaria_municipal', 'municipal', '3300100'),
  ('GM Angra dos Reis', 'Guarda Municipal de Angra dos Reis', 'secretaria_municipal', 'municipal', '3300100'),
  ('DC Angra dos Reis', 'Defesa Civil Municipal de Angra dos Reis', 'secretaria_municipal', 'municipal', '3300100'),
  ('Prefeitura Itaboraí', 'Prefeitura Municipal de Itaboraí', 'secretaria_municipal', 'municipal', '3301900'),
  ('Câmara Itaboraí', 'Câmara Municipal de Itaboraí', 'outro', 'municipal', '3301900'),
  ('SMS Itaboraí', 'Secretaria Municipal de Saúde de Itaboraí', 'secretaria_municipal', 'municipal', '3301900'),
  ('SME Itaboraí', 'Secretaria Municipal de Educação de Itaboraí', 'secretaria_municipal', 'municipal', '3301900'),
  ('SMO Itaboraí', 'Secretaria Municipal de Obras de Itaboraí', 'secretaria_municipal', 'municipal', '3301900'),
  ('SMT Itaboraí', 'Secretaria Municipal de Transportes e Trânsito de Itaboraí', 'secretaria_municipal', 'municipal', '3301900'),
  ('SMAS Itaboraí', 'Secretaria Municipal de Assistência Social de Itaboraí', 'secretaria_municipal', 'municipal', '3301900'),
  ('SMMA Itaboraí', 'Secretaria Municipal de Meio Ambiente de Itaboraí', 'secretaria_municipal', 'municipal', '3301900'),
  ('SMSP Itaboraí', 'Secretaria Municipal de Serviços Públicos de Itaboraí', 'secretaria_municipal', 'municipal', '3301900'),
  ('GM Itaboraí', 'Guarda Municipal de Itaboraí', 'secretaria_municipal', 'municipal', '3301900'),
  ('DC Itaboraí', 'Defesa Civil Municipal de Itaboraí', 'secretaria_municipal', 'municipal', '3301900'),
  ('Prefeitura Magé', 'Prefeitura Municipal de Magé', 'secretaria_municipal', 'municipal', '3302502'),
  ('Câmara Magé', 'Câmara Municipal de Magé', 'outro', 'municipal', '3302502'),
  ('SMS Magé', 'Secretaria Municipal de Saúde de Magé', 'secretaria_municipal', 'municipal', '3302502'),
  ('SME Magé', 'Secretaria Municipal de Educação de Magé', 'secretaria_municipal', 'municipal', '3302502'),
  ('SMO Magé', 'Secretaria Municipal de Obras de Magé', 'secretaria_municipal', 'municipal', '3302502'),
  ('SMT Magé', 'Secretaria Municipal de Transportes e Trânsito de Magé', 'secretaria_municipal', 'municipal', '3302502'),
  ('SMAS Magé', 'Secretaria Municipal de Assistência Social de Magé', 'secretaria_municipal', 'municipal', '3302502'),
  ('SMMA Magé', 'Secretaria Municipal de Meio Ambiente de Magé', 'secretaria_municipal', 'municipal', '3302502'),
  ('SMSP Magé', 'Secretaria Municipal de Serviços Públicos de Magé', 'secretaria_municipal', 'municipal', '3302502'),
  ('GM Magé', 'Guarda Municipal de Magé', 'secretaria_municipal', 'municipal', '3302502'),
  ('DC Magé', 'Defesa Civil Municipal de Magé', 'secretaria_municipal', 'municipal', '3302502'),
  ('Prefeitura Mesquita', 'Prefeitura Municipal de Mesquita', 'secretaria_municipal', 'municipal', '3302858'),
  ('Câmara Mesquita', 'Câmara Municipal de Mesquita', 'outro', 'municipal', '3302858'),
  ('SMS Mesquita', 'Secretaria Municipal de Saúde de Mesquita', 'secretaria_municipal', 'municipal', '3302858'),
  ('SME Mesquita', 'Secretaria Municipal de Educação de Mesquita', 'secretaria_municipal', 'municipal', '3302858'),
  ('SMO Mesquita', 'Secretaria Municipal de Obras de Mesquita', 'secretaria_municipal', 'municipal', '3302858'),
  ('SMT Mesquita', 'Secretaria Municipal de Transportes e Trânsito de Mesquita', 'secretaria_municipal', 'municipal', '3302858'),
  ('SMAS Mesquita', 'Secretaria Municipal de Assistência Social de Mesquita', 'secretaria_municipal', 'municipal', '3302858'),
  ('SMMA Mesquita', 'Secretaria Municipal de Meio Ambiente de Mesquita', 'secretaria_municipal', 'municipal', '3302858'),
  ('SMSP Mesquita', 'Secretaria Municipal de Serviços Públicos de Mesquita', 'secretaria_municipal', 'municipal', '3302858'),
  ('GM Mesquita', 'Guarda Municipal de Mesquita', 'secretaria_municipal', 'municipal', '3302858'),
  ('DC Mesquita', 'Defesa Civil Municipal de Mesquita', 'secretaria_municipal', 'municipal', '3302858'),
  ('Prefeitura Nilópolis', 'Prefeitura Municipal de Nilópolis', 'secretaria_municipal', 'municipal', '3303203'),
  ('Câmara Nilópolis', 'Câmara Municipal de Nilópolis', 'outro', 'municipal', '3303203'),
  ('SMS Nilópolis', 'Secretaria Municipal de Saúde de Nilópolis', 'secretaria_municipal', 'municipal', '3303203'),
  ('SME Nilópolis', 'Secretaria Municipal de Educação de Nilópolis', 'secretaria_municipal', 'municipal', '3303203'),
  ('SMO Nilópolis', 'Secretaria Municipal de Obras de Nilópolis', 'secretaria_municipal', 'municipal', '3303203'),
  ('SMT Nilópolis', 'Secretaria Municipal de Transportes e Trânsito de Nilópolis', 'secretaria_municipal', 'municipal', '3303203'),
  ('SMAS Nilópolis', 'Secretaria Municipal de Assistência Social de Nilópolis', 'secretaria_municipal', 'municipal', '3303203'),
  ('SMMA Nilópolis', 'Secretaria Municipal de Meio Ambiente de Nilópolis', 'secretaria_municipal', 'municipal', '3303203'),
  ('SMSP Nilópolis', 'Secretaria Municipal de Serviços Públicos de Nilópolis', 'secretaria_municipal', 'municipal', '3303203'),
  ('GM Nilópolis', 'Guarda Municipal de Nilópolis', 'secretaria_municipal', 'municipal', '3303203'),
  ('DC Nilópolis', 'Defesa Civil Municipal de Nilópolis', 'secretaria_municipal', 'municipal', '3303203'),
  ('Prefeitura Maricá', 'Prefeitura Municipal de Maricá', 'secretaria_municipal', 'municipal', '3302700'),
  ('Câmara Maricá', 'Câmara Municipal de Maricá', 'outro', 'municipal', '3302700'),
  ('SMS Maricá', 'Secretaria Municipal de Saúde de Maricá', 'secretaria_municipal', 'municipal', '3302700'),
  ('SME Maricá', 'Secretaria Municipal de Educação de Maricá', 'secretaria_municipal', 'municipal', '3302700'),
  ('SMO Maricá', 'Secretaria Municipal de Obras de Maricá', 'secretaria_municipal', 'municipal', '3302700'),
  ('SMT Maricá', 'Secretaria Municipal de Transportes e Trânsito de Maricá', 'secretaria_municipal', 'municipal', '3302700'),
  ('SMAS Maricá', 'Secretaria Municipal de Assistência Social de Maricá', 'secretaria_municipal', 'municipal', '3302700'),
  ('SMMA Maricá', 'Secretaria Municipal de Meio Ambiente de Maricá', 'secretaria_municipal', 'municipal', '3302700'),
  ('SMSP Maricá', 'Secretaria Municipal de Serviços Públicos de Maricá', 'secretaria_municipal', 'municipal', '3302700'),
  ('GM Maricá', 'Guarda Municipal de Maricá', 'secretaria_municipal', 'municipal', '3302700'),
  ('DC Maricá', 'Defesa Civil Municipal de Maricá', 'secretaria_municipal', 'municipal', '3302700'),
  ('Prefeitura Teresópolis', 'Prefeitura Municipal de Teresópolis', 'secretaria_municipal', 'municipal', '3305802'),
  ('Câmara Teresópolis', 'Câmara Municipal de Teresópolis', 'outro', 'municipal', '3305802'),
  ('SMS Teresópolis', 'Secretaria Municipal de Saúde de Teresópolis', 'secretaria_municipal', 'municipal', '3305802'),
  ('SME Teresópolis', 'Secretaria Municipal de Educação de Teresópolis', 'secretaria_municipal', 'municipal', '3305802'),
  ('SMO Teresópolis', 'Secretaria Municipal de Obras de Teresópolis', 'secretaria_municipal', 'municipal', '3305802'),
  ('SMT Teresópolis', 'Secretaria Municipal de Transportes e Trânsito de Teresópolis', 'secretaria_municipal', 'municipal', '3305802'),
  ('SMAS Teresópolis', 'Secretaria Municipal de Assistência Social de Teresópolis', 'secretaria_municipal', 'municipal', '3305802'),
  ('SMMA Teresópolis', 'Secretaria Municipal de Meio Ambiente de Teresópolis', 'secretaria_municipal', 'municipal', '3305802'),
  ('SMSP Teresópolis', 'Secretaria Municipal de Serviços Públicos de Teresópolis', 'secretaria_municipal', 'municipal', '3305802'),
  ('GM Teresópolis', 'Guarda Municipal de Teresópolis', 'secretaria_municipal', 'municipal', '3305802'),
  ('DC Teresópolis', 'Defesa Civil Municipal de Teresópolis', 'secretaria_municipal', 'municipal', '3305802'),
  ('Prefeitura Nova Friburgo', 'Prefeitura Municipal de Nova Friburgo', 'secretaria_municipal', 'municipal', '3303401'),
  ('Câmara Nova Friburgo', 'Câmara Municipal de Nova Friburgo', 'outro', 'municipal', '3303401'),
  ('SMS Nova Friburgo', 'Secretaria Municipal de Saúde de Nova Friburgo', 'secretaria_municipal', 'municipal', '3303401'),
  ('SME Nova Friburgo', 'Secretaria Municipal de Educação de Nova Friburgo', 'secretaria_municipal', 'municipal', '3303401'),
  ('SMO Nova Friburgo', 'Secretaria Municipal de Obras de Nova Friburgo', 'secretaria_municipal', 'municipal', '3303401'),
  ('SMT Nova Friburgo', 'Secretaria Municipal de Transportes e Trânsito de Nova Friburgo', 'secretaria_municipal', 'municipal', '3303401'),
  ('SMAS Nova Friburgo', 'Secretaria Municipal de Assistência Social de Nova Friburgo', 'secretaria_municipal', 'municipal', '3303401'),
  ('SMMA Nova Friburgo', 'Secretaria Municipal de Meio Ambiente de Nova Friburgo', 'secretaria_municipal', 'municipal', '3303401'),
  ('SMSP Nova Friburgo', 'Secretaria Municipal de Serviços Públicos de Nova Friburgo', 'secretaria_municipal', 'municipal', '3303401'),
  ('GM Nova Friburgo', 'Guarda Municipal de Nova Friburgo', 'secretaria_municipal', 'municipal', '3303401'),
  ('DC Nova Friburgo', 'Defesa Civil Municipal de Nova Friburgo', 'secretaria_municipal', 'municipal', '3303401'),
  ('Prefeitura Resende', 'Prefeitura Municipal de Resende', 'secretaria_municipal', 'municipal', '3304201'),
  ('Câmara Resende', 'Câmara Municipal de Resende', 'outro', 'municipal', '3304201'),
  ('SMS Resende', 'Secretaria Municipal de Saúde de Resende', 'secretaria_municipal', 'municipal', '3304201'),
  ('SME Resende', 'Secretaria Municipal de Educação de Resende', 'secretaria_municipal', 'municipal', '3304201'),
  ('SMO Resende', 'Secretaria Municipal de Obras de Resende', 'secretaria_municipal', 'municipal', '3304201'),
  ('SMT Resende', 'Secretaria Municipal de Transportes e Trânsito de Resende', 'secretaria_municipal', 'municipal', '3304201'),
  ('SMAS Resende', 'Secretaria Municipal de Assistência Social de Resende', 'secretaria_municipal', 'municipal', '3304201'),
  ('SMMA Resende', 'Secretaria Municipal de Meio Ambiente de Resende', 'secretaria_municipal', 'municipal', '3304201'),
  ('SMSP Resende', 'Secretaria Municipal de Serviços Públicos de Resende', 'secretaria_municipal', 'municipal', '3304201'),
  ('GM Resende', 'Guarda Municipal de Resende', 'secretaria_municipal', 'municipal', '3304201'),
  ('DC Resende', 'Defesa Civil Municipal de Resende', 'secretaria_municipal', 'municipal', '3304201'),
  ('Prefeitura Barra Mansa', 'Prefeitura Municipal de Barra Mansa', 'secretaria_municipal', 'municipal', '3300407'),
  ('Câmara Barra Mansa', 'Câmara Municipal de Barra Mansa', 'outro', 'municipal', '3300407'),
  ('SMS Barra Mansa', 'Secretaria Municipal de Saúde de Barra Mansa', 'secretaria_municipal', 'municipal', '3300407'),
  ('SME Barra Mansa', 'Secretaria Municipal de Educação de Barra Mansa', 'secretaria_municipal', 'municipal', '3300407'),
  ('SMO Barra Mansa', 'Secretaria Municipal de Obras de Barra Mansa', 'secretaria_municipal', 'municipal', '3300407'),
  ('SMT Barra Mansa', 'Secretaria Municipal de Transportes e Trânsito de Barra Mansa', 'secretaria_municipal', 'municipal', '3300407'),
  ('SMAS Barra Mansa', 'Secretaria Municipal de Assistência Social de Barra Mansa', 'secretaria_municipal', 'municipal', '3300407'),
  ('SMMA Barra Mansa', 'Secretaria Municipal de Meio Ambiente de Barra Mansa', 'secretaria_municipal', 'municipal', '3300407'),
  ('SMSP Barra Mansa', 'Secretaria Municipal de Serviços Públicos de Barra Mansa', 'secretaria_municipal', 'municipal', '3300407'),
  ('GM Barra Mansa', 'Guarda Municipal de Barra Mansa', 'secretaria_municipal', 'municipal', '3300407'),
  ('DC Barra Mansa', 'Defesa Civil Municipal de Barra Mansa', 'secretaria_municipal', 'municipal', '3300407'),
  ('Prefeitura Queimados', 'Prefeitura Municipal de Queimados', 'secretaria_municipal', 'municipal', '3304144'),
  ('Câmara Queimados', 'Câmara Municipal de Queimados', 'outro', 'municipal', '3304144'),
  ('SMS Queimados', 'Secretaria Municipal de Saúde de Queimados', 'secretaria_municipal', 'municipal', '3304144'),
  ('SME Queimados', 'Secretaria Municipal de Educação de Queimados', 'secretaria_municipal', 'municipal', '3304144'),
  ('SMO Queimados', 'Secretaria Municipal de Obras de Queimados', 'secretaria_municipal', 'municipal', '3304144'),
  ('SMT Queimados', 'Secretaria Municipal de Transportes e Trânsito de Queimados', 'secretaria_municipal', 'municipal', '3304144'),
  ('SMAS Queimados', 'Secretaria Municipal de Assistência Social de Queimados', 'secretaria_municipal', 'municipal', '3304144'),
  ('SMMA Queimados', 'Secretaria Municipal de Meio Ambiente de Queimados', 'secretaria_municipal', 'municipal', '3304144'),
  ('SMSP Queimados', 'Secretaria Municipal de Serviços Públicos de Queimados', 'secretaria_municipal', 'municipal', '3304144'),
  ('GM Queimados', 'Guarda Municipal de Queimados', 'secretaria_municipal', 'municipal', '3304144'),
  ('DC Queimados', 'Defesa Civil Municipal de Queimados', 'secretaria_municipal', 'municipal', '3304144'),
  ('Prefeitura Japeri', 'Prefeitura Municipal de Japeri', 'secretaria_municipal', 'municipal', '3302270'),
  ('Câmara Japeri', 'Câmara Municipal de Japeri', 'outro', 'municipal', '3302270'),
  ('SMS Japeri', 'Secretaria Municipal de Saúde de Japeri', 'secretaria_municipal', 'municipal', '3302270'),
  ('SME Japeri', 'Secretaria Municipal de Educação de Japeri', 'secretaria_municipal', 'municipal', '3302270'),
  ('SMO Japeri', 'Secretaria Municipal de Obras de Japeri', 'secretaria_municipal', 'municipal', '3302270'),
  ('SMT Japeri', 'Secretaria Municipal de Transportes e Trânsito de Japeri', 'secretaria_municipal', 'municipal', '3302270'),
  ('SMAS Japeri', 'Secretaria Municipal de Assistência Social de Japeri', 'secretaria_municipal', 'municipal', '3302270'),
  ('SMMA Japeri', 'Secretaria Municipal de Meio Ambiente de Japeri', 'secretaria_municipal', 'municipal', '3302270'),
  ('SMSP Japeri', 'Secretaria Municipal de Serviços Públicos de Japeri', 'secretaria_municipal', 'municipal', '3302270'),
  ('GM Japeri', 'Guarda Municipal de Japeri', 'secretaria_municipal', 'municipal', '3302270'),
  ('DC Japeri', 'Defesa Civil Municipal de Japeri', 'secretaria_municipal', 'municipal', '3302270'),
  ('Prefeitura Seropédica', 'Prefeitura Municipal de Seropédica', 'secretaria_municipal', 'municipal', '3305554'),
  ('Câmara Seropédica', 'Câmara Municipal de Seropédica', 'outro', 'municipal', '3305554'),
  ('SMS Seropédica', 'Secretaria Municipal de Saúde de Seropédica', 'secretaria_municipal', 'municipal', '3305554'),
  ('SME Seropédica', 'Secretaria Municipal de Educação de Seropédica', 'secretaria_municipal', 'municipal', '3305554'),
  ('SMO Seropédica', 'Secretaria Municipal de Obras de Seropédica', 'secretaria_municipal', 'municipal', '3305554'),
  ('SMT Seropédica', 'Secretaria Municipal de Transportes e Trânsito de Seropédica', 'secretaria_municipal', 'municipal', '3305554'),
  ('SMAS Seropédica', 'Secretaria Municipal de Assistência Social de Seropédica', 'secretaria_municipal', 'municipal', '3305554'),
  ('SMMA Seropédica', 'Secretaria Municipal de Meio Ambiente de Seropédica', 'secretaria_municipal', 'municipal', '3305554'),
  ('SMSP Seropédica', 'Secretaria Municipal de Serviços Públicos de Seropédica', 'secretaria_municipal', 'municipal', '3305554'),
  ('GM Seropédica', 'Guarda Municipal de Seropédica', 'secretaria_municipal', 'municipal', '3305554'),
  ('DC Seropédica', 'Defesa Civil Municipal de Seropédica', 'secretaria_municipal', 'municipal', '3305554'),
  ('Prefeitura Itaguaí', 'Prefeitura Municipal de Itaguaí', 'secretaria_municipal', 'municipal', '3302007'),
  ('Câmara Itaguaí', 'Câmara Municipal de Itaguaí', 'outro', 'municipal', '3302007'),
  ('SMS Itaguaí', 'Secretaria Municipal de Saúde de Itaguaí', 'secretaria_municipal', 'municipal', '3302007'),
  ('SME Itaguaí', 'Secretaria Municipal de Educação de Itaguaí', 'secretaria_municipal', 'municipal', '3302007'),
  ('SMO Itaguaí', 'Secretaria Municipal de Obras de Itaguaí', 'secretaria_municipal', 'municipal', '3302007'),
  ('SMT Itaguaí', 'Secretaria Municipal de Transportes e Trânsito de Itaguaí', 'secretaria_municipal', 'municipal', '3302007'),
  ('SMAS Itaguaí', 'Secretaria Municipal de Assistência Social de Itaguaí', 'secretaria_municipal', 'municipal', '3302007'),
  ('SMMA Itaguaí', 'Secretaria Municipal de Meio Ambiente de Itaguaí', 'secretaria_municipal', 'municipal', '3302007'),
  ('SMSP Itaguaí', 'Secretaria Municipal de Serviços Públicos de Itaguaí', 'secretaria_municipal', 'municipal', '3302007'),
  ('GM Itaguaí', 'Guarda Municipal de Itaguaí', 'secretaria_municipal', 'municipal', '3302007'),
  ('DC Itaguaí', 'Defesa Civil Municipal de Itaguaí', 'secretaria_municipal', 'municipal', '3302007'),
  ('Prefeitura Rio das Ostras', 'Prefeitura Municipal de Rio das Ostras', 'secretaria_municipal', 'municipal', '3304524'),
  ('Câmara Rio das Ostras', 'Câmara Municipal de Rio das Ostras', 'outro', 'municipal', '3304524'),
  ('SMS Rio das Ostras', 'Secretaria Municipal de Saúde de Rio das Ostras', 'secretaria_municipal', 'municipal', '3304524'),
  ('SME Rio das Ostras', 'Secretaria Municipal de Educação de Rio das Ostras', 'secretaria_municipal', 'municipal', '3304524'),
  ('SMO Rio das Ostras', 'Secretaria Municipal de Obras de Rio das Ostras', 'secretaria_municipal', 'municipal', '3304524'),
  ('SMT Rio das Ostras', 'Secretaria Municipal de Transportes e Trânsito de Rio das Ostras', 'secretaria_municipal', 'municipal', '3304524'),
  ('SMAS Rio das Ostras', 'Secretaria Municipal de Assistência Social de Rio das Ostras', 'secretaria_municipal', 'municipal', '3304524'),
  ('SMMA Rio das Ostras', 'Secretaria Municipal de Meio Ambiente de Rio das Ostras', 'secretaria_municipal', 'municipal', '3304524'),
  ('SMSP Rio das Ostras', 'Secretaria Municipal de Serviços Públicos de Rio das Ostras', 'secretaria_municipal', 'municipal', '3304524'),
  ('GM Rio das Ostras', 'Guarda Municipal de Rio das Ostras', 'secretaria_municipal', 'municipal', '3304524'),
  ('DC Rio das Ostras', 'Defesa Civil Municipal de Rio das Ostras', 'secretaria_municipal', 'municipal', '3304524'),
  ('Prefeitura Araruama', 'Prefeitura Municipal de Araruama', 'secretaria_municipal', 'municipal', '3300209'),
  ('Câmara Araruama', 'Câmara Municipal de Araruama', 'outro', 'municipal', '3300209'),
  ('SMS Araruama', 'Secretaria Municipal de Saúde de Araruama', 'secretaria_municipal', 'municipal', '3300209'),
  ('SME Araruama', 'Secretaria Municipal de Educação de Araruama', 'secretaria_municipal', 'municipal', '3300209'),
  ('SMO Araruama', 'Secretaria Municipal de Obras de Araruama', 'secretaria_municipal', 'municipal', '3300209'),
  ('SMT Araruama', 'Secretaria Municipal de Transportes e Trânsito de Araruama', 'secretaria_municipal', 'municipal', '3300209'),
  ('SMAS Araruama', 'Secretaria Municipal de Assistência Social de Araruama', 'secretaria_municipal', 'municipal', '3300209'),
  ('SMMA Araruama', 'Secretaria Municipal de Meio Ambiente de Araruama', 'secretaria_municipal', 'municipal', '3300209'),
  ('SMSP Araruama', 'Secretaria Municipal de Serviços Públicos de Araruama', 'secretaria_municipal', 'municipal', '3300209'),
  ('GM Araruama', 'Guarda Municipal de Araruama', 'secretaria_municipal', 'municipal', '3300209'),
  ('DC Araruama', 'Defesa Civil Municipal de Araruama', 'secretaria_municipal', 'municipal', '3300209'),
  ('Prefeitura Armação dos Búzios', 'Prefeitura Municipal de Armação dos Búzios', 'secretaria_municipal', 'municipal', '3300233'),
  ('Câmara Armação dos Búzios', 'Câmara Municipal de Armação dos Búzios', 'outro', 'municipal', '3300233'),
  ('SMS Armação dos Búzios', 'Secretaria Municipal de Saúde de Armação dos Búzios', 'secretaria_municipal', 'municipal', '3300233'),
  ('SME Armação dos Búzios', 'Secretaria Municipal de Educação de Armação dos Búzios', 'secretaria_municipal', 'municipal', '3300233'),
  ('SMO Armação dos Búzios', 'Secretaria Municipal de Obras de Armação dos Búzios', 'secretaria_municipal', 'municipal', '3300233'),
  ('SMT Armação dos Búzios', 'Secretaria Municipal de Transportes e Trânsito de Armação dos Búzios', 'secretaria_municipal', 'municipal', '3300233'),
  ('SMAS Armação dos Búzios', 'Secretaria Municipal de Assistência Social de Armação dos Búzios', 'secretaria_municipal', 'municipal', '3300233'),
  ('SMMA Armação dos Búzios', 'Secretaria Municipal de Meio Ambiente de Armação dos Búzios', 'secretaria_municipal', 'municipal', '3300233'),
  ('SMSP Armação dos Búzios', 'Secretaria Municipal de Serviços Públicos de Armação dos Búzios', 'secretaria_municipal', 'municipal', '3300233'),
  ('GM Armação dos Búzios', 'Guarda Municipal de Armação dos Búzios', 'secretaria_municipal', 'municipal', '3300233'),
  ('DC Armação dos Búzios', 'Defesa Civil Municipal de Armação dos Búzios', 'secretaria_municipal', 'municipal', '3300233'),
  ('Prefeitura São Pedro da Aldeia', 'Prefeitura Municipal de São Pedro da Aldeia', 'secretaria_municipal', 'municipal', '3305208'),
  ('Câmara São Pedro da Aldeia', 'Câmara Municipal de São Pedro da Aldeia', 'outro', 'municipal', '3305208'),
  ('SMS São Pedro da Aldeia', 'Secretaria Municipal de Saúde de São Pedro da Aldeia', 'secretaria_municipal', 'municipal', '3305208'),
  ('SME São Pedro da Aldeia', 'Secretaria Municipal de Educação de São Pedro da Aldeia', 'secretaria_municipal', 'municipal', '3305208'),
  ('SMO São Pedro da Aldeia', 'Secretaria Municipal de Obras de São Pedro da Aldeia', 'secretaria_municipal', 'municipal', '3305208'),
  ('SMT São Pedro da Aldeia', 'Secretaria Municipal de Transportes e Trânsito de São Pedro da Aldeia', 'secretaria_municipal', 'municipal', '3305208'),
  ('SMAS São Pedro da Aldeia', 'Secretaria Municipal de Assistência Social de São Pedro da Aldeia', 'secretaria_municipal', 'municipal', '3305208'),
  ('SMMA São Pedro da Aldeia', 'Secretaria Municipal de Meio Ambiente de São Pedro da Aldeia', 'secretaria_municipal', 'municipal', '3305208'),
  ('SMSP São Pedro da Aldeia', 'Secretaria Municipal de Serviços Públicos de São Pedro da Aldeia', 'secretaria_municipal', 'municipal', '3305208'),
  ('GM São Pedro da Aldeia', 'Guarda Municipal de São Pedro da Aldeia', 'secretaria_municipal', 'municipal', '3305208'),
  ('DC São Pedro da Aldeia', 'Defesa Civil Municipal de São Pedro da Aldeia', 'secretaria_municipal', 'municipal', '3305208'),
  ('Prefeitura Paracambi', 'Prefeitura Municipal de Paracambi', 'secretaria_municipal', 'municipal', '3303807'),
  ('Câmara Paracambi', 'Câmara Municipal de Paracambi', 'outro', 'municipal', '3303807'),
  ('SMS Paracambi', 'Secretaria Municipal de Saúde de Paracambi', 'secretaria_municipal', 'municipal', '3303807'),
  ('SME Paracambi', 'Secretaria Municipal de Educação de Paracambi', 'secretaria_municipal', 'municipal', '3303807'),
  ('SMO Paracambi', 'Secretaria Municipal de Obras de Paracambi', 'secretaria_municipal', 'municipal', '3303807'),
  ('SMT Paracambi', 'Secretaria Municipal de Transportes e Trânsito de Paracambi', 'secretaria_municipal', 'municipal', '3303807'),
  ('SMAS Paracambi', 'Secretaria Municipal de Assistência Social de Paracambi', 'secretaria_municipal', 'municipal', '3303807'),
  ('SMMA Paracambi', 'Secretaria Municipal de Meio Ambiente de Paracambi', 'secretaria_municipal', 'municipal', '3303807'),
  ('SMSP Paracambi', 'Secretaria Municipal de Serviços Públicos de Paracambi', 'secretaria_municipal', 'municipal', '3303807'),
  ('GM Paracambi', 'Guarda Municipal de Paracambi', 'secretaria_municipal', 'municipal', '3303807'),
  ('DC Paracambi', 'Defesa Civil Municipal de Paracambi', 'secretaria_municipal', 'municipal', '3303807'),
  ('Prefeitura Guapimirim', 'Prefeitura Municipal de Guapimirim', 'secretaria_municipal', 'municipal', '3301850'),
  ('Câmara Guapimirim', 'Câmara Municipal de Guapimirim', 'outro', 'municipal', '3301850'),
  ('SMS Guapimirim', 'Secretaria Municipal de Saúde de Guapimirim', 'secretaria_municipal', 'municipal', '3301850'),
  ('SME Guapimirim', 'Secretaria Municipal de Educação de Guapimirim', 'secretaria_municipal', 'municipal', '3301850'),
  ('SMO Guapimirim', 'Secretaria Municipal de Obras de Guapimirim', 'secretaria_municipal', 'municipal', '3301850'),
  ('SMT Guapimirim', 'Secretaria Municipal de Transportes e Trânsito de Guapimirim', 'secretaria_municipal', 'municipal', '3301850'),
  ('SMAS Guapimirim', 'Secretaria Municipal de Assistência Social de Guapimirim', 'secretaria_municipal', 'municipal', '3301850'),
  ('SMMA Guapimirim', 'Secretaria Municipal de Meio Ambiente de Guapimirim', 'secretaria_municipal', 'municipal', '3301850'),
  ('SMSP Guapimirim', 'Secretaria Municipal de Serviços Públicos de Guapimirim', 'secretaria_municipal', 'municipal', '3301850'),
  ('GM Guapimirim', 'Guarda Municipal de Guapimirim', 'secretaria_municipal', 'municipal', '3301850'),
  ('DC Guapimirim', 'Defesa Civil Municipal de Guapimirim', 'secretaria_municipal', 'municipal', '3301850'),
  ('Prefeitura Cachoeiras de Macacu', 'Prefeitura Municipal de Cachoeiras de Macacu', 'secretaria_municipal', 'municipal', '3300803'),
  ('Câmara Cachoeiras de Macacu', 'Câmara Municipal de Cachoeiras de Macacu', 'outro', 'municipal', '3300803'),
  ('SMS Cachoeiras de Macacu', 'Secretaria Municipal de Saúde de Cachoeiras de Macacu', 'secretaria_municipal', 'municipal', '3300803'),
  ('SME Cachoeiras de Macacu', 'Secretaria Municipal de Educação de Cachoeiras de Macacu', 'secretaria_municipal', 'municipal', '3300803'),
  ('SMO Cachoeiras de Macacu', 'Secretaria Municipal de Obras de Cachoeiras de Macacu', 'secretaria_municipal', 'municipal', '3300803'),
  ('SMT Cachoeiras de Macacu', 'Secretaria Municipal de Transportes e Trânsito de Cachoeiras de Macacu', 'secretaria_municipal', 'municipal', '3300803'),
  ('SMAS Cachoeiras de Macacu', 'Secretaria Municipal de Assistência Social de Cachoeiras de Macacu', 'secretaria_municipal', 'municipal', '3300803'),
  ('SMMA Cachoeiras de Macacu', 'Secretaria Municipal de Meio Ambiente de Cachoeiras de Macacu', 'secretaria_municipal', 'municipal', '3300803'),
  ('SMSP Cachoeiras de Macacu', 'Secretaria Municipal de Serviços Públicos de Cachoeiras de Macacu', 'secretaria_municipal', 'municipal', '3300803'),
  ('GM Cachoeiras de Macacu', 'Guarda Municipal de Cachoeiras de Macacu', 'secretaria_municipal', 'municipal', '3300803'),
  ('DC Cachoeiras de Macacu', 'Defesa Civil Municipal de Cachoeiras de Macacu', 'secretaria_municipal', 'municipal', '3300803'),
  ('Prefeitura Saquarema', 'Prefeitura Municipal de Saquarema', 'secretaria_municipal', 'municipal', '3305505'),
  ('Câmara Saquarema', 'Câmara Municipal de Saquarema', 'outro', 'municipal', '3305505'),
  ('SMS Saquarema', 'Secretaria Municipal de Saúde de Saquarema', 'secretaria_municipal', 'municipal', '3305505'),
  ('SME Saquarema', 'Secretaria Municipal de Educação de Saquarema', 'secretaria_municipal', 'municipal', '3305505'),
  ('SMO Saquarema', 'Secretaria Municipal de Obras de Saquarema', 'secretaria_municipal', 'municipal', '3305505'),
  ('SMT Saquarema', 'Secretaria Municipal de Transportes e Trânsito de Saquarema', 'secretaria_municipal', 'municipal', '3305505'),
  ('SMAS Saquarema', 'Secretaria Municipal de Assistência Social de Saquarema', 'secretaria_municipal', 'municipal', '3305505'),
  ('SMMA Saquarema', 'Secretaria Municipal de Meio Ambiente de Saquarema', 'secretaria_municipal', 'municipal', '3305505'),
  ('SMSP Saquarema', 'Secretaria Municipal de Serviços Públicos de Saquarema', 'secretaria_municipal', 'municipal', '3305505'),
  ('GM Saquarema', 'Guarda Municipal de Saquarema', 'secretaria_municipal', 'municipal', '3305505'),
  ('DC Saquarema', 'Defesa Civil Municipal de Saquarema', 'secretaria_municipal', 'municipal', '3305505'),
  ('Prefeitura Três Rios', 'Prefeitura Municipal de Três Rios', 'secretaria_municipal', 'municipal', '3306008'),
  ('Câmara Três Rios', 'Câmara Municipal de Três Rios', 'outro', 'municipal', '3306008'),
  ('SMS Três Rios', 'Secretaria Municipal de Saúde de Três Rios', 'secretaria_municipal', 'municipal', '3306008'),
  ('SME Três Rios', 'Secretaria Municipal de Educação de Três Rios', 'secretaria_municipal', 'municipal', '3306008'),
  ('SMO Três Rios', 'Secretaria Municipal de Obras de Três Rios', 'secretaria_municipal', 'municipal', '3306008'),
  ('SMT Três Rios', 'Secretaria Municipal de Transportes e Trânsito de Três Rios', 'secretaria_municipal', 'municipal', '3306008'),
  ('SMAS Três Rios', 'Secretaria Municipal de Assistência Social de Três Rios', 'secretaria_municipal', 'municipal', '3306008'),
  ('SMMA Três Rios', 'Secretaria Municipal de Meio Ambiente de Três Rios', 'secretaria_municipal', 'municipal', '3306008'),
  ('SMSP Três Rios', 'Secretaria Municipal de Serviços Públicos de Três Rios', 'secretaria_municipal', 'municipal', '3306008'),
  ('GM Três Rios', 'Guarda Municipal de Três Rios', 'secretaria_municipal', 'municipal', '3306008'),
  ('DC Três Rios', 'Defesa Civil Municipal de Três Rios', 'secretaria_municipal', 'municipal', '3306008'),
  ('SMS-Rio', 'Secretaria Municipal de Saúde do Rio de Janeiro', 'secretaria_municipal', 'municipal', '3304557'),
  ('SME-Rio', 'Secretaria Municipal de Educação do Rio de Janeiro', 'secretaria_municipal', 'municipal', '3304557'),
  ('SMAS-Rio', 'Secretaria Municipal de Assistência Social do Rio de Janeiro', 'secretaria_municipal', 'municipal', '3304557'),
  ('SMTR', 'Secretaria Municipal de Transportes', 'transporte', 'municipal', '3304557'),
  ('SEOP', 'Secretaria Municipal de Ordem Pública', 'secretaria_municipal', 'municipal', '3304557'),
  ('SMH-Rio', 'Secretaria Municipal de Habitação', 'secretaria_municipal', 'municipal', '3304557'),
  ('SMAC', 'Secretaria Municipal de Meio Ambiente e Clima', 'secretaria_municipal', 'municipal', '3304557'),
  ('SMIO', 'Secretaria Municipal de Infraestrutura', 'secretaria_municipal', 'municipal', '3304557'),
  ('SMU-Rio', 'Secretaria Municipal de Planejamento Urbano', 'secretaria_municipal', 'municipal', '3304557'),
  ('SMF-Rio', 'Secretaria Municipal de Fazenda', 'secretaria_municipal', 'municipal', '3304557'),
  ('SMC-Rio', 'Secretaria Municipal de Cultura', 'secretaria_municipal', 'municipal', '3304557'),
  ('SMEL-Rio', 'Secretaria Municipal de Esportes', 'secretaria_municipal', 'municipal', '3304557'),
  ('COMLURB', 'Companhia Municipal de Limpeza Urbana', 'secretaria_municipal', 'municipal', '3304557'),
  ('Rio-Águas', 'Fundação Rio-Águas', 'secretaria_municipal', 'municipal', '3304557'),
  ('Rio Luz', 'Companhia Municipal de Energia e Iluminação (Rioluz)', 'secretaria_municipal', 'municipal', '3304557'),
  ('CET-Rio', 'Companhia de Engenharia de Tráfego do Rio de Janeiro', 'transporte', 'municipal', '3304557'),
  ('Geo-Rio', 'Fundação Instituto de Geotécnica do Município do Rio de Janeiro', 'secretaria_municipal', 'municipal', '3304557'),
  ('FPJ', 'Fundação Parques e Jardins', 'secretaria_municipal', 'municipal', '3304557'),
  ('Riotur', 'Empresa de Turismo do Município do Rio de Janeiro', 'secretaria_municipal', 'municipal', '3304557'),
  ('RioSaúde', 'Empresa Pública de Saúde do Rio de Janeiro', 'secretaria_municipal', 'municipal', '3304557'),
  ('Defesa Civil Rio', 'Subsecretaria Municipal de Proteção e Defesa Civil do Rio de Janeiro', 'secretaria_municipal', 'municipal', '3304557'),
  ('GM-Rio', 'Guarda Municipal do Rio de Janeiro', 'secretaria_municipal', 'municipal', '3304557'),
  ('Procon Carioca', 'Procon Carioca', 'orgao_controle', 'municipal', '3304557'),
  ('1746', 'Central de Atendimento 1746 da Prefeitura do Rio', 'secretaria_municipal', 'municipal', '3304557'),
  ('IPP', 'Instituto Pereira Passos', 'secretaria_municipal', 'municipal', '3304557'),
  ('CDURP', 'Companhia de Desenvolvimento Urbano da Região do Porto do Rio de Janeiro', 'secretaria_municipal', 'municipal', '3304557'),
  ('PGM-Rio', 'Procuradoria-Geral do Município do Rio de Janeiro', 'orgao_controle', 'municipal', '3304557'),
  ('CGM-Rio', 'Controladoria-Geral do Município do Rio de Janeiro', 'orgao_controle', 'municipal', '3304557'),
  ('TCM-RJ', 'Tribunal de Contas do Município do Rio de Janeiro', 'orgao_controle', 'municipal', '3304557'),
  ('VLT Carioca', 'VLT Carioca', 'transporte', 'municipal', '3304557'),
  ('Previ-Rio', 'Instituto de Previdência dos Servidores do Município do Rio de Janeiro', 'outro', 'municipal', '3304557'),
  ('HMCC', 'Hospital Municipal Carlos Chagas', 'hospital', 'municipal', '3304557'),
  ('HMRF', 'Hospital Municipal Rocha Faria', 'hospital', 'municipal', '3304557'),
  ('HMAS', 'Hospital Municipal Albert Schweitzer', 'hospital', 'municipal', '3304557'),
  ('HMP2', 'Hospital Municipal Pedro II', 'hospital', 'municipal', '3304557'),
  ('HMSA', 'Hospital Municipal Souza Aguiar', 'hospital', 'municipal', '3304557'),
  ('HMMC', 'Hospital Municipal Miguel Couto', 'hospital', 'municipal', '3304557'),
  ('HMSF', 'Hospital Municipal Salgado Filho', 'hospital', 'municipal', '3304557'),
  ('HMLJ', 'Hospital Municipal Lourenço Jorge', 'hospital', 'municipal', '3304557'),
  ('HMRG', 'Hospital Municipal Ronaldo Gazolla', 'hospital', 'municipal', '3304557'),
  ('HMPN', 'Hospital Municipal Piedade', 'hospital', 'municipal', '3304557'),
  ('SP Centro', 'Subprefeitura do Centro e Centro Histórico', 'secretaria_municipal', 'municipal', '3304557'),
  ('SP Zona Sul', 'Subprefeitura da Zona Sul', 'secretaria_municipal', 'municipal', '3304557'),
  ('SP Tijuca', 'Subprefeitura da Grande Tijuca', 'secretaria_municipal', 'municipal', '3304557'),
  ('SP Zona Norte', 'Subprefeitura da Zona Norte', 'secretaria_municipal', 'municipal', '3304557'),
  ('SP Ilha', 'Subprefeitura da Ilha do Governador', 'secretaria_municipal', 'municipal', '3304557'),
  ('SP Jacarepaguá', 'Subprefeitura de Jacarepaguá', 'secretaria_municipal', 'municipal', '3304557'),
  ('SP Barra', 'Subprefeitura da Barra da Tijuca', 'secretaria_municipal', 'municipal', '3304557'),
  ('SP Zona Oeste', 'Subprefeitura da Zona Oeste', 'secretaria_municipal', 'municipal', '3304557'),
  ('SP Bangu', 'Subprefeitura de Bangu', 'secretaria_municipal', 'municipal', '3304557'),
  ('SP Campo Grande', 'Subprefeitura de Campo Grande', 'secretaria_municipal', 'municipal', '3304557'),
  ('SP Santa Cruz', 'Subprefeitura de Santa Cruz', 'secretaria_municipal', 'municipal', '3304557'),
  ('INTO', 'Instituto Nacional de Traumatologia e Ortopedia', 'hospital', 'federal', '3304557'),
  ('INCA', 'Instituto Nacional de Câncer', 'hospital', 'federal', '3304557'),
  ('HFB', 'Hospital Federal de Bonsucesso', 'hospital', 'federal', '3304557'),
  ('HFA', 'Hospital Federal do Andaraí', 'hospital', 'federal', '3304557'),
  ('HFL', 'Hospital Federal da Lagoa', 'hospital', 'federal', '3304557'),
  ('HFCF', 'Hospital Federal Cardoso Fontes', 'hospital', 'federal', '3304557'),
  ('HFSE', 'Hospital Federal dos Servidores do Estado', 'hospital', 'federal', '3304557'),
  ('HUCFF', 'Hospital Universitário Clementino Fraga Filho', 'hospital', 'federal', '3304557'),
  ('Fiocruz', 'Fundação Oswaldo Cruz', 'outro', 'federal', '3304557'),
  ('INSS', 'Instituto Nacional do Seguro Social', 'outro', 'federal', NULL),
  ('Caixa', 'Caixa Econômica Federal', 'outro', 'federal', NULL),
  ('Receita Federal', 'Receita Federal do Brasil', 'outro', 'federal', NULL),
  ('Correios', 'Empresa Brasileira de Correios e Telégrafos', 'outro', 'federal', NULL),
  ('PF', 'Polícia Federal', 'outro', 'federal', NULL),
  ('PRF', 'Polícia Rodoviária Federal', 'outro', 'federal', NULL),
  ('MPF', 'Ministério Público Federal', 'orgao_controle', 'federal', NULL),
  ('DPU', 'Defensoria Pública da União', 'orgao_controle', 'federal', NULL),
  ('JFRJ', 'Justiça Federal do Rio de Janeiro', 'orgao_controle', 'federal', NULL),
  ('TRF2', 'Tribunal Regional Federal da 2ª Região', 'orgao_controle', 'federal', '3304557'),
  ('IBAMA', 'Instituto Brasileiro do Meio Ambiente', 'outro', 'federal', NULL),
  ('ICMBio', 'Instituto Chico Mendes de Conservação da Biodiversidade', 'outro', 'federal', NULL),
  ('ANATEL', 'Agência Nacional de Telecomunicações', 'outro', 'federal', NULL),
  ('ANEEL', 'Agência Nacional de Energia Elétrica', 'outro', 'federal', NULL),
  ('ANS', 'Agência Nacional de Saúde Suplementar', 'outro', 'federal', '3304557'),
  ('ANTT', 'Agência Nacional de Transportes Terrestres', 'outro', 'federal', NULL),
  ('ANVISA', 'Agência Nacional de Vigilância Sanitária', 'outro', 'federal', NULL),
  ('Ministério da Saúde', 'Ministério da Saúde', 'outro', 'federal', NULL),
  ('MEC', 'Ministério da Educação', 'outro', 'federal', NULL),
  ('MDS', 'Ministério do Desenvolvimento e Assistência Social', 'outro', 'federal', NULL),
  ('MCidades', 'Ministério das Cidades', 'outro', 'federal', NULL),
  ('DNIT', 'Departamento Nacional de Infraestrutura de Transportes', 'transporte', 'federal', NULL),
  ('UFRJ', 'Universidade Federal do Rio de Janeiro', 'outro', 'federal', '3304557'),
  ('UFF', 'Universidade Federal Fluminense', 'outro', 'federal', '3303302'),
  ('UFRRJ', 'Universidade Federal Rural do Rio de Janeiro', 'outro', 'federal', '3305554'),
  ('IFRJ', 'Instituto Federal do Rio de Janeiro', 'outro', 'federal', NULL),
  ('CEFET-RJ', 'Centro Federal de Educação Tecnológica Celso Suckow da Fonseca', 'outro', 'federal', '3304557'),
  ('Colégio Pedro II', 'Colégio Pedro II', 'outro', 'federal', '3304557'),
  ('Marinha', 'Marinha do Brasil', 'outro', 'federal', NULL),
  ('Exército', 'Exército Brasileiro', 'outro', 'federal', NULL),
  ('Águas do Rio', 'Águas do Rio', 'concessionaria', 'concessionaria', NULL),
  ('Light', 'Light Serviços de Eletricidade', 'concessionaria', 'concessionaria', NULL),
  ('Enel', 'Enel Distribuição Rio', 'concessionaria', 'concessionaria', NULL),
  ('Naturgy', 'Naturgy (gás natural)', 'concessionaria', 'concessionaria', NULL),
  ('SuperVia', 'SuperVia (trens urbanos)', 'transporte', 'concessionaria', NULL),
  ('MetrôRio', 'MetrôRio', 'transporte', 'concessionaria', '3304557'),
  ('Barcas', 'CCR Barcas', 'transporte', 'concessionaria', NULL),
  ('Ecoponte', 'Ecoponte (Ponte Rio-Niterói)', 'transporte', 'concessionaria', NULL),
  ('Lamsa', 'Linha Amarela (Lamsa)', 'transporte', 'concessionaria', '3304557'),
  ('ViaRio', 'ViaRio (Transolímpica)', 'transporte', 'concessionaria', '3304557'),
  ('CCR RioSP', 'CCR RioSP (Via Dutra)', 'transporte', 'concessionaria', NULL),
  ('Autopista Fluminense', 'Autopista Fluminense (BR-101)', 'transporte', 'concessionaria', NULL),
  ('ViaLagos', 'CCR ViaLagos (RJ-124)', 'transporte', 'concessionaria', NULL),
  ('Rio Ônibus', 'Rio Ônibus (consórcios de ônibus)', 'transporte', 'concessionaria', '3304557'),
  ('Oi', 'Oi (telefonia)', 'concessionaria', 'concessionaria', NULL),
  ('Vivo', 'Vivo (telefonia)', 'concessionaria', 'concessionaria', NULL),
  ('Claro', 'Claro (telefonia)', 'concessionaria', 'concessionaria', NULL),
  ('TIM', 'TIM (telefonia)', 'concessionaria', 'concessionaria', NULL)
ON CONFLICT (nome) DO NOTHING;

REVOKE ALL ON core.orgao_rj FROM PUBLIC;
GRANT SELECT ON core.orgao_rj TO app_api;

ALTER TABLE atendimento.demanda ADD COLUMN orgao_rj_id uuid REFERENCES core.orgao_rj (id);
CREATE INDEX demanda_orgao_rj_idx ON atendimento.demanda (orgao_rj_id) WHERE orgao_rj_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- registrar_contato com endereço cifrado e termos do nome (a assinatura antiga sai)
-- ---------------------------------------------------------------------------------------------
DROP FUNCTION atendimento.registrar_contato(uuid, uuid, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea);

CREATE FUNCTION atendimento.registrar_contato(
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
  v_termos bytea[];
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

  v_termos := coalesce(p_termos, '{}'::bytea[]);
  IF cardinality(v_termos) > 24
     OR EXISTS (SELECT 1 FROM unnest(v_termos) t WHERE t IS NULL OR octet_length(t) <> 32) THEN
    RAISE EXCEPTION 'Termos de busca inválidos' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO atendimento.contato (
    id, demanda_id, nome_cifrado, telefone_cifrado, email_cifrado,
    telefone_idx, email_idx, chave_versao, indice_versao, dek_cifrada,
    logradouro_cifrado, complemento_cifrado, cep_cifrado
  ) VALUES (
    p_id, p_demanda_id, p_nome_cifrado, p_telefone_cifrado, p_email_cifrado,
    p_telefone_idx, p_email_idx, p_chave_versao, p_indice_versao, p_dek_cifrada,
    p_logradouro_cifrado, p_complemento_cifrado, p_cep_cifrado
  );

  INSERT INTO atendimento.contato_termo_idx (demanda_id, termo_idx)
  SELECT DISTINCT p_demanda_id, t FROM unnest(v_termos) t;

  PERFORM auditoria.registrar(
    'contato.registrar',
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

-- Busca por nome: a demanda precisa ter TODOS os termos pedidos (interseção). Devolve só demanda_id e audita campo e total.
CREATE FUNCTION atendimento.buscar_demandas_por_termos(p_termos bytea[])
RETURNS TABLE (demanda_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_termos bytea[];
  v_ids uuid[];
BEGIN
  IF app.usuario_atual() IS NULL THEN
    RAISE EXCEPTION 'Busca por contato exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('atendimento')) THEN
    RAISE EXCEPTION 'Sem permissão para buscar demandas por contato' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT coalesce(array_agg(DISTINCT t), '{}'::bytea[]) INTO v_termos FROM unnest(coalesce(p_termos, '{}'::bytea[])) t;
  IF cardinality(v_termos) NOT BETWEEN 1 AND 8
     OR EXISTS (SELECT 1 FROM unnest(v_termos) t WHERE t IS NULL OR octet_length(t) <> 32) THEN
    RAISE EXCEPTION 'Termos de busca inválidos' USING ERRCODE = 'check_violation';
  END IF;

  SELECT coalesce(array_agg(s.demanda_id ORDER BY s.criada_em DESC, s.demanda_id DESC), '{}'::uuid[]) INTO v_ids
    FROM (
      SELECT x.demanda_id, d.criada_em
        FROM atendimento.contato_termo_idx x
        JOIN atendimento.demanda d ON d.id = x.demanda_id
       WHERE x.termo_idx = ANY (v_termos)
       GROUP BY x.demanda_id, d.criada_em
      HAVING count(*) = cardinality(v_termos)
       ORDER BY d.criada_em DESC, x.demanda_id DESC
       LIMIT 50
    ) s;

  PERFORM auditoria.registrar(
    'atendimento.busca_contato',
    'atendimento.contato',
    NULL,
    jsonb_build_object('campo', 'nome', 'total', coalesce(array_length(v_ids, 1), 0))
  );
  RETURN QUERY SELECT unnest(v_ids);
END
$fn$;

-- ---------------------------------------------------------------------------------------------
-- 5. Ponte 1:1 com o Flow30
-- ---------------------------------------------------------------------------------------------
CREATE UNIQUE INDEX tarefa_demanda_unica_idx ON mesa.tarefa (demanda_id) WHERE demanda_id IS NOT NULL;

-- Ordem estável da linha do tempo (do mais recente ao mais antigo), mesmo com eventos na mesma transação.
ALTER TABLE atendimento.andamento ADD COLUMN seq bigint GENERATED ALWAYS AS IDENTITY;
CREATE INDEX andamento_demanda_seq_idx ON atendimento.andamento (demanda_id, seq DESC);

ALTER TABLE atendimento.andamento DROP CONSTRAINT andamento_tipo_check;
ALTER TABLE atendimento.andamento ADD CONSTRAINT andamento_tipo_check CHECK (tipo IN (
  'criada', 'triagem', 'encaminhada', 'nota_interna',
  'resposta_rascunho', 'resposta_revisao', 'resposta_devolvida',
  'resposta_aprovada', 'arquivada',
  'flow_movido', 'flow_reatribuido', 'flow_concluido', 'flow_vinculo'
));

DROP FUNCTION atendimento.encaminhar_para_mesa(uuid, uuid, text, text, text, date);

CREATE FUNCTION atendimento.encaminhar_para_mesa(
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
  IF NOT (app.tem_papel('chefia') OR app.pode_escrever_area(app.id_area('atendimento'))) THEN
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
  IF EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.demanda_id = p_demanda_id) THEN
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

-- Inclui áreas de apoio e pessoas envolvidas no card que a demanda já tem (nunca cria um segundo card).
CREATE FUNCTION atendimento.atualizar_vinculo_flow(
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
  IF NOT (app.tem_papel('chefia') OR app.pode_escrever_area(app.id_area('atendimento'))) THEN
    RAISE EXCEPTION 'Sem permissão para alterar o vínculo com o Flow30' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT t.id, t.area_id, t.confidencialidade INTO v_card, v_area, v_conf
    FROM mesa.tarefa t WHERE t.demanda_id = p_demanda_id FOR UPDATE;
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

-- Cards vinculados com o que a equipe precisa ver (sem contato do cidadão).
DROP FUNCTION atendimento.cards_vinculados(uuid);
CREATE FUNCTION atendimento.cards_vinculados(p_demanda_id uuid)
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
     OR NOT (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('atendimento')) THEN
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
   ORDER BY t.criado_em ASC, t.id ASC;
END
$fn$;

-- Pessoas que a equipe do atendimento pode escolher no encaminhamento (só id e nome; nada de contato).
CREATE FUNCTION atendimento.pessoas_para_encaminhar(p_area_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, nome text, pode_responsavel boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NULL
     OR NOT (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('atendimento')) THEN
    RAISE EXCEPTION 'Sem permissão para listar pessoas do encaminhamento' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT p.id, p.nome,
         (p_area_id IS NOT NULL AND mesa.pode_ser_responsavel(p.id, p_area_id)) AS pode_responsavel
    FROM core.pessoa p
   WHERE p.ativo
   ORDER BY p.nome, p.id;
END
$fn$;

-- ---------------------------------------------------------------------------------------------
-- 6. Sincronização Flow30 -> Disk30
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION atendimento._flow_sincronizar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid := app.usuario_atual();
  v_rotulo text;
  v_nome text;
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    v_rotulo := CASE NEW.status
      WHEN 'backlog' THEN 'Backlog'
      WHEN 'a_fazer' THEN 'A fazer'
      WHEN 'em_andamento' THEN 'Em andamento'
      WHEN 'aguardando_terceiro' THEN 'Aguardando terceiro'
      WHEN 'em_revisao' THEN 'Em revisão'
      WHEN 'concluido' THEN 'Concluído'
      ELSE 'Cancelado' END;
    INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id, card_id, nota)
    VALUES (NEW.demanda_id,
            CASE WHEN NEW.status = 'concluido' THEN 'flow_concluido' ELSE 'flow_movido' END,
            v_ator, NEW.id,
            CASE WHEN NEW.status = 'concluido' THEN 'Concluído no Flow30 — pronto para resposta final'
                 WHEN NEW.status = 'cancelado' THEN 'Cancelado no Flow30'
                 ELSE 'Movido no Flow30 para ' || v_rotulo END);
    -- Coerência do status público sem forçar 'respondida' (o portão da resposta aprovada continua valendo).
    IF NEW.status NOT IN ('backlog', 'cancelado') THEN
      UPDATE atendimento.demanda SET status_publico = 'encaminhada'
       WHERE id = NEW.demanda_id AND status_publico IN ('recebida', 'em_analise');
    END IF;
  END IF;

  IF NEW.area_id IS DISTINCT FROM OLD.area_id THEN
    SELECT a.nome INTO v_nome FROM core.area a WHERE a.id = NEW.area_id;
    INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id, card_id, nota)
    VALUES (NEW.demanda_id, 'flow_reatribuido', v_ator, NEW.id, 'Movido no Flow30 para a área ' || coalesce(v_nome, '—'));
  END IF;

  IF NEW.responsavel_id IS DISTINCT FROM OLD.responsavel_id THEN
    SELECT p.nome INTO v_nome FROM core.pessoa p WHERE p.id = NEW.responsavel_id;
    INSERT INTO atendimento.andamento (demanda_id, tipo, ator_id, card_id, nota)
    VALUES (NEW.demanda_id, 'flow_reatribuido', v_ator, NEW.id,
            CASE WHEN NEW.responsavel_id IS NULL THEN 'Reatribuído no Flow30: sem responsável'
                 ELSE 'Reatribuído no Flow30 para ' || coalesce(v_nome, '—') END);
  END IF;
  RETURN NULL;
END
$fn$;

CREATE TRIGGER trg_tarefa_sincronizar_disk
  AFTER UPDATE OF status, area_id, responsavel_id ON mesa.tarefa
  FOR EACH ROW
  WHEN (NEW.demanda_id IS NOT NULL
        AND (NEW.status IS DISTINCT FROM OLD.status
             OR NEW.area_id IS DISTINCT FROM OLD.area_id
             OR NEW.responsavel_id IS DISTINCT FROM OLD.responsavel_id))
  EXECUTE FUNCTION atendimento._flow_sincronizar();

-- ---------------------------------------------------------------------------------------------
-- Privilégios (mínimo)
-- ---------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION
  atendimento.ver_contato(uuid, text),
  atendimento.registrar_contato(uuid, uuid, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea, bytea, bytea, bytea, bytea[]),
  atendimento.buscar_demandas_por_termos(bytea[]),
  atendimento.encaminhar_para_mesa(uuid, uuid, text, text, text, date, uuid, uuid[], uuid[]),
  atendimento.atualizar_vinculo_flow(uuid, uuid[], uuid[]),
  atendimento.cards_vinculados(uuid),
  atendimento.pessoas_para_encaminhar(uuid),
  atendimento._flow_sincronizar()
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  atendimento.ver_contato(uuid, text),
  atendimento.registrar_contato(uuid, uuid, bytea, bytea, bytea, bytea, bytea, smallint, smallint, bytea, bytea, bytea, bytea, bytea[]),
  atendimento.buscar_demandas_por_termos(bytea[]),
  atendimento.encaminhar_para_mesa(uuid, uuid, text, text, text, date, uuid, uuid[], uuid[]),
  atendimento.atualizar_vinculo_flow(uuid, uuid[], uuid[]),
  atendimento.cards_vinculados(uuid),
  atendimento.pessoas_para_encaminhar(uuid)
  TO app_api;
