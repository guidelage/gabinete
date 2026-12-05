# ADR 0011: Checklists nomeados, atividade do card e remoção de foto pela chefia

Data: 04/12/2026. Status: aceita. Entrega #38 do fatiamento (fechamento de produtividade e backend do Flow30). Mantém papéis
sem superpoderes ([ADR 0003](0003-rls-e-papeis-sem-superpoderes.md)), audita pelo caminho único do
[ADR 0004](0004-trilha-de-auditoria-imutavel.md) e completa a "remoção por terceiros" que o
[ADR 0007](0007-perfil-nome-de-exibicao-foto-de-avatar-e-conta-no-idp.md) deixou pendente. **Não revisa nenhuma regra do
`CLAUDE.md`:** não há upload novo, canal novo nem dado de cidadão.

## Contexto

Três pedidos de uso real, todos pequenos, que dependiam de decisão de modelo:

- **Mais de um checklist por card.** O checklist era uma coluna `jsonb` (migration `0009`): um só, sem título, regravado
  **inteiro** a cada clique, com a versão do card. Duas pessoas marcando itens se batiam em `409 versao_desatualizada`, e cada
  marcação subia a versão do card inteiro.
- **Achar o que está parado.** Com o quadro cheio, o que falta é saber o que ninguém toca há dias, sem abrir card por card.
- **Tirar uma foto imprópria.** A chefia não tinha como remover a foto de outra pessoa (ADR 0007, pendência).

Restrições que pesam: o texto de um item de checklist é dado de trabalho (pode citar uma pessoa), então **não pode ir para log
nem para auditoria**; "atividade" não pode virar medida de pessoa; e a mudança do checklist **não pode perder dado** de quem já
usa o sistema.

## Decisão

### Checklists nomeados (migration `0021`)

1. **Duas tabelas, não `jsonb`.** `mesa.checklist` (título de 1 a 80 caracteres, sem controle nem só espaço; posição) e
   `mesa.checklist_item` (texto de 1 a 200; `feito`; posição), com chave composta `(checklist_id, tarefa_id)` para o item
   nunca apontar para o checklist de outro card, e `ON DELETE CASCADE`. Marcar um item é um `UPDATE` de uma linha: **não mexe na
   versão do card** e não há `409` entre duas pessoas no mesmo checklist (`feito` é um valor, não uma troca; repetir o pedido
   é inofensivo).
2. **Tetos no banco, sob trava.** 10 checklists por card, 50 itens por checklist e 200 itens por card. Um gatilho por tabela
   (`pg_advisory_xact_lock`, espaço 7006) conta e calcula a **posição automática**; **ninguém grava `posicao`** (o `app_api` não
   tem `GRANT` na coluna). Estourar vira `422` com código fixo (`limite_de_checklists`, `limite_de_itens`,
   `limite_de_itens_no_card`).
3. **Reordenar é uma função.** `mesa.checklist_reordenar(card, ids[])` (`SECURITY DEFINER`, `search_path` fixo) confere
   `pode_escrever_area`, pega a mesma trava e exige **a lista completa e exata** dos checklists do card (repetido, faltando ou de
   outro card: `422 ordem_invalida`). A posição é `DEFERRABLE INITIALLY DEFERRED`, para trocar duas sem colidir.
4. **Mesma regra de escrita de links e anexos.** Lê quem vê o card; cria, renomeia, reordena, marca e remove quem escreve na
   área, **inclusive em card encerrado** (é registro de entrega). RLS pelo card, nunca por flag da tela.
5. **Auditoria só com ids.** `tarefa.checklist_criar|_renomear|_reordenar|_remover` e
   `tarefa.checklist_item_incluir|_editar|_marcar|_remover`. O detalhe leva os ids (o item marcado, também o valor de `feito`; a
   remoção do checklist, o **total** de itens), **nunca título nem texto**: os gatilhos nem leem esses campos para montar o
   evento. Remover um checklist grava **um** evento, não um por item (a remoção em cascata não audita item a item). Um teste
   com sentinelas procura título e texto na auditoria inteira.
