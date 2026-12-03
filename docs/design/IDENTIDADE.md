# Identidade visual da interface (Mandato OS)

Constituição visual do `apps/web`. Vale para toda tela e todo componente, junto com
[COMPONENTES.md](COMPONENTES.md) e a CSP estrita do BFF. Inspirada na identidade da campanha. Quando sair o manual
final da marca, mudam os **valores** dos tokens em `apps/web/src/estilo.css`; os componentes não mudam.

## 1. Princípio

Ferramenta de trabalho pesado, não vitrine. A pessoa passa o dia na Mesa: a interface tem que ser densa, legível,
previsível e calma. Nada de "cara de IA":

- sem gradiente decorativo, sem brilho, sem vidro fosco;
- sem sombra difusa: superfícies se separam por **borda de 1px** e por degrau de cor. A única sombra é a do
  **cartão do quadro** (`--sombra-cartao`, 1–2px, e `--sombra-cartao-alta` no hover) e a do painel flutuante do
  menu da conta, que precisam se destacar do que está atrás;
- cantos contidos: **4px** (campos, badges, botões) e **6px** (cards, painéis);
- sem emoji na interface (texto, botão, aviso, título). Ícone só de `lucide-react`, sempre com rótulo ou
  `aria-label`;
- sem ilustração genérica, mascote ou "hero" de marketing.

## 2. Paleta da campanha

| Nome | Hex | Uso |
| --- | --- | --- |
| Azul-marinho | `#0B2D6B` | Marca, ação primária no claro, texto sobre amarelo |
| Verde escuro | `#0A6A33` | Sucesso e confirmação no claro |
| Verde (escuro) | `#2BB866` | Sucesso no tema escuro |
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
| `--sucesso` | `#0A6A33` | `#2BB866` | Texto e borda de sucesso (no escuro, mais claro para passar de AA também sobre o cartão) |
| `--perigo` | `#B42318` | `#F97066` | Erro e ação destrutiva |
| `--link` | `#0B2D6B` | `#8DB4FF` | Link (sempre sublinhado) |
| `--foco` | `#0B2D6B` | `#FFD200` | Anel de foco |
| `--veu` | `#081122` | `#000000` | Véu atrás do `<dialog>` (usado a 60%): escuro nos dois temas, para separar o diálogo da tela |

#### Camadas e sinais da Mesa

O quadro tem três camadas reais: **canvas** (fundo do quadro) < **trilho** (coluna) < **cartão**. A separação vem do
degrau de cor, da borda do cartão e da sombra curta; o texto passa de AA nas três.

| Token | Claro | Escuro | Para quê |
| --- | --- | --- | --- |
| `--canvas` | `#D6DEE9` | `#081122` | Fundo do quadro, atrás das colunas |
| `--trilho` | `#EDF1F6` | `#111E38` | Coluna do quadro; painel lateral do detalhe; trilho do `<progress>` |
| `--cartao` | `#FFFFFF` | `#1B2D52` | Cartão do quadro, lista de Minha fila |
| `--borda-cartao` | `#B9C3D2` | `#34497A` | Borda do cartão e das pílulas neutras (decorativa) |
| `--sombra-cartao`, `--sombra-cartao-alta` | azul-marinho a 10% e 14% | preto a 45% e 55% | Sombra do cartão (repouso e hover). Só no cartão e no menu da conta |
| `--estagio-backlog` | `#6B7890` | `#5E6F8C` | Filete e ponto da coluna Backlog (neutro) |
| `--estagio-a-fazer` | `#2563B0` | `#6EA8FE` | A fazer (azul); preenchimento do `<progress>` |
| `--estagio-andamento` | `#A37B00` | `#FFD200` | Em andamento (amarelo) |
| `--estagio-aguardando` | `#B45309` | `#F59E0B` | Aguardando terceiro (âmbar) |
| `--estagio-revisao` | `#4338CA` | `#A5B4FC` | Em revisão (azul royal) |
| `--estagio-encerrado` | `#0A6A33` | `#2BB866` | Encerrados (verde) |
| `--urgente` / `--sobre-urgente` | `#B42318` / `#FFFFFF` | `#B42318` / `#FFFFFF` | Pílula de prioridade Urgente |
| `--prioridade-media` / `--sobre-prioridade-media` | `#E3EBFA` / `#0B2D6B` | `#22396B` / `#C9D8FF` | Pílula de prioridade Média (azul suave) |
| `--perigo-suave` | `#FDECEA` | `#3A1418` | Fundo da pílula de prazo vencido (texto `--perigo`) |
| `--sucesso-suave` | `#E6F4EC` | `#0E2A1D` | Fundo das pílulas de concluído e checklist completo (texto `--sucesso`) |

#### Etiquetas da Mesa

Oito pares de fundo e texto, um por cor que a coordenação escolhe ao criar a etiqueta. O nome está **sempre** escrito
sobre a cor: a cor ajuda a achar, nunca é o único sinal. A borda da pílula é o próprio texto a 40% (`/40`, que o
Tailwind compila para `color-mix`), decorativa. O canto é o do campo (4px), para não confundir com as pílulas redondas
de prioridade e prazo. No claro, o amarelo usa o mesmo azul-marinho do `--sobre-destaque` (texto amarelo sobre fundo
claro é proibido).

