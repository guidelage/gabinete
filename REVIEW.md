# REVIEW.md — regras do /code-review neste repositório

Vale para o `/code-review` e para o `/eval-builder`. As regras 1 a 8 do `CLAUDE.md` já são checadas: não as repita aqui nem as
reescreva. Este arquivo cobre o que o `CLAUDE.md` não cobre.

## Contexto mínimo

- API em Python 3.14 + FastAPI. O acesso ao banco é **SQL cru com `psycopg`** (`ctx.conn.execute(...)`), sem ORM. Não procure
  `relationship`, `lazy` ou `joinedload`: o N+1 daqui aparece como `execute` dentro de laço.
- O banco é a fonte de verdade: `db/migrations/sql/NNNN_*.sql`, aplicado por um wrapper Alembic `db/migrations/versions/NNNN_*.py`.
- Módulos e onde moram: **Flow30** = schema `mesa` (+ `/mesa/*`, `equipe.compromisso` e `agenda/`); **Atende30/Disk30** =
  `atendimento` e `conversas`; **CRM30** = `crm` e `core.pessoa`; **Consulta30** = `consulta` e `core.consulta_*`.

## Como reportar

- Só comente bug que você consegue descrever com **arquivo:linha, o que quebra e um cenário com valores concretos**. Sem
  cenário, não comente.
- Marque como `important` o que a equipe ou um cidadão atendido sentiria: dado errado, evento duplicado, tela vazia, migration
  que derruba o deploy. Qualquer outra coisa é nit: não comente.
- Uma causa, um comentário. Não repita o mesmo achado em cada arquivo que o contém.

## 1. PostgreSQL e migrations

**N+1 em listagem.** Reporte `execute(` (ou chamada de função SQL como `atendimento.ver_contato`) dentro de `for`, `while`,
compreensão ou `map` que itera o resultado de uma consulta de listagem, exportação (`exportacao/`), relatório (`relatorios/`) ou
busca (`consulta/`). O padrão do repositório é uma consulta só com `= ANY(%s)` ou `JOIN` e montagem em Python
(`_PARTICIPANTES` em `agenda/rotas.py`). Não reporte laço sobre lote fixo e pequeno (configuração, lista de nomes de colunas)
nem a leitura de contato de **um** registro em rota de detalhe. Chamar `ver_contato` por linha de uma listagem é sempre achado:
é N+1 e também gera um evento de auditoria por linha.

**Listagem sem limite.** `SELECT` de rota GET sobre tabela que cresce (`atendimento.demanda`, `mesa.tarefa`, `auditoria.evento`,
`core.consulta_mensagem`, `crm.*`, `social.*`) sem `LIMIT` e sem filtro que o delimite. Tabelas de catálogo (`core.area`,
`core.orgao_rj`, `core.municipio_rj`) ficam de fora.

**Índice ausente.** Consulta nova (ou migration que muda filtro) com `WHERE`, `ORDER BY` ou `JOIN` em coluna sem índice, em
tabela que cresce. Peça o `CREATE INDEX` na mesma migration, ou aponte o índice existente que já serve. O repositório usa índice
composto na ordem do filtro (`(status, atualizado_em DESC)`) e índice parcial (`WHERE coluna IS NOT NULL`). Reporte também filtro
que anula o índice: `lower(coluna) = ...`, `coluna::text`, `ILIKE '%x%'`, sem índice de expressão ou trigram correspondente.

**Alteração destrutiva sem rollback seguro.** O `downgrade()` das migrations levanta `NotImplementedError` de propósito
(a política é restaurar o backup), então "rollback seguro" aqui significa: **a versão anterior da API continua funcionando com o
schema novo**. Reporte, quando o mesmo PR também muda o código que usa o objeto, ou quando nenhum PR anterior parou de usá-lo:
- `DROP TABLE`, `DROP COLUMN`, `DROP FUNCTION`, `RENAME` de tabela, coluna ou função;
- `ALTER COLUMN ... TYPE`, e `SET NOT NULL` sem `DEFAULT` nem backfill na mesma migration;
- `CHECK`, `UNIQUE` ou `FOREIGN KEY` novo em tabela já povoada, sem `NOT VALID` seguido de `VALIDATE CONSTRAINT`;
- `UPDATE` ou `DELETE` sem `WHERE`, ou com `WHERE` mais largo que o descrito no comentário da migration.

