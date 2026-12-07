---
name: mandato-ui
description: Regras de engenharia da interface do apps/web (Base30 e Flow30). Use antes de criar ou mudar qualquer tela, componente, estilo, ícone, fonte ou tema no apps/web.
---

# Interface do Base30

A marca, a paleta e os tokens vêm da skill **`identidade-visual-costenaro`** (fonte primária). Esta skill guarda o que
a engenharia impõe por cima: o que a CSP, o tema e a acessibilidade não deixam negociar. Antes de escrever tela ou
componente em `apps/web`, leia:

1. `.claude/skills/identidade-visual-costenaro/SKILL.md`: paleta, tipografia, geometria e tom editorial.
2. `docs/design/IDENTIDADE.md`: como a marca virou tokens no `estilo.css`, a arquitetura Base30 e Flow30, o contraste
   medido e o roteiro dos próximos PRs.
3. `docs/design/COMPONENTES.md`: as primitivas que já existem e o contrato de teclado de cada uma.
4. `docs/design/REFERENCIAS-COMPONENTES.md`: o playbook de movimento (curvas e durações), as receitas de acabamento,
   o checklist "anti-cara de IA" e o backlog dos próximos PRs. Confira o checklist antes de abrir um PR de interface.
5. `docs/design/REFERENCIAS.md`: só quando precisar de um padrão novo.

## Regras que não se negociam

- **CSP cirúrgica do BFF (ADR 0014)** (`default-src 'none'; script-src 'self'; style-src 'self'; style-src-elem 'self'; style-src-attr 'unsafe-inline'; font-src 'self'; img-src 'self'; frame-ancestors 'none'`):
  - **zero** `<script>` inline, **zero** `<style>` injetado, **zero** `dangerouslySetInnerHTML`, `.innerHTML` nem `eval`;
  - `style=` é permitido **exclusivamente** para bindings de animação/física do `motion/react` (nunca estilização estática ad-hoc nem concatenação com texto de usuário);
  - fonte só auto-hospedada (`@fontsource-variable`, subset latin, versão exata); nada de Google Fonts, CDN ou imagem externa.
- **Só tokens semânticos** (`bg-superficie`, `text-texto`, `border-borda-campo`…). Hex direto em componente é erro.
- **Contraste WCAG AA ou melhor:** nunca texto amarelo sobre fundo claro; bloco amarelo leva texto azul-marinho (`#133A68`) ou verde floresta em negrito. Trocou token, refaça a tabela da IDENTIDADE e o `identidade.test.ts`.
- **Suíço Moderno (Linear/Apple) nas 4 paletas × 2 modos:**
  - Profundidade por **escada de 4 degraus de superfície tonal + hairlines translúcidas (`0.5px–1px`)** em vez de bordas duras ou sombras pesadas;
  - **Escada tipográfica de 4 níveis** (principal, secundário, mudo, sutil), pesos intermediários (`510`/`590` na fonte variável), *sentence case* sem caixa alta excessiva; números sempre com `tabular-nums`;
  - **Cor racionada:** cor de marca e status como sinais cirúrgicos (ponto de etiqueta, anel de foco, interruptor, indicador ativo);
  - Cantos firmes de 4, 6 e 8px (nunca acima de 12), sem gradiente decorativo, sem emoji, ícone `lucide-react` com rótulo.
- **Regra Máxima da Dopamina & Física Tátil:** toda interação central (arrastar e despejar card entre colunas, marcar checklist, disparar `Ctrl+K`, trocar aba/modo/tema, criar/editar etiqueta) entrega prazer tátil imediato — física de mola amortecida (`motion/react`), peso ao pegar/soltar, deslocamento real dos elementos vizinhos (`layout`), pressão `scale(0.97)` e hover protegido por `@media (any-hover: hover)` — sempre desligável por `prefers-reduced-motion: reduce` (`<MotionConfig reducedMotion="user">` + `useReducedMotion()`).
- **Marca:** Base30 é o hub; Flow30 é o módulo de demandas. Módulos futuros (Atende30, Fiscal30, Radar30, Eixo30) aparecem desativados com "Em breve", sem rota. Só a interface muda de nome: banco e `/mesa/*` ficam.
- **Sem redundância e sem item morto:** o mesmo controle não aparece na sidebar e na barra da página, e a navegação de trabalho não tem item "Em breve" (módulos futuros ficam no seletor de módulos).
- **Paletas:** 4 paletas × 2 modos (`data-paleta`), todas AA ou melhor no `identidade.test.ts`. O amarelo `#FFD000` fica nos 5%: botão principal, filete do item ativo e alertas; avatar nunca é amarelo.
- **Os dois temas e as 4 paletas, sem piscar:** toda tela é conferida em Claro e em Escuro e em pelo menos duas paletas; o tema inicial vem de `/assets/tema-inicial.js`.
- **Armazenamento no navegador:** só as preferências de tema e de paleta, em `src/tema.ts` (chaves `gabinete.tema` e `gabinete.paleta`, só com os valores válidos). Nenhum token, dado de usuário ou de cidadão vai para `localStorage`, `sessionStorage` ou IndexedDB.
- **Acessibilidade:** HTML nativo primeiro, foco visível, ordem de Tab lógica, rótulo em todo campo e ícone.

## Ao terminar

- Componente novo ou mudado: atualize `COMPONENTES.md` no mesmo PR.
- Rode `pnpm tipos`, `pnpm test` e `pnpm build` no `apps/web` e confira a tela no compose local, nos dois temas, com o
  console sem erro de CSP.
