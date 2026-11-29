-- 0005_card_restrito: mesa.tarefa.confidencialidade passa a decidir quem lê e escreve o card (pendência I7 do modelo
-- de ameaças). Regra decidida em 29/11/2026 (o plano lista o campo, mas não dizia quem vê card restrito):
--
--   interno  : como antes. Chefia, deputado, quem é da área, o responsável e áreas com quem o card foi compartilhado.
--   restrito : chefia, deputado, o responsável, quem criou e coordenador ou assessor da área dona. Estagiário da área
--              não vê (a matriz do plano já restringe o estagiário: contato mascarado, não conclui).
--              Compartilhar NÃO abre card restrito para outra área, nem pela tabela de compartilhamento.
--
-- Escrever exige poder escrever na área (regra da 0001) E poder ver o card. Marcar um card como restrito exige poder
-- vê-lo restrito depois. As tabelas filhas acompanham o card:
--   * comentario e evento_tarefa já consultam mesa.tarefa sob a RLS de quem pergunta, então herdam a regra;
--   * compartilhamento consultava a área do card por função SECURITY DEFINER e precisa da regra nova explícita.

-- Quem vê um card restrito, com os dados do próprio card (sem consultar mesa.tarefa: evita recursão entre políticas).
CREATE FUNCTION app.pode_ver_card_restrito(p_area uuid, p_responsavel uuid, p_criado_por uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT app.tem_papel('chefia')
      OR app.tem_papel('deputado')
      OR (app.usuario_atual() IS NOT NULL AND app.usuario_atual() IN (p_responsavel, p_criado_por))
      OR EXISTS (SELECT 1
                   FROM core.membro_area m
                   JOIN core.usuario u ON u.id = m.usuario_id
                  WHERE m.usuario_id = app.usuario_atual() AND m.ativo AND u.ativo
                    AND m.area_id = p_area AND m.papel_na_area IN ('coordenador', 'assessor'))
$fn$;

-- Para o compartilhamento: o card é interno, ou o usuário pode vê-lo restrito. Lê o card como dono (sem recursão).
CREATE FUNCTION mesa.card_visivel_pela_confidencialidade(p_tarefa uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce(
    (SELECT t.confidencialidade = 'interno' OR app.pode_ver_card_restrito(t.area_id, t.responsavel_id, t.criado_por)
       FROM mesa.tarefa t WHERE t.id = p_tarefa),
    false)
$fn$;

REVOKE ALL ON FUNCTION app.pode_ver_card_restrito(uuid, uuid, uuid), mesa.card_visivel_pela_confidencialidade(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.pode_ver_card_restrito(uuid, uuid, uuid), mesa.card_visivel_pela_confidencialidade(uuid)
  TO app_api;

-- mesa.tarefa ---------------------------------------------------------------------------------
DROP POLICY tarefa_ler ON mesa.tarefa;
CREATE POLICY tarefa_ler ON mesa.tarefa FOR SELECT TO app_api USING (
  (confidencialidade = 'interno' AND (
     app.tem_papel('chefia') OR app.tem_papel('deputado')
     OR area_id = ANY (app.minhas_areas())
     OR responsavel_id = app.usuario_atual()
     OR EXISTS (SELECT 1 FROM mesa.compartilhamento c
                 WHERE c.tarefa_id = tarefa.id AND c.area_id = ANY (app.minhas_areas()))))
  OR (confidencialidade = 'restrito' AND app.pode_ver_card_restrito(area_id, responsavel_id, criado_por)));

DROP POLICY tarefa_inserir ON mesa.tarefa;
CREATE POLICY tarefa_inserir ON mesa.tarefa FOR INSERT TO app_api WITH CHECK (
  app.pode_escrever_area(area_id) AND criado_por = app.usuario_atual()
  AND (confidencialidade = 'interno' OR app.pode_ver_card_restrito(area_id, responsavel_id, criado_por)));

DROP POLICY tarefa_escrever ON mesa.tarefa;
CREATE POLICY tarefa_escrever ON mesa.tarefa FOR UPDATE TO app_api
  USING (app.pode_escrever_area(area_id)
         AND (confidencialidade = 'interno' OR app.pode_ver_card_restrito(area_id, responsavel_id, criado_por)))
  WITH CHECK (app.pode_escrever_area(area_id)
              AND (status <> 'concluido' OR app.pode_concluir_area(area_id))
              AND (confidencialidade = 'interno' OR app.pode_ver_card_restrito(area_id, responsavel_id, criado_por)));

-- mesa.compartilhamento ------------------------------------------------------------------------
DROP POLICY compartilhamento_ler ON mesa.compartilhamento;
CREATE POLICY compartilhamento_ler ON mesa.compartilhamento FOR SELECT TO app_api USING (
  (area_id = ANY (app.minhas_areas())
   OR mesa.area_da_tarefa(tarefa_id) = ANY (app.minhas_areas())
   OR app.tem_papel('chefia') OR app.tem_papel('deputado'))
  AND mesa.card_visivel_pela_confidencialidade(tarefa_id));

-- Compartilhar só card interno (o restrito não sai da área dona).
DROP POLICY compartilhamento_inserir ON mesa.compartilhamento;
CREATE POLICY compartilhamento_inserir ON mesa.compartilhamento FOR INSERT TO app_api WITH CHECK (
  compartilhado_por = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t
               WHERE t.id = compartilhamento.tarefa_id AND t.confidencialidade = 'interno'
                 AND app.pode_escrever_area(t.area_id)));
