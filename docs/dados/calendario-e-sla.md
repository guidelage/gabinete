# Calendário oficial e motor de SLA da Mesa

Regras do PR #26 (migration `0011`, seeds `0003` e `0004`). Tudo é calculado no banco: a API só lê e a tela só mostra.
Os números de SLA são propostas internas, a calibrar depois de 4 semanas de uso (plano da Onda 0). Prazo legal ou
regimental não mora aqui: vai no card como prazo externo, com a base legal e o link.

## 1. Calendário (`core.calendario`)

Sem linha, segunda a sexta são úteis. Cada linha é uma exceção e tem:

- `abrangencia`: `nacional`, `estadual_rj`, `municipal_rio` ou `alerj`;
- `natureza`: `feriado`, `ponto_facultativo` ou `dia_util_excepcional`;
- `fonte` (a norma) e `fonte_url` (link `https://`), obrigatórias.

`core.calendario_ano` marca os anos carregados. Um SLA que vence num ano sem carga aparece como **calendário
provisório** (`sla_calendario_confirmado = false`). Nunca se inventa dia útil.

### Regras de carga

1. Só entra data com a norma citada e conferida no texto primário (Planalto, ALERJ, Câmara do Rio, STF).
2. Feriado estadual só depois de conferido o desfecho da ADI no STF.
3. Feriado municipal só com a lei municipal do Rio confirmada no texto. O gabinete fica na capital.
4. Ponto facultativo só com ato da ALERJ citado. Sem ato, o dia é útil. Decreto do Executivo estadual e portaria
   federal não valem para a Assembleia.
5. O recesso parlamentar não entra: ele não suspende o expediente do gabinete.

### O que foi carregado (conferido em 30/11/2026)

| Data | Abrangência | Fonte |
| --- | --- | --- |
| 1/1, 21/4, 1/5, 7/9, 2/11, 15/11, 25/12 | Nacional | Lei 662/1949, art. 1º, com a redação da Lei 10.607/2002 |
| 12/10 | Nacional | Lei 6.802/1980, art. 1º |
| 20/11 | Nacional | Lei 14.759/2023, art. 1º |
| 20/1 (São Sebastião) | Município do Rio | Lei municipal 5.146/2010, art. 8º, I |
| Terça de Carnaval | Estado do RJ | Lei estadual 5.243/2008 (em vigor; ADI 4.131 não conhecida pelo STF em 21/09/2018) |
| 23/4 (São Jorge) | Estado do RJ | Lei estadual 5.198/2008 (constitucional: STF, ADI 4.092, 2023) |
| Corpus Christi | Estado do RJ | Lei estadual 11.002/2025 (constitucional: STF, ADI 7.898, julgamento encerrado em 19/06/2026) |

Datas móveis: Carnaval = Páscoa − 47 dias; Corpus Christi = Páscoa + 60 dias. O teste recalcula a Páscoa e confere
cada seed.

**Ficou de fora: a Sexta-feira da Paixão.** A Lei federal 9.093/1995, art. 2º, a deixa para lei municipal, e a
consolidação dos feriados do Rio (Lei 5.146/2010, art. 8º) não a inclui. Até aparecer uma lei municipal do Rio ou
um ato da ALERJ, 03/04/2026 e 26/03/2027 contam como dias úteis.

Mudar uma linha do calendário gera evento de auditoria (`calendario.incluir`, `calendario.alterar` ou
`calendario.remover`). Também recalcula o SLA dos cards **abertos**, com um evento `sla.recalcular`. Cards concluídos
ou cancelados nunca mudam.

## 2. Dia, fuso e dia-base

- "Dia" é a data em `America/Sao_Paulo` (`core.data_local`). Ele vira à meia-noite de São Paulo, e não há corte por
  horário de expediente.
- O dia-base é o primeiro dia útil igual ou posterior à data de criação.
- O vencimento é o dia-base mais `n` dias úteis (`core.somar_dias_uteis`). Com `n = 0`, vence no próprio dia-base.

## 3. Os relógios do card

Ao criar um card com tipo, o banco grava a política do tipo nesse momento: dias da 1ª ação, dias da conclusão e
`alerta_pct`. Mudar a política depois só vale para cards novos, e o tipo não muda depois de criado. Prioridade não
muda o SLA. O tipo precisa ser da área do card.

- **1ª ação:** cumprida na primeira entrada em `em_andamento`, com o resultado `no_prazo` ou `estourado`. Cancelar
  antes disso encerra a 1ª ação como `cancelado`: ela nunca fica pendente nem estourada num card encerrado.
