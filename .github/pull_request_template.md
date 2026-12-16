<!--
Este template alimenta o /eval-builder: ele usa a linha "Fixes bug introduced in #N" para ligar cada correção ao PR que
introduziu o bug. Preencha com cuidado e apague os comentários que não precisar.
Título no formato do repositório: tipo(escopo): resumo (#N)
-->

## Tipo de mudança

Marque **um**:

- [ ] Feature
- [ ] Bugfix
- [ ] Migration
- [ ] Refactor

## O que muda e por quê

<!-- Duas ou três frases. O motivo vale mais que a lista de arquivos. -->

## Módulos afetados

- [ ] Flow30 (`mesa`, `agenda`)
- [ ] Atende30 / Disk30 (`atendimento`, `conversas`)
- [ ] CRM30 (`crm`, `core.pessoa`)
- [ ] Consulta30 (`consulta`)
- [ ] Outro (`web`, `infra`, `seguranca`, `redes`, `fiscal`...):

## Bugfix (obrigatório quando o tipo é Bugfix; apague a seção nos outros casos)

<!--
Uma linha por PR de origem, exatamente neste formato, sem texto na mesma linha:
Fixes bug introduced in #123
Se o bug veio de mais de um PR, repita a linha. Se não achar o PR de origem, rode
`git log -S"trecho do código" -- caminho/do/arquivo` ou `git blame` e procure o (#N) no assunto do commit.
-->

Fixes bug introduced in #<numero-do-PR>

- **Sintoma** (o que a equipe ou o cidadão via):
- **Causa raiz** (arquivo:linha e por que quebrava):
- **Teste que falha sem a correção**:

## Checklist

- [ ] **Migrations testadas:** subiu em banco limpo e passou `db/tests`; a versão anterior da API continua funcionando com o
  schema novo; `db/tests/matriz_privilegios.json` atualizado se houve `GRANT`. _(Marque "n/a" se não há migration.)_
- [ ] **Timezone e Google Calendar validados:** datetimes aware em `America/Sao_Paulo`, token renovado e `invalid_grant`
  tratado, criação de evento idempotente (sem duplicar em retry). _(Marque "n/a" se o PR não toca agenda nem prazo.)_
- [ ] **Sem quebra entre módulos:** busquei os consumidores (`rg`) de toda coluna, status, função SQL ou campo de resposta
  que mudou, em `apps/api/src`, `apps/web/src`, `db/` e seeds, e ajustei todos neste PR.
- [ ] `ruff`, `mypy` e `pytest` rodados; reporto abaixo o que rodou e o que não rodou.
- [ ] Nenhum dado real de cidadão ou do gabinete (seeds, testes, logs, prints).

## Como foi testado

<!-- Comandos e resultado. O que NÃO foi testado também entra aqui. -->
