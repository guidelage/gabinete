# Gabinete: plataforma (Onda 0)

Monorepo do sistema do gabinete. **Nenhum dado real entra aqui antes do portão de segurança (OWASP ASVS 5.0.0 nível 2).**
Tudo neste repositório roda com dados sintéticos (`@exemplo.invalid`).

## Estrutura

```
infra/            compose.yaml (esqueleto local), dex/ (IdP de DEV), db/init/ (papéis e bancos de DEV)
db/               Alembic + SQL das migrations, seeds, testes de banco
  migrations/sql/0001_base.sql     esquemas core, gip, mesa, atendimento, auditoria (RLS + cadeia de hash)
  migrations/sql/0002_registrar_ator.sql  auditoria.registrar() não aceita evento sem autor com usuário na sessão (A1)
  migrations/sql/0003_detalhe_sem_dado_pessoal.sql  detalhe da auditoria recusa e-mail e telefone sem repetir o dado no erro (A5, A6)
  migrations/sql/0004_sessao.sql   core.sessao: sessão no servidor só com o hash do token, acesso por funções (ASVS V7)
  migrations/sql/0005_card_restrito.sql  confidencialidade do card decide leitura e escrita (restrito sem estagiário, sem compartilhamento)
  migrations/sql/0006_login_oidc.sql     login OIDC: state, nonce e PKCE de uso único no servidor; vínculo (emissor, sub) resolvido por função
  migrations/sql/0007_mesa_api.sql       Mesa: colunas graváveis pelo app_api, responsável da área, confidencialidade pela coordenação, WIP, mesa.mover() e auditoria de edição
  migrations/sql/0008_auditoria_identidade_externa.sql  todo vínculo com o IdP (inserir, alterar, apagar, truncar) vira evento de auditoria, sem o sub
  migrations/sql/0009_checklist_do_card.sql   checklist livre do card ({texto, feito}, até 50 itens) com CHECK de formato no banco
  migrations/sql/0010_prioridade_urgente.sql  prioridade "urgente" acima de "alta" no CHECK do card
  migrations/sql/0011_motor_sla_calendario.sql  calendário com fonte por linha e motor de SLA no banco (pausa, 1ª ação, recálculo)
  migrations/sql/0012_request_id_na_auditoria.sql  request_id da requisição HTTP no evento de auditoria, também nos gatilhos
  migrations/sql/0013_contato_cifrado.sql     formato do envelope do contato (DEK embrulhada, versão do índice, CHECKs)
  migrations/sql/0014_mesa_fluxo_comentarios_links.sql  backlog -> em_andamento, comentário com teto e auditoria, links do card
  migrations/sql/0015_mesa_etiquetas_filtros.sql  etiquetas da área e do gabinete, etiquetas do card, situação de prazo
  migrations/sql/0016_mesa_anexos.sql     anexos do card: metadados do arquivo cifrado (tipo, tamanho, SHA-256, DEK embrulhada), tetos por card e por pessoa, RLS, auditoria
  migrations/sql/0017_perfil.sql          perfil: nome de exibição único sem caixa e sem acento (nome canônico por gatilho, sem unaccent), versão da foto, view core.pessoa, teto de 10 fotos novas por hora, auditoria só com ids
  seeds/0000_referencia.sql        SLA e tipos de card (propostas internas, a calibrar)
  seeds/0003_calendario_2026.sql   calendário oficial de 2026 (cada data com a norma e o link)
  seeds/0004_calendario_2027.sql   calendário oficial de 2027
  seeds/0001_sintetico.sql         usuários e ciclo FICTÍCIOS (só dev/teste)
  seeds/0002_mesa_sintetico.sql    cards FICTÍCIOS da Mesa (só dev; fora do banco dos testes)
  tests/                           1107 testes de segurança e regras do banco (441 da matriz de autorização)
  ruff.toml                        herda as regras do ruff da API
apps/api/         FastAPI (BFF): /healthz, /readyz, /me (sessão sob RLS), login e logout OIDC (/auth/*), API de cards da Mesa (/mesa/*), cabeçalhos de segurança e guarda de CSRF
  src/gabinete_api/auth/          sessao.py (sessão e cookie __Host-), contexto.py (único ponto de app.usuario_id e eventos de segurança), csrf.py, oidc.py (cliente OIDC agnóstico ao IdP), rotas.py (/auth/login, /auth/callback, /auth/logout); log_acesso.py (log de acesso do uvicorn sem query string)
  src/gabinete_api/mesa/          esquemas.py (entrada com extra="forbid"; PATCH sem status), rotas.py (/mesa/areas, /mesa/areas/{id}/membros, /mesa/areas/{id}/resumo, /mesa/cards com filtros, /mesa/minha-fila, /mesa/cards/{id}, PATCH e /mover), anexos.py (/mesa/cards/{id}/anexos: enviar em corpo bruto, listar, baixar, miniatura e remover)
  src/gabinete_api/perfil.py      perfil da própria pessoa (ADR 0007): PATCH /perfil (nome de exibição), PUT e DELETE /perfil/avatar (foto) e GET /pessoas/{id}/avatar (só autenticado, private, nosniff, sandbox)
  src/gabinete_api/arquivos/      pipeline dos anexos (ADR 0006) e da foto de perfil (ADR 0007): corpo.py (leitura em fluxo com teto), tipo pelo conteúdo, imagem recodificada em processo filho (Pillow; modo avatar: quadrado do centro, 256 px, WebP), PDF por heurística, ClamAV (INSTREAM, falha fechada), storage (Azurite em dev, Azure Blob na S4) e conciliação manual de órfãos (anexos e avatares)
  src/gabinete_api/seguranca/     cifra do contato (ADR 0005) e `cifra_arquivo.py`, a cifra de envelope do anexo (ADR 0006)
apps/web/         tela (React 19 + Vite 8 + TypeScript 5.9.3 estrito + Tailwind 4), servida pelo BFF na mesma origem: a entrada, o Flow30 (quadro por área, tabela, Minha fila, criar, detalhe, editar e mover) e "Quem sou eu", com menu lateral, paleta de comandos, gaveta de Perfil (nome de exibição e foto) e tema claro/escuro (marca Base30)
  src/components/ui/              primitivas no padrão shadcn/ui com os tokens da identidade (Button, Badge, Card, Input, Label, Separator, ThemeToggle, Shell, Dialog, Select, Textarea, Campo, Alert)
  src/mesa/                       telas da Mesa (Quadro, MinhaFila, NovoCard, DetalheCard), cliente tipado das rotas /mesa e regras de exibição
  src/perfil/                     gaveta de Perfil (PainelPerfil), cliente tipado de /perfil, endereço da foto e regras do nome e da foto
  public/assets/tema-inicial.js   aplica o tema antes do primeiro desenho (arquivo da mesma origem, sem script inline)
docs/design/      IDENTIDADE.md (tokens, contraste, tipografia, tema), COMPONENTES.md (primitivas e teclado), REFERENCIAS.md (curadoria)
.claude/skills/   identidade-visual-costenaro (marca e tokens) e mandato-ui (regras de engenharia da interface) para quem mexe no apps/web
docs/adr/         decisões de arquitetura (uma por arquivo): 0001 GIP, 0002 IdP (Zitadel Cloud Free, migração para Google Workspace), 0003 RLS e papéis, 0004 auditoria, 0005 cifra do contato, 0006 anexos do card (storage, cifra e política de arquivos), 0007 perfil (nome de exibição, foto e conta no IdP)
docs/dados/       classificacao.md: os 4 níveis e o mapa de cada esquema e tabela
docs/seguranca/   ameacas-stride.md: modelo de ameaças da plataforma base, com evidência e pendências
.github/workflows/ ci.yml (lint, tipos, testes no Postgres 18) e seguranca.yml (gitleaks, Semgrep, Trivy, SBOM)
.github/dependabot.yml  PRs semanais de Actions, imagens do Dockerfile.dev e dependências Python e npm
.semgrep/         regras próprias do Semgrep (auditoria, contato de cidadão, app.usuario_id só no contexto, papéis sem superpoderes) e testes/ com os fixtures
CODEOWNERS        quem revisa cada área
SECURITY.md       como reportar falha, prazos de correção e regras de supply chain
```

## CI

