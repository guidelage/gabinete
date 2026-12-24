# Identidade visual da interface (Base30)

Constituição visual do `apps/web`. Vale para toda tela e todo componente, junto com
[COMPONENTES.md](COMPONENTES.md), o playbook de movimento e acabamento em
[REFERENCIAS-COMPONENTES.md](REFERENCIAS-COMPONENTES.md), o catálogo oficial de motion em
[CATALOGO-MOTION.md](CATALOGO-MOTION.md) e a CSP cirúrgica do BFF ([ADR 0014](../adr/0014-csp-style-src-attr-e-motion.md)). A fonte primária da marca é a skill
[`identidade-visual-costenaro`](../../.claude/skills/identidade-visual-costenaro/SKILL.md) (paleta, tipografia,
geometria e tokens); este documento registra como ela foi aplicada ao `apps/web` e as regras de engenharia que
vencem qualquer decisão de estilo: `script-src 'self'`, `style-src-elem 'self'` (zero `<style>` injetado e zero `<script>`
inline), `style-src-attr 'unsafe-inline'` exclusivo para física/layout do `motion/react`, tema claro e escuro sem piscar,
e WCAG AA ou melhor. Os valores dos tokens ficam em `apps/web/src/estilo.css`; os componentes só usam os tokens.

## 1. Princípio — Suíço Moderno (Linear/Apple) + Regra Máxima da Dopamina

Ferramenta de trabalho pesado, não vitrine. A pessoa passa o dia no Flow30: a interface tem que ser densa, legível,
previsível, calma e **fisicamente prazerosa de operar**, evoluindo o editorial suíço legislativo com princípios do
**Suíço Moderno (Linear/Apple)** aplicados às 4 paletas × 2 modos do Base30:

- **Profundidade por escada tonal de 4 degraus + hairlines translúcidas (`0.5px–1px`):** canvas → trilho → superfície/cartão
  → flutuante (popover/diálogo), separados por degrau de luminosidade e bordas finas, nunca bordas duras nem sombras pesadas;
- **Escada tipográfica de 4 níveis e pesos intermediários:** principal (`--texto`), secundário (`--texto-fraco`), mudo e
  sutil; uso de pesos intermediários (`510` / `590` na fonte variável Inter) e *sentence case* sem caixa alta excessiva;
- **Cor racionada:** cor de marca e status como sinais cirúrgicos (ponto de etiqueta, anel de foco, interruptor, indicador
  ativo, CTA principal) — nada de pintura espalhada;
- **Regra Máxima da Dopamina & Física Tátil:** toda interação central (arrastar e despejar card entre colunas, marcar
  checklist, disparar `Ctrl+K`, trocar aba/modo, criar/editar etiqueta) entrega prazer tátil imediato — física de mola
  amortecida (`motion/react`), peso ao pegar/soltar, deslocamento real dos elementos vizinhos (`layout`), pressão
  `scale(0.97)` em controles compactos e hover protegido por `@media (any-hover: hover)` — sempre desligável por
  `prefers-reduced-motion: reduce`;
- **Sem "cara de IA":** sem gradiente decorativo, sem brilho, sem vidro fosco, sem emoji na interface (ícone só de
  `lucide-react`, sempre com rótulo ou `aria-label`), sem ilustração genérica ou mascote; cantos firmes (**4px** botão e
  badge, **6px** campo, **8px** cartão/painel/diálogo, nunca acima de 12px).

## 2. Arquitetura da marca

| Nível | Nome | Papel |
| --- | --- | --- |
| Marca-mãe (hub) | **Base30** | O sistema como um todo. Substitui "Mandato OS" na interface, no `<title>` e nos metadados |
| Módulo ativo | **Flow30** | Gestão de demandas: Quadro, Tabela e Minha fila (a antiga "Mesa") |
| Módulos futuros | **Atende30** (Atendimento), **Fiscal30** (Fiscalização), **Radar30** (Legislativo), **Eixo30** (Iniciativas) | Aparecem só no seletor de módulos (App Switcher), desativados e com o selo "Em breve". Nunca no menu de trabalho; sem link e sem rota quebrada |
| Utilitários | Minha fila, Perfil (conta, foto, nome, `@handle`, áreas e papéis) | Sem "30" no nome |

O "30" é discreto: numeral tabular em cor secundária, destacado só no item ativo. A marca (`MarcaBase30`) é um SVG
geométrico puro, em duas versões (completa, com ícone e nome; compacta, só o ícone) e também em
`public/assets/favicon.svg`.

Fica fora desta mudança: o nome do schema `mesa` no banco, as rotas `/mesa/*` da API e o hash `#/mesa`. A renomeação
é só de interface e de documentação.

## 3. Paleta oficial

| Nome | Hex | Uso |
| --- | --- | --- |
| Azul-marinho | `#133A68` | Estrutura, menu lateral, ação primária no claro, cartão no escuro |
| Azul-marinho escuro | `#0C2645` | Item ativo do menu, superfícies do tema escuro |
| Azul-marinho suave | `#E6EEF7` | Prioridade Média, etiqueta azul, seleção |
| Verde floresta | `#0A6230` | Sucesso e confirmação no claro, o "30" da marca sobre fundo claro |
| Verde escuro | `#064722` | Reforço de contraste e hover de ação secundária |
| Verde suave | `#E8F4ED` | Etiqueta verde, fundo de concluído |
| Amarelo ouro | `#FFD000` | Filete de 4px, selo, foco no escuro, ação primária no escuro. **Nunca texto sobre claro** (1,47:1) |
| Ouro de texto | `#9A7B00` | Só ícone e micro-rótulo sobre branco (4,0:1: não serve para texto corrido) |
| Ouro suave | `#FFF9DB` | Referência da skill; a interface usa `--etiqueta-amarelo` |
| Canvas | `#F8F9FA` | Fundo do tema claro |
| Superfície | `#FFFFFF` | Cartão, painel, campo |
| Azul-noite | `#081122` | Fundo do tema escuro |