**Função com assinatura alterada.** `CREATE OR REPLACE FUNCTION` com outra lista de argumentos **não substitui**: cria uma
sobrecarga e a antiga continua existindo, com os `GRANT` antigos. Exija `DROP FUNCTION` da assinatura velha, a atualização dos
chamadores e o `GRANT`/`REVOKE` da nova, ou que a assinatura seja mantida.

**Integridade do par SQL + Alembic.** Migration nova precisa de: o `.sql` e o `.py` com o mesmo número; `down_revision` igual
à cabeça atual (uma cabeça só); `SECURITY DEFINER` sempre com `SET search_path = pg_catalog, pg_temp`; `GRANT` novo refletido
em `db/tests/matriz_privilegios.json`.

## 2. Google Calendar (Flow30, `agenda/`)

**Fuso horário (`America/Sao_Paulo`, constante `FUSO` em `agenda/google.py`).** Reporte:
- `datetime.now()`, `datetime.utcnow()`, `date.today()` ou `fromisoformat` sem fuso, usados para decidir "hoje", início ou fim
  de dia ou semana, dia útil, prazo ou SLA. Em servidor em UTC, entre 21h e 24h de Brasília isso cai no dia seguinte. Para
  essas decisões exija sempre `datetime.now(FUSO)` ou `.astimezone(FUSO)` (`FUSO` de `agenda/google.py`, ou
  `ZoneInfo("America/Sao_Paulo")`). `datetime.now().astimezone()` é aware, então serve só para **timestamp** (um instante
  gravado ou exibido): em servidor UTC ele carrega o fuso UTC, e por isso não decide "hoje", fim de dia, dia útil nem SLA;
- `dateTime` enviado ao Google sem `timeZone`, ou datetime naive indo para `isoformat()`;
- limite de dia calculado em UTC (`semana.py` e o resumo da semana são os pontos de risco);
- evento de dia inteiro com `dateTime` em vez de `date`, ou `end.date` igual ao dia final: no Google o `end.date` é
  **exclusivo**, então um evento de um dia termina no dia seguinte.

**OAuth: expiração e renovação.** Reporte:
- chamada ao Calendar ou ao Drive com token lido direto de `core.integracao_google` em vez de `tokens.token_de_acesso`
  (que renova quando faltam menos de 90 s);
- tratamento ausente de `invalid_grant`, 401 ou 403 após a renovação (refresh revogado ou expirado). O resultado esperado é o
  usuário voltar ao estado "não conectado" (`409 google_nao_conectado`), nunca 500, nem nova tentativa em laço;
- renovação que descarta ou deixa de gravar um `refresh_token` novo devolvido pelo Google;
- fluxo de autorização sem `access_type=offline` e `prompt=consent` (sem eles o Google não devolve `refresh_token` de novo);
- chamada HTTP ao Google sem timeout explícito, ou retry em 429/5xx sem limite de tentativas e sem espera crescente;
- token, `refresh_token` ou o corpo da resposta do Google em log, em `auditoria` ou em resposta da API.

**Idempotência (evento duplicado).** Reporte:
- `events.insert` chamado a partir de retry, tarefa do worker, duplo clique ou reenvio sem checar antes o `google_event_id` já
  gravado em `equipe.compromisso`;
- criação sem `id` determinístico derivado do compromisso (o Google aceita `id` do cliente em base32hex minúsculo) e sem
  tratar `409` como "já existe". Hoje `conferenceData.createRequest.requestId` é `secrets.token_urlsafe(...)` sorteado a cada
  chamada: qualquer retry cria uma sala e um evento novos;
