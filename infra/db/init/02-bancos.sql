-- Somente DESENVOLVIMENTO LOCAL. O banco "gabinete" já é criado pela variável POSTGRES_DB do compose.
-- O banco do acervo (dado público) fica separado: nunca recebe dado de cidadão nem do gabinete.

ALTER DATABASE gabinete OWNER TO app_migrator;
REVOKE ALL ON DATABASE gabinete FROM PUBLIC;
GRANT CONNECT ON DATABASE gabinete TO app_migrator, app_api, app_worker, app_notificador, app_intake, app_auditor;

CREATE DATABASE acervo OWNER app_migrator;
REVOKE ALL ON DATABASE acervo FROM PUBLIC;
