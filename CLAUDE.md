\# CLAUDE.md — Projeto Gabinete (Onda 0)



\## Contexto e Fonte de Verdade

\- Monorepo do sistema do gabinete (ALERJ, legislatura 2027–2031). O repositório no GitHub é \*\*público\*\*: nunca commitar segredo, arquivo `.env`, dado pessoal (PII) nem dado real do gabinete.

\- Fonte de verdade da arquitetura, cronograma e escopo: `03-onda-0-plataforma-gabinete.md` (versão 28/11/2026, com o ajuste de 29/11/2026 sobre o IdP).

\- Fonte de verdade do banco: `db/migrations/sql/` (`0001\_base.sql` e as migrations seguintes, aplicadas em ordem pelo Alembic).



\## Regras Inegociáveis

1\. \*\*Segurança (OWASP ASVS 5.0.0 L2):\*\* Nenhum dado real de cidadão ou do gabinete em dev/staging. Portão de segurança não comprime.

2\. \*\*Banco de Dados:\*\* PostgreSQL 18. Papéis de aplicação (`app\_api`, `app\_worker`, `app\_notificador`, `app\_intake`, `app\_auditor`) nunca têm `SUPERUSER`, `BYPASSRLS` ou `CREATEROLE`. Toda escrita de auditoria passa por `auditoria.registrar()` (o worker `app\_notificador` não escreve em `auditoria.evento`: o evento agregado do alerta de SLA é gravado por função `SECURITY DEFINER` do banco). Leitura de contato passa por `atendimento.ver\_contato()`. O worker da Onda 0 roda como `app\_notificador` (ADR 0009), com só oito funções (seis de `mesa`: alertas de SLA, retenção e as quatro do outbox de e-mail, ADR 0010; duas de `core` do agendador interno, ADR 0018) e o schema `procrastinate`, sem tabela alguma e sem a chave privada de cifra; o `app\_worker` está fechado em `mesa` (sem `mesa.comentario`, sem título, descrição nem `restrito` de `mesa.tarefa`), e a matriz de privilégios de todos os papéis fica travada em `db/tests/matriz\_privilegios.json`.

3\. \*\*Stack travada:\*\* Python 3.14 (`uv`, `ruff`, `mypy`, `pytest`), FastAPI, SQLAlchemy, Alembic, `psycopg`, `httpx2` nos testes, Procrastinate, TypeScript 5.9.3 (NÃO subir para TS 7), Node 26 LTS.

4\. \*\*Identidade:\*\* IdP gerenciado via OIDC padrão, conforme o ADR 0002 (`docs/adr/0002-idp-gerenciado-via-oidc.md`). Zitadel Cloud Free em homologação e pré-lançamento; migração planejada para o Google Workspace quando houver o domínio do mandato; Dex `v2.46.1` apenas em dev local. Papéis, áreas e autorização ficam no PostgreSQL, nunca em claim do IdP. Sem Keycloak no caminho crítico.

5\. \*\*Supply Chain:\*\* Toda GitHub Action fixada por SHA completo e imagens Docker por digest. Nunca usar Trivy v0.69.4 ou imagens 0.69.5/0.69.6.

