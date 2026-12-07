# Catálogo Oficial de Motion (Base30)

Referência permanente de componentes de motion aprovados para o ecossistema **Base30** (`Flow30`, `Atende30`, `Fiscal30`, `Radar30` e `Eixo30`), complementar ao playbook de acabamento ([REFERENCIAS-COMPONENTES.md](REFERENCIAS-COMPONENTES.md)), à constituição visual ([IDENTIDADE.md](IDENTIDADE.md)) e à CSP cirúrgica do BFF ([ADR 0014](../adr/0014-csp-style-src-attr-e-motion.md)).

## 1. Regras obrigatórias de adaptação

Nenhuma peça do catálogo entra por cópia crua. Antes de implementar qualquer componente em `apps/web`, aplicar obrigatoriamente:

1. **Motor único (`motion/react`):** reescrever qualquer motor `requestAnimationFrame` manual para `motion/react` (já instalado pelo ADR 0014), respeitando `<MotionConfig reducedMotion="user">` no topo da aplicação e `useReducedMotion()` para desligar deslocamentos, molas e loops quando o usuário prefere movimento reduzido.
2. **Tokens semânticos Base30:** remover toda cor fixa (`zinc-*`, hex direto, `rgba` ad-hoc) e mapear para os tokens de `apps/web/src/estilo.css` nas **4 paletas × 2 modos** (`marinho`, `floresta`, `grafite`, `novo` × `claro`, `escuro`), com contraste **WCAG AA ou melhor** (validado em `identidade.test.ts`).
3. **Higiene de CSP e armazenamento:** remover qualquer `<link>` de Google Fonts, `data:image/svg+xml`, imagens externas, `innerHTML`, `dangerouslySetInnerHTML`, tags `<style>` inline e uso de `localStorage`/`sessionStorage` paralelo (regra Semgrep `gabinete-storage-so-tema`).
4. **Proibição de `mode="popLayout"`:** nunca usar `<AnimatePresence mode="popLayout">` — esse modo injeta `<style>` em runtime e viola `style-src-elem 'self'`. Usar `mode="sync"` ou `mode="wait"` com `layout` / `transform` / `opacity`.

## 2. Presets oficiais de física (`motion/react`)

Todos os presets são interrompíveis e preservam velocidade ao mudar de alvo. Usar `duration: 0.01` (ou `false`) quando `useReducedMotion()` for verdadeiro.

| Preset | Parâmetros (`type: "spring"`) | Uso oficial |
| --- | --- | --- |
| `follow` | `{ type: "spring", stiffness: 900, damping: 50 }` | Controle preso ao ponteiro (drag, scrubber, slider), sem lag nem overshoot |
| `settle` | `{ type: "spring", stiffness: 280, damping: 22 }` | Pouso após soltar (card, chip, sheet), com micro-assentamento tátil |
| `soft` | `{ type: "spring", stiffness: 260, damping: 24 }` | Painéis, gavetas, expansões e transições de superfície |
| `lead` | `{ type: "spring", stiffness: 620, damping: 36 }` | Borda dianteira de destaque elástico de pílulas/indicadores (puxa à frente) |
| `trail` | `{ type: "spring", stiffness: 190, damping: 19 }` | Borda traseira de destaque elástico de pílulas/indicadores (acompanha) |
| `pop` | `{ type: "spring", stiffness: 520, damping: 16 }` | Micro-pulso de ícone, check ou contador na seleção |
| `fade` | `{ type: "spring", stiffness: 420, damping: 32 }` | Opacidade e micro-deslizes curtos (`4–8px`) |
| `stagger` | `45ms` (`0.045s` entre itens, teto ~300ms) | Entrada escalonada de cards/módulos em superfícies de baixa frequência (nunca em menus ou ações de teclado repetitivas) |

## 3. Catálogo de peças por faixa

### Faixa 1 — Prioritários (próximos módulos Base30 / Atende30 / Fiscal30)

