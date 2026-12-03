# Componentes da interface

Catálogo vivo das primitivas do `apps/web` (`src/components/ui/`). O padrão é o do shadcn/ui: o código fica **no
repositório**, sem pacote de componentes, e o visual sai dos tokens de [IDENTIDADE.md](IDENTIDADE.md). Componente novo
entra aqui, com o contrato de teclado, no mesmo PR.

Regras para todos:

- só tokens semânticos (classes `bg-*`, `text-*`, `border-*` do `estilo.css`); nenhum hex no componente;
- sem `style=` (a CSP tem `style-src 'self'` sem `'unsafe-inline'`), sem `dangerouslySetInnerHTML`;
- foco visível com `--foco` (anel de 2px com 2px de afastamento), nunca `outline: none` sem substituto;
- elemento HTML nativo antes de ARIA: `<button>` é botão, `<a>` é navegação, `<label>` é rótulo;
- nenhum componente guarda dado no navegador. A exceção é a preferência de tema, só em `src/tema.ts`.

| Componente | Arquivo | Variantes | Contrato de teclado e leitor de tela |
| --- | --- | --- | --- |
| `Button` | `button.tsx` | `primaria`, `secundaria`, `fantasma`, `perigo`; `normal`, `compacto` | `<button type="button">` por padrão. Enter e Espaço acionam. `disabled` usa o atributo nativo (sai do Tab). Com só ícone, `aria-label` é obrigatório |
| `ButtonLink` | `button.tsx` | as mesmas | `<a href>` com cara de botão, para navegação (ex.: "Entrar"). Enter navega; não responde a Espaço, como todo link |
| `Badge` | `badge.tsx` | `neutro`, `destaque`, `sucesso`, `perigo` | `<span>` estático, sem foco. O texto é o sinal; a cor só reforça |
| `Card` | `card.tsx` | props `titulo`, `sobretitulo` e `acoes` | `<section>`; o `titulo` vira `<h2>` e nomeia a seção (`aria-labelledby`); sem título, a seção não tem nome |
| `Input` | `input.tsx` | — | `<input>` nativo com `--borda-campo`. `aria-invalid` muda a borda para `--perigo`; a mensagem de erro fica em `aria-describedby` |
| `Label` | `label.tsx` | — | `<label htmlFor>` nativo. Clicar foca o campo |
| `Separator` | `separator.tsx` | `horizontal`, `vertical` | `<hr>` (horizontal) ou `role="separator"` com `aria-orientation` (vertical). Decorativo com `decorativo` (`role="none"`) |
| `ThemeToggle` | `theme-toggle.tsx` | — | Um `<button type="button">` só com ícone, discreto (borda neutra, sem fundo): Sol no tema escuro, Lua no claro. `aria-label` e `title` dizem a ação ("Alternar para tema claro" / "Alternar para tema escuro"); o ícone é `aria-hidden`. Tab chega nele; Enter e Espaço alternam; foco com o anel de `--foco` |
| `Shell` | `shell.tsx` | `navegacao`, `acoes` (o `MenuConta`), `largura` (`padrao` ou `larga`, até 1600px, para o quadro) | Cabeçalho institucional (`<header>`, nome do sistema, navegação e o `ThemeToggle`), link "Pular para o conteúdo" como primeiro foco e `<main id="conteudo">`. A navegação é `<nav aria-label="Principal">` com links comuns; a página atual leva `aria-current="page"` |
| `Dialog` | `dialog.tsx` | props `titulo`, `sobretitulo`, `rodape`; `tamanho` `normal` ou `largo` (duas colunas) | `<dialog>` nativo com `showModal()`: o navegador prende o foco dentro e deixa o resto inerte. O título nomeia o diálogo (`aria-labelledby`). Esc e o botão "Fechar" chamam `aoFechar` (o React é dono do aberto). Ao fechar, inclusive desmontando, o foco volta para quem abriu. Fundo por `backdrop:` com o token `--veu` (escuro nos dois temas, para separar do quadro no claro), sem estilo inline nem `<style>`. Cabeçalho e `rodape` ficam parados e só o miolo rola: o rodapé nunca cobre o conteúdo (um envio ali aponta para o formulário pelo atributo `form`). Abre com `abre-suave` (150ms, desligado com movimento reduzido) |
| `Avatar` | `avatar.tsx` | `pequeno`, `medio`; `decorativo` | Círculo com as iniciais (primeiro e último nome) e `title` com o nome; o nome vai para o leitor de tela em `sr-only`, a não ser que seja `decorativo` (o nome já está escrito ao lado). Sem nome: ícone neutro tracejado com "Sem responsável" |
| `MenuConta` | `menu-conta.tsx` | props `nome`, `areas`, `papeis`, `aoSair`, `saindo` | Padrão *disclosure*: botão de avatar com `aria-label` "Conta de {nome}", `aria-expanded` e `aria-controls`. O painel (posicionado por classes, sem `style=`) mostra nome, áreas e papéis em badges, o link "Quem sou eu" (`#/eu`) e o único "Sair" da interface. Esc fecha e devolve o foco ao botão; clique fora fecha |
| `Select` | `campos.tsx` | — | `<select>` nativo com `--borda-campo`; teclado e leitor de tela são os do navegador |
| `Textarea` | `campos.tsx` | — | `<textarea>` nativo, redimensionável só na vertical |
| `Campo` | `campos.tsx` | props `rotulo`, `dica`, `erro` | Rótulo, controle, dica e erro em ordem. Ids `${id}-dica` e `${id}-erro`; `descritoPor()` monta o `aria-describedby`, e quem usa põe `aria-invalid`. Ao enviar com erro, o foco vai ao primeiro campo inválido |
| `Alert` | `alert.tsx` | `perigo`, `atencao`, `sucesso`, `neutro`; `acoes` | Erro e atenção são `role="alert"` (anunciados na hora); sucesso e neutro, `role="status"`. Atenção é amarelo com texto azul-marinho. Ações (botões) ficam dentro do aviso |