6. **A migração não perde nada, e quem não passa, aborta.** Cada card com itens ganha o checklist **"Checklist"** na posição
   0, com os itens na mesma ordem e o mesmo `feito`, o texto aparado (`btrim`). Um bloco `DO` compara as contagens (checklists,
   itens e itens marcados) com as do `jsonb` e **aborta a transação** se divergirem; só então a coluna e o `CHECK` saem. O
   gatilho `tarefa_depois` perde o campo `checklist` (o evento de edição não o carrega mais). `checklist_marcado` (a
   **definição de "pronto" do tipo de demanda**, conferida ao concluir) continua exatamente como era: é outra coisa. A
   migration não tem `downgrade`, como as anteriores. Um teste migra um banco temporário de `0020` (com dados) até o `head` e
   confere: nada perdido, ordem e `feito` intactos, versão do card inalterada.
7. **API.** `GET|POST /mesa/cards/{id}/checklists`, `PUT /mesa/cards/{id}/checklists/ordem`, `PATCH|DELETE
   /mesa/checklists/{id}`, `POST /mesa/checklists/{id}/itens`, `PATCH|DELETE /mesa/checklist-itens/{id}`. Card, checklist ou
   item que a pessoa não vê: **404 igual ao de inexistente**; vê e o banco recusa a escrita: 403 auditado (o tratador global de
   `InsufficientPrivilege`). Marcar e incluir devolvem o **checklist inteiro**, que é o que a tela redesenha. O card no
   detalhe traz `checklists` (cada um com seus itens); a listagem continua leve, com `checklist_total`, `checklist_feitos` (somas
   de todos os checklists) e `checklists_total`. A coluna `checklist` do `PATCH /mesa/cards/{id}` deixa de existir.

### Atividade do card (migration `0022`)

8. **Uma tabela lateral, `mesa.tarefa_atividade (tarefa_id, ultima_em)`, mantida por gatilho.** Guardar a última atividade em
   `mesa.tarefa` faria cada marcação de item disparar `mesa.tarefa_antes`, que **sobe a versão** e levaria a pessoa que está
   editando o formulário a um `409`. Na tabela lateral, nada disso acontece. **Só o banco escreve** (gatilhos `SECURITY DEFINER`);
   o `app_api` só tem `SELECT`, e só dos cards que vê (RLS). A tabela guarda **QUANDO, nunca QUEM**: não serve para medir pessoa,
   só card parado (um teste confere que as colunas são exatamente `tarefa_id` e `ultima_em`).
9. **O que conta como atividade:** criar o card; editar campo, mudar de status ou de responsável (o gatilho do card só avisa
   quando a **versão sobe**; o recálculo do SLA, que não sobe, não conta); comentar; incluir e remover link e anexo; aplicar e
   remover etiqueta; **qualquer** operação de checklist. **Não conta:** ler, seguir e silenciar, notificação, alerta de SLA e o
   e-mail. O relógio é `app.agora()`, o mesmo do SLA, então os testes andam com `app.agora_simulada`.
10. **O registro inicial vem de um gatilho `AFTER INSERT` em `mesa.tarefa`** (com `criado_em`), e o backfill da migration usa o
    `greatest` de card, comentários, anexos, links, etiquetas, checklists e itens. Remoções passadas não deixam rastro e não
    entram.
11. **Cinco faixas, uma por vez, em dias de calendário** (`app.agora() - interval`): `ativos_24h`, `ativos_7d`, `parado_7d`,
    `parado_14d`, `parado_30d`. `parado_*` **exclui `concluido` e `cancelado`**: card encerrado não está parado, está pronto. O
    filtro vale no quadro, na tabela, no **resumo da área** (mesmas regras, números iguais) e em **Minha fila**, que agora usa
    o **mesmo** `_filtros_do_quadro` do quadro (uma regra só). Faixa inválida: `422`. A listagem devolve `ultima_atividade_em`
    (coluna "Última atividade" na tabela). Ordenar por atividade fica fora desta entrega.

### Remoção de foto pela chefia (migration `0022`)

