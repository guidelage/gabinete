---
name: identidade-visual-costenaro
description: Aplica a identidade visual oficial do projeto, plataforma e gabinete Gabriel Costenaro (estilo editorial suico legislativo com paleta Azul Marinho #133A68, Verde Floresta #0A6230 e Amarelo Ouro #FFD000). Use sempre que o usuario pedir para criar, estilizar, gerar ou revisar qualquer peca para Costenaro ou seu mandato/gabinete, incluindo aplicativos, plataformas SaaS, dashboards, sites, notas tecnicas, relatorios em PDF ou DOCX, apresentacoes em PowerPoint/slides, imagens, posts, banners, graficos ou design systems.
---

# Identidade Visual Costenaro

Sistema universal de identidade visual que combina o rigor estrutural do estilo **Swiss Editorial Legislativo** com a paleta civica de alto impacto da marca **Costenaro** (Azul Marinho, Verde Floresta, Amarelo Ouro e Branco). Garante consistencia absoluta entre software, documentos tecnicos, apresentacoes e pecas graficas.

## Quando Usar

Ative esta skill sempre que a tarefa envolver criar, prototipar, diagramar ou revisar materiais ligados a Gabriel Costenaro, seu mandato ou suas plataformas:

- Aplicativos, plataformas SaaS, dashboards, paineis de dados, landing pages e sistemas internos.
- Notas tecnicas, relatorios de fiscalizacao, dossies, oficios estruturados e documentos em PDF, DOCX ou Markdown.
- Apresentacoes em PowerPoint (PPTX), pitch decks, relatorios executivos em slides e materiais de reuniao.
- Imagens geradas por IA, cards para redes sociais, capas, banners, thumbnails e graficos de dados.
- Arquivos de tema, design systems, Tailwind configs, CSS variables e tokens de interface.

## Recursos da Skill

Carregue os arquivos auxiliares conforme o tipo de entrega:

- `references/design-tokens.json`: tokens completos de cores, tipografia, espacamento, raios, bordas e sequencia de graficos para codigo e ferramentas de design.
- `references/templates-por-formato.md`: playbooks detalhados e blueprints prontos para SaaS/App, Nota Tecnica (PDF/DOCX), PowerPoint (PPTX) e Imagens/Social Media.
- `assets/ref-costenaro-navy.png`: referencia visual oficial da marca na variacao Azul Marinho + Amarelo Ouro + Verde.
- `assets/ref-costenaro-green.png`: referencia visual oficial da marca na variacao Verde Floresta + Amarelo Ouro + Branco.

## Nucleo da Identidade Visual

### 1. DNA Estetico e Editorial

O sistema une autoridade tecnica com clareza imediata. Evite decoracao gratuita, gradientes neon ou sombras difusas pesadas.

- **Arquitetura de alta escaneabilidade:** organize informacoes complexas com secoes numeradas com zero a esquerda (`01`, `02`, `03`), titulos em caixa alta e tese conclusiva logo no primeiro paragrafo de cada bloco.
- **Superficie limpa (Flat Editorial):** priorize fundos neutros claros (`#F8F9FA`) com cards brancos (`#FFFFFF`) delimitados por bordas nitidas (`1px solid #E2E8F0`). Isso reduz fadiga visual em telas densas e melhora a impressao de documentos.
- **Micro-escaneabilidade (Bold Lead-in):** inicie itens de lista com um rotulo curto em negrito seguido da explicacao objetiva. Use marcadores quadrados solidos para listas nao ordenadas.
- **Rastreabilidade factual:** em tabelas de dados e graficos, sempre exiba unidade, periodo e fonte explicita.

### 2. Paleta Cromatica Oficial

Use a paleta abaixo de forma disciplinada. O amarelo puro funciona como acento de energia e destaque, nunca como cor de texto fino sobre fundo branco (falha de contraste WCAG).

| Funcao | Token | Hex | Aplicacao Principal |
| :--- | :--- | :--- | :--- |
| Primaria | `brand-navy` | `#133A68` | Estrutura, sidebars, H1/H2, botoes primarios, cabecalhos de tabela, capas escuras |
| Primaria Escura | `brand-navy-dark` | `#0C2645` | Estados hover/active, rodapes institucionais, modo escuro |
| Primaria Suave | `brand-navy-soft` | `#E6EEF7` | Fundos leves de tags informativas e selecao de linhas |
| Secundaria | `brand-green` | `#0A6230` | Numeracao de secoes (`01`), acoes secundarias, indicadores positivos, faixas institucionais |
| Secundaria Escura | `brand-green-dark` | `#064722` | Hover de acoes secundarias e contraste reforco |
| Secundaria Suave | `brand-green-soft` | `#E8F4ED` | Badges positivos, callouts institucionais, destaques de solucao |
| Acento | `brand-gold` | `#FFD000` | Selos/badges (sempre com texto `#133A68` ou `#0A6230`), filetes de `4px`, destaque de foco |
| Acento Acessivel | `brand-gold-text` | `#9A7B00` | Icones e micro-rotulos amarelos sobre fundo branco |
| Acento Suave | `brand-gold-soft` | `#FFF9DB` | Fundo suave de caixas de alerta e observacoes criticas |
| Fundo Geral | `neutral-canvas` | `#F8F9FA` | Canvas principal de aplicativos, slides claros e regioes de respiro |
| Superficie | `neutral-surface` | `#FFFFFF` | Cards, modais, containers de tabelas e paginas de documento |
| Borda | `neutral-border` | `#E2E8F0` | Divisores horizontais, contornos de cards e grades sutis |
| Texto Principal | `text-primary` | `#0F172A` | Corpo de texto, valores numericos e titulos de itens |
| Texto Secundario | `text-muted` | `#475569` | Metadados, legendas de KPI, fontes de dados e rodapes |
| Erro / Alerta Grave | `semantic-danger` | `#B91C1C` | Alertas criticos, posicoes contrarias ou metricas negativas |

**Proporcao recomendada (regra 65-20-10-5):**

- 65% neutros (`#FFFFFF`, `#F8F9FA`, `#0F172A`, `#E2E8F0`) para legibilidade.
- 20% Azul Marinho (`#133A68`) para estrutura e hierarquia.
- 10% Verde Floresta (`#0A6230`) para sinalizacao institucional e contraste equilibrado.
- 5% Amarelo Ouro (`#FFD000`) para pontos focais, selos e filetes de destaque.

### 3. Tipografia e Geometria

- **Display e Titulos:** `Plus Jakarta Sans` (alternativa: `Montserrat`), pesos `700` e `800`. Em numeros de KPI e manchetes, use tracking levemente fechado (`-0.02em`).
- **Corpo e Interface:** `Inter` (alternativa: `IBM Plex Sans`), pesos `400`, `500` e `600`. Ative `tabular-nums` em tabelas, orcamentos e KPIs para alinhamento vertical exato.
- **Dados e Codigos:** `JetBrains Mono` para numeros de protocolo, leis, indices numericos (`01`, `02`) e valores tecnicos.
- **Micro-labels:** caixa alta (`uppercase`), `11px` a `12px`, peso `700`, espacamento de letras `0.08em`.
- **Geometria:** cantos firmes e contidos (`4px` em badges e botoes, `6px` a `8px` em cards). Use filetes de `3px` ou `4px` em `#FFD000`, `#0A6230` ou `#133A68` como assinatura visual nas bordas superiores de KPIs ou laterais de callouts.

## Fluxo de Execucao

Siga esta sequencia ao atender qualquer pedido com esta skill:

1. **Identifique o formato de entrega** (App/SaaS, Nota Tecnica/PDF/DOCX, PowerPoint/Slides ou Imagem/Social/Grafico).
2. **Leia o arquivo auxiliar correspondente** (`references/templates-por-formato.md` e, para codigo ou graficos, `references/design-tokens.json`) antes de produzir o artefato final.
3. **Aplique a estrutura especifica do canal:**

   - **App / Plataforma SaaS / Web:** importe os tokens em CSS Variables ou Tailwind. Estruture telas analiticas com Page Header + barra de metadados em 4 colunas, grid de 3 KPIs com filete superior, tabelas com cabecalho `#133A68` e callouts com borda esquerda de `4px`.
   - **Nota Tecnica / Relatorio (PDF ou DOCX):** abra com tag de classificacao, titulo em caixa alta, subtitulo em caixa mista e barra de 4 metadados (`REFERENCIA`, `POSICAO`, `AUTORIA`, `DATA`). Divida o corpo em secoes `01` a `0N`, abra cada secao com um paragrafo-tese, inclua faixa de 3 KPIs no sumario executivo, use callouts tematicos, tabelas estruturadas e cabecalho/rodape fixos nas paginas internas.
   - **PowerPoint / Apresentacao (PPTX):** use proporcao 16:9, capa de alto impacto em `#133A68` com selo `#FFD000` (texto `#133A68`), divisores de secao em `#0A6230` com numeracao gigante `01`/`02`, e slides de conteudo sobre `#F8F9FA` com no maximo 3 blocos visuais por slide.
   - **Imagens / Social Media / Banners:** use enquadramento limpo e tipografia geometrica forte. Reproduza o contraste de faixas solidas (`#133A68` ou `#0A6230` com texto branco e selo `#FFD000` com texto escuro) inspirado em `assets/ref-costenaro-navy.png` e `assets/ref-costenaro-green.png`. Quando o contexto envolver o Rio de Janeiro, o icone minimalista do Cristo Redentor em `#FFD000` pode atuar como elemento grafico secundario.
   - **Graficos e Visualizacao de Dados:** aplique a sequencia cromatica `#133A68` (serie primaria), `#0A6230` (serie secundaria), `#FFD000` com contorno `#9A7B00` (destaque), `#3B82F6` (auxiliar), `#64748B` (baseline/historico) e `#B91C1C` (alerta/negativo).

4. **Valide o resultado** contra o checklist abaixo antes de entregar.

## Checklist de Validacao

Antes de finalizar qualquer entrega, confirme:

- Nenhum texto pequeno ou fino em `#FFD000` aparece sobre fundo branco ou `#F8F9FA`.
- Selos e botoes com fundo `#FFD000` usam texto `#133A68` ou `#0A6230` em negrito.
- O fundo predominante de leitura (SaaS, documentos, slides internos) permanece limpo (`#FFFFFF` ou `#F8F9FA`), sem sobrecarregar com blocos escuros em excesso.
- Secoes longas usam numeracao `01`, `02`, `03` e listas usam rotulos iniciais em negrito.
- Valores numericos e tabelas estao alinhados com fonte e periodo claros.
- O estilo visual evita sombras pesadas, cantos excessivamente arredondados (`>12px`) e cores fora da paleta sem justificativa semantica.

## Armadilhas Comuns (Gotchas)

- **Excesso de amarelo:** usar `#FFD000` em fundos extensos cansa a vista e descaracteriza o tom tecnico-institucional. Restrinja o amarelo a 5% da composicao (selos, filetes, destaques pontuais).
- **Contraste insuficiente no amarelo:** nunca escreva texto amarelo claro sobre branco; substitua por `#9A7B00` para icones/rotulos ou inverta para fundo `#FFD000` com texto `#133A68`.
- **Mistura desordenada de Azul e Verde:** defina sempre uma cor dominante por bloco. Em interfaces SaaS e documentos, `#133A68` lidera a estrutura e `#0A6230` atua como segunda voz (numeracao, status positivo, acoes secundarias). Em pecas promocionais ou slides divisores, alterne blocos inteiros entre `#133A68` e `#0A6230`.
- **Estetica generica de template:** nao substitua os marcadores quadrados, bordas nitidas e barras de metadados por layouts arredondados e decorativos. O diferencial desta identidade e a precisao editorial combinada ao vigor civico das cores.
