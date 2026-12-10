"""Fixture da regra gabinete-crm-so-por-funcoes: TEM de ser acusada (3 achados), SQL direto nas tabelas do crm."""

LER = "SELECT id FROM crm.pessoa WHERE true"
JUNTAR = "SELECT 1 FROM mesa.tarefa t JOIN crm.pessoa_ficha f ON f.id = t.id"
GRAVAR = "UPDATE crm.pessoa SET situacao = 'arquivado'"
CERTO = "SELECT * FROM crm.listar_pessoas(NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'recente', 25, 0)"
