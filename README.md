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
.github/workflows/ ci.yml (lint, tipos, testes no Postgres 18) e seguranca.yml (gitleaks, Semgrep, Trivy, SBOM)
.semgrep/         regras próprias do Semgrep (auditoria, contato de cidadão, papéis sem superpoderes)
```

## CI

- `ci.yml`, em todo PR e push na `main`: `ruff check`, `ruff format --check`, `mypy --strict`, os 63 testes de banco e os 9 da API contra um Postgres 18 com o mesmo digest do compose. Mudança só em Markdown, `docs/` ou `plano/` não roda.
- `seguranca.yml`, em todo PR, push na `main` e toda segunda às 06:00: gitleaks no histórico inteiro, Semgrep (registry + `.semgrep/`), Trivy em `uv.lock`, `Dockerfile.dev` e na imagem da API, e o SBOM CycloneDX do Syft anexado como artefato (`sbom-cyclonedx`).
- Actions fixadas por SHA de commit e scanners por digest. Para atualizar, troque SHA e comentário de versão juntos.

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

Sem `GABINETE_TEST_PG`, os testes de banco são pulados. Com `GABINETE_EXIGIR_BANCO=1`, que o CI define, a falta do banco vira erro: um pulo silencioso não pode passar por verde.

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

## Validado em 28/11/2026

- `docker compose up` em Windows 11 com Docker Desktop 4.100.1: `db` (PostgreSQL 18.7), `migrate`, `api` (`/healthz` e `/readyz` em 200) e `dex` (discovery OIDC em 200; precisou de `tmpfs` em `/tmp`, PR #1).
- Migration 0001 e os 63 testes de banco verdes no **PostgreSQL 18.7**, inclusive num Postgres novo sem os scripts de `infra/db/init` (o conftest cria os papéis). Os 9 testes da API verdes, com o `/readyz` contra o banco real como `app_api`. `ruff` e `mypy --strict` limpos.
- Workflows do CI: `actionlint` (com shellcheck) sem erros. Os passos de `ci.yml` e os scanners de `seguranca.yml` rodaram localmente com as mesmas versões, imagens e digests, como usuário sem privilégio.

## O que ainda NÃO foi validado

- Execução dos workflows no próprio GitHub: a primeira é a do PR que os introduziu.
- Fluxo OIDC de ponta a ponta (login no Dex): depende do BFF da S2.
- Portabilidade para Azure Database for PostgreSQL (papéis, `CREATE ROLE`, `ALTER DEFAULT PRIVILEGES` e dono do banco) fica para a S6.

## Pendências conhecidas

- **Dex sem healthcheck** no compose: aparece como "Up", não "healthy". Criar quando o BFF depender dele (S2).
- **PKCE só com S256:** o discovery do Dex anuncia `plain` além de `S256`. O BFF da S2 sempre envia e exige `S256`; vale também restringir no IdP, se ele permitir.
- **Atualização automática** de Actions, imagens e `uv.lock` por PR (Dependabot), como pede o plano.
- O `Dockerfile.dev` atualiza a `libzstd1` à parte (CVE-2026-124851). Remover essa linha quando um digest novo da `python:3.14-slim` já trouxer a correção.
- `ruff` e `mypy` ainda não cobrem o Python de `db/` (testes, `aplicar_seeds.py`, `migrations/env.py`).
- O Semgrep não lê `apps/api/Dockerfile.dev` (só reconhece `Dockerfile` e `*.dockerfile`); o Trivy cobre esse arquivo.
- O Trivy em `uv.lock` ignora as dependências de desenvolvimento; elas entram no scan da imagem dev, que as instala.
- Proteção da `main` com checks obrigatórios: configurar no GitHub depois do primeiro CI verde. Atenção: com `paths-ignore`, um PR só de documentação não roda o `ci.yml`, então ele não pode ser check obrigatório sem ajuste.