## O que ainda não entra

- **Tooltip, Combobox e Dropdown** (Radix ou outra): entram só quando uma tela precisar, cada um
  validado no navegador contra a CSP. O primeiro popover (`FiltrosMesa`, abaixo) é próprio, no padrão do `MenuConta`,
  sem dependência. Dialog e Select já existem, nativos (`<dialog>` e `<select>`), sem dependência. Primitivas posicionadas mexem em `element.style` pelo CSSOM, que a CSP permite,
  mas algumas dependências (trava de rolagem do Dialog, por exemplo) podem injetar um `<style>` na página, que a
  `style-src 'self'` bloqueia. A regra é a mesma para todas: nada de `'unsafe-inline'`; se a primitiva exigir, ela
  não entra.
- Biblioteca de arrastar e soltar (dnd-kit, react-beautiful-dnd e afins): elas posicionam o item arrastado com
  `style=` inline, que a CSP bloqueia. O quadro usa o arrastar e soltar **nativo do HTML5**, só com classes.

## Padrões das telas da Mesa

- **Quadro:** uma barra compacta `role="search"` numa faixa só: nome da área (com várias áreas, o seletor é o
  título), busca no título (espera de 300 ms), o botão "Filtrar" (com o contador de filtros ativos) e "Limpar" quando
  há filtro; à direita, o total, o alternador "Quadro | Tabela" (dois botões `aria-pressed` num grupo "Visão") e
  "Novo card". Prioridade, responsável, etiquetas e prazo ficam no painel do "Filtrar", nunca na barra. Abaixo, o `--canvas` com 6 colunas em `--trilho`: filete de 2px e ponto na cor do estágio, contador em pílula
  com o total real do resumo, rolagem por coluna e estado vazio discreto. Backlog e A fazer têm "+ Adicionar card"
  no rodapé (abre o Novo card já naquela coluna). A página nunca rola na horizontal; em tela estreita, só o quadro rola.
