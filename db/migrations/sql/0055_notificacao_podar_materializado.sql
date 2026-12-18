-- 0055: poda de notificação em lote determinística (mesmo defeito da 0020, corrigido na 0054; PR #86)
--
-- Problema. `mesa.notificacao_podar(uuid)` (0018) apagava de 25 em 25 com `DELETE ... WHERE n.id IN (SELECT ... LIMIT 25 FOR
-- UPDATE SKIP LOCKED)`. O planejador pode transformar esse IN num Nested Loop Semi Join com o subselect no lado interno: ele
-- é reexecutado a cada linha externa, e o LockRows pula as linhas que o próprio comando já apagou, então cada rescan devolve
-- OUTRAS 25 linhas e o comando passa do limite. Qual plano sai depende das estatísticas da tabela. A 0054 corrigiu a
-- `mesa.retencao_manter` e esqueceu esta, que é chamada a cada notificação gravada (e por isso é a mais quente).
--
-- Correção. Cada lote vira uma CTE `AS MATERIALIZED`: o subselect (com LIMIT e o lock) roda uma única vez, o resultado fica
-- fixo, e o DELETE só junta com ele. Assinatura e retorno não mudam, então é CREATE OR REPLACE: o `REVOKE FROM PUBLIC` da 0018
-- continua valendo e a matriz de privilégios não muda. Quem sai, em que ordem e o teto das 200 mais novas são os mesmos da 0018.

CREATE OR REPLACE FUNCTION mesa.notificacao_podar(p_usuario uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  -- Vencidas: lidas há mais de 30 dias, ou qualquer uma com mais de 90 dias.
  WITH alvo AS MATERIALIZED (
    SELECT x.id FROM mesa.notificacao x
     WHERE x.usuario_id = p_usuario
       AND (x.atualizada_em < now() - interval '90 days'
            OR (x.lida_em IS NOT NULL AND x.lida_em < now() - interval '30 days'))
     ORDER BY x.atualizada_em, x.id
     LIMIT 25
       FOR UPDATE SKIP LOCKED
  )
  DELETE FROM mesa.notificacao AS n
   USING alvo
   WHERE n.id = alvo.id;

  -- Teto de 200 por pessoa: o que passa das 200 mais novas (a lista das 200 é lida SEM lock; só as excedentes travam).
  WITH alvo AS MATERIALIZED (
    SELECT x.id FROM mesa.notificacao x
     WHERE x.id IN (SELECT y.id FROM mesa.notificacao y
                     WHERE y.usuario_id = p_usuario
                     ORDER BY y.atualizada_em DESC, y.id DESC
                     OFFSET 200)
     ORDER BY x.atualizada_em, x.id
     LIMIT 25
       FOR UPDATE SKIP LOCKED
  )
  DELETE FROM mesa.notificacao AS n
   USING alvo
   WHERE n.id = alvo.id;
END
$fn$;
