# Playbook de acabamento, movimento e backlog de produto

Guia permanente do `apps/web` para o que **não** é cor nem token (isso está em [IDENTIDADE.md](IDENTIDADE.md)) nem
contrato de componente (isso está em [COMPONENTES.md](COMPONENTES.md)): o movimento, a **Regra Máxima da Dopamina**,
o estilo **Suíço Moderno (Linear/Apple)**, as receitas de acabamento, as proibições que tiram a "cara de IA" e o
backlog de produto dos próximos PRs. Segue a CSP cirúrgica do [ADR 0014](../adr/0014-csp-style-src-attr-e-motion.md):
`0 <style>` injetado, `0 <script>` inline, visual estático 100% em classes e tokens, e `motion/react` via
`style-src-attr 'unsafe-inline'` para física de mola real e transições de layout FLIP. O catálogo oficial de presets e
peças de motion por faixa está em [CATALOGO-MOTION.md](CATALOGO-MOTION.md), e as referências visuais gerais em
[REFERENCIAS.md](REFERENCIAS.md).

## 1. Regra Máxima da Dopamina & Sistema de Movimento

Inspirado em [transitions.dev](https://transitions.dev) e na física de interfaces fluidas (Apple / Linear / Wise),
combinando CSS moderno (`apps/web/src/estilo.css`) e **`motion/react`** ([ADR 0014](../adr/0014-csp-style-src-attr-e-motion.md)):

- **Regra Máxima da Dopamina & Física Tátil:** toda interação central — arrastar e despejar card entre colunas, marcar
  checklist, disparar `Ctrl+K` (`CommandButton`), trocar aba/modo/tema, criar/editar etiqueta — deve entregar prazer
  tátil imediato: física de mola amortecida, peso ao pegar/soltar, deslocamento real dos elementos vizinhos (`layout`) e
  feedback instantâneo na pressão (`scale(0.97)`).
- **Suíço Moderno (Linear/Apple) nas 4 paletas × 2 modos:**
  - Profundidade por **escada de 4 degraus de superfície tonal + hairlines translúcidas (`0.5px–1px`)** em vez de bordas
    duras ou sombras pesadas.
  - **Escada tipográfica de 4 níveis** (principal, secundário, mudo, sutil), pesos intermediários (`510`/`590` na fonte
    variável) e *sentence case* sem caixa alta excessiva.
  - **Cor racionada:** cor de marca e status como sinais cirúrgicos (ponto de etiqueta, anel de foco, interruptor,
    indicador ativo).
  - Controles compactos com pressão `scale(0.97)` e hover sempre protegido por `@media (any-hover: hover)`.

| Curva | Valor | Para quê |
| --- | --- | --- |
| `--ease-suave` (`ease-suave`) | `cubic-bezier(0.22, 1, 0.36, 1)` | Padrão: cor, borda, opacidade, saída assimétrica |
| `--ease-out-expo` (`ease-out-expo`) | `cubic-bezier(0.16, 1, 0.3, 1)` | Véu (`::backdrop`) e deslocamentos rápidos |
| `--ease-snappy` (`ease-snappy`) | `cubic-bezier(0.2, 0.9, 0.3, 1)` | Pressão e resposta imediata em cards e controles |
| `--ease-mola-suave` | `linear(0, 0.006, 0.025 2.8%, … 1 56%, 1)` | Mola criticamente amortecida (sem bounce): diálogos, gavetas, popovers, acordeão, tachado L→R, abas |
| `--ease-mola-tatil` | `linear(0, 0.011, 0.044 2.4%, … 1.012 30.8%, … 1 100%)` | Mola tátil contida: switches, checkmarks, toasts |

| Situação | Duração | Como |
| --- | --- | --- |
| Pressão, hover, foco | **120ms** (`--dur-micro`) / **150ms** (`--dur-toque`) | utilitário `transicao`; botões com `active:scale-[0.98]`; card com `[@media(hover:hover)]:hover:-translate-y-px` |
| Interruptor, aba de visão, tooltip, checkbox | **150ms** (`--dur-toque`) / **180ms** | `interruptor`, `aba-visao` (`scaleX` 0 → 1), `dica-menu`, `caixa-marca` |
| Popover (Filtrar, módulos, conta, seletores, calendário, Mês/Ano) | **180ms** (`--dur-popover`) | `surge-popover` via `@starting-style`: `opacity` 0 → 1 e `scale` 0,96 → 1 com `--ease-mola-suave` |
| Diálogo central, gaveta e acordeão | **240ms** ao abrir (`--dur-gaveta`), **160ms** ao fechar (`--dur-saida`) | `abre-suave`, `gaveta`, `gaveta-esquerda` (`@starting-style` + `transition-behavior: allow-discrete`), `acordeao-grade` |
| Aviso (toast) | **260ms** (`--dur-aviso`) entrada / **160ms** saída | `aviso-animado` via `@starting-style` (inspirado no Sonner, em CSS puro) |
| Troca de visões (`Quadro` ↔ `Tabela` ↔ `Cronograma` ↔ `Minha fila`), tema e paleta | **180ms** | View Transitions API (`comTransicao()` + `visao-transicao` no `<main>`) |

Regras:

- **`prefers-reduced-motion: reduce` desliga deslocamentos, molas e loops** (CSS + `<MotionConfig reducedMotion="user">` + `useReducedMotion()`): transições, `surge-popover`, gaveta, aviso, esqueleto, View Transition, molas do `motion/react` e `<canvas>` interativo da entrada (quadro estático). O estado final e o feedback instantâneo continuam intactos.
- Só `opacity`, `transform` (`translate`, `scale`, `rotate`), cor, `background-size` (tachado L→R) e sombra se animam (além de `width` no menu lateral, `grid-template-rows` no acordeão e FLIP `layout` do `motion/react`).
- Sem bounce exagerado, sem parallax e sem brilho que corre. `style=` só entra via bindings do `motion/react` (nunca para estilização estática nem com dado de usuário).

## 2. Receitas de acabamento

- **Barras de rolagem finas (6px).** Em `@layer base` do `estilo.css`: `::-webkit-scrollbar` de 6px, trilho
  transparente, polegar `--borda-campo` que vai para `--texto-fraco` no hover; no Firefox (`@supports not selector`),
  `scrollbar-width: thin` e `scrollbar-color`. Vale para colunas do quadro, página, menu lateral e gaveta. Nunca deixe
  a barra nativa grossa do Windows aparecer num contêiner que rola.
- **Card tátil (`ItemCard`).** Repouso com `--sombra-cartao`; hover sobe 1px, a borda fica `--texto-fraco` e a sombra
  vai para `--sombra-cartao-alta`; press (`active`) volta a 0 com `scale(0.99)`; arrastando, `scale(0.97)`, `opacity-50`
  e sem sombra (o "fantasma"); a coluna que aceita o drop fica tracejada e a do cursor ganha borda `--foco` e fundo
  `--cartao`.
- **Caixa de seleção (`caixa-marca`).** `<input type="checkbox">` nativo com `appearance: none`; a marca é um `::after`
  feito de borda (a CSP não aceita `data:` URI) que entra girando e crescendo em 120ms. Teclado, rótulo e leitor de
  tela continuam os do navegador.
- **Item do menu lateral.** Filete de 3px (barra reta `span`, `rounded-full`) na cor `--acento` e fundo `--menu-ativo` no item ativo; os outros ganham um
  fundo suave no hover. A largura do menu anima em 240ms.
- **Esqueleto (`Esqueleto`).** Bloco que pulsa suave (`esqueleto-pulsa`), `aria-hidden`; o envelope `Carregando` fala
  "Carregando…" por `role="status"`. Sem brilho que atravessa: o pulso é de opacidade.
- **Aviso (toast).** Entra subindo 8px com opacidade e sai esmaecendo; some em 4 segundos; no máximo 4; anunciado em
  região `aria-live="polite"`.
- **Estado vazio.** Uma frase curta e uma ação, sem ilustração: "Nenhum card", "Nada encontrado.". Coluna que aceita
  o arrasto diz "Solte aqui".

## 3. Checklist "anti-cara de IA" (proibições)

Antes de abrir o PR de interface, confira cada item. Qualquer "sim" reprova.

- [ ] Alguma coluna, gaveta ou lista com **barra de rolagem nativa grossa**?
- [ ] O mesmo controle aparece **duas vezes** (sidebar e barra da página): alternador Quadro | Tabela, seletor de área,
      "Gerenciar etiquetas", "Quem sou eu"?
- [ ] A navegação principal tem **item morto** ("Em breve", link sem destino)? Módulos futuros ficam só no seletor de
      módulos (App Switcher), nunca no menu de trabalho.
- [ ] O **amarelo `#FFD000` estoura os 5%** do modo escuro: avatar, aba secundária, selo fora de alerta? Reservado a:
      o botão principal "Novo card", o filete de 4px do item ativo e alertas reais (atenção, prioridade Alta).
- [ ] Gradiente, brilho, vidro fosco, sombra difusa, emoji ou ilustração genérica?
- [ ] Algum hex em componente (`#133A68` etc.)? Só tokens.
- [ ] Algum `<style>` injetado, `<script>` inline, fonte de fora ou `style=` estático ad-hoc fora de bindings do `motion/react`?
- [ ] Texto fino em amarelo sobre fundo claro?
- [ ] A cor é o único sinal de algo (status, erro, módulo)? Sempre há texto ou ícone com nome.
- [ ] Tela conferida só em um tema, ou só em uma paleta? São 4 paletas × 2 modos.
- [ ] O **laranja da NOVO** marca status (prazo, SLA, prioridade)? Ele é só ação, seleção, aba ativa e foco; texto branco
      sobre `#F36C21` reprova (3,01:1): fundo laranja leva texto azul-marinho.
- [ ] Um cartão com **mais de 3 sinais coloridos**, ou prazo e SLA como dois sinais? Prazo e SLA viram um só (`sinalDePrazo`).
- [ ] Coluna do quadro com **menos de 17rem**, ou página com rolagem horizontal em 375 px?
- [ ] Cantos acima de 12px, ou `rounded-full` fora do avatar e do ponto?
- [ ] Caixa de seleção crua numa matriz de opções, onde cabe um `Interruptor`?
- [ ] Célula "vazia" preenchida com `—` ou com pílula de "nada" (Sem prazo, Sem checklist)? Célula vazia é vazia, com `sr-only`.

## 4. Backlog vivo: paridade com o Trello e integrações

Ordem de intenção, não promessa de escopo. **O WhatsApp só entra como saída de alerta operacional para a equipe** (regra 6 do `CLAUDE.md`, revista no
[ADR 0010](../adr/0010-canais-de-saida-para-a-equipe.md)) e não entra em código antes do aval jurídico e da Meta, num PR
próprio, com o modelo de ameaças (STRIDE) e a revisão de segurança no mesmo PR. O anexo de card já passou por essa revisão: a regra 6 foi reescrita no PR #32 e o
desenho está no [ADR 0006](../adr/0006-anexos-do-card-storage-e-politica-de-arquivos.md).

- **PR #32: Anexos seguros** (feito; nesta ordem de decisão, ADR 0006).
  - Upload de PNG, JPEG, WebP e PDF por botão, arrastar e soltar e `Ctrl+V` (print colado) no detalhe do card;
    miniatura de 96 px, visualizador em `<dialog>` e contagem de anexos no cartão do quadro.
  - Armazenamento: Azurite em dev e uma interface própria para o Azure Blob (o MinIO community foi descartado por fim de
    vida); objeto cifrado por envelope, container privado, sem URL do storage no navegador.
  - Validação **real** do tipo (magic bytes, nunca só a extensão), limite de 10 MiB, imagem recodificada em processo
    filho (sem EXIF, GPS nem ICC), ClamAV obrigatório em staging e produção, download sob RLS (quem não vê o card não
    baixa o anexo) e auditoria do original em card restrito.
- **PR #34: Perfil** (feito; ADR 0007).
  - Gaveta de Perfil, aberta pelo menu da conta: foto (enviar, trocar, remover; PNG, JPEG ou WebP, até 2 MB, recorte
    quadrado de 256 px, sem metadados), nome institucional somente leitura, nome de exibição único (sem caixa e sem
    acento) e o atalho "Alterar senha ou passkey" para a conta no IdP, só `https://`. A autorização continua no
    PostgreSQL, nunca em claim.
  - Nome e foto iguais em todo lugar (`/me`, quadro, tabela, fila, detalhe, histórico, comentários, membros e
    responsável). A foto vem do BFF por `/pessoas/{id}/avatar?v={versao}`; trocar ou remover muda a versão e a URL, e o
    `Avatar` volta às iniciais se a imagem falhar. Ficam no backlog: remoção da foto por terceiros e retenção.
- **PR #35: Central de notificações** (feito; ADR 0008).
  - Sininho na barra superior, com contagem (consulta de 60 s que não renova a sessão) e popover com as abas Não lidas e
    Todas. Cada item abre o card por `#/mesa/card/<uuid>`, em qualquer área, filtro ou página.
  - `@menções` nos comentários (combobox no próprio campo, nome com espaço, destaque no cliente) e "Seguir card"
    (observadores, com silenciar que persiste). A notificação é um ponteiro: nunca guarda texto nem título.
  - Ficaram para depois: o alerta de SLA e o job de retenção entraram no #36; e-mail, WhatsApp e preferências por
    tipo de aviso seguem abaixo. O **filtro por atividade recente e por inatividade** (cards parados) vai para um PR próprio.
- **PR #36: Worker, alertas de SLA e retenção** (feito; ADR 0009).
  - O processo `worker` (Procrastinate, schema `procrastinate`) roda como `app_notificador`, sem `SELECT` em tabela da
    aplicação, sem porta e com healthcheck sem HTTP; o `app_worker` fica fechado em `mesa`.
  - Alerta de SLA no sininho em 80 % do prazo e ao estourar (`sla_atencao` e `sla_estourado`): texto "Prazo de
    conclusão em atenção" ou "estourado" (e "da primeira ação"), ícone nas cores do selo do card, sem foto. O não lido
    some quando o card encerra. **Nenhum canal de fora**: a interface só ganhou os dois rótulos.
  - Retenção por tempo das notificações (30, 90 dias e teto de 200) e do livro de alertas (180 dias, prazo técnico).
- **PR #37: Preferências, e-mail e resumo matinal** (feito; ADR 0010).
  - Seção **Notificações** na gaveta de Perfil: matriz de avisos por canal (sininho e e-mail, e-mail desligado até a
    pessoa marcar), silêncio do e-mail (faixa no horário de São Paulo, "furar se urgente"), hora do resumo e "só dias úteis".
    Só caixas de marcar e horários, com as primitivas que já existem; zero `style=`.
  - E-mail da equipe e resumo matinal **sem título de card, sem texto de comentário e sem dado de cidadão** (só o tipo do
    aviso e o link). Revisão da regra 6 do `CLAUDE.md`; Mailpit no compose para ver o que sai.
- **PR #38: Atividade, checklists e acabamentos de backend** (feito; ADR 0011).
  - **Filtro por atividade recente e por inatividade** (cards parados): grupo "Atividade" no "Filtrar" do quadro e da
    tabela, coluna "Última atividade" na tabela e o mesmo filtro na API da fila (`/minha-fila`). Ainda **sem controle
    próprio na tela da fila**: fica para a rodada de UX (#40).
  - **Vários checklists nomeados por card**, com `<progress>` só por classe e confirmação de remoção em linha.
  - **Moderação da foto pela chefia** ("Fotos da equipe" no Perfil), fechando o que o PR #34 deixou de fora.
- **PR #39: Cronograma e Calendário** (feito; ADR 0012).
  - Visão **Cronograma** (terceiro modo do Quadro, rota `#/cronograma`): prazo externo, prazo interno e, se ligado, o vencimento
    do SLA, num calendário de **Mês e Semana** (segunda a domingo), com feriados e pontos facultativos do calendário oficial
    (`0011`), o painel do dia, a gaveta "Sem prazo" e, em 375 px, uma agenda por dia. `GET /mesa/calendario`, sem migration.
  - Ficaram para o #40: acabamento das barras, densidade, abas unificadas de visão, "novo card nesta data" e arrastar para
    reagendar.
- **PR #40: Rodada dedicada de UX/UI** (`Impeccable Critique & Polish`; feito, sem migration nem mudança de API; registro de design em [BRIEF-PR40-POLISH.md](BRIEF-PR40-POLISH.md)).
  - Disponibilidade e acabamento de cada tela, revisão dos componentes, transições e animações.
  - **Troca da paleta Terracota pela paleta NOVO**: laranja, azul-escuro, branco e amarelo sutil. Refez a tabela de
    contraste da IDENTIDADE e o `identidade.test.ts`, nos dois temas, com o novo token `--selecao` por paleta.
  - **Feito:** abas de visão no `CabecalhoFlow` e faixa de KPIs; Quadro (colunas de 17rem, cartão em 3 níveis, atalho `M`,
    arrasto com rolagem automática); Tabela; Minha fila com Pulso e filtro de atividade; Cronograma com barra única;
    primitivos `Abas` e `Interruptor`; Perfil em abas; sininho agrupado; detalhe com próximo passo; edição de item de
    checklist; Etiquetas; `Ctrl+K` unificado; Temas com amostra de 3 faixas.
  - **Backlog que sobra:** "novo card nesta data" e arrastar para reagendar no Cronograma; o indicador amarelo da aba nas
    paletas claras Marinho e Floresta é fraco como linha (revisar `--acento` de aba).
- **PR #44: Colaboração cruzada segura** (feito; ADR 0013).
  - Convite explícito por pessoa (`mesa.convite_card`, teto de 20 por card) restrito a cards `interno`: convidado lê e
    comenta (aparece em Minha fila com selo discreto da área de origem e abre por link `#/mesa/card/<uuid>`), sem escrita
    e sem ver a lista de convidados. Bloqueio absoluto em `restrito` (suspensão imediata na conversão `interno -> restrito`
    sem apagar histórico) e regra de que `@handle` em comentário nunca concede acesso.
- **PR #45: Sistema de Motion, Micro-interações, Refinos de UI e Passe Impeccable** (feito; 100% frontend + docs, `0 style=`, zero dependência nova).
  - Física CSS moderna (`linear()` amortecido, `@starting-style`, `transition-behavior: allow-discrete`, View Transitions nomeadas em `<main>`), checklist com tachado animado L→R em CSS puro, correção do corte superior no 1º card do Kanban + drag tátil com pouso pós-drop, seletor rápido de Mês/Ano no Cronograma, Gerenciar etiquetas com pré-visualização ao vivo, sidebar com Áreas recolhível e atalhos rápidos, e tela inicial viva com `<canvas>` arquitetônico interativo.
- **Condicionados a gate externo, sem número de PR:** **WhatsApp** (só saída de alerta operacional para a equipe, depois do
  aval jurídico e da Meta, sem conteúdo `Restrito` nem dado de cidadão) e **Google Calendar** (sincronização seletiva de
  prazos e audiências, depois da revisão do app no Google), cada um com a própria revisão de LGPD e de supply chain.
- **Depois disso.**
  - Exportação e impressão.

Regra para qualquer item: nada de dado real em dev, nenhuma chave no repositório, o que sai do gabinete passa por
revisão de segurança e a interface continua dentro da CSP.