Proporção de referência (regra 65-20-10-5): 65% neutros, 20% azul-marinho, 10% verde, 5% amarelo.

## 4. Tokens semânticos

Componentes usam **só** os tokens (classes do Tailwind ligadas a eles: `bg-fundo`, `text-texto`,
`border-borda`…), nunca o hex direto. Os valores ficam em `apps/web/src/estilo.css`, em `:root` (claro) e
`[data-tema="escuro"]`.

| Token | Claro | Escuro | Para quê |
| --- | --- | --- | --- |
| `--fundo` | `#F8F9FA` | `#081122` | Fundo da página |
| `--superficie` | `#FFFFFF` | `#0C2645` | Painéis, campos, diálogos |
| `--texto` | `#0F172A` | `#F8FAFC` | Texto principal |
| `--texto-fraco` | `#475569` | `#B6C2D6` | Texto secundário, rótulos |
| `--borda` | `#E2E8F0` | `#1F3A63` | Borda decorativa (separador) |
| `--borda-campo` | `#64748B` | `#7C8DAA` | Borda de campo e controle (precisa de 3:1) |
| `--primaria` | `#133A68` | `#FFD000` | Fundo da ação primária (o "Novo card"; no escuro, o amarelo reservado a ele) |
| `--sobre-primaria` | `#FFFFFF` | `#133A68` | Texto sobre `--primaria` |
| `--destaque` | `#FFD000` | `#FFD000` | Atenção: prioridade Alta, SLA em atenção, botão `destaque`. Não muda com a paleta |
| `--sobre-destaque` | `#133A68` | `#133A68` | Texto sobre `--destaque` (sempre em negrito no botão) |
| `--sucesso` | `#0A6230` | `#4ADE80` | Texto e borda de sucesso |
| `--perigo` | `#B91C1C` | `#FF8A80` | Erro e ação destrutiva |
| `--link` | `#133A68` | `#9DBFFF` | Link (sempre sublinhado) |
| `--foco` | `#133A68` | `#FFD000` | Anel de foco |
| `--veu` | `#081122` | `#000000` | Véu atrás do `<dialog>` (a 60%) |
| `--marca-azul`, `--marca-ouro`, `--marca-verde` | `#133A68`, `#FFD000`, `#0A6230` | iguais | Cores fixas da marca (a `MarcaBase30` e as amostras do painel Temas); não mudam com o tema nem com a paleta |
| `--marca-grafite`, `--marca-indigo`, `--marca-novo-azul`, `--marca-novo-laranja` | `#18181B`, `#818CF8`, `#0B2545`, `#F36C21` | iguais | Só as amostras de cor do painel Temas |
| `--marca-sup-marinho`, `--marca-sup-floresta`, `--marca-sup-grafite`, `--marca-sup-novo` | `#E6EEF7`, `#E8F4ED`, `#E4E4E7`, `#FFF1E8` | iguais | A 3ª faixa (superfície) da amostra de cada paleta no painel Temas |
| `--selecao` | `#E6EEF7` (Marinho) | `#173A73` (Marinho) | Fundo de item selecionado ou marcado (filtro, lista, aba de visão). Um valor por paleta e modo; texto e link sobre ele passam de 4,5:1 |
| `--acento` / `--sobre-acento` | `#FFD000` / `#133A68` | `#FFD000` / `#133A68` | O acento da paleta: filete de 3px (barra reta) do item ativo do menu, o "30" do item ativo, foco do menu. **Muda com a paleta** (o amarelo de atenção, `--destaque`, é outro token e não muda) |
| `--avatar` / `--sobre-avatar` | `#133A68` / `#FFFFFF` | `#2C5088` / `#FFFFFF` | Fundo do avatar com iniciais. No escuro é azul elevado, nunca o amarelo |

#### Menu lateral

| Token | Claro | Escuro | Para quê |
| --- | --- | --- | --- |
| `--menu` | `#133A68` | `#0C2645` | Fundo do menu lateral e do painel de entrada |
| `--menu-ativo` | `#0C2645` | `#081122` | Item ativo (com filete de 3px em `--marca-ouro`) |
| `--sobre-menu` | `#FFFFFF` | `#FFFFFF` | Texto do menu |
| `--sobre-menu-fraco` | `#C9D4E3` | `#B6C2D6` | Item inativo e texto secundário do menu |

#### Camadas e sinais do Flow30

O quadro tem três camadas reais: **canvas** (fundo do quadro) < **trilho** (coluna) < **cartão**. No claro o degrau
de cor é curto de propósito (editorial plano): quem separa é a borda nítida de 1px. No escuro as três camadas são bem
marcadas (`#081122`, `#0C2645`, `#133A68`).

