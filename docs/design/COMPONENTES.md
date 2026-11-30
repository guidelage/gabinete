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
| `Shell` | `shell.tsx` | — | Cabeçalho institucional (`<header>`, nome do sistema e o `ThemeToggle`), link "Pular para o conteúdo" como primeiro foco e `<main id="conteudo">` |

## O que ainda não entra

- **Dialog, Popover, Select, Tooltip e Dropdown** (Radix ou outra): entram só quando uma tela precisar, cada um
  validado no navegador contra a CSP. Primitivas posicionadas mexem em `element.style` pelo CSSOM, que a CSP permite,
  mas algumas dependências (trava de rolagem do Dialog, por exemplo) podem injetar um `<style>` na página, que a
  `style-src 'self'` bloqueia. A regra é a mesma para todas: nada de `'unsafe-inline'`; se a primitiva exigir, ela
  não entra.
- Telas da Mesa e a rota de membros elegíveis: PR #23.
