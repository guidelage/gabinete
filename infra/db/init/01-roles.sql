-- Somente DESENVOLVIMENTO LOCAL. Rodado pelo entrypoint do Postgres, na primeira criação do volume, e de novo a cada
-- `docker compose up` pelo serviço `papeis`, que dá a um volume antigo os papéis que surgiram depois (ex.: o
-- app_notificador, da migration 0019). Por isso é idempotente: cria o que falta e reafirma login, senha e atributos.
-- Em staging e produção os papéis são criados pelo Terraform, com senha vinda do Key Vault.
-- As senhas abaixo são públicas de propósito: nunca as reutilize em outro ambiente.
--
-- app_migrator: dono dos objetos e executor das migrations; não é superusuário.
-- Os demais são papéis de aplicação: nunca recebem superusuário, BYPASSRLS, criação de papel nem de banco.
DO $bloco$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('app_migrator',    'dev-migrator',    true),
      ('app_api',         'dev-api',         false),
      ('app_worker',      'dev-worker',      false),
      ('app_notificador', 'dev-notificador', false),
      ('app_intake',      'dev-intake',      false),
      ('app_auditor',     'dev-auditor',     false)) AS v (nome, senha, gere_papeis)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.nome) THEN
      EXECUTE format('CREATE ROLE %I', r.nome);
    END IF;
    EXECUTE format('ALTER ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS NOCREATEDB %s',
                   r.nome, r.senha, CASE WHEN r.gere_papeis THEN 'CREATEROLE' ELSE 'NOCREATEROLE' END);
  END LOOP;
END
$bloco$;
