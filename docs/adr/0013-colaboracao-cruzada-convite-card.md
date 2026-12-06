# ADR 0013: Colaboração cruzada segura (`mesa.convite_card`)

Data: 05/12/2026. Status: aceita. Estende a autorização da Mesa ([migration `0005`](../../db/migrations/sql/0005_card_restrito.sql)),
o modelo de ponteiros e `@menções` do [ADR 0008](0008-notificacoes-mencoes-e-seguir-card.md), os `@handles` únicos do
[ADR 0007](0007-perfil-nome-de-exibicao-foto-de-avatar-e-conta-no-idp.md) (PR #43), a trilha imutável do
[ADR 0004](0004-trilha-de-auditoria-imutavel.md) e o princípio de papéis sem superpoderes do
[ADR 0003](0003-rls-e-papeis-sem-superpoderes.md). **Não revisa nenhuma regra do `CLAUDE.md`.**

## Contexto

Até aqui, um card `interno` só atravessava áreas por `mesa.compartilhamento`, que abre a leitura para **toda** uma área
destino. Na rotina do gabinete, porém, é comum precisar de parecer técnico ou insumo pontual de **uma pessoa** de outra
área (por exemplo, um assessor do Legislativo opinando num card de Fiscalização) sem expor o card inteiro à fila da outra
equipe e sem transferi-lo de área ou de responsável.

Dois riscos precisavam ser barrados por desenho:

- **Menção (`@handle`) nunca pode conceder acesso.** Em ferramentas que abrem o item automaticamente ao mencionar alguém
  num comentário, um erro de digitação ou um convidado mal-intencionado escala o acesso do card para terceiros.
- **Card `restrito` nunca sai do círculo estrito da área dona.** Demandas sensíveis ou com dado de cidadão continuam
  restritas a `chefia`, `deputado`, responsável, criador e coordenador/assessor da área dona (`0005`), sem exceção por
  convite — nem na criação do convite, nem quando um card `interno` já com convidados é promovido a `restrito`.

## Decisão

1. **Convite explícito por pessoa (`mesa.convite_card`).** Tabela `mesa.convite_card (tarefa_id, usuario_id, concedido_por,
   origem, criado_em)` com `PRIMARY KEY (tarefa_id, usuario_id)`, `origem = 'manual'` (`CHECK (origem IN ('manual'))`) e
   `CHECK (usuario_id <> concedido_por)`. Não existe `UPDATE`: convite é concedido (`INSERT`) ou revogado (`DELETE`).
2. **Bloqueio absoluto para `restrito`, na escrita e na leitura.**
   - **Na escrita:** tanto a política `convite_card_inserir` quanto o gatilho `BEFORE INSERT` (`mesa.convite_card_antes`)
     recusam qualquer card cuja `confidencialidade` não seja `'interno'` (`CONSTRAINT = 'convite_card_apenas_interno'`),
     valendo inclusive para o dono das tabelas.
   - **Na leitura (revogação lógica imediata):** `tarefa_ler` e `mesa.usuario_ve_card(usuario, card)` só consultam
     `mesa.convite_card` dentro do ramo `confidencialidade = 'interno'`. Se a coordenação marcar um card `interno` como
     `restrito`, todos os convites deixam de valer **na hora** — no detalhe, nos comentários, nos checklists, nos anexos,
     em `Minha fila`, no sininho e na revalidação do outbox de e-mail (`mesa.saida_preparar`) — **sem apagar as linhas**
     (mesmo princípio do ADR 0008, decisão 7). Se o card voltar a `interno`, os convites não revogados voltam a valer;
     quem escreve no card também pode revogá-los a qualquer momento.
3. **Menção (`@handle`) nunca concede acesso.** `mesa.comentario_sanear_mencoes()` continua filtrando `mencionados` por
   `mesa.usuario_ve_card` em silêncio (T16): mencionar alguém que não vê o card não cria convite, não gera notificação e
   não revela pela resposta quem viu ou deixou de ver. Para mencionar alguém de outra área, primeiro quem escreve no card
   concede o convite explícito; a partir daí, a pessoa passa em `usuario_ve_card` e aparece em `mesa.mencionaveis(card)`.
4. **Permissão do convidado: lê e comenta, nunca escreve.**
   - O convidado ganha leitura do card (`tarefa_ler`) e de suas subtabelas de leitura (comentários, checklists, links,
     anexos, etiquetas e histórico), pode **comentar** (`comentario_inserir`), **seguir/silenciar** (`observador_*`),
     abrir o card por link ou notificação (`#/mesa/card/<uuid>`) e vê o card aberto em **`Minha fila`** com indicação
     discreta da área de origem.
   - Ao ser convidado, `mesa.seguir_auto(tarefa_id, usuario_id, 'convite')` inscreve o convidado como observador (usando
     `ON CONFLICT DO NOTHING`, sem reativar quem já havia silenciado e sem quebrar o convite se o card já estiver nos 200
     observadores).
   - O convidado **não escreve** no card: `tarefa_escrever`, `mesa.mover`, `app.pode_escrever_area`,
     `app.pode_concluir_area`, `mesa.pode_ser_responsavel` e as políticas de escrita de checklists, links, anexos,
     etiquetas e convites continuam exclusivos de quem escreve na área dona. Convidado nunca convida terceiros nem vê a
     lista de outros convidados.
5. **Privilégios mínimos e zero função nova exposta.**
   - `mesa.usuario_ve_card(uuid, uuid)` permanece `SECURITY DEFINER` com `search_path = pg_catalog, pg_temp` e **sem
     `EXECUTE` para `app_api`** nem para qualquer outro papel de aplicação.
   - Em `db/tests/matriz_privilegios.json`, `app_api` recebe apenas `SELECT`, `INSERT (tarefa_id, usuario_id,
     concedido_por)` e `DELETE` em `mesa.convite_card` (sem `origem` e sem `criado_em` no `INSERT`, sem `UPDATE` e sem
     nenhuma função nova com `EXECUTE`). `app_worker`, `app_notificador`, `app_intake` e `app_auditor` têm **zero**
     acesso à tabela.
   - Para evitar recursão entre políticas de RLS (`tarefa_ler` consulta `mesa.convite_card`), `convite_card_ler` usa
     apenas os auxiliares `SECURITY DEFINER` já existentes (`mesa.area_da_tarefa` e
     `mesa.card_visivel_pela_confidencialidade`, padrão da `0005`): o convidado lê só a própria linha e quem escreve na
     área lê todos os convites do card.
6. **Teto de 20 convites por card e auditoria sem dado pessoal.**
   - `mesa.convite_card_antes()` serializa as inclusões do card com `pg_advisory_xact_lock(7007, hashtext(tarefa_id))` e
     barra o 21º convite (`CONSTRAINT = 'convite_card_teto_por_card'` → `422 limite_de_convites`). Quando há usuário na
     sessão sem escrita no card, o gatilho cede a vez à RLS para recusar com `insufficient_privilege`, sem vazar se o
     card é `restrito` ou se atingiu o teto.
   - `mesa.auditar_convite_card()` grava `tarefa.convidar` (no `INSERT`) e `tarefa.revogar_convite` (no `DELETE`) via
     `auditoria.registrar()`, levando somente `{tarefa_id, area_id, convidado_id}` — nunca nome, `@handle` ou e-mail.
7. **Rotas da API e `404` uniforme contra oráculo de acesso.**
   - `GET /mesa/cards/{id}/convites`: lista os convidados do card `interno` (`usuario_id`, `nome`, `avatar_versao`,
     `handle`, `areas`, `concedido_por`, `concedido_por_nome`, `criado_em`). Só responde a quem escreve no card; para
     quem não vê o card, para card inexistente ou para quem **só lê** o card (convidado, área compartilhada, deputado
     fora da Chefia), devolve o **mesmo `404`**.
   - `GET /mesa/cards/{id}/convites/elegiveis`: lista pessoas ativas em `core.pessoa` elegíveis ao convite (exclui o
     próprio concedente, quem já tem convite no card, membros ativos da área dona, `chefia` e `deputado`), sem e-mail,
     com `404` uniforme se o chamador não escrever no card.
   - `POST /mesa/cards/{id}/convites`: recebe `usuario_id` ou `handle` (`Dar acesso a @handle`), exige que o concedente
     escreva no card e enxergue a pessoa ativa em `core.pessoa` (sob `security_invoker`), respondendo **`404` uniforme**
     se o card não existir, se o chamador não escrever nele ou se a pessoa alvo não existir / estiver inativa. Card
     `restrito` (`card_restrito_sem_convite`), auto-convite (`convite_a_si_mesmo`) e teto (`limite_de_convites`) viram
     `422` com código fixo; convite repetido vira `409` (`convite_ja_existe`).
   - `DELETE /mesa/cards/{id}/convites/{usuario_id}`: revoga na hora (`204`), com `404` uniforme se o chamador não
     escrever no card ou se o convite não existir.
   - `GET /mesa/minha-fila`: inclui os cards abertos em que a pessoa é responsável **ou** convidada (enquanto o card for
     `interno`), expondo `convidado: bool` na listagem.
8. **Interface (`DetalheCard`, `ConvitesCard` e `MinhaFila`).**
   - Na coluna lateral do `DetalheCard`, apenas quem escreve na área vê a seção **Acesso por convite**. Em card `interno`,
     há um combobox ARIA 1.2 (`Dar acesso a @handle ou nome`) no mesmo padrão do autocomplete de `@menções`, seguido da
     lista de convidados com avatar, nome, `@handle` e botão de revogar. Em card `restrito`, o campo dá lugar a um aviso
     claro explicando que cards restritos não aceitam convite fora da área dona. Quem só lê o card não vê a seção nem a
     lista de convidados.
   - Em `Minha fila`, o card recebido por convite exibe o selo discreto `Convidado · {Área}` e não soma no indicador
     pessoal de WIP (`x/3`). Em `Quadro`, abrir `#/mesa/card/<uuid>` funciona inclusive para quem não faz parte de
     nenhuma área visível. Tudo por classes e tokens semânticos, zero `style=` e contraste WCAG AA+ nas 4 paletas × 2
     modos.

## O que não entra

- **Convite com permissão de edição no card:** escrita e movimentação seguem exclusivas da área dona (`0001` e `0005`).
- **Convite com prazo de expiração automático:** a revogação é explícita (um clique) ou imediata ao tornar o card
  `restrito` ou desativar o usuário.
- **Novo tipo de notificação no sininho/preferências só para o convite:** o convidado passa a seguir o card
  automaticamente (`seguir_auto`) e pode ser mencionado com `@handle` em comentário na sequência, reaproveitando os 6
  tipos fechados existentes ([ADR 0010](0010-canais-de-saida-para-a-equipe.md)).

## Consequências e riscos residuais

| Risco | Situação |
| --- | --- |
| Convidado tentar editar, mover, concluir ou convidar outra pessoa | Barrado pela RLS no banco (`tarefa_escrever`, subtabelas e `convite_card_inserir`) e com `404` uniforme nas rotas de convite (STRIDE T23, E13). |
| Mencionar `@handle` num comentário achando que isso dá acesso | Continua cortado em silêncio pelo gatilho do comentário; a dica da interface orienta a convidar na lateral quando a pessoa é de outra área (STRIDE E13). |
| Card `interno` com convidados virar `restrito` | O convite perde efeito imediatamente em `tarefa_ler` e `usuario_ve_card`, sumindo da tela, da fila, do sininho e do outbox sem apagar o registro histórico (STRIDE I30). |
| Sondar `/convites` para descobrir cards de outra área ou quem está convidado | Todas as rotas de convite exigem escrita no card e respondem o mesmo `404` de card inexistente; o convidado nunca vê outros convidados (STRIDE I31). |
| Inundar um card com dezenas de convidados | Teto de 20 convites por card no banco sob `pg_advisory_xact_lock(7007, …)` (STRIDE D14). |

## Verificação

- Banco (`db/tests/test_convite_card.py`, `test_matriz_autorizacao.py`, `test_matriz_privilegios.py`): equivalência de
  `usuario_ve_card` com `tarefa_ler` nos 7 perfis com e sem convite; bloqueio em card `restrito` (inclusive como dono das
  tabelas); conversão `interno → restrito → interno` sem apagar linha; revogação imediata escondendo card e notificações;
  convidado lê e comenta mas não edita, move, conclui, mexe em subtabelas nem vê outros convidados; menção não concede
  acesso; teto de 20 sob lock; auditoria `tarefa.convidar` e `tarefa.revogar_convite` só com UUIDs; `matriz_privilegios`
  exata (`app_api` só com `SELECT`, `INSERT` por coluna e `DELETE`, zero acesso para os demais papéis).
- API (`apps/api/tests/integration/test_convites_banco.py`): convidar por `@handle` e por `usuario_id`, listar, elegíveis
  sem e-mail, revogar, `404` uniforme para sem escrita / card invisível / inexistente / pessoa inativa ou inexistente,
  `422` em card `restrito`, auto-convite e teto de 20, `409` duplicado, convidado vendo e comentando mas levando `403` ao
  editar/mover e `404` ao listar/convidar, presença e saída imediata em `GET /mesa/minha-fila`, logs sem `@handle`.
- Web (`apps/web/src/mesa/convites.test.tsx` e suíte Vitest): `ConvitesCard` com busca por `@handle` e nome, teclado do
  combobox, convidar e revogar, bloqueio explicativo em card `restrito`, ocultação para quem só lê, selo da área de
  origem em `Minha fila` sem inflar WIP, `0 style=` e contraste AA+ nas 4 paletas × 2 modos.