- **Conclusão:** ao concluir, grava `no_prazo` ou `estourado`; ao cancelar, `cancelado`.
- **Pausa:** `aguardando_terceiro` pausa a conclusão. Ao sair da pausa, conta os dias úteis em (data da pausa, data
  da retomada], ou seja, sem a data da pausa e com a da retomada. Soma esses dias em `sla_pausado_du` e empurra o
  vencimento o mesmo tanto. Pausar e retomar no mesmo dia soma zero. Funciona para quantas pausas houver.
- **Prazo externo:** nunca pausa e nunca é calculado pelo sistema.

**Paridade:** o gatilho (`mesa.tarefa_sla`) calcula passo a passo, e `mesa.sla_recalcular(tarefa)` refaz tudo a partir
de `mesa.evento_tarefa`, que é imutável. O evento grava em `quando` o mesmo carimbo que o gatilho usou. Por isso os
dois dão o mesmo resultado, inclusive com pausa ou retomada em fim de semana ou feriado. Um teste confere isso em 24
sequências sorteadas.

## 4. Situação e selo (`mesa.sla_situacao`)

O relógio que vale é o da 1ª ação enquanto ela não acontece; depois disso, o da conclusão. A situação é:

- `pausado`: o card está em `aguardando_terceiro`;
- `estourado`: hoje já passou do vencimento;
- `atencao`: os dias úteis consumidos (`n` menos os restantes) chegam a `teto(alerta_pct × n / 100)`. "Restantes" são
  os dias úteis depois de hoje até o vencimento;
- `no_prazo`: nenhum dos casos acima;
- `null`: card encerrado ou sem SLA.

Com o padrão de 80%:

| n | Vira atenção | Exemplo (base 04/05/2026) |
| --- | --- | --- |
| 0 | No próprio dia-base | 04/05 atenção; 05/05 estourado |
| 1 | No dia do vencimento | 04/05 no prazo; 05/05 atenção; 06/05 estourado |
| 2 | No dia do vencimento | 05/05 no prazo; 06/05 atenção; 07/05 estourado |
| 5 | Com 1 dia útil restante | 07/05 no prazo; 08/05 a 11/05 atenção; 12/05 estourado |
| 10 | Com 2 dias úteis restantes | 13/05 no prazo; 14/05 atenção; 19/05 estourado |

**Selo na Mesa (cartão e Minha fila):** aparece só em atenção, estourado ou pausado. No prazo não desenha nada. Se a
1ª ação estourar, o selo é "1ª ação · Estourado" até ela acontecer. Depois disso, o selo passa a ser o da conclusão, e o
atraso da 1ª ação fica registrado no detalhe ("cumprida com atraso").

**Detalhe (bloco "Prazos"):** mostra os dois relógios, os dias de pausa, o resultado, a observação da política, o aviso
de calendário provisório e o prazo externo com a base legal. O link só vira `<a>` se for `https`, conferido de novo na
tela, e abre com `target="_blank" rel="noopener noreferrer"`.

## 5. Relógio simulado (só testes)

`app.agora()` lê `app.agora_simulada` apenas quando a sessão foi aberta por um superusuário. Qualquer papel consegue
escrever um GUC `app.*`, mas o `app_api` loga como ele mesmo, e o valor é ignorado
(`test_relogio_simulado_nao_vale_para_o_app_api`).

## 6. Quem lê o calendário: o Cronograma (PR #39)

A tela **Cronograma** do Flow30 mostra os prazos dos cards num calendário de Mês e Semana, com os feriados e pontos
facultativos desta tabela ([ADR 0012](../adr/0012-cronograma-e-calendario-da-mesa.md)). Nada aqui muda: a rota
`GET /mesa/calendario` só **lê**.

- Cada dia traz natureza (feriado, ponto facultativo ou dia útil excepcional), abrangência, descrição e a norma com o link
  de origem. A tela só cria o link se for `https`.
- `hoje` é `core.data_local(app.agora())` (o dia de São Paulo, o mesmo do SLA); o navegador não decide.
- Três datas de card entram: `prazo_externo` (com a base legal), `prazo_interno` e, se a pessoa ligar "Mostrar SLA", o
  vencimento do relógio que vale. SLA é sobreposição opcional; nunca entra no critério de "sem prazo".
- Um ano sem carga em `core.calendario_ano` vira o aviso "o calendário oficial ainda não foi carregado para parte deste
  período". Nenhum dia é presumido. Hoje só 2026 e 2027 têm carga.

## Fora do escopo (próximos PRs)

- Alertas proativos de 80% e 100% e o worker (Procrastinate).
- Logs estruturados.
- Métricas e relatórios de SLA.
- Telas para editar a política ou o calendário (a tela Cronograma só mostra).
- Feriados de outros municípios.
- SLA por hora.
- Filtro "estourado" no quadro.
- Editar o prazo externo pela tela: a API já aceita, e a tela só mostra.
