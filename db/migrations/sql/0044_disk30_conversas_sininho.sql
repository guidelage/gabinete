-- 0044 (PR #63): Sininho para @menção em nota interna e para atribuição de conversa do Disk30.
-- Mesmo padrão do `convite_agenda` (0041) e do `escala_atualizada` (0042): a notificação guarda SÓ o ponteiro
-- (`conversa_id`), nunca o texto da nota, o nome nem o telefone do cidadão. Quem recebe precisa ter acesso ao Disk30.

ALTER TABLE mesa.notificacao
  ADD COLUMN conversa_id uuid REFERENCES atendimento.conversa (id) ON DELETE CASCADE;
ALTER TABLE mesa.notificacao DROP CONSTRAINT notificacao_tipo_check;
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_tipo_check
  CHECK (tipo IN ('atribuicao', 'mencao', 'comentario', 'status', 'sla_atencao', 'sla_estourado',
                  'mensagem', 'mencao_mural', 'convite_agenda', 'escala_atualizada',
                  'mencao_conversa', 'conversa_atribuida'));
ALTER TABLE mesa.notificacao DROP CONSTRAINT notificacao_origem_coerente;
ALTER TABLE mesa.notificacao ADD CONSTRAINT notificacao_origem_coerente CHECK (
  CASE WHEN tipo IN ('mensagem', 'mencao_mural')
         THEN tarefa_id IS NULL AND mensagem_id IS NOT NULL AND autor_id IS NOT NULL AND comentario_id IS NULL
              AND compromisso_id IS NULL AND escala_regra_id IS NULL AND conversa_id IS NULL
       WHEN tipo = 'convite_agenda'
         THEN tarefa_id IS NULL AND mensagem_id IS NULL AND comentario_id IS NULL
              AND compromisso_id IS NOT NULL AND autor_id IS NOT NULL AND escala_regra_id IS NULL AND conversa_id IS NULL
       WHEN tipo = 'escala_atualizada'
         THEN tarefa_id IS NULL AND mensagem_id IS NULL AND comentario_id IS NULL
              AND compromisso_id IS NULL AND escala_regra_id IS NOT NULL AND autor_id IS NOT NULL AND conversa_id IS NULL
       WHEN tipo IN ('mencao_conversa', 'conversa_atribuida')
         THEN tarefa_id IS NULL AND mensagem_id IS NULL AND comentario_id IS NULL
              AND compromisso_id IS NULL AND escala_regra_id IS NULL AND conversa_id IS NOT NULL AND autor_id IS NOT NULL
       ELSE tarefa_id IS NOT NULL AND mensagem_id IS NULL AND compromisso_id IS NULL AND escala_regra_id IS NULL
            AND conversa_id IS NULL
  END);
CREATE INDEX notificacao_conversa_idx ON mesa.notificacao (conversa_id) WHERE conversa_id IS NOT NULL;
COMMENT ON COLUMN mesa.notificacao.conversa_id IS
  'Âncora da menção em nota interna ou da atribuição de conversa. Só o id: nunca texto, nome ou telefone gravados.';

-- A conversa que o usuário atual enxerga (as notificações dela só aparecem a quem ainda tem acesso ao Disk30).
CREATE FUNCTION atendimento.conversa_visivel_id(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT app.usuario_atual() IS NOT NULL
     AND (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.area_disk30())
     AND EXISTS (SELECT 1 FROM atendimento.conversa c WHERE c.id = p_id)
$fn$;
REVOKE ALL ON FUNCTION atendimento.conversa_visivel_id(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION atendimento.conversa_visivel_id(uuid) TO app_api;

DROP POLICY notificacao_ler ON mesa.notificacao;
CREATE POLICY notificacao_ler ON mesa.notificacao FOR SELECT TO app_api USING (
  usuario_id = app.usuario_atual()
  AND ((tarefa_id IS NOT NULL AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = notificacao.tarefa_id))
       OR (mensagem_id IS NOT NULL AND EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = notificacao.mensagem_id))
       OR (compromisso_id IS NOT NULL AND equipe.compromisso_visivel_id(compromisso_id))
       OR (escala_regra_id IS NOT NULL AND EXISTS (SELECT 1 FROM equipe.escala_regra e WHERE e.id = notificacao.escala_regra_id))
       OR (conversa_id IS NOT NULL AND atendimento.conversa_visivel_id(conversa_id))));
DROP POLICY notificacao_marcar_lida ON mesa.notificacao;
CREATE POLICY notificacao_marcar_lida ON mesa.notificacao FOR UPDATE TO app_api
  USING (usuario_id = app.usuario_atual()
         AND ((tarefa_id IS NOT NULL AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = notificacao.tarefa_id))
              OR (mensagem_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM equipe.mensagem m WHERE m.id = notificacao.mensagem_id))
              OR (compromisso_id IS NOT NULL AND equipe.compromisso_visivel_id(compromisso_id))
              OR (escala_regra_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM equipe.escala_regra e WHERE e.id = notificacao.escala_regra_id))
              OR (conversa_id IS NOT NULL AND atendimento.conversa_visivel_id(conversa_id))))
  WITH CHECK (usuario_id = app.usuario_atual());

