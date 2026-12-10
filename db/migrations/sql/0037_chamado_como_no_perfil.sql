-- 0037_chamado_como_no_perfil: "Ser chamado como" (PR #58, ajuste fino).
--
-- `core.perfil.chamado_como`: como a pessoa prefere ser chamada (apelido ou nome de tratamento, ex.: "Mari"). Texto curto
-- e opcional, no mesmo alfabeto restrito do nome de exibição (ADR 0007: sem dígito, sem invisível, sem outro alfabeto),
-- de 2 a 30 caracteres, e nunca um nome reservado (ninguém se chama "Chefia" ou "Sistema"). Diferente do nome de
-- exibição, NÃO é único: duas pessoas podem se chamar "Mari" (a identificação precisa continua sendo o @handle, que é
-- único). Sem preenchimento, a tela cai para o nome de exibição e, sem ele, para o nome institucional.
--   - `core.pessoa` ganha `chamado_como` no fim da view (e nada mais muda: `nome` segue sendo o nome de exibição);
--   - `mesa.mencionaveis` e `atendimento.pessoas_para_encaminhar` devolvem `chamado_como`, para o autocomplete de "@"
--     mostrar e buscar por ele; mesmas regras de acesso de antes, sem e-mail;
--   - o GRANT de coluna é só da própria linha (RLS da 0017) e a auditoria `perfil.chamado_como_alterar` leva só ids e
--     a operação (definir ou limpar), nunca o texto.

ALTER TABLE core.perfil
  ADD COLUMN chamado_como text,
  ADD CONSTRAINT perfil_chamado_como_valido CHECK (
    chamado_como IS NULL OR (
      char_length(chamado_como) BETWEEN 2 AND 30
      AND chamado_como ~ '^[A-Za-zÀ-ÖØ-öø-\u017f]'
      AND chamado_como ~ '^[A-Za-zÀ-ÖØ-öø-\u017f .''\u2019-]+$'
      AND chamado_como = btrim(chamado_como)
      AND chamado_como !~ '  ')),
  ADD CONSTRAINT perfil_chamado_como_nao_reservado CHECK (
    chamado_como IS NULL OR NOT core.nome_reservado(core.nome_canonico(chamado_como)));
COMMENT ON COLUMN core.perfil.chamado_como IS
  'Como a pessoa quer ser chamada (saudação, menções e listas). Opcional, 2 a 30 letras, não único, nunca reservado.';

GRANT UPDATE (chamado_como) ON core.perfil TO app_api;

CREATE OR REPLACE FUNCTION core.auditar_perfil() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_nome_antes text; v_chave_antes uuid; v_tema_antes text; v_paleta_antes text; v_campos text[] := '{}';
  v_chamado_antes text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_nome_antes := OLD.nome_exibicao;
    v_chave_antes := OLD.avatar_chave;
    v_tema_antes := OLD.tema_preferido;
    v_paleta_antes := OLD.paleta_preferida;
    v_chamado_antes := OLD.chamado_como;
    IF NEW.handle IS DISTINCT FROM OLD.handle AND OLD.handle IS NOT NULL THEN
      PERFORM auditoria.registrar('perfil.handle_alterar', 'core.perfil', NEW.usuario_id::text,
        jsonb_build_object('usuario_id', NEW.usuario_id, 'versao', NEW.handle_versao));
    END IF;
  END IF;
  IF NEW.nome_exibicao IS DISTINCT FROM v_nome_antes THEN
    PERFORM auditoria.registrar('perfil.nome_alterar', 'core.perfil', NEW.usuario_id::text,
      jsonb_build_object('usuario_id', NEW.usuario_id,
                         'operacao', CASE WHEN NEW.nome_exibicao IS NULL THEN 'limpar' ELSE 'definir' END));
  END IF;
  IF NEW.chamado_como IS DISTINCT FROM v_chamado_antes THEN
    PERFORM auditoria.registrar('perfil.chamado_como_alterar', 'core.perfil', NEW.usuario_id::text,
      jsonb_build_object('usuario_id', NEW.usuario_id,
                         'operacao', CASE WHEN NEW.chamado_como IS NULL THEN 'limpar' ELSE 'definir' END));
  END IF;
  IF NEW.avatar_chave IS DISTINCT FROM v_chave_antes THEN
    PERFORM auditoria.registrar(
      CASE WHEN NEW.avatar_chave IS NULL THEN 'perfil.avatar_remover' ELSE 'perfil.avatar_trocar' END,
      'core.perfil', NEW.usuario_id::text,
      jsonb_build_object('usuario_id', NEW.usuario_id, 'versao', NEW.avatar_versao));
  END IF;
  IF NEW.tema_preferido IS DISTINCT FROM v_tema_antes THEN
    v_campos := array_append(v_campos, 'tema');
  END IF;
  IF NEW.paleta_preferida IS DISTINCT FROM v_paleta_antes THEN
    v_campos := array_append(v_campos, 'paleta');
  END IF;
  IF cardinality(v_campos) > 0 THEN
    PERFORM auditoria.registrar('perfil.aparencia_alterar', 'core.perfil', NEW.usuario_id::text,
      jsonb_build_object('usuario_id', NEW.usuario_id, 'campos', to_jsonb(v_campos)));
  END IF;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION core.auditar_perfil() FROM PUBLIC;

CREATE OR REPLACE VIEW core.pessoa WITH (security_invoker = true) AS
SELECT u.id,
       coalesce(p.nome_exibicao, u.nome) AS nome,
       u.nome AS nome_institucional,
       u.ativo,
       CASE WHEN p.avatar_chave IS NOT NULL THEN p.avatar_versao END AS avatar_versao,
       p.handle,
       p.chamado_como
  FROM core.usuario u
  LEFT JOIN core.perfil p ON p.usuario_id = u.id;
COMMENT ON VIEW core.pessoa IS
  'Nome como a pessoa quer ser vista, a versão da foto, o @handle e como ela quer ser chamada (coalesce de core.perfil e core.usuario). Sem e-mail. Handle nulo = ainda sem linha em core.perfil (nunca entrou).';

DROP FUNCTION mesa.mencionaveis(uuid);
CREATE FUNCTION mesa.mencionaveis(p_tarefa uuid)
RETURNS TABLE (id uuid, nome text, avatar_versao integer, handle text, chamado_como text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT p.id, p.nome, p.avatar_versao, p.handle, p.chamado_como
    FROM core.pessoa p
   WHERE mesa.usuario_ve_card(app.usuario_atual(), p_tarefa)
     AND p.ativo
     AND p.id <> app.usuario_atual()
     AND mesa.usuario_ve_card(p.id, p_tarefa)
   ORDER BY lower(p.nome), p.id
   LIMIT 200
$fn$;
REVOKE ALL ON FUNCTION mesa.mencionaveis(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mesa.mencionaveis(uuid) TO app_api;

DROP FUNCTION atendimento.pessoas_para_encaminhar(uuid);
CREATE FUNCTION atendimento.pessoas_para_encaminhar(p_area_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, nome text, pode_responsavel boolean, handle text, chamado_como text, avatar_versao integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF app.usuario_atual() IS NULL
     OR NOT (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('atendimento')) THEN
    RAISE EXCEPTION 'Sem permissão para listar pessoas do encaminhamento' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT p.id, p.nome,
         (p_area_id IS NOT NULL AND mesa.pode_ser_responsavel(p.id, p_area_id)) AS pode_responsavel,
         p.handle, p.chamado_como, p.avatar_versao
    FROM core.pessoa p
   WHERE p.ativo
   ORDER BY p.nome, p.id;
END
$fn$;
REVOKE ALL ON FUNCTION atendimento.pessoas_para_encaminhar(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION atendimento.pessoas_para_encaminhar(uuid) TO app_api;
