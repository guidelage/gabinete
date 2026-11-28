-- Somente DESENVOLVIMENTO LOCAL. Rodado pelo entrypoint do Postgres, na primeira criação do volume.
-- Em staging e produção os papéis são criados pelo Terraform, com senha vinda do Key Vault.
-- As senhas abaixo são públicas de propósito: nunca as reutilize em outro ambiente.

-- Dono dos objetos e executor das migrations. Não é superusuário.
CREATE ROLE app_migrator LOGIN PASSWORD 'dev-migrator' CREATEROLE NOSUPERUSER NOBYPASSRLS;

-- Papéis de aplicação. Sem SUPERUSER, sem BYPASSRLS, sem CREATEROLE.
CREATE ROLE app_api     LOGIN PASSWORD 'dev-api'     NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
CREATE ROLE app_worker  LOGIN PASSWORD 'dev-worker'  NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
CREATE ROLE app_intake  LOGIN PASSWORD 'dev-intake'  NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
CREATE ROLE app_auditor LOGIN PASSWORD 'dev-auditor' NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
