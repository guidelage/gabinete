# Playbook de acabamento, movimento e backlog de produto

Guia permanente do `apps/web` para o que **não** é cor nem token (isso está em [IDENTIDADE.md](IDENTIDADE.md)) nem
contrato de componente (isso está em [COMPONENTES.md](COMPONENTES.md)): o movimento, as receitas de acabamento, as
proibições que tiram a "cara de IA" e o backlog de produto dos próximos PRs. Tudo aqui é CSS puro por classe, dentro da
CSP estrita do BFF: zero `style=`, zero `<style>` injetado, nenhuma biblioteca de animação ou de posicionamento. Os
padrões e as referências visuais estão em [REFERENCIAS.md](REFERENCIAS.md).

## 1. Sistema de movimento

Inspirado em [transitions.dev](https://transitions.dev). Curvas nomeadas e durações fixas, em `apps/web/src/estilo.css`.

| Curva | Valor | Para quê |
| --- | --- | --- |
| `--ease-suave` (`ease-suave`) | `cubic-bezier(0.22, 1, 0.36, 1)` | Padrão: cor, borda, opacidade, deslocamento curto |
| `--ease-out-expo` (`ease-out-expo`) | `cubic-bezier(0.16, 1, 0.3, 1)` | O que surge de fora: gaveta, popover |
| `--ease-snappy` (`ease-snappy`) | `cubic-bezier(0.2, 0.9, 0.3, 1)` | Resposta tátil: card, caixa de seleção |

| Situação | Duração | Como |
| --- | --- | --- |
| Interruptor, aba de visão, tooltip do menu | **150ms** (`--dur-toque`) | `interruptor`, `aba-visao` (`scaleX` 0 → 1 do filete) e `dica-menu`, só CSS |
| Hover, foco, press | **120ms** | utilitário `transicao`; card com `-translate-y-px` no hover e `active:scale-[0.99]` |
| Popover (Filtrar, módulos, conta, seletores, calendário) | **180ms** | utilitário `surge-popover`: `opacity` 0 → 1 e `scale` 0,97 → 1, com a origem da escala em `origin-top`, `origin-top-right` ou `origin-bottom` conforme o lado em que abre |
| Gaveta (detalhe do card, menu no celular) | **220ms** ao abrir, **150ms** ao fechar (`--dur-gaveta`) | utilitários `gaveta` e `gaveta-esquerda`, com `@starting-style` e `transition-behavior: allow-discrete` no `<dialog>` |
| Aviso (toast) | 220ms | `aviso-animado` |
| Troca Quadro ↔ Tabela, de tema e de paleta | 180ms | View Transitions API, via `comTransicao()` (`lib/transicao.ts`) |

Regras:

- **`prefers-reduced-motion: reduce` desliga tudo**: transições, `surge-popover`, gaveta, aviso, esqueleto e a View
  Transition. O estado final é o mesmo; só a animação some.
- Só `opacity`, `translate`, `scale`, cor e sombra se animam (nada que force reflow, como `width` e `height`, exceto o
  menu lateral, que anima a largura de propósito).
- Nada de mola, parallax, brilho que corre nem animação que não seja resposta a uma ação.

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
- **Item do menu lateral.** Filete de 4px na cor `--acento` e fundo `--menu-ativo` no item ativo; os outros ganham um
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
- [ ] Algum `style=`, `<style>` injetado, fonte de fora ou biblioteca de animação?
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
- **Condicionados a gate externo, sem número de PR:** **WhatsApp** (só saída de alerta operacional para a equipe, depois do
  aval jurídico e da Meta, sem conteúdo `Restrito` nem dado de cidadão) e **Google Calendar** (sincronização seletiva de
  prazos e audiências, depois da revisão do app no Google), cada um com a própria revisão de LGPD e de supply chain.
- **Depois disso.**
  - Exportação e impressão.

Regra para qualquer item: nada de dado real em dev, nenhuma chave no repositório, o que sai do gabinete passa por
revisão de segurança e a interface continua dentro da CSP.