| Token | Claro | Escuro | Para quê |
| --- | --- | --- | --- |
| `--canvas` | `#F8F9FA` | `#081122` | Fundo do quadro, atrás das colunas |
| `--trilho` | `#F1F5F9` | `#0C2645` | Coluna do quadro; painel lateral do detalhe; trilho do `<progress>` |
| `--cartao` | `#FFFFFF` | `#133A68` | Cartão do quadro, lista de Minha fila |
| `--borda-cartao` | `#CBD5E1` | `#2C5088` | Borda do cartão e das pílulas neutras (decorativa) |
| `--sombra-cartao`, `--sombra-cartao-alta` | azul-noite a 4% e 8% | preto a 45% e 55% | Sombra do cartão (repouso e hover) |
| `--estagio-backlog` | `#64748B` | `#7C8DAA` | Filete e ponto da coluna Backlog (neutro) |
| `--estagio-a-fazer` | `#2563EB` | `#6EA8FE` | A fazer (azul); preenchimento do `<progress>` |
| `--estagio-andamento` | `#9A7B00` | `#FFD000` | Em andamento (ouro) |
| `--estagio-aguardando` | `#B45309` | `#F59E0B` | Aguardando terceiro (âmbar) |
| `--estagio-revisao` | `#4338CA` | `#A5B4FC` | Em revisão (azul royal) |
| `--estagio-encerrado` | `#0A6230` | `#4ADE80` | Encerrados (verde) |
| `--urgente` / `--sobre-urgente` | `#B91C1C` / `#FFFFFF` | `#B91C1C` / `#FFFFFF` | Pílula de prioridade Urgente |
| `--prioridade-media` / `--sobre-prioridade-media` | `#E6EEF7` / `#133A68` | `#22396B` / `#C9D8FF` | Pílula de prioridade Média |
| `--perigo-suave` | `#FEF2F2` | `#3A1418` | Fundo da pílula de prazo vencido (texto `--perigo`) |
| `--sucesso-suave` | `#E8F4ED` | `#0E2A1D` | Fundo das pílulas de concluído e checklist completo (texto `--sucesso`) |

#### Eixos de dados do Cockpit (PR #83)

Uma cor por **origem do número** no Cockpit, para o painel não ficar monocromático (principalmente nos temas escuros). São 8 eixos × 2 tons, em `estilo.css` (iguais nos blocos claro, escuro e escuro do sistema):

| Eixo | Fonte | Claro (tema) | Escuro (tema) e `-vivo` |
| --- | --- | --- | --- |
| `--eixo-social` | SOCIAL | `#a21caf` | `#f0abfc` |
| `--eixo-crm` | CRM30 | `#1d4ed8` | `#7db3ff` |
| `--eixo-disk` | DISK30 | `#0a6230` | `#4ade80` |
| `--eixo-flow` | FLOW30 | `#4338ca` | `#a5b4fc` |
| `--eixo-fiscal` | FISCAL30 | `#b45309` | `#fbbf24` |
| `--eixo-imprensa` | IMPRENSA | `#0e7490` | `#67e8f9` |
| `--eixo-agenda` | AGENDA | `#4d7c0f` | `#bef264` |
| `--eixo-tse` | TSE | `#be123c` | `#fda4af` |

`--eixo-*` muda com o modo (600 no claro, 400 no escuro) e vale 4,5:1 sobre `--cartao` e `--superficie` (texto: Total das tabelas) e 3:1 sobre `--trilho`. `--eixo-*-vivo` é fixo e vale 4,5:1 sobre `--cartao-invertido` nas 4 paletas × 2 modos (número grande do KPI, barra e ponto). Tudo conferido em `identidade.test.ts`. A cor é sinal: o nome da fonte e o número vão escritos.

**Redes sociais.** Indicador de uma rede (chave `instagram_*`, `youtube_*`, `tiktok_*` ou `x_*`, e as linhas da aba Digital) não usa o eixo SOCIAL: usa a **cor da própria rede**, com os tokens `--serie-*` que a tela Redes já usa. Instagram rosa/roxo (`#a21caf` no claro, `#e879f9` no escuro), YouTube vermelho (`#dc2626`, `#f87171`), TikTok ciano (`#0e7490`, `#67e8f9`) e X cinza (`#475569`, `#cbd5e1`). Cada um tem o par `--serie-*-vivo` (fixo) para o número no cartão invertido: 4,5:1 sobre `--cartao-invertido` nas 4 paletas × 2 modos, no `identidade.test.ts`. O nome da rede vai sempre escrito.

#### Etiquetas

Oito pares de fundo e texto, um por cor que a coordenação escolhe ao criar a etiqueta. O nome está **sempre** escrito
sobre a cor: a cor ajuda a achar, nunca é o único sinal. A borda da pílula é o próprio texto a 40%, decorativa. O
canto é o do campo (4px), para não confundir com as pílulas redondas de prioridade e prazo. No claro, o amarelo usa o
mesmo azul-marinho do `--sobre-destaque` (texto amarelo sobre fundo claro é proibido); azul e verde seguem a paleta da
marca.

| Cor | Claro (`--etiqueta-*` / `--sobre-etiqueta-*`) | Escuro |
| --- | --- | --- |
| `cinza` | `#E8ECF2` / `#3B475C` | `#2A3550` / `#D5DCE8` |
| `azul` | `#E6EEF7` / `#133A68` | `#173A73` / `#C9DCFF` |
| `ciano` | `#D5F0EE` / `#0B5852` | `#0E4744` / `#B5EDE7` |
| `verde` | `#E8F4ED` / `#0A6230` | `#12432A` / `#B8EBC9` |
| `amarelo` | `#FFF1B3` / `#133A68` | `#4A3D00` / `#FFE580` |
| `laranja` | `#FDE4CF` / `#8A3B05` | `#4D2A0D` / `#FFD0A8` |
| `vermelho` | `#FBDDDA` / `#9B1C12` | `#4F1A17` / `#FFC9C3` |
| `roxo` | `#EAE2FB` / `#4C2A9E` | `#33245F` / `#DCCFFF` |

Prioridade: **Urgente** vermelho cheio, **Alta** amarelo (`--destaque` com `--sobre-destaque`), **Média** azul suave,
**Baixa** neutra (só borda). Prazo: vencido em `--perigo`, de hoje a 2 dias em amarelo, concluído em verde, o resto
neutro. Filetes de estágio, pontos e bordas são sinal secundário: a coluna sempre tem o nome escrito.

#### Paletas do Flow30

Quatro paletas, escolhidas em **Temas** (sidebar ou menu da conta), cada uma nos dois modos. O atributo `data-paleta`
no `<html>` vem de `/assets/tema-inicial.js` (sem piscar) e a escolha fica em `gabinete.paleta`, só com um dos quatro
valores (ver [`tema.ts`](../../apps/web/src/tema.ts) e a regra do Semgrep `gabinete-storage-so-tema`). A `marinho` é a
base descrita acima e não tem bloco; as outras sobrescrevem só o que muda, em `estilo.css`.

