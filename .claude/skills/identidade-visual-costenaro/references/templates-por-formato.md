# Playbooks de Execucao por Formato

Use este guia para traduzir a identidade visual Costenaro para cada meio com fidelidade estrutural e tecnica.

---

## 1. Aplicativos, Plataformas SaaS e Web

### CSS Variables Base

```css
:root {
  --brand-navy: #133A68;
  --brand-navy-dark: #0C2645;
  --brand-navy-soft: #E6EEF7;
  --brand-green: #0A6230;
  --brand-green-dark: #064722;
  --brand-green-soft: #E8F4ED;
  --brand-gold: #FFD000;
  --brand-gold-text: #9A7B00;
  --brand-gold-soft: #FFF9DB;

  --bg-canvas: #F8F9FA;
  --bg-surface: #FFFFFF;
  --bg-subtle: #F1F5F9;
  --border-default: #E2E8F0;
  --text-primary: #0F172A;
  --text-muted: #475569;
  --semantic-danger: #B91C1C;

  --font-display: 'Plus Jakarta Sans', 'Montserrat', sans-serif;
  --font-body: 'Inter', 'IBM Plex Sans', sans-serif;
  --font-mono: 'JetBrains Mono', monospace;
}
```

### Anatomia de Tela Analitica / Dashboard

- **Sidebar de Navegacao:** fundo `#133A68`, texto `#FFFFFF` (inativo em `rgba(255,255,255,0.75)`), item ativo com borda esquerda `4px solid #FFD000` e fundo `#0C2645`.
- **Page Header + Metadata Strip:** fundo `#FFFFFF`, borda inferior `1px solid #E2E8F0`. Overline em `#0A6230` (`uppercase`, `11px`, `tracking: 0.08em`), H1 em `#133A68`, subtitulo em `#475569`, seguido por grade de 4 metadados (`1px` divisor vertical) com badges de status.
- **Faixa de KPIs:** grid de 3 ou 4 colunas iguais, cards `#FFFFFF`, `border: 1px solid #E2E8F0`, `border-radius: 8px`, `border-top: 3px solid #133A68` (ou `#0A6230` para metricas positivas e `#FFD000` para destaque prioritario). Numero principal em `32px` a `36px` `font-extrabold tabular-nums`.
- **Botoes:**
  - Primario: fundo `#133A68`, texto `#FFFFFF`, hover `#0C2645`, raio `4px`.
  - Secundario: fundo `#0A6230`, texto `#FFFFFF`, hover `#064722`, raio `4px`.
  - Destaque / CTA de campanha ou acao especial: fundo `#FFD000`, texto `#133A68` em negrito, hover `#E6BC00`, raio `4px`.
  - Fantasma / Neutro: fundo `#FFFFFF`, borda `1px solid #CBD5E1`, texto `#0F172A`.
- **Tabelas de Dados:** cabecalho `#133A68` com texto `#FFFFFF` (ou `#F1F5F9` com texto `#133A68` para telas muito densas), linhas separadas por `#E2E8F0`, hover em `#F8F9FA`, coluna de valores com `tabular-nums`, coluna de fonte em pill discreto `#F1F5F9`.
- **Callouts / Alertas:** borda esquerda `4px`, sem borda pesada nos demais lados ou borda sutil `1px`. Alerta/atencao usa fundo `#FFF9DB` + barra `#FFD000`; nota institucional usa fundo `#E8F4ED` + barra `#0A6230`; contexto tecnico usa fundo `#E6EEF7` + barra `#133A68`.

---

## 2. Notas Tecnicas, Relatorios e Documentos (PDF e DOCX)

### Configuracao de Pagina

- Formato A4 (`210mm x 297mm`), margens `20mm` esquerda/direita e `18mm` superior/inferior.
- Fundo de pagina `#FFFFFF` com regioes de destaque em `#F8F9FA`, `#E6EEF7`, `#E8F4ED` e `#FFF9DB`.

### Estrutura Obrigatoria da Pagina 1

1. **Cabecalho Superior:** barra ou filete de topo (`4px`) em `#133A68` (com segmento final em `#FFD000` ou `#0A6230`). A esquerda: selo `NOTA TECNICA` (ou `RELATORIO TECNICO`) em `#FFD000` com texto `#133A68` `uppercase bold`. A direita: assinatura institucional (ex.: `GABINETE GABRIEL COSTENARO | ALERJ`).
2. **Bloco de Titulo:** titulo principal em caixa alta (`24pt` a `26pt`, `Plus Jakarta Sans Bold`, `#133A68`), subtitulo explicativo em caixa mista (`12pt`, `#475569`).
3. **Grade de Metadados (4 Colunas):** caixa `#F8F9FA` com borda `1px solid #E2E8F0` e 4 celulas: `REFERENCIA`, `POSICAO` (com badge colorido: `#0A6230` favoravel, `#B91C1C` contraria, `#FFD000`/`#133A68` com ressalvas), `AUTORIA` e `DATA`.
4. **Secao `01 SUMARIO EXECUTIVO`:**
   - Indice `01` em `#0A6230` (`JetBrains Mono` ou `Plus Jakarta Sans Bold`) + titulo `SUMARIO EXECUTIVO` em `#133A68` + linha horizontal `#E2E8F0`.
   - Paragrafo-tese de abertura (3 a 4 linhas) direto ao veredito.
   - Faixa de 3 KPIs em cards lado a lado (`border-top: 3px solid #133A68`), valor grande + legenda de 2 linhas.
   - Lista numerada (`1.`, `2.`, `3.`) com **lead-in em negrito** sintetizando os argumentos centrais.

