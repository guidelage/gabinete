#!/usr/bin/env bash
# Teste do plano do portão (--plano): que risco e que estágios cada conjunto de arquivos alterados pede. Sem Docker nem git.
#   bash scripts/pre_pr_portao_teste.sh
set -euo pipefail
cd "$(dirname "$0")/.."
# O portão exporta isto para o Docker; aqui o git do Windows precisa entender o /tmp do repositório descartável.
unset MSYS_NO_PATHCONV
erros=0

# $1 = trecho esperado na saída; o resto são os caminhos alterados.
espera() {
  local esperado="$1"; shift
  local saida
  saida="$(printf '%s\n' "$@" | bash scripts/pre_pr_portao.sh --plano)"
  if ! grep -qF -- "$esperado" <<<"$saida"; then
    echo "FALHOU: $* -> esperava '$esperado'"
    erros=$((erros + 1))
  fi
}

# Só banco: a API consome o banco por SQL cru, então a suíte dela roda junto.
espera "banco=1 api=1" db/migrations/sql/0099_x.sql db/tests/test_x.py
espera "banco=1 api=1" infra/db/init/01-roles.sql
espera "banco=1 api=1" apps/api/src/gabinete_api/mesa/rotas.py
espera "banco=0 api=0 web=1" apps/web/src/App.tsx
espera "banco=0 api=0 web=0 python=0" CLAUDE.md .claude/skills/pre-pr/SKILL.md

# Risco ALTO: migrations, privilégios, autenticação, cifra, webhook e rota pública, notificações e worker.
for caminho in \
  db/migrations/sql/0099_x.sql db/tests/matriz_privilegios.json infra/db/init/01-roles.sql \
  apps/api/src/gabinete_api/{auth/sessao,seguranca/cifra,worker/fila,canais/email,automacoes/motor}.py \
  apps/api/src/gabinete_api/{webhooks/rotas,atendimento/publico,atendimento/entrada_automatica,mesa/notificacoes}.py \
  apps/api/src/gabinete_api/integracoes/{cofre,agendador}.py apps/api/src/gabinete_api/conversas/{integracoes,provedores}.py \
  apps/api/src/gabinete_api/agenda/{tokens,google_rotas}.py apps/api/src/gabinete_api/{config,config_cofre,main}.py; do
  espera "RISCO: ALTO" "$caminho"
done
espera "RISCO: normal" apps/web/src/App.tsx apps/api/src/gabinete_api/mesa/esquemas.py CLAUDE.md

# Risco ALTO pelo conteúdo: cifra ou autenticação fora dos caminhos da lista.
for caminho in apps/api/src/gabinete_api/agenda/google.py apps/api/src/gabinete_api/conversas/{servico,midia}.py; do
  espera "RISCO: ALTO" "$caminho"
done

# Conteúdo que só existia na base (removido ou movido) também conta. Repositório descartável, portão de verdade (--diff).
PORTAO="$PWD/scripts/pre_pr_portao.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
novo_commit() { git -C "$TMP" add -A && git -C "$TMP" -c user.name=t -c user.email=t@exemplo.invalid commit -qm c; }

# $1 = risco esperado; $2 = nome do caso; $3 = arquivo; $4 = conteúdo na base; o resto muda o repositório.
caso() {
  local esperado="$1" nome="$2" arquivo="$3" antes="$4"; shift 4
  rm -rf "$TMP" && mkdir -p "$TMP/$(dirname "$arquivo")" && git -C "$TMP" init -q
  printf '%b\n' "$antes" >"$TMP/$arquivo" && novo_commit
  (cd "$TMP" && "$@") && novo_commit
  local saida
  saida="$(cd "$TMP" && BASE=HEAD~1 bash "$PORTAO" --diff)"
  if ! grep -qF -- "RISCO: $esperado" <<<"$saida"; then
    echo "FALHOU: $nome -> esperava 'RISCO: $esperado'"
    erros=$((erros + 1))
  fi
}
troca() { printf '%b\n' "$2" >"$1"; }

X=apps/api/src/x/servico.py
caso ALTO "remove compare_digest" $X 'ok = hmac.compare_digest(a, b)' troca $X 'ok = a == b'
caso ALTO "remove import de hmac" $X 'import hmac' troca $X 'x = 1'
caso ALTO "move arquivo cifrado" $X 'from gabinete_api.seguranca import cifra' git mv $X apps/api/src/x/outro.py
caso ALTO "apaga arquivo cifrado" $X 'from gabinete_api.seguranca.cifra import CifraInvalida' git rm -q $X
caso normal "nome com _seguranca" $X 'from a.contexto import registrar_evento_seguranca' troca $X 'x = 1'
caso normal "teste que importa seguranca" apps/api/tests/test_x.py 'import hmac' troca apps/api/tests/test_x.py 'x = 1'

[ "$erros" = 0 ] || { echo "$erros caso(s) falharam"; exit 1; }
echo "plano do portão: ok"