- **Arrastar e soltar (HTML5 nativo):** só é arrastável o card que a pessoa pode mover (escreve na área e o card
  não está encerrado). Durante o arrasto, só as colunas com transição válida (o espelho de `mesa.transicao_permitida`,
  e concluir só com `pode_concluir`) aceitam o drop: ficam tracejadas, e a do cursor ganha borda `--foco`. Soltar em
  Encerrados pergunta: Concluir vai direto; Cancelar abre o detalhe pedindo o motivo. Se o movimento direto falhar
  (limite de WIP, versão, regra), o detalhe abre seguindo o mesmo movimento, com a saída certa (exceção com motivo
  para quem coordena). O resultado é anunciado numa região `aria-live`. O `dataTransfer` leva só o id. **Teclado e
  leitor de tela** continuam com os botões de status do detalhe, que fazem tudo o que o arrasto faz.
- **Cartão (`ItemCard`):** `--cartao` com `--borda-cartao`, `--sombra-cartao` e subida de 1px no hover. Topo:
  pílula de prioridade colorida (e status e Restrito, quando cabem). Rodapé: prazo com cor semântica, checklist
  feitos/total (verde quando completo), ícone de descrição e o `Avatar` do responsável. Cada sinal de cor tem texto
  (visível ou `sr-only`: "vencido", "itens do checklist feitos").
- **Detalhe do card:** `<dialog>` largo em duas colunas (empilhadas no celular). Principal: título como cabeçalho
  editável limpo (borda só no hover e no foco, rótulo `sr-only`), descrição, checklist e o histórico como linha do
  tempo (avatar de quem fez, linha vertical, data em `tabular-nums`). Lateral num painel `--trilho`: status e botões
  de mudança e as propriedades. "Salvar alterações" fica no `rodape` do `Dialog`, fora da área que rola.
  O motivo da mudança fica recolhido ("Adicionar motivo"); cancelar e confirmar exceção de WIP pedem o motivo.
- **SLA (`SeloSla`, `PrazosCard`):** a situação vem pronta do banco (regras em
  [calendario-e-sla.md](../dados/calendario-e-sla.md)). O selo do cartão e da Minha fila só aparece em atenção
  (amarelo com texto azul), estourado (`--perigo-suave`) ou pausado (neutro, ícone de pausa); no prazo não desenha
  nada. Rótulo curto ("1ª ação · Estourado", "SLA · Atenção") e a frase completa no `title` e em `sr-only`. O bloco
  "Prazos" do detalhe mostra os dois relógios, os dias de pausa, o resultado e o prazo externo; o link da base legal
  passa por `urlSegura()` (só `https`) e abre com `target="_blank" rel="noopener noreferrer"`.
- **Novo card:** campo "Tipo" (`<select>` nativo, "Sem tipo (sem SLA)" por padrão) com a dica do SLA do tipo, e
  "Esforço" (`P · Rápido`, `M · Moderado`, `G · Complexo`): estimativa de trabalho, que soma pontos no GIP. O esforço
  aparece no Novo card e no detalhe, **nunca na face do cartão do quadro**.
- **Seletor de área (Quadro):** a etiqueta "Mesa · área" em cima e o controle com a mesma altura (`h-9`) e o mesmo
  corpo (`text-sm`) dos outros controles da barra, em `font-semibold`. Com uma área só, o nome no mesmo alinhamento.
- **Contadores do cartão:** comentários e links como ícone + número em `text-texto-fraco`, sem pílula, só quando há
  algum; o número tem o rótulo em `sr-only` ("3 comentários").
- **Links (`LinksCard`, detalhe):** título com o domínio ao lado (a pessoa vê para onde vai), `target="_blank"` e
  `rel="noopener noreferrer"`. A URL passa por `urlSegura()` (só https, sem credenciais) antes de virar `<a>`. Incluir e
  remover (botão com `aria-label` "Remover link: …") só para quem escreve na área; Enter inclui sem enviar o
  formulário do card.
- **Comentários (`ComentariosCard`, detalhe):** lista do mais antigo ao mais novo, com avatar, nome e data; `Textarea`
  com rótulo em `sr-only`, envio pelo botão "Comentar" ou por Ctrl+Enter (Enter sozinho quebra a linha). Comenta quem vê
  o card, também encerrado. Comentar e mexer em link não recarregam o card: o rascunho do formulário fica intacto.
