# ADR 0014: Flexibilização cirúrgica da CSP (`style-src-attr 'unsafe-inline'`) e adoção de `motion/react`

Data: 06/12/2026. Status: aceita. **Revisa a regra 8 do `CLAUDE.md`** (CSP da interface `apps/web`), o modelo de ameaças
([`ameacas-stride.md`](../seguranca/ameacas-stride.md), ameaças T7 e T24) e a constituição visual
([`IDENTIDADE.md`](../design/IDENTIDADE.md), [`COMPONENTES.md`](../design/COMPONENTES.md) e
[`REFERENCIAS-COMPONENTES.md`](../design/REFERENCIAS-COMPONENTES.md)). Não altera banco de dados, papéis, RLS nem rotas de
API.

## Contexto

Até o PR #45, a tela do `apps/web` era servida pelo BFF com `style-src 'self'` estrito, bloqueando tanto `<style>`
inline/injetado quanto atributos `style="..."`. Essa restrição garantiu zero estilo inline durante a construção inicial
da interface, mas impõe um teto físico claro para interações de trabalho intensivo no **Flow30**:

- Animações de **física de mola real** (*springs* interrompíveis que preservam velocidade e momento ao mudar de alvo),
  como o `CommandButton` (`Ctrl+K`) com teclas reativas sem re-render por frame (`useMotionValue` + `useSpring`).
- **Transições de layout FLIP (`layout` / `AnimatePresence`)** no Kanban: ao arrastar um card sobre outra coluna, os
  cards vizinhos abrem espaço fisicamente com mola e assentam com peso ao soltar, algo impossível de expressar com
  precisão em CSS estático por classe sem inline `transform`.
- **Arrasto físico com resposta contínua** (inclinação proporcional, elevação, retorno amortecido e interrupção imediata)
  mantendo 100% da UI otimista, rollback e operação completa por teclado.

Enquanto isso, a especificação CSP Level 3 (suportada por todos os navegadores alvo do gabinete) separa o controle de
elementos de folha de estilo (`style-src-elem`) do controle de atributos de estilo por elemento (`style-src-attr`).

## Decisão

1. **Flexibilização cirúrgica da CSP da tela (`CSP_TELA` em `apps/api/src/gabinete_api/main.py`):**
   - **Continuam 100% blindados:**
     - `default-src 'none'`
     - `script-src 'self'` (zero `<script>` inline, zero `'unsafe-inline'`, zero `'unsafe-eval'`)
     - `style-src 'self'` (fallback seguro)
     - `style-src-elem 'self'` (**zero `<style>` inline ou injetado em runtime**; apenas folhas CSS estáticas da mesma origem)
     - `img-src 'self'` (zero `data:`, zero `blob:`, zero origem externa)
     - `font-src 'self'` (apenas fontes auto-hospedadas em `/assets`)
     - `connect-src 'self'`
     - `base-uri 'none'`
     - `form-action 'self'`
     - `frame-ancestors 'none'` (mais `X-Frame-Options: DENY`)
   - **Liberado exclusivamente:** `style-src-attr 'unsafe-inline'` na resposta HTML da tela (`/`). Respostas JSON e assets
     continuam com `default-src 'none'; frame-ancestors 'none'`.

2. **Adoção de `motion` (`motion/react`), `@dnd-kit/core`, `@dnd-kit/sortable` e `@dnd-kit/utilities` em `apps/web`:**
   - Instalados com versão exata em `apps/web/package.json`, sob `pnpm-lock.yaml` congelado, respeitando o cooldown de 7
     dias (`minimumReleaseAge: 10080`) e a varredura Trivy/Syft no `seguranca.yml`.
   - `motion/react` e `@dnd-kit/*` escrevem apenas `transform` / `opacity` / posicionamento via `element.style`
     (governado por `style-src-attr`), **sem injetar `<style>`** no DOM e **sem `eval`/`new Function`**.
   - No Kanban (`Quadro.tsx` + `ItemCard.tsx`), `@dnd-kit/core` + `@dnd-kit/sortable` (`DndContext`, `PointerSensor` com
     distância mínima de 6px, `SortableContext`, `verticalListSortingStrategy`, `useSortable`, `useDroppable` e
     `DragOverlay`) substituem o arrasto HTML5 nativo (que gera um fantasma rígido do navegador), entregando arrasto 1:1
     a 60fps com card sólido elevado (`rotate: 1.5deg`, `scale: 1.03`), reordenação posicional real na mesma coluna e
     entre colunas (persistida via migration `0027_tarefa_ordem` / `mesa.posicionar`) e abertura de espaço em tempo real
     com `motion/react`, preservando 100% da UI otimista, rollback e movimentação por teclado (`M` / `MenuMover`).