- evento criado no Google **antes** de gravar o vínculo local, sem caminho que reconcilie quando a gravação local falha (fica
  evento órfão no calendário do usuário);
- editar ou apagar que trata 404 ou 410 como erro (o repositório trata como "já feito");
- coluna nova que guarda id de evento externo sem índice `UNIQUE` parcial.

## 3. Contratos entre Flow30, Atende30, CRM30 e Consulta30

Esses módulos não se importam por código: eles se acoplam por **tabelas, funções SQL e SQL cru escrito em outro módulo**.
Pontos de contato conhecidos: `atendimento.encaminhar_para_mesa` (ponte 1:1 demanda → `mesa.tarefa`), `crm.vincular_demanda`,
`crm.cards_da_pessoa`, `core.pessoa` (lida por `crm`, `atendimento`, `equipe` e `consulta`), `atendimento.buscar_demandas_por_indice`
(usada por `consulta/busca.py`), `equipe.compromisso` (agenda, escala e encaminhar) e as leituras de `relatorios/dados.py` e
`exportacao/rotas.py`, que juntam todos os schemas.

Quando o diff **renomeia, remove ou muda o tipo** de uma coluna, **muda o conjunto de valores** de um status, prioridade, área ou
`CHECK`, **muda a assinatura ou o retorno** de uma função SQL, ou **muda um campo** de resposta ou de corpo em `esquemas.py`,
procure os consumidores (`rg` no nome em `apps/api/src`, `apps/web/src`, `db/` e `db/seeds`) e reporte cada um que o PR não
ajustou. Consumidores a conferir sempre: SQL em string de outro módulo, `relatorios/`, `exportacao/`, `consulta/`,
tipos em `apps/web/src/api.ts` e seeds.

Casos concretos que quebram sem erro de tipo:
- valor novo de status em dicionário fechado (`_STATUS_TODOS` em `atendimento/rotas.py`) ou `Record<Status, ...>` no web: a
  contagem some ou a tela quebra;
- função de leitura que passa a exigir outro papel ou área, ou policy de RLS mais estreita: relatórios, `crm.resumo` e a
  Consulta30 passam a devolver vazio ou 403 sem aviso. Cite qual leitura agregada deixa de enxergar o dado;
- campo obrigatório novo no corpo de um POST ou PATCH: o `apps/web` e a ponte `encaminhar_para_mesa` enviam o corpo antigo;
- campo removido ou renomeado em resposta: `api.ts` e os snapshots em `apps/web/src/__snapshots__` ficam velhos;
- mudança em `core.pessoa` (chave de deduplicação, `UNIQUE`, coluna cifrada): CRM30, Atende30 e Consulta30 leem a mesma linha;
- ponte 1:1 sem a garantia de unicidade que a sustenta (`UNIQUE` demanda ↔ tarefa).

## 4. O que NÃO reportar (anti-ruído)

- **LGPD, PII e "dado pessoal" genéricos em rota de uso interno.** As rotas autenticadas por sessão da equipe e protegidas por
  RLS (`/mesa/*`, `/atendimento/*`, `/crm/*`, `/consulta/*`, `/agenda/*`, `/equipe/*`, `/conversas/*`) não geram alerta do tipo
  "esta rota manipula dado pessoal", "falta base legal", "falta consentimento", "falta anonimização" ou "avalie a LGPD".
  Reporte só o **defeito concreto de um invariante do `CLAUDE.md`**, com cenário: contato lido sem `atendimento.ver_contato()`,
  texto de card, comentário ou dado de cidadão indo para e-mail, notificação, log ou `auditoria.evento`, e rota pública
  (`atendimento/publico.py`, `webhooks/`) devolvendo dado de outra pessoa.
- **Nitpick puramente cosmético:** nome de variável, ordem de import, formatação, comprimento de linha, docstring, comentário,
  português ou inglês, texto de interface, cor, token, espaçamento, animação. `ruff`, `mypy` e o CI já cobrem o que é
  mecânico. **Exceção:** texto que promete o que o código não faz (seção 6) é bug, não cosmético.
