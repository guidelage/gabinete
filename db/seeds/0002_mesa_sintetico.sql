-- SOMENTE DESENVOLVIMENTO. Dados 100% sintéticos, aplicados por db/aplicar_seeds.py --sintetico depois do 0001.
-- Fica fora do banco dos testes de propósito: os testes de banco contam cards e montam cada cenário do zero.

-- Cards de rotina para a Mesa (API do PR #20 e telas do PR #21). Títulos neutros, sem dado de cidadão.
INSERT INTO mesa.tarefa (id, titulo, descricao, area_id, responsavel_id, origem, rotina_descricao, status,
                         prioridade, tamanho, criado_por)
SELECT v.id::uuid, v.titulo, v.descricao, a.id, v.responsavel::uuid, 'rotina', 'rotina sintética', v.status,
       v.prioridade, v.tamanho, v.criado_por::uuid
  FROM (VALUES
    ('00000000-0000-4000-8000-0000000000d1', 'Organizar a fila de atendimentos da semana', 'Card sintético.',
     'atendimento', '00000000-0000-4000-8000-000000000003', 'a_fazer', 'alta', 'M', '00000000-0000-4000-8000-000000000003'),
    ('00000000-0000-4000-8000-0000000000d2', 'Revisar modelo de resposta padrão', 'Card sintético.',
     'atendimento', NULL, 'backlog', 'media', 'P', '00000000-0000-4000-8000-000000000003'),
    ('00000000-0000-4000-8000-0000000000d3', 'Levantar atos publicados no mês', 'Card sintético.',
     'fiscalizacao', '00000000-0000-4000-8000-000000000004', 'a_fazer', 'media', 'G', '00000000-0000-4000-8000-000000000004'),
    ('00000000-0000-4000-8000-0000000000d4', 'Pauta da reunião de coordenação', 'Card sintético.',
     'chefia', '00000000-0000-4000-8000-000000000002', 'backlog', 'baixa', 'P', '00000000-0000-4000-8000-000000000002')
  ) AS v (id, titulo, descricao, area, responsavel, status, prioridade, tamanho, criado_por)
  JOIN core.area a ON a.codigo = v.area
ON CONFLICT (id) DO NOTHING;