3. **Regras de higiene e guardas automatizadas (o que continua proibido):**
   - **`0 <style>` e `0 <script>` inline** no `index.html` de build e no HTML renderizado (testado em `Tela.test.tsx` e
     `identidade.test.ts`).
   - **Proibido** `dangerouslySetInnerHTML`, `.innerHTML =`, `eval(`, `new Function(`, `url(...)` externo ou `data:` em
     estilos, e cores hexadecimais hardcoded em componentes (`identidade.test.ts`).
   - **Uso restrito de `style={...}` no código-fonte:** permitido apenas para bindings de animação do `motion/react`
     (e valores numéricos/variáveis CSS de física), nunca para estilização estática ad-hoc ou concatenação de texto vindo
     de usuário. Todo visual estático (cores, espaçamento, tipografia, bordas) permanece 100% em classes Tailwind e tokens
     semânticos de `estilo.css`.
   - **`prefers-reduced-motion: reduce`:** envolvemos a aplicação em `<MotionConfig reducedMotion="user">` e respeitamos
     `useReducedMotion()` nos componentes animados, desligando deslocamentos e molas para quem prefere movimento
     reduzido.

## Análise de segurança e risco residual (STRIDE T24)

- **Ameaça:** com `style-src-attr 'unsafe-inline'`, um atacante que conseguisse injetar um atributo `style="..."` em um
  elemento HTML (markup injection) poderia tentar exfiltração por seletores CSS ou sobreposição visual (UI redressing).
- **Compensações que mantêm o risco residual Baixo:**
  1. **`style-src-elem 'self'`** impede injeção de blocos `<style>` (logo, sem seletores de atributo `[value^="a"]` nem
     `@import` malicioso).
  2. **`default-src 'none'`, `img-src 'self'` e `font-src 'self'`** bloqueiam qualquer exfiltração de dados para domínios
     externos via `background-image: url(...)` ou `@font-face` mesmo dentro de um atributo `style`.
  3. **`script-src 'self'`** (sem `'unsafe-inline'` nem `'unsafe-eval'`) impede execução de JavaScript.
  4. **React + proibição de `dangerouslySetInnerHTML` / `.innerHTML`** (travada em `identidade.test.ts` e Semgrep
     `p/react`) garantem que texto de usuário nunca vira HTML nem atributo `style`.
  5. **Cookies `HttpOnly` + `SameSite=Lax` + `__Host-`** mantêm a sessão inacessível ao DOM.

## Consequências

- `CLAUDE.md` (regra 8) passa a refletir `style-src-elem 'self'` + `style-src-attr 'unsafe-inline'` com zero `<style>` e
  zero `<script>` inline.
- `apps/api/src/gabinete_api/main.py` e `apps/api/tests/unit/test_tela.py` passam a exigir e validar explicitamente
  `style-src-elem 'self'` e `style-src-attr 'unsafe-inline'`, mantendo bloqueado `'unsafe-inline'` em `script-src` e
  `style-src-elem` e `'unsafe-eval'` em toda a política.
- `apps/web/src/identidade.test.ts` e `apps/web/src/Tela.test.tsx` passam a travar `0 <style>`, `0 <script>` inline,
  zero `dangerouslySetInnerHTML`/`innerHTML`/`eval` e zero hex hardcoded.