- **`except A, B:` sem parênteses** é sintaxe válida do Python 3.14 (PEP 758) e é o estilo do repositório.
- **`downgrade()` com `NotImplementedError`** é a política das migrations; não peça para implementá-lo.
- **Senhas `dev-*`** em `conftest.py`, CI e compose são públicas de propósito, só valem em dev e teste.
- **Dados sintéticos** em `db/seeds` e nos testes; arquivos gerados (`uv.lock`, `pnpm-lock.yaml`, `apps/web/dist`); e
  `docs/` e `plano/`. Em `apps/web/src/__snapshots__`, ignore o ruído do próprio diff do snapshot (ordem, espaçamento,
  classe CSS). **Exceção:** se o PR muda um campo de resposta da API (seção 3) e não atualiza o snapshot que o exibe,
  reporte.
- **Sugestões genéricas:** "adicione testes", "adicione type hints", "extraia uma função", "considere cache". Peça teste só
  quando o diff muda regra de segurança, migration ou contrato da seção 3 e nada em `db/tests` ou `apps/api/tests` o exercita.

## 5. Padrões típicos de código gerado por IA

- **Falha engolida com fallback silencioso:** `try/except` amplo (`Exception`, `psycopg.Error`, erro do Google) que devolve
  `None`, `[]` ou `{}` e segue como se tivesse dado certo. Falha de banco ou do Google deve chegar ao chamador como erro
  tratado (código HTTP e log estruturado), nunca como "lista vazia".
- **Reimplementação:** query ou helper novo que repete um que já existe em outro módulo (`rg` pelo nome da tabela ou pelo
  trecho de SQL antes de comentar), em vez de reusar a função SQL ou o helper existente.
- **API inexistente:** método, assinatura ou parâmetro que não existe na versão real da dependência (`apps/api/uv.lock`,
  `pyproject.toml`, `apps/web/pnpm-lock.yaml`) ou função SQL que nenhuma migration cria. Confira nas versões travadas.
- **Fora do escopo ou teste vazio:** refatoração oportunista que o PR não pediu (renomear, mover, "limpar" código alheio ao
  assunto), e teste que faz mock da própria regra que deveria validar (o mock devolve o resultado esperado e o teste só confere
  o mock).

## 6. O que já escapou (PRs #109 a #114)

- **Função SQL reescrita a partir de texto velho:** migration nova com `CREATE OR REPLACE` parte da definição **vigente no
  banco** (`pg_get_functiondef`), não do último `.sql` que tem o `CREATE` (a 0039 reescreveu funções sem deixar texto).
  Reporte predicado, permissão ou correção que o corpo novo perdeu.
- **Recalcular sem perder aviso:** trigger ou recalculador não passa por `NULL` intermediário, não dispensa alerta não lido
  quando o valor não mudou e deixa reemitir na ida e volta (`A → B → A`). Chave de deduplicação distingue a segunda
  ocorrência legítima (card novo depois do cancelado). Outbox e worker conferem o estado atual antes de enviar.
- **Dia e hora na tela:** "Hoje", "Ontem", agrupamento, hora e contagem de dias em `America/Sao_Paulo`
  (`apps/web/src/lib/datas.ts`), nunca `getDate()`/`getHours()` de um instante nem `Date.UTC` sobre componentes locais.
- **Permissão e estado na tela:** botão ou ação de fila que escreve confere `podeEscrever`; estado terminal (cancelado,
  respondido, aprovado) esconde a ação que não cabe mais.
- **Tela honesta:** o que o texto promete (avisar, salvar, filtrar, quem revisa) é o que o payload envia e a API grava.
- **Testes:** `assert`/`expect` apagado, esperado trocado para casar com o código, `skip` ou exclusão nova sem cobertura
  equivalente é `important`.