| Paleta | Modo | Menu e primária | Fundo e superfície | Acento |
| --- | --- | --- | --- | --- |
| **Costenaro Marinho** (padrão) | claro / escuro | `#133A68` / `#0C2645` (primária no escuro: ouro) | `#F8F9FA` e `#FFFFFF` / `#081122` e `#0C2645` | `#FFD000` |
| **Costenaro Floresta** | claro / escuro | `#0A6230` / `#0D2418` (primária no escuro: ouro) | `#F8F9FA` e `#FFFFFF` / `#07140D` e `#0D2418` | `#FFD000` |
| **Grafite** | claro / escuro | `#18181B` / `#131316` (primária no escuro: índigo claro) | `#F4F4F5` e `#FFFFFF` / `#0B0B0D` e `#131316` | `#818CF8` / `#A5B4FC` |
| **NOVO** | claro / escuro | `#0B2545` / `#0A1426` (primária: `#F36C21` nos dois, com texto azul-marinho) | `#F8F9FA` e `#FFFFFF` / `#070D1A` e `#0E1A30` | `#E85D0C` / `#F36C21` |

**NOVO (PR #40, no lugar da Terracota).** Laranja vibrante, azul-profundo e branco. O laranja **só marca ação, seleção, aba
ativa e foco, nunca status**: prazo, SLA e prioridade seguem em vermelho, âmbar e verde. Texto branco sobre `#F36C21`
reprova (3,01:1), então o laranja é **fundo com texto azul-marinho** (`#0B2545` sobre `#F36C21` = 5,11:1). Texto ou link
laranja sobre claro é `#B93C0A` (5,65:1 sobre branco); no escuro, `#FFA877` (9,2:1). O laranja como **linha** sobre claro
(filete, aba ativa) é `--acento` `#E85D0C` e o texto sobre ele é `#071A33` (4,98:1; o `#0B2545` do brief daria 4,40:1, por
isso o desvio). Quem tinha `terracota` salvo cai silenciosamente no Marinho (valor inválido é ignorado).

O teste `identidade.test.ts` roda **todos os pares de contraste** (texto, links, foco, menu, avatar, acento, SLA e as 8
etiquetas) nas **4 paletas × 2 modos**: 8 combinações, todas em AA ou melhor. Etiquetas, estágios e SLA usam os mesmos
valores em todas as paletas (o significado não muda com a paleta).

### Contraste (WCAG 2.2 AA ou melhor), medido

A tabela abaixo é a da paleta Marinho (a NOVO está logo depois). O `apps/web/src/identidade.test.ts` refaz a conta de todos os pares nas 4 paletas e nos dois temas e reprova abaixo do mínimo.

| Par | Claro | Escuro |
| --- | --- | --- |
| `--texto` sobre `--superficie` | 17,9:1 | 14,6:1 |
| `--texto` sobre `--fundo` | 16,9:1 | 18,0:1 |
| `--texto-fraco` sobre `--superficie` | 7,6:1 | 8,5:1 |
| `--texto-fraco` sobre `--fundo` | 7,2:1 | 10,5:1 |
| `--sobre-primaria` sobre `--primaria` | 11,5:1 | 7,8:1 |
| `--sobre-destaque` sobre `--destaque` | 7,8:1 | 7,8:1 |
| `--sucesso` sobre `--superficie` | 7,5:1 | 8,7:1 |
| `--perigo` sobre `--superficie` | 6,5:1 | 6,7:1 |
| `--link` sobre `--superficie` | 11,5:1 | 8,2:1 |
| `--borda-campo` sobre `--superficie` (não texto, mínimo 3:1) | 4,8:1 | 4,5:1 |
| `--foco` sobre `--fundo` (não texto, mínimo 3:1) | 10,9:1 | 12,8:1 |
| `--texto` sobre `--canvas` | 16,9:1 | 18,0:1 |
| `--texto-fraco` sobre `--canvas` | 7,2:1 | 10,5:1 |
| `--texto` sobre `--trilho` | 16,3:1 | 14,6:1 |
| `--texto-fraco` sobre `--trilho` | 6,9:1 | 8,5:1 |
| `--texto` sobre `--cartao` | 17,9:1 | 11,0:1 |
| `--texto-fraco` sobre `--cartao` | 7,6:1 | 6,4:1 |
| `--link` sobre `--cartao` | 11,5:1 | 6,2:1 |
| `--sucesso` sobre `--cartao` | 7,5:1 | 6,6:1 |
| `--perigo` sobre `--cartao` | 6,5:1 | 5,0:1 |
| `--sobre-urgente` sobre `--urgente` | 6,5:1 | 6,5:1 |
| `--sobre-prioridade-media` sobre `--prioridade-media` | 9,8:1 | 7,9:1 |
| `--perigo` sobre `--perigo-suave` | 5,9:1 | 7,1:1 |
| `--sucesso` sobre `--sucesso-suave` | 6,6:1 | 8,8:1 |
| `--foco` sobre `--canvas` / `--cartao` (não texto) | 10,9:1 / 11,5:1 | 12,8:1 / 7,8:1 |
| `--borda-campo` sobre `--cartao` / `--trilho` (não texto) | 4,8:1 / 4,3:1 | 3,4:1 / 4,5:1 |
| `--sobre-menu` sobre `--menu` / `--menu-ativo` | 11,5:1 / 15,2:1 | 15,2:1 / 18,9:1 |
| `--sobre-menu-fraco` sobre `--menu` / `--menu-ativo` | 7,6:1 / 10,2:1 | 8,5:1 / 10,5:1 |
| `--acento` sobre `--menu` / `--menu-ativo` (filete, não texto) | 7,8:1 / 10,4:1 | 10,4:1 / 12,8:1 |
| `--sobre-avatar` sobre `--avatar` | 11,5:1 | 8,0:1 |
| `--sobre-etiqueta-cinza` sobre `--etiqueta-cinza` | 7,9:1 | 8,8:1 |
| `--sobre-etiqueta-azul` sobre `--etiqueta-azul` | 9,8:1 | 8,0:1 |
| `--sobre-etiqueta-ciano` sobre `--etiqueta-ciano` | 6,9:1 | 8,1:1 |
| `--sobre-etiqueta-verde` sobre `--etiqueta-verde` | 6,6:1 | 8,5:1 |
| `--sobre-etiqueta-amarelo` sobre `--etiqueta-amarelo` | 10,1:1 | 8,6:1 |
| `--sobre-etiqueta-laranja` sobre `--etiqueta-laranja` | 6,3:1 | 9,0:1 |
| `--sobre-etiqueta-vermelho` sobre `--etiqueta-vermelho` | 6,4:1 | 9,6:1 |
| `--sobre-etiqueta-roxo` sobre `--etiqueta-roxo` | 7,9:1 | 9,2:1 |

Pares novos do #40, medidos na paleta **NOVO**: `--sobre-primaria` sobre `--primaria` 5,11:1 (claro) e 5,77:1 (escuro);
`--link` sobre `--superficie` 5,65:1 e 9,2:1; `--sobre-acento` sobre `--acento` 4,98:1 (claro); `--foco` sobre `--fundo`
14,6:1 e 13,2:1; `--texto` sobre `--selecao` 15,6:1 e 13,3:1; `--link` sobre `--selecao` (claro) 5,12:1. O `--acento` sobre
branco (3,50:1) só serve como linha, nunca como texto. O mesmo teste cobre o `--selecao` das 4 paletas nos dois modos.

Item marcado do checklist: `--texto` com `opacity-60` e riscado; não use `--texto-fraco` com opacidade, que cai
abaixo de AA.

Regras rígidas:

- **Proibido texto amarelo sobre fundo claro** (`#FFD000` sobre branco dá 1,47:1). O ouro de texto (`#9A7B00`, 4,0:1)
  serve só para ícone e micro-rótulo grande.
- **Bloco amarelo sempre com texto azul-marinho** (`--sobre-destaque`, 7,8:1) ou verde floresta em negrito (5,1:1,
  só a partir de 14px em negrito).
- A borda decorativa (`--borda`) não passa de 3:1 e por isso **nunca** é o único limite de um campo ou controle:
  campo usa `--borda-campo`.
- Cor nunca é o único sinal: erro tem texto, status tem rótulo, módulo futuro tem "Em breve".
- Trocou um valor de token? Atualize a tabela acima no mesmo PR; o teste reprova se o par cair abaixo do mínimo.

## 5. Tipografia

Três famílias variáveis, **auto-hospedadas** (pacotes `@fontsource-variable/*`, versão exata, só o subset `latin`,
que cobre o português). A CSP só aceita fonte da mesma origem (`font-src 'self'`): nada de Google Fonts nem CDN.

- **Plus Jakarta Sans** (`--font-display`): títulos e manchetes, pesos 700 e 800.
- **Inter** (`--font-sans`): corpo e interface, 400 a 600, `tabular-nums` em tabelas.
- **JetBrains Mono** (`--font-mono`): números de protocolo, códigos e o "30" da marca.
- Corpo em 14px com altura de linha 1,6. Títulos sem caixa alta, tracking levemente fechado.
- **Micro-rótulos** (seção, cabeçalho de coluna, badge): caixa alta, 11px, peso 700, `tracking` de `0.08em`
  (utilitário `etiqueta`).
- **Números** (prazos, contagens, versões): `tabular-nums`, para alinhar em coluna.

## 6. Movimento — Regra Máxima da Dopamina

O sistema completo (curvas `--ease-suave`, `--ease-out-expo`, `--ease-snappy`, as molas amortecidas em CSS `linear()` `--ease-mola-suave` e `--ease-mola-tatil`, as molas físicas do `motion/react` autorizadas pelo [ADR 0014](../adr/0014-csp-style-src-attr-e-motion.md) e as durações de 120ms a 260ms) e as receitas de acabamento estão em [REFERENCIAS-COMPONENTES.md](REFERENCIAS-COMPONENTES.md), e os presets oficiais de mola (`follow`, `settle`, `soft`, `lead`/`trail`, `pop`, `fade`, `stagger`) junto com o catálogo de peças em 3 faixas moram em [CATALOGO-MOTION.md](CATALOGO-MOTION.md). Em resumo:

- **CSS moderno + `motion/react` (ADR 0014):** visual estático 100% em classes e tokens (`0 <style>` injetado, `0 <script>` inline); `motion/react` (via `style-src-attr 'unsafe-inline'`) alimenta física de mola interrompível, layout FLIP (`layout` / `AnimatePresence`) no Kanban, `CommandButton` (`Ctrl+K`) com teclas reativas (`useMotionValue` + `useSpring`) e indicadores segmentados deslizantes (`layoutId`).
- Micro-interações táteis: `--dur-micro` (120ms), `--dur-toque` (150ms), pressão `active:scale-[0.97]` e hover protegido por `@media (any-hover: hover)`; popovers com `@starting-style` (`--dur-popover` 180ms), diálogos e gavetas com `@starting-style` + `transition-behavior: allow-discrete` (`--dur-gaveta` 240ms na abertura, `--dur-saida` 160ms no fechamento), toasts empilhados (`--dur-aviso` 260ms) e View Transitions nomeadas (`visao-transicao` no conteúdo principal) na troca entre Quadro, Tabela, Cronograma, Minha fila, tema e paleta.
- Utilitários de classe do #40, #45 e #46: `dica-menu`, `aba-visao`, `interruptor`, `checklist-texto` (tachado animado L→R em CSS puro), `acordeao-grade` (`grid-template-rows` na sidebar), `card-pousou` (pouso suave pós-drop no Kanban) e `entrada-revela` (entrada coreografada na tela inicial).
- `prefers-reduced-motion: reduce` (e `<MotionConfig reducedMotion="user">` + `useReducedMotion()`) desliga deslocamentos, molas, View Transitions e o loop de animação do `<canvas>`, mantendo feedback instantâneo.

## 7. Tema claro e escuro

- Os dois temas são obrigatórios e de primeira classe: toda tela é conferida nos dois.
- Sem escolha salva (primeiro acesso, ou depois do logout), o tema segue `prefers-color-scheme` e acompanha a mudança
  do sistema. O botão discreto da barra superior (Sol ou Lua) alterna direto entre **claro** e **escuro** e grava a
  escolha; a partir daí o sistema não muda mais o tema. A paleta de comandos (`Ctrl+K`) também alterna.
- Sem piscar no reload: `/assets/tema-inicial.js`, um arquivo estático da mesma origem, aplica o tema antes do
  primeiro desenho. Não há script inline.
- A escolha fica no `localStorage`, na chave `gabinete.tema`: o botão grava `claro` ou `escuro` e o painel **Temas** também
  grava `sistema` (qualquer outro valor é ignorado). A paleta fica em `gabinete.paleta`, só com `marinho`, `floresta`,
  `grafite` ou `novo`. É a única exceção de armazenamento no navegador (ver STRIDE T7
  e a regra do Semgrep `gabinete-storage-so-tema`). O logout manda `Clear-Site-Data: "storage"` e apaga a escolha.

## 8. Estrutura da tela

- **Menu lateral fixo** (232px, recolhe para 64px com o botão ou `Ctrl+B`, com transição), focado só no Flow30:
  - no topo, o logotipo (monograma **B**) e, ao lado, o **seletor de módulos** (grade 3×3), que abre um painel com o
    Flow30 em uso e os módulos planejados (Atende30, Fiscal30, Radar30, Eixo30), desativados e com "Em breve";
  - **Áreas:** as áreas que a pessoa vê, em lista; um clique troca de área e a ativa leva o filete;
  - no rodapé, **Configurações do quadro:** Etiquetas (só para quem gere etiquetas) e Temas.
  O item ativo tem filete de 3px (barra reta) em `--acento` e fundo `--menu-ativo`. Abaixo de 1024px o menu vira gaveta acessível
  (`<dialog>`), e é nela que ficam as áreas e as configurações no celular. As visões (Quadro, Tabela, Cronograma e Minha fila) vivem nas abas do cabeçalho do Flow30 (`CabecalhoFlow`), cada uma com endereço próprio (`#/mesa`, `#/tabela`, `#/cronograma`, `#/fila`); no celular as abas rolam na horizontal, com alvos de 40 px. A antiga tela "Quem sou eu" não existe mais (#43): as áreas, os papéis e o `@handle` moram na aba Conta do Perfil, aberto pelo menu do avatar e pelo `Ctrl K`; o link salvo `#/eu` abre o Perfil. O trilho das abas (`trilho-abas` no `estilo.css`) corta o eixo vertical (`overflow-y: hidden`) e rola só na horizontal, com a linha de base desenhada por `box-shadow` interno.
- **Barra superior** de 52px: trilha (`Flow30 / Área`), botão "Buscar" com `Ctrl K`, alternador de tema e o menu da
  conta no avatar (com o acesso a Temas).
- **Cabeçalho do Flow30** (`CabecalhoFlow`): H1 com o nome da área (em Minha fila, sempre "Minha fila", porque a fila é
  transversal às áreas), as 4 abas de visão e, no Quadro e na Tabela, a faixa de KPIs da área (`KpisArea`, com
  `AbortController`, 4 chamadas ao `resumo` sem filtro).
- **Barra do quadro**, enxuta: busca no título, "Filtrar" (com contador), "Limpar" (quando há filtro), o total de
  cards e o botão principal "Novo card". O alternador Quadro | Tabela e o seletor de área ficam só no menu lateral; no
  celular, onde o menu está fechado, o seletor compacto de área aparece na barra.
- **Entrada:** tela dividida editorial, bloco azul-marinho com a marca e a malha geométrica em CSS e SVG, e o cartão
  de acesso branco com filete de 4px em ouro.

### Tela de login do Dex de dev (#42)

O Dex só existe em desenvolvimento local (ADR 0002), mas é a primeira tela que a pessoa vê. O tema `base30` fica em
`infra/dex/tema/base30/` (`styles.css`, `logo.png` e `favicon.png`, este com a mesma marca do `favicon.svg` da aplicação) e
usa a paleta NOVO: barra de marca `#0B2545` (`#0A1426` no escuro), botão `#F36C21` com texto `#0B2545` (o laranja só marca a
ação), cantos de 4px nos campos e de 8px no painel, micro-rótulos em caixa alta de 11px, fonte do sistema e nenhuma
requisição para fora. Claro e escuro vêm de `prefers-color-scheme` em CSS puro: não há script, então não pisca. Contrastes
medidos (WCAG 2.2):

| Par | Claro | Escuro |
|---|---|---|
| Texto sobre fundo | 16,4:1 | 18,1:1 |
| Texto fraco (rótulo) sobre a superfície | 7,6:1 | 9,5:1 |
| Botão (`--sobre-primaria` sobre `--primaria`) | 5,1:1 | 5,8:1 |
| Link sobre a superfície | 5,7:1 | 9,2:1 |
| Borda do campo sobre a superfície (mín. 3:1) | 4,8:1 | 5,2:1 |
| Anel de foco sobre a superfície (mín. 3:1) | 15,4:1 | 11,8:1 |
| Mensagem de erro sobre o fundo dela | 7,8:1 | 12,6:1 |

O `compose.yaml` monta a pasta como volume `:ro` e o `config.dev.yaml` liga o tema (`frontend.dir`, `theme` e `issuer`, este só o
título da aba).

#### Atualização do #43: marca oficial, PT-BR e paleta sincronizada

O tema deixou de ter paleta própria e passou a espelhar o Base30: os tokens do `styles.css` têm os mesmos nomes e valores do
`estilo.css` (4 paletas × claro e escuro). Dois templates do Dex v2.46.1 foram copiados para `infra/dex/tema/templates/`
(`header.html` e `password.html`, montados `:ro`, sem `style=` e sem `<script>` inline): o cabeçalho leva a marca oficial do
Base30 em SVG inline (texto convertido em caminho por `infra/dex/tema/gerar-marca.py`, que também regera `logo.png` e
`favicon.png` a partir da mesma geometria) e o login está em português ("Entrar na conta", "E-mail", "Senha", "Entrar"). O
fundo repete a malha editorial da entrada do Base30 e o cartão tem filete de acento no topo, entrada suave e hover e foco
táteis, tudo em CSS e desligado em `prefers-reduced-motion`.

A paleta e o modo escolhidos no Base30 aparecem na hora no login: **só em `localhost` e `127.0.0.1`**, o `tema.ts` e o
`tema-inicial.js` gravam o cookie `base30_tema=<paleta>:<modo>` (`Path=/; SameSite=Lax`, sem dado pessoal; cookie não separa
porta, então o Dex em `:5556` o recebe) e o `theme/tema-sync.js` do Dex o valida contra a lista fechada (marinho, floresta,
grafite, novo × claro, escuro, sistema) antes de pôr `data-paleta` e `data-tema`. Valor fora da lista cai em marinho e no modo do
sistema. Em staging e produção o cookie nunca é gravado.

## 9. Roteiro

| PR | Escopo |
| --- | --- |
| #31 | Identidade Base30, tokens, 4 paletas, fontes, menu lateral, seletor de módulos, Combobox, DatePicker, gaveta, avisos, esqueletos, paleta de comandos |
| #32 | Anexos seguros com `Ctrl+V`, miniatura e visualizador (ADR 0006) |
| #34 | Perfil: nome de exibição, foto de avatar e atalho de senha e passkey no IdP (ADR 0007) |
| #35 | Central de notificações, `@menções` e "Seguir card" (ADR 0008) |
| #36 | Worker, alertas de SLA no sininho e retenção por tempo (ADR 0009) |
| #37 | Preferências por tipo de aviso, e-mail e resumo diário (ADR 0010) |
| #38 | Vários checklists nomeados, filtro por atividade e inatividade e moderação da foto pela chefia (ADR 0011) |
| #39 | Cronograma e calendário |
| #40 | Rodada de UX e UI (Impeccable Critique & Polish): paleta NOVO no lugar da Terracota, cabeçalho com abas de visão, quadro, cartão e Tabela refeitos, Minha fila e Cronograma, `Abas` e `Interruptor`, Perfil em abas, sininho, Etiquetas, `Ctrl+K` e Temas |
| #42 | Flow30 sem Esforço, visão "Todas as áreas" para chefia e deputado e tema Base30 na tela de login do Dex de dev |
| #43 | "Quem sou eu" fundido no Perfil, `@handle` único para menções, barra de abas sem rolagem vertical e login do Dex de dev com a marca oficial, em PT-BR e sincronizado com a paleta |
| #44 | Colaboração cruzada segura por convite explícito em cards `interno` (`ConvitesCard`, bloqueio em `restrito` e selo da área de origem em Minha fila; ADR 0013) |
| #45 | Sistema de motion e física CSS (`linear()`, `@starting-style`, `allow-discrete`, View Transitions nomeadas), checklist vivo com tachado L→R, fix do topo do Kanban e drag tátil, seletor rápido Mês/Ano no Cronograma, Gerenciar etiquetas com prévia ao vivo, sidebar com Áreas recolhível e atalhos, e tela inicial viva com `<canvas>` interativo |
| #46 | ADR 0014 (`style-src-attr 'unsafe-inline'` + `motion/react`), Regra Máxima da Dopamina & Suíço Moderno (Linear/Apple), Kanban com física real (abertura de espaço em mola + pouso elástico amortecido), `CommandButton` (`Ctrl+K`) integrado ao Flow30, e redesign Apple/Linear (árvore lateral limpa, seletor segmentado de tema no menu da conta, barras segmentadas de progresso/pulso e mini-cards de anexos com `×` discreto) |
| #47 | Hub Inicial Base30 (`#/inicio`) como entrada autenticada com pulso real, grade de módulos `01`–`05` e "Sua fila agora", além do Catálogo Oficial de Motion (`CATALOGO-MOTION.md`) |
| #48 | Módulo `02 Atende30` — Fase 1 (Núcleo, Triagem e LGPD): migration `0028` (`registrar_contato`, `buscar_demandas_por_indice`, auditoria sem PII), 6 rotas `/atendimento/*` com mascaramento para estagiário e `404` uniforme, tela `#/atende` com 92 municípios do RJ locais, `StepProgress`, `LoadingButton` e `SegmentedControl` |
| Sem número | WhatsApp e Google Calendar (gates externos), exportação e impressão |

O detalhe de cada um (e as exigências de segurança) está em [REFERENCIAS-COMPONENTES.md](REFERENCIAS-COMPONENTES.md).
Atenção: o anexo de card passou pela revisão da regra 6 do `CLAUDE.md` no #32 (ADR 0006). O WhatsApp (sem número de PR) continua fora
da Onda 0 e só entra depois de a regra ser revisada por decisão explícita (ADR 0010, no #37), com o modelo de ameaças
(STRIDE) e a revisão de segurança no mesmo PR.

## 10. Visual Fintech (PR #50)

- **Raios:** botão secundário e item de menu 12 px (`--radius-campo`), campo de texto e `Seletor` 8 px (`--radius-input`), `Dica` 6 px (`--radius-seletor`), painel e cartão Bento 20 px (`--radius-painel`), pílula 9999 px (`--radius-pilula`: botão primário, navbar, segmented control, pílula de prioridade).
- **Card Escuro Invertido:** o KPI de atenção imediata usa `--cartao-invertido` com `--sobre-cartao-invertido` (texto), `--sobre-cartao-invertido-fraco` (secundário) e `--acento` (3:1). Os pares são travados em `apps/web/src/identidade.test.ts` nas 4 paletas × 2 modos.
- **Prioridades coloridas:** Urgente, Alta, Média e Baixa em pílula com fundo, texto AA (4,5:1) e ponto indicador (3:1); a cor nunca é a única pista (o rótulo vai escrito).
- **Linguagem:** a interface não mostra a sigla SLA nem WIP; usa "prazo" e "em andamento".
- **Central (`#/inicio`):** sem sidebar. Topbar em grade `1fr auto 1fr` (marca, navbar em pílulas, busca, tema e conta) e Bento Grid de KPIs.
- **Módulos:** sidebar única (Central, Flow30, Disk30, Território, Equipe, Chat, Redes, Etiquetas e Temas; PR #57). A troca de área do Flow30 é o seletor em pílula do cabeçalho. A marca do módulo de atendimento na interface é **Disk30** (`#/disk`, `#/disk/protocolo/<uuid>`; `#/atende` segue como alias); o banco e as rotas `/mesa/*` não mudam.
- **Som de notificação:** aviso curto pela Web Audio API (`apps/web/src/notificacoes/som.ts`, sem arquivo de áudio). A preferência mora no Postgres (`core.preferencia_silencio.som_notificacao`, migration 0030), nunca em `localStorage`; toca só quando a contagem de não lidas sobe.

## 11. Polimento geral (PR #57)

- **Sidebar única e topbar limpa.** Uma sidebar fixa e recolhível (232px → 64px, `Ctrl B` ou botão `‹ / ›` na borda) em todas as
  telas: topo só com a marca Base30 (recolhida, só o ícone "B"), seções Comando, Operação, Inteligência e Equipe & configurações (PR #83), e no rodapé
  os atalhos `+ Demanda` e `+ Protocolo` numa linha só (o perfil mora só na conta da topbar). A topbar mostra só o título da página e, à direita,
  Buscar, tema, Chat, Sininho e conta; as sub-visões ficam como abas dentro de cada página. Detalhes em `COMPONENTES.md` (`Shell`).
- **Palco do mapa do Território.** Canvas azul-marinho profundo (`--palco-*`, `#0D1626` e `#132035`) igual nos dois modos, rampa
  luminosa azul → azul-claro → azul-gelo → ouro (`#FFD000` só nos picos e na seleção) e preenchimento sólido (sem hachura).

- **Escuro azul-marinho chapado do Costenaro Marinho.** O modo escuro do tema `marinho` é um azul-marinho bem escuro, fosco e
  sóbrio (sem degradê nem neon), ancorado no `#0C2645` da paleta: canvas `#0B121D` < superfície do card `#111A29` < superfície
  elevada/hover `#172234`, borda `#23324A`, texto `#F1F3F6` e `#A8ADB6` (texto quase neutro; `identidade.test.ts` confere que as
  superfícies são azuladas com espalhamento de canais baixo). O azul-marinho
  (`#133A68` e derivados acessíveis) e o ouro (`#FFD000`) ficam só em botão ativo, badge, foco, link e acento. As outras três
  paletas (floresta, grafite e novo) não mudam. A tabela de contraste de cada par segue no teste, nas 4 paletas × 2 modos.
- **"30" da logo.** No claro, selo `#FFD000` com texto `#133A68` em negrito (8:1); no escuro, `#FFD000` puro sobre o fundo; sobre o
  menu azul-marinho, ouro puro. A troca é da classe `.selo-30` (CSS por tema), sem JavaScript e sem hex no JSX.
- **Persistência da aparência.** Modo e paleta continuam em `gabinete.tema` e `gabinete.paleta` (para não piscar) e agora também
  em `core.perfil` (`tema_preferido`, `paleta_preferida`, migration 0034). Ao entrar, o que o banco guarda vale no aparelho; se o
  banco ainda não tem e o aparelho já escolheu, a escolha sobe uma vez. O logout apaga o `localStorage` (Clear-Site-Data) e o banco
  traz a aparência de volta.
- **Topbar única (histórico do PR #56; substituída pela sidebar única e a topbar limpa do PR #57, abaixo).** Uma barra em todas as telas, em 3 zonas: logo (leva à Central) + divisor + cápsula dos Produtos com logo
  (Flow30, Disk30); no centro as Visões do Gabinete (Central, Território, Equipe, Redes); à direita Buscar (Ctrl K), Chat, Sininho,
  tema e conta. O rail lateral (232px, 64px recolhido, Ctrl B) só existe dentro do Flow30 e do Disk30, com as sub-visões do módulo.
  A árvore é a mesma com ou sem rail: o sininho e o chat não remontam ao trocar de tela.
- **Mapa do Território.** Zoom (`+`, `−`, Resetar, Região Metropolitana, roda do mouse e arraste) por troca do `viewBox`, em SVG
  puro. Três leituras: Regiões (coroplético com contornos do IBGE), Círculos (bolhas com a contagem escrita) e Hexágonos (hexbin).
  Rótulos, tooltip e números das regiões têm tamanho constante na tela (multiplicam pelo inverso do zoom).
