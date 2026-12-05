# ADR 0012: Cronograma da Mesa (prazos num calendário de Mês e Semana)

Data: 05/12/2026. Status: aceita. Entrega #39 do fatiamento (última funcional antes da rodada de UX/UI, #40). Mantém papéis
sem superpoderes ([ADR 0003](0003-rls-e-papeis-sem-superpoderes.md)) e lê o calendário oficial da
[migration `0011`](../dados/calendario-e-sla.md) sem alterá-lo. **Não revisa nenhuma regra do `CLAUDE.md`:** sem migration,
sem papel ou função nova no banco, sem upload, canal ou dado de cidadão. A sincronização com o Google Calendar continua
condicionada a gate externo e fora deste PR.

## Contexto

O quadro e a tabela mostram *o que está em andamento*, mas não *quando as coisas vencem*. A chefia e os assessores pediram
uma visão por data: o que vence esta semana, o que o órgão ou a comissão cobra, e quais dias são feriado ou ponto
facultativo. Os dados já existem (`prazo_interno`, `prazo_externo`, o vencimento do SLA e `core.calendario`); faltava uma
consulta por intervalo e uma tela.

Restrições que pesam: a CSP estrita do BFF (zero `style=`, sem biblioteca de calendário que escreva estilo inline), a RLS
(card `restrito` não pode vazar nem por contagem), e o fuso: "dia" é sempre o de São Paulo.

## Decisão

1. **Endpoint dedicado `GET /mesa/calendario?area_id&de&ate`**, e não parâmetros no `/cards`. A listagem pagina por cursor
   de `criado_em`, e "alguma entre três colunas de data cai na janela" não cabe nesse molde.
   - Usa `_filtros_do_quadro` sem mudança (área, prioridade, responsável, etiqueta, busca, situação de prazo e atividade),
     a mesma função da listagem e do resumo; entre filtros vale E, como no quadro. Roda sob a RLS do usuário da sessão.
   - Janela de no máximo **62 dias** (a grade de um mês tem 35 ou 42), `de ≤ ate`; senão `422` (`janela_invertida`,
     `janela_grande_demais`). Área inexistente: `404`. Teto de **500 cards** (`truncado: true`), na ordem da data mais cedo.
   - Devolve colunas enxutas (sem checklist, comentário nem anexo), os feriados da janela, `hoje`,
     `calendario_confirmado` e `sem_prazo_total`.
2. **Três tipos de data, cada um com nome escrito, ícone e borda própria** (a cor nunca é o único sinal):
   - **Externo** (`prazo_externo`: órgão ou comissão, com base legal): filete grosso à esquerda;
   - **Interno** (`prazo_interno`: o do gabinete): chip plano;
   - **SLA** (o vencimento do relógio que vale, 1ª ação enquanto ela não aconteceu e depois a conclusão): tracejado, **desligado
     por padrão** ("Mostrar SLA"). Todo card com tipo tem SLA, e ligado por padrão ele inundaria o mês. Com a chave desligada, a consulta
     não toca em `sla_vence_em` nem calcula `sla_situacao`.
   - `sla_vence_em` e `sla_primeira_acao_vence_em` são `date` (migration `0011`), então não há conversão de fuso na consulta.
3. **"Hoje" vem do banco** (`core.data_local(app.agora())`, o relógio do SLA e da `situacao_prazo`), e não do navegador. Uma
   pessoa com o relógio do computador em outro fuso vê o mesmo dia que o banco usa para dizer "atrasado".
4. **Feriados e pontos facultativos** de `core.calendario` na janela, com natureza, abrangência, descrição, norma e link de
   origem (o `app_api` já tinha `SELECT`; nenhum grant novo). `calendario_confirmado = false` (algum ano sem carga) vira
   aviso na tela. Nenhum dia é presumido, e a Sexta-feira da Paixão continua fora, como na `0011`.
5. **Gaveta "Sem prazo (N)"**: os abertos com `prazo_interno` e `prazo_externo` nulos, em `GET /mesa/calendario/sem-prazo`
   (paginada como o quadro), para nada sumir do radar. O critério é *as duas datas que a pessoa preenche*, e não
   `situacao_prazo = 'sem_prazo'`: assim todo card aberto está no calendário por alguma data ou na gaveta, mesmo com o
   SLA desligado. O total vem da própria consulta da janela e conta sob a mesma RLS e os mesmos filtros da lista.
6. **Interface**: terceiro modo do `Quadro` (Quadro | Tabela | **Cronograma**), com rota `#/cronograma` no menu lateral e
   na paleta (`Ctrl+K`). O modo reaproveita a barra de área, busca e "Filtrar" (nenhum controle repetido). Estado só em
   memória, nada de data ou filtro na URL.
   - **Mês | Semana**, Anterior, Hoje, Próximo. O mês pede a **grade visível inteira** (35 ou 42 dias; nunca menos de 5
     semanas), para os dias de borda não ficarem artificialmente vazios.
   - Semana de **segunda a domingo** (o `DatePicker` foi alinhado, e as funções de data foram para `lib/datas.ts`).
   - Grade larga é um `grid` ARIA com tabindex móvel: setas (±1 e ±7), Home e End (a semana), PageUp e PageDown (mês ou
     semana), clique ou Enter abre o painel do dia (feriado com a fonte, todos os prazos), Esc fecha e devolve o foco.
     Até 3 chips por dia no mês, com "+N mais".
   - Em tela estreita (< 48 rem, a de 375 px) a mesma estrutura vira uma **agenda por dia**: só os dias com prazo, feriado
     ou hoje, todos os chips visíveis e no Tab.
   - Chave dos chips = `${card.id}-${tipo}`: o mesmo card pode ter dois ou três prazos no mesmo dia.
   - Clicar no chip abre o card **em memória** (`aoAbrir`, como a Tabela), sem trocar de rota. O hash `#/mesa/card/<uuid>`
     continua valendo para links de fora (notificações) e, por ser rota da Mesa, abre por cima do Quadro.

