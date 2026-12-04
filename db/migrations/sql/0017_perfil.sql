-- 0017_perfil: nome de exibição e foto de avatar de cada pessoa (ADR 0007).
--
-- `core.usuario` NÃO muda (ninguém altera o próprio registro: só o admin de identidade escreve nela, e nunca na linha
-- dele mesmo; é o que sustenta a regra E3 do STRIDE). O que a pessoa escolhe fica numa tabela à parte, `core.perfil`,
-- com uma linha por usuário, criada na primeira vez que a pessoa mexe no perfil (sem linha = sem apelido e sem foto):
--   - `nome_exibicao`: como a pessoa quer ser vista (card, comentário, histórico). NULL = usa `core.usuario.nome`, que
--     segue sendo o nome institucional, somente leitura para ela. Texto curto e restrito (letras latinas, espaço, ponto,
--     apóstrofo e hífen), para não virar disfarce (homóglifos de outro alfabeto, invisíveis, direção);
--   - `nome_canonico`: o nome reduzido ao que importa para comparar (sem caixa, sem acento, sem pontuação), mantido
--     pelo gatilho. Dele sai a unicidade: ninguém usa o nome de exibição de outra pessoa, nem o nome institucional dela,
--     por mais que mude a caixa ou o acento. Não depende de extensão (`unaccent` não está garantida no Postgres
--     gerenciado da Azure): é só `normalize()` e `lower()` do próprio PostgreSQL, a mesma base da 0015;
--   - `avatar_chave`/`avatar_sha256`/`avatar_versao`: a foto vive no storage (objeto opaco, UUID aleatório, WebP
--     256x256 sem EXIF, gerado pela API); aqui ficam só a chave, o sha256 e a versão. A versão sobe a cada troca e a cada
--     remoção, pelo gatilho (o cliente não escolhe), e entra na URL (`/pessoas/{id}/avatar?v=N`): trocou ou removeu, a
--     URL muda e o cache do navegador não serve a foto velha.
--
-- Quem pode o quê: todo usuário autenticado LÊ todas as linhas (nome e foto aparecem para a equipe inteira, como o nome
-- em `core.usuario` já aparece). Cada pessoa INSERE e ATUALIZA só a própria linha; ninguém apaga. O `app_worker` não
-- recebe acesso (nenhuma tarefa de fundo precisa de nome de exibição ainda).
--
-- Teto: 10 fotos novas por pessoa em 60 minutos (processar imagem custa CPU; a API tem o semáforo, este é o freio
-- que vale mesmo se alguém contornar a API). Remover não conta.
--
-- Auditoria, só com ids (nunca o nome nem a foto):
--   - perfil.nome_alterar: definiu ou limpou o nome de exibição;
--   - perfil.avatar_trocar e perfil.avatar_remover.