6\. \*\*Escopo Onda 0:\*\* Sem IA, sem Instagram e sem CRM na Onda 0. **Saída para a equipe:** só alerta operacional por e-mail (preferências, silêncio e resumo matinal), nos termos do ADR 0010 (`docs/adr/0010-canais-de-saida-para-a-equipe.md`): mensagem de tipo fechado, só o aviso e o link, nunca título de card, texto de comentário nem dado de cidadão, e só para o e-mail do cadastro de quem optou. **WhatsApp:** só como saída de alerta operacional para a equipe, e só num PR futuro, depois do aval jurídico e da Meta; canal de entrada, conversa ou dado de cidadão pelo WhatsApp continuam fora, **exceto** o atendimento humano 1:1 e reativo do Disk30 Conversas (`whatsapp_oficial`, `gateway_qr` e `simulador`, ADR 0015, atualização do PR #63), que nasce desligado e só liga em produção com o comprovante do aval jurídico anexado ao ADR. Arquivos: só o anexo de card (PNG, JPEG, WebP e PDF, até 10 MiB), nos termos do ADR 0006 (`docs/adr/0006-anexos-do-card-storage-e-politica-de-arquivos.md`), e a foto de perfil da própria pessoa (PNG, JPEG e WebP, até 2 MiB, guardada como WebP 256×256), nos termos do ADR 0007 (`docs/adr/0007-perfil-nome-de-exibicao-foto-de-avatar-e-conta-no-idp.md`); e a mídia da **conversa do Disk30** (imagem PNG, JPEG e WebP, PDF e áudio, até 10 MiB, 16 MiB no áudio), nos termos do ADR 0015 (atualização do PR #63); nenhum outro upload (formulário público, demanda de cidadão, outros formatos). Trilha condicional (backfill RJ no `ctresb/leis` e coletor de proposições) só roda se a sexta anterior estiver em dia. **Entrada automática de denúncias (formulário, e-mail e WhatsApp Cloud API):** o código existe (`docs/adr/0015-entrada-automatica-de-denuncias.md`), mas os três canais nascem desligados por padrão (flags de ambiente); a ativação em produção segue dependente de aval jurídico e da Meta. **CRM30 (`crm.*`):** base unificada de cidadãos, lideranças e entidades, nos termos do ADR 0016 (`docs/adr/0016-crm30-base-unificada-de-cidadaos.md`): mesma cifra do ADR 0005, acesso só por funções auditadas, restrito a chefia, deputado e às áreas Mobilização (`atendimento`) e Articulação Política (`articulacao`).

7\. \*\*Jurídico/Legislativo:\*\* Não inventar artigos regimentais, prazos legais ou textos das 15 afirmações GIP. Art. 101 da CE-RJ está fora do sistema (ADI 4.700).

8\. \*\*Interface (`apps/web`):\*\* a marca e os tokens vêm da skill `identidade-visual-costenaro` (`.claude/skills/identidade-visual-costenaro/SKILL.md`); o registro da aplicação está em `docs/design/IDENTIDADE.md` e `docs/design/COMPONENTES.md`, e o playbook de movimento, acabamento e backlog em `docs/design/REFERENCIAS-COMPONENTES.md`. A engenharia vence o estilo: CSP cirúrgica do BFF (ADR 0014: `default-src 'none'`, `script-src 'self'`, `style-src-elem 'self'`, `font-src 'self'`, `img-src 'self'`, `frame-ancestors 'none'`, zero `<style>` injetado e zero `<script>` inline, liberando exclusivamente `style-src-attr 'unsafe-inline'` para física/layout do `motion/react`), tema claro e escuro sem piscar e contraste WCAG AA ou melhor. Marca: Base30 (hub) e Flow30 (gestão de demandas); só a interface muda de nome, o banco e as rotas `/mesa/*` ficam. Use a skill `mandato-ui` (`.claude/skills/mandato-ui/SKILL.md`) antes de mexer na interface.



\## Modo de Trabalho Comigo

\- Trabalhe em fatias pequenas (1 tarefa focada por vez).

\- Antes de grandes alterações ou novos arquivos, explique brevemente o plano e os trade-offs.

\- Sempre rode os linters e testes afetados (`ruff`, `mypy`, `pytest`) e reporte exatamente o que foi testado e o que não foi.
- **E2E (Playwright, `e2e/`):** `cd e2e && pnpm stack:up && pnpm test && pnpm stack:down`. Roda só contra a stack isolada `gabinete-e2e` (`infra/compose.e2e.yaml`, banco descartável, portas 18000 e 15556), **nunca** contra o banco local `gabinete`; o Playwright não entra em `apps/web`. O job `e2e-smoke` do `ci` roda o mesmo comando.

\- Toda alteração entra por PR curto e atômico (um assunto só), aberto com `.github/pull_request_template.md` preenchido, e só depois de `ruff`, `mypy` e `pytest` passarem. Correção de bug cita o PR de origem em `Fixes bug introduced in #N`; o `REVIEW.md` na raiz guia o `/code-review`.

- **Revisão antes e depois do PR:** `/pre-pr` (`.claude/skills/pre-pr/SKILL.md`) **sempre** antes de abrir um PR (portão determinístico, conferência em 375px e o subagente somente leitura `revisor-pr`, com no máximo 2 rodadas de correção). `/code-review <N>` em sessão limpa é a segunda barreira dos PRs que o portão marca como **risco ALTO** (migrations, RLS e privilégios, autenticação e cifra, notificações e worker). A conferência visual `e2e/conferir-visual.mjs` não é a suíte E2E: pode abrir o compose local, só para ler as telas.

