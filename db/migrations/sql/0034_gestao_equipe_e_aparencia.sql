-- Migration 0034: aparência persistida (tema e paleta) e gestão da equipe pela chefia e pelo deputado.
--
-- A) APARÊNCIA. `core.perfil` (uma linha por pessoa, 0017/0024) ganha `tema_preferido` ('claro', 'escuro', 'sistema') e
--    `paleta_preferida` ('marinho', 'floresta', 'grafite', 'novo'); NULL = a pessoa ainda não escolheu (a tela usa o
--    padrão). Só a própria linha muda (RLS da 0017: `perfil_inserir` e `perfil_atualizar`) e o GRANT de coluna é do
--    app_api, nada além. Não é dado sensível, mas a auditoria segue o padrão do gatilho da 0017: só ids e os NOMES dos
--    campos que mudaram (`perfil.aparencia_alterar`).
--
-- B) GESTÃO DA EQUIPE. Funções `equipe.gestao_*` SECURITY DEFINER (search_path fixo), EXECUTE só para o app_api. A
--    decisão de quem pode é DO BANCO: cada função começa em `equipe.gestao_exigir()`, que recusa (42501, vira 403
--    auditado na API) quem não é `chefia` ou `deputado` ativo. As funções internas (`gestao_exigir`, `gestao_areas`,
--    `gestao_protegido`...) não têm GRANT. `core.usuario`, `core.membro_area` e `core.papel_global` seguem escritas só
--    pelo admin de identidade quando o acesso é direto: a gestão passa por estas funções (o dono das tabelas executa),
--    por isso a RLS e os GRANTs da 0001 não mudam.
--
--    Regras (todas dentro do banco, serializadas por pg_advisory_xact_lock(7011, 0)):
--    1. Quem concede papel global: SÓ o `deputado` cria, remove ou troca `deputado` e `chefia`. A chefia gerencia
--       membros por áreas (papel na área: coordenador, assessor, estagiário) e ativa/desativa pessoas comuns.
--    2. Quem a chefia não toca: pessoa com papel global ativo `deputado` ou `chefia` só é alterada (áreas, ativação) por
--       `deputado`. Exceção: a própria pessoa edita as próprias áreas (nunca o próprio papel global).
--    3. Área `chefia` (a área, não o papel): só o deputado concede ou retira (ela abre a escrita nos cards da chefia).
--    4. Intocáveis: pessoa com papel `auditor` ou `admin_identidade` (a gestão nem edita nem desativa; a lista a marca
--       `protegido`) e a conta de serviço da entrada automática (@sistema.invalid: não aparece, é 404).
--    5. Ninguém altera o PRÓPRIO papel global (`autoalteracao`) nem se desativa.
--    6. O gabinete nunca fica sem `chefia`/`deputado` ativo, e o último `chefia` ativo não é rebaixado
--       (`ultimo_chefe`). Desativar o último `chefia` ativo (ou o último `chefia`/`deputado` ativo) também é recusado.
--    7. Desativar derruba na hora todas as sessões abertas da pessoa (`core.sessao`, motivo `revogacao_em_massa`); a
--       validação de sessão (0004/0033) já recusa usuário desativado, isto fecha o que sobra no banco.
--    8. Criar NÃO cria identidade externa. O login (0006) acha a pessoa por `core.identidade_externa` (emissor, sub), NÃO
--       por e-mail, e o vínculo é um ato do admin de identidade (auditado pela 0008). Pessoa criada aqui existe, tem
--       perfil, handle e áreas, mas só entra depois de vinculada.
--
--    Auditoria: toda mutação chama auditoria.registrar() só com ids, papel e áreas (`equipe.gestao_criar`,
--    `equipe.gestao_editar`, `equipe.gestao_ativar`, `equipe.gestao_desativar`). Nunca nome nem e-mail. Os gatilhos
--    existentes de papel e de área (`papel.conceder`) e de perfil continuam gravando os seus eventos (só ids).
--
--    Erros com código fixo (a API os traduz; o texto do Postgres nunca sai):
--      42501 insufficient_privilege   -> 403 (não é da gestão, ou alvo/área/papel fora da alçada)
--      P0002 no_data_found            -> 404 (pessoa inexistente ou conta de serviço)
--      23514 check_violation + CONSTRAINT gestao_ultimo_chefe | gestao_autoalteracao | gestao_nome_invalido |
--            gestao_nome_reservado | gestao_email_invalido | gestao_papel_invalido | gestao_areas_invalidas |
--            gestao_area_invalida | perfil_handle_formato | perfil_handle_nao_reservado
--      23505 unique_violation + CONSTRAINT usuario_email_uq | perfil_handle_uq | perfil_handle_reservado

