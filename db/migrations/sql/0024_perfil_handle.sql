-- 0024_perfil_handle: o @handle único de cada pessoa (menção por handle; ADR 0007 e ADR 0008).
--
-- `core.usuario` NÃO muda (regra E3 do STRIDE): o handle vive em `core.perfil`, a mesma tabela do nome de exibição.
--   - `handle`: 3 a 30 caracteres, só a-z, 0-9, ponto, hífen e sublinhado; começa e termina em letra ou dígito; dois
--     separadores nunca ficam juntos (sem "..", ".-", "-.", "--", "__" nem qualquer par). Único sem diferença de
--     caixa (índice sobre lower(handle)); a API já normaliza para minúsculas, e o CHECK recusa maiúscula;
--   - reservados: nomes que fariam a pessoa passar por papel, serviço ou pelo próprio produto, e as palavras de
--     convocação em massa (`todos`, `equipe`, `all`, `here`...), para um @handle nunca virar @todos;
--   - nascimento: toda pessoa recebe um handle automático (`nome.sobrenome`, sem acento, com sufixo numérico em caso de
--     colisão), na criação da linha de `core.perfil` e, uma vez só, no backfill desta migration. A pessoa pode trocar;
--   - `handle_versao`: sobe a cada troca (gatilho); é o que a auditoria leva no lugar do handle;
--   - histórico (`core.perfil_handle_historico`): cada handle ABANDONADO fica registrado. Dele saem as duas regras de
--     abuso, ambas impostas pelo gatilho `perfil_antes` (que passa a ser SECURITY DEFINER, para ler o histórico sem
--     dar acesso direto a ele): no máximo 3 trocas por pessoa em 30 dias, e o handle antigo fica RESERVADO por 30 dias
--     para quem o largou (ninguém o assume e passa a receber as menções de outra pessoa). A própria pessoa pode voltar
--     a ele. O app_api não tem nenhum privilégio na tabela de histórico.
--
-- Auditoria (`perfil.handle_alterar`): só ids e a versão (nunca o handle). A atribuição automática não é auditada.

