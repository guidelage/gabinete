#!/usr/bin/env bash
# Portão determinístico da skill /pre-pr: roda só o que o branch alterou, mais Semgrep e gitleaks, e grava em .pre-pr/ o diff
# que o subagente revisor-pr lê. Para na primeira falha. Roda no Git Bash (Windows) e no Linux, a partir de qualquer pasta.
#
#   bash scripts/pre_pr_portao.sh           portão completo
#   bash scripts/pre_pr_portao.sh --diff    só gera .pre-pr/ e a classificação de risco
#   bash scripts/pre_pr_portao.sh --plano   lê caminhos da entrada e só diz o risco e os estágios (usado pelo teste)
#   BASE=<ref> bash scripts/pre_pr_portao.sh   compara com outra base (padrão: origin/main)
#
# Python (ruff, mypy, pytest) roda dentro da imagem gabinete-api-dev, contra o Postgres do compose local, SEMPRE no banco
# descartável gabinete_test. O apps/web roda no host. Semgrep e gitleaks usam as imagens fixadas no seguranca.yml.
set -euo pipefail
export MSYS_NO_PATHCONV=1

cd "$(git rev-parse --show-toplevel)"
RAIZ="$(pwd -W 2>/dev/null || pwd)"
BASE="${BASE:-origin/main}"

passo() { printf '\n== %s\n' "$*"; }
falha() { printf 'PORTAO REPROVADO: %s\n' "$*" >&2; exit 1; }

MODO="${1:-}"
if [ "$MODO" = "--plano" ]; then
  mapfile -t MUDOU
  ORIGEM=""
else
  git rev-parse --verify -q "$BASE" >/dev/null || falha "base $BASE não existe (rode git fetch origin)"
  [ -z "$(git status --porcelain)" ] || falha "há mudança sem commit: o portão e o revisor leem só o que está em commit"
  # --no-renames: arquivo movido aparece também no caminho antigo.
  mapfile -t MUDOU < <(git diff --name-only --no-renames "$BASE...HEAD")
  ORIGEM="$(git merge-base "$BASE" HEAD)"
  [ "${#MUDOU[@]}" -gt 0 ] || falha "nada mudou em relação a $BASE"
fi
mudou() { printf '%s\n' "${MUDOU[@]}" | grep -Eq "$1"; }

if [ "$MODO" != "--plano" ]; then
  passo "diff para o revisor (.pre-pr/)"
  rm -rf .pre-pr && mkdir .pre-pr
  SEM_LOCK=(':(exclude,glob)**/uv.lock' ':(exclude,glob)**/pnpm-lock.yaml')
  TESTES=(':(glob)**/tests/**' ':(glob)**/*.test.*' ':(glob)**/__snapshots__/**' ':(glob)**/conftest.py' ':(glob)**/pytest.ini'
      db/tests/matriz_privilegios.json .github .semgrep)
  git diff "$BASE...HEAD" -- . "${SEM_LOCK[@]}" > .pre-pr/diff.patch
  git diff --name-status "$BASE...HEAD" > .pre-pr/arquivos.txt
  git diff "$BASE...HEAD" -- "${TESTES[@]}" > .pre-pr/testes.patch
  wc -l .pre-pr/diff.patch .pre-pr/arquivos.txt .pre-pr/testes.patch
fi