-- Forma canônica de um nome, para comparar ------------------------------------------------------------------------
-- NFKD separa a letra do acento (e achata variantes de compatibilidade, como letra de largura total); tira os acentos
-- combinantes (U+0300 a U+036F), o ponto, o apóstrofo (reto e curvo) e o hífen; junta espaços; minúsculas.
CREATE FUNCTION core.nome_canonico(p_nome text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT btrim(regexp_replace(
           lower(regexp_replace(normalize(p_nome, NFKD), '[\u0300-\u036f.''\u2019-]', '', 'g') COLLATE "pg_c_utf8"),
           '\s+', ' ', 'g'))
$fn$;
REVOKE ALL ON FUNCTION core.nome_canonico(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.nome_canonico(text) TO app_api;

-- Nomes que só o sistema pode usar (já na forma canônica): fazem a pessoa passar por conta de serviço, papel ou
-- pelo próprio produto.
CREATE FUNCTION core.nome_reservado(p_canonico text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT p_canonico IN ('sistema', 'servico', 'admin', 'administrador', 'administradora', 'administracao',
                        'auditoria', 'auditor', 'auditora', 'suporte', 'seguranca', 'gabinete', 'deputado',
                        'deputada', 'chefia', 'anonimo', 'ninguem', 'equipe', 'sem nome')
$fn$;
REVOKE ALL ON FUNCTION core.nome_reservado(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.nome_reservado(text) TO app_api;

CREATE TABLE core.perfil (
  usuario_id    uuid PRIMARY KEY REFERENCES core.usuario (id),
  nome_exibicao text,
  -- Mantido pelo gatilho `perfil_antes`; o cliente não escreve.
  nome_canonico text,
  avatar_chave  uuid,
  avatar_sha256 bytea,
  avatar_versao integer NOT NULL DEFAULT 0,
  -- Janela do teto de trocas (mantida pelo gatilho).
  avatar_janela_inicio timestamptz,
  avatar_trocas integer NOT NULL DEFAULT 0,
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  -- 2 a 60 caracteres; começa por letra; sem espaço nas pontas nem repetido. Só letras latinas (ASCII, Latin-1 e
  -- Latin Estendido-A: U+00C0 a U+017F, sem × e ÷), espaço, ponto, apóstrofo reto ou curvo e hífen. Sem dígito, sem
  -- controle, sem invisível, sem combinante (a API normaliza para NFC; decomposto cai aqui) e sem outro alfabeto.
  CONSTRAINT perfil_nome_exibicao_valido CHECK (
    nome_exibicao IS NULL OR (
      char_length(nome_exibicao) BETWEEN 2 AND 60
      AND nome_exibicao ~ '^[A-Za-zÀ-ÖØ-öø-\u017f]'
      AND nome_exibicao ~ '^[A-Za-zÀ-ÖØ-öø-\u017f .''\u2019-]+$'
      AND nome_exibicao = btrim(nome_exibicao)
      AND nome_exibicao !~ '  ')),
  CONSTRAINT perfil_nome_canonico_coerente CHECK ((nome_exibicao IS NULL) = (nome_canonico IS NULL)),
  CONSTRAINT perfil_nome_nao_reservado CHECK (nome_canonico IS NULL OR NOT core.nome_reservado(nome_canonico)),
  CONSTRAINT perfil_avatar_coerente CHECK ((avatar_chave IS NULL) = (avatar_sha256 IS NULL)),
  CONSTRAINT perfil_avatar_sha256_valido CHECK (avatar_sha256 IS NULL OR octet_length(avatar_sha256) = 32),
  CONSTRAINT perfil_avatar_versao_valida CHECK (avatar_versao >= 0 AND avatar_trocas >= 0)
);
-- Unicidade sem caixa e sem acento: é o índice sobre a coluna canônica (vários NULL convivem).
CREATE UNIQUE INDEX perfil_nome_canonico_uq ON core.perfil (nome_canonico);
CREATE UNIQUE INDEX perfil_avatar_chave_uq ON core.perfil (avatar_chave);
COMMENT ON TABLE core.perfil IS
  'Nome de exibição e foto de cada pessoa. core.usuario não muda: o nome institucional segue somente leitura. Auditoria só com ids.';
COMMENT ON COLUMN core.perfil.nome_exibicao IS
  'Como a pessoa quer ser vista. Dado pessoal: nunca vai para log nem auditoria. NULL = usa core.usuario.nome.';
COMMENT ON COLUMN core.perfil.avatar_versao IS
  'Sobe a cada troca e a cada remoção (gatilho). Entra na URL da foto, então o cache do navegador não serve foto velha.';

-- Gatilho de antes: canônico, unicidade contra o nome institucional alheio, versão e teto de trocas ------------------
CREATE FUNCTION core.perfil_antes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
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
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION core.perfil_antes() FROM PUBLIC;
CREATE TRIGGER perfil_antes BEFORE INSERT OR UPDATE ON core.perfil
  FOR EACH ROW EXECUTE FUNCTION core.perfil_antes();

-- Auditoria: só ids e o tipo da mudança --------------------------------------------------------------------------
CREATE FUNCTION core.auditar_perfil() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE v_nome_antes text; v_chave_antes uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_nome_antes := OLD.nome_exibicao;
    v_chave_antes := OLD.avatar_chave;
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
CREATE TRIGGER perfil_auditar AFTER INSERT OR UPDATE ON core.perfil
  FOR EACH ROW EXECUTE FUNCTION core.auditar_perfil();

-- RLS: todos leem; cada um escreve só a própria linha; ninguém apaga -----------------------------------------------
ALTER TABLE core.perfil ENABLE ROW LEVEL SECURITY;
CREATE POLICY perfil_ler ON core.perfil FOR SELECT TO app_api USING (true);
CREATE POLICY perfil_inserir ON core.perfil FOR INSERT TO app_api WITH CHECK (usuario_id = app.usuario_atual());
CREATE POLICY perfil_atualizar ON core.perfil FOR UPDATE TO app_api
  USING (usuario_id = app.usuario_atual()) WITH CHECK (usuario_id = app.usuario_atual());

REVOKE ALL ON core.perfil FROM PUBLIC;
GRANT SELECT ON core.perfil TO app_api;
GRANT INSERT (usuario_id, nome_exibicao, avatar_chave, avatar_sha256) ON core.perfil TO app_api;
GRANT UPDATE (nome_exibicao, avatar_chave, avatar_sha256) ON core.perfil TO app_api;

-- A pessoa como a tela a vê: nome (de exibição ou institucional) e a versão da foto -------------------------------
-- security_invoker: a RLS das duas tabelas vale para quem consulta. `avatar_versao` só vem preenchida quando há foto,
-- e é com ela que a tela monta /pessoas/{id}/avatar?v=N. O e-mail não entra aqui de propósito.
CREATE VIEW core.pessoa WITH (security_invoker = true) AS
SELECT u.id,
       coalesce(p.nome_exibicao, u.nome) AS nome,
       u.nome AS nome_institucional,
       u.ativo,
       CASE WHEN p.avatar_chave IS NOT NULL THEN p.avatar_versao END AS avatar_versao
  FROM core.usuario u
  LEFT JOIN core.perfil p ON p.usuario_id = u.id;
COMMENT ON VIEW core.pessoa IS
  'Nome como a pessoa quer ser vista (coalesce de core.perfil.nome_exibicao e core.usuario.nome) e a versão da foto. Sem e-mail.';
REVOKE ALL ON core.pessoa FROM PUBLIC;
GRANT SELECT ON core.pessoa TO app_api;