-- Reservados -------------------------------------------------------------------------------------------------------
CREATE FUNCTION core.handle_reservado(p_handle text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT lower(p_handle) IN ('chefia', 'admin', 'administrador', 'administradora', 'administracao', 'sistema',
                             'servico', 'auditoria', 'auditor', 'auditora', 'suporte', 'seguranca', 'gabinete',
                             'deputado', 'deputada', 'anonimo', 'ninguem', 'root', 'base30', 'flow30',
                             'todos', 'equipe', 'all', 'here', 'everyone', 'channel')
$fn$;
REVOKE ALL ON FUNCTION core.handle_reservado(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.handle_reservado(text) TO app_api;

-- Base de um handle a partir do nome institucional: nome.sobrenome, sem acento, só [a-z0-9.] ----------------------
CREATE FUNCTION core.handle_base(p_nome text) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v text;
  partes text[];
  b text;
BEGIN
  v := lower(regexp_replace(normalize(p_nome, NFKD), '[̀-ͯ]', '', 'g') COLLATE "pg_c_utf8");
  v := btrim(regexp_replace(v, '[^a-z0-9]+', ' ', 'g'));
  IF v = '' THEN
    b := 'pessoa';
  ELSE
    partes := string_to_array(v, ' ');
    b := CASE WHEN array_length(partes, 1) = 1 THEN partes[1]
              ELSE partes[1] || '.' || partes[array_upper(partes, 1)] END;
  END IF;
  IF char_length(b) < 3 THEN
    b := b || '.pessoa';
  END IF;
  b := left(b, 24);
  b := regexp_replace(b, '[._-]+$', '');
  RETURN b;
END
$fn$;
REVOKE ALL ON FUNCTION core.handle_base(text) FROM PUBLIC;

-- Histórico dos handles abandonados --------------------------------------------------------------------------------
CREATE TABLE core.perfil_handle_historico (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  usuario_id uuid NOT NULL REFERENCES core.usuario (id),
  -- O handle que a pessoa largou (já no formato válido).
  handle     text NOT NULL,
  trocado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX perfil_handle_historico_usuario_idx ON core.perfil_handle_historico (usuario_id, trocado_em DESC);
CREATE INDEX perfil_handle_historico_handle_idx ON core.perfil_handle_historico (lower(handle), trocado_em DESC);
ALTER TABLE core.perfil_handle_historico ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core.perfil_handle_historico FROM PUBLIC;
COMMENT ON TABLE core.perfil_handle_historico IS
  'Handles abandonados (limite de 3 trocas em 30 dias e reserva de 30 dias). Só o gatilho core.perfil_antes lê e grava; nenhum papel de aplicação tem privilégio aqui.';

-- Geração de um handle livre ---------------------------------------------------------------------------------------
-- Livre = não reservado, não usado por ninguém e não reservado por troca recente de OUTRA pessoa.
CREATE FUNCTION core.handle_gerar(p_usuario uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_base text;
  v_cand text;
  n integer := 0;
BEGIN
  SELECT core.handle_base(u.nome) INTO v_base FROM core.usuario u WHERE u.id = p_usuario;
  IF v_base IS NULL THEN
    v_base := 'pessoa';
  END IF;
  LOOP
    v_cand := CASE WHEN n = 0 THEN v_base
                   ELSE regexp_replace(left(v_base, 30 - char_length(n::text)), '[._-]+$', '') || n::text END;
    IF NOT core.handle_reservado(v_cand)
       AND NOT EXISTS (SELECT 1 FROM core.perfil f WHERE lower(f.handle) = v_cand AND f.usuario_id <> p_usuario)
       AND NOT EXISTS (SELECT 1 FROM core.perfil_handle_historico h
                        WHERE lower(h.handle) = v_cand AND h.usuario_id <> p_usuario
                          AND h.trocado_em > clock_timestamp() - interval '30 days')
    THEN
      RETURN v_cand;
    END IF;
    n := n + 1;
    IF n > 99999 THEN
      RAISE EXCEPTION 'Sem handle livre' USING ERRCODE = 'unique_violation', CONSTRAINT = 'perfil_handle_uq';
    END IF;
  END LOOP;
END
$fn$;
REVOKE ALL ON FUNCTION core.handle_gerar(uuid) FROM PUBLIC;

-- Coluna nova, gatilho de antes e backfill ------------------------------------------------------------------------
ALTER TABLE core.perfil
  ADD COLUMN handle text,
  ADD COLUMN handle_versao integer NOT NULL DEFAULT 1;

-- O mesmo gatilho da 0017 (canônico do nome, versão e teto da foto), agora também com o handle. SECURITY DEFINER: lê
-- o histórico e o nome institucional alheio sem dar acesso direto a eles ao app_api.
CREATE OR REPLACE FUNCTION core.perfil_antes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  NEW.nome_canonico := CASE WHEN NEW.nome_exibicao IS NULL THEN NULL ELSE core.nome_canonico(NEW.nome_exibicao) END;
  NEW.atualizado_em := clock_timestamp();

  -- Ninguém assume o nome institucional de OUTRA pessoa (o próprio vale). core.usuario não ganha gatilho nem coluna:
  -- o contrário (um admin criar usuário com o nome que alguém já usa) é ato do admin e fica fora desta regra.
  IF NEW.nome_canonico IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.nome_exibicao IS DISTINCT FROM OLD.nome_exibicao) THEN
    IF EXISTS (SELECT 1 FROM core.usuario u
                WHERE u.id <> NEW.usuario_id AND core.nome_canonico(u.nome) = NEW.nome_canonico) THEN
      RAISE EXCEPTION 'Esse nome já está em uso'
        USING ERRCODE = 'unique_violation', CONSTRAINT = 'perfil_nome_igual_a_institucional';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.avatar_versao := CASE WHEN NEW.avatar_chave IS NULL THEN 0 ELSE 1 END;
    NEW.avatar_trocas := CASE WHEN NEW.avatar_chave IS NULL THEN 0 ELSE 1 END;
    NEW.avatar_janela_inicio := CASE WHEN NEW.avatar_chave IS NULL THEN NULL ELSE clock_timestamp() END;
    NEW.criado_em := now();
    -- O handle nasce automático; o cliente não o escolhe na criação (a troca é um UPDATE, com as regras abaixo).
    NEW.handle := core.handle_gerar(NEW.usuario_id);
    NEW.handle_versao := 1;
  ELSE
    NEW.criado_em := OLD.criado_em;
    NEW.usuario_id := OLD.usuario_id;
    IF NEW.avatar_chave IS DISTINCT FROM OLD.avatar_chave THEN
      NEW.avatar_versao := OLD.avatar_versao + 1;
      IF NEW.avatar_chave IS NULL THEN
        -- Remover nunca é barrado pelo teto, e não conta.
        NEW.avatar_trocas := OLD.avatar_trocas;
        NEW.avatar_janela_inicio := OLD.avatar_janela_inicio;
      ELSIF OLD.avatar_janela_inicio IS NULL OR OLD.avatar_janela_inicio < clock_timestamp() - interval '60 minutes' THEN
        NEW.avatar_janela_inicio := clock_timestamp();
        NEW.avatar_trocas := 1;
      ELSIF OLD.avatar_trocas >= 10 THEN
        RAISE EXCEPTION 'Limite de 10 fotos novas por pessoa em 60 minutos'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'perfil_avatar_teto';
      ELSE
        NEW.avatar_janela_inicio := OLD.avatar_janela_inicio;
        NEW.avatar_trocas := OLD.avatar_trocas + 1;
      END IF;
    ELSE
      NEW.avatar_versao := OLD.avatar_versao;
      NEW.avatar_trocas := OLD.avatar_trocas;
      NEW.avatar_janela_inicio := OLD.avatar_janela_inicio;
    END IF;

    IF OLD.handle IS NULL THEN
      NULL;  -- primeira atribuição (o backfill desta migration): não é uma troca e não conta no limite
    ELSIF NEW.handle IS NULL THEN
      RAISE EXCEPTION 'O handle não pode ficar vazio' USING ERRCODE = 'not_null_violation', COLUMN = 'handle';
    ELSIF NEW.handle IS DISTINCT FROM OLD.handle THEN
      IF (SELECT count(*) FROM core.perfil_handle_historico h
           WHERE h.usuario_id = NEW.usuario_id AND h.trocado_em > clock_timestamp() - interval '30 days') >= 3 THEN
        RAISE EXCEPTION 'Limite de 3 trocas de handle em 30 dias'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'perfil_handle_limite';
      END IF;
      -- Handle largado por OUTRA pessoa há menos de 30 dias: reservado para ela (o próprio dono pode voltar).
      IF EXISTS (SELECT 1 FROM core.perfil_handle_historico h
                  WHERE lower(h.handle) = lower(NEW.handle) AND h.usuario_id <> NEW.usuario_id
                    AND h.trocado_em > clock_timestamp() - interval '30 days') THEN
        RAISE EXCEPTION 'Handle indisponível'
          USING ERRCODE = 'unique_violation', CONSTRAINT = 'perfil_handle_reservado';
      END IF;
      INSERT INTO core.perfil_handle_historico (usuario_id, handle) VALUES (NEW.usuario_id, OLD.handle);
      NEW.handle_versao := OLD.handle_versao + 1;
    ELSE
      NEW.handle_versao := OLD.handle_versao;
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION core.perfil_antes() FROM PUBLIC;

-- Backfill determinístico: ordem de criação do usuário (e id, no empate). Quem já tem linha em core.perfil recebe o
-- handle por UPDATE; quem não tem, por INSERT (o gatilho gera). Roda como dono, sem sessão de usuário.
DO $backfill$
DECLARE r record;
BEGIN
  FOR r IN SELECT u.id, EXISTS (SELECT 1 FROM core.perfil f WHERE f.usuario_id = u.id) AS tem
             FROM core.usuario u ORDER BY u.criado_em, u.id LOOP
    IF r.tem THEN
      UPDATE core.perfil SET handle = core.handle_gerar(r.id) WHERE usuario_id = r.id;
    ELSE
      INSERT INTO core.perfil (usuario_id) VALUES (r.id);
    END IF;
  END LOOP;
END
$backfill$;

ALTER TABLE core.perfil
  ALTER COLUMN handle SET NOT NULL,
  ADD CONSTRAINT perfil_handle_formato CHECK (
    handle ~ '^[a-z0-9]([a-z0-9._-]{1,28}[a-z0-9])?$'
    AND char_length(handle) BETWEEN 3 AND 30
    AND handle !~ '[._-]{2}'),
  ADD CONSTRAINT perfil_handle_nao_reservado CHECK (NOT core.handle_reservado(handle)),
  ADD CONSTRAINT perfil_handle_versao_valida CHECK (handle_versao >= 1);
CREATE UNIQUE INDEX perfil_handle_uq ON core.perfil (lower(handle));
COMMENT ON COLUMN core.perfil.handle IS
  'O @handle da pessoa (menções). Único sem caixa. Troca: máx. 3 em 30 dias, e o antigo fica reservado por 30 dias (core.perfil_handle_historico).';
COMMENT ON COLUMN core.perfil.handle_versao IS
  'Sobe a cada troca de handle (gatilho). É o que a auditoria leva no lugar do handle.';

-- A pessoa só altera o handle por UPDATE da própria linha (RLS da 0017). Ninguém o escolhe na criação.
GRANT UPDATE (handle) ON core.perfil TO app_api;

-- Auditoria: só ids e a versão -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION core.auditar_perfil() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_nome_antes text; v_chave_antes uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_nome_antes := OLD.nome_exibicao;
    v_chave_antes := OLD.avatar_chave;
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
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION core.auditar_perfil() FROM PUBLIC;

-- Onde a pessoa aparece: core.pessoa e mesa.mencionaveis ganham o handle (sem e-mail) -------------------------------
-- `handle` fica no fim da view (CREATE OR REPLACE só aceita coluna nova depois das antigas).
CREATE OR REPLACE VIEW core.pessoa WITH (security_invoker = true) AS
SELECT u.id,
       coalesce(p.nome_exibicao, u.nome) AS nome,
       u.nome AS nome_institucional,
       u.ativo,
       CASE WHEN p.avatar_chave IS NOT NULL THEN p.avatar_versao END AS avatar_versao,
       p.handle
  FROM core.usuario u
  LEFT JOIN core.perfil p ON p.usuario_id = u.id;
COMMENT ON VIEW core.pessoa IS
  'Nome como a pessoa quer ser vista, a versão da foto e o @handle (coalesce de core.perfil e core.usuario). Sem e-mail. Handle nulo = ainda sem linha em core.perfil (nunca entrou).';

DROP FUNCTION mesa.mencionaveis(uuid);
CREATE FUNCTION mesa.mencionaveis(p_tarefa uuid)
RETURNS TABLE (id uuid, nome text, avatar_versao integer, handle text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT p.id, p.nome, p.avatar_versao, p.handle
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