passo "classificação de risco"
ALTO='^(db/migrations/|db/tests/matriz_privilegios\.json|infra/db/|apps/api/src/gabinete_api/(auth|seguranca|webhooks|worker|canais|automacoes|integracoes)/|apps/api/src/gabinete_api/.*(notificacoes|publico|entrada_automatica|config|config_cofre|main)\.py|apps/api/src/gabinete_api/(conversas/(integracoes|provedores)|agenda/(tokens|google_rotas))\.py)'
# Além do caminho, o conteúdo: código de produção que usa (ou usava, na base) hmac, compare_digest ou o pacote seguranca.
SENSIVEL='compare_digest|^[[:space:]]*(import|from)[[:space:]]+hmac\b|^[[:space:]]*(from|import)[[:space:]].*\bseguranca\b'
conteudo_sensivel() {
  [[ "$1" == *.py && "$1" != */tests/* && "$1" != db/tests/* ]] || return 1
  # Sem grep -q: com pipefail, sair no primeiro achado derruba quem escreve no pipe.
  { cat "$1" 2>/dev/null || true; [ -z "$ORIGEM" ] || git show "$ORIGEM:$1" 2>/dev/null || true; } \
    | grep -E "$SENSIVEL" >/dev/null
}
DE_RISCO=()
for caminho in "${MUDOU[@]}"; do
  if grep -Eq "$ALTO" <<<"$caminho" || conteudo_sensivel "$caminho"; then DE_RISCO+=("$caminho"); fi
done
if [ "${#DE_RISCO[@]}" -gt 0 ]; then
  echo "RISCO: ALTO"
  printf '  %s\n' "${DE_RISCO[@]}"
else
  echo "RISCO: normal"
fi
[ "$MODO" = "--diff" ] && exit 0

SQL=0; API=0; WEB=0; PY=0
mudou '^(db/|infra/db/)' && SQL=1
mudou '^(apps/api/|scripts/coletor_redes/)' && API=1
mudou '^apps/web/' && WEB=1
mudou '\.py$|(^|/)(pyproject\.toml|uv\.lock|ruff\.toml)$' && PY=1
# A API consome o banco por SQL cru: mudança só de banco também roda a suíte dela (e os db/tests recriam o gabinete_test).
BANCO=0; SUITE_API=0
[ "$API$SQL" != "00" ] && BANCO=1 SUITE_API=1
if [ "$MODO" = "--plano" ]; then
  echo "ESTAGIOS: banco=$BANCO api=$SUITE_API web=$WEB python=$PY"
  exit 0
fi

docker info >/dev/null 2>&1 || falha "Docker parado"

# Tag e digest saem do workflow: o portão local usa o mesmo scanner do CI.
imagem() { grep -E "^  $1:" .github/workflows/seguranca.yml | awk '{print $2}'; }

passo "Semgrep (regras próprias)"
# Sobre uma cópia do HEAD dentro do container: no bind mount do Windows a varredura leva minutos; assim leva segundos. O
# git init mantém o conjunto do CI (só arquivo versionado).
git archive HEAD | docker run -i --rm --network none -e HOME=/tmp "$(imagem SEMGREP_IMG)" sh -c \
  'mkdir /tmp/src && tar -x -C /tmp/src && cd /tmp/src && git init -q && git add -Af . \
   && semgrep scan --metrics=off --disable-version-check --error --quiet --config .semgrep/gabinete.yml .' \
  || falha "Semgrep"
if mudou '^\.semgrep/'; then
  echo "AVISO: .semgrep mudou. A lista exata de achados dos fixtures (seguranca.yml) só é conferida no CI."
fi

passo "gitleaks ($BASE..HEAD)"
docker run --rm --network none -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0=/repo \
  -v "$RAIZ:/repo:ro" -w /repo "$(imagem GITLEAKS_IMG)" \
  git --redact --no-banner --exit-code 1 --log-opts="$BASE..HEAD" . || falha "gitleaks"

if mudou '^scripts/pre_pr_portao'; then
  passo "teste do plano do portão"
  bash scripts/pre_pr_portao_teste.sh || falha "teste do plano do portão"
fi

# Uma chamada por etapa, com o repositório inteiro montado só para leitura. $1 = diretório de trabalho; o resto é o comando.
no_container() {
  local dir="$1"; shift
  docker run --rm -v "$RAIZ:/app:ro" -w "/app/$dir" -e RUFF_CACHE_DIR=/tmp/ruff "${AMBIENTE[@]}" gabinete-api-dev "$@"
}
AMBIENTE=(-e PYTHONDONTWRITEBYTECODE=1)

if [ "$PY$API$SQL" != "000" ]; then
  docker image inspect gabinete-api-dev >/dev/null 2>&1 || falha "falta a imagem gabinete-api-dev (compose build api)"
  # Dependência nova só existe na imagem depois do rebuild.
  if mudou '^apps/api/(pyproject\.toml|uv\.lock|Dockerfile\.dev)$'; then
    passo "rebuild da imagem da API (dependências mudaram)"
    docker build -q -f apps/api/Dockerfile.dev -t gabinete-api-dev . >/dev/null || falha "build da imagem"
  fi
  passo "ruff check e format"
  # EXE002: falso positivo do bind mount no Windows (todo arquivo aparece como executável).
  no_container . ruff check --extend-ignore EXE002 . || falha "ruff check"
  no_container . ruff format --check . || falha "ruff format"
  passo "mypy --strict"
  mapfile -t ARQUIVOS_PY < <(git ls-files '*.py')
  no_container . mypy --strict --config-file apps/api/pyproject.toml --cache-dir=/tmp/mypy "${ARQUIVOS_PY[@]}" || falha "mypy"
fi

if [ "$BANCO" = 1 ]; then
  SENHA="$(grep -E '^POSTGRES_PASSWORD=' infra/.env 2>/dev/null | cut -d= -f2- | tr -d '\r')"
  [ -n "$SENHA" ] || falha "sem POSTGRES_PASSWORD em infra/.env"
  docker compose -f infra/compose.yaml ps --status running --services 2>/dev/null | grep -qx db \
    || falha "o Postgres do compose não está de pé (docker compose -f infra/compose.yaml --env-file infra/.env up -d db)"
  # Só gabinete_test. NUNCA o banco gabinete: a suíte da API apaga e sobrescreve dado.
  AMBIENTE=(--network gabinete_default -e PYTHONDONTWRITEBYTECODE=1 -e GABINETE_EXIGIR_BANCO=1
    -e "GABINETE_TEST_PG=postgresql://postgres:${SENHA}@db:5432/postgres"
    -e "GABINETE_TEST_DATABASE_URL=postgresql://app_api:dev-api@db:5432/gabinete_test"
    -e "GABINETE_TEST_NOTIFICADOR_URL=postgresql://app_notificador:dev-notificador@db:5432/gabinete_test")
  # Roda também quando só a API mudou: é o que recria o gabinete_test limpo.
  passo "db/tests (recria gabinete_test)"
  no_container db/tests pytest -q -ra -p no:cacheprovider || falha "db/tests"
fi

if [ "$SUITE_API" = 1 ]; then
  passo "pytest da API (espere ~11 min; o normal são 9 pulados)"
  no_container apps/api pytest -q -ra -p no:cacheprovider || falha "pytest da API"
  passo "pytest do coletor de redes"
  no_container scripts pytest -q -ra -p no:cacheprovider coletor_redes || falha "pytest do coletor"
fi

if [ "$WEB" = 1 ]; then
  [ -d apps/web/node_modules ] || falha "rode pnpm -C apps/web install --frozen-lockfile"
  passo "web: tipos"
  pnpm -C apps/web tipos || falha "tipos"
  for fuso in America/Sao_Paulo UTC; do
    passo "web: test em TZ=$fuso"
    TZ="$fuso" pnpm -C apps/web test || falha "testes do web em $fuso"
  done
  passo "web: build"
  pnpm -C apps/web build || falha "build do web"
fi

printf '\nPORTAO APROVADO (sql=%s api=%s web=%s python=%s)\n' "$SQL" "$API" "$WEB" "$PY"