-- ---------------------------------------------------------------------------------------------------------------------
-- A) Aparência
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE core.perfil
  ADD COLUMN tema_preferido text,
  ADD COLUMN paleta_preferida text,
  ADD CONSTRAINT perfil_tema_valido CHECK (tema_preferido IS NULL OR tema_preferido IN ('claro', 'escuro', 'sistema')),
  ADD CONSTRAINT perfil_paleta_valida CHECK (
    paleta_preferida IS NULL OR paleta_preferida IN ('marinho', 'floresta', 'grafite', 'novo'));
COMMENT ON COLUMN core.perfil.tema_preferido IS 'Tema da interface escolhido pela pessoa. NULL = sem escolha (a tela usa o padrão).';
COMMENT ON COLUMN core.perfil.paleta_preferida IS 'Paleta da interface escolhida pela pessoa. NULL = sem escolha (a tela usa o padrão).';

GRANT INSERT (tema_preferido, paleta_preferida) ON core.perfil TO app_api;
GRANT UPDATE (tema_preferido, paleta_preferida) ON core.perfil TO app_api;

-- Mesmo gatilho da 0024, mais o evento da aparência (só ids e nomes de campo, nunca o valor).
CREATE OR REPLACE FUNCTION core.auditar_perfil() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_nome_antes text; v_chave_antes uuid; v_tema_antes text; v_paleta_antes text; v_campos text[] := '{}';
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_nome_antes := OLD.nome_exibicao;
    v_chave_antes := OLD.avatar_chave;
    v_tema_antes := OLD.tema_preferido;
    v_paleta_antes := OLD.paleta_preferida;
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

-- ---------------------------------------------------------------------------------------------------------------------
-- B) Gestão da equipe: auxiliares internos (sem GRANT)
-- ---------------------------------------------------------------------------------------------------------------------
-- Quem chama precisa ser `chefia` ou `deputado` ATIVO. Devolve o id de quem chama. O banco decide, não a API.
CREATE FUNCTION equipe.gestao_exigir() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_ator uuid := app.usuario_atual();
BEGIN
  IF v_ator IS NULL OR NOT (app.usuario_tem_papel(v_ator, 'chefia') OR app.usuario_tem_papel(v_ator, 'deputado')) THEN
    RAISE EXCEPTION 'A gestão da equipe é da chefia e do deputado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_ator;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.gestao_exigir() FROM PUBLIC;

