-- 0010_prioridade_urgente: quarto nível de prioridade do card, "urgente", acima de "alta" (pedido na revisão visual
-- da Mesa, PR #24). Só amplia a lista aceita: nenhum card existente muda, e o padrão continua "media".
-- O CHECK da 0001 não tinha nome explícito; o Postgres o chamou de tarefa_prioridade_check.

ALTER TABLE mesa.tarefa DROP CONSTRAINT tarefa_prioridade_check;
ALTER TABLE mesa.tarefa ADD CONSTRAINT tarefa_prioridade_valida
  CHECK (prioridade IN ('baixa', 'media', 'alta', 'urgente'));