- `ci.yml`, em todo PR e push na `main`: `ruff check`, `ruff format --check` e `mypy --strict` em **todo** o Python do repositório (rodam na raiz; o mypy recebe cada `.py` versionado), mais os 1107 testes de banco e os 1027 da API contra um Postgres 18 com o mesmo digest do compose (o Azurite e o ClamAV reais só entram nos testes de `integration/test_servicos_reais.py`, que o CI pula sem eles e a bateria local exige). No `apps/web`, no mesmo Node (tag e digest lidos do `Dockerfile.dev`): `pnpm install --frozen-lockfile`, `tsc --noEmit`, os 344 testes do Vitest e o build de produção. Mudança só em Markdown, `docs/` ou `plano/` não roda.
- `seguranca.yml`, em todo PR, push na `main` e toda segunda às 06:00: gitleaks no histórico inteiro, Semgrep (registry com Python, Dockerfile, Actions, TypeScript e React, mais `.semgrep/`), **proveniência da imagem do `uv`** (`gh attestation verify` do digest fixado no `Dockerfile.dev`: workflow oficial do `astral-sh/uv`, runner do GitHub, commit da tag da versão), Trivy em `uv.lock` e `pnpm-lock.yaml` (inclusive dependências de desenvolvimento e build), no `Dockerfile.dev` e na imagem da API, e dois SBOMs CycloneDX do Syft (imagem e dependências do `apps/web`) anexados como artefato (`sbom-cyclonedx`).
- Actions fixadas por SHA de commit e scanners por digest. Para atualizar, troque SHA e comentário de versão juntos.
- Dependências de build: o pacote da API usa o backend do próprio uv (`uv_build`), que o uv 0.13.10 executa por "direct build", sem baixar nada do PyPI. O CI e o `Dockerfile.dev` rodam o `uv sync` com `--require-build-hashes`: se algo precisar de dependência de build sem hash, falha.
- Dependabot, toda segunda às 06:00: um PR agrupado por ecossistema (Actions, imagens do `Dockerfile.dev`, `uv`, npm do `apps/web`), só com versões publicadas há 7 dias ou mais (exceto a imagem do `uv` no ghcr.io, que não informa data: ali a idade é conferida na revisão e a proveniência, pelo `seguranca.yml`). Python fica na 3.14, Node na 26 e TypeScript na 5.9.3. Cada PR passa pelos dois workflows; nenhum é mergeado sozinho.

## Subir tudo com Docker (S1)

```bash
cp infra/.env.example infra/.env        # troque POSTGRES_PASSWORD
docker compose -f infra/compose.yaml --env-file infra/.env up --build
curl -s localhost:8000/readyz           # {"status":"pronto"}
```

O serviço `migrate` aplica a migration e o seed sintético e termina; só então a `api` sobe.
A tela fica em <http://localhost:8000/>. Para entrar: "Entrar com a conta do gabinete" leva ao Dex de dev (<http://localhost:5556/dex>), onde as contas sintéticas são `chefia@exemplo.invalid` e `assessor.fiscalizacao@exemplo.invalid`, com a senha pública de dev que está em `infra/dex/config.dev.yaml`. Na volta, a tela mostra "Quem sou eu"; "Sair" encerra a sessão.

**Login OIDC, agnóstico ao IdP.** O BFF lê só variáveis `GABINETE_OIDC_*` (emissor, client_id, segredo, escopos, claim do usuário `sub` ou `oid`, `hd`, `amr`/`acr` exigidos, algoritmos aceitos). O usuário sai do vínculo `(emissor, claim)` em `core.identidade_externa`. Trocar de IdP é trocar as variáveis e cadastrar os vínculos novos. Pelo [ADR 0002](docs/adr/0002-idp-gerenciado-via-oidc.md), homologação e pré-lançamento usam o Zitadel Cloud Free (cliente confidencial, PKCE `S256`, `sub`, `amr` com `mfa`, logout no `end_session_endpoint`), com migração planejada para o Google Workspace quando houver domínio do mandato. No compose, o navegador abre o Dex em `http://localhost:5556/dex` (o `iss` conferido), e o container da API fala com ele por `GABINETE_OIDC_URL_INTERNA=http://dex:5556/dex`. O discovery vem da base interna, com `issuer` igual ao emissor; só token e JWKS são reescritos para a interna.
Portas ficam em `127.0.0.1`. Para zerar o banco local: `docker compose -f infra/compose.yaml down -v`.

## Rodar sem Docker

