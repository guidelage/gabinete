-- 0001_base: esquemas core, gip, mesa, atendimento, auditoria, com RLS e cadeia de hash.
--
-- Como rodar: pelo Alembic (alembic -c db/alembic.ini upgrade head), como app_migrator.
-- app_migrator é o DONO dos objetos. Não é superusuário. Por isso o FORCE RLS vale para ele também,
-- e as funções SECURITY DEFINER que precisam ler tabelas protegidas têm política própria para o dono.
-- Papéis (criados antes, por infra/db/init/01-roles.sql ou pelo Terraform):
--   app_api, app_worker, app_intake, app_auditor.
--
-- Convenções:
--   * Nada de PUBLIC: todo privilégio é concedido de forma explícita ao final de cada bloco.
--   * Função SECURITY DEFINER sempre com search_path fixo e nomes qualificados.
--   * RLS decide QUEM vê/escreve cada linha. Quais CAMPOS cada papel pode mudar fica na camada de serviço.
--   * O arquivo usa o símbolo de porcentagem (format e RAISE). O Alembic o executa sem parâmetros
--     (execution_options(no_parameters=True)), para o driver não interpretar nada.

-- ---------------------------------------------------------------------------------------------
-- 0. Papéis e pré-condições
-- ---------------------------------------------------------------------------------------------
DO $bloco$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_api', 'app_worker', 'app_intake', 'app_auditor'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles
              WHERE rolname IN ('app_api', 'app_worker', 'app_intake', 'app_auditor')
                AND (rolsuper OR rolbypassrls OR rolcreaterole)) THEN
    RAISE EXCEPTION 'Papéis de aplicação não podem ter SUPERUSER, BYPASSRLS nem CREATEROLE';
  END IF;
  IF (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'Rode as migrations com um papel que seja dono dos objetos e que não seja superusuário';
  END IF;
END
$bloco$;

-- Funções novas nascem sem EXECUTE para PUBLIC (o padrão do Postgres é conceder). Cada GRANT é explícito.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE SCHEMA app;
CREATE SCHEMA core;
CREATE SCHEMA gip;
CREATE SCHEMA mesa;
CREATE SCHEMA atendimento;
CREATE SCHEMA auditoria;
CREATE SCHEMA mobilizacao;

COMMENT ON SCHEMA app IS 'Funções auxiliares de RLS. Interno.';
COMMENT ON SCHEMA core IS 'Usuários, áreas, papéis, calendário. Interno.';
COMMENT ON SCHEMA gip IS 'Metodologia GIP: bandeira, pauta, iniciativa, fontes, autoavaliação. Interno.';
COMMENT ON SCHEMA mesa IS 'Mesa de demandas: tarefas (cards), SLA, eventos, comentários. Interno.';
COMMENT ON SCHEMA atendimento IS 'Formulário público (quarentena), demandas e contatos cifrados. Restrito.';
COMMENT ON SCHEMA auditoria IS 'Trilha de auditoria imutável com cadeia de hash. Restrito.';
COMMENT ON SCHEMA mobilizacao IS 'Reservado para o CRM territorial (Onda 1). Nasce vazio, com papéis e RLS próprios.';

REVOKE ALL ON SCHEMA app, core, gip, mesa, atendimento, auditoria, mobilizacao FROM PUBLIC;
GRANT USAGE ON SCHEMA app, core, gip, mesa TO app_api, app_worker;
GRANT USAGE ON SCHEMA atendimento TO app_api, app_worker, app_intake;
GRANT USAGE ON SCHEMA auditoria TO app_api, app_worker, app_intake, app_auditor;

-- ---------------------------------------------------------------------------------------------
-- 1. core
-- ---------------------------------------------------------------------------------------------
CREATE TABLE core.usuario (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome          text NOT NULL CHECK (length(btrim(nome)) > 0),
  email         text NOT NULL CHECK (email = lower(email) AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  ativo         boolean NOT NULL DEFAULT true,
  criado_em     timestamptz NOT NULL DEFAULT now(),
  desativado_em timestamptz,
  CONSTRAINT usuario_ativo_coerente CHECK ((ativo AND desativado_em IS NULL) OR (NOT ativo AND desativado_em IS NOT NULL))
);
CREATE UNIQUE INDEX usuario_email_uq ON core.usuario (email);

-- Vínculo com o provedor de identidade (OIDC). Trocar de IdP = trocar linhas aqui, sem mexer em usuario.id.
CREATE TABLE core.identidade_externa (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid NOT NULL REFERENCES core.usuario (id),
  emissor    text NOT NULL CHECK (emissor ~ '^https://' OR emissor ~ '^http://localhost'),
  sub        text NOT NULL CHECK (length(sub) > 0),
  criado_em  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (emissor, sub),
  UNIQUE (usuario_id, emissor)
);

CREATE TABLE core.area (
  id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo text NOT NULL UNIQUE CHECK (codigo ~ '^[a-z_]+$'),
  nome   text NOT NULL,
  ativa  boolean NOT NULL DEFAULT true
);

-- As 8 áreas do gabinete (arquivo 02, seção 7.2). Dado de referência, não dado pessoal.
INSERT INTO core.area (codigo, nome) VALUES
  ('chefia', 'Chefia'),
  ('legislativo', 'Legislativo'),
  ('fiscalizacao', 'Fiscalização'),
  ('atendimento', 'Atendimento'),
  ('mobilizacao', 'Mobilização'),
  ('comunicacao', 'Comunicação'),
  ('articulacao', 'Articulação e agenda'),
  ('administrativo', 'Administrativo');

CREATE TABLE core.membro_area (
  usuario_id    uuid NOT NULL REFERENCES core.usuario (id),
  area_id       uuid NOT NULL REFERENCES core.area (id),
  papel_na_area text NOT NULL CHECK (papel_na_area IN ('coordenador', 'assessor', 'estagiario')),
  ativo         boolean NOT NULL DEFAULT true,
  desde         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (usuario_id, area_id)
);

CREATE TABLE core.papel_global (
  usuario_id uuid NOT NULL REFERENCES core.usuario (id),
  papel      text NOT NULL CHECK (papel IN ('deputado', 'chefia', 'auditor', 'admin_identidade')),
  ativo      boolean NOT NULL DEFAULT true,
  desde      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (usuario_id, papel)
);

-- Exceções ao calendário padrão (feriados e dias úteis excepcionais). Sem linha = segunda a sexta.
-- O carregamento dos feriados é feito por seed próprio, com fonte citada. Nada é inventado aqui.
CREATE TABLE core.calendario (
  data      date PRIMARY KEY,
  util      boolean NOT NULL,
  descricao text NOT NULL
);

CREATE FUNCTION core.eh_dia_util(d date) RETURNS boolean
LANGUAGE sql STABLE
AS $fn$
  SELECT coalesce((SELECT c.util FROM core.calendario c WHERE c.data = d), extract(isodow FROM d) < 6)
$fn$;

CREATE FUNCTION core.somar_dias_uteis(inicio date, n integer) RETURNS date
LANGUAGE plpgsql STABLE
AS $fn$
DECLARE d date := inicio; falta integer := n;
BEGIN
  IF n < 0 THEN RAISE EXCEPTION 'n deve ser maior ou igual a zero'; END IF;
  WHILE falta > 0 LOOP
    d := d + 1;
    IF core.eh_dia_util(d) THEN falta := falta - 1; END IF;
  END LOOP;
  RETURN d;
END
$fn$;

-- ---------------------------------------------------------------------------------------------
-- 2. app: funções auxiliares usadas pelas políticas de RLS
--    O BFF grava só o ID do usuário na transação: SELECT set_config('app.usuario_id', :uid, true).
--    Áreas e papéis o banco calcula.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.usuario_atual() RETURNS uuid
LANGUAGE sql STABLE
AS $fn$ SELECT nullif(current_setting('app.usuario_id', true), '')::uuid $fn$;

CREATE FUNCTION app.minhas_areas() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce(array_agg(m.area_id), '{}'::uuid[])
    FROM core.membro_area m
    JOIN core.usuario u ON u.id = m.usuario_id
   WHERE m.usuario_id = app.usuario_atual() AND m.ativo AND u.ativo
$fn$;

CREATE FUNCTION app.usuario_tem_papel(p_usuario uuid, p text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1
                   FROM core.papel_global g
                   JOIN core.usuario u ON u.id = g.usuario_id
                  WHERE g.usuario_id = p_usuario AND g.papel = p AND g.ativo AND u.ativo)
$fn$;

CREATE FUNCTION app.tem_papel(p text) RETURNS boolean
LANGUAGE sql STABLE
AS $fn$ SELECT app.usuario_tem_papel(app.usuario_atual(), p) $fn$;

CREATE FUNCTION app.id_area(p_codigo text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT a.id FROM core.area a WHERE a.codigo = p_codigo $fn$;

CREATE FUNCTION app.membro_da_area(p_codigo text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1
                   FROM core.membro_area m
                   JOIN core.area a ON a.id = m.area_id
                   JOIN core.usuario u ON u.id = m.usuario_id
                  WHERE m.usuario_id = app.usuario_atual() AND m.ativo AND u.ativo AND a.codigo = p_codigo)
$fn$;

CREATE FUNCTION app.tem_papel_area(p_papeis text[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1
                   FROM core.membro_area m
                   JOIN core.usuario u ON u.id = m.usuario_id
                  WHERE m.usuario_id = app.usuario_atual() AND m.ativo AND u.ativo
                    AND m.papel_na_area = ANY (p_papeis))
$fn$;

-- Pode criar e mover cards desta área: chefia, membro da área, ou deputado na área "chefia".
CREATE FUNCTION app.pode_escrever_area(p_area uuid) RETURNS boolean
LANGUAGE sql STABLE
AS $fn$
  SELECT app.tem_papel('chefia')
      OR p_area = ANY (app.minhas_areas())
      OR (app.tem_papel('deputado') AND p_area = app.id_area('chefia'))
$fn$;

-- Pode concluir: estagiário não conclui.
CREATE FUNCTION app.pode_concluir_area(p_area uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT app.tem_papel('chefia')
      OR (app.tem_papel('deputado') AND p_area = app.id_area('chefia'))
      OR EXISTS (SELECT 1
                   FROM core.membro_area m
                   JOIN core.usuario u ON u.id = m.usuario_id
                  WHERE m.usuario_id = app.usuario_atual() AND m.ativo AND u.ativo
                    AND m.area_id = p_area AND m.papel_na_area IN ('coordenador', 'assessor'))
$fn$;

-- ---------------------------------------------------------------------------------------------
-- 3. auditoria: eventos com cadeia de hash
--    Um gatilho BEFORE INSERT trava a linha única de auditoria.cabeca, numera o evento na ordem da cadeia
--    (seq), calcula hash = sha256(hash_anterior || linha canônica) e avança a cabeça.
--    UPDATE, DELETE e TRUNCATE são recusados. Superusuário pode desligar gatilho, mas a cadeia deixa de fechar:
--    auditoria.verificar_cadeia() detecta, e o job diário grava a cabeça num Blob com imutabilidade.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE auditoria.cabeca (
  id          smallint PRIMARY KEY CHECK (id = 1),
  ultimo_seq  bigint NOT NULL,
  ultimo_hash bytea NOT NULL CHECK (octet_length(ultimo_hash) = 32)
);
INSERT INTO auditoria.cabeca (id, ultimo_seq, ultimo_hash) VALUES (1, 0, decode(repeat('00', 32), 'hex'));

CREATE TABLE auditoria.evento (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  seq           bigint NOT NULL UNIQUE,  -- atribuída pelo gatilho, na ordem da cadeia
  ocorrido_em   timestamptz NOT NULL DEFAULT clock_timestamp(),
  ator_id       uuid,
  ator_tipo     text NOT NULL CHECK (ator_tipo IN ('usuario', 'servico', 'sistema')),
  acao          text NOT NULL CHECK (length(acao) > 0),  -- ex.: tarefa.mover, contato.ver, papel.conceder
  recurso       text NOT NULL,
  recurso_id    text,
  detalhe       jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_id    uuid,
  hash_anterior bytea NOT NULL CHECK (octet_length(hash_anterior) = 32),
  hash          bytea NOT NULL CHECK (octet_length(hash) = 32),
  CONSTRAINT detalhe_sem_email CHECK (detalhe::text !~ '[^[:space:]"@]+@[^[:space:]"@]+[.][^[:space:]"@]+'),
  CONSTRAINT usuario_exige_ator CHECK (ator_tipo <> 'usuario' OR ator_id IS NOT NULL)
);
COMMENT ON COLUMN auditoria.evento.detalhe IS 'Nunca dado pessoal em claro. O CHECK recusa texto com cara de e-mail.';

CREATE FUNCTION auditoria.linha_canonica(e auditoria.evento) RETURNS text
LANGUAGE sql STABLE
AS $fn$
  SELECT concat_ws('|',
           e.seq::text,
           to_char(e.ocorrido_em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           coalesce(e.ator_id::text, ''),
           e.ator_tipo,
           e.acao,
           e.recurso,
           coalesce(e.recurso_id, ''),
           e.detalhe::text,
           coalesce(e.request_id::text, ''))
$fn$;

CREATE FUNCTION auditoria.encadear() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE c auditoria.cabeca;
BEGIN
  SELECT * INTO c FROM auditoria.cabeca WHERE id = 1 FOR UPDATE;
  NEW.seq := c.ultimo_seq + 1;
  NEW.hash_anterior := c.ultimo_hash;
  NEW.hash := sha256(NEW.hash_anterior || convert_to(auditoria.linha_canonica(NEW), 'UTF8'));
  UPDATE auditoria.cabeca SET ultimo_seq = NEW.seq, ultimo_hash = NEW.hash WHERE id = 1;
  RETURN NEW;
END
$fn$;

CREATE FUNCTION auditoria.proibir_alteracao() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION 'auditoria.evento é imutável (% bloqueado)', TG_OP USING ERRCODE = 'insufficient_privilege';
END
$fn$;

CREATE TRIGGER evento_encadear BEFORE INSERT ON auditoria.evento
  FOR EACH ROW EXECUTE FUNCTION auditoria.encadear();
CREATE TRIGGER evento_imutavel BEFORE UPDATE OR DELETE ON auditoria.evento
  FOR EACH ROW EXECUTE FUNCTION auditoria.proibir_alteracao();
CREATE TRIGGER evento_sem_truncate BEFORE TRUNCATE ON auditoria.evento
  FOR EACH STATEMENT EXECUTE FUNCTION auditoria.proibir_alteracao();
CREATE TRIGGER cabeca_sem_delete BEFORE DELETE OR TRUNCATE ON auditoria.cabeca
  FOR EACH STATEMENT EXECUTE FUNCTION auditoria.proibir_alteracao();

-- Caminho preferencial para gravar evento: devolve o id sem exigir SELECT na tabela.
-- Sem p_ator_tipo: 'usuario' se houver usuário na transação, senão 'servico'.
CREATE FUNCTION auditoria.registrar(
  p_acao text,
  p_recurso text,
  p_recurso_id text DEFAULT NULL,
  p_detalhe jsonb DEFAULT '{}'::jsonb,
  p_ator_tipo text DEFAULT NULL,
  p_request_id uuid DEFAULT NULL
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_tipo text; v_ator uuid; v_id bigint;
BEGIN
  v_tipo := coalesce(p_ator_tipo, CASE WHEN app.usuario_atual() IS NOT NULL THEN 'usuario' ELSE 'servico' END);
  v_ator := CASE WHEN v_tipo = 'usuario' THEN app.usuario_atual() END;
  INSERT INTO auditoria.evento (ator_id, ator_tipo, acao, recurso, recurso_id, detalhe, request_id)
  VALUES (v_ator, v_tipo, p_acao, p_recurso, p_recurso_id, coalesce(p_detalhe, '{}'::jsonb), p_request_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$fn$;

CREATE FUNCTION auditoria.verificar_cadeia()
RETURNS TABLE (ok boolean, seq_invalido bigint, total bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  prev bytea := decode(repeat('00', 32), 'hex');
  r auditoria.evento;
  n bigint := 0;
  esperado bigint := 1;
BEGIN
  FOR r IN SELECT * FROM auditoria.evento ORDER BY seq LOOP
    n := n + 1;
    IF r.seq <> esperado
       OR r.hash_anterior <> prev
       OR r.hash <> sha256(prev || convert_to(auditoria.linha_canonica(r), 'UTF8')) THEN
      RETURN QUERY SELECT false, r.seq, n;
      RETURN;
    END IF;
    prev := r.hash;
    esperado := esperado + 1;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM auditoria.cabeca WHERE ultimo_seq = n AND ultimo_hash = prev) THEN
    RETURN QUERY SELECT false, NULL::bigint, n;  -- cauda removida ou cabeça adulterada
    RETURN;
  END IF;
  RETURN QUERY SELECT true, NULL::bigint, n;
END
$fn$;

-- Cabeça atual para o job diário que grava a âncora no Blob imutável.
CREATE FUNCTION auditoria.cabeca_atual() RETURNS TABLE (ultimo_seq bigint, ultimo_hash bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT c.ultimo_seq, c.ultimo_hash FROM auditoria.cabeca c WHERE c.id = 1 $fn$;

-- Ninguém grava direto na tabela: só por auditoria.registrar(), que fixa o ator pelo usuário da transação.
-- Assim um serviço comprometido não consegue forjar evento "em nome" de outra pessoa.
REVOKE ALL ON auditoria.evento, auditoria.cabeca FROM PUBLIC;
GRANT SELECT ON auditoria.evento TO app_auditor;
GRANT EXECUTE ON FUNCTION auditoria.registrar(text, text, text, jsonb, text, uuid) TO app_api, app_worker, app_intake;
GRANT EXECUTE ON FUNCTION auditoria.verificar_cadeia() TO app_auditor, app_worker;
GRANT EXECUTE ON FUNCTION auditoria.cabeca_atual() TO app_auditor, app_worker;

-- ---------------------------------------------------------------------------------------------
-- 4. core: políticas e auditoria de mudança de papel
-- ---------------------------------------------------------------------------------------------
ALTER TABLE core.papel_global ENABLE ROW LEVEL SECURITY;
CREATE POLICY papel_global_ler ON core.papel_global FOR SELECT TO app_api, app_worker USING (true);
-- Só o admin de identidade concede papel, e nunca para si mesmo.
CREATE POLICY papel_global_inserir ON core.papel_global FOR INSERT TO app_api
  WITH CHECK (app.tem_papel('admin_identidade') AND usuario_id <> app.usuario_atual());
CREATE POLICY papel_global_atualizar ON core.papel_global FOR UPDATE TO app_api
  USING (app.tem_papel('admin_identidade') AND usuario_id <> app.usuario_atual())
  WITH CHECK (app.tem_papel('admin_identidade') AND usuario_id <> app.usuario_atual());

ALTER TABLE core.membro_area ENABLE ROW LEVEL SECURITY;
CREATE POLICY membro_area_ler ON core.membro_area FOR SELECT TO app_api, app_worker USING (true);
CREATE POLICY membro_area_inserir ON core.membro_area FOR INSERT TO app_api
  WITH CHECK (app.tem_papel('admin_identidade') AND usuario_id <> app.usuario_atual());
CREATE POLICY membro_area_atualizar ON core.membro_area FOR UPDATE TO app_api
  USING (app.tem_papel('admin_identidade') AND usuario_id <> app.usuario_atual())
  WITH CHECK (app.tem_papel('admin_identidade') AND usuario_id <> app.usuario_atual());

CREATE FUNCTION core.auditar_papel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM auditoria.registrar(
    'papel.conceder', TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME, NEW.usuario_id::text,
    jsonb_build_object('operacao', TG_OP, 'ativo', NEW.ativo,
                       'papel', to_jsonb(NEW) ->> CASE TG_TABLE_NAME WHEN 'papel_global' THEN 'papel' ELSE 'papel_na_area' END));
  RETURN NEW;
END
$fn$;
CREATE TRIGGER papel_global_auditar AFTER INSERT OR UPDATE ON core.papel_global
  FOR EACH ROW EXECUTE FUNCTION core.auditar_papel();
CREATE TRIGGER membro_area_auditar AFTER INSERT OR UPDATE ON core.membro_area
  FOR EACH ROW EXECUTE FUNCTION core.auditar_papel();

-- Usuário e vínculo OIDC: todos leem; só o admin de identidade escreve (ninguém altera o próprio registro).
ALTER TABLE core.usuario ENABLE ROW LEVEL SECURITY;
CREATE POLICY usuario_ler ON core.usuario FOR SELECT TO app_api, app_worker USING (true);
CREATE POLICY usuario_inserir ON core.usuario FOR INSERT TO app_api WITH CHECK (app.tem_papel('admin_identidade'));
CREATE POLICY usuario_atualizar ON core.usuario FOR UPDATE TO app_api
  USING (app.tem_papel('admin_identidade') AND id <> app.usuario_atual())
  WITH CHECK (app.tem_papel('admin_identidade') AND id <> app.usuario_atual());

ALTER TABLE core.identidade_externa ENABLE ROW LEVEL SECURITY;
CREATE POLICY identidade_ler ON core.identidade_externa FOR SELECT TO app_api, app_worker USING (true);  -- o login procura por (emissor, sub) antes de haver usuário na sessão
CREATE POLICY identidade_inserir ON core.identidade_externa FOR INSERT TO app_api
  WITH CHECK (app.tem_papel('admin_identidade') AND usuario_id <> app.usuario_atual());
CREATE POLICY identidade_atualizar ON core.identidade_externa FOR UPDATE TO app_api
  USING (app.tem_papel('admin_identidade') AND usuario_id <> app.usuario_atual())
  WITH CHECK (app.tem_papel('admin_identidade') AND usuario_id <> app.usuario_atual());

GRANT SELECT ON core.usuario, core.identidade_externa, core.area, core.membro_area, core.papel_global, core.calendario
  TO app_api, app_worker;
GRANT INSERT, UPDATE ON core.usuario, core.identidade_externa TO app_api;
GRANT INSERT, UPDATE ON core.membro_area, core.papel_global TO app_api;
GRANT EXECUTE ON FUNCTION core.eh_dia_util(date), core.somar_dias_uteis(date, integer) TO app_api, app_worker;
GRANT EXECUTE ON FUNCTION app.usuario_atual(), app.minhas_areas(), app.tem_papel(text), app.id_area(text),
  app.membro_da_area(text), app.tem_papel_area(text[]), app.pode_escrever_area(uuid), app.pode_concluir_area(uuid),
  app.usuario_tem_papel(uuid, text) TO app_api, app_worker;

-- ---------------------------------------------------------------------------------------------
-- 5. gip: bandeira -> pauta -> iniciativa (as tarefas ficam na mesa)
--    Nunca chamar bandeira de pauta. O sistema registra o diagnóstico do mandato e não sugere bandeira.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE gip.ciclo (
  id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ano      smallint NOT NULL CHECK (ano BETWEEN 2027 AND 2031),
  semestre smallint NOT NULL CHECK (semestre IN (1, 2)),
  inicio   date NOT NULL,
  fim      date NOT NULL,
  UNIQUE (ano, semestre),
  CHECK (fim > inicio)
);

CREATE TABLE gip.bandeira (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ciclo_id    uuid NOT NULL REFERENCES gip.ciclo (id),
  nome        text NOT NULL CHECK (length(btrim(nome)) > 0),
  descricao   text NOT NULL DEFAULT '',
  ordem       smallint NOT NULL CHECK (ordem > 0),
  ativa       boolean NOT NULL DEFAULT true,
  aprovada_por uuid REFERENCES core.usuario (id),
  aprovada_em  timestamptz,
  criado_por  uuid NOT NULL REFERENCES core.usuario (id),
  criado_em   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ciclo_id, nome),
  CHECK ((aprovada_por IS NULL) = (aprovada_em IS NULL))
);

-- Alerta do preditor 1: mais de 3 bandeiras ativas no ciclo.
CREATE VIEW gip.v_bandeiras_por_ciclo WITH (security_invoker = true) AS
SELECT b.ciclo_id,
       count(*) FILTER (WHERE b.ativa)::integer AS ativas,
       (count(*) FILTER (WHERE b.ativa)) > 3 AS excede_limite
  FROM gip.bandeira b
 GROUP BY b.ciclo_id;

CREATE TABLE gip.pauta (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bandeira_id    uuid REFERENCES gip.bandeira (id),
  objeto         text NOT NULL CHECK (length(btrim(objeto)) > 0),
  janela_inicio  date,
  janela_fim     date,
  status         text NOT NULL DEFAULT 'proposta' CHECK (status IN ('proposta', 'aprovada', 'em_curso', 'concluida', 'arquivada')),
  motivo_excecao text,
  aprovado_por   uuid REFERENCES core.usuario (id),
  aprovado_em    timestamptz,
  criado_por     uuid NOT NULL REFERENCES core.usuario (id),
  criado_em      timestamptz NOT NULL DEFAULT now(),
  CHECK (janela_fim IS NULL OR janela_inicio IS NULL OR janela_fim >= janela_inicio),
  -- Filtro D: pauta sem bandeira só como exceção justificada e aprovada pela chefia ou pelo deputado.
  CONSTRAINT pauta_tem_bandeira_ou_excecao CHECK (
    bandeira_id IS NOT NULL
    OR (length(btrim(coalesce(motivo_excecao, ''))) > 0 AND aprovado_por IS NOT NULL AND aprovado_em IS NOT NULL))
);

CREATE FUNCTION gip.validar_excecao_pauta() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF NEW.bandeira_id IS NULL
     AND NOT (app.usuario_tem_papel(NEW.aprovado_por, 'chefia') OR app.usuario_tem_papel(NEW.aprovado_por, 'deputado')) THEN
    RAISE EXCEPTION 'Pauta fora das bandeiras exige aprovação da chefia ou do deputado'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER pauta_validar_excecao BEFORE INSERT OR UPDATE ON gip.pauta
  FOR EACH ROW EXECUTE FUNCTION gip.validar_excecao_pauta();

-- Listas fechadas da caixa de ferramentas. Nascem vazias: entram como seed a partir do material da GIP.
CREATE TABLE gip.eixo        (valor text PRIMARY KEY, descricao text NOT NULL DEFAULT '', ativo boolean NOT NULL DEFAULT true);
CREATE TABLE gip.instrumento (valor text PRIMARY KEY, descricao text NOT NULL DEFAULT '', ativo boolean NOT NULL DEFAULT true);
CREATE TABLE gip.diagnostico (valor text PRIMARY KEY, descricao text NOT NULL DEFAULT '', ativo boolean NOT NULL DEFAULT true);

CREATE TABLE gip.iniciativa (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pauta_id       uuid NOT NULL REFERENCES gip.pauta (id),
  area_id        uuid REFERENCES core.area (id),
  titulo         text NOT NULL CHECK (length(btrim(titulo)) > 0),
  perfil         text NOT NULL CHECK (perfil IN ('legislar', 'fiscalizar', 'articular')),
  preditores     smallint[] NOT NULL DEFAULT '{}' CHECK (preditores <@ ARRAY[1, 2, 3, 4, 5]::smallint[]),
  eixo           text REFERENCES gip.eixo (valor),
  instrumento    text REFERENCES gip.instrumento (valor),
  diagnostico    text REFERENCES gip.diagnostico (valor),
  janela_inicio  date,
  janela_fim     date,
  status         text NOT NULL DEFAULT 'planejada' CHECK (status IN ('planejada', 'em_curso', 'concluida', 'abandonada')),
  pautou_debate  boolean NOT NULL DEFAULT false,
  com_articulacao boolean NOT NULL DEFAULT false,
  resultado      text,
  criado_por     uuid NOT NULL REFERENCES core.usuario (id),
  criado_em      timestamptz NOT NULL DEFAULT now(),
  CHECK (janela_fim IS NULL OR janela_inicio IS NULL OR janela_fim >= janela_inicio)
);

CREATE TABLE gip.fonte (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo         text NOT NULL CHECK (tipo IN ('proposicao', 'ato_diario', 'indicador', 'norma', 'noticia')),
  url          text NOT NULL CHECK (url ~ '^https?://'),
  titulo       text NOT NULL,
  capturado_em timestamptz NOT NULL DEFAULT now(),
  sha256       bytea NOT NULL CHECK (octet_length(sha256) = 32)
);
CREATE TABLE gip.iniciativa_fonte (
  iniciativa_id uuid NOT NULL REFERENCES gip.iniciativa (id),
  fonte_id      uuid NOT NULL REFERENCES gip.fonte (id),
  PRIMARY KEY (iniciativa_id, fonte_id)
);

-- Versão mínima até o CRM da Onda 2. Só atores institucionais.
CREATE TABLE gip.ator (
  id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome  text NOT NULL CHECK (length(btrim(nome)) > 0),
  tipo  text NOT NULL CHECK (tipo IN ('parlamentar', 'secretaria', 'prefeitura', 'entidade', 'imprensa')),
  ativo boolean NOT NULL DEFAULT true
);
CREATE TABLE gip.iniciativa_ator (
  iniciativa_id uuid NOT NULL REFERENCES gip.iniciativa (id),
  ator_id       uuid NOT NULL REFERENCES gip.ator (id),
  PRIMARY KEY (iniciativa_id, ator_id)
);

-- Preditores 3 e 4: registro manual (partido e cargos de liderança, como já decidido).
CREATE TABLE gip.registro_preditor (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ciclo_id  uuid NOT NULL REFERENCES gip.ciclo (id),
  preditor  smallint NOT NULL CHECK (preditor IN (3, 4)),
  descricao text NOT NULL CHECK (length(btrim(descricao)) > 0),
  data      date NOT NULL,
  evidencia text NOT NULL DEFAULT '',
  criado_por uuid NOT NULL REFERENCES core.usuario (id)
);

-- Autoavaliação: 15 itens, 3 blocos de 5, nota 1 a 5, coletiva, com 2 participantes ou mais.
-- Os textos das 15 afirmações vêm do material da metodologia GIP. Não estão aqui de propósito.
CREATE TABLE gip.autoavaliacao_item (
  item  smallint PRIMARY KEY CHECK (item BETWEEN 1 AND 15),
  bloco smallint GENERATED ALWAYS AS (((item - 1) / 5 + 1)::smallint) STORED,
  texto text
);
INSERT INTO gip.autoavaliacao_item (item) SELECT g FROM generate_series(1, 15) AS g;

CREATE TABLE gip.autoavaliacao (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ciclo_id     uuid NOT NULL REFERENCES gip.ciclo (id),
  realizada_em date NOT NULL DEFAULT current_date,
  finalizada_em timestamptz,
  criado_por   uuid NOT NULL REFERENCES core.usuario (id)
);
CREATE TABLE gip.autoavaliacao_participante (
  autoavaliacao_id uuid NOT NULL REFERENCES gip.autoavaliacao (id),
  usuario_id       uuid NOT NULL REFERENCES core.usuario (id),
  PRIMARY KEY (autoavaliacao_id, usuario_id)
);
CREATE TABLE gip.autoavaliacao_resposta (
  autoavaliacao_id uuid NOT NULL REFERENCES gip.autoavaliacao (id),
  item             smallint NOT NULL REFERENCES gip.autoavaliacao_item (item),
  nota             smallint NOT NULL CHECK (nota BETWEEN 1 AND 5),
  PRIMARY KEY (autoavaliacao_id, item)
);

CREATE FUNCTION gip.validar_finalizacao() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF NEW.finalizada_em IS NOT NULL AND OLD.finalizada_em IS NULL THEN
    IF (SELECT count(*) FROM gip.autoavaliacao_participante p WHERE p.autoavaliacao_id = NEW.id) < 2 THEN
      RAISE EXCEPTION 'Autoavaliação exige 2 participantes ou mais' USING ERRCODE = 'check_violation';
    END IF;
    IF (SELECT count(*) FROM gip.autoavaliacao_resposta r WHERE r.autoavaliacao_id = NEW.id) < 15 THEN
      RAISE EXCEPTION 'Autoavaliação exige os 15 itens respondidos' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.finalizada_em IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Autoavaliação finalizada não pode ser alterada' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER autoavaliacao_finalizar BEFORE UPDATE ON gip.autoavaliacao
  FOR EACH ROW EXECUTE FUNCTION gip.validar_finalizacao();

CREATE FUNCTION gip.travar_resposta_finalizada() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE v_id uuid := coalesce(NEW.autoavaliacao_id, OLD.autoavaliacao_id);
BEGIN
  IF EXISTS (SELECT 1 FROM gip.autoavaliacao a WHERE a.id = v_id AND a.finalizada_em IS NOT NULL) THEN
    RAISE EXCEPTION 'Autoavaliação finalizada não aceita mudança nas respostas' USING ERRCODE = 'check_violation';
  END IF;
  RETURN coalesce(NEW, OLD);
END
$fn$;
CREATE TRIGGER resposta_travar BEFORE INSERT OR UPDATE OR DELETE ON gip.autoavaliacao_resposta
  FOR EACH ROW EXECUTE FUNCTION gip.travar_resposta_finalizada();
CREATE TRIGGER participante_travar BEFORE INSERT OR UPDATE OR DELETE ON gip.autoavaliacao_participante
  FOR EACH ROW EXECUTE FUNCTION gip.travar_resposta_finalizada();

-- Leitura por bloco: 5-10 fraco, 11-15 pontual, 16-20 consistente, 21-25 coração do mandato.
CREATE VIEW gip.v_autoavaliacao_blocos WITH (security_invoker = true) AS
SELECT r.autoavaliacao_id,
       i.bloco,
       count(*)::integer AS itens,
       sum(r.nota)::integer AS pontos,
       CASE
         WHEN count(*) < 5 THEN 'incompleto'
         WHEN sum(r.nota) <= 10 THEN 'fraco'
         WHEN sum(r.nota) <= 15 THEN 'pontual'
         WHEN sum(r.nota) <= 20 THEN 'consistente'
         ELSE 'coracao_do_mandato'
       END AS leitura
  FROM gip.autoavaliacao_resposta r
  JOIN gip.autoavaliacao_item i ON i.item = r.item
 GROUP BY r.autoavaliacao_id, i.bloco;

-- ---------------------------------------------------------------------------------------------
-- 6. atendimento: quarentena do formulário, demandas e contatos cifrados
-- ---------------------------------------------------------------------------------------------
CREATE SEQUENCE atendimento.seq_protocolo;

CREATE FUNCTION atendimento.novo_protocolo() RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY') || '-' || lpad(nextval('atendimento.seq_protocolo')::text, 6, '0')
$fn$;

-- Quarentena: o serviço público (app_intake) só tem INSERT aqui. O worker valida e promove.
CREATE TABLE atendimento.entrada (
  id                   uuid PRIMARY KEY,  -- gerado pelo intake, para não precisar de RETURNING
  protocolo            text NOT NULL UNIQUE,
  codigo_consulta_hash bytea NOT NULL CHECK (octet_length(codigo_consulta_hash) = 32),
  recebida_em          timestamptz NOT NULL DEFAULT now(),
  payload              jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 16384),
  ip_hash              bytea CHECK (ip_hash IS NULL OR octet_length(ip_hash) = 32),
  status               text NOT NULL DEFAULT 'nova' CHECK (status IN ('nova', 'promovida', 'rejeitada')),
  processada_em        timestamptz,
  erro                 text
);

CREATE TABLE atendimento.demanda (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entrada_id           uuid UNIQUE REFERENCES atendimento.entrada (id),
  protocolo            text NOT NULL UNIQUE,
  codigo_consulta_hash bytea NOT NULL CHECK (octet_length(codigo_consulta_hash) = 32),
  canal                text NOT NULL CHECK (canal IN ('formulario', 'whatsapp_business', 'presencial', 'telefone', 'email')),
  municipio_ibge       text CHECK (municipio_ibge ~ '^[0-9]{7}$'),
  bairro               text,
  tema                 text,
  relato               text NOT NULL,
  pauta_id             uuid REFERENCES gip.pauta (id),  -- a demanda ganha pauta depois da triagem
  status_publico       text NOT NULL DEFAULT 'recebida' CHECK (status_publico IN ('recebida', 'em_analise', 'encaminhada', 'respondida', 'arquivada')),
  criada_em            timestamptz NOT NULL DEFAULT now(),
  atualizada_em        timestamptz NOT NULL DEFAULT now()
);

-- Contato cifrado no app (AES-256-GCM, chave no Key Vault). Índice cego = HMAC-SHA-256 para busca exata.
CREATE TABLE atendimento.contato (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  demanda_id      uuid NOT NULL UNIQUE REFERENCES atendimento.demanda (id),
  nome_cifrado    bytea,
  telefone_cifrado bytea,
  email_cifrado   bytea,
  telefone_idx    bytea CHECK (telefone_idx IS NULL OR octet_length(telefone_idx) = 32),
  email_idx       bytea CHECK (email_idx IS NULL OR octet_length(email_idx) = 32),
  chave_versao    smallint NOT NULL,
  criado_em       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contato_telefone_idx ON atendimento.contato (telefone_idx) WHERE telefone_idx IS NOT NULL;
CREATE INDEX contato_email_idx ON atendimento.contato (email_idx) WHERE email_idx IS NOT NULL;

ALTER TABLE atendimento.entrada ENABLE ROW LEVEL SECURITY;
ALTER TABLE atendimento.entrada FORCE ROW LEVEL SECURITY;
ALTER TABLE atendimento.demanda ENABLE ROW LEVEL SECURITY;
ALTER TABLE atendimento.demanda FORCE ROW LEVEL SECURITY;
ALTER TABLE atendimento.contato ENABLE ROW LEVEL SECURITY;
ALTER TABLE atendimento.contato FORCE ROW LEVEL SECURITY;

-- O dono (quem roda a migration) só entra por funções SECURITY DEFINER; o papel de login do app nunca é o dono.
DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY entrada_dono ON atendimento.entrada TO %I USING (true) WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY demanda_dono ON atendimento.demanda TO %I USING (true) WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY contato_dono ON atendimento.contato TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;

CREATE POLICY entrada_intake_inserir ON atendimento.entrada FOR INSERT TO app_intake
  WITH CHECK (status = 'nova' AND processada_em IS NULL AND erro IS NULL);
CREATE POLICY entrada_worker ON atendimento.entrada FOR ALL TO app_worker USING (true) WITH CHECK (true);

CREATE POLICY demanda_ler ON atendimento.demanda FOR SELECT TO app_api
  USING (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.membro_da_area('atendimento'));
CREATE POLICY demanda_inserir ON atendimento.demanda FOR INSERT TO app_api
  WITH CHECK (app.tem_papel('chefia') OR app.membro_da_area('atendimento'));
CREATE POLICY demanda_atualizar ON atendimento.demanda FOR UPDATE TO app_api
  USING (app.tem_papel('chefia') OR app.membro_da_area('atendimento'))
  WITH CHECK (app.tem_papel('chefia') OR app.membro_da_area('atendimento'));
CREATE POLICY demanda_worker ON atendimento.demanda FOR ALL TO app_worker USING (true) WITH CHECK (true);

-- Contato: app_api não tem SELECT na tabela. Lê só por atendimento.ver_contato(), que audita toda leitura.
CREATE POLICY contato_worker ON atendimento.contato FOR ALL TO app_worker USING (true) WITH CHECK (true);

CREATE FUNCTION atendimento.ver_contato(p_demanda_id uuid, p_motivo text DEFAULT NULL)
RETURNS atendimento.contato
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_atendimento boolean; v_chefia boolean; r atendimento.contato;
BEGIN
  IF app.usuario_atual() IS NULL THEN
    RAISE EXCEPTION 'Leitura de contato exige usuário identificado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_atendimento := app.membro_da_area('atendimento');
  v_chefia := app.tem_papel('chefia') OR app.tem_papel('deputado');
  IF NOT (v_atendimento OR v_chefia) THEN
    RAISE EXCEPTION 'Sem permissão para ver contato de cidadão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT v_atendimento AND length(btrim(coalesce(p_motivo, ''))) < 5 THEN
    RAISE EXCEPTION 'Informe o motivo da leitura do contato' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO r FROM atendimento.contato c WHERE c.demanda_id = p_demanda_id;
  PERFORM auditoria.registrar('contato.ver', 'atendimento.contato', p_demanda_id::text,
                              jsonb_build_object('motivo', p_motivo, 'encontrado', r.id IS NOT NULL));
  RETURN r;
END
$fn$;

-- Consulta pública por protocolo + código: devolve só o status público.
CREATE FUNCTION atendimento.consultar(p_protocolo text, p_codigo_hash bytea) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT d.status_publico FROM atendimento.demanda d
   WHERE d.protocolo = p_protocolo AND d.codigo_consulta_hash = p_codigo_hash
$fn$;

REVOKE ALL ON ALL TABLES IN SCHEMA atendimento FROM PUBLIC;
REVOKE ALL ON SEQUENCE atendimento.seq_protocolo FROM PUBLIC;
REVOKE ALL ON FUNCTION atendimento.novo_protocolo(), atendimento.consultar(text, bytea), atendimento.ver_contato(uuid, text) FROM PUBLIC;
GRANT INSERT ON atendimento.entrada TO app_intake;
GRANT SELECT, UPDATE ON atendimento.entrada TO app_worker;
GRANT SELECT, INSERT, UPDATE ON atendimento.demanda TO app_api, app_worker;
GRANT INSERT ON atendimento.contato TO app_worker;
GRANT SELECT ON atendimento.contato TO app_worker;
GRANT EXECUTE ON FUNCTION atendimento.novo_protocolo() TO app_intake, app_worker, app_api;
GRANT EXECUTE ON FUNCTION atendimento.consultar(text, bytea) TO app_intake;
GRANT EXECUTE ON FUNCTION atendimento.ver_contato(uuid, text) TO app_api;

-- ---------------------------------------------------------------------------------------------
-- 7. mesa: SLA, tipos de demanda, tarefas (cards), eventos, comentários
-- ---------------------------------------------------------------------------------------------
CREATE TABLE mesa.politica_sla (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome             text NOT NULL UNIQUE,
  primeira_acao_du integer CHECK (primeira_acao_du >= 0),
  conclusao_du     integer CHECK (conclusao_du >= 0),
  alerta_pct       smallint NOT NULL DEFAULT 80 CHECK (alerta_pct BETWEEN 1 AND 100),
  observacao       text NOT NULL DEFAULT '',
  ativa            boolean NOT NULL DEFAULT true
);
COMMENT ON TABLE mesa.politica_sla IS 'Valores iniciais internos, a calibrar depois de 4 semanas de uso. Prazo legal ou regimental NÃO mora aqui.';

CREATE TABLE mesa.tipo_demanda (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  area_id         uuid NOT NULL REFERENCES core.area (id),
  nome            text NOT NULL,
  politica_sla_id uuid REFERENCES mesa.politica_sla (id),
  checklist_pronto jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(checklist_pronto) = 'array'),
  exige_revisao   boolean NOT NULL DEFAULT false,  -- true = tudo que sai do gabinete: só conclui vindo de "em revisão"
  UNIQUE (area_id, nome)
);

CREATE TABLE mesa.transicao_permitida (
  de   text NOT NULL,
  para text NOT NULL,
  PRIMARY KEY (de, para)
);
INSERT INTO mesa.transicao_permitida (de, para) VALUES
  ('backlog', 'a_fazer'), ('backlog', 'cancelado'),
  ('a_fazer', 'backlog'), ('a_fazer', 'em_andamento'), ('a_fazer', 'cancelado'),
  ('em_andamento', 'a_fazer'), ('em_andamento', 'aguardando_terceiro'), ('em_andamento', 'em_revisao'),
  ('em_andamento', 'concluido'), ('em_andamento', 'cancelado'),
  ('aguardando_terceiro', 'em_andamento'), ('aguardando_terceiro', 'cancelado'),
  ('em_revisao', 'em_andamento'), ('em_revisao', 'concluido'), ('em_revisao', 'cancelado');

CREATE TABLE mesa.tarefa (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo                  text NOT NULL CHECK (length(btrim(titulo)) BETWEEN 1 AND 200),
  descricao               text NOT NULL DEFAULT '',
  area_id                 uuid NOT NULL REFERENCES core.area (id),
  responsavel_id          uuid REFERENCES core.usuario (id),
  tipo_demanda_id         uuid REFERENCES mesa.tipo_demanda (id),
  origem                  text NOT NULL CHECK (origem IN ('iniciativa', 'demanda', 'rotina')),
  iniciativa_id           uuid REFERENCES gip.iniciativa (id),
  demanda_id              uuid REFERENCES atendimento.demanda (id),
  rotina_descricao        text,
  rotina_administrativa   boolean NOT NULL DEFAULT false,
  status                  text NOT NULL DEFAULT 'backlog'
                            CHECK (status IN ('backlog', 'a_fazer', 'em_andamento', 'aguardando_terceiro', 'em_revisao', 'concluido', 'cancelado')),
  prioridade              text NOT NULL DEFAULT 'media' CHECK (prioridade IN ('baixa', 'media', 'alta')),
  tamanho                 text NOT NULL DEFAULT 'M' CHECK (tamanho IN ('P', 'M', 'G')),
  prazo_interno           date,
  prazo_externo           date,
  prazo_externo_base_legal text,
  prazo_externo_url       text,
  sla_politica_id         uuid REFERENCES mesa.politica_sla (id),
  sla_iniciado_em         timestamptz,
  sla_vence_em            date,
  sla_pausado_desde       timestamptz,
  checklist_marcado       jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(checklist_marcado) = 'array'),
  confidencialidade       text NOT NULL DEFAULT 'interno' CHECK (confidencialidade IN ('interno', 'restrito')),
  finalidade              text NOT NULL DEFAULT 'institucional' CHECK (finalidade = 'institucional'),
  versao                  integer NOT NULL DEFAULT 1,
  criado_por              uuid NOT NULL REFERENCES core.usuario (id),
  criado_em               timestamptz NOT NULL DEFAULT now(),
  atualizado_em           timestamptz NOT NULL DEFAULT now(),
  concluido_em            timestamptz,
  cancelado_motivo        text,
  -- Todo card aponta para exatamente uma origem e daí herda a bandeira.
  CONSTRAINT tarefa_uma_origem CHECK (num_nonnulls(iniciativa_id, demanda_id, rotina_descricao) = 1),
  CONSTRAINT tarefa_origem_coerente CHECK (
    (origem = 'iniciativa') = (iniciativa_id IS NOT NULL)
    AND (origem = 'demanda') = (demanda_id IS NOT NULL)
    AND (origem = 'rotina') = (rotina_descricao IS NOT NULL)),
  CONSTRAINT tarefa_rotina_adm_so_rotina CHECK (NOT rotina_administrativa OR origem = 'rotina'),
  -- Prazo externo só com citação e link da base legal.
  CONSTRAINT tarefa_prazo_externo_com_base CHECK (
    prazo_externo IS NULL
    OR (length(btrim(coalesce(prazo_externo_base_legal, ''))) > 0 AND coalesce(prazo_externo_url, '') ~ '^https://')),
  CONSTRAINT tarefa_concluido_coerente CHECK ((status = 'concluido') = (concluido_em IS NOT NULL)),
  CONSTRAINT tarefa_cancelado_com_motivo CHECK (status <> 'cancelado' OR length(btrim(coalesce(cancelado_motivo, ''))) > 0)
);
CREATE INDEX tarefa_area_status_idx ON mesa.tarefa (area_id, status);
CREATE INDEX tarefa_responsavel_idx ON mesa.tarefa (responsavel_id) WHERE responsavel_id IS NOT NULL;
CREATE INDEX tarefa_iniciativa_idx ON mesa.tarefa (iniciativa_id) WHERE iniciativa_id IS NOT NULL;
CREATE INDEX tarefa_demanda_idx ON mesa.tarefa (demanda_id) WHERE demanda_id IS NOT NULL;

CREATE TABLE mesa.compartilhamento (
  tarefa_id        uuid NOT NULL REFERENCES mesa.tarefa (id),
  area_id          uuid NOT NULL REFERENCES core.area (id),
  compartilhado_por uuid NOT NULL REFERENCES core.usuario (id),
  criado_em        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tarefa_id, area_id)
);

CREATE TABLE mesa.comentario (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tarefa_id uuid NOT NULL REFERENCES mesa.tarefa (id),
  autor_id  uuid NOT NULL REFERENCES core.usuario (id),
  texto     text NOT NULL CHECK (length(btrim(texto)) > 0),
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX comentario_tarefa_idx ON mesa.comentario (tarefa_id);

-- Base do relógio de SLA e das métricas. Nunca editado, nunca apagado.
CREATE TABLE mesa.evento_tarefa (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tarefa_id uuid NOT NULL REFERENCES mesa.tarefa (id),
  de        text,
  para      text NOT NULL,
  quem      uuid REFERENCES core.usuario (id),
  quando    timestamptz NOT NULL DEFAULT clock_timestamp(),
  motivo    text
);
CREATE INDEX evento_tarefa_tarefa_idx ON mesa.evento_tarefa (tarefa_id, quando);

CREATE FUNCTION mesa.proibir_alteracao() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION '% é imutável (% bloqueado)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END
$fn$;
CREATE TRIGGER evento_tarefa_imutavel BEFORE UPDATE OR DELETE ON mesa.evento_tarefa
  FOR EACH ROW EXECUTE FUNCTION mesa.proibir_alteracao();
CREATE TRIGGER evento_tarefa_sem_truncate BEFORE TRUNCATE ON mesa.evento_tarefa
  FOR EACH STATEMENT EXECUTE FUNCTION mesa.proibir_alteracao();
CREATE TRIGGER comentario_imutavel BEFORE UPDATE OR DELETE ON mesa.comentario
  FOR EACH ROW EXECUTE FUNCTION mesa.proibir_alteracao();

-- Antes de gravar: carimbos, versão (lock otimista), conclusão e transições válidas.
CREATE FUNCTION mesa.tarefa_antes() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE v_exige_revisao boolean; v_checklist jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('backlog', 'a_fazer') THEN
      RAISE EXCEPTION 'Card novo começa em backlog ou a_fazer' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  NEW.versao := OLD.versao + 1;
  NEW.atualizado_em := now();

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT EXISTS (SELECT 1 FROM mesa.transicao_permitida t WHERE t.de = OLD.status AND t.para = NEW.status) THEN
      RAISE EXCEPTION 'Transição de status não permitida: % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'concluido' THEN
      SELECT td.exige_revisao, td.checklist_pronto INTO v_exige_revisao, v_checklist
        FROM mesa.tipo_demanda td WHERE td.id = NEW.tipo_demanda_id;
      IF coalesce(v_exige_revisao, false) AND OLD.status <> 'em_revisao' THEN
        RAISE EXCEPTION 'Este tipo de card só conclui depois de "em revisão" (nada sai sem aprovação humana)'
          USING ERRCODE = 'check_violation';
      END IF;
      IF v_checklist IS NOT NULL AND jsonb_array_length(v_checklist) > 0 AND NOT (NEW.checklist_marcado @> v_checklist) THEN
        RAISE EXCEPTION 'Checklist de pronto incompleto para este tipo de card' USING ERRCODE = 'check_violation';
      END IF;
      NEW.concluido_em := now();  -- sempre o relógio do banco: ninguém retroage a data de conclusão
    END IF;
    IF NEW.status = 'aguardando_terceiro' THEN
      NEW.sla_pausado_desde := coalesce(NEW.sla_pausado_desde, now());
    ELSIF OLD.status = 'aguardando_terceiro' THEN
      NEW.sla_pausado_desde := NULL;
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER tarefa_antes_gravar BEFORE INSERT OR UPDATE ON mesa.tarefa
  FOR EACH ROW EXECUTE FUNCTION mesa.tarefa_antes();

-- Depois de gravar: evento do card e evento de auditoria (mesmo se o serviço esquecer de registrar).
CREATE FUNCTION mesa.tarefa_depois() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_de text; v_motivo text;
BEGIN
  v_de := CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END;
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    v_motivo := nullif(current_setting('app.motivo', true), '');
    INSERT INTO mesa.evento_tarefa (tarefa_id, de, para, quem, motivo)
    VALUES (NEW.id, v_de, NEW.status, app.usuario_atual(), v_motivo);
    PERFORM auditoria.registrar(
      CASE WHEN TG_OP = 'INSERT' THEN 'tarefa.criar' ELSE 'tarefa.mover' END,
      'mesa.tarefa', NEW.id::text,
      jsonb_build_object('de', v_de, 'para', NEW.status, 'area_id', NEW.area_id));
  END IF;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER tarefa_depois_gravar AFTER INSERT OR UPDATE ON mesa.tarefa
  FOR EACH ROW EXECUTE FUNCTION mesa.tarefa_depois();

-- RLS ---------------------------------------------------------------------------------------
ALTER TABLE mesa.tarefa ENABLE ROW LEVEL SECURITY;
ALTER TABLE mesa.tarefa FORCE ROW LEVEL SECURITY;
ALTER TABLE mesa.compartilhamento ENABLE ROW LEVEL SECURITY;
ALTER TABLE mesa.comentario ENABLE ROW LEVEL SECURITY;
ALTER TABLE mesa.evento_tarefa ENABLE ROW LEVEL SECURITY;

DO $bloco$
BEGIN
  EXECUTE format('CREATE POLICY tarefa_dono ON mesa.tarefa TO %I USING (true) WITH CHECK (true)', current_user);
END
$bloco$;

CREATE POLICY tarefa_ler ON mesa.tarefa FOR SELECT TO app_api USING (
  app.tem_papel('chefia') OR app.tem_papel('deputado')
  OR area_id = ANY (app.minhas_areas())
  OR responsavel_id = app.usuario_atual()
  OR EXISTS (SELECT 1 FROM mesa.compartilhamento c
              WHERE c.tarefa_id = tarefa.id AND c.area_id = ANY (app.minhas_areas())));

CREATE POLICY tarefa_inserir ON mesa.tarefa FOR INSERT TO app_api
  WITH CHECK (app.pode_escrever_area(area_id) AND criado_por = app.usuario_atual());

CREATE POLICY tarefa_escrever ON mesa.tarefa FOR UPDATE TO app_api
  USING (app.pode_escrever_area(area_id))
  WITH CHECK (app.pode_escrever_area(area_id) AND (status <> 'concluido' OR app.pode_concluir_area(area_id)));

CREATE POLICY tarefa_worker ON mesa.tarefa FOR ALL TO app_worker USING (true) WITH CHECK (true);

-- Ver o compartilhamento: a própria área com quem foi compartilhado, a área dona do card, chefia e deputado.
-- Atenção: esta política NÃO pode consultar mesa.tarefa diretamente, porque tarefa_ler consulta compartilhamento
-- e o Postgres recusa a recursão entre políticas. O auxiliar SECURITY DEFINER quebra o ciclo.
CREATE FUNCTION mesa.area_da_tarefa(p_tarefa uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$ SELECT t.area_id FROM mesa.tarefa t WHERE t.id = p_tarefa $fn$;

CREATE POLICY compartilhamento_ler ON mesa.compartilhamento FOR SELECT TO app_api USING (
  area_id = ANY (app.minhas_areas())
  OR mesa.area_da_tarefa(tarefa_id) = ANY (app.minhas_areas())
  OR app.tem_papel('chefia') OR app.tem_papel('deputado'));
-- Compartilhar: só quem pode escrever na área dona do card.
CREATE POLICY compartilhamento_inserir ON mesa.compartilhamento FOR INSERT TO app_api WITH CHECK (
  compartilhado_por = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = compartilhamento.tarefa_id AND app.pode_escrever_area(t.area_id)));
CREATE POLICY compartilhamento_worker ON mesa.compartilhamento FOR ALL TO app_worker USING (true) WITH CHECK (true);

CREATE POLICY comentario_ler ON mesa.comentario FOR SELECT TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = comentario.tarefa_id));
CREATE POLICY comentario_inserir ON mesa.comentario FOR INSERT TO app_api WITH CHECK (
  autor_id = app.usuario_atual()
  AND EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = comentario.tarefa_id));
CREATE POLICY comentario_worker ON mesa.comentario FOR ALL TO app_worker USING (true) WITH CHECK (true);

CREATE POLICY evento_tarefa_ler ON mesa.evento_tarefa FOR SELECT TO app_api USING (
  EXISTS (SELECT 1 FROM mesa.tarefa t WHERE t.id = evento_tarefa.tarefa_id));
CREATE POLICY evento_tarefa_worker ON mesa.evento_tarefa FOR SELECT TO app_worker USING (true);

-- Catálogo (SLA, tipos, transições): leitura geral, escrita só da chefia.
ALTER TABLE mesa.politica_sla ENABLE ROW LEVEL SECURITY;
CREATE POLICY politica_sla_ler ON mesa.politica_sla FOR SELECT TO app_api, app_worker USING (true);
CREATE POLICY politica_sla_escrever ON mesa.politica_sla FOR UPDATE TO app_api
  USING (app.tem_papel('chefia')) WITH CHECK (app.tem_papel('chefia'));
CREATE POLICY politica_sla_inserir ON mesa.politica_sla FOR INSERT TO app_api WITH CHECK (app.tem_papel('chefia'));

REVOKE ALL ON ALL TABLES IN SCHEMA mesa FROM PUBLIC;
GRANT SELECT ON mesa.tipo_demanda, mesa.transicao_permitida TO app_api, app_worker;
GRANT SELECT, INSERT, UPDATE ON mesa.politica_sla TO app_api;
GRANT SELECT ON mesa.politica_sla TO app_worker;
GRANT SELECT, INSERT, UPDATE ON mesa.tarefa TO app_api, app_worker;       -- sem DELETE: cancelar é um status
GRANT SELECT, INSERT ON mesa.compartilhamento, mesa.comentario TO app_api, app_worker;
GRANT SELECT ON mesa.evento_tarefa TO app_api, app_worker;                 -- gravado só pelo gatilho
GRANT EXECUTE ON FUNCTION mesa.area_da_tarefa(uuid) TO app_api, app_worker;

-- Esforço GIP por bandeira. O sistema guarda as duas contas do denominador:
--   principal = exclui rotinas administrativas (decisão de 28/11/2026); total = inclui tudo.
-- Pontos: P=1, M=3, G=8, só de cards concluídos dentro do ciclo. Bandeira herdada pela iniciativa ou pela demanda.
CREATE VIEW gip.v_esforco_bandeira WITH (security_invoker = true) AS
WITH base AS (
  SELECT c.id AS ciclo_id,
         COALESCE(p1.bandeira_id, p2.bandeira_id) AS bandeira_id,
         CASE t.tamanho WHEN 'P' THEN 1 WHEN 'M' THEN 3 ELSE 8 END AS pontos,
         (t.origem = 'rotina' AND t.rotina_administrativa) AS rotina_adm
    FROM mesa.tarefa t
    JOIN gip.ciclo c ON (t.concluido_em AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN c.inicio AND c.fim
    LEFT JOIN gip.iniciativa i ON i.id = t.iniciativa_id
    LEFT JOIN gip.pauta p1 ON p1.id = i.pauta_id
    LEFT JOIN atendimento.demanda d ON d.id = t.demanda_id
    LEFT JOIN gip.pauta p2 ON p2.id = d.pauta_id
   WHERE t.status = 'concluido'
), den AS (
  SELECT ciclo_id,
         sum(pontos) FILTER (WHERE NOT rotina_adm)::integer AS den_principal,
         sum(pontos)::integer AS den_total
    FROM base GROUP BY ciclo_id
)
SELECT b.ciclo_id,
       b.bandeira_id,
       bd.nome AS bandeira,
       coalesce(bd.ativa, false) AS bandeira_ativa,
       sum(b.pontos)::integer AS pontos,
       d.den_principal,
       d.den_total,
       round(100.0 * sum(b.pontos) / nullif(d.den_principal, 0), 1) AS pct_principal,
       round(100.0 * sum(b.pontos) / nullif(d.den_total, 0), 1) AS pct_total
  FROM base b
  JOIN den d ON d.ciclo_id = b.ciclo_id
  LEFT JOIN gip.bandeira bd ON bd.id = b.bandeira_id
 WHERE NOT b.rotina_adm
 GROUP BY b.ciclo_id, b.bandeira_id, bd.nome, bd.ativa, d.den_principal, d.den_total;

-- Meta de cerca de 70 por cento do esforço nas bandeiras ativas (no máximo 3).
CREATE VIEW gip.v_esforco_ciclo WITH (security_invoker = true) AS
SELECT ciclo_id,
       max(den_principal) AS den_principal,
       max(den_total) AS den_total,
       coalesce(sum(pontos) FILTER (WHERE bandeira_ativa), 0)::integer AS pontos_bandeiras_ativas,
       round(100.0 * coalesce(sum(pontos) FILTER (WHERE bandeira_ativa), 0) / nullif(max(den_principal), 0), 1) AS pct_principal,
       round(100.0 * coalesce(sum(pontos) FILTER (WHERE bandeira_ativa), 0) / nullif(max(den_total), 0), 1) AS pct_total
  FROM gip.v_esforco_bandeira
 GROUP BY ciclo_id;

-- Monitor do limite de WIP (3 por pessoa). A trava e a exceção com coordenador ficam no serviço.
CREATE VIEW mesa.v_wip_por_pessoa WITH (security_invoker = true) AS
SELECT responsavel_id, count(*)::integer AS em_andamento
  FROM mesa.tarefa
 WHERE status = 'em_andamento' AND responsavel_id IS NOT NULL
 GROUP BY responsavel_id;
GRANT SELECT ON mesa.v_wip_por_pessoa TO app_api, app_worker;

-- ---------------------------------------------------------------------------------------------
-- 8. gip: RLS e grants
--    v0: lê chefia, deputado, coordenador e assessor. Chefia escreve tudo. Coordenador e assessor propõem.
--    A matriz papel x ação x recurso completa vira teste na S2.
-- ---------------------------------------------------------------------------------------------
DO $bloco$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ciclo', 'bandeira', 'pauta', 'iniciativa', 'fonte', 'iniciativa_fonte', 'ator', 'iniciativa_ator',
                            'registro_preditor', 'eixo', 'instrumento', 'diagnostico'] LOOP
    EXECUTE format('ALTER TABLE gip.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON gip.%I FOR SELECT TO app_api USING (
        app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.tem_papel_area(ARRAY['coordenador', 'assessor']))$p$,
        t || '_ler', t);
    EXECUTE format('CREATE POLICY %I ON gip.%I FOR ALL TO app_worker USING (true) WITH CHECK (true)', t || '_worker', t);
  END LOOP;

  -- escrita da chefia
  FOREACH t IN ARRAY ARRAY['ciclo', 'bandeira', 'fonte', 'iniciativa_fonte', 'ator', 'iniciativa_ator', 'registro_preditor',
                            'eixo', 'instrumento', 'diagnostico'] LOOP
    EXECUTE format($p$CREATE POLICY %I ON gip.%I FOR INSERT TO app_api WITH CHECK (app.tem_papel('chefia'))$p$, t || '_inserir', t);
    EXECUTE format($p$CREATE POLICY %I ON gip.%I FOR UPDATE TO app_api USING (app.tem_papel('chefia')) WITH CHECK (app.tem_papel('chefia'))$p$, t || '_atualizar', t);
  END LOOP;
END
$bloco$;

-- Pauta e iniciativa: chefia escreve; o deputado aprova; coordenador e assessor propõem (status inicial).
CREATE POLICY pauta_inserir ON gip.pauta FOR INSERT TO app_api WITH CHECK (
  criado_por = app.usuario_atual()
  AND (app.tem_papel('chefia') OR (status = 'proposta' AND app.tem_papel_area(ARRAY['coordenador', 'assessor']))));
CREATE POLICY pauta_atualizar ON gip.pauta FOR UPDATE TO app_api
  USING (app.tem_papel('chefia') OR app.tem_papel('deputado'))
  WITH CHECK (app.tem_papel('chefia') OR app.tem_papel('deputado'));
CREATE POLICY iniciativa_inserir ON gip.iniciativa FOR INSERT TO app_api WITH CHECK (
  criado_por = app.usuario_atual()
  AND (app.tem_papel('chefia') OR (status = 'planejada' AND app.tem_papel_area(ARRAY['coordenador', 'assessor']))));
CREATE POLICY iniciativa_atualizar ON gip.iniciativa FOR UPDATE TO app_api
  USING (app.tem_papel('chefia') OR (area_id = ANY (app.minhas_areas()) AND app.tem_papel_area(ARRAY['coordenador'])))
  WITH CHECK (app.tem_papel('chefia') OR (area_id = ANY (app.minhas_areas()) AND app.tem_papel_area(ARRAY['coordenador'])));

-- Autoavaliação: participam chefia, deputado, coordenador e assessor.
DO $bloco$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['autoavaliacao', 'autoavaliacao_participante', 'autoavaliacao_resposta', 'autoavaliacao_item'] LOOP
    EXECUTE format('ALTER TABLE gip.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON gip.%I FOR SELECT TO app_api USING (
        app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.tem_papel_area(ARRAY['coordenador', 'assessor']))$p$,
        t || '_ler', t);
    EXECUTE format('CREATE POLICY %I ON gip.%I FOR ALL TO app_worker USING (true) WITH CHECK (true)', t || '_worker', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['autoavaliacao', 'autoavaliacao_participante', 'autoavaliacao_resposta'] LOOP
    EXECUTE format($p$CREATE POLICY %I ON gip.%I FOR INSERT TO app_api WITH CHECK (
        app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.tem_papel_area(ARRAY['coordenador', 'assessor']))$p$,
        t || '_inserir', t);
    EXECUTE format($p$CREATE POLICY %I ON gip.%I FOR UPDATE TO app_api USING (
        app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.tem_papel_area(ARRAY['coordenador', 'assessor']))
        WITH CHECK (app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.tem_papel_area(ARRAY['coordenador', 'assessor']))$p$,
        t || '_atualizar', t);
  END LOOP;
END
$bloco$;

REVOKE ALL ON ALL TABLES IN SCHEMA gip FROM PUBLIC;
GRANT SELECT ON ALL TABLES IN SCHEMA gip TO app_api, app_worker;
GRANT INSERT, UPDATE ON gip.ciclo, gip.bandeira, gip.pauta, gip.iniciativa, gip.fonte, gip.ator, gip.registro_preditor,
  gip.eixo, gip.instrumento, gip.diagnostico, gip.autoavaliacao, gip.autoavaliacao_resposta TO app_api;
GRANT INSERT ON gip.iniciativa_fonte, gip.iniciativa_ator, gip.autoavaliacao_participante TO app_api;
GRANT INSERT, UPDATE ON gip.iniciativa_fonte, gip.iniciativa_ator TO app_worker;
GRANT DELETE ON gip.autoavaliacao_resposta, gip.autoavaliacao_participante TO app_api;
-- Os textos dos 15 itens entram por seed (rodado pelo dono das tabelas), não pela aplicação.

DO $bloco$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['autoavaliacao_participante', 'autoavaliacao_resposta'] LOOP
    EXECUTE format($p$CREATE POLICY %I ON gip.%I FOR DELETE TO app_api USING (
        app.tem_papel('chefia') OR app.tem_papel('deputado') OR app.tem_papel_area(ARRAY['coordenador', 'assessor']))$p$,
        t || '_apagar', t);
  END LOOP;
END
$bloco$;

-- app_intake: só enxerga o necessário para receber o formulário (atendimento.entrada e auditoria.registrar).
-- Nenhum acesso a core, gip ou mesa. app_auditor: só auditoria.