## Medição (índice)

Cards sintéticos sob a RLS da chefia, consultando uma área (8 áreas, ~60 % com prazo interno e ~20 % com externo, espalhados em 240
dias), janela de 42 dias; tempo da rota inteira (as quatro consultas), mediana de 7 execuções, uma rodada por cenário, só
para decidir:

| Cards (todas as áreas) | Sem SLA | Com SLA |
| --- | --- | --- |
| 6 mil | 14 ms | 27 ms |
| 30 mil (a janela já passa dos 500 cards e trunca) | ~54 ms | ~125 ms |

A consulta principal, no `EXPLAIN (ANALYZE, BUFFERS)` com 30 mil cards: **22,5 ms sem índice novo e 21,4 ms com dois índices
parciais** (`prazo_interno` e `prazo_externo`, só dos abertos). A diferença é ruído: o `(area_id, status)` existente já
reduz o conjunto a poucos milhares de linhas por área. **Não se criou a migration `0023`.** O custo extra com SLA vem de
`mesa.sla_relogio` por linha no filtro de data; é aceitável e por isso o SLA é opcional. Rever com o volume real.

## Desvios do que foi pedido, e por quê

- **A gaveta "Sem prazo" é uma segunda rota** (`/mesa/calendario/sem-prazo`), e não um modo da primeira: o contrato de cada
  uma fica pequeno e validável (uma devolve janela, a outra devolve página com cursor).
- **O painel do dia é uma região na página, e não um `<dialog>`**: a gaveta do card já é um `<dialog>`, e empilhar dois deixa o
  foco e o `Esc` frágeis (mesma razão do ADR 0011).
- **Botão "novo card nesta data": fora**, para a rodada de UX (#40). Pede decidir qual data preencher e mudar o formulário.

## O que não entra

- Arrastar para reagendar, Gantt (o card não tem data de início), exportação e impressão.
- Sincronização com o Google Calendar: depende da revisão do app no Google, com LGPD e supply chain próprias.
- Cronograma de todas as áreas de uma vez: a visão é da área atual, como o Quadro e a Tabela.

## Consequências e riscos residuais

| Risco | Situação |
| --- | --- |
| Card `restrito` vazar pelo calendário, pelo total "Sem prazo" ou pelo aviso de truncamento | Tudo sob a RLS do usuário da sessão (`tarefa_ler`); teste com a estagiária: o card restrito não aparece na janela nem na gaveta, e o total dela não muda; o `truncado` é calculado sobre o que ela vê. |
| Termo de busca ou nome de cidadão no log | A busca viaja na query string, mas o log da API registra só o modelo de rota e campos fechados; teste com sentinela no log da API. O filtro continua só em memória, nunca na URL da tela. |
| Janela enorme varrendo a tabela | Máximo de 62 dias, teto de 500 linhas, 422 fora disso; medido até 30 mil cards. |
| "Hoje" errado perto da meia-noite | O dia vem do banco e vira à meia-noite de São Paulo (teste com o relógio simulado às 02:30Z de 01/12). |
| Feriado ausente lido como dia útil | `calendario_confirmado = false` vira aviso na tela; 2028 em diante só aparece quando for carregado. |
| Link da fonte do feriado com esquema perigoso | O banco exige `https://`; a tela confere de novo e só então cria o `<a>` (`rel="noopener noreferrer"`). |

## Verificação

- Banco (`db/tests/test_cronograma.py`): o dia vira à meia-noite de São Paulo (relógio simulado às 02:30Z e 03:00Z de 01/12,
  virada de ano e bissexto de 2028); `situacao_prazo` concorda com o "hoje" da tela; o `app_api` lê o calendário e não escreve.
- API (`apps/api/tests/integration/test_cronograma_banco.py`): virada de mês e de ano, 29/02/2028 e calendário não carregado,
  Carnaval e Corpus Christi de 2027, janela inválida (62 dias exatos passam, 63 não), área inexistente, `401`, teto e
  truncamento na ordem da data, SLA só quando pedido, encerrados só com a chave, paridade dos filtros com `/mesa/cards`,
  gaveta e total, card restrito, log sem a busca.
- Web (Vitest): matemática da grade (35 e 42 dias, fevereiro de 2027 e 2028), Mês e Semana, navegação, teclado, painel do dia,
  chaves dos chips, avisos, gaveta, agenda em 375 px, `DatePicker` com a semana na segunda, e zero `style=` no DOM e no build.
- Ponta a ponta no compose local, nos dois temas e em 375 px.

## Pendências

- Rodada de UX/UI (#40): acabamento das barras, densidade, abas unificadas de visão e a troca de paleta.
- "Novo card nesta data" e, mais tarde, arrastar para reagendar.
- Rever com o volume real: o teto de 500 cards e o custo do SLA no filtro de data.