- **Checklist (`ChecklistCard`):** cada item é uma caixa nativa com `<label>`; marcar, adicionar (Enter ou botão) e
  remover (botão com `aria-label` "Remover item: …") gravam na hora, com a versão. Quem só lê vê as caixas desligadas.
  O progresso é um `<progress>` **nativo** (o leitor de tela anuncia o valor) estilizado só por CSS (utilitário
  `progresso`, com `::-webkit-progress-value` e `::-moz-progress-bar`; verde com `completo`), com o percentual ao lado.
  Item marcado fica riscado e esmaecido. "Ocultar itens marcados" é um botão `aria-pressed`.
- **Minha fila:** lista operacional, uma linha por card (a linha inteira é um botão que abre o detalhe): título,
  área, status, prioridade em cor, alerta de prazo e checklist. No celular, prazo e checklist descem para uma
  segunda linha.
- **Filtros (`FiltrosMesa`):** popover próprio no padrão *disclosure* do `MenuConta`: botão "Filtrar" com
  `aria-expanded` e `aria-controls`, contador em pílula e "N filtros ativos" em `sr-only`; Esc fecha e devolve o foco;
  clique fora fecha; posição só por classes. Painel `role="group"` com controles nativos: responsável (`<select>`:
  Todos, Meus cards, Sem responsável ou uma pessoa da área), prioridade (caixas, várias), etiquetas (caixas, vale
  **qualquer uma**; as desativadas no fim, marcadas "desativada") e "Prazo e SLA" (Atrasado, Atenção, Sem prazo,
  calculados no banco). Rodapé: "Limpar estes filtros" e, para quem gere etiquetas, "Gerenciar etiquetas". Os filtros
  vivem só na memória da tela, valem para o quadro e a tabela e nunca vão para a URL nem para o navegador.
- **Etiqueta (`EtiquetaPilula`):** `<span>` com o nome sempre escrito sobre o par de cor `--etiqueta-*` (ver
  [IDENTIDADE.md](IDENTIDADE.md)), canto de 4px e borda do texto a 40%. Compacta no cartão; normal no detalhe, no
  filtro e na gestão. Desativada: a mesma cor, com "(desativada)" no `title` e em `sr-only`. No cartão, até 3
  etiquetas e "+N" (o nome de todas no `title` e no leitor de tela).
- **Etiquetas do card (`EtiquetasCard`, detalhe):** as pílulas com o botão "×" (`aria-label` "Remover etiqueta: …")
  e um `<select>` nativo "Adicionar etiqueta…" com as ativas da área e do gabinete que o card ainda não tem (as do
  gabinete com "(gabinete)"). Escolher aplica na hora. Só quem escreve na área aplica e remove; até 10 por card. Não
  recarrega o card: o rascunho do formulário fica intacto. Uma etiqueta desativada continua no card e pode ser removida.
- **Gerenciar etiquetas (`GerirEtiquetas`):** `Dialog` aberto pelo painel de filtros, só para quem coordena a área
  (etiquetas da área) ou é da chefia (etiquetas do gabinete). Criar: nome de 1 a 40 caracteres com a dica "Nunca dado
  de cidadão", cor em botões de rádio com a pílula de amostra e "Vale para" (só quando a pessoa pode as duas). Lista
  "Do gabinete" e "Da área", com "em N cards" e Desativar ou Reativar (`aria-label` com o nome). Desativar não apaga.
  Nome repetido (sem diferença de maiúscula e acento composto) mostra o erro no próprio campo.
- **Tabela (`Tabela`):** a mesma área e os mesmos filtros do quadro, por `GET /mesa/cards`, na ordem do servidor e
  com "Carregar mais" pelo cursor (50 por vez). Encerrados ficam fora até marcar "Mostrar encerrados". Colunas: título,
  status, prioridade, responsável, prazo e SLA (a situação em pílula), etiquetas, checklist e esforço (este só em tela
  larga). `<caption>` em `sr-only`; cabeçalhos com `scope="col"`. A linha inteira abre o detalhe e, para o teclado, o
  título é um botão. Só o contêiner da tabela rola na horizontal, nunca a página.
- **Texto padrão:** card sem responsável é sempre "Sem responsável".