-- A conta de serviço da entrada automática (0032) não é uma pessoa da equipe.
CREATE FUNCTION equipe.gestao_conta_de_servico(p_email text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT p_email LIKE '%@sistema.invalid' $fn$;
REVOKE ALL ON FUNCTION equipe.gestao_conta_de_servico(text) FROM PUBLIC;

-- auditor e admin_identidade são intocáveis pela gestão.
CREATE FUNCTION equipe.gestao_protegido(p_usuario uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM core.papel_global g
                  WHERE g.usuario_id = p_usuario AND g.ativo AND g.papel IN ('auditor', 'admin_identidade'))
$fn$;
REVOKE ALL ON FUNCTION equipe.gestao_protegido(uuid) FROM PUBLIC;

-- Pessoa com papel global ativo `deputado` ou `chefia` (a "chefia" da regra 2), mesmo que a pessoa esteja inativa.
CREATE FUNCTION equipe.gestao_eh_chefe(p_usuario uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM core.papel_global g
                  WHERE g.usuario_id = p_usuario AND g.ativo AND g.papel IN ('deputado', 'chefia'))
$fn$;
REVOKE ALL ON FUNCTION equipe.gestao_eh_chefe(uuid) FROM PUBLIC;

-- Quantas pessoas ATIVAS, além de p_excluido, têm papel ativo na lista (p_papeis).
CREATE FUNCTION equipe.gestao_outros_chefes(p_excluido uuid, p_papeis text[]) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT count(DISTINCT g.usuario_id)::integer
    FROM core.papel_global g JOIN core.usuario u ON u.id = g.usuario_id
   WHERE g.ativo AND u.ativo AND g.papel = ANY (p_papeis) AND g.usuario_id <> p_excluido
$fn$;
REVOKE ALL ON FUNCTION equipe.gestao_outros_chefes(uuid, text[]) FROM PUBLIC;

-- Valida e resolve a lista de áreas ([{"codigo": "...", "papel_na_area": "..."}]). NULL = nenhuma linha.
CREATE FUNCTION equipe.gestao_areas(p_areas jsonb)
RETURNS TABLE (o_area uuid, o_codigo text, o_papel text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_item jsonb; v_codigo text; v_papel text; v_area uuid; v_vistos text[] := '{}';
BEGIN
  IF p_areas IS NULL THEN
    RETURN;
  END IF;
  IF jsonb_typeof(p_areas) <> 'array' OR jsonb_array_length(p_areas) > 16 THEN
    RAISE EXCEPTION 'Lista de áreas inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_areas_invalidas';
  END IF;
  FOR v_item IN SELECT e.value FROM jsonb_array_elements(p_areas) AS e (value) LOOP
    IF jsonb_typeof(v_item) <> 'object' OR (v_item - 'codigo' - 'papel_na_area') <> '{}'::jsonb
       OR jsonb_typeof(v_item -> 'codigo') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_item -> 'papel_na_area') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'Área inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_areas_invalidas';
    END IF;
    v_codigo := v_item ->> 'codigo';
    v_papel := v_item ->> 'papel_na_area';
    IF v_papel NOT IN ('coordenador', 'assessor', 'estagiario') OR v_codigo = ANY (v_vistos) THEN
      RAISE EXCEPTION 'Área inválida' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_areas_invalidas';
    END IF;
    SELECT a.id INTO v_area FROM core.area a WHERE a.codigo = v_codigo AND a.ativa;
    IF v_area IS NULL THEN
      RAISE EXCEPTION 'Área inexistente' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_area_invalida';
    END IF;
    v_vistos := v_vistos || v_codigo;
    o_area := v_area; o_codigo := v_codigo; o_papel := v_papel;
    RETURN NEXT;
  END LOOP;
END
$fn$;
REVOKE ALL ON FUNCTION equipe.gestao_areas(jsonb) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------------------------------
-- B1) Listar (ativos e inativos)
-- ---------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION equipe.gestao_listar()
RETURNS TABLE (id uuid, nome text, email text, handle text, ativo boolean, criado_em timestamptz,
               desativado_em timestamptz, papeis text[], protegido boolean, areas jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM equipe.gestao_exigir();
  RETURN QUERY
  SELECT u.id, u.nome, u.email, p.handle, u.ativo, u.criado_em, u.desativado_em,
         ARRAY(SELECT g.papel FROM core.papel_global g
                WHERE g.usuario_id = u.id AND g.ativo AND g.papel IN ('deputado', 'chefia') ORDER BY g.papel),
         equipe.gestao_protegido(u.id),
         coalesce((SELECT jsonb_agg(jsonb_build_object('codigo', a.codigo, 'nome', a.nome,
                                                       'papel_na_area', m.papel_na_area, 'ativo', m.ativo)
                                    ORDER BY a.nome)
                     FROM core.membro_area m JOIN core.area a ON a.id = m.area_id
                    WHERE m.usuario_id = u.id), '[]'::jsonb)
    FROM core.usuario u
    LEFT JOIN core.perfil p ON p.usuario_id = u.id
   WHERE NOT equipe.gestao_conta_de_servico(u.email)
   ORDER BY u.ativo DESC, lower(u.nome), u.id;
END
$fn$;

-- ---------------------------------------------------------------------------------------------------------------------
-- B2) Criar
-- ---------------------------------------------------------------------------------------------------------------------
-- p_papel: NULL ou 'nenhum' (só áreas), 'chefia' ou 'deputado' (SÓ o deputado concede). p_handle NULL = automático.
CREATE FUNCTION equipe.gestao_criar(p_nome text, p_email text, p_handle text, p_papel text, p_areas jsonb)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid;
  v_deputado boolean;
  v_nome text;
  v_email text := lower(btrim(p_email));
  v_papel text := nullif(p_papel, 'nenhum');
  v_handle text := nullif(lower(btrim(p_handle)), '');
  v_id uuid;
  v_area record;
  v_areas jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(7011, 0);
  v_ator := equipe.gestao_exigir();
  v_deputado := app.usuario_tem_papel(v_ator, 'deputado');

  IF v_papel IS NOT NULL AND v_papel NOT IN ('chefia', 'deputado') THEN
    RAISE EXCEPTION 'Papel inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_papel_invalido';
  END IF;
  IF v_papel IS NOT NULL AND NOT v_deputado THEN
    RAISE EXCEPTION 'Só o deputado concede papel global' USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_nome := btrim(regexp_replace(coalesce(p_nome, ''), '\s+', ' ', 'g'));
  IF char_length(v_nome) NOT BETWEEN 2 AND 120 OR v_nome ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Nome inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_nome_invalido';
  END IF;
  IF core.nome_reservado(core.nome_canonico(v_nome)) THEN
    RAISE EXCEPTION 'Nome reservado' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_nome_reservado';
  END IF;
  IF v_email IS NULL OR char_length(v_email) > 254
     OR v_email !~ '^[a-z0-9._%+''-]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
     OR equipe.gestao_conta_de_servico(v_email) THEN
    RAISE EXCEPTION 'E-mail inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_email_invalido';
  END IF;

  -- Valida a lista toda ANTES de gravar; o deputado é quem concede a área "chefia".
  SELECT coalesce(jsonb_agg(jsonb_build_object('codigo', x.o_codigo, 'papel_na_area', x.o_papel)
                            ORDER BY x.o_codigo), '[]'::jsonb)
    INTO v_areas FROM equipe.gestao_areas(coalesce(p_areas, '[]'::jsonb)) x;
  IF NOT v_deputado AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_areas) e WHERE e ->> 'codigo' = 'chefia') THEN
    RAISE EXCEPTION 'Só o deputado concede a área chefia' USING ERRCODE = 'insufficient_privilege';
  END IF;

  INSERT INTO core.usuario (nome, email) VALUES (v_nome, v_email) RETURNING core.usuario.id INTO v_id;
  -- O perfil nasce com o handle automático (0024); o escolhido entra por UPDATE, com as regras de formato, reservados
  -- e unicidade do próprio banco.
  INSERT INTO core.perfil (usuario_id) VALUES (v_id);
  IF v_handle IS NOT NULL THEN
    UPDATE core.perfil SET handle = v_handle WHERE usuario_id = v_id;
  END IF;
  FOR v_area IN SELECT * FROM equipe.gestao_areas(coalesce(p_areas, '[]'::jsonb)) LOOP
    INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) VALUES (v_id, v_area.o_area, v_area.o_papel);
  END LOOP;
  IF v_papel IS NOT NULL THEN
    INSERT INTO core.papel_global (usuario_id, papel) VALUES (v_id, v_papel);
  END IF;

  PERFORM auditoria.registrar('equipe.gestao_criar', 'core.usuario', v_id::text,
    jsonb_build_object('usuario_id', v_id, 'papel_global', coalesce(v_papel, 'nenhum'), 'areas', v_areas));
  RETURN v_id;