Precisa de Python 3.14 e [uv](https://docs.astral.sh/uv/).

```bash
(cd apps/api && uv sync --frozen)
# lint e tipos de todo o repositório, na raiz (como o CI)
uv run --project apps/api ruff check . && uv run --project apps/api ruff format --check .
uv run --project apps/api mypy --strict --config-file apps/api/pyproject.toml $(git ls-files '*.py')
(cd apps/api && uv run pytest)
```

Tela (precisa de Node 26 e pnpm 12.23.0):

```bash
cd apps/web && pnpm install --frozen-lockfile
pnpm tipos && pnpm test && pnpm build   # o build vai para apps/web/dist
```

A API só serve a tela em `/` quando `GABINETE_WEB_DIST` aponta para um build com `index.html` (a imagem já define). Sem ela, a API sobe sem tela.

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
- `ci.yml` e `seguranca.yml` verdes no próprio GitHub, no PR #2 e na `main` (`f1fa4b3`).
- PR #3: `ruff` e `mypy --strict` limpos também em `db/` (testes, seeds e migrations), e os 63 testes de banco e os 9 da API verdes depois das correções.
- Migration 0002 (achado A1): os 65 testes de banco verdes num PostgreSQL 18.7 novo e o upgrade 0001 → 0002 num banco que já estava na 0001, com seed e eventos. A cadeia continua íntegra, o ACL e o `SECURITY DEFINER` da função se mantêm e a tentativa de evento sem autor passa a ser recusada.
- Migration 0003 (achados A5 e A6): os 110 testes de banco verdes num PostgreSQL 18.7 novo (20 formatos de telefone e 6 casos de chave ou número aninhado recusados sem ecoar o dado; 18 detalhes legítimos aceitos) e o upgrade 0001 → 0002 → 0003 em dois bancos existentes, um deles já com um telefone gravado antes da correção. A cadeia fecha em todas as etapas; a constraint fica validada no banco limpo e `NOT VALID` no outro, como previsto; o número recusado não aparece no log do Postgres.
- PR #34, perfil: nome de exibição, foto de avatar e atalho de senha e passkey no IdP (migration 0017; ADR 0007):
  - **Escopo:** cada pessoa escolhe como aparece (nome de exibição) e envia uma foto; senha e passkey continuam no IdP, e a tela só aponta para lá. A foto é o **segundo arquivo** que o sistema aceita (PNG, JPEG ou WebP, até 2 MiB, guardada como WebP 256 x 256). A regra 6 do `CLAUDE.md` e o `plano/03` (ajuste de 04/12/2026) foram revisados; nada de anexo, formulário público ou demanda de cidadão.
  - **Banco:** `core.perfil` (uma linha por pessoa, criada no primeiro uso; `core.usuario` não muda e o teste do E3 segue como estava) e a view `core.pessoa` (`security_invoker`), que entrega `coalesce(nome_exibicao, nome institucional)` e a versão da foto, nunca o e-mail. Nome de 2 a 60 caracteres, só letras latinas, espaço, ponto, apóstrofo e hífen; unicidade **sem caixa e sem acento** por `nome_canonico` mantido por gatilho (NFKD do próprio PostgreSQL 18, sem `unaccent`, portável para o Azure) e `UNIQUE`; o gatilho também recusa o nome institucional de outra pessoa e uma lista de nomes reservados. A versão da foto sobe por gatilho a cada troca e remoção. Teto de 10 fotos novas por hora. Auditoria `perfil.nome_alterar`, `perfil.avatar_trocar` e `perfil.avatar_remover`, só com ids.
  - **API:** `PATCH /perfil`, `PUT` e `DELETE /perfil/avatar` (o id vem da sessão, com a guarda de CSRF) e `GET /pessoas/{id}/avatar?v=N`, só para quem tem sessão, com `Cache-Control: private, max-age=86400, immutable`, `Vary: Cookie`, `nosniff` e `Content-Security-Policy: sandbox; default-src 'none'`. Versão velha ou ausente recebe 307 para a atual; sem foto, 404. A foto passa pelo pipeline do PR #32 em modo avatar (corpo bruto, magic bytes, Pillow em processo filho com recorte quadrado do centro, 256 px, WebP sem EXIF e ClamAV fail-closed), **sem a cifra de envelope**: o nome e a foto aparecem, por desenho, para toda a equipe; o SHA-256 é conferido antes de entregar o primeiro byte. Trocar e remover seguem **COMMIT primeiro, storage depois**; o que sobrar vira órfão sob chave opaca e sai pela conciliação (que agora também varre `avatares/`).
  - **Cobertura:** o nome e a foto vêm da mesma fonte em `/me`, quadro, tabela, Minha fila, detalhe, histórico, comentários, responsável e membros; sem foto (ou se ela falhar), voltam as iniciais.
  - **Interface:** gaveta de Perfil aberta pelo menu da conta e pela paleta de comandos (foto, nome institucional somente leitura, nome de exibição, "Alterar senha ou passkey"), com Toast no sucesso e mensagem fixa no erro. O botão só aparece se `GABINETE_IDP_URL_CONTA` for `https://` (validada na subida; vazia no Dex local) e abre em outra aba com `rel="noopener noreferrer"`. `<img>` na mesma origem: sem `blob:`, sem `data:` e zero `style=`. As iniciais só somem ao fim do fade da foto.
  - **Testes e varreduras:** 139 novos de banco (1107), 168 novos da API (1027, com o Azurite e o ClamAV do compose) e 84 novos do Vitest (344), com `ruff`, `ruff format`, `mypy --strict` (117 arquivos) e `tsc` limpos e o build com 0 `style=`. Semgrep 1.187.0: 0 achados em 174 arquivos (inclusive os novos) e os 23 esperados nas fixtures das regras. gitleaks 8.30.1 sem achados na árvore. Trivy 0.76.2 com 0 em `uv.lock`, `pnpm-lock.yaml` e `Dockerfile.dev` e 0 na imagem da API. Markdown sem link quebrado.
  - **Navegador, no compose local (chefia pelo Dex, dados fictícios):** envio, troca e remoção da foto, nome em uso (409, mesmo sem caixa e sem acento), nome inválido barrado na tela, nome e foto aparecendo no menu, no quadro, na tabela, no responsável do card e no comentário, botão da conta ausente com a variável vazia e presente (https, outra aba) com ela definida, tema claro e escuro (Marinho), Terracota no escuro e Grafite no claro, 375px sem rolagem horizontal, sem violação de CSP e sem `style` no DOM.
  - **Ficou de fora (backlog):** remoção de foto por terceiros (chefia ou administração) e retenção da foto de quem sai do gabinete (pendência jurídica). O navegador pode mostrar a foto antiga por até 24 h numa aba que não recarregou (cache `private`; a cópia no storage some na hora).
- PR #32, anexos seguros do card (migration 0016; ADR 0006):
  - **Escopo:** era o único upload do sistema (o PR #34 acrescentou a foto de perfil): imagem PNG, JPEG ou WebP e PDF, até 10 MiB, 20 por card e 60 envios por hora por pessoa. A regra 6 do `CLAUDE.md` e o `plano/03` (V5) foram revisados; documento de cidadão só entra em card **Restrito**. Perfil passou para o PR #34.
  - **Banco:** `mesa.anexo` sob RLS (vê quem vê o card; grava e remove quem escreve na área), teto de 20 por card sob o `pg_advisory_xact_lock` 7003 e auditoria `tarefa.anexo_incluir`, `tarefa.anexo_baixar` (só o original, só em card restrito) e `tarefa.anexo_remover`, sem o nome do arquivo.
  - **Entrada do arquivo:** leitura em fluxo com teto, tipo pelos bytes (não pelo nome nem pelo `Content-Type`), Pillow 13.0.0 em processo filho isolado (limites de memória, CPU e arquivo; 40 megapixels e lado de até 4096 px) que **recodifica** a imagem e descarta EXIF, XMP, ICC e bytes depois do fim, miniatura WebP de 96 px, PDF sempre como `attachment`, ClamAV (INSTREAM) obrigatório em staging e produção e **fail-closed** (503 se estiver fora; só o dev pode desligar). Tudo isso antes de abrir a transação.
  - **Guarda:** AES-256-GCM por anexo, com a chave do anexo embrulhada por RSA-OAEP-256 no par do ADR 0005 e o contexto (anexo, card, objeto, parte) autenticado; o storage (Azurite em dev, atrás de uma interface) só é alcançado pelo BFF, sem URL assinada nem `blob:`. O download confere a tag GCM e o sha256 **antes** do primeiro byte; `Content-Disposition` com nome ASCII fixo e `filename*`; `nosniff`, `no-store` e `sandbox`.
  - **Falhas:** no envio, o `INSERT` e a gravação no storage ficam na mesma transação (o objeto é gravado antes do `COMMIT`); se qualquer passo falhar, a transação volta e o objeto já gravado é apagado em melhor esforço. Na remoção, o `DELETE` do banco é confirmado antes de apagar o objeto, então nunca existe linha viva apontando para um arquivo destruído. O que sobrar vira órfão e sai pelo comando manual `python -m gabinete_api.arquivos.conciliar` (lista; `--apagar` remove; recusa rodar como papel de aplicação).
  - **Interface:** bloco Anexos no detalhe (botão, arrastar e `Ctrl+V`, que só intercepta colagem com arquivo), miniaturas, visualizador em `<dialog>` com Anterior e Próxima (setas) e "Baixar original", remoção com confirmação na linha e contador no cartão do quadro. O `Dialog` passou a ignorar o `cancel` de um diálogo aninhado: sem isso, um Esc no visualizador fechava também o detalhe do card. Zero `style=`.
  - **Infra e docs:** serviços `azurite` e `clamav` no compose, com imagem por digest, sem porta publicada, `read_only`, `cap_drop: ALL` e `no-new-privileges` (o ClamAV roda como o usuário 1000; o Azurite precisa de root dentro do container para gravar o volume), `gerar_chaves_dev --so-storage`, STRIDE (T10, T11, I13 a I15, D7, E8), classificação, inventário de logs (6 eventos novos), 2 regras novas do Semgrep com fixtures e o backlog renumerado (#34 Perfil, #35 Notificações, #36 Worker e Integrações).
  - **Testes e varreduras:** 53 novos de banco (968), 220 novos da API (859) e 65 novos do Vitest (260), com `ruff`, `mypy --strict` e `tsc` limpos. Os 9 testes de `test_servicos_reais.py` rodam contra o **Azurite e o ClamAV do compose** (inclusive o arquivo de teste EICAR, detectado e recusado); sem esses serviços eles são pulados, e `GABINETE_EXIGIR_SERVICOS=1` transforma o pulo em falha. Semgrep 1.187.0: 0 achados em 166 arquivos e os 23 esperados nas fixtures das regras. gitleaks 8.30.1 sem achados na árvore. Trivy 0.76.2 com 0 em `uv.lock`, `pnpm-lock.yaml` e `Dockerfile.dev` e 0 na imagem da API (inclusive `pillow` 13.0.0 e `azure-storage-blob` 12.31.1). As imagens de dev do Azurite (7 HIGH) e do ClamAV (1 HIGH) têm achado conhecido com correção já publicada; fica aceito só em dev e está no ADR 0006. Markdown sem link quebrado.
  - **Navegador, no compose local (chefia pelo Dex, dados fictícios):** envio por botão, arrastar e `Ctrl+V` (imagem sozinha vira anexo; imagem com texto numa caixa de texto fica por conta do texto), PDF sem miniatura e sempre baixado, `.exe` recusado no cliente, visualizador com Anterior e Próxima por clique e por seta, Esc fechando só o visualizador, remoção com confirmação (objeto some do storage; sem órfão), card restrito com auditoria só ao abrir o original (a miniatura não grava), cadeia de auditoria íntegra, 375px sem rolagem horizontal, Grafite nos modos claro e escuro e Terracota no claro, sem violação de CSP e sem `style` no DOM.
- PR #31, identidade Base30 e salto de UX no `apps/web` (sem migration, sem mudança de API):
  - **Marca:** Base30 (hub) e Flow30 (gestão de demandas, a antiga "Mesa") só na interface, no `<title>` e na documentação; banco, rotas `/mesa/*` e o hash `#/mesa` ficam. O menu lateral é só do Flow30 (Visões, Áreas e, no rodapé, Etiquetas e Temas); Atende30, Fiscal30, Radar30 e Eixo30 ficam no seletor de módulos (App Switcher, grade 3×3 ao lado do logotipo), desativados e sem rota. `MarcaBase30` (monograma B) e `favicon.svg` em SVG geométrico.
  - **Tokens e fontes:** paleta oficial (azul-marinho `#133A68`, verde `#0A6230`, ouro `#FFD000`), tema escuro de três camadas e os pares de contraste do menu no `identidade.test.ts`. Plus Jakarta Sans, Inter e JetBrains Mono auto-hospedadas (`@fontsource-variable/*` 5.3.0, só o subset latin) no lugar da Manrope.
  - **Interface:** menu lateral recolhível (`Ctrl+B`) e gaveta no celular, barra superior com trilha, `Ctrl+K` (paleta de comandos), `Combobox` (área e responsável), `DatePicker` em português, detalhe do card em gaveta, avisos, esqueletos, View Transition entre Quadro e Tabela e na troca de tema, e tela de entrada editorial. **Temas:** modo Claro, Escuro ou Sistema e quatro paletas (Costenaro Marinho, Costenaro Floresta, Grafite, Terracota) por `data-paleta`, guardadas em `gabinete.paleta` com validação rígida e aplicadas sem piscar; o amarelo fica só no "Novo card", no filete do item ativo e nos alertas. **Acabamento:** barras de rolagem de 6px, card tátil, popovers de 180ms e gaveta de 240ms. Tudo por classe: zero `style=` e zero `<style>` injetado, CSP intacta.
  - **Skill e docs:** a `identidade-visual-costenaro` passa a ser a fonte primária da marca (regra 8 do `CLAUDE.md` e `mandato-ui` atualizados); `IDENTIDADE.md`, `COMPONENTES.md` e `REFERENCIAS.md` refeitos, com o roteiro dos PRs #32 a #34; o playbook de movimento, acabamento e backlog está em `REFERENCIAS-COMPONENTES.md`.
  - **Testes e varreduras:** 195 do Vitest (novos para marca, App Switcher, Combobox, DatePicker, gaveta, avisos, Temas, 4 paletas × 2 modos em AA e menu) e `tsc` limpo; 5 da `test_tela.py` verdes. Trivy (0.76.2, digest do workflow) com 0 em `uv.lock`, `pnpm-lock.yaml` e `Dockerfile.dev`; Semgrep 1.187.0 e gitleaks 8.30.1 sem achados; Markdown sem link quebrado.
  - **Navegador, no compose local:** entrada, login real no Dex, quadro, detalhe, calendário, paleta, temas claro e escuro, duas paletas, troca de área pela sidebar e celular de 375px sem violação de CSP, sem recurso de outra origem, sem `style` no DOM e sem rolagem horizontal da página.
- PR #30, Mesa v1 parte 2: etiquetas, filtros e tabela (migration 0015):
  - **Etiquetas:** tabelas `mesa.etiqueta` (da área, ou do gabinete com `area_id` nulo) e `mesa.tarefa_etiqueta`. A coordenação cria e desativa as da área; a chefia, as do gabinete. Nome de 1 a 40 caracteres, NFC, único sem diferença de maiúscula (índice `NULLS NOT DISTINCT` sobre `lower(btrim(nome))` com a collation `pg_c_utf8`, que também iguala "AÇÃO" e "ação"). Desativar não apaga: some das novas marcações e fica nos cards. Quem escreve na área aplica e remove; só etiqueta da mesma área ou do gabinete, até 10 por card. Auditoria só com ids. 8 pares de cor nos dois temas, todos AA.
  - **Filtros:** a barra ficou com área, busca, "Filtrar" (popover no padrão do `MenuConta`, com contador), "Limpar", "Quadro | Tabela" e "Novo card". No painel: responsável, prioridade (várias), etiquetas (qualquer uma) e prazo (Atrasado, Atenção, Sem prazo). `GET /mesa/cards` e o resumo da área aplicam os mesmos filtros sob a RLS. Filtro só na memória da tela, nunca na URL nem no navegador.
  - **Situação de prazo** (`mesa.situacao_prazo`, no banco): Atrasado é SLA estourado ou prazo antes de hoje; Atenção, SLA em atenção ou prazo de hoje a 2 dias; Sem prazo, sem prazo e sem SLA; card encerrado fica fora. O prazo é o mais cedo entre o interno e o externo, para um card só com prazo legal não aparecer como "Sem prazo".
  - **Tabela:** mesma área e filtros do quadro, "Carregar mais" pelo cursor, encerrados escondidos até "Mostrar encerrados", linha que abre o detalhe e rolagem horizontal só dentro da tabela.
  - **Testes:** 54 novos de banco, 35 da API e 16 do Vitest.
  - **Navegador, no compose (chefia pelo Dex, dados fictícios):** etiquetas "Ofício" (área) e "Imprensa" (gabinete) criadas pela gestão, aplicadas no detalhe e vistas no cartão; filtro Imprensa + Atrasado no quadro e na tabela, preservado na troca de visão, com a URL e o armazenamento limpos; "Mostrar encerrados" (14 → 15 linhas); linha abrindo o detalhe; 375px sem rolagem horizontal da página. Nenhum texto abaixo de AA no quadro, no filtro, na gestão, no detalhe e na tabela, nos dois temas; nenhuma violação de CSP.
- PR #29, Mesa v1 parte 1: fluxo e colaboração (migration 0014):
  - **Fluxo:** card vai direto do Backlog para Em andamento (botão e arrasto), com o limite de WIP, a exceção auditada e a 1ª ação do SLA valendo igual.
  - **Interface:** seletor de área na mesma altura e corpo de texto da barra; "Tamanho" virou "Esforço" (`P · Rápido`, `M · Moderado`, `G · Complexo`) no Novo card e no detalhe, fora da face do cartão.
  - **Comentários:** rotas `GET` e `POST /mesa/cards/{id}/comentarios`; comenta quem vê o card, também encerrado; teto de 2000 caracteres e recusa de texto só com brancos (o `btrim` do Postgres não tirava `\n` e `\t`); auditoria `tarefa.comentar` sem o texto. No detalhe, envio pelo botão ou Ctrl+Enter, e a contagem no cartão.
  - **Links:** tabela `mesa.link_tarefa` e rotas `GET`, `POST` e `DELETE`. Só https, sem credenciais, sem branco nem controle, até 50 por card (banco, API com `urlsplit` e tela); domínio ao lado do título; `rel="noopener noreferrer"`; auditoria só com o domínio. Comentar e mexer em link não apagam o rascunho do card.
  - **Testes:** 37 novos de banco, 26 da API e 17 do Vitest.
  - **Navegador, no compose (chefia pelo Dex, dados fictícios):** arrasto do Backlog para Em andamento caindo no limite de WIP e confirmado com a exceção e o motivo no histórico; arrasto de uma "Demanda de cidadão" registrando a 1ª ação do SLA; link incluído com Enter e comentário com Ctrl+Enter sem perder o título editado e não salvo; auditoria com ids, domínio e `request_id`, sem texto nem URL. Contraste mínimo de 5,75:1 no claro e 5,83:1 no escuro, nenhuma violação de CSP.
- PR #28, cifra do contato do cidadão e política de chaves (migration 0013, [ADR 0005](docs/adr/0005-politica-de-chaves-e-cifra-do-contato.md)):
  - **Envelope assimétrico:** DEK aleatória por contato cifra cada campo em AES-256-GCM (formato `0x01` + nonce + texto + tag, 30 bytes ou mais); a DEK vai embrulhada com a chave pública RSA-3072 (RSA-OAEP-256, o mesmo do `unwrapKey` do Key Vault). O AAD amarra `contato_id`, `demanda_id` e a coluna, com tamanho na frente de cada parte; `chave_versao` fica fora dele para a rotação reembrulhar só a DEK.
  - **Fecha o A3:** o worker (S5) só tem a chave pública e a do índice, e não decifra nada; a API decifra só depois de `ver_contato()` (`ler_contato()`), que confere a área ou o motivo e audita.
  - **Índice cego:** HMAC-SHA-256 com chave separada, sobre telefone em E.164 (os formatos brasileiros comuns dão o mesmo índice) e e-mail normalizado. Risco residual documentado: com a chave do índice e o banco, dá para confirmar se um telefone está cadastrado.
  - **Chaves:** várias versões ativas ao mesmo tempo (escrita na atual, leitura pela versão da linha). `ProvedorLocal` lê do `infra/.env` (gerado por `python -m gabinete_api.seguranca.gerar_chaves_dev`, que nunca imprime chave); o provedor do Key Vault entra na S4 com a mesma interface. Configuração inválida falha fechado, sem mostrar o valor.
  - **Segurança:** toda falha de decifragem vira `CifraInvalida`, com mensagem fixa, e o evento `contato.decifrar_falhou` leva só o tipo do erro. Regra nova do Semgrep `gabinete-cripto-so-no-modulo`. `cryptography==50.0.2` passa a ser dependência direta, na mesma versão que já estava no lock.
  - **Testes:** 16 novos de banco e 82 da API (74 unitários e 8 de integração, com o banco real), com sentinelas de nome, telefone, e-mail e material de chave que não podem aparecer em log, mensagem de erro ou `repr`.
- PR #27, logs estruturados e inventário de logs (migration 0012). Inventário em [docs/seguranca/inventario-de-logs.md](docs/seguranca/inventario-de-logs.md):
  - **Logs da API:** JSON de uma linha por evento, com campos de lista fechada (`logs.py`, sem dependência nova). O nome do evento é fixo, e argumentos de interpolação são descartados. A exceção sai só com tipo, `sqlstate` e frames de toda a cadeia (`__cause__` e `__context__`), nunca com o texto, que pode trazer o `DETAIL` do banco. O `uvicorn.error` e as bibliotecas que caem no logger raiz usam o mesmo formatador; o log de acesso do uvicorn foi desligado e substituído por `http.requisicao`, com o filtro do PR #19 mantido; o `--log-config` do `Dockerfile.dev` põe em JSON até o processo de reload do uvicorn.
  - **Correlação:** `request_id` gerado no servidor em toda requisição (o do cliente é ignorado), devolvido em `X-Request-ID`, em `http.requisicao` e no evento de auditoria, inclusive no que os gatilhos gravam (0012). Ausente, vazio ou fora do formato vira `NULL`, sem erro. O 500 não tratado é respondido pelo middleware, genérico e com os cabeçalhos de segurança.
  - **Postgres:** `log_error_verbosity = terse` (sem o `DETAIL` com a linha recusada, achado A6) e `log_min_error_statement = panic` (sem a linha `STATEMENT`, que gravaria inteiro um SQL avulso com literal) no compose. Este segundo veio da validação real: com só o `terse`, um `INSERT` com literal deixava o valor no log.
  - **Semgrep:** regra `gabinete-log-evento-fixo` contra f-string, `.format()`, `%`, `+`, variável e argumento posicional extra em chamadas de log, com fixtures.
  - **Testes:** 12 novos de banco e 28 da API, com valores-sentinela (e-mail, telefone, CPF, cookie, token, `code`, `state`, `DETAIL` e uma cadeia de exceções) que não podem aparecer em nenhuma linha.
- PR #26, motor de SLA com calendário oficial (migration 0011, seeds 0003 e 0004). Regras em [docs/dados/calendario-e-sla.md](docs/dados/calendario-e-sla.md):
  - **Calendário:** cada data com a norma e o link, conferidos no texto primário; estaduais só depois de conferida a ADI no STF; municipal só com a lei do Rio; ponto facultativo só com ato da ALERJ. 2026 e 2027 carregados (13 datas por ano). A Sexta-feira da Paixão ficou de fora por falta de lei municipal do Rio. Mudança no calendário é auditada e recalcula só os cards abertos.
  - **Motor:** tudo no banco. Política fotografada na criação, 1ª ação e conclusão, pausa em `aguardando_terceiro` por dias úteis, resultado ao encerrar, situação (no prazo, atenção, estourado, pausado) por `mesa.sla_situacao()` com o limiar de 80% em dias úteis. O gatilho e `mesa.sla_recalcular()` dão o mesmo resultado (24 sequências sorteadas conferem).
  - **BFF e telas:** campos de SLA na listagem e no detalhe; `GET /mesa/areas/{id}/tipos`; campo "Tipo" no Novo card; selo de SLA só quando pede atenção; bloco "Prazos" no detalhe com o link da base legal só em `https`.
  - **Testes:** 71 novos de banco, 8 da API e 14 do Vitest (123 no total). Achado na validação: evento gravado pelo banco, sem autor, aparecia como "por Sem responsável" no histórico; agora diz "pelo sistema".
  - **Navegador, no compose (dados fictícios com o relógio simulado do banco):** selo de atenção, estourado, pausado e 1ª ação estourada; 1ª ação feita com atraso tirando o selo e ficando registrada no detalhe; Novo card com tipo vencendo na data certa; link da base legal com `target="_blank" rel="noopener noreferrer"`. Contraste mínimo de 5,75:1 no claro e 5,83:1 no escuro, nenhuma violação de CSP e página sem rolagem horizontal em 1366 e 375 px.
- PR #24, polimento da Mesa, filtros, checklist e quadro novo (migrations 0009 e 0010):
  - **BFF:** `GET /mesa/cards` ganhou `prioridade` (um ou vários), `responsavel_id` (UUID, `meus` ou `sem_responsavel`) e `busca` (até 80 caracteres, `ILIKE` parametrizado com `%`, `_` e `\` tratados como texto), combinados com o cursor. `GET /mesa/areas/{id}/resumo` devolve o total por status com os mesmos filtros, sob a RLS: card que a pessoa não vê não entra na conta.
  - **Checklist:** o banco tinha só `checklist_marcado` (os itens marcados do checklist de pronto do tipo, conferido ao concluir). O checklist livre virou a coluna `checklist` (0009), com `CHECK` de formato, privilégio de coluna e auditoria só do nome do campo; a API aceita no `POST` e no `PATCH` com o mesmo limite. A listagem ficou mais leve: sem descrição nem checklist, só `checklist_total`, `checklist_feitos` e `tem_descricao`, calculados no banco (o detalhe continua com tudo).
  - **Prioridade Urgente:** o domínio tinha só três níveis (baixa, média, alta). A 0010 troca o `CHECK` por um que aceita `urgente`; API, filtro e telas acompanham.
  - **Quadro novo:** três camadas de superfície (`--canvas`, `--trilho`, `--cartao`) nos dois temas; colunas com filete e ponto na cor do estágio, contador em pílula e "+ Adicionar card" em Backlog e A fazer; cartões com prioridade colorida, prazo com cor semântica, checklist feitos/total, ícone de descrição e avatar do responsável; arrastar e soltar nativo do HTML5 (só classes, sem biblioteca), aceitando só transições válidas, com Encerrados perguntando Concluir ou Cancelar e o limite de WIP levando ao fluxo de exceção. Cabeçalho com menu da conta (avatar: nome, áreas, papéis, Quem sou eu e Sair) e barra de filtros numa faixa só. Detalhe com título limpo, painel lateral próprio, `<progress>` nativo no checklist (e "Ocultar itens marcados"), histórico em linha do tempo e "Salvar alterações" no rodapé fixo do diálogo, que não cobre mais o conteúdo; o diálogo abre em 150 ms (nada com movimento reduzido). Minha fila virou lista operacional.
  - **Telas (primeira rodada):** Mesa até 1600px, sem rolagem horizontal na página (conferido em 1366, 1440, 1024 e 375 px; o quadro cabe inteiro a partir de 1366); colunas com altura cheia e rolagem própria; barra de filtros; contagem real por coluna; nome da área sem repetir; Sair no cabeçalho; detalhe em duas colunas com checklist interativo, motivo recolhido (obrigatório para cancelar e para a exceção de WIP) e "Sem responsável" no lugar de "Ninguém"; véu escuro atrás do diálogo também no tema claro.
  - **Testes:** 28 novos de banco (0009 e 0010), 21 da API (filtros, curinga literal, 422, cursor com filtro, resumo sob a RLS e batendo com a listagem, checklist, contadores da listagem, urgente) e 28 do Vitest (109 no total: arrastar e soltar, Encerrados, WIP pelo arrasto, "+ Adicionar card", progresso e ocultar marcados, menu da conta, avatar, regras de prazo e prioridade, Minha fila).
  - **Navegador, no compose:** chefia e assessor pelo Dex, nos dois temas: checklist gravando com a versão, filtros indo ao servidor, Sair no cabeçalho; nenhuma violação de CSP; contraste mínimo de 6,57:1 no claro e 6,15:1 no escuro com o detalhe aberto.
  - **Navegador, quadro novo (compose, chefia pelo Dex, dados fictícios):** arrastar e soltar com `DragEvent` e `DataTransfer` reais do Chromium (o mouse automatizado do painel não inicia o arrasto nativo): mover A fazer → Em andamento pela API, só colunas válidas marcadas, Encerrados perguntando Concluir ou Cancelar, cancelar abrindo o detalhe com o motivo, limite de WIP abrindo a exceção e a exceção confirmada com motivo no histórico. Varredura de contraste de todo texto visível: mínimo de 5,75:1 no quadro e na Minha fila no claro (5,83:1 no escuro), 7,17:1 e 8,19:1 no menu da conta, 4,6:1 no item marcado do checklist (riscado e esmaecido de propósito) e 6,15:1 no detalhe escuro. Nenhuma violação de CSP; página sem rolagem horizontal em 1366, 1024 e 375 px (o quadro cabe inteiro em 1366). Achado e corrigido na validação: o rótulo do motivo da exceção ficava ilegível sobre o aviso amarelo; agora fica num painel neutro dentro do aviso.
- PR #23, telas da Mesa v0 e membros elegíveis:
  - **BFF:** `GET /mesa/areas/{id}/membros` devolve quem pode ser responsável pela MESMA regra do banco (`mesa.pode_ser_responsavel`, 0007): membro ativo da área ou chefia, só `id`, `nome`, papel na área e se é chefia, sem e-mail. Vê quem escreve na área e o deputado; o resto (e área inexistente) recebe o mesmo 404. O `GET /mesa/areas` ganhou `ve_cards` (o seletor só lista essas) e `membro` (o quadro abre na área da pessoa).
  - **Telas:** navegação Mesa, Minha fila e Quem sou eu (rotas por hash, sem biblioteca); quadro por área com 6 colunas, contagem e "Carregar mais" pelo cursor; Minha fila; novo card com validação; detalhe num `<dialog>` nativo com histórico, edição dos campos permitidos (confidencialidade só para quem coordena) e mudança de status por botões (motivo; cancelar pede o motivo). Erros: versão desatualizada recarrega guardando o que foi digitado; limite de WIP oferece a exceção só a quem coordena; 401, 403, 404 e 422 viram mensagem em português.
  - **Testes:** 24 novos da API (matriz de membros com os 7 perfis em 3 áreas, área inexistente, regra do responsável e usuário ou vínculo inativo fora da lista, lista e gatilho concordando) e 26 novos do Vitest (81 no total), com DOM de verdade: quadro, carregar mais, Minha fila, novo card, edição, status, 409, WIP com e sem coordenação, cancelamento, permissões por perfil, foco do `<dialog>`, cliente e rotas.
  - **Navegador, no compose** com o build de produção, chefia e assessor pelo Dex: criar, editar, mover, 409 com recarga, limite de WIP com a exceção auditada (`tarefa.wip_excedido`), assessor vendo só Fiscalização e sem confidencialidade; nenhuma violação de CSP; contraste mínimo de 6,57:1 no claro e 6,15:1 no escuro, com o painel aberto.
- PR #22, fundação de interface e tema claro/escuro:
  - **Dependências novas** (todas com 7 dias ou mais em 29/11/2026, versão exata): `tailwindcss` e `@tailwindcss/vite` 4.3.5, `@fontsource-variable/manrope` 5.3.0, `lucide-react` 1.77.0, `class-variance-authority` 0.7.1, `clsx` 2.1.1, `tailwind-merge` 3.7.1; só para teste, `happy-dom` 21.0.4 e `@types/node` 26.6.6.
  - **CSP:** a tela ganhou `font-src 'self'` (a fonte é auto-hospedada em `/assets`); continua sem `'unsafe-inline'`, sem `data:` e sem origem externa. O tema inicial é `/assets/tema-inicial.js`, arquivo da mesma origem, sem `defer`, antes do CSS.
  - **Navegador, no compose local** (build de produção na imagem): nenhuma violação de CSP no console em entrada, login real no Dex com `chefia@exemplo.invalid`, "Quem sou eu", troca de tema e Sair; nenhum recurso de outra origem; nenhum atributo `style` nem `<style>` no DOM; a Manrope carregou só o subconjunto latino e tem `tnum` de verdade ("1111" e "0000" com a mesma largura).
  - **Tema:** um botão de ícone no cabeçalho (Sol no escuro, Lua no claro) alterna e grava só `gabinete.tema`; sem escolha, segue o sistema; o reload volta com a escolha antes do primeiro desenho; o tema atravessa o login no IdP; o Sair apaga a escolha (`Clear-Site-Data`), e o reload volta "Sistema".
  - **Contraste medido na tela** (cor computada de cada texto contra o fundo real): mínimo de 7,17:1 no claro e 8,19:1 no escuro, deslogado e logado.
  - **Testes:** 34 novos do Vitest (55 no total): tokens e contraste do `estilo.css`, código sem `style`/`innerHTML`/cor direta/armazenamento fora do tema, `tema.ts` e o `tema-inicial.js` dando o mesmo resultado em todas as combinações, `ThemeToggle` (botão de ícone) e `useTema` com DOM de verdade (`happy-dom`), contrato de cada primitiva. Regra nova do Semgrep `gabinete-storage-so-tema`, com fixture no `seguranca.yml`.
- PR #21, auditoria do vínculo com o IdP (migration 0008):
  - **Eventos:** `identidade.vincular`, `identidade.alterar` (nomes dos campos; de/para de usuário e emissor), `identidade.desvincular` e `identidade.truncar`, sempre por `auditoria.registrar()`.
  - **Quem rodou:** com usuário na transação, o evento é da pessoa (ator `usuario`); sem usuário (seed, migration, lote do `app_migrator`), é `servico` com o `papel_banco`. O gatilho é `SECURITY INVOKER` para isso, com `search_path` fixo e sem `EXECUTE` para nenhum papel de aplicação.
  - **Sem o `sub`:** nem em claro nem em hash (um SHA-256 de identificador sequencial do IdP se reverte); o rastro usa o id do vínculo.
  - **Testes:** 16 novos de banco (inserir pelo admin e sem usuário, revínculo em lote para um segundo emissor, trocar `sub`, mudar usuário e emissor, `UPDATE` sem mudança, apagar, truncar, `app_api` ainda sem `DELETE`, regras da 0006, ACL, `search_path` e cadeia íntegra).
  - **Compose:** upgrade 0007 → 0008 no banco local, com o seed reaplicado.
- PR #20, API de cards da Mesa (migration 0007):
  - **Rotas:** `GET /mesa/areas`, `GET /mesa/cards` (filtros de área, status e responsável; cursor), `GET /mesa/minha-fila`, `GET /mesa/cards/{id}` (com o histórico), `POST /mesa/cards`, `PATCH /mesa/cards/{id}` e `POST /mesa/cards/{id}/mover`.
  - **Matriz pelas rotas:** 7 perfis × 6 cenários × 6 ações (ver, listar, editar, mover, concluir, reclassificar), com sessão real e o card pedido pelo UUID, mais criar em 3 áreas. A expectativa sai de um oráculo escrito da regra.
  - **IDOR e entrada:** card invisível e inexistente dão o mesmo 404 nas três rotas. Campo fora do esquema dá 422 (criador, versão, demanda, finalidade, conclusão, status no `PATCH`). O banco recusa as mesmas colunas pelo GRANT.
  - **WIP:** o 4º card em andamento dá 409; a coordenação passa com `excecao_wip` e fica `tarefa.wip_excedido`; a troca de responsável no `PATCH` segue a mesma regra. Sob corrida, duas transações, a segunda espera o lock (namespace 7001) e é recusada.
  - **Lock otimista:** versão velha dá 409; dois `PATCH` simultâneos com a mesma versão dão um 200 e um 409.
  - **Paginação:** ordem `criado_em DESC, id DESC` com cursor; cinco cards com o mesmo `criado_em` saem em 3 páginas sem repetir, mesmo com edição entre elas.
  - **Compose:** upgrade 0006 → 0007 e o seed `0002_mesa_sintetico.sql` no banco local; as rotas responderam por `curl` com uma sessão sintética da coordenadora (revogada no fim).
  - **Testes:** 81 novos de banco e 310 de integração da API. Dois testes de banco antigos mudaram o erro esperado (agora falta de privilégio na coluna, antes da regra).
- PR #19, log de acesso sem query string:
  - **Antes:** o uvicorn gravava a URL inteira do `/auth/callback`, com `code` e `state`.
  - **Depois:** o filtro do `log_acesso.py` deixa só cliente, método, caminho, versão e status.
  - **Testes:** 10 novos, num uvicorn real em porta local (h11 e httptools, app criado antes e depois do `log_config`). Sem a chamada em `criar_app()`, os 4 do uvicorn real falham.
  - **Compose:** a linha do callback sai `"GET /auth/callback HTTP/1.1" 303`, sem os valores.
- Spike do IdP (ADR 0002), contra o Zitadel Cloud Free com o usuário sintético `teste-gabinete` e uma passkey:
  - **Discovery:** só `S256` no PKCE, `client_secret_basic` entre os métodos do token e `end_session_endpoint` anunciado.
  - **Login:** code + PKCE `S256` com cliente confidencial e ID token `RS256`, com `iss`, `aud` (duas entradas, com `azp`), `exp`, `iat` e `nonce` aprovados.
  - **Claims:** `amr` veio `["user", "mfa"]` com a passkey; `acr` e `oid` não vieram.
  - **Logout:** `end_session_endpoint` com `post_logout_redirect_uri` funcionou de ponta a ponta.
- PR #16, login e logout OIDC no BFF (migration 0006):
  - **Navegador, contra o Dex real do compose:** "Entrar" levou ao Dex com PKCE `S256`; o login com `chefia@exemplo.invalid` voltou para "Quem sou eu" (Chefia Teste, área e papel Chefia). Nenhuma violação de CSP no console, `localStorage` e `sessionStorage` vazios e o cookie invisível ao JavaScript. "Sair" voltou para "sem sessão", e continuou assim ao recarregar. No banco: `auth.login_sucesso` e `auth.logout` com a chefia como autora, a sessão revogada com motivo `logout`, nenhum login pendente sobrando e a cadeia de auditoria íntegra.
  - **Upgrade 0005 → 0006** no banco local, com o seed reaplicado (vínculos do Dex para a chefia e o assessor).
  - **Testes:** 22 novos de banco (uso único e prazo de 10 min do pendente, formato, teto de 10.000, nenhum papel lê a tabela, resolução exata do vínculo, usuário desativado, `app_api` sem leitura livre dos vínculos, ACL e `search_path` das funções); 47 novos da API, com um IdP falso que só atende pela URL interna e confere `client_secret_basic` e PKCE (claims `iss`, `aud`, `azp`, `exp`, `iat`, `sub` e `nonce`; `alg` `none` e HS256; chave trocada; `hd`, `amr` e `acr`; claim `oid`; fluxo completo com sessão e auditoria; `state` adulterado, reusado ou sem cookie; usuário sem vínculo ou desativado; erro do IdP; rotação da sessão; logout com CSRF, `Clear-Site-Data` e `end_session_endpoint`; IdP fora do ar); 11 novos do Vitest (link de Entrar, aviso, botão Sair, cliente do logout recusando destino `javascript:` e `data:`).
  - 600 de banco, 95 da API e 21 do Vitest verdes; `ruff`, `ruff format`, `mypy --strict`, `tsc --noEmit`, `actionlint`, Semgrep completo (0 achados), gitleaks e Trivy (lockfiles e imagem) limpos.
- PR #15, esqueleto do `apps/web` e tela "Quem sou eu":
  - **Versões** (todas publicadas há 7 dias ou mais em 29/11/2026, exceto a imagem do Node, abaixo): React 19.3.1, Vite 8.3.8, Vitest 5.1.1, TypeScript 5.9.3, pnpm 12.23.0, Node 26.13.1 (`bookworm-slim`, por digest). O `pnpm-lock.yaml` tem 74 pacotes.
  - **Tela sob CSP estrita:** `GET /` devolve o `index.html` com `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`, `X-Frame-Options: DENY` e `Cross-Origin-Opener-Policy: same-origin`. O build não tem script nem estilo inline. No Chromium do app, a página carregou sem nenhuma violação de CSP, e nada foi gravado em `localStorage` ou `sessionStorage`.
  - **Estados:** o 401 do `/me` vira a tela "sem sessão" (vista no navegador). O 200 com uma sessão sintética da estagiária foi conferido por `curl` (id, nome, áreas e papéis) e pelo Vitest; no navegador, não, porque um cookie `HttpOnly` antigo de um teste local em `localhost` ocupava o nome. A sessão de teste foi revogada.
  - **Imagem:** o Node fica só no estágio de build; a imagem final não tem `node` e roda como uid 10001. `docker compose up` com `db`, `migrate`, `api` e `dex` saudáveis.
  - **Testes:** 10 do Vitest (6 do cliente do `/me`, 4 da tela), 6 novos da API (CSP e cabeçalhos do `/`, assets com `nosniff`, 404 sem listar pasta, API sem build, JSON com a CSP de antes e `/me` protegido com a tela servida). 578 de banco e 48 da API verdes. `actionlint`, Semgrep completo (241 regras, 0 achados), Trivy fs (0 em `uv.lock` e `pnpm-lock.yaml`, inclusive dev) e Syft no `apps/web` rodaram localmente com os digests do workflow.
- PR #14, card restrito e matriz de autorização (migration 0005):
  - **Regra do card restrito** (decidida em 29/11/2026): chefia, deputado, responsável, quem criou e coordenador ou assessor da área dona; estagiário não vê; compartilhar não abre (e só card interno pode ser compartilhado); escrever exige ver o card; marcar como restrito exige continuar vendo. Comentário e histórico herdam a regra porque consultam o card sob a RLS de quem pergunta; o compartilhamento ganhou a regra explícita. Funções novas `SECURITY DEFINER` com `search_path` fixo e `EXECUTE` só para o `app_api`.
  - **Matriz:** 7 perfis × 9 cards × 7 ações = 441 combinações pelo UUID direto (164 permitidas, 277 negadas), com a expectativa vinda de um oráculo escrito a partir da especificação, e não do SQL. Mais 9 cenários nomeados de IDOR horizontal e vertical, funções de chefia, admin e auditor, separação institucional × eleitoral e revisão humana. **Sem a `0005`, 33 combinações falham.**
  - **API:** 3 testes pela sessão real (`contexto_do_usuario`): o card restrito pelo UUID dá 200 para a coordenadora e 404 para a estagiária da área e para o assessor de outra área.
  - **Upgrade 0001 → 0005** num banco com seed e um card restrito criado na `0004`: a estagiária via o card na `0004` e deixa de ver na `0005`; a cadeia de auditoria fica íntegra.
- PR #13, contexto do usuário e eventos de segurança:
  - **Ponto único:** `auth/contexto.py` valida o cookie com `core.sessao_validar()`, faz commit da renovação, abre a transação de trabalho e grava `app.usuario_id` a partir do que o banco devolveu. É o único arquivo autorizado: a regra `gabinete-usuario-id-so-no-contexto` acusa o nome em qualquer outro código da aplicação, e o `seguranca.yml` testa a regra com fixtures (acusa `rotas/forjar.py` e não acusa o arquivo autorizado nem `app.usuario_idade`). O Semgrep completo, como no CI, sai limpo.
  - **Eventos em transação própria:** `auth.sessao_invalida` (ausente, malformado, recusada), `auth.acesso_negado` (com o autor) e `auth.csrf_recusado`, só com método, rota e motivo. Testado que o evento fica e que a escrita da rota volta junto com a transação de trabalho, e que o token não aparece em nenhum evento.
  - **CSRF:** `POST`, `PUT`, `PATCH` e `DELETE` só com `Sec-Fetch-Site: same-origin`, ou sem ele com `Origin` igual a `GABINETE_ORIGEM_PUBLICA`; sem nenhum dos dois, recusa.
  - **`GET /me`:** devolve id, nome e as áreas e papéis que o banco calcula pelo usuário da transação; header e query string não trocam o usuário.
  - 23 testes novos da API (16 → 39): 13 de CSRF sem banco e 10 de integração contra o Postgres (401 auditado sem cookie, malformado ou desconhecido; revogada; expirada; 200 para estagiária e chefia; não forja; acesso negado com rollback; CSRF auditado).
- PR #12, sessão no servidor (migration 0004):
  - **Banco:** `core.sessao` guarda só o SHA-256 do token; nenhum papel de aplicação lê ou grava a tabela (`FORCE` RLS, sem `GRANT`), e o `app_api` só usa as quatro funções `core.sessao_*` (`SECURITY DEFINER`, `search_path` fixo, `EXECUTE` só para ele). 18 testes novos de banco: só o hash gravado, renovação da atividade, expiração por 30 min de inatividade e por 12 h mesmo com atividade, logout, rotação no login novo, token adulterado ou inexistente, usuário desativado, revogação de todas (o próprio ou o admin, auditada), nenhum papel na tabela e ACL e `search_path` das funções.
  - **API:** 7 testes novos: token de 256 bits, só o hash vai ao banco, token malformado nem chega ao banco, `Set-Cookie` exato (`__Host-gabinete_sessao=…; HttpOnly; Path=/; SameSite=lax; Secure`), cookie apagado e ciclo de vida como `app_api` contra o Postgres.
  - **Upgrade 0001 → 0002 → 0003 → 0004** num banco existente: cadeia de auditoria íntegra em todas as etapas; o `app_api` recebe `permission denied` ao ler `core.sessao`.
  - **Cookie em `http://localhost`:** no Chromium 156, `__Host-` com `Secure` é aceito e devolvido em `http://localhost` e em `http://127.0.0.1` (`isSecureContext` = true), e o `document.cookie` não o vê (`HttpOnly`). Outros navegadores não foram testados.
- PR #11, Dex:
  - **Healthcheck:** `wget --spider` em `/dex/healthz` (a imagem é Alpine, com o `wget` do busybox), com `read_only` e `cap_drop` mantidos. `docker compose ps` mostra `api`, `db` e `dex` como `healthy`, e o discovery responde `200`.
  - **PKCE:** com `oauth2.pkce` (`enforce: true`, `codeChallengeMethodsSupported: ["S256"]`, opção que existe no `cmd/dex/config.go` da tag v2.46.1), o discovery anuncia só `S256`. Um pedido com `plain` volta com `invalid_request` ("Unsupported PKCE challenge method"), sem PKCE também ("PKCE is required"), e com `S256` segue para o login.
- PR #10, supply chain:
  - **Proveniência da imagem do `uv`:** o passo do `seguranca.yml`, extraído do YAML e rodado com o `gh` 2.106.0, aprova o digest do `Dockerfile.dev`: SLSA v1, `publish-docker-image.yml` do `astral-sh/uv`, commit `e3e7c1e` da tag `0.13.10`. Falha (`exit 1`) com digest de outra imagem, com tag 0.13.9 e o digest da 0.13.10, sem digest, com duas referências e com tag inexistente.
  - **Backend `uv_build`:** constrói por "direct build" sem baixar dependência de build; o `uv.lock` não muda. Com a faixa do `uv_build` excluindo o uv em uso, o `--require-build-hashes` falha (`exit 1`), como esperado.
- `dependabot.yml` aceito pelo GitHub: os três ecossistemas rodaram e abriram os PRs #4 (`setup-uv` 10.4.0) e #5 (`httpx2` 2.16.2, `hatchling` 1.33.0), revisados (SHA da tag, hashes e attestations no PyPI) e mergeados. O cooldown funciona no Docker Hub e é pulado no ghcr.io.

## O que ainda NÃO foi validado

- Login OIDC contra o Google Workspace, o destino previsto no ADR 0002. Ele depende do domínio do mandato e de um spike próprio para logout sem `end_session_endpoint`, `amr`/`acr` e `hd`. Até agora foram testados o Dex de dev e o Zitadel Cloud Free.
- Portabilidade para Azure Database for PostgreSQL (papéis, `CREATE ROLE`, `ALTER DEFAULT PRIVILEGES` e dono do banco) fica para a S6.

## Pendências conhecidas

- **Achados do modelo de ameaças** ([docs/seguranca/ameacas-stride.md](docs/seguranca/ameacas-stride.md), confirmados em teste no Postgres 18):
  - A1 (corrigido pela migration 0002): `auditoria.registrar()` aceitava `p_ator_tipo = 'servico'` com usuário na sessão e gravava o evento sem autor. Agora recusa.
  - A2 (mitigado no PR #13): a API podia trocar `app.usuario_id` e agir como outra pessoa. Agora só `auth/contexto.py` grava o valor, a partir de `core.sessao_validar()`, e uma regra do Semgrep barra o resto do código. Resta o código da API comprometido ou injeção de SQL (ver S1 no STRIDE).
  - A3: o `app_worker` lê `atendimento.contato` sem filtro de RLS. Decidir sobre a chave na S3.
  - A4: o dono desliga o gatilho da auditoria; hoje isso só é detectado. Fecha com a âncora externa (S5).
  - A5 (corrigido pela migration 0003): telefone passava no `CHECK` do `detalhe` da auditoria.
  - A6 (achado e corrigido na 0003): a violação de `CHECK` devolvia a linha inteira, com o dado, no `DETAIL` do erro e no log do Postgres. Os limites da regex estão no ADR 0004.
- **IdP ([ADR 0002](docs/adr/0002-idp-gerenciado-via-oidc.md)):** a configuração do Zitadel está no ADR. Em homologação ela usa `GABINETE_OIDC_AMR_EXIGIDO='["mfa"]'`, sem `acr`, `sub` como claim e redirect e post-logout cadastrados exatos. Ainda falta:
  - a governança da instância: duas contas administrativas dedicadas com passkey, nenhuma pessoal;
  - registrar os limites do plano Free no runbook;
  - conferir a política de login, para que "só passkey" não dependa só do `amr`;
  - avaliar com o jurídico a região `us1` antes de cadastrar a equipe real;
  - na migração para o Google: definir como os vínculos antigos saem (o rastro do vínculo já existe desde a 0008) (a aplicação não tem `DELETE` em `core.identidade_externa`). Configurar `GABINETE_OIDC_HD` e aceitar que o logout é só local (o Google não tem `end_session_endpoint`).
- **Login sem rate limit:** `/auth/login` não exige sessão. O teto de 10.000 logins pendentes protege o banco, mas não há limite por IP (S5).
- **Authlib sem tipos:** o `mypy` ignora a falta de stubs só para `authlib.*`; o uso se resume a duas funções puras (desafio PKCE e montagem da URL), com o retorno passando por `str()`. HTTP e JWT são do `httpx2` e do `joserfc`, tipados.
- O `Dockerfile.dev` atualiza a `libzstd1` à parte (CVE-2026-124851). Remover essa linha quando um digest novo da `python:3.14-slim` já trouxer a correção. O PR do Dependabot com o digest novo é a hora de conferir.
- **Pins atualizados à mão** (o Dependabot não alcança): imagens do `infra/compose.yaml`, o Postgres do `ci.yml` (mesmo digest do compose, trocar os dois juntos) e as imagens dos scanners no `seguranca.yml`. Quando o Dependabot subir o `uv` no `Dockerfile.dev`, atualizar no mesmo PR:
  - a versão e o checksum do `setup-uv` no `ci.yml`;
  - a faixa do `uv_build` no `[build-system]` do `pyproject.toml`. Se ela ficar para trás, o `--require-build-hashes` quebra o CI em vez de baixar o backend sem hash.

  A proveniência dessa imagem o `seguranca.yml` verifica sozinho; a idade ainda se confere pela data da release em `astral-sh/uv`, porque o cooldown não vale no ghcr.io.
- **Limites da cadeia de build e de imagens:**
  - `--require-build-hashes` é experimental no uv 0.13 (`--preview-features build-dependency-hashes`). Se mudar numa versão nova, o CI falha fechado.
  - O `uv.lock` não registra dependências de build. Por isso o controle é não ter nenhuma, com o "direct build" do `uv_build`. Se um dia entrar um pacote com outro backend, ou uma dependência só em sdist, volta a precisar de hash.
  - A imagem base `python:3.14-slim` (Docker Official Image) não tem attestation do GitHub, e a proveniência dela não é verificada. Ficam o digest e o Trivy.
  - O `gh` que verifica a attestation vem da imagem do runner do GitHub, não de uma versão fixada.
  - A attestation prova **de onde** veio a imagem do `uv` (workflow oficial, commit da tag), não que o código da Astral é inofensivo.
- **Pool de conexões antes de produção:** hoje cada requisição autenticada abre uma conexão ao banco, mais uma por evento de segurança (PR #13). Serve em dev; em staging e produção precisa de pool (por exemplo `psycopg_pool`).
- O Semgrep não lê `apps/api/Dockerfile.dev` (só reconhece `Dockerfile` e `*.dockerfile`); o Trivy cobre esse arquivo.
- O Trivy em `uv.lock` e `pnpm-lock.yaml` roda com `--include-dev-deps`: as dependências de build e teste também derrubam o check.
- **`apps/web`:**
  - A imagem `node:26.13.1-bookworm-slim` foi publicada em 24/11/2026: tinha 5 dias quando foi fixada, abaixo do cooldown de 7. Conferir o digest de novo (ou aceitar o primeiro PR do Dependabot) antes do portão.
  - Não existe atalho de dev para criar sessão pela tela: o único caminho é o login OIDC.
  - O SBOM do `apps/web` vem do `pnpm-lock.yaml`, não do bundle: diz o que foi usado no build, não o que ficou no JavaScript servido.
  - Sem linter próprio de TypeScript/React (ESLint): hoje valem o `tsc` estrito, os testes de código do `identidade.test.ts` e o Semgrep `p/typescript` e `p/react`.
  - Dialog, Popover, Select e afins (Radix ou outra) só entram validados no navegador contra a CSP: algumas dependências injetam `<style>`, que a `style-src 'self'` bloqueia.
- Proteção da `main` com checks obrigatórios: o primeiro CI verde já saiu; falta configurar no GitHub. Atenção: com `paths-ignore`, um PR só de documentação não roda o `ci.yml`, então ele não pode ser check obrigatório sem ajuste. E "exigir revisão do `CODEOWNERS`" só faz sentido com um segundo revisor: com um só, trava os próprios PRs.
