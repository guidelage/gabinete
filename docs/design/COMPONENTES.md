# Componentes da interface

Catálogo vivo das primitivas do `apps/web` (`src/components/ui/`). O padrão é o do shadcn/ui: o código fica **no
repositório**, sem pacote de componentes, e o visual sai dos tokens de [IDENTIDADE.md](IDENTIDADE.md). Componente novo
entra aqui, com o contrato de teclado, no mesmo PR.

Regras para todos:

- só tokens semânticos (classes `bg-*`, `text-*`, `border-*` do `estilo.css`); nenhum hex no componente;
- **CSP cirúrgica (ADR 0014):** `0 <style>` injetado, `0 <script>` inline, sem `dangerouslySetInnerHTML`; `style=` é permitido apenas para bindings de animação/física do `motion/react` (nunca para estilização estática nem texto de usuário);
- foco visível com `--foco` (anel de 2px com 2px de afastamento), nunca `outline: none` sem substituto;
- elemento HTML nativo antes de ARIA: `<button>` é botão, `<a>` é navegação, `<label>` é rótulo;
- nenhum componente guarda dado no navegador. A exceção é a preferência de tema/paleta, só em `src/tema.ts`.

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
| `MarcaBase30` | `marca-base30.tsx` | `completa` (ícone e nome), `compacta` (só o ícone); `sobreMarca` | SVG geométrico: monograma **B** de traço único (haste dourada, dois bojos brancos) sobre um bloco azul-marinho de canto firme. Lê como "B" também em 16px (`public/assets/favicon.svg`). Cores fixas da marca (`--marca-*`). A compacta é `role="img"` com `aria-label="Base30"`. O "30" vai em `JetBrains Mono`: ouro sobre o azul-marinho, verde sobre o claro |
| `AppSwitcher` | `app-switcher.tsx` | `className`, `painelClassName`, `aoEscolher` | Botão de grade 3×3 ao lado do logotipo, padrão *disclosure* (`aria-expanded`, `aria-controls`). O painel (`surge-popover`) lista o **Flow30** (link, `aria-current`) e os módulos planejados Atende30, Fiscal30, Radar30 e Eixo30 como `<span aria-disabled="true">` com "Em breve": sem link e sem foco, nenhuma rota quebrada. Esc fecha e devolve o foco; clique fora fecha. No menu lateral o painel ocupa a largura do cabeçalho (o menu corta o que passa da borda) |
| `Shell` | `shell.tsx` | `grupos` (`GrupoMenu[]`: `titulo` + `itens` com `rotulo`, `icone`, `href` ou `aoClicar`, `atual`, `contador`), `atalhos` (`AtalhoMenu[]`), `perfil` (render-prop do cartão compacto), `titulo`, `chat`, `sininho`, `conta`, `largura`, `temaEfetivo`, `aoAlternarTema`, `comMenu` | **Sidebar única** em todas as telas com sessão (PR #57): `<aside>` fixa de 232px que recolhe para 64px por `Ctrl B` ou pelo botão `‹ / ›` na borda (o botão fica fora do `<aside>`, que corta o conteúdo). Topo: só a marca Base30 (recolhida, só o ícone quadrado "B" centrado, sem texto cortado nem logo de módulo). Corpo: `<nav aria-label="Menu principal">` com seções (Operação: Central, Flow30, Disk30 com selo de pendentes, Território; Equipe & Mandato: Equipe, Chat da equipe, Redes; Configurações: Etiquetas, Temas); item de navegação é `<a href>` com `aria-current="page"`, item de ação é `<button>`. Rodapé: atalhos `+ Nova demanda` e `+ Novo protocolo` (viram ícones quando recolhida, nome no `aria-label`) e o cartão do perfil (só o avatar quando recolhida). Recolhida, cada item mostra tooltip só de CSS (`dica-menu`). Abaixo de 1024px é gaveta `<dialog>` (`gaveta-esquerda`). **Topbar limpa** de 52px em 3 zonas (`1fr auto 1fr` no desktop): título/breadcrumb à esquerda; no centro só o `SeletorTema` (pílula segmentada Claro | Escuro, `radiogroup`; só ícones abaixo de `sm`); à direita `CommandButton`, chat, sininho e conta. O botão redondo flutuante do chat (`BotaoChatFlutuante`, canto inferior direito, com contador) abre o `ChatFlutuante` de qualquer tela e some com o chat aberto e na aba Mensagens. Os atalhos `+ Nova demanda` e `+ Novo protocolo` navegam por `irSemTransicao` (sem View Transition, cujo snapshot cobriria a janela `<dialog>` do top layer aberta em seguida) As sub-visões (Quadro, Tabela, Cronograma, Minha fila; Fila e Canais) ficam como abas no cabeçalho da própria página. `<main id="conteudo">` leva `visao-transicao` |
| `HubInicio` | `hub/HubInicio.tsx` | `usuario`, `cliente`, `clienteNotificacoes`, `clienteAtende?`, `areas`, `aoAbrirAvisos`, `aoAbrirNovoProtocolo?`, `agora?` | Tela inicial autenticada do Base30 (`#/inicio`), alimentada apenas pelas APIs reais (`/me`, `/mesa/minha-fila`, `/mesa/notificacoes/contagem`, e `/atendimento/demandas` só para quem tem acesso ao Atende30): cabeçalho editorial, faixa de Pulso Real (4 KPIs clicáveis em `tabular-nums` com filete superior de 3px e `BarraSegmentada` no WIP `x/3`), grade dos 5 módulos (`01 Flow30` e `02 Atende30` ativos com atalhos diretos; `03`–`05` "Em breve" com `aria-disabled="true"`), e bloco "Sua fila agora" com até 5 cards prioritários linkados diretamente para `#/mesa/card/<uuid>`. Respeita `useReducedMotion()` e 100% dos tokens nas 4 paletas × 2 modos |
| `HoldButton` | `hold-button.tsx` | `rotulo`, `rotuloSegurando?`, `rotuloConfirmado?`, `duracaoMs?` (1100ms), `disabled?`, `ocupado?`, `confirmado?`, `onConfirm` | Peça #1 do `CATALOGO-MOTION.md` (**Hold to Publish**): segurar (~1,1s) preenche a pílula L→R com inversão do rótulo via `clip-path`, recua em mola com micro-tremor se soltar antes, e confirma em verde (`sucesso`) com check desenhado via `pathLength`. Suporta ponteiro e teclado (`Space`/`Enter`) com confirmação direta acessível sob `useReducedMotion()`. Usado no portão `em_revisao` do `DetalheProtocolo` |
| `StepProgress` | `step-progress.tsx` | `etapas`, `atual`, `className?` | Peça #3 do `CATALOGO-MOTION.md`: trilha multi-etapa com preenchimento em mola (`soft`), check desenhado via `pathLength` e micro-pulso (`pop`) na etapa ativa (`aria-current="step"`). Usada no `NovoProtocolo` e na trilha de status do `DetalheProtocolo` |
| `LoadingButton` | `loading-button.tsx` | `estado` (`ocioso`, `enviando`, `sucesso`), `rotulo`, `rotuloEnviando?`, `rotuloSucesso?`, `variante?`, `tamanho?` | Peça #4 do `CATALOGO-MOTION.md`: botão que transita entre carregamento (`aria-busy`) e confirmação de sucesso (`pop` + check) mantendo largura estável. Usado em `NovoProtocolo` e `DetalheProtocolo` |
| `SegmentedControl` | `segmented-control.tsx` | `rotulo`, `opcoes`, `valor`, `aoMudar`, `className?` | Peça #10 do `CATALOGO-MOTION.md`: seletor segmentado `role="tablist"` com indicador deslizante em mola (`layoutId` + `soft`), contadores `tabular-nums` e teclado completo (setas, Home, End). Usado na fila de status do `AtendeTela` e nas 3 sub-abas do `DetalheProtocolo` |
| `AtendeTela` | `atende/AtendeTela.tsx` | `cliente`, `protocoloDoLink`, `aoFecharProtocoloDoLink`, `abrirNovoNaCarga?`, `aoConsumirAbrirNovo?` | Módulo `02 Atende30` (`#/atende` e `#/atende/protocolo/<uuid>`): pulso real por status, `SegmentedControl`, busca por protocolo e busca auditada por índice cego via `POST /atendimento/busca-contato` (sem PII na URL), fila paginada, modal `NovoProtocolo` (3 etapas, 92 municípios do RJ locais, código de consulta exibido uma única vez) e gaveta `DetalheProtocolo` organizada em 3 sub-abas (`Resumo & Triagem` com bloco LGPD recolhido por padrão + ponte segura para encaminhar card `restrito` ao Flow30; `Tramitação` com linha do tempo imutável e notas internas; `Resposta` com editor de rascunho, envio para revisão, `HoldButton` para aprovação humana, devolução com motivo ≥ 5 chars e histórico recolhível). No `DetalheCard` do Flow30, cards com `demanda_id` exibem selo discreto somente-leitura `"Origem: Protocolo"` apenas para quem tem acesso ao Atende30 |
| `MalhaCanvas` | `malha-canvas.tsx` | — | `<canvas aria-hidden="true">` interativo da tela de entrada do Base30: desenha grade editorial arquitetônica de 48px com cruzes nas interseções que reagem suavemente ao ponteiro usando os tokens ativos (`--sobre-menu` e `--acento`) lidos via `getComputedStyle` (zero hex, zero `style=`). Estático sem loop de rAF em `prefers-reduced-motion: reduce`; pausa rAF ao assentar; atualiza em troca de tema/paleta via `MutationObserver` |
| `PainelTemas` | `painel-temas.tsx` | props `escolha`, `paleta`, `aoMudarEscolha`, `aoMudarPaleta` | `Dialog` com dois grupos de botões de rádio nativos (`<fieldset>` com `<legend>`): **Modo** (Claro, Escuro, Sistema) e **Paleta do Flow30** (Costenaro Marinho, Costenaro Floresta, Grafite e NOVO, cada uma com a amostra de **três faixas**: base, acento e superfície, só com classes `bg-marca-*`; a descrição da NOVO diz que o laranja destaca e nunca marca status). Setas movem e escolhem; vale na hora, com View Transition. Abre pela sidebar, pelo menu da conta e por `Ctrl+K` |
| `Dialog` | `dialog.tsx` | props `titulo`, `sobretitulo`, `rodape`; `tamanho` `normal` ou `largo`; `variante` `centro` ou `gaveta` | `<dialog>` nativo com `showModal()`: o navegador prende o foco dentro e deixa o resto inerte. O título nomeia o diálogo (`aria-labelledby`). Esc e o botão "Fechar" chamam `aoFechar` (o React é dono do aberto); o Esc só fecha o diálogo que o recebeu (`e.target === e.currentTarget`), então um diálogo dentro de outro, como o visualizador de imagem dentro do detalhe do card, fecha sozinho. Ao fechar, inclusive desmontando, o foco volta para quem abriu. Fundo por `backdrop:` com o token `--veu` (escuro nos dois temas, para separar do quadro no claro), sem estilo inline nem `<style>`. Cabeçalho e `rodape` ficam parados e só o miolo rola: o rodapé nunca cobre o conteúdo (um envio ali aponta para o formulário pelo atributo `form`). `centro` abre com `abre-suave`. `gaveta` encosta na direita (`h-dvh`, até 64rem), desliza com `@starting-style`, e fecha também ao clicar no véu. Ambas desligam a animação com movimento reduzido |
| `Avatar` | `avatar.tsx` | `pequeno`, `medio`, `grande`; `decorativo`; `usuarioId` e `versao` (a foto) | Círculo com as iniciais, nas cores `--avatar` e `--sobre-avatar` (no escuro, azul elevado: nunca o amarelo) (primeiro e último nome) e `title` com o nome; o nome vai para o leitor de tela em `sr-only`, a não ser que seja `decorativo` (o nome já está escrito ao lado). Sem nome: ícone neutro tracejado com "Sem responsável". **Foto (PR #34):** com `usuarioId` e `versao`, uma `<img alt="">` por cima, de `/pessoas/{id}/avatar?v={versao}` (mesma origem: CSP `img-src 'self'`, nunca `blob:` nem `data:`). A versão está na URL, então foto nova é URL nova e o cache da anterior nunca aparece. As iniciais ficam por baixo enquanto a foto carrega (a foto entra com fade de 120 ms e as iniciais só somem ao fim dele, sem círculo vazio no meio; tudo desligado com movimento reduzido) e **voltam sozinhas** se a imagem falhar (404, rede, sessão vencida); versão nova recomeça do zero. Sem versão, só as iniciais |
| `MenuConta` | `menu-conta.tsx` | props `nome`, `handle?`, `usuarioId`, `avatarVersao`, `areas`, `papeis`, `aoSair`, `saindo`, `aoAbrirTemas`, `aoAbrirPerfil` | Padrão *disclosure*: botão de avatar com `aria-label` "Conta de {nome}", `aria-expanded` e `aria-controls`. O painel (posicionado por classes, sem `style=`) mostra nome, áreas e papéis em badges, o link "Quem sou eu" (`#/eu`), o botão "Perfil" (abre o `PainelPerfil`), o botão "Temas" (abre o `PainelTemas`) e o único "Sair" da interface. O botão do avatar e o do painel mostram a foto da pessoa. Esc fecha e devolve o foco ao botão; clique fora fecha **#43:** o item "Quem sou eu" saiu; sob o nome aparece `@handle` (quando há) e "Perfil" é o único caminho para a conta. |
| `PainelPerfil` | `perfil/PainelPerfil.tsx` | props `usuario`, `cliente`, `aoMudar`, `aoFechar` | `Dialog` `variante="gaveta"` estreita (28rem) aberta pelo menu da conta e por `Ctrl+K`. Desde o #40, **três abas** (`Abas`): **Conta** (foto, nome e acesso), **Notificações** e, só para a chefia, **Equipe** (`FotosDaEquipe`). Os painéis ficam montados com `hidden`, então o rascunho sobrevive à troca de aba, e a aba Notificações mostra um ponto "não salvo" (com texto `sr-only`). "Salvar notificações" fica no `rodape` do `Dialog`, só nessa aba. Seções da aba Conta: **Foto** (`Avatar` grande, "Enviar foto" ou "Trocar foto" que abre o seletor nativo só de PNG, JPEG e WebP, "Remover foto" só com foto, dica de 2 MB e do recorte quadrado; a prévia é a foto que o servidor guardou, pela URL do BFF, e o arquivo escolhido nunca é lido nem guardado no navegador); **Nome** (nome institucional somente leitura e o campo "Nome de exibição", com `aria-invalid`, dica e erro ligados por `aria-describedby`, "Salvar nome" desligado até mudar ou com formato inválido; vazio volta ao institucional); **Acesso** ("Alterar senha ou passkey", só se `url_conta` for `https://`, em outra aba com `rel="noopener noreferrer"` e "(abre em outra aba)" para o leitor de tela; sem URL, a seção some). Sucesso vira Toast ("Foto atualizada", "Foto removida", "Nome de exibição salvo"); erro fica num `Alert` da própria seção, com mensagem fixa que nunca repete o nome digitado nem o nome do arquivo. Ao salvar, o quadro e a fila recarregam para mostrar a pessoa como ela passou a aparecer **#43:** a aba Conta ganhou a seção **@handle** (campo com `@` fixo, regras visíveis: 3 a 30 caracteres, letras minúsculas sem acento, números, ponto, hífen e sublinhado, até 3 trocas em 30 dias e o antigo reservado por 30 dias; erro de formato pelo `Campo`, erro do servidor num `Alert` com `role="alert"`, "@handle salvo" em `role="status"`) e a seção **Áreas e papéis** (os selos que viviam em "Quem sou eu"). O link salvo `#/eu` abre este painel. |
| `PreferenciasNotificacao` | `perfil/PreferenciasNotificacao.tsx` | props `cliente` | Seção **Notificações** do `PainelPerfil` (ADR 0010). Tabela nativa "Aviso por canal" (`<caption>` em `sr-only`, `<th scope>`): uma linha por aviso (atribuição, menção, comentário, mudança de coluna, prazo em atenção, prazo estourado e o resumo do dia, que só tem a coluna E-mail, com a célula do sininho vazia) e, por canal (Sininho, E-mail, com ícone `Bell` e `Mail` no cabeçalho), um **`Interruptor`** (`role="switch"`) com `aria-label` "Aviso, Canal"; a célula que não se aplica (sininho do resumo do dia) fica vazia, com "Não se aplica" em `sr-only`. Depois, "Silêncio a partir das" e "Até as" (`<input type="time">` dentro de `Campo`), o `Interruptor` "Furar o silêncio se for urgente", "Enviar a partir das" (hora do resumo) e o `Interruptor` "Só em dias úteis". Só marcação e horário: nenhum campo de texto, e o e-mail de destino é o do cadastro (aparece só na dica, nunca como campo). "Salvar notificações" fica desligado até mudar; horário apagado não vai para a API; erro fica num `Alert` com mensagem fixa e o rascunho continua; sucesso vira Toast ("Notificações salvas"). Carregando usa `Carregando` com esqueleto, e a falha ao carregar mostra o erro e nenhum formulário. Zero `style=` |
| `Sininho` | `notificacoes/Sininho.tsx` | props `cliente` (`ClienteNotificacoes`), `aleatorio?` (só para teste) | Fica na barra, **antes** do menu da conta. Botão com `aria-expanded` e `aria-controls`, selo com o contador (`data-contador`, `tabular-nums`, `99+` a partir de 100) e `aria-label` "Notificações, N não lidas" (uma região `role="status"` anuncia a contagem). O painel é um **popover** (`role="dialog"`, `surge-popover`, posicionado por classes, sem `style=`; no celular `max-sm:fixed` com 12 px de cada lado) com o título, "Marcar todas como lidas" e as abas **Não lidas** e **Todas** (`role="tablist"`; setas, Home e End movem). Cada item é um `<a href="#/mesa/card/<uuid>">`: avatar de quem agiu, o texto "X mencionou você…" ou "N novos comentários (o último de X)", o título do card, a data e um ponto "Não lida" com texto para o leitor de tela. **Alerta de SLA** (`sla_atencao` e `sla_estourado`, gerados pelo worker, [ADR 0009](../adr/0009-worker-alertas-de-sla-e-retencao.md)): sem autor e sem foto, o avatar dá lugar a um ícone **decorativo** (`aria-hidden`; `CalendarClock` para atenção, `TriangleAlert` para estourado) nas cores do selo do card (`CLASSE_SITUACAO_SLA`: `bg-destaque` e `text-perigo`), e o texto diz o prazo e o ponto, "Prazo de conclusão em atenção", "Prazo da primeira ação estourado" (o significado nunca depende só de cor nem de ícone); o cliente recusa tipo de SLA sem `relogio`. Clicar numa não lida marca como lida, desconta do contador e fecha o painel; **abrir o painel nunca marca nada**. "Carregar mais" usa o cursor. Esc fecha e devolve o foco ao botão; clicar fora fecha. **Nunca mostra texto de comentário.** Estados vazio, de erro e de sessão vencida têm texto próprio. A contagem vem de `useContagemDeNotificacoes`: 60 s com variação de ±10 %, uma consulta de cada vez, espera dobrando até 5 min em falha, pausa com a aba escondida, consulta ao voltar e **para em silêncio no 401** (sem renovar a sessão, [ADR 0008](../adr/0008-notificacoes-mencoes-e-seguir-card.md)) |
| `SeguirCard` | `mesa/SeguirCard.tsx` | props `cliente`, `cardId` | Seção "Acompanhar" no topo da lateral do detalhe do card. Botão de alternância `aria-pressed`, sempre **secundário** (o amarelo é do botão principal do card): ligado, mostra o sino tocando (`BellRing`), o texto "Seguindo" e a borda forte; desligado, "Seguir". O `(N)` é de quem segue **e ainda vê** o card. Otimista, com reversão e aviso se o servidor recusar; `aria-busy` e sem segundo clique enquanto a chamada não volta. Toast "Você está seguindo este card" ou "Você deixou de seguir este card". Se a leitura falha, o botão não aparece e o resto do card funciona. Vale em card encerrado |
| `Select` | `campos.tsx` | — | `<select>` nativo com `--borda-campo`; teclado e leitor de tela são os do navegador |
| `Textarea` | `campos.tsx` | `ref` (React 19, ref como prop) | `<textarea>` nativo, redimensionável só na vertical. Aceita `ref`, para o autocomplete de `@` ler o cursor |
| `ComentariosCard` (autocomplete de `@`) | `mesa/ComentariosCard.tsx`, `mesa/mencoes.ts` | props `cliente`, `cardId`, `usuarioId?`, `usuarioNome?`, `aoMudar` | A caixa de novo comentário é um **combobox ARIA 1.2 no próprio `<textarea>`** (`role="combobox"`, `aria-expanded`, `aria-controls`, `aria-activedescendant`). Digitar `@` (no começo, depois de espaço, parêntese ou aspas; nunca em e-mail) abre, **abaixo do campo e no fluxo** (sem `style=` nem posicionamento absoluto), uma lista `role="listbox"` das pessoas que **também veem o card** (`GET /mesa/cards/{id}/mencionaveis`), com avatar e nome, sem e-mail e sem a própria pessoa, até 8, filtradas sem acento nem caixa; a busca aceita **espaço** (nome com sobrenome) até 40 caracteres e para na quebra de linha. Setas movem, `Enter` e `Tab` escolhem e inserem `@Nome ` com o cursor depois dele, `Esc` fecha **só a lista** (`preventDefault` e `stopPropagation`: não fecha a gaveta do card), `Ctrl+Enter` envia. Uma região `role="status"` anuncia "N pessoas. Use as setas e Enter para escolher." Os ids vão só para quem **ainda** está escrito como `@Nome` (nome exato), no máximo 10. No comentário publicado, a menção é destacada **no cliente** pelo nome exato, do mais longo para o mais curto (`@Ana Paula Souza` ganha de `@Ana`); o servidor não devolve ids |
| `Campo` | `campos.tsx` | props `rotulo`, `dica`, `erro` | Rótulo, controle, dica e erro em ordem. Ids `${id}-dica` e `${id}-erro`; `descritoPor()` monta o `aria-describedby`, e quem usa põe `aria-invalid`. Ao enviar com erro, o foco vai ao primeiro campo inválido |
| `Alert` | `alert.tsx` | `perigo`, `atencao`, `sucesso`, `neutro`; `acoes` | Erro e atenção são `role="alert"` (anunciados na hora); sucesso e neutro, `role="status"`. Atenção é amarelo com texto azul-marinho. Ações (botões) ficam dentro do aviso |
| `Combobox` | `combobox.tsx` | props `valor`, `opcoes` (`valor`, `rotulo`, `avatar?`, `avatarId?`, `avatarVersao?`, `palavras?`), `aoMudar`, `emLinha` | Botão `role="combobox"` (`aria-expanded`, `aria-controls`) que abre um painel com busca (`role="searchbox"`) e `role="listbox"`. Seta para baixo ou Enter abre e leva o foco à busca; setas, Home e End movem a opção ativa (`aria-activedescendant`); Enter escolhe; Esc fecha só o painel e devolve o foco ao botão; clique fora fecha. A busca ignora acento e maiúscula. Sem resultado: "Nada encontrado." O avatar vem de `Avatar`, com a foto quando a opção traz `avatarId` e `avatarVersao` |
| `DatePicker` | `date-picker.tsx` | props `valor` (`AAAA-MM-DD` ou vazio), `aoMudar`, `hoje` (injeção para teste) | Botão que abre um calendário mensal em português (`role="dialog"`, grade com `role="grid"`). A semana começa na **segunda-feira** (as funções de data moram em `lib/datas.ts`, as mesmas do Cronograma). Setas movem ±1 dia e ±7; PageUp e PageDown, o mês; Home e End, a segunda e o domingo da semana; Esc fecha só o calendário. Hoje é marcado (`aria-current="date"`), o escolhido tem `aria-selected`. Botões "Limpar" e "Hoje". Sem `<input type=date>`: o valor é sempre `AAAA-MM-DD` |
| `ProvedorAvisos`, `useAvisos` | `toast.tsx` | `avisar(texto, tipo?, { acao?: { rotulo, aoClicar } }?)` com `sucesso`, `erro` ou `neutro` | Avisos no canto inferior direito, até 4, por 4 segundos (7 s quando têm **ação**, como "Desfazer"; só o aviso com botão fica exposto ao leitor de tela e ao Tab, os demais são `aria-hidden` porque a região viva já anuncia), num `popover` manual (fica acima dos diálogos modais). Uma região `sr-only` `role="status"` `aria-live="polite"` anuncia o texto. Sem o provedor, `avisar` não faz nada |
| `Esqueleto`, `Carregando`, `EsqueletoTexto` | `esqueleto.tsx` | — | Bloco que pulsa por classe (`esqueleto`), `aria-hidden`. `Carregando` envolve com `role="status"`, `aria-busy="true"` e "Carregando…" em `sr-only`. Substitui o texto "Carregando…" solto |
| `ProvedorShell`, `useRegistrarComandos`, `useTrecho` | `comandos.tsx` | `Comando` (`id`, `rotulo`, `grupo`, `palavras?`, `atalho?`, `icone?`, `executar`) | Contexto do shell: cada tela registra seus comandos por chave e o trecho da trilha. A lista passada precisa ser estável (`useMemo`), senão registra de novo a cada desenho. `Ctrl+K` e `Cmd+K` alternam a paleta |
| `CommandButton` | `command-button.tsx` | `rotulo?`, `placeholder?`, `bounce?`, `className?` | Gatilho de busca e comandos na barra superior (#46, ADR 0014): `<kbd>` reativos (`Ctrl`/`⌘` + `K`) que acendem fisicamente via `e.code` + `useMotionValue`/`useSpring` sem re-render por frame; ao clicar, a pílula expande em mola (`layout` + `openSpring`) para um combobox inline ligado aos comandos reais do `useShell()`, com setas ↑/↓, Enter para executar e fechamento em Esc, clique fora ou blur vazio. Respeita `useReducedMotion()` e 100% dos tokens Base30 |
| `BarraSegmentada` | `barra-segmentada.tsx` | `valor`, `max`, `segmentos?`, `tom?` (`estagio`, `sucesso`, `atencao`, `perigo`), `compacta?`, `rotulo?` | Barra de progresso segmentada em blocos discretos com mola amortecida (inspiração Apple/Linear, 100% tokens Base30). Usada nos Checklists nomeados (`ChecklistCard`) e no Pulso/WIP (`MinhaFila`), acompanhada de `<progress>` nativo para leitores de tela |
| `PaletaComandos` | `paleta-comandos.tsx` | — | `<dialog>` nativo com busca (`role="combobox"`) e lista agrupada. A busca exige todas as palavras, sem acento. Setas, Home, End e Enter; Esc fecha; clicar executa. Desde o #40: grupos em ordem fixa (**Ações, Ir para, Áreas**, Visão, Tela e, por último, **Cards**), cada comando com ícone de 16 px (o do comando ou o do grupo). "Ir para" tem só 4 destinos (Quadro, Tabela, Cronograma, Minha fila; sumiram "Mostrar como…" e "Ir para Quem sou eu"). **Cards só aparecem com 2 ou mais caracteres digitados, no máximo 8**. Também: Novo card, alternar tema, Perfil e Temas |
| `Abas` e `PainelDeAba` | `abas.tsx` | `Abas`: `rotulo`, `itens` (`id`, `rotulo`, `naoSalvo?`), `ativa`, `aoMudar`, `base`; `PainelDeAba`: `base`, `id`, `ativa` | Primitivo do #40, usado pelo Perfil e pelo sininho. `role="tablist"` com `role="tab"`, `aria-selected`, `aria-controls` e **tabindex móvel** (só a aba ativa entra no Tab). Setas, Home e End movem a seleção **e** o foco. Os painéis ficam sempre montados, com `hidden` nos inativos (rascunho preservado). `naoSalvo` põe um ponto com texto `sr-only`. Ids `${base}-aba-${id}` e `${base}-painel-${id}` **#43:** a `tablist` e a barra de visões do Flow30 usam o utilitário `trilho-abas` (`overflow-x: auto; overflow-y: hidden`, linha de base por `box-shadow` interno): rolam só na horizontal, sem barra vertical, e o indicador ativo cobre a linha (`bottom: 0`). |
| `Interruptor` | `interruptor.tsx` | `children`, `rotuloClasse`, mais as props de `<input>` | `<label>` com `<input type="checkbox" role="switch">` nativo e `appearance:none` (classe `interruptor`): trilho de 2rem × 1,25rem com canto de 8px, polegar de 4px que desliza 150 ms; ligado em `--primaria`, desligado em `--trilho` com `--borda-campo` (borda de 3:1 ou mais). Foco com `--foco`; sem movimento com `prefers-reduced-motion`. Usado em "Mostrar encerrados" (Tabela e Cronograma), no Perfil e na matriz de avisos |
| `CabecalhoFlow` | `mesa/CabecalhoFlow.tsx` | `visao` (`quadro`, `tabela`, `cronograma` ou `fila`), `titulo`, `acoes?`, `kpis?` | Cabeçalho do Flow30: H1 (nome da área, ou "Minha fila" na fila, que é transversal às áreas), `<nav aria-label="Visões">` com 4 links `#/mesa`, `#/tabela`, `#/cronograma`, `#/fila` (a atual leva `aria-current="page"` e o filete `aba-visao`, de 2px em `--acento`, que cresce da esquerda em 150 ms) e a faixa de KPIs só no Quadro e na Tabela. No celular as abas rolam na horizontal, com alvos de 40 px |
| `KpisArea` | `mesa/KpisArea.tsx` | `cliente`, `areaId` | Faixa `aria-label="Indicadores da área"`: Em aberto, Atrasados, Em atenção e Em andamento. Quatro chamadas ao `resumo` **sem filtro**, com `AbortController` (trocar de área cancela as pendentes; o cliente HTTP aceita `signal`). Cada número é botão que aplica o filtro correspondente ("Em aberto" limpa os filtros) |
| `MenuMover` | `mesa/MenuMover.tsx` | `card`, `destinos`, `aoMover` | Menu "Mover para…" do cartão (e atalho `M`): alternativa por teclado e toque ao arrastar, com as mesmas transições válidas e a mesma função `moverPara` do arrastar e soltar |

## O que ainda não entra

- **Tooltip e Dropdown** (Radix ou outra): entram só quando uma tela precisar, cada um validado no navegador contra a
  CSP. Combobox, DatePicker, gaveta, avisos e paleta de comandos já existem, próprios, sem dependência, só com classes.
  Primitivas posicionadas mexem em `element.style` pelo CSSOM, que a CSP permite, mas algumas dependências (trava de
  rolagem do Dialog, por exemplo) injetam um `<style>` na página, que a `style-src 'self'` bloqueia. A regra é a mesma
  para todas: nada de `'unsafe-inline'`; se a primitiva exigir, ela não entra.
- Biblioteca de arrastar e soltar (dnd-kit, react-beautiful-dnd e afins): elas posicionam o item arrastado com
  `style=` inline, que a CSP bloqueia. O quadro usa o arrastar e soltar **nativo do HTML5**, só com classes.

## Padrões das telas do Flow30

- **Rodada #40 (Impeccable Polish), o que mudou nos padrões abaixo:** as visões vivem nas abas do `CabecalhoFlow`
  (a sidebar perdeu "Visões"); o cartão tem **no máximo 3 sinais coloridos** (`data-sinal`: prazo e SLA viram um sinal só,
  `sinalDePrazo`) e altura média de até 110px; a coluna do quadro tem 17rem no mínimo, com *snap*, índice de colunas e
  Encerrados recolhido por padrão; a Tabela tem cabeçalho `sticky`, status com ponto de estágio, etiquetas sob o título, prazo
  numa célula só (data mais relativo) e o `Interruptor` "Mostrar encerrados"; a Minha fila agrupa em Atrasados, Atenção,
  Com prazo e Sem prazo, com o **Pulso** (atrasados, WIP x/3 e parados há 7 dias) e o filtro "Atividade"; o Cronograma tem
  uma barra só (com "Opções" em tela estreita), chips com ícone do tipo, fim de semana e hoje marcados e a gaveta "Sem
  prazo" aberta ao lado a partir de 1280px (**#45:** seletor rápido de Mês/Ano no botão do período com grade 3×4 de meses, `<select>` e setas de ano, fechamento por `Esc` devolvendo foco e zero overflow em 375px); o detalhe do card destaca **um botão primário com o próximo passo** e guarda as
  demais mudanças de status em "Outras mudanças de status"; item de checklist se edita (lápis ou `F2`); o sininho agrupa
  em Hoje, Ontem e Anteriores; "Gerenciar etiquetas" lista primeiro, abre "Nova etiqueta" sob demanda e escolhe a cor numa
  grade 4×2 (sobretítulo "Flow30 · área"). Os filtros ficam guardados **na memória** ao trocar de visão, nunca no navegador.
- **Quadro:** uma barra compacta `role="search"` numa faixa só: busca no título (espera de 300 ms), o botão "Filtrar"
  (com o contador de filtros ativos) e "Limpar" quando há filtro; à direita, o total e "Novo card". Dentro do shell, as
  **áreas, as visões (Quadro | Tabela | Cronograma) e as etiquetas moram no menu lateral**: a barra não repete nenhuma delas (o `Quadro`
  recebe `areas`, `areaId`, `modo` e `gerindo` por props). Só no celular, com o menu fechado, o seletor compacto de área
  aparece na barra. Fora do shell (nos testes), o `Quadro` carrega as áreas e mostra o seletor e o alternador "Quadro |
  Tabela" (dois botões `aria-pressed` num grupo "Visão") como antes. Prioridade, responsável, etiquetas e prazo ficam no painel do "Filtrar", nunca na barra. Abaixo, o `--canvas` com 6 colunas em `--trilho`: filete de 2px e ponto na cor do estágio, contador em pílula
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
- **Detalhe do card:** `Dialog` `variante="gaveta"` (painel à direita) em duas colunas (empilhadas no celular). Responsável é `Combobox` e prazo interno é `DatePicker`. Principal: título como cabeçalho
  editável limpo (borda só no hover e no foco, rótulo `sr-only`), descrição, checklist e o histórico como linha do
  tempo (avatar de quem fez, linha vertical, data em `tabular-nums`). Lateral num painel `--trilho`: acompanhar (`SeguirCard`), acesso por convite (`ConvitesCard`, só para quem escreve na área), status e botões
  de mudança, prazos e as propriedades. "Salvar alterações" fica no `rodape` do `Dialog`, fora da área que rola.
  O motivo da mudança fica recolhido ("Adicionar motivo"); cancelar e confirmar exceção de WIP pedem o motivo.
- **SLA (`SeloSla`, `PrazosCard`):** a situação vem pronta do banco (regras em
  [calendario-e-sla.md](../dados/calendario-e-sla.md)). O selo do cartão e da Minha fila só aparece em atenção
  (amarelo com texto azul), estourado (`--perigo-suave`) ou pausado (neutro, ícone de pausa); no prazo não desenha
  nada. Rótulo curto ("1ª ação · Estourado", "SLA · Atenção") e a frase completa no `title` e em `sr-only`. O bloco
  "Prazos" do detalhe mostra os dois relógios, os dias de pausa, o resultado e o prazo externo; o link da base legal
  passa por `urlSegura()` (só `https`) e abre com `target="_blank" rel="noopener noreferrer"`.
- **Novo card:** campo "Tipo" (`<select>` nativo, "Sem tipo (sem SLA)" por padrão) com a dica do SLA do tipo. O "Esforço"
  (`P · Rápido`, `M · Moderado`, `G · Complexo`) **saiu da interface e da API no #42**: a coluna `tamanho` fica no banco,
  deprecada, só para as views do GIP. Em **"Todas as áreas"** o diálogo abre com o campo obrigatório "Área" (`<select>`
  nativo, só as áreas em que a pessoa escreve; o erro "Escolha a área do card." aparece junto do campo e leva o foco), e a
  lista de responsáveis e os tipos passam a ser os da área escolhida.
- **"Todas as áreas" (#42):** valor `"todas"` do `areaId` do `Quadro` (prop `podeVerTodas`, vinda do `/me`: `chefia` ou
  `deputado`). Entra como primeiro item da lista de áreas da sidebar e como primeira opção do `Combobox` de área (celular).
  Quem monta a tela passa o mapa id → nome pelo contexto `RotulosDeArea` (`mesa/rotulo-area.tsx`); só com o contexto
  presente o `ItemCard` mostra o micro-rótulo `data-area-do-card` (caixa alta, 11px, `text-texto-fraco`, antes do título), a
  `Tabela` ganha a coluna "Área", e o chip, o painel do dia e a gaveta "Sem prazo" do Cronograma levam o nome da área (no chip
  estreito, só no `aria-label` e no `title`). Fora do modo o contexto é `null` e nada muda. `podeMover`, `destinos` e a exceção de
  WIP leem a área do PRÓPRIO card (`areaDoCard`), nunca a da tela.
- **Seletor de área (Quadro):** é um `Combobox` ("Buscar área…"). o micro-rótulo "Flow30 · área" em cima e o controle com a mesma altura (`h-9`) e o mesmo
  corpo (`text-sm`) dos outros controles da barra, em `font-semibold`. Com uma área só, o nome no mesmo alinhamento.
- **Contadores do cartão:** comentários, links e anexos (ícone de clipe, `title="Anexos"`) como ícone + número em
  `text-texto-fraco`, sem pílula, só quando há algum; o número tem o rótulo em `sr-only` ("3 comentários").
- **Anexos (`AnexosCard`, detalhe; ADR 0006):** lista com miniatura de 48 px (a de 96 px do servidor, para telas
  densas), nome, tipo, tamanho, dimensões e data em `tabular-nums`. Enviar por "Enviar arquivo" (seletor nativo
  escondido, vários arquivos), **arrastar e soltar** (a seção inteira aceita; borda tracejada em `--foco` enquanto o
  arquivo está por cima) e **`Ctrl+V`** (só intercepta quando a área de transferência traz arquivo; texto colado num
  campo continua sendo texto). Os envios do mesmo lote vão **um por vez** e param no primeiro erro que se repetiria
  (limite, antivírus, storage, sessão); o esqueleto mostra "Enviando…" com `role="status"`. Clicar numa miniatura abre
  o **visualizador** (`Dialog` nativo, foco preso, Esc fecha e devolve o foco; setas e "Anterior" e "Próxima"
  percorrem as imagens do card). A imagem é `<img src="/mesa/...">` do próprio BFF: **nada de `blob:`, `data:`,
  `createObjectURL` nem endereço de storage** (CSP `img-src 'self'`; regra do Semgrep
  `gabinete-web-sem-blob-nem-data-url`). PDF não abre dentro do site: só "Baixar" (link `attachment`). Remover pede
  confirmação na linha ("Remover?"), só para quem escreve na área. A dica muda: card interno lembra "Documento de
  cidadão só em card Restrito"; card restrito avisa que cada abertura do original fica registrada. Erros em frase
  curta e sem repetir o nome do arquivo. Todos os controles ficam dentro do formulário do card sem enviá-lo, e o
  rascunho do card nunca é perdido.
- **Links (`LinksCard`, detalhe):** título com o domínio ao lado (a pessoa vê para onde vai), `target="_blank"` e
  `rel="noopener noreferrer"`. A URL passa por `urlSegura()` (só https, sem credenciais) antes de virar `<a>`. Incluir e
  remover (botão com `aria-label` "Remover link: …") só para quem escreve na área; Enter inclui sem enviar o
  formulário do card.
- **Comentários (`ComentariosCard`, detalhe):** lista do mais antigo ao mais novo, com avatar, nome e data; `Textarea`
  com rótulo em `sr-only`, envio pelo botão "Comentar" ou por Ctrl+Enter (Enter sozinho quebra a linha). Comenta quem vê
  o card, também encerrado. Comentar e mexer em link não recarregam o card: o rascunho do formulário fica intacto.
- **Acesso por convite (`ConvitesCard`, detalhe; PR #44, ADR 0013):** seção na coluna lateral visível **apenas para quem
  escreve na área do card** (convidados, áreas compartilhadas e demais leitores não veem a lista nem chamam `/convites`).
  Em card `interno`, lista os convidados ativos (`Avatar`, nome, `@handle` em `font-mono` e áreas) com botão "Revogar
  acesso de {nome}" e um combobox ARIA 1.2 ("Dar acesso a @handle ou nome", `aria-activedescendant`, setas e Enter sem
  submeter o `#form-card`, `Esc` fechando só a lista sem fechar o `<dialog>`) acompanhado do botão secundário "Dar
  acesso" (teto de 20 convites por card). Em card `restrito`, mostra bloqueio explicativo com ícone `Lock` informando que
  cards restritos não aceitam convites entre áreas e que convites anteriores ficam suspensos, sem consultar a API. Menção
  (`@handle`) em comentário nunca concede acesso.
- **Checklists nomeados (`ChecklistCard`, ADR 0011):** vários por card (até 10, 50 itens cada e 200 por card), cada um com
  título (`h4`), `<progress>` e itens. Cada item é uma caixa nativa com `<label>`; marcar, adicionar (Enter ou botão) e
  remover (botão com `aria-label` "Remover item: …") gravam na hora e **não mexem na versão do card** (duas pessoas no
  mesmo checklist não se batem). Por checklist: subir e descer (`aria-label` "Subir checklist: …"), renomear e remover; a
  remoção pede **confirmação em linha** ("Remover este checklist e os N itens dele? Não dá para desfazer."), nunca um
  `<dialog>` dentro da gaveta. "Novo checklist (ex.: Documentos)" fica no fim. Quem só lê vê as caixas desligadas; card
  encerrado continua editável por quem escreve na área. O progresso é um `<progress>` **nativo** (o leitor de tela anuncia
  o valor) estilizado só por CSS (utilitário `progresso`, com `::-webkit-progress-value` e `::-moz-progress-bar`; verde
  com `completo`), com o percentual ao lado; zero `style=`. Item marcado fica riscado e esmaecido. "Ocultar itens
  marcados" é um botão `aria-pressed`. Erro do servidor em `role="alert"`. **#45:** checkbox com mola tátil (`caixa-marca`) e tachado animado da esquerda para a direita em CSS puro (`checklist-texto`, `data-feito="true"`, zero `style=`, compatível com quebra de linha), com barra `<progress>` em transição amortecida.
- **Fotos da equipe (`FotosDaEquipe`, só chefia):** seção do `PainelPerfil` que lista as pessoas ativas com foto, menos a
  própria. "Remover foto de {nome}" abre, **em linha**, um `Select` com o motivo (lista fechada, obrigatório) e os botões
  "Confirmar remoção" e "Cancelar"; ao confirmar, aviso "Foto removida". Quem não é chefia não vê a seção.
- **Minha fila:** lista operacional transversal às áreas (cards abertos sob responsabilidade da pessoa e cards `interno`
  de outras áreas em que ela foi convidada), uma linha por card (a linha inteira é um botão que abre o detalhe): título,
  área (ou selo discreto `Convidado · {Área}` em `data-convidado-area` nos cards recebidos por convite), status,
  prioridade em cor, alerta de prazo e checklist. Cards convidados cujo responsável é outra pessoa não inflam o indicador
  pessoal `WIP x/3` do Pulso. No celular, prazo e checklist descem para uma segunda linha.
- **Filtros (`FiltrosMesa`):** popover próprio no padrão *disclosure* do `MenuConta`: botão "Filtrar" com
  `aria-expanded` e `aria-controls`, contador em pílula e "N filtros ativos" em `sr-only`; Esc fecha e devolve o foco;
  clique fora fecha; posição só por classes. Painel `role="group"` com controles nativos: responsável (`Combobox`:
  Todos, Meus cards, Sem responsável ou uma pessoa da área), prioridade (caixas, várias), etiquetas (caixas, vale
  **qualquer uma**; as desativadas no fim, marcadas "desativada") e "Prazo e SLA" (Atrasado, Atenção, Sem prazo,
  calculados no banco) e "Atividade" (grupo de rádios: Qualquer, Com atividade nas últimas 24 horas ou 7 dias, Parados há
  mais de 7, 14 ou 30 dias; `parado_*` não conta card encerrado). Rodapé: "Limpar estes filtros" e, fora do shell e para quem gere etiquetas, "Gerenciar etiquetas" (dentro do shell, o item Etiquetas do menu lateral). Os filtros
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
  Nome repetido (sem diferença de maiúscula e acento composto) mostra o erro no próprio campo. **#45:** faixa de resumo (ativas/desativadas), pré-visualização ao vivo do pill (`EtiquetaPilula`) e contador `N/40` no formulário, listas agrupadas com contadores por escopo, vibração discreta (`erro-vibra`) em erro de validação e aviso Toast em criação/desativação/reativação.
- **Tabela (`Tabela`):** a mesma área e os mesmos filtros do quadro, por `GET /mesa/cards`, na ordem do servidor e
  com "Carregar mais" pelo cursor (50 por vez). Encerrados ficam fora até marcar "Mostrar encerrados". Colunas: título,
  status, prioridade, responsável, prazo e SLA (a situação em pílula), etiquetas, checklist, **última atividade** e esforço
  (este só em tela larga). `<caption>` em `sr-only`; cabeçalhos com `scope="col"`. A linha inteira abre o detalhe e, para o teclado, o
  título é um botão. Só o contêiner da tabela rola na horizontal, nunca a página.
- **Cronograma (`Cronograma`, `agenda.ts`; PR #39, ADR 0012):** terceiro modo do `Quadro`, rota `#/cronograma` (item "Cronograma" no
  menu lateral e comandos na paleta), com a mesma área e os mesmos filtros, por `GET /mesa/calendario`. Barra própria:
  Anterior, Hoje, Próximo, o título do período (`aria-live`), **Mês | Semana** (`aria-pressed`), "Mostrar SLA" e "Mostrar
  encerrados". Legenda com ícone e texto. Três tipos de prazo, sempre com **rótulo escrito + ícone + borda** (a cor nunca é
  o único sinal): Externo (`Landmark`, filete de 4px em `--marca-azul`), Interno (`CalendarClock`, chip plano) e SLA (`Timer`,
  borda tracejada); atrasado e atenção usam os pares de cor de `CLASSE_SITUACAO_PRAZO` e `CLASSE_SITUACAO_SLA`. O amarelo
  não marca "hoje": é o texto "Hoje" com borda e peso. Feriado e ponto facultativo são texto na célula (fundo `--cartao`).
  - **Grade larga (≥ 48 rem):** `role="grid"` de 7 colunas (segunda a domingo). Um botão por dia com tabindex móvel
    (`data-dia`); setas ±1 e ±7, Home e End, PageUp e PageDown (mês ou semana); clique ou Enter abre o **painel do dia**
    (região na página, não `<dialog>`; mostra feriado com a fonte e todos os prazos), Esc fecha e devolve o foco ao dia. No
    mês, até 3 chips por dia e "+N mais"; na semana, todos. Os chips só atendem o mouse (`tabindex=-1`): o teclado entra
    pelo painel.
  - **Tela estreita (375 px):** a mesma estrutura vira **agenda por dia** (só os dias com prazo, feriado ou hoje, com o dia da
    semana escrito); todos os chips ficam visíveis e no Tab, e não há painel do dia.
  - **Gaveta "Sem prazo (N)":** botão com `aria-expanded`; ao abrir, lista paginada ("Carregar mais") dos abertos sem prazo
    interno nem externo.
  - **Avisos:** `Alert` quando a janela vem truncada (500 cards: refinar os filtros ou usar Semana) e quando o calendário
    oficial não cobre o período.
  - Clicar num chip abre o detalhe **em memória** (sem trocar de rota). Estado (escala, dia em foco, chaves) só em memória.
  - Chave de cada chip: `${card.id}-${tipo}`. Tudo por classe: zero `style=`.
- **Texto padrão:** card sem responsável é sempre "Sem responsável".
- **Transição Quadro, Tabela e Cronograma:** `comTransicao()` (`lib/transicao.ts`) usa a View Transitions API (`flushSync` dentro de
  `document.startViewTransition`) e cai para a troca direta, sem erro, quando a API não existe ou o movimento é
  reduzido.
- **Avisos:** mover card ("Card movido para X"), concluir, criar, salvar e comentar mostram um aviso curto; o erro
  continua no `Alert` dentro do diálogo.
- **Entrada (`Tela`):** painel editorial dividido, com o bloco azul-marinho (marca, malha geométrica em CSS e a lista
  numerada dos módulos) e o cartão de acesso branco com filete de 4px em ouro. Com sessão, a mesma `Tela` mostra "Quem
  sou eu".
- **Acabamento e movimento:** `surge-popover` nos painéis, `caixa-marca` nas caixas de seleção, scrollbars finas de 6px
  e o card tátil estão em [REFERENCIAS-COMPONENTES.md](REFERENCIAS-COMPONENTES.md).

## Fintech (PR #50)

- `Shell` (histórico, substituído no PR #57): tinha dois modos (`central` sem sidebar e rail dos módulos). Hoje é uma sidebar única em todas as telas; ver a linha `Shell` da tabela de primitivas.
- `MarcaFlow30`, `MarcaDisk30` e `MarcaBase30` em `marca-base30.tsx`.
- `micro-graficos.tsx`: SVG puro (anel, pílulas da semana), sem `style=`.
- `Sininho`: botão "Som de aviso" (`aria-pressed`) que grava em `PATCH /perfil/preferencias/som`.

## Território e Canais (Disk30)

Três peças novas, todas sem dependência nova e sem `style=`: o mapa em SVG puro e local, o ranking em barras e o painel de
canais. Rota `#/territorio` (só para quem tem acesso ao Disk30: pílula "Território" na navbar da Central, item "Território" no
rail do Disk30 ao lado de "Fila" e comando "Ir para o Território (mapa do RJ)" no `Ctrl+K`).

| Componente | Arquivo | Contrato de teclado e leitor de tela |
| --- | --- | --- |
| `MapaRJ` | `territorio/MapaRJ.tsx` | SVG `role="group"` com os 92 municípios (`<path role="button" aria-pressed aria-label="Niterói: 10 demandas">`), um só Tab entre eles (roving `tabindex`; setas andam para o vizinho mais próximo na direção), Enter ou Espaço seleciona e o mesmo gesto, ou Esc, limpa. As 8 regiões são botões em círculo numerado no centro da região (`aria-label="Região Metropolitana: 50 demandas"`, Enter ou Espaço) e na legenda (`<button aria-pressed>`). Bolhas em (`cx`, `cy`) com **área** proporcional ao total (`raioDaBolha`, piso de 4) e miolo de 0,35 a 0,85 de opacidade; ficam `aria-hidden` e sem ponteiro (o município é o alvo). Tooltip em SVG (nome + contagem) no foco e no ponteiro. Movimento reduzido desliga a entrada das bolhas e a transição do esmaecimento |
| `HorizontalRankBars` | `territorio/HorizontalRankBars.tsx` | `<ol>` de `<button aria-pressed aria-label="Rio de Janeiro: 40 demandas">`; a barra é um `<svg viewBox="0 0 100 8">` esticado, `aria-hidden`, com largura proporcional ao maior total (piso de 2). Tab, Enter e Espaço nativos |
| `BarraFiltrosTerritorio` | `territorio/FiltrosTerritorio.tsx` | Período em `SegmentedControl` (Todos, 7d, 30d, 90d) e status e canal em grupos de pílulas (`role="group"`, `aria-pressed`; o marcado clica de novo e volta a "Todos"). Só valores de baixa cardinalidade |
| `TerritorioTela` | `territorio/TerritorioTela.tsx` | KPIs (o primeiro é o Card Escuro Invertido), mapa, lista de protocolos do território (links `#/disk/protocolo/<uuid>`, sem nome nem contato do cidadão), dois rankings. Estados de carregando (`role="status"`), vazio e erro (`role="alert"` com "Tentar de novo") |
| `PainelCanais` | `atende/PainelCanais.tsx` | Aba "Canais" ao lado de "Fila" (`SegmentedControl`). Um cartão por canal (`<li data-canal>`) com `Badge` "Ativo" ou "Aguardando configuração", três contadores em `<dl>`, última entrada em data relativa (`tempoRelativo`) e as últimas entradas com o protocolo como link. "Testar entrada" (`aria-label="Testar entrada E-mail"`) só aparece com `ambiente_dev`; a mensagem de falha é curta (404, 403, 429, 503) e nunca ecoa o corpo |

**Palco azul-marinho (PR #57):** o SVG vive num canvas escuro (`[data-palco]`, `--palco-fundo`) igual nos dois modos, com os
contornos do IBGE em linhas finas. Sem hachura nem trama: os três modos usam só preenchimento sólido, por classe do
`estilo.css` (`data-nivel` de 0 a 4 → `--palco-n1` azul, `--palco-n2` azul-claro, `--palco-n3` azul-gelo, `--palco-n4` ouro nos
picos e na seleção), nunca por `style=` nem por `<style>`. **Regiões:** coroplético sólido suave pela intensidade da região
(o número, a legenda e o filtro clicável distinguem as 8; a cor nunca é a única informação). **Círculos:** bolhas azul-claro
com o ouro nos picos e a contagem escrita. **Hexágonos:** malha fina de micro-hexágonos (raio 17); célula sem demanda quase
some, a acesa ganha o nível e o número só nas mais quentes; o tooltip traz nome, contagem e região. Foco, passagem do
ponteiro e seleção são contornos em ouro por cima (`.mapa-realce`).

**Tokens novos** (nos três blocos do `estilo.css`: claro, escuro e escuro do sistema; as paletas não os sobrescrevem):

| Token | Uso | Contraste conferido (`identidade.test.ts`, 4 paletas x 2 modos) |
| --- | --- | --- |
| `--palco-fundo`, `--palco-fundo-alto`, `--palco-base`, `--palco-contorno` | canvas, painel (tooltip, chip), silhueta e contorno do mapa | `--palco-n4` 3:1 sobre cada um |
| `--palco-n1` a `--palco-n4` | rampa luminosa (azul, azul-claro, gelo, ouro) | 3:1 sobre `--palco-fundo` |
| `--palco-texto`, `--palco-texto-fraco` | número, tooltip e escala | 4,5:1 sobre `--palco-fundo` e `--palco-fundo-alto` |
| `--mapa-barra` | barra do ranking | 3:1 sobre o cartão e o trilho |

O tooltip, o chip de contagem e o número da região usam os tokens `--palco-*`. Classes utilitárias: `mapa-municipio`, `mapa-amostra`, `mapa-realce`, `mapa-bolha`, `mapa-celula` e `mapa-botao-svg`.

**API usada** (cliente em `atende/api.ts`): `GET /atendimento/territorio` (filtros `status`, `canal`, `orgao_rj_id`, `dias`),
`GET /atendimento/demandas` com `municipio_ibge`, `regiao`, `orgao_rj_id` e `dias`, `GET /atendimento/canais` e
`POST /atendimento/canais/simular` (404 fora de dev). Nenhum filtro é dado pessoal e nada disso vai para a URL da página.

## Equipe viva e Redes (PR #56)

Rotas `#/equipe` (com `#/equipe/pessoa/<uuid>` e `#/equipe/mensagens[/<uuid>]`) e `#/redes`, pílulas "Equipe" e "Redes" na
navbar da Central e três comandos no `Ctrl+K` ("Ir para a Equipe", "Abrir mensagens da equipe" e "Ir para Redes"). Zero
dependência nova: todo gráfico é SVG puro em React, pintado só por classes de token (`fill-calor-*`, `fill-/stroke-/bg-serie-*`),
sem `style=`, sem `<style>` e sem hex no TSX. O tempo real da Onda 0 é um polling leve (a conversa aberta atualiza a cada
20 s, só com a aba visível); o som do aviso é o do Sininho (Web Audio), que já acende com a contagem.

**Tokens novos** (`estilo.css`, nos dois modos e na preferência do sistema; conferidos nas 4 paletas × 2 modos no
`identidade.test.ts`): rampa do heatmap `--calor-fraco`, `-medio`, `-forte` e `-maximo` (a mais forte passa 3:1 no cartão e no
trilho; as outras são gradação e o número vai escrito) e uma cor por rede, `--serie-instagram`, `-tiktok`, `-youtube` e `-x`
(3:1 no cartão e no trilho). A cor nunca é a única informação: cada célula tem `<title>` com o número, cada rede tem nome e
ponto, e a variação tem ícone e texto.

| Componente | Arquivo | Contrato de teclado e leitor de tela |
| --- | --- | --- |
| `MapaDeCalor` | `components/ui/mapa-de-calor.tsx` | `<figure>` com `<svg role="img" aria-label="… : N ações">` de 7 dias (segunda a domingo) × 12 faixas de 2 h; 5 níveis (0 = `fill-trilho`) proporcionais ao maior valor; `<title>` em cada célula ("Segunda, 08h-10h: 6 ações"); tabela só para leitor de tela com o total por dia. `compacto` tira eixos e legenda (Central). Não é interativo |
| `Sparkline` | `components/ui/sparkline.tsx` | `<svg role="img" aria-label>` com linha e área (tom por rede ou `invertido` sobre o Card Escuro). Menos de 2 pontos desenha só a linha de base: nunca inventa valor. Não é interativo |
| `FaixaDeRotina` | `hub/FaixaDeRotina.tsx` | Lista `<ol>` de 7 dias ao redor de hoje (`aria-current="date"` no de hoje, prazos da fila só de hoje em diante) e a frase "Você tem [N prazos hoje] [M em andamento] e [K avisos]" com pílulas `etiqueta-vermelho`, `-azul` e `-amarelo` (texto e fundo AA). Traço (`—`) enquanto carrega |
| `PulsoDaEquipe` | `hub/PulsoDaEquipe.tsx` | Cartão da Central: quem esteve ativo hoje (links `#/equipe/pessoa/<id>`, "Online agora" ou "Último acesso 08:15"), mini-barra de 7 dias, `MapaDeCalor` compacto e dois links: "Abrir o chat interno" e "Ver toda a equipe" |
| `CartaoRedes` | `hub/CartaoRedes.tsx` | Cartão "Redes do mandato" na grade direita da Central: impressões de 30 dias (valor exato no `title`), variação com ícone e texto, `Sparkline` e as 4 redes; link "Abrir o cockpit de redes". Sem métrica registrada diz isso |
| `EquipeTela` | `equipe/EquipeTela.tsx` | `Abas` "Pessoas & atividade" e "Mensagens" (setas, Home e End); o endereço guia a aba, e `#/equipe/pessoa/<id>` abre a gaveta de perfil |
| `PessoasAtividade` | `equipe/PessoasAtividade.tsx` | Diretório em lista de links (Tab e Enter nativos): avatar, nome, `@handle`, presença **escrita** (o ponto só reforça), áreas, entregas da semana e `PilulasDaSemana`; ao lado, o `MapaDeCalor` do gabinete de 28 dias |
| `PerfilPessoa` | `equipe/PerfilPessoa.tsx` | `Dialog` em gaveta (Esc fecha, foco volta a quem abriu): presença, papéis e áreas, totais de 28 dias, heatmap pessoal e linha do tempo. Card que o observador não vê aparece como "Atividade em demanda restrita" (`data-restrito`), sem título e sem link. "Enviar mensagem" leva à conversa (some no próprio perfil) |
| `Mensagens` | `equipe/Mensagens.tsx` | Menu de conversas (`<nav>`: Mural, recados por área, conversas diretas com não lidas e "Nova conversa"), fio de mensagens com `aria-live="polite"` e formulário com contador (1.000) e Ctrl+Enter. O texto é renderizado como texto, nunca HTML. Reações em pílula: `<button aria-pressed aria-label="Aplauso: 1 reação">`, ícone lucide e rótulo (sem emoji) |
| `RedesTela` | `redes/RedesTela.tsx` | Cabeçalho com período (`SegmentedControl` 7, 30 e 90 dias), filtro por rede e "+ Registrar métricas / post" (só com permissão); KPIs com o Card Escuro Invertido de Impressões, tabela comparativa com barra segmentada e sparkline por rede, ranking de publicações com filtro de formato e `RegistrarDialogo` |
| `KpisRedes` e `Variacao` | `redes/KpisRedes.tsx` | Não interativos. A direção da variação é ícone mais texto, com `sr-only` "alta", "queda" ou "estável"; números em `tabular-nums` e compactos em pt-BR, com o valor exato no `title` |
| `BarraDeParticipacao` e `TabelaRedes` | `redes/TabelaRedes.tsx` | Barra em SVG (`role="img"` com a participação por rede, segmentos nas cores `serie-*`). Tabela semântica (`th scope`), rolagem horizontal dentro do cartão, rodapé agregador; link de perfil só `https://`, em nova aba com `rel="noopener noreferrer"` |
| `RankingPublicacoes` | `redes/RankingPublicacoes.tsx` | `SegmentedControl` de formato (←/→/Home/End) e `<ol>` com barras SVG proporcionais às interações, número escrito e engajamento; "Ver mais" depois de 10 |
| `RegistrarDialogo` | `redes/RegistrarDialogo.tsx` | `<dialog>` modal (Esc fecha, foco volta a quem abriu), duas abas (Métricas do dia e Publicação), rótulo em todo campo, validação com mensagens em pt-BR, Enter envia |

**Mensagens no sininho:** os tipos `mensagem` (direta) e `mencao_mural` aparecem no `Sininho` com o nome de quem mandou e o
rótulo "Mensagem direta" ou "Mural da equipe" (nunca o texto); o link abre a conversa ou o mural. A notificação de mensagem
não tem card: `tarefa_id` e `tarefa_titulo` vêm nulos.

## Polimento geral (PR #57)

- **`Shell`** (histórico do PR #56; no PR #57 virou a sidebar única com `grupos`, `atalhos`, `perfil` e `titulo`): uma topbar para todas as telas (`produtos`, `navegacao`, `chat`, `sininho`, `conta`); o rail (`visoes`, `configuracoes`,
  `moduloDoRail`) só aparece quando há sub-visões. `AppSwitcher` ficou como componente avulso (o seletor de módulos do futuro).
- **`Selo30`** (em `marca-base30.tsx`): o "30" da logo (selo ouro no claro, ouro puro no escuro).
- **`ChatInterno`** (`equipe/`): lista compacta (mural, áreas, diretas, busca de pessoas) + conversa em bolhas; Enter envia,
  Shift+Enter quebra a linha; reações só no hover/foco da bolha (barra de 4 ícones: Ok, Aplauso, Foco, De olho) e como chips
  compactos; sons de envio e de recebimento (`notificacoes/som.ts`, só com o som ligado no banco). Dois layouts: `empilhado`
  (janela flutuante) e `lado-a-lado` (aba Equipe › Mensagens). **`ChatFlutuante`** + **`BotaoChat`**: janela não modal à direita,
  contador de não lidas no botão da topbar, Esc fecha.
- **`GestaoEquipe`** (`equipe/`, aba "Gestão", só chefia e deputado): lista ativos e inativos, adiciona membro, edita papel e áreas,
  ativa e desativa. Só o deputado concede papel global; ninguém altera o próprio papel nem se desativa; o gabinete nunca fica sem
  chefia ativa (o banco recusa, a tela traduz o código).
- **`MapaDeCalor`**: tooltip imediato no mouse e no foco ("Seg · 18h–20h · 5 ações"), um só ponto de Tab e setas entre as células;
  o modo completo tem tamanho natural (células de 20, rótulos de 11px em mono, teto de 420px).
- **`MapaRJ`**: barra de visualização (Regiões, Círculos, Hexágonos) e de zoom; contas em `territorio/vista.ts`.
- **Fila do Disk30**: CSS Grid de 7 colunas fixas no desktop (as mesmas no cabeçalho e nas linhas) e pilha abaixo de 1280px.

## Exportar, importar e entregar (PR #58)

- **`MenuExportar`** (`components/ui/menu-exportar.tsx`): disclosure com `aria-expanded` e `aria-controls`; cada item (CSV, Relatório PDF, Apresentação PPTX) é um `<a download>` na mesma origem, e Esc ou clique fora fecham e devolvem o foco. Usado em Redes e Território. Onde há um formato só (Flow30, Disk30, Equipe), o botão é um `ButtonLink` "Exportar CSV". Os endereços saem de `lib/exportar.ts` (uma função por módulo); texto livre (a busca) nunca entra na URL.
- **Disk30, checkbox "Incluir contato e endereço"**: nasce desmarcado; marcado, mostra o aviso de que o arquivo sai do sistema com dado pessoal e a URL passa a levar `incluir_contato=true`.
- **`ImportarInstagram`** (`redes/ImportarInstagram.tsx` + `redes/importar.ts`): diálogo em três passos (escolher o `.csv`, prévia com tipo, período, novas x atualizações, colunas lidas e ignoradas, avisos e amostra, confirmar) mais a lista das últimas importações. A prévia não grava. Quando a API pede (`precisa_seguidores_total`), aparece o campo "Total de seguidores no último dia do arquivo". Só monta quando aberto e só aparece para quem escreve em Redes.
- **Cartão de entrega** (aba Resposta do protocolo): com a resposta aprovada, "Copiar resposta aprovada" (rótulo vira "Copiado!") e "Registrar entrega ao cidadão" (grupo de botões com `aria-pressed` para WhatsApp, E-mail, Telefone e Presencial, mais "Confirmar entrega"); depois do registro, o selo "Entregue via ... em DD/MM HH:MM" (fuso de São Paulo) e o controle some.


## CRM30, Cargos e Organograma (PR #59)

- **`CrmTela`** (`crm/`, `#/crm`, módulo `03 CRM30`, logo abaixo do Disk30 na seção Operação, no `Ctrl+K` e na Central): `SegmentedControl` com as visões `Todos` e `Segmentos`; busca única (nome, telefone ou e-mail) que **só sai ao confirmar** (Enter ou "Buscar", nunca a cada tecla); 4 KPIs (base total e novos em 30 dias, com retorno entregue, taxa de recorrência e, por último, o **card escuro invertido** com os protocolos vinculados, tokens `cartao-invertido`); pílulas `Todos`, `Recorrentes`, `Ativo`, `Aguardando retorno`, `Lideranças` e `Arquivado` (cada uma liga um segmento **ou** uma situação); seletor de ordem; tabela em CSS Grid de 6 colunas fixas no desktop (as mesmas no cabeçalho e nas linhas) e pilha abaixo de 1280px; paginação `Anterior` / `Próxima`. A visão `Segmentos` é uma grade de 6 cartões (contagem real, iniciais de amostra e "Ver lista", que aplica o filtro na visão `Todos`; um segmento sem pílula própria vira um filtro removível).
- **`Exportar CSV` do CRM30**: link `download` na mesma origem (`urlExportarCrm`); o checkbox "Incluir contato" nasce **desmarcado** (`incluir_contato=false`), o texto da busca nunca entra na URL e o aviso diz que a leitura é auditada.
- **`DossieCidadao`** (gaveta): contato (mascarado como a API devolve, com a nota do ADR 0005), categoria e situação editáveis, **etiquetas editáveis** (adicionar e remover mandam a lista completa de nomes; `datalist` com as etiquetas já usadas), linha do tempo dos protocolos do Disk30 (cada um é um link `#/disk/protocolo/<id>`), cards do Flow30 visíveis para a sessão (link `#/mesa/card/<id>`; o servidor nunca manda card restrito) e o botão "Novo protocolo para este cidadão". O dossiê tem endereço próprio, `#/crm/pessoa/<uuid>`: só o id vai à URL.
- **`NovoContato`**: cadastro em diálogo; duplicidade (409) mostra "Já existe na base" e o botão "Abrir o dossiê" de quem já está lá.
- **Reuso no Disk30** (`NovoProtocolo`): ao digitar nome, telefone ou e-mail (3 caracteres ou mais, depois de 350 ms de pausa) o formulário pergunta ao CRM30 e mostra "Cidadão já na base — reutilizar dados?". Escolher uma sugestão preenche contato, município e bairro, deixa os campos só de leitura, mostra o selo "Vinculado ao CRM30 · N protocolos anteriores" (com "Desvincular", que limpa os campos) e envia **só o `pessoa_id`** (nunca o contato, que pode estar mascarado). `DetalheProtocolo` ganha "Abrir o dossiê 360°" quando o protocolo tem `pessoa_id`.
- **Aba `Organograma`** (`equipe/Organograma.tsx`): organograma **de cima para baixo** montado de `gestor_id` (`montarArvore`: gestor que não existe, gestor igual à própria pessoa e ciclo viram "sem gestor"; todo `chefia` N1 fica direto sob o Deputado; quem está solto vai para "Sem gestor definido"). O Deputado fica no topo, centralizado, e **irmãos ficam na mesma linha** (as duas Chefias de Gabinete lado a lado, cada uma com o seu ramo de subordinados abaixo; a lista delas leva `data-organograma="co-chefia"`). Os **conectores são só CSS**: borda de pseudo-elemento (`before:`/`after:` do Tailwind) por posição do filho (`LIGACAO`: único, primeiro, meio, último) mais a "perna" que sai do pai, sem SVG, sem `<style>` e sem medir nada em JavaScript, em `border-borda-campo`. O palco é uma região com `overflow-x-auto`, foco por teclado e `w-max` na árvore: em 375px ela **rola para os lados** (começa centrada no Deputado) em vez de empilhar e quebrar as linhas. Cartões de largura fixa (`w-64` Compacto, `w-72` Detalhado) com nome, cargo funcional, **as áreas** (`data-areas-do-no`), ponto de presença e selo do nível; o Detalhado soma `@handle` e o nome do nível. Filtro por área (mantém a cadeia de gestores; quem está só de passagem ganha borda tracejada, sem perder contraste); cada cartão é um `<button>` que abre a gaveta de Perfil (heatmap e "Enviar mensagem") sem sair da aba.
- **Aba `Cargos`** (`equipe/Cargos.tsx`): 4 KPIs, um cartão por nível (`N1` a `N4`, depois os perfis especiais Auditoria e Admin de identidade) com descrição, escopo de visualização, pessoas no cargo e chips por módulo com **três barras** (`BarrasDeAcesso`: só vê = 1, cria e edita = 2, aprova e gere = 3; o texto vai em `sr-only` e a legenda fica acima). A matriz vem da API; a tela só mostra.
- **Abas da Equipe**: `Pessoas & atividade` · `Organograma` · `Cargos` · `Mensagens` · `Gestão` (esta só para chefia e deputado); `#/equipe/organograma` e `#/equipe/cargos` são endereços próprios. **`GestaoEquipe`** ganha "Cargo funcional" e "Reporta a (gestor)" (só o que mudou vai na chamada; ciclo volta como erro da API e a tela explica).
- Sem biblioteca nova: o organograma e as barras são React + Tailwind + SVG; `crm/csp.test.ts` trava a CSP, a ausência de cor fixa e de biblioteca de diagrama e confere que toda cor de utilitário é token.

## Inteligência de Comunicação & Redes (PR #60)

`#/redes` ganhou **5 abas pílula** (`SegmentedControl`, ←/→/Home/End) e o selo "Última coleta automática" (ou "Nenhuma coleta
automática ainda"). Tudo vem do banco: sem coleta, cada aba mostra o estado vazio honesto, e o que a fonte não trouxe aparece
como "—" (nunca zero inventado). Zero dependência nova, zero `<style>`, zero hex, zero `popLayout`; `redes/csp.test.ts` varre os
fontes novos.

- **`RedesTela`** (`redes/RedesTela.tsx`): casca das abas. **Visão geral** é o cockpit do PR #56/#58 (inalterado); a pessoa só troca de seção, e o estado de cada aba é refeito ao voltar.
- **`AbaConcorrentes`**: período (7, 30, 90 dias ou todo o histórico), `+ Adicionar concorrente` (só quem escreve; nome, partido ou cargo, rede, @, link `https://` e notas, com validação em pt-BR), tabela comparativa do mandato e dos concorrentes (seguidores, variação, views, interações, publicações, último dado) e `BarrasDeSeguidores` em SVG com a largura proporcional ao maior valor informado.
- **`AbaVideos`**: busca nas transcrições (o trecho que casou chega com marcas `⟦ ⟧` e vira `<mark>` por `TrechoMarcado`, nunca HTML), filtros de rede, formato e ordem, origem (todos, mandato, concorrentes), cartões de padrões (melhor formato, duração dos 10 mais vistos, temas, cobertura dos dados e ganchos) e **gaveta** de detalhe (`Dialog variante="gaveta"`): gancho de abertura em destaque, transcrição, `Copiar transcrição` e, para quem escreve, edição do gancho, tema, formato e notas.
- **`AbaRadar`**: pílulas de categoria (`aria-pressed`), cartões com relevância, fonte (link só `https://`, `rel="noopener noreferrer"`), `Virar demanda no Flow30` (cria o card na Comunicação, uma vez por pauta, e passa a apontar para ele), `Copiar resumo para WhatsApp` (só copia o texto) e marcar em pauta, arquivar e reabrir.
- **`AbaIa`**: atalhos de pergunta, caixa de texto (3 a 500 caracteres), resposta em texto puro com o selo "Modo local (dados do banco)" ou "LLM conectado" (e "LLM indisponível: resposta local" quando o provedor cai) e a lista de fontes.

**Ajustes do PR #60.** O item "Chat da equipe" da sidebar agora alterna o chat (abre e fecha, com `atual` refletindo o estado). O
organograma põe **duas ou mais chefias de gabinete** lado a lado sob o deputado (`<ul aria-label="Chefias de gabinete"
data-organograma="co-chefia">`), cada uma com o seu ramo. No Dossiê 360° do CRM30, quem não tem acesso ao Disk30
(`podeAbrirProtocolo=false`) vê o protocolo como texto estático (`data-estatico="true"`), sem link.

## Tema unificado, Organograma editável e Encaminhar (PR #61)

- **Tema do login e do Dex**: o login do Base30 já aplica paleta e modo antes do primeiro desenho (`public/assets/tema-inicial.js`, lê o `localStorage`). A página do Dex (`infra/dex/tema/base30`) usa os **mesmos tokens** do `estilo.css`: `infra/dex/tema/sincronizar-tokens.py` copia os valores (as quatro paletas, claro e escuro) e `--verificar` falha se divergirem. O cookie `base30_tema=<paleta>:<modo>` (só em `localhost`, sem dado pessoal) leva a escolha do painel até o Dex, que a lê em `tema-sync.js` (script externo, `script-src 'self'`).
- **Organograma como grafo livre** (`equipe/Organograma*.tsx`, `organograma-layout.ts`): um **quadro** estilo editor de fluxos, só com `motion/react` e SVG (zero dependência nova). Fundo com **malha pontilhada** (`<pattern>` SVG cujo `patternTransform` segue pan e zoom por motion values, sem re-render e sem `style=`); pan com inércia, zoom (botões, **Ctrl/Cmd + roda**, pinça com dois dedos e teclado), Centralizar e Enquadrar tudo. A roda sozinha **rola a página** (a bandeja continua alcançável); no toque o quadro usa `touch-action: pan-y` (a página rola na vertical e o quadro anda na horizontal) e os cartões de quem edita usam `touch-none`. A barra de **edição** (Encaixar e Auto-organizar) fica à esquerda, separada da barra de câmera (zoom, Centralizar, Enquadrar) à direita, e o botão **Como editar** (ou **Como navegar**, para quem só lê) abre a lista de gestos e atalhos no lugar do parágrafo fixo (`OrganogramaAjuda.tsx`). Cada cartão fica na **posição livre salva** (`organograma_x/y` em `core.usuario`, migration 0040) ou, se nunca foi movido, na árvore automática montada de `gestor_id` (pai centralizado sobre os filhos). Os cartões têm 288 px (compacto) e 320 px (detalhado) de largura, para nome e cargo não truncarem. Conectores: **curvas Bézier** (`motion.path`, `data-ligacao="gestor>filho"`) que **acompanham o cartão arrastado quadro a quadro** (sem mola durante o arraste). Com `prefers-reduced-motion` a mola vira troca instantânea.
  - **Quem edita** (`pode_editar`, decidido pelo banco; `pode_mover` por pessoa): **pega qualquer cartão em qualquer ponto** e o leva a qualquer `(x, y)`; ao soltar ele **fica exatamente ali** (peso: `scale 1.03` ao pegar, mola ao soltar) e grava a posição (`PATCH /equipe/organograma/nos/{id}`) com o aviso **"Posição salva"** e a ação **Desfazer** (volta à posição anterior, ou à automática se nunca havia salva; Ctrl/Cmd+Z com o quadro em foco faz o mesmo). Movimento menor que **8 px (mouse) ou 12 px (toque)** continua sendo clique (abre o perfil); Esc cancela. **Teclado:** setas num cartão em foco o movem (Shift = passo de 96 px) e a posição só é gravada após uma pausa de 600 ms. **Encaixar** (opcional, não guardado) arredonda a posição para a malha de 24 px ao soltar.
  - **Ligar:** puxar a linha do ponto de saída até outro cartão cria ou troca o `gestor_id`; o ponto de saída fica **sempre visível** (60%) em quem edita, com o rótulo "Ligar" no hover e alvo de 24 px (40 px em tela de toque; ele e o × compensam o zoom para manter o tamanho na tela). A linha elástica é **azul-marinho com halo Amarelo Ouro** (lê-se nos dois temas) e a ponta é **imantada** à entrada do cartão sob o ponteiro, que ganha borda azul, anel ouro e o selo **"Soltar aqui"** (contraste ≥ 3:1 também no tema claro); perto da borda da janela a página rola sozinha durante o arraste (para chegar à bandeja); ciclo é recusado com o **chacoalhar** do cartão.
  - **Desconectar:** passar o mouse (ou tocar) numa linha de `gestor_id` mostra o **×**; ele tira o `gestor_id` e mantém o cartão onde estava. Antes, uma chamada em lote fixa a posição de quem a sessão pode mover e ainda estava na árvore automática, para o resto do quadro não se rearrumar. A ligação "chefia sob o deputado" que não vem de `gestor_id` não tem ×.
  - **Menu do cartão** (botão direito, ⋮ ou tecla Menu): Abrir perfil, Adicionar subordinado existente, Conectar a outro gestor, Desconectar ligação, Retirar do quadro (bandeja; desabilitado para N1 e para quem lidera gente, **com o motivo escrito sob o item** e ligado por `aria-describedby`) e Editar cargo (`OrganogramaCargo.tsx`, mesma rota da Gestão).
  - **Menu do quadro** (botão direito no espaço vazio, ou Shift+F10 no palco): Adicionar pessoa aqui (seletor só de contas ativas que já existem, bandeja primeiro, posiciona no ponto clicado), Conectar duas pessoas (gestor e depois subordinado, sem ciclo), Auto-organizar e Centralizar visualização. Ao fechar qualquer menu, o foco volta a quem o abriu.
  - **Bandeja "Sem gestor definido":** quem não tem gestor, subordinados nem posição. Arrastar pela alça para um ponto livre do quadro posiciona; soltar em cima de um cartão liga como subordinado.
  - **Auto-organizar** (barra do palco ou menu do quadro): árvore limpa de TODO o organograma (ignora o filtro de área), sempre nas medidas do cartão detalhado, gravada em **lote** (`PATCH /equipe/organograma/posicoes`); só vão no lote as pessoas que a sessão pode mover. O aviso traz **Desfazer**, que restaura o instantâneo de antes (posição salva, ou o automático para quem nunca tinha).
  - **Hierarquia visível:** o nível tem selo colorido (N1 azul, N2 ciano, N3 cinza, N4 neutro, funções especiais em roxo, pares `etiqueta-*` AA), o deputado ganha borda dupla `primaria` e o N1 uma borda mais firme; cada **área** vira selo com cor estável pelo código (sem vermelho nem amarelo, reservados a alerta), com o nome por extenso. Nada de barra lateral colorida em caixa arredondada.
  - Só entram **contas que já existem e estão ativas** (nunca se cria pessoa). As mudanças vão ao banco **em fila**, com atualização otimista; se o banco recusar, o quadro é relido, o cartão chacoalha e um aviso explica. `style=` só aparece em `<motion.*>` com `x`, `y` e `scale` (único uso de `style-src-attr`, ADR 0014; `equipe/csp.test.ts` trava o padrão).
- **Gaveta de Perfil** (`equipe/PerfilPessoa.tsx`): largura média (`larguraDaGaveta="media"`, `w-[min(50rem,100vw)]`, ~800 px) em vez da tela toda. O bloco central é um grid `grid-cols-1 md:grid-cols-[auto_1fr]`: à esquerda o heatmap "Quando costuma agir"; à direita o cartão **Ritmo & Vínculos**, só com dado real: horário de pico e dia mais ativo calculados dos números do próprio heatmap (empate: o mais cedo; sem atividade, "Sem atividade registrada"), cargo funcional, **Reporta a** e **Lidera** (clicáveis) vindos do organograma, e, no **cabeçalho** ao lado do nome, o botão **Enviar mensagem**, que fecha a gaveta e abre o **chat flutuante** na conversa 1:1 (`abrirChatCom`, evento `gabinete:abrir-chat`; na aba Mensagens abre a conversa da própria aba). O selo de papel da área usa `ROTULO_PAPEL_NA_AREA`. Navegar por "Reporta a" ou "Lidera" **não desmonta a gaveta**: o conteúdo anterior fica esmaecido (`aria-busy`) até o novo chegar, o foco vai para o nome da nova pessoa e aparece **Voltar a <nome>** (pilha mantida em `EquipeTela`); o organograma é lido uma vez por abertura.
- **Encaminhar** (`equipe/ModalEncaminhar.tsx`, `CartaoEncaminhado.tsx`): botão **Encaminhar** no card do Flow30, no protocolo do Disk30, no dossiê do CRM30 e na pauta do Radar. O modal lista **só colegas ativos com acesso ao item** (`GET /equipe/encaminhar/destinatarios`), com recado opcional de até 500 caracteres; envia só ids (`POST /equipe/encaminhar`) e oferece "Abrir conversa" (botão que usa `abrirChatCom`, o mesmo destino do "Enviar mensagem" do perfil). A lista é um **grupo de rádio** (`role="radiogroup"`, setas escolhem e só o marcado entra no Tab, ícone de check no escolhido), a busca nasce com o foco e, sem escolha, o rodapé diz "Escolha um colega para encaminhar." No chat, a mensagem mostra um **cartão do item** (selo do módulo pelo **nome**, título, status e "Abrir"); a prévia é resolvida **com o acesso de quem lê**: sem acesso, aparece só "Item restrito ou indisponível". O CRM30 mostra apenas "Cidadão do CRM30", categoria e situação, nunca nome nem contato.