| Cor | Claro (`--etiqueta-*` / `--sobre-etiqueta-*`) | Escuro |
| --- | --- | --- |
| `cinza` | `#E8ECF2` / `#3B475C` | `#2A3550` / `#D5DCE8` |
| `azul` | `#DCE8FB` / `#0B3F8C` | `#173A73` / `#C9DCFF` |
| `ciano` | `#D5F0EE` / `#0B5852` | `#0E4744` / `#B5EDE7` |
| `verde` | `#DDF2E4` / `#0A5A2B` | `#12432A` / `#B8EBC9` |
| `amarelo` | `#FFF1B3` / `#0B2D6B` | `#4A3D00` / `#FFE580` |
| `laranja` | `#FDE4CF` / `#8A3B05` | `#4D2A0D` / `#FFD0A8` |
| `vermelho` | `#FBDDDA` / `#9B1C12` | `#4F1A17` / `#FFC9C3` |
| `roxo` | `#EAE2FB` / `#4C2A9E` | `#33245F` / `#DCCFFF` |

Prioridade: **Urgente** vermelho cheio, **Alta** amarelo (`--destaque` com `--sobre-destaque`), **Média** azul suave,
**Baixa** neutra (só borda). Prazo: vencido em `--perigo`, de hoje a 2 dias em amarelo, concluído em verde, o resto
neutro. Filetes de estágio, pontos e bordas são sinal secundário: a coluna sempre tem o nome escrito.

### Contraste (WCAG 2.2 AA ou melhor), medido

| Par | Claro | Escuro |
| --- | --- | --- |
| `--texto` sobre `--superficie` | 17,4:1 | 16,0:1 |
| `--texto` sobre `--fundo` | 16,2:1 | 17,6:1 |
| `--texto-fraco` sobre `--superficie` | 7,2:1 | 8,2:1 |
| `--sobre-primaria` sobre `--primaria` | 13,1:1 | 9,0:1 |
| `--sobre-destaque` sobre `--destaque` | 9,0:1 | 9,0:1 |
| `--sucesso` sobre `--superficie` | 6,7:1 | 6,7:1 |
| `--perigo` sobre `--superficie` | 6,6:1 | 6,2:1 |
| `--link` sobre `--superficie` | 13,1:1 | 8,3:1 |
| `--borda-campo` sobre `--superficie` (não texto, mínimo 3:1) | 3,6:1 | 3,4:1 |
| `--foco` sobre `--fundo` (não texto, mínimo 3:1) | 12,2:1 | 13,0:1 |
| `--texto` sobre `--canvas` | 12,8:1 | 17,6:1 |
| `--texto-fraco` sobre `--canvas` | 5,3:1 | 9,0:1 |
| `--texto` sobre `--trilho` | 15,4:1 | 15,5:1 |
| `--texto-fraco` sobre `--trilho` | 6,3:1 | 7,9:1 |
| `--texto` sobre `--cartao` | 17,4:1 | 12,7:1 |
| `--texto-fraco` sobre `--cartao` | 7,2:1 | 6,5:1 |
| `--link` sobre `--cartao` | 13,1:1 | 6,6:1 |
| `--sucesso` sobre `--cartao` | 6,7:1 | 5,3:1 |
| `--perigo` sobre `--cartao` | 6,6:1 | 4,9:1 |
| `--sobre-urgente` sobre `--urgente` | 6,6:1 | 6,6:1 |
| `--sobre-prioridade-media` sobre `--prioridade-media` | 10,9:1 | 7,9:1 |
| `--perigo` sobre `--perigo-suave` | 5,8:1 | 5,8:1 |
| `--sucesso` sobre `--sucesso-suave` | 5,9:1 | 6,0:1 |
| `--foco` sobre `--canvas` / `--cartao` (não texto) | 9,7:1 / 13,1:1 | 13,0:1 / 9,4:1 |
| `--sobre-etiqueta-cinza` sobre `--etiqueta-cinza` | 7,9:1 | 8,8:1 |
| `--sobre-etiqueta-azul` sobre `--etiqueta-azul` | 8,1:1 | 8,0:1 |
| `--sobre-etiqueta-ciano` sobre `--etiqueta-ciano` | 6,9:1 | 8,1:1 |
| `--sobre-etiqueta-verde` sobre `--etiqueta-verde` | 7,1:1 | 8,5:1 |
| `--sobre-etiqueta-amarelo` sobre `--etiqueta-amarelo` | 11,5:1 | 8,6:1 |
| `--sobre-etiqueta-laranja` sobre `--etiqueta-laranja` | 6,3:1 | 9,0:1 |
| `--sobre-etiqueta-vermelho` sobre `--etiqueta-vermelho` | 6,4:1 | 9,6:1 |
| `--sobre-etiqueta-roxo` sobre `--etiqueta-roxo` | 7,9:1 | 9,2:1 |

Item marcado do checklist: `--texto` com `opacity-60` e riscado dá 4,6:1 no claro (sobre `--superficie`); não
use `--texto-fraco` com opacidade, que cai abaixo de AA.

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

- Só transição CSS de **120–150ms** em cor, borda, opacidade e sombra. Sem mola, sem parallax.
- Duas exceções contidas: o cartão do quadro sobe **1px** no hover (com a sombra alta), e o `<dialog>` abre em
  150ms (opacidade e 6px de deslocamento, utilitário `abre-suave` com `@keyframes` no `estilo.css`).
- `prefers-reduced-motion: reduce` desliga as transições, o deslocamento do hover e a abertura do diálogo.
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