END
$fn$;

-- ---------------------------------------------------------------------------------------------------------------------
-- B3) Editar papel global e áreas
-- ---------------------------------------------------------------------------------------------------------------------
-- p_papel_global: NULL = não mexe; 'nenhum', 'chefia' ou 'deputado' = o papel global passa a ser exatamente esse.
-- p_areas: NULL = não mexe; senão é o conjunto COMPLETO desejado (área que sai da lista fica inativa, sem apagar).
CREATE FUNCTION equipe.gestao_editar(p_id uuid, p_papel_global text, p_areas jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid;
  v_deputado boolean;
  v_alvo core.usuario%ROWTYPE;
  v_atual text[];
  v_desejado text[];
  v_mudou_papel boolean := false;
  v_mudou_areas boolean := false;
  v_papel text;
  v_area record;
  v_ids uuid[];
  v_chefia_area uuid := app.id_area('chefia');
  v_mexe_chefia boolean := false;
  v_lista jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(7011, 0);
  v_ator := equipe.gestao_exigir();
  v_deputado := app.usuario_tem_papel(v_ator, 'deputado');

  SELECT * INTO v_alvo FROM core.usuario u WHERE u.id = p_id FOR UPDATE;
  IF NOT FOUND OR equipe.gestao_conta_de_servico(v_alvo.email) THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF equipe.gestao_protegido(p_id) THEN
    RAISE EXCEPTION 'Esta conta é gerida só pela administração de identidade' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF equipe.gestao_eh_chefe(p_id) AND p_id <> v_ator AND NOT v_deputado THEN
    RAISE EXCEPTION 'Só o deputado altera chefia e deputado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_papel_global IS NOT NULL AND p_papel_global NOT IN ('nenhum', 'chefia', 'deputado') THEN
    RAISE EXCEPTION 'Papel inválido' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_papel_invalido';
  END IF;

  -- Papel global
  v_atual := ARRAY(SELECT g.papel FROM core.papel_global g
                    WHERE g.usuario_id = p_id AND g.ativo AND g.papel IN ('deputado', 'chefia') ORDER BY g.papel);
  IF p_papel_global IS NOT NULL THEN
    v_desejado := CASE WHEN p_papel_global = 'nenhum' THEN '{}'::text[] ELSE ARRAY[p_papel_global] END;
    v_mudou_papel := v_desejado IS DISTINCT FROM v_atual;
    IF v_mudou_papel THEN
      IF p_id = v_ator THEN
        RAISE EXCEPTION 'Ninguém altera o próprio papel global' USING ERRCODE = 'check_violation',
          CONSTRAINT = 'gestao_autoalteracao';
      END IF;
      IF NOT v_deputado THEN
        RAISE EXCEPTION 'Só o deputado concede papel global' USING ERRCODE = 'insufficient_privilege';
      END IF;
      -- O gabinete não fica sem chefia/deputado ativo, e o último chefia ativo não é rebaixado.
      IF v_alvo.ativo AND ('chefia' = ANY (v_atual)) AND NOT ('chefia' = ANY (v_desejado))
         AND equipe.gestao_outros_chefes(p_id, ARRAY['chefia']) = 0 THEN
        RAISE EXCEPTION 'Último chefia ativo' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_ultimo_chefe';
      END IF;
      IF equipe.gestao_outros_chefes(p_id, ARRAY['chefia', 'deputado']) = 0
         AND NOT (v_alvo.ativo AND cardinality(v_desejado) > 0) THEN
        RAISE EXCEPTION 'Último chefe ativo' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_ultimo_chefe';
      END IF;
      FOREACH v_papel IN ARRAY ARRAY['deputado', 'chefia'] LOOP
        IF v_papel = ANY (v_desejado) THEN
          INSERT INTO core.papel_global (usuario_id, papel) VALUES (p_id, v_papel)
          ON CONFLICT (usuario_id, papel) DO UPDATE SET ativo = true, desde = now() WHERE NOT core.papel_global.ativo;
        ELSE
          UPDATE core.papel_global g SET ativo = false WHERE g.usuario_id = p_id AND g.papel = v_papel AND g.ativo;
        END IF;
      END LOOP;
    END IF;
  END IF;

  -- Áreas
  IF p_areas IS NOT NULL THEN
    SELECT coalesce(array_agg(x.o_area), '{}'::uuid[]) INTO v_ids FROM equipe.gestao_areas(p_areas) x;
    -- A área "chefia" só muda pela mão do deputado (entrar, sair ou trocar o papel nela).
    v_mexe_chefia := EXISTS (
      SELECT 1 FROM equipe.gestao_areas(p_areas) x
       WHERE x.o_area = v_chefia_area
         AND NOT EXISTS (SELECT 1 FROM core.membro_area m
                          WHERE m.usuario_id = p_id AND m.area_id = x.o_area AND m.ativo AND m.papel_na_area = x.o_papel))
      OR EXISTS (SELECT 1 FROM core.membro_area m
                  WHERE m.usuario_id = p_id AND m.area_id = v_chefia_area AND m.ativo AND NOT (m.area_id = ANY (v_ids)));
    IF v_mexe_chefia AND NOT v_deputado THEN
      RAISE EXCEPTION 'Só o deputado concede a área chefia' USING ERRCODE = 'insufficient_privilege';
    END IF;
    FOR v_area IN SELECT * FROM equipe.gestao_areas(p_areas) LOOP
      INSERT INTO core.membro_area (usuario_id, area_id, papel_na_area) VALUES (p_id, v_area.o_area, v_area.o_papel)
      ON CONFLICT (usuario_id, area_id) DO UPDATE SET papel_na_area = EXCLUDED.papel_na_area, ativo = true
       WHERE (core.membro_area.papel_na_area, core.membro_area.ativo) IS DISTINCT FROM (EXCLUDED.papel_na_area, true);
    END LOOP;
    UPDATE core.membro_area m SET ativo = false
     WHERE m.usuario_id = p_id AND m.ativo AND NOT (m.area_id = ANY (v_ids));
    v_mudou_areas := true;
    SELECT coalesce(jsonb_agg(jsonb_build_object('codigo', x.o_codigo, 'papel_na_area', x.o_papel)
                              ORDER BY x.o_codigo), '[]'::jsonb) INTO v_lista FROM equipe.gestao_areas(p_areas) x;
  END IF;

  PERFORM auditoria.registrar('equipe.gestao_editar', 'core.usuario', p_id::text,
    jsonb_build_object('usuario_id', p_id,
                       'papel_global_de', to_jsonb(v_atual),
                       'papel_global_para', CASE WHEN p_papel_global IS NULL THEN NULL ELSE to_jsonb(v_desejado) END,
                       'papel_global_alterado', v_mudou_papel,
                       'areas', v_lista,
                       'areas_alteradas', v_mudou_areas));
END
$fn$;

-- ---------------------------------------------------------------------------------------------------------------------
-- B4) Ativar e desativar
-- ---------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION equipe.gestao_definir_ativo(p_id uuid, p_ativo boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_ator uuid;
  v_deputado boolean;
  v_alvo core.usuario%ROWTYPE;
  v_sessoes integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(7011, 0);
  v_ator := equipe.gestao_exigir();
  v_deputado := app.usuario_tem_papel(v_ator, 'deputado');
  IF p_ativo IS NULL THEN
    RAISE EXCEPTION 'Estado inválido' USING ERRCODE = 'null_value_not_allowed';
  END IF;

  SELECT * INTO v_alvo FROM core.usuario u WHERE u.id = p_id FOR UPDATE;
  IF NOT FOUND OR equipe.gestao_conta_de_servico(v_alvo.email) THEN
    RAISE EXCEPTION 'Pessoa não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_id = v_ator AND NOT p_ativo THEN
    RAISE EXCEPTION 'Ninguém se desativa' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_autoalteracao';
  END IF;
  IF equipe.gestao_protegido(p_id) THEN
    RAISE EXCEPTION 'Esta conta é gerida só pela administração de identidade' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF equipe.gestao_eh_chefe(p_id) AND p_id <> v_ator AND NOT v_deputado THEN
    RAISE EXCEPTION 'Só o deputado altera chefia e deputado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_ativo AND NOT v_alvo.ativo THEN
    UPDATE core.usuario SET ativo = true, desativado_em = NULL WHERE id = p_id;
    PERFORM auditoria.registrar('equipe.gestao_ativar', 'core.usuario', p_id::text,
      jsonb_build_object('usuario_id', p_id));
  ELSIF NOT p_ativo AND v_alvo.ativo THEN
    -- Desativar vale tanto quanto rebaixar: nem o último `chefia` ativo (como em gestao_editar) nem o último
    -- `chefia`/`deputado` ativo saem por aqui.
    IF (equipe.gestao_eh_chefe(p_id) AND equipe.gestao_outros_chefes(p_id, ARRAY['chefia', 'deputado']) = 0)
       OR (EXISTS (SELECT 1 FROM core.papel_global g WHERE g.usuario_id = p_id AND g.ativo AND g.papel = 'chefia')
           AND equipe.gestao_outros_chefes(p_id, ARRAY['chefia']) = 0) THEN
      RAISE EXCEPTION 'Último chefe ativo' USING ERRCODE = 'check_violation', CONSTRAINT = 'gestao_ultimo_chefe';
    END IF;
    UPDATE core.usuario SET ativo = false, desativado_em = now() WHERE id = p_id;
    UPDATE core.sessao s SET revogada_em = now(), motivo_revogacao = 'revogacao_em_massa'
     WHERE s.usuario_id = p_id AND s.revogada_em IS NULL;
    GET DIAGNOSTICS v_sessoes = ROW_COUNT;
    PERFORM auditoria.registrar('equipe.gestao_desativar', 'core.usuario', p_id::text,
      jsonb_build_object('usuario_id', p_id, 'sessoes_revogadas', v_sessoes));
  END IF;
  RETURN p_ativo;
END
$fn$;

REVOKE ALL ON FUNCTION equipe.gestao_listar(), equipe.gestao_criar(text, text, text, text, jsonb),
  equipe.gestao_editar(uuid, text, jsonb), equipe.gestao_definir_ativo(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION equipe.gestao_listar(), equipe.gestao_criar(text, text, text, text, jsonb),
  equipe.gestao_editar(uuid, text, jsonb), equipe.gestao_definir_ativo(uuid, boolean) TO app_api;
