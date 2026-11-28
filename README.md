# Gabinete: plataforma (Onda 0)

Monorepo do sistema do gabinete. **Nenhum dado real entra aqui antes do portão de segurança (OWASP ASVS 5.0.0 nível 2).**
Tudo neste repositório roda com dados sintéticos (`@exemplo.invalid`).

## Estrutura

```
infra/            compose.yaml (esqueleto local), dex/ (IdP de DEV), db/init/ (papéis e bancos de DEV)
db/               Alembic + SQL das migrations, seeds, testes de banco
  migrations/sql/0001_base.sql     esquemas core, gip, mesa, atendimento, auditoria (RLS + cadeia de hash)
  seeds/0000_referencia.sql        SLA e tipos de card (propostas internas, a calibrar)
  seeds/0001_sintetico.sql         usuários e ciclo FICTÍCIOS (só dev/teste)
  tests/                           63 testes de segurança e regras do banco
apps/api/         FastAPI (/healthz, /readyz, cabeçalhos de segurança)
docs/adr/         decisões de arquitetura (uma por arquivo)
```

## Subir tudo com Docker (S1)

```bash
cp infra/.env.example infra/.env        # troque POSTGRES_PASSWORD
docker compose -f infra/compose.yaml --env-file infra/.env up --build
curl -s localhost:8000/readyz           # {"status":"pronto"}
```

O serviço `migrate` aplica a migration e o seed sintético e termina; só então a `api` sobe.
Portas ficam em `127.0.0.1`. Para zerar o banco local: `docker compose -f infra/compose.yaml down -v`.

## Rodar sem Docker

Precisa de Python 3.14 e [uv](https://docs.astral.sh/uv/).

```bash
cd apps/api && uv sync --frozen
uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest
```

Testes de banco (precisam de um Postgres com um superusuário de teste; o banco `gabinete_test` é recriado a cada rodada):

```bash
export GABINETE_TEST_PG="host=localhost port=5432 user=postgres password=... dbname=postgres"
cd db/tests && uv run --project ../../apps/api pytest
```

Migrations à mão (a URL fica só na variável de ambiente, nunca no `alembic.ini`):

```bash
export DATABASE_URL_MIGRATOR=postgresql+psycopg://app_migrator:dev-migrator@localhost:5432/gabinete
uv run --project apps/api alembic -c db/alembic.ini upgrade head
uv run --project apps/api python db/aplicar_seeds.py --sintetico
```

## Regras que o código precisa respeitar

- **GIP é a espinha:** bandeira → pauta → iniciativa → tarefas. Bandeira e pauta são tabelas diferentes. O sistema nunca sugere bandeira.
- **RLS é rede de segurança, não o único controle.** `app_api`/`app_worker`/`app_intake` nunca são superusuário nem `BYPASSRLS`. O BFF grava só o ID do usuário na transação (`set_config('app.usuario_id', ..., true)`); áreas e papéis o banco calcula.
- **Auditoria imutável:** ninguém grava direto em `auditoria.evento`; só `auditoria.registrar()`. `auditoria.verificar_cadeia()` denuncia adulteração.
- **Contato de cidadão** só sai por `atendimento.ver_contato()`, que registra quem leu.
- **Nada sai para cidadão ou registro público sem aprovação humana** (status `em_revisao` obrigatório nos tipos que saem do gabinete).
- **Separação institucional × eleitoral:** `mesa.tarefa.finalidade` só aceita `institucional`.

## O que ainda NÃO foi validado

- O Docker Compose e o Dex não foram executados no ambiente onde isto foi escrito (sem daemon Docker). Foram validados: YAML, digests das imagens, entrypoint/volume do Postgres 18 e do Dex lidos do registry.
- A migration e os testes rodaram em **PostgreSQL 16.2**; o alvo é o 18. Rode a suíte no Postgres 18 do compose na S1.
- Portabilidade para Azure Database for PostgreSQL (papéis, `CREATE ROLE`, `ALTER DEFAULT PRIVILEGES` e dono do banco) fica para a S6.
