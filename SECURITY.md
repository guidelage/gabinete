# Política de segurança

Sistema do gabinete (ALERJ, legislatura 2027–2031), Onda 0. A meta de verificação é o **OWASP ASVS 5.0.0, nível 2**.
**Nenhum dado real** de cidadão ou do gabinete entra em desenvolvimento ou staging: só dados sintéticos (`@exemplo.invalid`).

## Como reportar uma vulnerabilidade

- **Não** descreva a falha em issue, PR, commit ou comentário: o histórico do repositório guarda tudo.
- Fale direto com o responsável listado no [`CODEOWNERS`](CODEOWNERS), por canal privado.
- Diga o que é afetado, como reproduzir e o impacto que você vê. **Nunca** anexe dado real, nem para provar o problema.
- Achou um segredo exposto? Avise primeiro e não o use. A ordem é revogar ou trocar o segredo e só depois limpar o histórico.

## Prazos de correção

Prazos para dependência vulnerável e falha confirmada (ASVS 15.1.1). São propostas internas do plano da Onda 0 e
podem ser ajustados.

| Severidade | Prazo |
| --- | --- |
| Crítica | 72 horas |
| Alta | 7 dias |
| Média | 30 dias |

Para as demais severidades o plano ainda não define prazo.

## O que o pipeline verifica

- **Em todo PR e push na `main`** ([`ci.yml`](.github/workflows/ci.yml)): `ruff` e `mypy --strict` em todo o Python
  do repositório, testes de banco (RLS, auditoria, papéis) e da API contra um PostgreSQL 18 real, e no `apps/web`
  `pnpm install --frozen-lockfile`, `tsc --noEmit`, Vitest e o build de produção no mesmo Node da imagem.
- **Em todo PR, push na `main` e toda segunda** ([`seguranca.yml`](.github/workflows/seguranca.yml)): gitleaks no
  histórico inteiro, Semgrep (Python, TypeScript, React e as regras próprias de [`.semgrep/`](.semgrep/)), Trivy nas
  dependências (`uv.lock` e `pnpm-lock.yaml`, inclusive as de build) e na imagem (achado alto ou crítico com correção
  disponível derruba o check) e SBOM CycloneDX do Syft da imagem e das dependências do `apps/web` a cada build.
- **Toda semana** ([`dependabot.yml`](.github/dependabot.yml)): PRs de atualização de Actions, imagens e
  dependências Python e npm, só para versões com pelo menos 7 dias de publicadas.

## Regras de supply chain

- Toda GitHub Action fixada por SHA completo de commit, nunca por tag. Toda imagem Docker fixada por digest.
- A imagem do `uv` só entra com proveniência verificada: attestation SLSA do workflow oficial do `astral-sh/uv`,
  construída do commit da tag da versão (`gh attestation verify` no `seguranca.yml`, a cada PR).
- Sem dependência de build sem hash: o pacote da API é construído pelo backend do próprio uv (`uv_build`, "direct
  build"), e o `uv sync` do CI e da imagem roda com `--require-build-hashes`.
- npm (`apps/web`): versões exatas no `package.json`, `pnpm-lock.yaml` versionado com integridade de cada pacote e
  `pnpm install --frozen-lockfile` no CI e na imagem (lockfile divergente falha). O `pnpm-workspace.yaml` recusa
  versão publicada há menos de 7 dias (`minimumReleaseAge`), o mesmo cooldown do Dependabot. TypeScript fica em 5.9.3.
- A tela é estática e servida pelo BFF na mesma origem, com CSP sem `unsafe-inline` nem `unsafe-eval`: nenhum script,
  estilo ou fonte de terceiros, e a imagem final não tem Node.
- Trivy só em versão posterior ao incidente de março/2026. **Nunca** o binário v0.69.4, nem as imagens 0.69.5 e 0.69.6.
- Nenhum segredo de longa duração no repositório. Senhas `dev-*` são públicas de propósito e só valem em desenvolvimento.

## Regras do banco que nenhum PR pode quebrar

- Os papéis da aplicação (`app_api`, `app_worker`, `app_notificador`, `app_intake`, `app_auditor`) nunca têm
  `SUPERUSER`, `BYPASSRLS` ou `CREATEROLE`.
- Gravação de auditoria só por `auditoria.registrar()`. Leitura de contato de cidadão só por
  `atendimento.ver_contato()`, que registra quem leu.
- O worker (ADR 0009) roda como `app_notificador`, que só executa `mesa.sla_alertas_gerar()` e
  `mesa.retencao_manter()` e usa as tabelas do schema `procrastinate` (a fila: só ids e o número do agendamento; a
  única exceção à RLS, travada em teste). Não lê tabela da aplicação, não lê título nem comentário de card e não tem
  acesso à auditoria. O `app_worker` está fechado em `mesa`. Nenhum papel ganha ou perde privilégio sem mudar a matriz
  de `db/tests/matriz_privilegios.json`, e o teste falha se mudar.

Essas regras são checadas pelos testes de `db/tests` e pelas regras do Semgrep.

## Incidentes

O runbook de incidente está previsto para a S9, em `docs/runbooks/`. Até lá, qualquer suspeita de incidente vai
direto ao responsável no `CODEOWNERS`.
