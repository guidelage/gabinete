# Identidade visual da interface (Mandato OS)

Constituição visual do `apps/web`. Vale para toda tela e todo componente, junto com
[COMPONENTES.md](COMPONENTES.md) e a CSP estrita do BFF. Inspirada na identidade da campanha. Quando sair o manual
final da marca, mudam os **valores** dos tokens em `apps/web/src/estilo.css`; os componentes não mudam.

## 1. Princípio

Ferramenta de trabalho pesado, não vitrine. A pessoa passa o dia na Mesa: a interface tem que ser densa, legível,
previsível e calma. Nada de "cara de IA":

- sem gradiente decorativo, sem brilho, sem vidro fosco;
- sem sombra difusa: superfícies se separam por **borda de 1px**;
- cantos contidos: **4px** (campos, badges, botões) e **6px** (cards, painéis);
- sem emoji na interface (texto, botão, aviso, título). Ícone só de `lucide-react`, sempre com rótulo ou
  `aria-label`;
- sem ilustração genérica, mascote ou "hero" de marketing.

## 2. Paleta da campanha

| Nome | Hex | Uso |
| --- | --- | --- |
| Azul-marinho | `#0B2D6B` | Marca, ação primária no claro, texto sobre amarelo |
| Verde escuro | `#0A6A33` | Sucesso e confirmação no claro |
| Verde (escuro) | `#1FA356` | Sucesso no tema escuro |
| Amarelo | `#FFD200` | Destaque e foco no escuro; ação primária no escuro. **Nunca texto sobre claro** |
| Off-white | `#F5F7FA` | Fundo do tema claro; texto do tema escuro |
| Azul-noite | `#081122` | Fundo do tema escuro |

## 3. Tokens semânticos

Componentes usam **só** os tokens (classes do Tailwind ligadas a eles: `bg-fundo`, `text-texto`, `border-borda`…),
nunca o hex direto. Os valores ficam em `apps/web/src/estilo.css`, em `:root` (claro) e `[data-tema="escuro"]`.

| Token | Claro | Escuro | Para quê |
| --- | --- | --- | --- |
| `--fundo` | `#F5F7FA` | `#081122` | Fundo da página |
| `--superficie` | `#FFFFFF` | `#0F1B33` | Cards, painéis, campos |
| `--texto` | `#0E1A2E` | `#F5F7FA` | Texto principal |
| `--texto-fraco` | `#4A5872` | `#A9B4C6` | Texto secundário, rótulos |
| `--borda` | `#D5DBE5` | `#26344F` | Borda decorativa (card, separador) |
| `--borda-campo` | `#7A879C` | `#5E6F8C` | Borda de campo e controle (precisa de 3:1) |
| `--primaria` | `#0B2D6B` | `#FFD200` | Fundo da ação primária |
| `--sobre-primaria` | `#FFFFFF` | `#0B2D6B` | Texto sobre `--primaria` |
| `--destaque` | `#FFD200` | `#FFD200` | Faixa ou badge de destaque |
| `--sobre-destaque` | `#0B2D6B` | `#0B2D6B` | Texto sobre `--destaque` |
| `--sucesso` | `#0A6A33` | `#1FA356` | Texto e borda de sucesso |
| `--perigo` | `#B42318` | `#F97066` | Erro e ação destrutiva |
| `--link` | `#0B2D6B` | `#8DB4FF` | Link (sempre sublinhado) |
| `--foco` | `#0B2D6B` | `#FFD200` | Anel de foco |

### Contraste (WCAG 2.2 AA ou melhor), medido

| Par | Claro | Escuro |
| --- | --- | --- |
| `--texto` sobre `--superficie` | 17,4:1 | 16,0:1 |
| `--texto` sobre `--fundo` | 16,2:1 | 17,6:1 |
| `--texto-fraco` sobre `--superficie` | 7,2:1 | 8,2:1 |
| `--sobre-primaria` sobre `--primaria` | 13,1:1 | 9,0:1 |
| `--sobre-destaque` sobre `--destaque` | 9,0:1 | 9,0:1 |
| `--sucesso` sobre `--superficie` | 6,7:1 | 5,3:1 |
| `--perigo` sobre `--superficie` | 6,6:1 | 6,2:1 |
| `--link` sobre `--superficie` | 13,1:1 | 8,3:1 |
| `--borda-campo` sobre `--superficie` (não texto, mínimo 3:1) | 3,6:1 | 3,4:1 |
| `--foco` sobre `--fundo` (não texto, mínimo 3:1) | 12,2:1 | 13,0:1 |

Regras rígidas:

- **Proibido texto amarelo sobre fundo claro** (`#FFD200` sobre branco dá 1,45:1).
- **Bloco amarelo sempre com texto azul-marinho** (`--sobre-destaque`, 9,0:1). Verde escuro sobre amarelo dá 4,6:1:
  só para texto de 18px ou mais, ou em negrito a partir de 14px.
- A borda decorativa (`--borda`) não passa de 3:1 e por isso **nunca** é o único limite de um campo ou controle:
  campo usa `--borda-campo`.
- Cor nunca é o único sinal: erro tem texto, status tem rótulo.
- Trocou um valor de token? O `apps/web/src/identidade.test.ts` refaz a conta e reprova abaixo do mínimo; atualize
  a tabela acima no mesmo PR.

## 4. Tipografia

- **Manrope** (variável, 200–800), auto-hospedada por `@fontsource-variable/manrope`. A CSP só aceita fonte da mesma
  origem (`font-src 'self'`): nada de Google Fonts nem CDN.
- Tamanho-base 16px, altura de linha 1,5. Títulos em 600–700, sem caixa alta.
- **Etiquetas** (rótulo de seção, cabeçalho de coluna, badge): caixa alta, 12px, peso 600, `tracking` de `0.06em`.
- **Números** (prazos, contagens, versões, protocolos): `tabular-nums`, para alinhar em coluna.

## 5. Movimento

- Só transição CSS de **120–150ms** em cor, borda e opacidade. Sem animação de entrada, sem mola, sem parallax.
- `prefers-reduced-motion: reduce` desliga as transições.
- Fora do projeto: Framer Motion, `animate-ui`, `reactbits` e qualquer biblioteca de animação.

## 6. Tema claro e escuro

- Os dois temas são obrigatórios e de primeira classe: toda tela é conferida nos dois.
- Sem escolha salva (primeiro acesso, ou depois do logout), o tema segue `prefers-color-scheme` e acompanha a mudança
  do sistema. O botão do cabeçalho (ícone de Sol ou Lua, discreto, para não competir com a ação primária) alterna
  direto entre **claro** e **escuro** e grava a escolha; a partir daí o sistema não muda mais o tema.
- Sem piscar no reload: `/assets/tema-inicial.js`, um arquivo estático da mesma origem, aplica o tema antes do
  primeiro desenho. Não há script inline.
- A escolha fica no `localStorage`, na chave `gabinete.tema`: o botão grava `claro` ou `escuro` (a leitura também
  aceita `sistema`; qualquer outro valor é ignorado). É a única
  exceção de armazenamento no navegador (ver STRIDE T7 e a regra do Semgrep `gabinete-storage-so-tema`). O logout
  manda `Clear-Site-Data: "storage"` e apaga a escolha: depois de sair, volta a seguir o sistema.
