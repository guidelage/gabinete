# BRIEF PR #40: Impeccable Critique & Polish + paleta NOVO

Versão de 04/12/2026. Entrada da Sessão 2 (execução). Esta sessão (Sessão 1) foi só crítica e especificação: nenhuma linha de
código foi alterada. Leia, nesta ordem: `CLAUDE.md`, `docs/design/IDENTIDADE.md`, `COMPONENTES.md`,
`REFERENCIAS-COMPONENTES.md`, as skills `identidade-visual-costenaro` e `mandato-ui` e este brief.

## 0. Regras que prevalecem sobre qualquer recomendação genérica

1. **CSP estrita:** zero `style=`, zero `<style>` injetado, fonte só auto-hospedada, sem `'unsafe-inline'`. Prova: console sem
   violação e `document.querySelectorAll('[style]').length === 0` (hoje é 0).
2. **Geometria editorial suíça:** cantos de 4, 6 e 8 px, borda nítida de 1 px, nunca acima de 12 px.
   Tipografia: Plus Jakarta Sans + Inter + JetBrains Mono.
3. **Contraste WCAG AA ou melhor**, travado no `identidade.test.ts` (4 paletas × 2 modos).
4. **Zero dependência npm nova.** Tooltip, abas, interruptor, auto-scroll e menu "Mover para…" são CSS e React puros.
5. **Backend:** nenhuma migration e nenhuma mudança de API no #40 (decisão D11). Única exceção permitida: um parâmetro
   opcional `signal` no cliente HTTP, se ele ainda não existir (ver seção 3.2).
6. **Não importar:** verde-limão, cartão com fundo inteiro pastel, glassmorphism pesado, banner promocional, gráfico
   decorativo sem dado real, sombra difusa.

