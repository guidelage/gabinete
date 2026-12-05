-- 0023_fluxo_livre_kanban: Flow30, fluxo livre entre as colunas abertas do quadro (PR #41).
--
-- A máquina de estados deixa de ser um funil e passa a ser um quadro: o card anda para qualquer coluna aberta, para
-- frente ou para trás, sem passar por etapa intermediária. O que SAI do quadro continua com regra, porque é regra de
-- negócio e não burocracia de fluxo:
--
--   1. Colunas abertas: backlog, a_fazer, em_andamento, aguardando_terceiro e em_revisao. Todo par entre elas passa
--      (5 x 4 = 20 pares), mais "qualquer uma -> cancelado" (o motivo continua obrigatório: tarefa_cancelado_com_motivo).
--   2. Concluir continua só de em_andamento e em_revisao. As regras de mesa.tarefa_antes (0011) seguem valendo sem
--      mudança: tipo com `exige_revisao` só conclui vindo de em_revisao, e o checklist de pronto precisa estar completo.
--   3. concluido e cancelado continuam terminais (nenhum par sai deles). Reabrir é decisão de outro PR (coordenação,
--      motivo, auditoria própria e zerar concluido_em e sla_resultado).
--
-- O que NÃO muda, de propósito:
--   - Limite de WIP (mesa.tarefa_regras, 0007): reage a QUALQUER entrada em em_andamento, também a que vem dos pares novos.
--   - SLA (mesa.tarefa_sla e mesa.sla_recalcular, 0011): os dois tratam cada evento só por `de` e `para`. A pausa abre em
--     qualquer entrada em aguardando_terceiro e fecha em qualquer saída; a primeira ação é a primeira entrada em
--     em_andamento, de onde quer que venha. Os testes de paridade (gatilho x recálculo) andam também pelos pares novos.
--   - Quem pode mover (RLS), o lock otimista pela versão, a auditoria (`tarefa.mover`) e o evento do card: tudo no gatilho.
--
-- Idempotente: ON CONFLICT DO NOTHING (os 16 pares da 0001 e o backlog -> em_andamento da 0014 já existem).

INSERT INTO mesa.transicao_permitida (de, para)
SELECT a.status, b.status
  FROM unnest(ARRAY['backlog', 'a_fazer', 'em_andamento', 'aguardando_terceiro', 'em_revisao']) AS a (status)
  CROSS JOIN unnest(ARRAY['backlog', 'a_fazer', 'em_andamento', 'aguardando_terceiro', 'em_revisao']) AS b (status)
 WHERE a.status <> b.status
UNION ALL
SELECT a.status, 'cancelado'
  FROM unnest(ARRAY['backlog', 'a_fazer', 'em_andamento', 'aguardando_terceiro', 'em_revisao']) AS a (status)
ON CONFLICT (de, para) DO NOTHING;

-- Trava de sanidade: a migration aborta se o catálogo ficar fora do desenho (terminais com saída, ou conclusão que
-- não venha só de em_andamento e em_revisao).
DO $bloco$
BEGIN
  IF EXISTS (SELECT 1 FROM mesa.transicao_permitida WHERE de IN ('concluido', 'cancelado')) THEN
    RAISE EXCEPTION 'concluido e cancelado não podem ter transição de saída';
  END IF;
  IF EXISTS (SELECT 1 FROM mesa.transicao_permitida WHERE para = 'concluido' AND de NOT IN ('em_andamento', 'em_revisao')) THEN
    RAISE EXCEPTION 'só em_andamento e em_revisao concluem';
  END IF;
  IF (SELECT count(*) FROM mesa.transicao_permitida) <> 27 THEN
    RAISE EXCEPTION 'catálogo de transições fora do esperado (27 pares)';
  END IF;
END
$bloco$;
