-- SOMENTE DESENVOLVIMENTO E TESTE. Dados 100% sintéticos: domínio .invalid, nomes inventados.
-- Nunca rode em staging ou produção. Nenhum dado real entra antes do portão de segurança.
-- Não define bandeiras: o sistema não sugere bandeira do mandato. As bandeiras abaixo são rótulos neutros de teste.

INSERT INTO core.usuario (id, nome, email) VALUES
  ('00000000-0000-4000-8000-000000000001', 'Deputado Teste',        'deputado@exemplo.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'Chefia Teste',          'chefia@exemplo.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'Coordenadora Atend.',   'coord.atendimento@exemplo.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'Assessor Fiscalização', 'assessor.fiscalizacao@exemplo.invalid'),
  ('00000000-0000-4000-8000-000000000005', 'Estagiária Atend.',     'estagiaria.atendimento@exemplo.invalid'),
  ('00000000-0000-4000-8000-000000000006', 'Auditor Interno',       'auditor@exemplo.invalid'),
  ('00000000-0000-4000-8000-000000000007', 'Admin Identidade',      'admin.identidade@exemplo.invalid')
ON CONFLICT (id) DO NOTHING;

-- Vínculo com o Dex de DEV (infra/dex/config.dev.yaml). O `sub` do Dex não é o userID: é o protobuf
-- {user_id, connector_id = "local"} em base64url sem preenchimento. Só a chefia e o assessor têm conta no Dex.
INSERT INTO core.identidade_externa (usuario_id, emissor, sub) VALUES
  ('00000000-0000-4000-8000-000000000002', 'http://localhost:5556/dex', 'CgpkZXYtY2hlZmlhEgVsb2NhbA'),    -- dev-chefia
  ('00000000-0000-4000-8000-000000000004', 'http://localhost:5556/dex', 'CgxkZXYtYXNzZXNzb3ISBWxvY2Fs')  -- dev-assessor
ON CONFLICT DO NOTHING;

INSERT INTO core.papel_global (usuario_id, papel) VALUES
  ('00000000-0000-4000-8000-000000000001', 'deputado'),
  ('00000000-0000-4000-8000-000000000002', 'chefia'),
  ('00000000-0000-4000-8000-000000000006', 'auditor'),
  ('00000000-0000-4000-8000-000000000007', 'admin_identidade')
ON CONFLICT DO NOTHING;

INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area)
SELECT v.usuario_id::uuid, a.id, v.papel
  FROM (VALUES
    ('00000000-0000-4000-8000-000000000002', 'chefia',       'coordenador'),
    ('00000000-0000-4000-8000-000000000003', 'atendimento',  'coordenador'),
    ('00000000-0000-4000-8000-000000000004', 'fiscalizacao', 'assessor'),
    ('00000000-0000-4000-8000-000000000005', 'atendimento',  'estagiario')
  ) AS v (usuario_id, area, papel)
  JOIN core.area a ON a.codigo = v.area
ON CONFLICT DO NOTHING;

-- Organograma sintético (migration 0038): cargo funcional e a quem cada pessoa reporta. Rótulos, sem efeito em acesso.
-- (Só se a coluna já existe: os testes de migração aplicam esta seed antes da 0038.)
DO $organograma$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'core' AND table_name = 'usuario' AND column_name = 'titulo_cargo') THEN
    UPDATE core.usuario u SET titulo_cargo = v.titulo, gestor_id = v.gestor::uuid
      FROM (VALUES
        ('00000000-0000-4000-8000-000000000001', 'Deputado Estadual',          NULL),
        ('00000000-0000-4000-8000-000000000002', 'Chefe de Gabinete',          '00000000-0000-4000-8000-000000000001'),
        ('00000000-0000-4000-8000-000000000003', 'Coordenação de Mobilização', '00000000-0000-4000-8000-000000000002'),
        ('00000000-0000-4000-8000-000000000004', 'Assessoria de Fiscalização', '00000000-0000-4000-8000-000000000002'),
        ('00000000-0000-4000-8000-000000000005', 'Apoio em Mobilização',        '00000000-0000-4000-8000-000000000003'),
        ('00000000-0000-4000-8000-000000000006', 'Auditoria Interna',          NULL),
        ('00000000-0000-4000-8000-000000000007', 'Administração de Identidade', NULL)
      ) AS v (id, titulo, gestor)
     WHERE u.id = v.id::uuid AND u.titulo_cargo IS NULL;
  END IF;
END
$organograma$;

INSERT INTO gip.ciclo (id, ano, semestre, inicio, fim) VALUES
  ('00000000-0000-4000-8000-0000000000c1', 2027, 1, '2027-02-01', '2027-07-31')
ON CONFLICT (ano, semestre) DO NOTHING;

INSERT INTO gip.bandeira (id, ciclo_id, nome, ordem, aprovada_por, aprovada_em, criado_por) VALUES
  ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1', 'Bandeira de teste A', 1,
   '00000000-0000-4000-8000-000000000001', now(), '00000000-0000-4000-8000-000000000002'),
  ('00000000-0000-4000-8000-0000000000b2', '00000000-0000-4000-8000-0000000000c1', 'Bandeira de teste B', 2,
   '00000000-0000-4000-8000-000000000001', now(), '00000000-0000-4000-8000-000000000002')
ON CONFLICT DO NOTHING;
