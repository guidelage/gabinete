# Referências visuais

Curadoria para decisões de interface. Uma referência serve para **um padrão** que resolve um problema real da Mesa;
nunca para copiar marca, ilustração ou tela inteira. Toda adoção passa pela [IDENTIDADE.md](IDENTIDADE.md) e pela
CSP estrita, que vencem qualquer referência.

| Referência | O que adotar | O que ignorar |
| --- | --- | --- |
| [Refero Design](https://refero.design) (acervo de telas de produtos reais) | Ver como produtos de trabalho resolvem padrões que vamos precisar: lista densa, filtro, quadro por status, estado vazio, histórico | Tendência visual do momento; tela de marketing; qualquer coisa que dependa de animação ou imagem decorativa |
| [Linear](https://linear.app) | Densidade de informação com calma visual; atalhos de teclado como cidadãos de primeira classe; hierarquia por peso e cor de texto, não por caixas | Gradientes, brilho e fundos escuros "de vitrine"; a dependência de animação para dar sensação de velocidade |
| [GOV.UK Design System](https://design-system.service.gov.uk) | Formulário de serviço público: rótulo acima do campo, mensagem de erro ligada ao campo, linguagem simples, foco amarelo de alto contraste, um assunto por página | A identidade do governo britânico (tipografia, cores, coroa); o padrão de página única sem navegação, que não serve para ferramenta interna |
| [Trello](https://trello.com) (quadro kanban) | Três camadas visuais no quadro (fundo, coluna, cartão); cartão compacto com micro-indicadores no rodapé (prazo, checklist, descrição, avatar); "+ Adicionar card" no pé da coluna; arrastar e soltar entre colunas | Capas e fundos com imagem, etiquetas só de cor sem texto, o arrasto como única forma de mover (aqui o teclado tem os botões do detalhe) e qualquer biblioteca de arrasto que injete `style=` inline |
| [Linear: filtros e visões](https://linear.app/docs/filters) | Um botão "Filtrar" com contador em vez de vários controles na barra; filtros combináveis por campo (pessoa, prioridade, etiqueta, prazo); a mesma seleção servindo ao quadro e à lista; etiqueta com nome e cor juntos | Filtro salvo na URL ou como visão compartilhada (aqui a busca pode ter nome de cidadão, ASVS 14.2.1); o menu de comandos e a sintaxe de filtro digitada; animação do painel |
| [Geist](https://vercel.com/geist/introduction) (sistema da Vercel) | Escala de cinzas e tokens semânticos com nomes claros; componentes enxutos; o cuidado com números tabulares | A marca da Vercel e o preto-e-branco como identidade; a fonte Geist (a nossa é Inter, auto-hospedada) |
| [shadcn/ui](https://ui.shadcn.com) | Código dos componentes no repositório, composição pequena, `Command` (paleta), `Combobox`, `Calendar` e `Sheet` como modelo de contrato | A dependência de Radix e das bibliotecas de posicionamento que injetam `style=`; os estilos padrão (a identidade é a do Costenaro) |
| [transitions.dev](https://transitions.dev) | Curva `cubic-bezier(0.22, 1, 0.36, 1)` e a ideia de transição curta entre visões | Qualquer transição longa ou que dependa de biblioteca |
| [React Bits](https://reactbits.dev) | Só como inspiração de microinteração | Não é dependência: os componentes animados usam estilo inline e canvas |
| Linear (shell) | Menu lateral recolhível, trilha e barra superior mínima, `Ctrl+K`; áreas como lista de um clique | A estética escura de vitrine |
| Trello (shell e quadros) | Lista de quadros na lateral e troca de quadro em um clique; card tátil; seletor de áreas do produto fora da navegação de trabalho | Fundos com imagem e cores berrantes |

## Como registrar uma referência nova

1. Qual problema da tela ela resolve, em uma frase.
2. O link da página exata (não só o site).
3. O que adotar e o que ignorar, como na tabela acima.
4. Se ela pedir algo que a CSP ou a identidade proíbem, registre só o "ignorar".