12. **Só `chefia`, motivo de lista fechada.** `core.perfil_moderar_foto(pessoa, motivo)` e `core.fotos_da_equipe()` são
    `SECURITY DEFINER`, com `search_path` fixo e `EXECUTE` só para `app_api`; quem não é `chefia` leva
    `insufficient_privilege` (403 auditado, `auth.acesso_negado`). Motivos: `conteudo_inadequado`, `nao_e_a_pessoa`,
    `pedido_da_pessoa`, `outro`; qualquer outro valor é `check_violation` (`422`).
13. **Mesmo padrão do ADR 0007: COMMIT primeiro, storage depois.** A função zera `avatar_chave` e `avatar_sha256` (o gatilho sobe a
    versão e o cache do navegador nunca serve a foto velha) e devolve a **chave antiga**; a API apaga o objeto **depois** do
    COMMIT, em melhor esforço (`perfil.storage_limpeza_falhou`), e o órfão fica para `conciliar.py`. Pessoa sem foto: nada a
    fazer e nada a auditar (`removida: false`). A pessoa pode **enviar outra foto** depois; a moderação não bloqueia a conta.
14. **Auditoria só com ids e o código do motivo:** `perfil.avatar_moderar` com `{usuario_id, motivo}`; **nunca** nome nem foto. O
    ator é quem moderou (vem da transação, não do parâmetro). A lista de quem tem foto leva só `id`, nome e versão da foto
    (nunca e-mail).
15. **Interface enxuta.** Na gaveta de Perfil, só para o papel `chefia`, o bloco **Fotos da equipe**: quem tem foto (sem a própria,
    que se remove em "Foto"), motivo obrigatório num seletor e confirmação em linha; a remoção não abre `<dialog>` aninhado. O
    botão some para os outros papéis, e o banco confere de novo.

### Interface (apps/web)

16. **Checklists** (`ChecklistCard`): blocos nomeados, cada um com `<progress>` nativo estilizado **só por classe** (zero
    `style=`), reordenar por botões de subir e descer, renomear em linha, remover com confirmação em linha (diz quantos itens
    saem; não dá para desfazer) e adicionar item com Enter. Marcar grava na hora, sem versão. **Atividade:** grupo "Atividade"
    (uma opção por vez) no painel Filtrar, no quadro e na tabela, e a coluna "Última atividade".

### Índice

17. **`mesa.tarefa (area_id, criado_em DESC, id DESC)`** é a ordem exata da listagem paginada por cursor. Medido com cards
    sintéticos sob RLS, consultando uma área (tempos de execução; uma rodada por cenário, só para decidir):

    | Cards (todas as áreas) | Primeira página sem filtro | Com `parado_14d` | Com `ativos_24h` |
    | --- | --- | --- | --- |
    | 6 mil, sem índice | 67 ms | 92 ms | 104 ms |
    | 6 mil, com o índice | 35 ms | 72 ms | 42 ms |
    | 30 mil, sem índice | 197 ms | 277 ms | 372 ms |
    | 30 mil, com o índice | 39 ms | 79 ms | 44 ms |

    O índice só em `(criado_em, id)` chega perto com 30 mil cards, mas **não ajuda a coluna de um status só do quadro** (59 ms,
    igual a sem índice, contra 39 ms) e rende menos com poucos cards por área (6 mil: 114 ms contra 42 ms no `ativos_24h`);
    com `area_id` na frente, ajuda em todos. Não se criou índice em `tarefa_atividade (ultima_em)`: a consulta lê a
    atividade card a card pela chave, e o plano nunca o usou. O custo na escrita é uma entrada por card novo (`criado_em` não
    muda).

## Desvios do que foi pedido, e por quê

- **Índice com `area_id` na frente**, e não só `(criado_em, id)`: a decisão saiu da medição acima, não de preferência.
- **Confirmação de remoção em linha**, e não num `<dialog>` aninhado: a gaveta do card já é um `<dialog>`, e dois diálogos
  empilhados deixam o foco e o `Esc` mais frágeis. A confirmação em linha diz o que será apagado e exige um segundo clique.
