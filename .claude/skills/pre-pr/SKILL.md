---
name: pre-pr
description: Use antes de abrir qualquer PR neste repositório, quando a fatia estiver implementada, ou quando pedirem /pre-pr.
---

# /pre-pr

Ordem fixa: **portão → visual → revisor → correção (no máximo 2 rodadas) → PR**. Cada etapa só começa com a anterior
aprovada. Nunca faça merge.

## 0. Preparar

Fora da `main`, com tudo em commit (o portão recusa árvore suja) e `git fetch origin` feito.

## 1. Portão determinístico

```bash
bash scripts/pre_pr_portao.sh
```

No Windows, use a ferramenta Bash (Git Bash). Com API ou banco no diff ele passa de 15 min: rode em segundo plano. Reprovou:
corrija a causa, faça commit e rode de novo. A mesma etapa reprovando pela terceira vez: pare e mostre a saída. Não
relaxe teste, regra do Semgrep nem matriz de privilégios para passar.

## 2. Visual, só quando `apps/web/src` mudou

Passe as rotas que o diff afeta, pelo nome (no Git Bash, `"#/mesa"` viraria caminho do Windows):

```bash
node e2e/conferir-visual.mjs mesa disk
```

- O script reprova quando a tela pedida não é a que renderizou. Rota nova: acrescente o título e o marcador dela em
  `TELAS`, no próprio script.

- O compose local serve o bundle da **imagem**. Antes, reconstrua:
  `docker compose -f infra/compose.yaml --env-file infra/.env up -d --build --no-deps api`.
- Diff com migration: não aplique migration de branch no banco de dev (não há downgrade). Use a stack isolada:
  `pnpm -C e2e stack:up`, o script com `--e2e`, `pnpm -C e2e stack:down`.
- Compose desligado (saída 3): não suba nada por conta própria. Escreva **"visual: pulado, compose desligado"** no PR.
- Reprovou: corrija e volte à etapa 1. Falha que já existe na `main` é relatada no PR, não corrigida aqui.

## 3. Revisor adversarial

Chame o agente `revisor-pr` (ferramenta Agent, `subagent_type: revisor-pr`) com este pedido, e só ele:

> Revise o diff deste branch contra main. Os arquivos estão em `.pre-pr/` na raiz do repositório.

Não descreva o que você fez, por que fez, nem o que acha seguro: o valor do revisor é não saber.

## 4. Decidir pelo veredito, com freio

| Veredito | Ação |
|---|---|
| Qualquer `DECISAO_PRODUTO` | **Pare agora**, antes de corrigir qualquer coisa. Apresente cada decisão com as opções e espere. |
| `BUG_OBJETIVO` (1ª rodada) | Para cada um: teste que **falha antes** (veja falhar) e passa depois; corrija a causa; commit; etapa 1 inteira; etapa 2 de novo, se a correção tocou `apps/web/src`; etapa 3 de novo, anexando ao pedido a lista de achados da 1ª rodada. |
| `BUG_OBJETIVO` (2ª rodada) | **Pare e escale**: achados, o que foi tentado e por que não fechou. Não há 3ª rodada. |
| `LIMPO` | Etapa 5. |

Se você discorda de um achado, só o descarte com prova (um teste que passa no cenário dele), registrada no PR. Sem prova,
escale. Remendo defensivo (`try` em volta, `if` que só esconde o sintoma) não é correção.

## 5. Abrir o PR

Preencha `.github/pull_request_template.md` e ponha, **no topo**:

```
> **Risco: ALTO** (db/migrations/0062_..., gabinete_api/worker/...). Rodar /code-review <N> em sessão limpa antes do merge.
> pre-pr: portão aprovado · visual <aprovado | pulado: motivo | n/a> · revisor-pr <LIMPO na rodada 1 | 2>
```

O risco é o que o portão imprimiu (`ALTO` ou `normal`; no normal, sem a segunda frase). Em "Como foi testado", diga o que
rodou e o que não rodou. Depois do `gh pr create`, acompanhe os checks com `gh pr checks <N> --watch` e **pare antes do
merge**.

## Parar de verdade

| Pensamento | Resposta |
|---|---|
| "Só mais uma rodada resolve" | O teto é 2. Escale. |
| "A decisão é óbvia, sigo com a minha" | Se o revisor marcou `DECISAO_PRODUTO`, quem decide é a pessoa. |
| "O portão já passou antes dessa correçãozinha" | Toda correção volta à etapa 1. |
| "Mudança pequena, dispenso o revisor" | A skill não tem atalho por tamanho. |
