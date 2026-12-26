#!/usr/bin/env bash
# Teste do plano do portão (--plano): que risco e que estágios cada conjunto de arquivos alterados pede. Sem Docker nem git.
#   bash scripts/pre_pr_portao_teste.sh
set -euo pipefail
cd "$(dirname "$0")/.."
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
espera "RISCO: normal" apps/web/src/App.tsx apps/api/src/gabinete_api/mesa/rotas.py CLAUDE.md

[ "$erros" = 0 ] || { echo "$erros caso(s) falharam"; exit 1; }
echo "plano do portão: ok"