Decisões fechadas pelo dono do produto em 04/12/2026: **D1 a D12 aprovadas como recomendadas** (seção 9), com a D12 fechada
como **PR único (#40) em 5 commits (S1 a S5)** e 4 ajustes incorporados (marcados com **[Ajuste 1 a 4]**).

## 1. Método e limites da auditoria

- Leitura do código (`apps/web/src`), dos 3 docs de design e das 2 skills, mais inspeção ao vivo em `localhost:8000`, em
  1440 px e 375 px, claro e escuro, **só na paleta Marinho**. Dados fictícios de dev.
- Telas vistas ao vivo: Quadro, Tabela, Cronograma (Mês, 1440 e 375 px), Minha fila (1440 px), detalhe do card, Perfil,
  Temas, `Ctrl+K`, sininho, Etiquetas, sidebar recolhida e Quadro em 375 px.
- **Não vistas ao vivo** (entram no "Polish Pass", seção 10): Tabela e Minha fila em 375 px, Cronograma em Semana,
  DatePicker, NovoCard, Anexos, e as paletas Floresta, Grafite e Terracota.
- Não há skill `impeccable` instalada. O formato foi: achado, evidência medida, correção concreta, prioridade.
- Prioridade: **P0** muda a percepção do produto; **P1** acabamento forte; **P2** refino.

## 2. Diagnóstico: três causas-raiz

1. **Cartão sem hierarquia de sinal.** Medido: 2 a 5 elementos em forma de pílula por cartão, todos com a mesma forma,
   cores competindo (vermelho SLA, amarelo prazo, verde checklist, azul prioridade, etiquetas). Altura média do cartão de
   152 px (amostra 141, 127, 182, 131, 189, 141).
2. **Estrutura da página espalhada.** Visões escondidas na sidebar; barra de busca e filtro repetida em Cronograma e
   Tabela; "16 cards na área" aparece até no Cronograma (janela com 4 prazos). Quadro e Tabela têm o mesmo `href="#/mesa"`.
3. **Geometria contradiz a identidade.** `PILULA`, o contador de coluna e o `<progress>` usam `rounded-full` / 999 px,
   acima do teto de 12 px da skill.

## 3. Estrutura global (S2)

### 3.1 Rotas, abas e sidebar

- `rota.ts`: `ROTAS = ["mesa", "tabela", "cronograma", "fila", "eu"]`. `#/mesa` continua sendo o Quadro; `#/tabela` é
  nova (D3). A Tabela passa a sobreviver a F5 e a ter link próprio. Atualizar `rotaDoHash`, `TRILHA`, `main.tsx`
  (`itensFlow`, `mudarModo`, comandos) e os testes de rota. `#/mesa/card/<uuid>` segue abrindo o card em cima do Quadro.
- **Cabeçalho unificado** (novo componente, ex. `CabecalhoFlow`), nesta ordem:
  1. Linha de título: H1 + ações da visão (busca, "Filtrar", "Novo card").
  2. `<nav aria-label="Visões">` com **links** `Quadro | Tabela | Cronograma | Minha fila`, `aria-current="page"`.
     **Não** usar `role="tablist"`: são rotas, não painéis. Indicador ativo de 3 px em `--acento`, que aparece com
     `scaleX` 0 → 1 em 150 ms (CSS puro).
  3. Faixa de KPIs (seção 3.2), só em Quadro e Tabela.
- **Sidebar (D4):** perde a seção "Visões" por inteiro, inclusive "Minha fila". Fica com **Áreas** e o rodapé
  (Etiquetas e Temas). No celular, a gaveta fica só com áreas e configurações; as abas do cabeçalho rolam na horizontal
  (alvos de 40 px ou mais).
- **H1:** no Quadro, na Tabela e no Cronograma, o H1 é o nome da área (estático). O seletor de área do cabeçalho só existe
  abaixo de 1024 px, onde a sidebar é gaveta.
- **[Ajuste 1] `Minha fila` é transversal às áreas.**
  - O H1 é sempre `"Minha fila"` (nunca o nome da última área); a trilha é `Flow30 / Minha fila`.
  - A **faixa de KPIs da área fica oculta**: o painel `Pulso` (seção 5.3) cumpre esse papel.
  - As **4 abas continuam no topo**, com "Minha fila" ativa.
  - **A área selecionada é preservada**: `areaId` vive em `main.tsx` e não muda ao abrir a fila. Nenhum item de área fica
    marcado enquanto estiver na fila (já é o caso: `atual: ehMesa && …`). Ao voltar para Quadro, Tabela ou Cronograma, a
    mesma área reaparece, com a busca e os filtros em memória.
  - Teste: abrir Quadro na área B, ir a Minha fila e voltar; a área B segue ativa e a fila não mostra nome de área no H1.
- Busca e "Filtrar" ficam no cabeçalho de Quadro e Tabela; o Cronograma tem barra própria (seção 5.4).
- **Orçamento vertical:** cabeçalho novo ≈ 52 (topo) + 56 (título) + 40 (abas) + 48 (KPIs) ≈ 196 px, contra ≈ 130 hoje.
  Alvo: quadro com ≥ 600 px de altura a 900 px de janela. Trocar o `h-[calc(100dvh-13.5rem)]` por layout em flex com
  `min-h-0`.

### 3.2 Faixa de KPIs (S2) **[Ajuste 2]**

- 4 botões `aria-pressed` em grade: **Em aberto**, **SLA estourado** (rótulo na tela: "Atrasados", cobre prazo e SLA, pois
  `situacao_prazo` já os funde), **Atenção** e **Sem responsável**. Clicar liga e desliga o filtro correspondente em
  `painel` (a maquinaria de filtros do `Quadro` já existe) e faz aparecer o "Limpar".
- Filete superior de 3 px (`border-t-[3px]`): `--texto` (Em aberto), `--perigo`, `--destaque`, `--borda-campo`. Número em
  `font-display`, 24 px, 700, `tabular-nums`, tracking −0,02em; rótulo em `etiqueta`. Sem pílulas, sem 999 px.
- **D1:** "Vencem hoje" não existe como filtro. Entra "**Atenção**" (vence em até 2 dias ou 80% do SLA). Sem backend.
- **Fonte dos dados:** `cliente.resumo(areaId, filtros)`. "Em aberto" = `total − concluido − cancelado` do `por_status`.
  `Atrasados` = `{prazos:["atrasado"]}`; `Atenção` = `{prazos:["atencao"]}`; `Sem responsável` =
  `{responsavel:"sem_responsavel"}`. Contagem da **área toda, sem a busca e sem os outros filtros** (o KPI ativo não zera
  a si mesmo).
- **Carregamento (regras obrigatórias):**
  1. Os 3 `resumo()` extras saem **em paralelo**, depois do pedido que desenha o quadro: **não podem bloquear a renderização
     inicial** das colunas. Enquanto não chegam, a faixa mostra `Esqueleto` do tamanho do número.
  2. Cada troca de área cria um `AbortController`; o efeito anterior chama `abort()` no cleanup. Resposta de área antiga
     nunca sobrescreve a nova. Verificar se `pedir`/`buscar` em `mesa/api.ts` repassam `signal` ao `fetch`; se não,
     acrescentar o parâmetro opcional `signal` ao cliente (única mudança de API permitida) e, como segunda proteção, manter
     o guard `vivo` já usado nos outros efeitos. AbortError não vira mensagem de erro para a pessoa.
  3. **Revalidar** depois de criar, editar ou mover card (arrastar, `M`, botões do detalhe, concluir): `recarregar()` já é
     chamado nesses pontos; ele passa a refazer também os KPIs.
  4. Falha de um KPI: o número mostra "—" com `title` curto e não derruba as colunas. O contador total é uma região
     `aria-live="polite"` em `sr-only` (substitui o texto "16 cards na área").
- Teste: troca de área rápida (A → B) com resposta de A atrasada não altera os números de B; `aria-pressed` liga o filtro;
  falha de rede num KPI não bloqueia o quadro.

### 3.3 Sidebar e shell

- Sidebar recolhida: tooltip em **CSS puro** (`::after` com `content: attr(data-rotulo)`, no hover e no `focus-visible`) no
  lugar do `title` nativo; botão de expandir/recolher vai para o rodapé (some a linha extra sob o logotipo).
- Escuro: 1 px de `border-right` na sidebar (a sidebar `#0C2645` e a página `#081122` diferem só 1,1:1).
- Trilha em < 640 px mostra só a última migalha (hoje "Fl… / Cro… / C…").
- Alvos de toque: botões do cabeçalho e "Adicionar card" com `max-lg:` ≥ 40 px (o mínimo AA de 24 px já passa).

## 4. Quadro e cartão (S3)

### 4.1 Colunas

| Id | Achado (evidência) | Correção | P |
|---|---|---|---|
| QD-01 | 1440 px com sidebar: área útil 1154 px; 6 colunas × 200 px mínimo = 1248 px. A 6ª fica cortada, "Aguardando terc…" é truncado e o texto do cartão tem 176 px. | **D2:** coluna `w-[17rem]` fixa, `snap-x snap-proximity`, `snap-start`. Abandonar "tudo no mesmo viewport". | P0 |
| QD-02 | Sem orientação quando as colunas rolam. | **Índice de colunas** sticky acima do quadro: estágio, nome e contagem (`tabular-nums`). Clique faz `scrollIntoView({inline:"start"})` (`behavior:"auto"` com movimento reduzido). Em 375 px é a navegação principal (1 coluna por tela, largura `calc(100vw − 3rem)`). | P0 |
| QD-03 | "Encerrados" ocupa largura de trabalho. | Colunas colapsáveis para um trilho de 3rem com rótulo vertical (`writing-mode`): Encerrados colapsado por padrão; Backlog opcional. Botão com `aria-expanded`; estado só em memória. | P1 |
| QD-04 | Contador de coluna em pílula 999 px. | Canto de 4 px (`rounded-campo`). Cabeçalho de coluna sticky. | P0 |
| QD-05 | Com colunas fora da tela o arrasto HTML5 deixa de funcionar. | **Auto-scroll nas bordas durante o arrasto** (`scrollBy` em `requestAnimationFrame`, só enquanto há `dragover` perto da borda; sem `style=`). `setDragImage(e.currentTarget, x, y)` para o fantasma. Soltar permanece só nas colunas válidas (espelho de `mesa.transicao_permitida`). | P0 |
| QD-06 | Escuro: 5 usos de amarelo cheio numa tela. | "Prazo em atenção" e "SLA atenção" viram **contorno** de 1 px em `--destaque`, texto `--texto` e ícone. O amarelo cheio fica em "Alta" e no foco. | P1 |

### 4.2 Cartão em 3 níveis

Orçamento: **no máximo 3 sinais coloridos por cartão** (teste automatizado, seção 8).

- **N1:** título em 14 px semibold, até 2 linhas. Filete lateral de 3 px (`border-l-[3px]`): `--perigo` se atrasado ou SLA
  estourado, `--destaque` se atenção, nenhum no resto. Cadeado `Restrito` inline antes do título, com `aria-label`
  (não é pílula).
- **N2 (uma linha de rodapé):** prazo e SLA **fundidos num sinal só** (data com ícone; colorido só se atrasado ou em
  atenção; se há SLA estourado e nenhum prazo interno, mostra "Estourado"). Checklist `2/3` com mini-barra de 24 px
  (neutra; verde só quando completo). Contadores (comentário, anexo, link) em `--texto-fraco`. Avatar de 24 px.
- **N3:** etiquetas em linha única, até 2 mais "+N" (nome completo no `title` e no `sr-only`).
- **D5:** prioridade em pílula **só para Urgente e Alta**. Média e Baixa não desenham nada na face, mas mantêm
  `sr-only` ("Prioridade média"). Status só aparece na coluna Encerrados ("Concluído" ou "Cancelado", em texto).
- **D7:** todas as pílulas passam a `rounded-campo` (4 px). Avatar e ponto de estágio seguem circulares.
- Estados: hover sobe 1 px e a borda vai a `--texto-fraco` (150 ms); `active` volta com `scale(0.99)`; arrastando
  `scale(0.97)`, `opacity-50`, sem sombra (como hoje, trocando 120 por 150 ms).

### 4.3 Atalho `M` no cartão focado: "Mover para…" **[Ajuste 3] (escopo de S3)**

- O cartão é um `<button>`. Com ele focado, a tecla **`M`** (sem Ctrl, Alt ou Meta, e **só se a pessoa não estiver
  digitando**: ignorar `INPUT`, `TEXTAREA`, `SELECT` e `contentEditable`) abre um menu "Mover para…".
- Padrão *disclosure/popover* próprio, igual ao `MenuConta`: `role="listbox"` (ou `role="menu"`), `aria-label="Mover para"`,
  posição só por classes (`surge-popover`), sem `style=`. Setas, Home e End movem; **Enter** executa; **Esc** fecha só o menu
  e devolve o foco ao cartão; clique fora fecha.
- **Opções = `destinos(card, col)`** (as mesmas do arrasto): só transições permitidas por `TRANSICOES` e, para "Concluído",
  só se `area.pode_concluir`. Sem opção (card encerrado, ou quem só lê): `M` não faz nada e o cartão não anuncia o atalho.
  Só vale se `podeMover(card)`.
- **Execução = a mesma de `aoSoltar`:** mover direto com `cliente.mover(…, versao)`; escolher "Encerrados" abre o diálogo
  "Como encerrar este card?" (Concluir ou Cancelar com motivo); falha (WIP, versão, regra) abre o detalhe com `intencao`.
  Refatorar o corpo de `aoSoltar` para uma função comum chamada pelo arrasto e pelo `M` (sem duplicar regra).
- Anúncio `aria-live` já existente: `"<título>" movido para <status>.` e o aviso (toast) "Card movido para X".
- `aria-keyshortcuts="M"` no cartão movível e uma descrição `sr-only` ("Pressione M para mover"). Os botões de status do
  detalhe continuam existindo (alternativa original do #31).
- Não usar `Alt+←/→` (na Windows é "voltar" do navegador).
- Testes: `M` abre, setas e Enter movem; `M` dentro de campo de texto é ignorado; card encerrado não abre o menu; Esc
  devolve o foco; limite de WIP abre o detalhe.

## 5. Demais telas

### 5.1 Tabela (S3)

| Id | Achado | Correção | P |
|---|---|---|---|
| TB-01 | "Título" cabe em ~110 px e quebra em 3 a 4 linhas (9 colunas, `min-w-[64rem]`). | Título é a coluna fluida (`min-w-[22rem]`, até 2 linhas). Cabeçalho `sticky` no contêiner que rola. | P0 |
| TB-02 | "Sem prazo" em pílula umas 8 vezes; `—` em Checklist e Etiquetas. | **Célula vazia é vazia** (com `sr-only` "Sem prazo" ou "Sem checklist"). Chega de `—` e de pílula de "nada". | P0 |
| TB-03 | Coluna Etiquetas quase sempre vazia. | Etiquetas descem para uma 2ª linha, sob o título, em cinza; a coluna some. | P1 |
| TB-04 | Status em texto puro, desligado do quadro. | Ponto na cor do estágio mais o rótulo. Prioridade: texto simples (Alta e Urgente com o par de cor, Média e Baixa em cinza). Prazo numa célula só: data mais relativo ("em 2 dias", "há 5 dias"), colorido só se atrasado ou em atenção. Atividade relativa em `<time>` com a data exata no `title`. | P1 |
| TB-05 | "Mostrar encerrados" numa linha solta com um 2º contador. | Barra de ações: contador único à esquerda, **interruptor** "Mostrar encerrados" à direita (mesmo componente do Perfil). | P1 |

Backlog (fora do #40): ordenação por coluna (exige API por cursor).

### 5.2 Detalhe do card e checklists (S5)

| Id | Achado | Correção | P |
|---|---|---|---|
| DT-01 | A lateral junta "Acompanhar", 4 botões de status largos e "Cancelar card" vermelho sempre visível. | Um botão **primário do próximo passo** ("Iniciar" ou "Concluir"). As outras transições num `<details>` "Outras mudanças de status" (inclui "Cancelar card"). São os mesmos botões reais: teclado e leitor de tela não perdem nada. Propriedades em lista de definição de 2 colunas. "Salvar alterações" continua no `rodape`. | P0 |
| DT-02 | Checklist é caixa dentro de caixa; 2 botões "Adicionar" cheios competem. | Sem moldura interna. Barra de 6 px com canto de 2 px e o percentual à direita (a cor de preenchimento continua `--estagio-a-fazer`, verde ao completar; sem mudar token). Itens de 36 px. "Remover" aparece no hover **e** no `focus-within`, sempre visível no toque. Adicionar vira `Input` + ícone `+` fantasma (Enter adiciona). | P1 |
| DT-03 | **Falta editar o texto do item** (a API suporta desde o #38). | Ícone de lápis `aria-label="Editar item: …"` e atalho **F2** na linha. O texto vira `Input` (1 a 200 caracteres, sem `\p{Cc}`; mesma validação e mensagem `texto_invalido` de hoje). Enter ou botão "Salvar item" gravam; **Esc cancela**; o foco volta ao lápis. `PATCH /mesa/checklist-itens/{id}` com `{texto}` via `gravar()`, **sem mexer na versão do card**. Região `aria-live`: "Item atualizado". Só quem escreve na área vê o lápis; card encerrado continua editável por quem escreve (como hoje). Texto do item nunca vai para log nem auditoria. | P0 |

### 5.3 Minha fila (S4) **[Ajuste 1]**

| Id | Achado | Correção | P |
|---|---|---|---|
| MF-01 | **Colunas desalinhadas:** cada `<button>` é um grid próprio com a última coluna `auto`; "Sem prazo" cai em x diferentes a cada linha. | `<ul>` com colunas fixas e `grid-cols-subgrid` (ou larguras explícitas). | P0 |
| MF-02 | Lista seca de ponta a ponta. | Grupos com título em `etiqueta`, contagem e filete de 3 px: **Atrasados** (`situacao_prazo=atrasado`, inclui SLA), **Atenção**, **Com prazo**, **Sem prazo**. Agrupamento no cliente, sobre o que está carregado; com cursor ativo o painel diz "N carregados, há mais". | P0 |
| MF-03 | Corredor vazio no meio da linha. | Painel **Pulso** (17rem, ≥ 1280 px) só com dado real: atrasados, atenção, **WIP x/3** (limite de domínio, `<progress>` nativo) e "Parados há mais de 7 dias" (clicável, liga o filtro de atividade). Em tela estreita vira linha de chips acima da lista. Substitui a faixa de KPIs da área, que fica oculta aqui. | P0 |
| MF-04 | Falta o controle do filtro de atividade (reservado no #38). | **D10:** `Select` nativo "Atividade" com as 6 opções de `ROTULO_ATIVIDADE` (Qualquer, 24 h, 7 dias, parados 7, 14 e 30). A API `minhaFila(cursor, atividade)` já aceita. Mudar o valor zera `itens` e `cursor` e recarrega. Estado vazio: "Nenhum card parado há mais de 7 dias" mais "Limpar filtro". Só em memória. | P0 |
| MF-05 | H1 e KPIs de área não se aplicam. | H1 = "Minha fila", trilha `Flow30 / Minha fila`, sem faixa de KPIs, 4 abas no topo, área preservada (seção 3.1). Contador da fila em `rounded-campo`. | P0 |

### 5.4 Cronograma (S4)

| Id | Achado | Correção | P |
|---|---|---|---|
| CR-01 | **Duas barras empilhadas**, com "16 cards na área" fora de contexto; em 375 px são ~330 px de chrome antes da 1ª data. | Barra única da visão: `‹ Hoje ›`, título do mês (`aria-live`), `Mês \| Semana`, interruptores "Mostrar SLA" e "Mostrar encerrados", "Filtrar" e "Novo card". Em 375 px: só `‹ Hoje ›` e título; o resto num popover "Opções". Legenda em `<details>`. Sem faixa de KPIs aqui. | P0 |
| CR-02 | O rótulo "Interno" ou "Externo" come ~45% do chip ("Interno Agenda fictí…"). | O tipo passa para o ícone (`Landmark`, `CalendarClock`, `Timer`) e o filete, com o rótulo em `sr-only`. Título em até 2 linhas, texto completo no `title`. A legenda explica (cor nunca é o único sinal). | P0 |
| CR-03 | Fim de semana igual a dia útil; feriado discreto demais. | Sábado e domingo com fundo `--trilho`. Feriado em `etiqueta` na célula. "Hoje": número em quadrado de 4 px `bg-acento text-sobre-acento`. | P1 |
| CR-04 | "Sem prazo (10)" fica num disclosure fora da tela. | Em ≥ 1280 px, painel lateral de 17rem aberto por padrão (título, ponto de estágio, avatar). Abaixo disso, mantém o disclosure. | P1 |
| CR-05 | `Mês \| Semana` com visual próprio. | Controle segmentado único, o mesmo do modo no Temas. | P2 |

Backlog (fora do #40): arrastar para reagendar e "novo card nesta data".

### 5.5 Perfil, interruptores e abas (S5)

| Id | Achado | Correção | P |
|---|---|---|---|
| PF-01 | Parede vertical de 4 ou 5 seções, com a matriz de 14 caixas no meio. | **D8:** abas **Conta** (foto, nome, acesso), **Notificações** e **Equipe** (só `chefia`, Fotos da equipe). Novo primitivo `Abas` com `role="tablist"`, setas, Home e End; o `Sininho` passa a usá-lo. Os painéis ficam montados com `hidden`, então o rascunho sobrevive à troca. Ponto de "não salvo" na aba. "Salvar notificações" vai para o `rodape` do `Dialog`. | P0 |
| PF-02 | Caixas cruas na matriz de avisos. | **Interruptor** acessível: `<input type="checkbox" role="switch">` nativo, `appearance:none`; trilho de 2rem × 1,25rem com canto de 8 px, polegar com canto de 4 px que desliza 150 ms. Ligado em `--primaria`; desligado em `--trilho` com borda `--borda-campo` (4,31:1 no claro). Cada aviso numa linha, com dois interruptores sob colunas com ícone e texto (`Bell` "Sininho", `Mail` "E-mail"). Também em "Furar o silêncio", "Só em dias úteis" e "Mostrar encerrados". Foco com `--foco`. | P0 |
| PF-03 | Matriz: o resumo do dia só tem a coluna E-mail. | Manter a regra (ADR 0010): a célula do sininho some com `sr-only` "não se aplica". | P2 |

### 5.6 Sininho, Etiquetas, Ctrl+K, Temas (S5)

- **SN-01 (P1):** agrupar por **Hoje, Ontem e Anteriores**. Não lida: filete de 2 px em `--acento` e peso 600; o ponto passa
  a `--acento`. Nunca mostra texto de comentário (ADR 0008).
- **ET-01 (P1):** o sobretítulo ainda diz "Mesa · Chefia": trocar por "Flow30 · Chefia" (lembrar de `GerirEtiquetas` e de
  qualquer teste que cite o texto). Lista primeiro; "+ Nova etiqueta" abre o formulário. Cor em grade 4×2 de amostras.
  "Desativar" como botão fantasma com ícone. A poluição de etiquetas de teste é dado de dev, não UX.
- **CK-01 (P1):** `Ctrl+K`: unificar "Ir para…" e "Mostrar como…" (6 comandos viram 3), tirar "Ir para Quem sou eu" se o menu
  da conta já cobre. Ordem: Ações, Ir para, Áreas, Cards. Cards só com ≥ 2 caracteres digitados, no máximo 8. Ícone de 16 px
  por comando.
- **TM-01 (P1):** painel Temas com amostra de 3 faixas (base, acento, superfície) e a descrição da NOVO.

## 6. Paleta NOVO (S1)

Substitui **Terracota** (mantém Costenaro Marinho como padrão, Costenaro Floresta e Grafite). `PALETAS = ["marinho",
"floresta", "grafite", "novo"]`.

### 6.1 Duas correções ao pedido, validadas por conta (fórmula do `identidade.test.ts`)

- **Texto branco sobre `#F36C21` dá 3,01:1 e reprova.** O laranja vibrante é **fundo com texto azul-marinho** (`#0B2545`,
  5,11:1): a mesma regra do amarelo da skill. Texto ou link laranja sobre branco precisa ser `#B93C0A` (5,65:1).
- Laranja como **linha** (filete, indicador) sobre claro precisa de `#E85D0C` (3,50:1 sobre branco): `#F36C21` dá só 2,86:1
  no fundo e 2,73:1 no trilho. A tinta `#FFDECE` com `#B93C0A` dá 4,47:1 (reprova): para texto, a tinta é `#FFF1E8`
  (5,12:1); `#FFDECE` só como borda ou hover sem texto.

### 6.2 Tokens

Todos os pares abaixo foram calculados e passam. Itens marcados "(não texto)" têm mínimo de 3:1.

| Token | NOVO claro | NOVO escuro | Contraste (claro / escuro) |
|---|---|---|---|
| `--fundo` | `#F8F9FA` | `#070D1A` | `--texto` sobre fundo: 16,3 / 18,1 |
| `--superficie` | `#FFFFFF` | `#0E1A30` | `--texto`: 17,2 / 16,2 |
| `--texto` | `#0B1B33` | `#F5F7FB` | — |
| `--texto-fraco` | `#475569` | `#B4C0D4` | sobre superfície: 7,6 / 9,5 |
| `--borda` | `#E2E8F0` | `#1E2D4A` | decorativa |
| `--borda-campo` | `#64748B` | `#7C8DAA` | 4,8 / 5,2 (não texto) |
| `--primaria` | `#F36C21` | `#F36C21` | — |
| `--sobre-primaria` | `#0B2545` | `#0B1A33` | **5,11 / 5,77** |
| `--link` | `#B93C0A` | `#FFA877` | 5,65 / 9,2 (sobre superfície) |
| `--foco` | `#0B2545` | `#FFD000` | 15,4 / 11,8 (não texto) |
| `--canvas` | `#F8F9FA` | `#070D1A` | — |
| `--trilho` | `#F1F4F8` | `#0B1426` | `--texto-fraco` sobre trilho: 6,9 / 10,0 |
| `--cartao` | `#FFFFFF` | `#14233F` | `--texto-fraco`: 7,6 / 8,5 |
| `--borda-cartao` | `#CBD5E1` | `#2A3F66` | decorativa |
| `--menu` | `#0B2545` | `#0A1426` | `--sobre-menu` (`#FFFFFF`): 15,4 / 18,4 |
| `--menu-ativo` | `#071A33` | `#050A14` | — |
| `--sobre-menu-fraco` | `#C3CEDF` | `#B4C0D4` | sobre menu: 9,7 / 10,0 |
| `--acento` | `#E85D0C` | `#F36C21` | sobre o menu (filete, não texto): 4,4 / 5,8; sobre branco: 3,50 |
| `--sobre-acento` | `#0B2545` | `#0B1A33` | com `#F36C21`: 5,11 / 5,77 |
| `--avatar` / `--sobre-avatar` | `#133A68` / `#FFFFFF` | `#2C4A7A` / `#FFFFFF` | 11,5 / 8,9 (nunca amarelo) |
| `--selecao` (**token novo**) | `#FFF1E8` | `#1F2A44` | `--texto` 15,6 / 13,3; `--texto-fraco` 6,9 / 7,8; `--link` 5,12 / 7,55 |
| `--marca-novo-azul` | `#0B2545` | `#0B2545` | só amostra do Temas |
| `--marca-novo-laranja` | `#F36C21` | `#F36C21` | só amostra do Temas |

- Na paleta NOVO, `--acento` no claro (`#E85D0C`) e `--primaria` (`#F36C21`) são dois laranjas de propósito: o primeiro é
  linha, o segundo é preenchimento com texto azul.
- **`--selecao`** é global: definir em `:root` (base: `#E6EEF7` claro, `#173A73` escuro), em `[data-tema="escuro"]` e no
  bloco `:root:not([data-tema])` (o teste exige os dois escuros iguais). Uso: linha selecionada, hover ativo, item de
  comando ativo.
- **Amarelo `#FFD000` (< 5%):** foco no escuro, filete do KPI "Atenção", selos semânticos já existentes ("Alta" e atenção).
  Sempre com texto azul quando preenchido. Nunca texto amarelo sobre claro.
- **Não mudam:** `--urgente`, `--perigo-suave`, `--sucesso-suave`, estágios e as 8 etiquetas. `--perigo` e `--sucesso` sobre
  as superfícies do NOVO escuro foram conferidos (6,9 a 10,0:1).
- **Semântica do laranja:** o laranja NOVO só marca ação, seleção, aba ativa e foco; **nunca status**. `--estagio-aguardando`
  (`#B45309`) e a etiqueta "laranja" são parecidos: manter o texto sempre escrito e registrar o risco na IDENTIDADE.

### 6.3 O que a troca toca

- `src/estilo.css`: remover os dois blocos `terracota` e `--marca-terracota`/`--marca-areia`; criar os dois blocos `novo`
  (claro `:root[data-paleta="novo"]:not([data-tema="escuro"])` e escuro `:root[data-paleta="novo"][data-tema="escuro"]`),
  `--marca-novo-*`, `--selecao`, e os mapeamentos em `@theme inline`.
- `src/tema.ts` (`PALETAS`), `public/assets/tema-inicial.js` (lista de valores válidos), `painel-temas.tsx`
  (`DADOS_PALETA`: nome "NOVO", descrição "Laranja, azul-profundo e branco, com detalhes em amarelo."), `main.tsx` (palavras
  do comando Temas).
- Testes: `identidade.test.ts` (sai o `terracota`, entra o `novo`, mais pares de `--selecao`), `tema.test.ts`,
  `base30.test.tsx` (ordem dos rádios).
- Docs: `IDENTIDADE.md` (tabela de paletas, tokens e contraste), `COMPONENTES.md`, `README.md`.
- **D9:** quem salvou `terracota` cai silenciosamente no Marinho (valor inválido é ignorado), sem migração.
- Conferir se alguma regra do Semgrep (`gabinete-storage-so-tema`) lista os nomes das paletas (nenhuma apareceu fora de
  `docs/` e `plano/` na busca de 04/12/2026).

## 7. Movimento (S1, usado por S2 a S5)

Tudo CSS por classe, desligado em `prefers-reduced-motion: reduce`.

| Token | Valor | Uso |
|---|---|---|
| `--dur-toque` | 150 ms | hover, press, interruptor, aba, marcar checklist |
| `--dur-popover` | 180 ms | popover, calendário, menus, "Mover para…" |
| `--dur-gaveta` | 220 ms na entrada, 150 ms na saída | gaveta, diálogo, toast |
| `--ease-suave` | `cubic-bezier(0.22, 1, 0.36, 1)` | padrão (já existe) |
| `--ease-out-expo` | `cubic-bezier(0.16, 1, 0.3, 1)` | o que surge de fora (já existe) |
| `--ease-snappy` | `cubic-bezier(0.2, 0.9, 0.3, 1)` | resposta tátil (já existe) |

- Substituir os números soltos (120, 220, 240 ms) pelos tokens. Saída da gaveta e do diálogo mais curta que a entrada
  (`@starting-style` e `allow-discrete`, como hoje).
- Aba: indicador de 3 px com `scaleX`. Interruptor: `translate` do polegar e cor do trilho. Checklist: `caixa-marca` em
  150 ms, item marcado esmaece e o risco transiciona; o preenchimento do `<progress>` pode animar `width` nos
  pseudo-elementos do WebKit (**verificar no Firefox**, onde pode não animar: aceitável).
- Hover do cartão: `-translate-y-px`, borda e sombra em 150 ms. Arrasto: ver 4.1 (QD-05).
- **Rede de segurança global** em `@layer base` dentro de `@media (prefers-reduced-motion: reduce)`: zera
  `transition-duration`, `animation-duration` e `scroll-behavior`. As guardas por utilitário permanecem. JS que rola
  (`scrollIntoView`, auto-scroll) consulta `matchMedia("(prefers-reduced-motion: reduce)")`.
- Proibido: mola, parallax, brilho que corre, biblioteca de animação ou de posicionamento.

## 8. Fatiamento (D12: PR único #40, 5 commits) e testes

| Commit | Escopo | Telas |
|---|---|---|
| **S1** | Tokens de movimento, rede de reduced-motion, paleta NOVO (estilo, tema, painel, testes, docs de identidade), `--selecao`, cantos de 4 px nas pílulas | todas (base) |
| **S2** | `#/tabela`, `CabecalhoFlow` com as abas, sidebar enxuta, faixa de KPIs com `AbortController`, "Minha fila" transversal [Ajuste 1 e 2], tooltip CSS, trilha e alvos de toque | cabeçalho, sidebar |
| **S3** | Colunas de 17rem com snap, índice de colunas, colapso de Encerrados, auto-scroll do arrasto, cartão em 3 níveis, **atalho `M`** [Ajuste 3], Tabela | Quadro, cartão, Tabela |
| **S4** | Minha fila (grupos, subgrid, Pulso, `Select` de atividade), Cronograma (barra única, chips, fim de semana, painel Sem prazo) | Fila, Cronograma |
| **S5** | Detalhe (status, checklist, **edição de item**), primitivos `Abas` e `Interruptor`, Perfil em abas, sininho, Etiquetas, `Ctrl+K`, Temas | gavetas, diálogos |

**Testes novos ou alterados**
- `identidade.test.ts`: NOVO nos dois modos e `--selecao`; sem `terracota`.
- `tema.test.ts`, `base30.test.tsx`, testes de rota (`#/tabela`).
- `Abas` por teclado (setas, Home, End) e uso no Sininho e no Perfil; `Interruptor` com `role="switch"`.
- KPIs: `aria-pressed` liga o filtro; troca rápida de área descarta resposta antiga; falha de um KPI não bloqueia o quadro.
- Minha fila: H1, ausência de KPIs, área preservada ao voltar; agrupamento; `Select` de atividade.
- Checklist: editar item (Enter, Esc, `texto_invalido`, foco de volta, F2).
- `M`: abrir, mover, ignorar em campo de texto, card encerrado, Esc, WIP.
- `ItemCard`: no máximo 3 sinais coloridos; Média e Baixa sem pílula e com `sr-only`.

**Comandos (em `apps/web`):** `pnpm tipos`, `pnpm test`, `pnpm build`; depois conferir no compose local.
**Docs no mesmo PR:** `IDENTIDADE.md`, `COMPONENTES.md` (`CabecalhoFlow`, `Abas`, `Interruptor`, KPIs, "Mover para…",
tooltip da sidebar), `REFERENCIAS-COMPONENTES.md` (movimento, checklist anti-cara de IA, backlog).

**Critérios de aceite medidos**
- Altura média do cartão de ~152 px para ≤ 110 px; no máximo 3 sinais coloridos por cartão.
- Coluna do quadro ≥ 17rem; a primeira coluna visível ao abrir; a página nunca rola na horizontal; só o quadro rola.
- `[style]` = 0 e console sem violação de CSP em todas as telas.
- Nenhum `rounded-full` fora de avatar e ponto; nenhum canto acima de 12 px.
- `identidade.test.ts` verde nas 4 paletas × 2 modos.

## 9. Decisões fechadas (D1 a D12, aprovadas em 04/12/2026)

| # | Decisão | Resultado |
|---|---|---|
| D1 | KPI "Vencem hoje" | Sem backend: "**Atenção**" (≤ 2 dias ou 80% do SLA) no lugar |
| D2 | Largura da coluna | 17rem, com Encerrados colapsado |
| D3 | `#/tabela` | Rota própria |
| D4 | Sidebar | Sem "Visões" (inclui Minha fila), tudo nas abas. **Borda [Ajuste 1]:** Minha fila com H1 próprio, sem KPIs, área preservada |
| D5 | Prioridade no cartão | Pílula só para Urgente e Alta; Média e Baixa em `sr-only` |
| D6 | Botão primário NOVO | Laranja `#F36C21` com texto `#0B2545` (5,11:1) |
| D7 | Pílulas | De 999 px para 4 px |
| D8 | Perfil | Abas Conta, Notificações e Equipe (só chefia) |
| D9 | Quem salvou `terracota` | Cai no Marinho |
| D10 | Filtro de atividade da fila | `Select` nativo |
| D11 | Backend e migration | Nenhum (exceção: `signal` opcional no cliente) |
| D12 | Entrega | **PR único #40 com 5 commits (S1 a S5)** |

## 10. Polish Pass (checklist final da Sessão 2) **[Ajuste 4]**

O plugin `impeccable` não está instalado. Este checklist objetivo é o pente-fino de fechamento: marcar cada item só depois
de **ver a tela no navegador** (compose local, dados fictícios) e registrar o resultado no corpo do PR.

### 10.1 Telas que não foram auditadas ao vivo na Sessão 1

**Tabela em 375 px**
- [ ] Só o contêiner da tabela rola na horizontal; a página não rola (`scrollWidth − innerWidth = 0`).
- [ ] A coluna Título continua legível (≥ 2 linhas úteis) e o cabeçalho sticky funciona.
- [ ] Célula vazia é vazia (sem `—`, sem pílula "Sem prazo"); o `sr-only` existe.
- [ ] O interruptor "Mostrar encerrados" e o contador cabem na barra sem quebrar feio; alvos ≥ 40 px.
- [ ] A linha inteira abre o detalhe; o título é botão para o teclado.

**Minha fila em 375 px**
- [ ] H1 "Minha fila", sem faixa de KPIs de área, 4 abas rolando na horizontal com alvos ≥ 40 px.
- [ ] Os chips de Pulso aparecem acima da lista; os grupos (Atrasados, Atenção, Com prazo, Sem prazo) não quebram.
- [ ] Prazo e checklist descem para a 2ª linha sem desalinhar; o `Select` de atividade é usável com o polegar.
- [ ] Estado vazio com filtro de atividade mostra "Limpar filtro".
- [ ] Voltar ao Quadro preserva a área que estava selecionada.

**Cronograma em Semana**
- [ ] A grade de 7 colunas respeita `min-h` e mostra todos os prazos do dia (sem "+N mais").
- [ ] Chips com ícone e filete, título em até 2 linhas, `title` com o texto completo.
- [ ] Navegação por setas, Home, End, PageUp e PageDown mantém o foco visível (`--foco`) e o painel do dia abre e fecha com Esc.
- [ ] Hoje, fim de semana e feriado distinguíveis sem depender só de cor.
- [ ] Em 375 px a agenda por dia continua funcionando e a barra única cabe.

**DatePicker**
- [ ] Abre como popover (`surge-popover`, 180 ms), semana começa na segunda, Esc fecha só o calendário e devolve o foco.
- [ ] Setas ±1 e ±7, PageUp e PageDown (mês), Home e End (semana); "Hoje" e "Limpar" funcionam.
- [ ] `aria-current="date"` e `aria-selected` corretos; contraste de dia selecionado e de hoje nas 4 paletas × 2 modos.
- [ ] Em 375 px o calendário cabe na tela e não corta nada.

**NovoCard**
- [ ] Abre já na coluna certa (Backlog ou A fazer); cantos de 4 a 8 px; foco no primeiro campo.
- [ ] Ao enviar com erro, o foco vai ao primeiro campo inválido; "Tipo" mostra a dica do SLA.
- [ ] O rodapé fixo nunca cobre conteúdo; o botão primário usa a cor nova (laranja com texto azul) e passa AA.
- [ ] Em 375 px o formulário rola dentro do diálogo e o teclado virtual não esconde o botão.

**Anexos**
- [ ] Enviar por botão, arrastar e soltar e `Ctrl+V` continuam funcionando (ADR 0006); a borda tracejada em `--foco` aparece.
- [ ] Miniatura de 48 px, visualizador com foco preso, setas e Esc; PDF só "Baixar".
- [ ] Confirmação "Remover?" em linha; mensagens de erro sem repetir o nome do arquivo.
- [ ] Nada de `blob:`, `data:` nem `createObjectURL` (regra do Semgrep) e console sem violação de CSP.
- [ ] Em 375 px a lista não estoura a gaveta.

### 10.2 Paletas e modos

Para **cada uma** das 4 paletas (Marinho, Floresta, Grafite, NOVO) em **claro e escuro** (8 combinações), conferir pelo menos:
Quadro, Tabela, Cronograma, Minha fila, detalhe do card, Perfil (3 abas), Temas, `Ctrl+K`, sininho e Etiquetas.

- [ ] Sem piscar no reload (o tema e a paleta vêm de `/assets/tema-inicial.js`).
- [ ] Texto, borda de campo, foco e menu legíveis; nenhum texto amarelo sobre claro; avatar nunca amarelo.
- [ ] O amarelo cheio aparece só em "Alta", no foco e no filete do KPI "Atenção".
- [ ] O laranja NOVO só marca ação, seleção, aba ativa e foco; nunca status.
- [ ] `identidade.test.ts` verde nas 8 combinações.
- [ ] Quem tinha `terracota` salvo cai no Marinho sem erro.

### 10.3 Movimento e acessibilidade

- [ ] `prefers-reduced-motion: reduce` emulado: nenhuma transição, animação, View Transition nem rolagem suave
      (gaveta, popover, toast, aba, interruptor, esqueleto e `scrollIntoView`); o estado final é o mesmo.
- [ ] Com movimento normal: hover do cartão, abertura e fechamento de gaveta, popover e diálogo, interruptor, aba e
      marcação de checklist nas durações dos tokens (150, 180 e 220 ms), sem engasgo.
- [ ] Teclado: ordem de Tab lógica; `M` no cartão, F2 no item do checklist, setas nas abas, Esc fecha só o que tem foco.
- [ ] Todo ícone sem texto tem `aria-label`; interruptores têm rótulo; cor nunca é o único sinal.
- [ ] Alvos de toque ≥ 40 px nos controles principais em 375 px.

### 10.4 Segurança e engenharia

- [ ] `document.querySelectorAll('[style]').length === 0` em cada tela; console sem erro de CSP.
- [ ] Nenhum hex em componente; nenhuma biblioteca nova em `package.json`.
- [ ] Nenhum dado fora do `localStorage` de tema e paleta; filtros e KPIs só em memória e nunca na URL.
- [ ] `pnpm tipos`, `pnpm test` e `pnpm build` verdes; relatar exatamente o que foi e o que não foi rodado.
- [ ] Documentos atualizados (`IDENTIDADE.md`, `COMPONENTES.md`, `REFERENCIAS-COMPONENTES.md`, `README.md`).
- [ ] O corpo do PR lista o que **não** foi verificado, se houver.

## 11. Fora do #40 (backlog)

Ordenação por coluna na Tabela (exige API por cursor), arrastar para reagendar e "novo card nesta data" no Cronograma,
KPI "Vencem hoje" (D1, exige valor novo no filtro e migration), WhatsApp e Google Calendar (gates externos), exportação e
impressão.
