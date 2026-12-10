-- SOMENTE DESENVOLVIMENTO LOCAL (compose). Dados 100% sintéticos: domínio .invalid, nome inventado.
-- NÃO entra no banco dos testes (db/tests/conftest.py aplica só 0000, 0003, 0004 e 0001): os testes do worker contam os
-- destinatários de alerta, então uma pessoa a mais no seed de teste os quebraria. Opt-in: aplicar_seeds.py --dev-organograma.
-- Idempotente.

-- 1. Rótulos antigos do organograma sintético (a área atendimento virou "Mobilização" na 0038). Só troca o que ainda tem
--    o rótulo antigo; cargo escrito à mão por alguém não é tocado.
UPDATE core.usuario SET titulo_cargo = 'Coordenação de Mobilização' WHERE titulo_cargo = 'Coordenação de Atendimento';
UPDATE core.usuario SET titulo_cargo = 'Apoio em Mobilização'       WHERE titulo_cargo = 'Apoio em Atendimento';

-- 2. Segundo Chefe de Gabinete (N1), da Articulação Política, subordinado ao Deputado: o organograma mostra as duas
--    chefias lado a lado. Sem conta no Dex (não faz login), só existe para a árvore.
INSERT INTO core.usuario (id, nome, email, titulo_cargo, gestor_id) VALUES
  ('00000000-0000-4000-8000-0000000000e1', 'Chefe Articulação', 'chefe.articulacao@exemplo.invalid',
   'Chefe de Gabinete', '00000000-0000-4000-8000-000000000001')
ON CONFLICT (id) DO NOTHING;

INSERT INTO core.papel_global (usuario_id, papel) VALUES
  ('00000000-0000-4000-8000-0000000000e1', 'chefia')
ON CONFLICT DO NOTHING;

INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area)
SELECT '00000000-0000-4000-8000-0000000000e1'::uuid, a.id, 'coordenador'
  FROM core.area a WHERE a.codigo = 'articulacao'
ON CONFLICT DO NOTHING;