1. **Hold to Publish** — [designbookmark.com/motion/hold-button](https://designbookmark.com/motion/hold-button)
   - **Comportamento físico:** segurar para confirmar com preenchimento L→R (inversão de texto/fundo por `clip-path`), recuo rápido + tremor lateral se soltar antes do limiar, e morph em círculo de sucesso com check desenhado.
   - **Onde usar:** aprovações de `em_revisao`, disparos oficiais no `Atende30` e protocolos definitivos no `Fiscal30`.
2. **Stack Panel** — [kokonutui.com](https://kokonutui.com) / [designbookmark.com/motion](https://designbookmark.com/motion) (`React + motion/react`)
   - **Comportamento físico:** navegação em camadas estilo iOS com título voando da linha para o header, parallax `0.3x` na camada de fundo, swipe para voltar, fechamento por `Esc` e foco restaurado no gatilho.
   - **Onde usar:** Configurações, Perfil avançado e drill-down de atendimentos no `Atende30`.
3. **Step Progress** — [designbookmark.com/motion/step-progress](https://designbookmark.com/motion/step-progress)
   - **Comportamento físico:** trilha multi-etapa com preenchimento em mola (`soft`), check desenhado via `strokeDashoffset` e `pop` na etapa ativa.
   - **Onde usar:** fluxos de protocolo do `Atende30` e roteiros de vistoria do `Fiscal30`.
4. **Loading to Success** — [designbookmark.com/motion/loading-success](https://designbookmark.com/motion/loading-success)
   - **Comportamento físico:** botão ou pílula que transita de envio/carregamento para confirmação de sucesso com feedback tátil (`pop` + check), sem salto de largura brusco.
   - **Onde usar:** envios de formulários e confirmações operacionais de escrita.
5. **Range Slider** — [designbookmark.com/motion/range-slider](https://designbookmark.com/motion/range-slider)
   - **Comportamento físico:** dois seletores com bolhas de valor que inclinam proporcionalmente à velocidade do arrasto (`follow`) e se fundem em uma única bolha quando se aproximam.
   - **Onde usar:** filtros de faixa de valor/orçamento/emendas no `Fiscal30`.
6. **Scrubber** — [smoothui.dev](https://smoothui.dev) / [designbookmark.com/motion](https://designbookmark.com/motion) (`React + motion/react`)
   - **Comportamento físico:** barra contínua com ticks, cápsula ativa no hover/drag (`follow`), leitura monospace em `tabular-nums` e operação completa por teclado (setas, PageUp/PageDown, Home/End).
   - **Onde usar:** ajustes finos de parâmetros, limiares e metas no `Fiscal30`.
7. **Number Stepper** — [designbookmark.com/motion/number-stepper](https://designbookmark.com/motion/number-stepper)
   - **Comportamento físico:** incremento/decremento com rolagem vertical do dígito (por casa decimal) e batente lateral elástico ao atingir o limite mínimo ou máximo.
   - **Onde usar:** metas, limites de WIP e contadores configuráveis.
8. **Tab Pill** — [designbookmark.com/motion/tab-pill](https://designbookmark.com/motion/tab-pill)
   - **Comportamento físico:** pílula ativa com molas `lead`/`trail` que estica organicamente ao viajar entre abas.
   - **Onde usar:** referência para navegação horizontal compacta em filtros e sub-visões.
9. **Smooth Tab** — [kokonutui.com](https://kokonutui.com) / [designbookmark.com/motion](https://designbookmark.com/motion) (`React + motion/react`)
   - **Comportamento físico:** abas com swipe horizontal, rubber-band nas bordas e overlay por `clip-path` para inversão instantânea de contraste do texto ativo.
   - **Onde usar:** painéis compactos do Hub Base30 e fichas do `Atende30`.
10. **Segmented Control** — [designbookmark.com/motion/segmented-control](https://designbookmark.com/motion/segmented-control)
    - **Comportamento físico:** seletor segmentado com squash proporcional à velocidade de troca e legenda/conteúdo alternando com fade/rise (`fade`).
    - **Onde usar:** alternadores de período (`Dia | Semana | Mês | Ano`) e escopo.
11. **Toggle Switch** — [designbookmark.com/motion/toggle-switch](https://designbookmark.com/motion/toggle-switch)
    - **Comportamento físico:** knob que estica na direção do deslocamento durante a viagem e arredonda com leve assentamento (`settle`) ao chegar.
    - **Onde usar:** preferências de conta, notificações e chaves de configuração.
12. **Tag Input** — [designbookmark.com/motion/tag-input](https://designbookmark.com/motion/tag-input)
    - **Comportamento físico:** campo que transforma texto + `Enter` em chip elástico (`pop`) e desliza os chips vizinhos (`layout`) ao remover com `×` ou `Backspace`.
    - **Onde usar:** seleção rápida de etiquetas, temas e assuntos no `Atende30` e `Fiscal30`.
13. **Sidebar Collapse** — [designbookmark.com/motion/sidebar-collapse](https://designbookmark.com/motion/sidebar-collapse)
    - **Comportamento físico:** recolhimento para rail de ícones com labels saindo/entrando em cascata curta e rotação do ícone do botão.
    - **Onde usar:** referência para evolução do shell lateral (`Shell.tsx`).

### Faixa 2 — Pontuais / Mobile

14. **Bottom Bar** — [designbookmark.com/motion/bottom-bar](https://designbookmark.com/motion/bottom-bar)
    - **Comportamento físico:** barra inferior mobile onde apenas a aba ativa expande o rótulo em pílula e o ícone executa `pop`.
    - **Onde usar:** navegação mobile (`< 768px`), especialmente em uso em campo no `Fiscal30`.
15. **Pagination Dots** — [designbookmark.com/motion/pagination-dots](https://designbookmark.com/motion/pagination-dots)
    - **Comportamento físico:** pontos indicadores com pílula elástica governada por `lead`/`trail`.
    - **Onde usar:** galerias de fotos/evidências de campo ou tours curtos.
16. **Checkbox List** — [designbookmark.com/motion/checkbox-list](https://designbookmark.com/motion/checkbox-list)
    - **Comportamento físico:** check desenhado em `strokeDashoffset` + tachado L→R + contador de concluídos rolando verticalmente por dígito (`tabular-nums`).
    - **Onde usar:** referência para evoluções futuras de listas de verificação.

### Faixa 3 — Sob demanda / Uso restrito

Não usar como padrão em telas operacionais desktop do gabinete:

17. **Goo Menu** — [designbookmark.com/motion/goo-menu](https://designbookmark.com/motion/goo-menu)
    - **Comportamento físico:** botão `+` com filtro SVG líquido (`feGaussianBlur` + `feColorMatrix`) que se abre em bolhas e converte em toast.
    - **Restrição:** estética lúdica demais para desktop operacional de gabinete; restrito a ações rápidas experimentais ou mobile pontual.
18. **Dynamic Menu** — [designbookmark.com/motion/dynamic-menu](https://designbookmark.com/motion/dynamic-menu)
    - **Comportamento físico:** pílula que expande em painel vertical de navegação com links grandes.
    - **Restrição:** estilo site institucional/agência; nunca substituir a navegação operacional da sidebar.
19. **Toolbar** — [kokonutui.com](https://kokonutui.com) / [designbookmark.com/motion](https://designbookmark.com/motion) (`React + motion/react`)
    - **Comportamento físico:** dock flutuante arrastável para qualquer borda com reflow horizontal/vertical e flyouts.
    - **Restrição:** reservar exclusivamente para eventual tela de canvas, mapa interativo ou editor visual futuro (`Fiscal30` / `Eixo30`).
20. **Wheel Picker** — [kokonutui.com](https://kokonutui.com) / [designbookmark.com/motion](https://designbookmark.com/motion) (`React + motion/react`)
    - **Comportamento físico:** tambor 3D estilo iOS com inércia.
    - **Restrição:** mais lento que teclado no desktop; restringir a seletores touch/mobile de data/hora.