- **Minha fila ganhou o filtro de atividade na API e no cliente**, mas **não** um controle na tela: a tela dela é uma lista curta e
  pessoal; o filtro entra se o uso pedir.

## O que não entra

- **Ordenar a tabela por atividade**, ver **quem** mexeu por último e qualquer métrica por pessoa: a tabela lateral guarda só o
  instante, de propósito.
- **Editar o texto de um item na tela:** a API aceita (`PATCH /mesa/checklist-itens/{id}`), a tela só marca e remove, para ficar
  enxuta.
- **Retenção da foto de quem sai do gabinete:** continua pendente, com o jurídico (S4).
- **Moderação de foto em lote:** uma por vez, com motivo e confirmação.

## Consequências e riscos residuais

| Risco | Situação |
| --- | --- |
| Texto de checklist vazando para a auditoria ou o log | Gatilhos só leem ids; teste com sentinelas na auditoria inteira; as rotas aparecem no log só pelo modelo (`/mesa/checklists/{checklist_id}`). |
| Perder checklist na migração | Backfill com conferência de contagens que aborta a transação; teste de `0020` para `head` com dados; conferido no banco de desenvolvimento (25 cards, 4 com checklist, 7 itens, antes e depois). |
| Atividade virar medida de pessoa | A tabela não guarda quem; as colunas são conferidas por teste. |
| Atividade falsa para esconder um card parado | O `app_api` não escreve na tabela (`INSERT`, `UPDATE` e `DELETE` recusados); só gatilho. Quem edita o card de verdade gera atividade de verdade, e isso fica na auditoria. |
| Chefia usada para apagar fotos sem motivo | Motivo obrigatório de lista fechada, ator e motivo na trilha imutável, uma foto por vez; a pessoa pode enviar outra. |
| Órfão no storage depois de remover foto | Melhor esforço depois do COMMIT; a conciliação recolhe. |
| Listagem lenta com muito card | Índice na ordem da paginação; medido até 30 mil cards. Revisar com o volume real. |

## Verificação

- Banco (`db/tests/test_checklists_nomeados.py`, `test_atividade_e_moderacao.py`, `test_matriz_privilegios.py`): migração de `0020`
  com dados; formato; posição automática; chave composta; tetos 10, 50 e 200; RLS (card restrito e encerrado); marcar não
  mexe na versão do card; reordenar; auditoria só com ids e um evento por remoção; endurecimento das funções; cada tipo de
  atividade e cada coisa que **não** conta, com `app.agora_simulada`; tabela não gravável; só colunas `tarefa_id` e `ultima_em`;
  moderação (chefia ok, os seis outros papéis e os de serviço recusados, motivo inválido, sem foto, nova foto depois, lista só de
  ativos com foto); o índice com a ordem esperada. A matriz de privilégios foi regenerada e revisada à mão.
- API (`apps/api/tests/integration/test_checklists_banco.py`, `test_perfil_banco.py`, `test_mesa_banco.py`): ciclo completo;
  concorrência sem `409`; formatos e tetos com código fixo; reordenação inválida; 404, 403, CSRF e 401; card encerrado;
  auditoria só com ids; as cinco faixas de atividade e o resumo igual à listagem; faixa inválida `422`; `minha-fila`;
  moderação (COMMIT antes do storage, storage falho deixa órfão, `403` e `auth.acesso_negado` para quatro papéis, motivo e
  corpo inválidos, CSRF e `401`).
- Web (Vitest): checklists (progresso só por classe, sem `style=`, ocultar marcados, marcar sem chamar `editar`, criar, renomear,
  remover com confirmação, reordenar, erro, card encerrado), filtro de atividade, cliente, e "Fotos da equipe" (some para
  não-chefia, motivo obrigatório, falha). O build tem zero `style=`.
- Ponta a ponta no compose local, nos dois temas e em 375 px.

## Pendências

- Visão Cronograma e Calendário (#39) e rodada de UX/UI (#40).
- Retenção da foto de quem sai do gabinete, com o jurídico (S4); ordenar por atividade, se o uso pedir.
- Rever, com o volume real, o teto de 200 itens por card e a necessidade de ordenar por atividade.