-- Avisa quem foi marcado com @ numa nota interna. Só ponteiro. Ignora quem não tem Disk30 e a própria pessoa; devolve
-- os ids de quem foi avisado (a API mostra a quem o aviso chegou, sem texto).
CREATE FUNCTION atendimento.conversa_mencionar(p_id uuid, p_usuarios uuid[]) RETURNS uuid[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := atendimento._conversa_exigir_escrita(); v_u uuid; v_avisados uuid[] := '{}';
BEGIN
  IF p_usuarios IS NULL OR cardinality(p_usuarios) > 10 THEN
    RAISE EXCEPTION 'Menções inválidas' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_mencoes_invalidas';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM atendimento.conversa c WHERE c.id = p_id) THEN
    RAISE EXCEPTION 'Conversa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  FOR v_u IN SELECT DISTINCT x FROM unnest(p_usuarios) x WHERE x IS NOT NULL AND x <> v_ator LOOP
    IF atendimento._usuario_no_disk30(v_u) THEN
      INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, conversa_id)
      VALUES (v_u, 'mencao_conversa', NULL, v_ator, p_id);
      PERFORM mesa.notificacao_podar(v_u);
      v_avisados := v_avisados || v_u;
    END IF;
  END LOOP;
  PERFORM auditoria.registrar('conversa.mencionar', 'atendimento.conversa', p_id::text,
    jsonb_build_object('avisados', cardinality(v_avisados)));
  RETURN v_avisados;
END
$fn$;
REVOKE ALL ON FUNCTION atendimento.conversa_mencionar(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION atendimento.conversa_mencionar(uuid, uuid[]) TO app_api;

-- Atribuir agora também avisa quem recebeu a conversa (se não foi a própria pessoa que assumiu).
CREATE OR REPLACE FUNCTION atendimento.conversa_atribuir(p_id uuid, p_responsavel uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_antes uuid; v_ator uuid := atendimento._conversa_exigir_escrita();
BEGIN
  SELECT c.responsavel_id INTO v_antes FROM atendimento.conversa c WHERE c.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_responsavel IS NOT NULL AND NOT atendimento._usuario_no_disk30(p_responsavel) THEN
    RAISE EXCEPTION 'Responsável sem acesso ao Disk30' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_responsavel_invalido';
  END IF;
  UPDATE atendimento.conversa c
     SET responsavel_id = p_responsavel, atualizado_em = now(),
         status = CASE WHEN p_responsavel IS NOT NULL AND c.status = 'aberta' THEN 'em_atendimento'
                       WHEN p_responsavel IS NULL AND c.status = 'em_atendimento' THEN 'aberta'
                       ELSE c.status END
   WHERE c.id = p_id;
  IF p_responsavel IS NOT NULL AND p_responsavel <> v_ator AND p_responsavel IS DISTINCT FROM v_antes THEN
    INSERT INTO mesa.notificacao (usuario_id, tipo, tarefa_id, autor_id, conversa_id)
    VALUES (p_responsavel, 'conversa_atribuida', NULL, v_ator, p_id);
    PERFORM mesa.notificacao_podar(p_responsavel);
  END IF;
  PERFORM auditoria.registrar('conversa.atribuir', 'atendimento.conversa', p_id::text,
    jsonb_build_object('de', v_antes, 'para', p_responsavel));
END
$fn$;

-- Leitura SEM efeito colateral na conversa (não zera as não lidas) para as ações da API que precisam do contato ou do
-- vínculo: enviar a resposta pelo provedor, ler com IA, transcrever e abrir protocolo. Audita só o motivo.
CREATE FUNCTION atendimento.conversa_ler_para_acao(p_id uuid, p_motivo text)
RETURNS TABLE (
  o_id uuid, o_canal text, o_status text, o_nome_cifrado bytea, o_contato_cifrado bytea, o_dek_cifrada bytea,
  o_chave_versao integer, o_pessoa_id uuid, o_demanda_id uuid, o_protocolo text, o_responsavel_id uuid
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM atendimento._conversa_exigir_escrita();
  IF p_motivo IS NULL OR p_motivo NOT IN ('enviar', 'ia', 'transcrever', 'protocolo') THEN
    RAISE EXCEPTION 'Motivo inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_motivo_invalido';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM atendimento.conversa c WHERE c.id = p_id) THEN
    RAISE EXCEPTION 'Conversa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM auditoria.registrar('conversa.acao', 'atendimento.conversa', p_id::text, jsonb_build_object('motivo', p_motivo));
  RETURN QUERY
  SELECT c.id, c.canal, c.status, c.nome_contato_cifrado, c.contato_cifrado, c.dek_cifrada, c.chave_versao, c.pessoa_id,
         c.demanda_id, d.protocolo, c.responsavel_id
    FROM atendimento.conversa c LEFT JOIN atendimento.demanda d ON d.id = c.demanda_id
   WHERE c.id = p_id;
END
$fn$;
REVOKE ALL ON FUNCTION atendimento.conversa_ler_para_acao(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION atendimento.conversa_ler_para_acao(uuid, text) TO app_api;

-- A API extrai os @handles do texto da nota; quem resolve handle -> pessoa é o banco (a pessoa do Disk30 não lê o perfil
-- dos outros direto). Mesmas regras de `conversa_mencionar`. Devolve os avisados.
CREATE FUNCTION atendimento.conversa_mencionar_handles(p_id uuid, p_handles text[]) RETURNS uuid[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_alvos uuid[];
BEGIN
  PERFORM atendimento._conversa_exigir_escrita();
  IF p_handles IS NULL OR cardinality(p_handles) > 10
     OR EXISTS (SELECT 1 FROM unnest(p_handles) h WHERE h IS NULL OR h !~ '^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$') THEN
    RAISE EXCEPTION 'Menções inválidas' USING ERRCODE = 'check_violation', CONSTRAINT = 'conversa_mencoes_invalidas';
  END IF;
  SELECT coalesce(array_agg(p.usuario_id ORDER BY p.usuario_id), '{}') INTO v_alvos
    FROM core.perfil p WHERE p.handle = ANY (p_handles);
  RETURN atendimento.conversa_mencionar(p_id, v_alvos);
END
$fn$;
REVOKE ALL ON FUNCTION atendimento.conversa_mencionar_handles(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION atendimento.conversa_mencionar_handles(uuid, text[]) TO app_api;
