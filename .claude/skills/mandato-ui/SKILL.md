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

- **CSP estrita do BFF** (`script-src 'self'; style-src 'self'; font-src 'self'`, sem `'unsafe-inline'`):
  - nada de `<script>` inline, `style=`, `<style>` injetado, `dangerouslySetInnerHTML` nem `eval`;
  - fonte só auto-hospedada (`@fontsource-variable`, subset latin, versão exata); nada de Google Fonts, CDN ou imagem
    externa;
  - biblioteca de animação ou de posicionamento que injete estilo ou script não entra. Valide no navegador real
    (console sem violação de CSP) antes de propor.
- **Só tokens semânticos** (`bg-superficie`, `text-texto`, `border-borda-campo`…). Hex direto em componente é erro.
- **Contraste WCAG AA ou melhor:** nunca texto amarelo sobre fundo claro; bloco amarelo leva texto azul-marinho
  (`#133A68`) ou verde floresta em negrito. Trocou token, refaça a tabela da IDENTIDADE e o `identidade.test.ts`.
- **Estética editorial suíça:** borda nítida de 1px, cantos de 4, 6 e 8px (nunca acima de 12), sombra ultra sutil só no
  cartão e no que flutua, sem gradiente, sem emoji, ícone `lucide-react` com rótulo. Micro-rótulos em caixa alta, 11px,
  negrito, tracking `0.08em`; números com `tabular-nums`.
- **Marca:** Base30 é o hub; Flow30 é o módulo de demandas. Módulos futuros (Atende30, Fiscal30, Radar30, Eixo30)
  aparecem desativados com "Em breve", sem rota. Só a interface muda de nome: banco e `/mesa/*` ficam.
- **Movimento:** só CSS, nas curvas e durações do playbook (120ms hover, 180ms popover, 240ms gaveta), tudo desligado em
  `prefers-reduced-motion`. Sem biblioteca de animação.
- **Sem redundância e sem item morto:** o mesmo controle não aparece na sidebar e na barra da página, e a navegação
  de trabalho não tem item "Em breve" (módulos futuros ficam no seletor de módulos).
- **Paletas:** 4 paletas × 2 modos (`data-paleta`), todas AA ou melhor no `identidade.test.ts`. O amarelo `#FFD000` fica
  nos 5%: botão principal, filete do item ativo e alertas; avatar nunca é amarelo.
- **Os dois temas e as 4 paletas, sem piscar:** toda tela é conferida em Claro e em Escuro e em pelo menos duas paletas; o tema inicial vem de
  `/assets/tema-inicial.js`.
- **Armazenamento no navegador:** só as preferências de tema e de paleta, em `src/tema.ts` (chaves `gabinete.tema` e
  `gabinete.paleta`, só com os valores válidos). Nenhum token,
  dado de usuário ou de cidadão vai para `localStorage`, `sessionStorage` ou IndexedDB.
- **Acessibilidade:** HTML nativo primeiro, foco visível, ordem de Tab lógica, rótulo em todo campo e ícone.

## Ao terminar

- Componente novo ou mudado: atualize `COMPONENTES.md` no mesmo PR.
- Rode `pnpm tipos`, `pnpm test` e `pnpm build` no `apps/web` e confira a tela no compose local, nos dois temas, com o
  console sem erro de CSP.