### Corpo, Tabelas e Paginas Internas

- **Secoes `02` em diante:** manter o padrao `02 TITULO EM CAIXA ALTA` + paragrafo-tese conclusivo antes de listas ou tabelas.
- **Listas nao ordenadas:** usar marcador quadrado solido (`■`) em `#0A6230` + rotulo em negrito `#0F172A`.
- **Callouts tematicos:** caixa com fundo `#FFF9DB` e barra esquerda `4px solid #FFD000` (para riscos/impacto) ou fundo `#E8F4ED` e barra `#0A6230` (para solucoes/alternativas), titulo interno em caixa alta `10pt bold`.
- **Tabelas:** header `#133A68` texto branco `9.5pt bold`, corpo `9.5pt` com zebra striping `#F8F9FA` e alinhamento de fontes a esquerda.
- **Cabecalho e rodape continuos (a partir da pagina 2):** cabecalho discreto em caixa alta `#64748B` com o titulo do documento; rodape com linha superior `1px solid #E2E8F0`, identificacao institucional a esquerda e numero da pagina em `#133A68` bold a direita.

---

## 3. PowerPoint e Apresentacoes (PPTX)

### Configuracao Geral

- Proporcao widescreen `16:9` (`13.333 in x 7.5 in`), margens seguras de `0.6 in`.
- Maximo de 1 ideia central e 3 blocos visuais por slide. Evite paredes de texto.

### Blueprints de Slides

1. **Slide de Capa:** fundo solido `#133A68`, selo retangular `#FFD000` com texto `#133A68` bold (`uppercase`) no topo esquerdo, titulo principal branco em caixa alta (`40pt` a `44pt`), subtitulo em `#E6EEF7` (`18pt`), filete inferior em `#0A6230` e assinatura institucional no rodape.
2. **Slide Divisor de Secao:** fundo solido `#0A6230`, numero da secao (`01`, `02`, `03`) gigante em `#FFD000` (`72pt` a `96pt`), titulo da secao em branco caixa alta (`32pt`) e linha fina de respiro.
3. **Slide de KPIs / Sumario Executivo:** fundo `#F8F9FA`, cabecalho fino com overline `#0A6230` + titulo `#133A68`, faixa de 3 cards brancos com borda superior de `4px` (`#133A68`, `#0A6230`, `#FFD000`), numeros grandes (`44pt`) e legenda curta abaixo.
4. **Slide Analitico (2 Colunas / Tabela / Grafico):** fundo `#F8F9FA`, titulo de acao (conclusao no titulo do slide), tabela com header `#133A68` ou grafico usando a sequencia `colors.charts.categorical`, e caixa de sintese lateral com borda esquerda `#FFD000`.
5. **Slide de Comparacao / Contrapontos:** duas colunas (45% / 55%), esquerda em `#FFFFFF` com barra `#64748B` ("Cenario Atual / Argumento") e direita em `#E8F4ED` com barra `#0A6230` ("Proposta / Resposta").
6. **Slide de Encerramento:** fundo `#133A68`, mensagem-chave em branco, destaque em `#FFD000` e dados de contato/assinatura no rodape.

---

## 4. Imagens, Social Media, Banners e Graficos

### Direcao de Arte para Geracao de Imagens e Cards

- **Estetica:** grafica institucional contemporanea, limpa e geometrica, com alto contraste e leitura instantanea em telas mobile.
- **Estrutura de Composicao:**
  - Fundo editorial claro (`#F8F9FA`) com faixas de titulo em `#133A68` ou `#0A6230` para carrosseis analiticos e infograficos.
  - Fundo escuro (`#133A68` ou `#0A6230`) com tipografia branca robusta e selos em `#FFD000` (texto escuro) para capas de video, thumbnails e anuncios de impacto.
  - Quando usar fotografia real do mandato ou do Rio de Janeiro, aplique overlay escuro gradiente em `#0C2645` (70% a 85% de opacidade) na area do texto para garantir contraste impecavel.
- **Assinatura Grafica:** faixas retangulares firmes (ou levemente anguladas em `1deg` a `2deg` apenas em selos promocionais de impacto, mantendo `0deg` estrito em materiais tecnicos e SaaS).

### Molde de Prompt para Geracao de Imagens

Adapte o modelo abaixo ao criar artes visuais por IA:

> "Clean Swiss editorial civic-tech graphic design for [TEMA]. Palette strictly limited to deep navy blue (#133A68), forest green (#0A6230), vibrant gold yellow (#FFD000) accents, crisp white (#FFFFFF), and off-white (#F8F9FA) background. Bold geometric sans-serif hierarchy, sharp 4px corners, subtle 1px structural grid lines, flat modern editorial aesthetic, high contrast, ultra-legible, zero clutter, no neon gradients, no generic stock clip-art."
