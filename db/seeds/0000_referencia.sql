-- Dados de referência da Mesa (idempotente). Rode como app_migrator (dono das tabelas).
-- Valores de SLA = propostas internas do documento da Onda 0, para calibrar depois de 4 semanas de uso.
-- Prazo legal ou regimental NÃO entra aqui: só no card, com citação (mesa.tarefa.prazo_externo_*).

INSERT INTO mesa.politica_sla (nome, primeira_acao_du, conclusao_du, observacao) VALUES
  ('atendimento_demanda',  2, 10, 'Protocolo na hora; 1º contato humano em 2 d.u.; encaminhamento em 10 d.u.'),
  ('legislativo_primeira_acao', 3, NULL, '1ª ação em 3 d.u.'),
  ('fiscalizacao_minuta',  NULL, 5, 'Minuta em 5 d.u. O prazo da resposta do órgão é prazo externo e vai no card, com fonte.'),
  ('comunicacao_imprensa', NULL, 0, 'Resposta à imprensa no mesmo dia útil.'),
  ('articulacao_confirmacao', NULL, 2, 'Confirmação em 2 d.u.'),
  ('administrativo_rotina', NULL, 5, 'Rotina em 5 d.u.'),
  ('chefia_decisao',       NULL, 2, 'Decisão ou aprovação de exceção em 2 d.u.')
ON CONFLICT (nome) DO NOTHING;

WITH t (area, nome, sla, exige_revisao) AS (VALUES
  ('atendimento',    'Demanda de cidadão',            'atendimento_demanda',       true),
  ('legislativo',    'Minuta',                        'legislativo_primeira_acao', true),
  ('legislativo',    'Emenda',                        'legislativo_primeira_acao', true),
  ('legislativo',    'Relatoria',                     'legislativo_primeira_acao', true),
  ('legislativo',    'Acompanhamento de tramitação',  'legislativo_primeira_acao', false),
  ('fiscalizacao',   'Pedido de informação',          'fiscalizacao_minuta',       true),
  ('fiscalizacao',   'Análise de ato',                'fiscalizacao_minuta',       false),
  ('comunicacao',    'Peça de conteúdo',              NULL,                        true),
  ('comunicacao',    'Resposta à imprensa',           'comunicacao_imprensa',      true),
  ('articulacao',    'Reunião',                       'articulacao_confirmacao',   false),
  ('articulacao',    'Articulação com ator',          'articulacao_confirmacao',   false),
  ('mobilizacao',    'Evento',                        NULL,                        false),
  ('mobilizacao',    'Ação territorial',              NULL,                        false),
  ('administrativo', 'Rotina',                        'administrativo_rotina',     false),
  ('chefia',         'Decisão',                       'chefia_decisao',            false),
  ('chefia',         'Aprovação de exceção',          'chefia_decisao',            false)
)
INSERT INTO mesa.tipo_demanda (area_id, nome, politica_sla_id, exige_revisao)
SELECT a.id, t.nome, s.id, t.exige_revisao
  FROM t
  JOIN core.area a ON a.codigo = t.area
  LEFT JOIN mesa.politica_sla s ON s.nome = t.sla
ON CONFLICT (area_id, nome) DO NOTHING;

-- Feriados NÃO são semeados aqui: entram por seed próprio, com a fonte legal citada (federal, estadual e municipal).
-- Até lá, core.eh_dia_util() trata só sábado e domingo como não úteis.
