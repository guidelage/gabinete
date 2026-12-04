# ADR 0009: Worker, alertas de SLA no sininho e retenção por tempo

Data: 04/12/2026. Status: aceita. Primeira entrega do fatiamento do worker (PR #36 de 4: o #37 traz preferências, e-mail e
resumo; o #38, WhatsApp; o #39, Google Calendar). Estende as notificações do [ADR 0008](0008-notificacoes-mencoes-e-seguir-card.md)
e o motor de SLA da [migration 0011](../../db/migrations/sql/0011_motor_sla_calendario.sql), segue o princípio de papéis sem
superpoderes do [ADR 0003](0003-rls-e-papeis-sem-superpoderes.md) e grava a auditoria pelo caminho único do
[ADR 0004](0004-trilha-de-auditoria-imutavel.md). **Nenhum canal externo sai daqui**: a única saída do worker é o sininho. Não
abre upload nenhum, e a regra 6 do `CLAUDE.md` continua como estava.

## Contexto

O sininho do ADR 0008 avisa do que **aconteceu** num card. O prazo é diferente: `mesa.sla_situacao()` é função do relógio, não
um evento, e ninguém é chamado quando um card chega a 80 % do prazo ou o estoura. Isso exige um processo que acorde sozinho,
de tempos em tempos, e faça a conta. O mesmo processo faz a retenção por tempo que o ADR 0008 deixou pendente (notificação
parada há meses) e, a partir do #37, será quem manda e-mail, WhatsApp e Google Calendar.

Três restrições pesam mais do que o código em si:

- **Um processo que acorda sozinho é um processo com credencial própria.** O `app_worker` já existe, mas é o papel do S5
  (formulário público e coletores) e lê relato de cidadão em claro. Dar a ele a rota de saída para a internet juntaria "lê o
  que há de mais sensível" com "fala com o mundo".
- **Duas réplicas, um `kill -9` e um retry não podem gerar dois alertas** nem deixar um alerta pela metade.
- **A fila é código de terceiros** e assume acesso irrestrito às próprias tabelas, o que briga com "toda tabela tem RLS".

## Decisão

1. **Dois papéis, cada um com uma coisa.** `app_notificador` é a identidade do processo `worker`: **sem `SELECT` em tabela
   alguma da aplicação**, só `EXECUTE` em duas funções `SECURITY DEFINER` (`mesa.sla_alertas_gerar` e
   `mesa.retencao_manter`) e acesso às tabelas da fila. Quem decide o que lê, grava e audita é o corpo dessas funções, com
   `search_path` fixo, e não o processo. `app_worker` segue sendo o papel do S5. Nenhum dos dois tem `SUPERUSER`, `BYPASSRLS`
   nem `CREATEROLE`; a API **nunca recebe** a credencial do notificador e o worker **nunca recebe** a da API.
2. **`app_worker` fechado em `mesa`.** Ele lia `mesa.comentario.texto` (0018) e todo `mesa.tarefa` pela política
   `tarefa_worker USING (true)`, sem precisar de nenhum dos dois. A migration derruba as quatro políticas do worker
   (`tarefa`, `compartilhamento`, `comentario`, `evento_tarefa`), dá `REVOKE ALL` nessas tabelas e na `v_wip_por_pessoa` e
   tira o `EXECUTE` das funções de card (`area_da_tarefa`, `wip_em_andamento`, `pode_ser_responsavel`, SLA, prazo, etiqueta e
   checklist): as de `SECURITY DEFINER` vazariam card, carga de trabalho e lotação a quem conhece um id, e as de `INVOKER` não
   funcionam sem tabela e só deixariam um `GRANT` morto. Fica o dado de referência (tipo de demanda, transição, política de
   SLA), que não identifica ninguém. **O S5 reabre só o que precisar, com teste.** Fora de `mesa`, o `app_worker` continua como
   estava (inclusive `atendimento.contato`, só texto cifrado, ADR 0005).
3. **A fila é o Procrastinate 3.12.0, em schema próprio, e a exceção à RLS é consciente e travada.** As tabelas moram em
   `procrastinate`, fora de `public` e de `mesa`, e **não têm RLS**: o SQL do pacote usa `SELECT ... FOR UPDATE SKIP LOCKED` e
   funções de `INVOKER`, então o controle é o `GRANT`, e só o `app_notificador` (e o dono) acessa. O `args` de cada job leva
   no máximo um número de agendamento: nunca texto, título, id de card nem de pessoa.
   - O SQL do pacote entra **byte a byte** em `db/migrations/sql/vendor/procrastinate-3.12.0-schema.sql`, aplicado pela
     revisão Alembic com `search_path = procrastinate`. Um teste compara o arquivo com o do pacote instalado: **subir o
     Procrastinate sem uma migration nova quebra o CI**.
   - `ALTER DEFAULT PRIVILEGES` no schema dá a tudo o que o pacote criar, hoje e depois, acesso só ao notificador; a revisão
     tira o `EXECUTE` de `PUBLIC` das funções (o Postgres o concede por padrão e o SQL do pacote não revoga).
   - A lista de tabelas sem RLS é fechada em `test_endurecimento.py`: qualquer outra tabela sem RLS quebra o teste. Outro
     teste prova que nenhum objeto `procrastinate_*` existe fora do schema próprio.
   - O conector abre a conexão com `search_path = procrastinate, pg_catalog`: nenhum objeto de `public` entra no caminho do
     notificador.
4. **Matriz de privilégios de todos os papéis, travada em arquivo.** `db/tests/matriz_privilegios.json` guarda, por papel
   (`app_api`, `app_worker`, `app_notificador`, `app_intake`, `app_auditor`), o que cada um pode em tabela, coluna e função
   (`has_table_privilege`, `has_column_privilege`, `has_function_privilege`), só nos schemas em que tem `USAGE`. O teste
   compara o efetivo com o arquivo; mudar qualquer privilégio sem mudar o arquivo, **de propósito, em revisão**, quebra o CI. A
   matriz vale também como prova do fechamento do `app_worker`: sem `mesa.comentario.texto`, sem título, descrição nem
   `confidencialidade` de `mesa.tarefa`.
5. **Alerta de SLA: um livro, um índice único e uma transação.** `mesa.sla_alerta` guarda cada alerta já gerado com
   `UNIQUE (card, relógio, nível, vencimento)`. A rodada insere a chave **e** notifica na **mesma transação**: duas réplicas na
   mesma chave nunca notificam duas vezes, e um `kill -9` no meio desfaz tudo, e a rodada seguinte refaz. O livro só tem ids,
   datas e enums, e **ninguém tem `GRANT` nele**: só as funções `SECURITY DEFINER` (dono das tabelas) o leem e gravam.
6. **Quem é avisado de quê.** A situação vem de `mesa.sla_situacao()`, a fonte única da 0011. Pausado, encerrado e sem política
   não alertam.

   | Situação | Quem recebe |
   | --- | --- |
   | `atencao` (80 % do prazo) | o responsável; sem responsável, os coordenadores da área dona |
   | `estourado` | o responsável, os coordenadores da área dona e a chefia |

   Todos passam por `mesa.usuario_ve_card()` (ADR 0008): card restrito só chega a quem o vê, e quem perdeu o acesso não recebe
   (o alerta conta como gerado). **Quem passa a ser responsável depois não recebe o que já saiu**; recebe a atribuição.
7. **Ciclo de vida do alerta NÃO LIDO: acompanha o card, na mesma transação de quem mexeu nele.** O card encerrado continua
   visível na RLS, então, sem isto, o alerta ficaria no sino de um card que já acabou.
   - O card **encerra** (concluído ou cancelado): os não lidos somem.
   - A **primeira ação acontece**: some o de primeira ação. O **vencimento muda** (pausa, recálculo do calendário): some o do
     relógio que mudou, e a rodada gera de novo **se ainda for o caso**. O vencimento faz parte da chave de propósito, então
     o alerta é outro (re-arme).
   - O alerta de `estourado` **substitui** o de `atencao` não lido da **mesma pessoa, card e relógio**, sem duplicidade no
     sininho. Se a pessoa **já leu** o de atenção, ele fica de registro e o de estourado chega ao lado. A substituição é por
     relógio: nunca leva o de outro.
   - O alerta já lido sai pela retenção (decisão 9).
8. **Auditoria agregada, sem `INSERT` do notificador.** A rodada que gera `n > 0` alertas grava um único evento
   `sla.alerta_gerar` com `{n, papel_banco}` (sem id de card nem de pessoa; ator `servico`), por `auditoria.registrar()`
   chamada **de dentro** da função `SECURITY DEFINER`. O `app_notificador` não tem `EXECUTE` em `registrar()` nem acesso a
   `auditoria.evento`. Rodada com `n = 0` não grava nada. A cadeia de hash continua fechando: `verificar_cadeia()` é conferida
   depois de rodadas com dois workers de verdade.
9. **Retenção por tempo, em lotes.** `mesa.retencao_manter(limite)` apaga, por chamada e por categoria, até `limite` linhas
   (padrão 1000, de 1 a 10 000), com `FOR UPDATE SKIP LOCKED`: a linha travada por outra transação (a pessoa marcando como
   lida, uma fusão) é pulada e cai no lote seguinte. Regras do ADR 0008: lida há mais de **30 dias**, qualquer uma com mais de
   **90**, e no máximo **200 por pessoa**. Novo: o livro de alertas de card encerrado há mais de **180 dias** (as notificações
   que ainda apontem para ele saem junto, por `ON DELETE CASCADE`). **180 dias é prazo técnico, não jurídico**: o alerta é
   derivado e some do sino bem antes. A poda oportunista da 0018 continua como segunda barreira. O worker repete o lote até
   a categoria vir vazia, com teto de 20 rodadas por execução.
10. **Idempotência e concorrência.** Toda tarefa é **idempotente**: rodar de novo, ou duas vezes ao mesmo tempo, dá o mesmo
    estado final. Em camadas:
    - `pg_try_advisory_xact_lock(7005, n)`: `1` gera alertas e `2` faz a retenção. **Só try-lock, nunca espera**: quem não
      consegue o lock devolve 0 na hora e a rodada seguinte cobre.
    - O livro e o índice único decidem quem gerou.
    - `queueing_lock` por tarefa: no máximo **um job esperando** de cada tarefa, então um worker parado por horas não acumula
      uma montanha de execuções para quando voltar.
11. **Quatro tarefas, lista fechada.** Todas periódicas, agendadas pelo próprio worker, com o `timestamp` do agendamento como
    único argumento (um teste confere a assinatura). Fila `notificador` para o alerta e `manutencao` para o resto, para a
    retenção não atrasar o alerta.

    | Tarefa | Quando | O que faz |
    | --- | --- | --- |
    | `alertas_sla` | a cada 10 min | `mesa.sla_alertas_gerar(500)`; loga só a contagem |
    | `retencao_notificacoes` | a cada 6 h | `mesa.retencao_manter(1000)`, repetido até esvaziar |
    | `limpar_jobs` | 03:30, todo dia | tira da fila o job terminado há mais de 168 h (7 dias), qualquer desfecho |
    | `encerrar_jobs_parados` | a cada 5 min | encerra como falho o job `doing` de worker sem batimento e tira o registro dele |

    O trabalho de verdade mora no banco; o código Python só chama a função e loga a contagem.
12. **Como o worker vive e morre.**
    - **`SIGTERM`** para de pegar job novo, **espera o em andamento** (até 20 s), tira o próprio registro da fila e sai com
      código 0. O grace do Docker (30 s) é maior que o do worker.
    - **`kill -9` ou queda do host**: a transação do banco some junto com o processo, então **não há estado parcial**. O job
      fica `doing` sem dono; depois de **30 s sem batimento** (`batimento_morto_s`), `encerrar_jobs_parados` o encerra como
      falho e tira o registro do worker morto, e a próxima rodada entrega o que faltou, exatamente uma vez. O prazo do
      Procrastinate para isso (30 s) e o do worker são o mesmo valor, configurado num lugar só.
    - **Healthcheck sem HTTP**: `python -m gabinete_api.worker.saude` olha o batimento do worker no banco (aceita até 45 s,
      1,5 vez o prazo de worker morto). Sem porta publicada, sem rota, sem `ports:`.
    - **Ao subir, cada worker agenda a última marca de cada tarefa periódica** (a mesma marca nos dois: o Procrastinate
      deduplica), então cada tarefa roda **uma vez no arranque**, sem esperar o próximo relógio. É desejado: um worker que
      sobe depois de uma pausa já recupera o atraso.
    - **Relógio real.** O worker é outro processo e outro papel: `app.agora_simulada` só vale para sessão de superusuário
      (testes), então ele usa o relógio verdadeiro.
13. **Container endurecido.** O serviço `worker` do compose usa a mesma imagem da API, com outro comando e outra credencial:
    sem porta, `read_only`, `cap_drop: [ALL]`, `no-new-privileges` e `tmpfs` só em `/tmp`. Um serviço `papeis` roda o
    `01-roles.sql` (idempotente) a cada subida: o Postgres só executa a pasta `db/init` na **primeira** criação do volume, e
    sem isto um volume antigo ficaria sem o papel novo. Só desenvolvimento: em staging e produção os papéis vêm do Terraform.
14. **Log com lista fechada de eventos, e falha sem texto.** `worker.iniciado`, `worker.encerrado`, `worker.alertas_gerados`
    (`n`), `worker.retencao_concluida` (`n_notificacoes`, `n_alertas`), `worker.jobs_antigos_removidos`,
    `worker.jobs_parados_encerrados` (`n`), `worker.job_falhou` (`tarefa`) e `worker.falha_fatal`. A tarefa que falha loga só o
    **tipo** do erro e o `sqlstate`, nunca o texto: o `DETAIL` de um erro do Postgres pode trazer a linha. O Procrastinate não
    guarda o erro, só o estado do job.
15. **Interface: dois tipos novos, sem autor.** `sla_atencao` e `sla_estourado` no sininho dizem **qual prazo e em que ponto**
    ("Prazo de conclusão em atenção", "Prazo da primeira ação estourado"), com o título do card de hoje, lido sob a RLS de quem
    vê. Sem foto de ninguém: um ícone decorativo (calendário para atenção, triângulo para estourado) nas cores do selo do card.
    O significado está no texto, nunca só na cor nem no ícone. A API só ganha o campo `relogio` (nulo nos demais tipos), e o
    cliente **recusa** resposta em que um tipo de SLA venha sem relógio, ou um tipo comum venha com ele. Zero `style=`.
16. **Dependências.** Só `procrastinate==3.12.0` e o que ele puxa: `asgiref` 3.13.0, `attrs` 26.1.0, `croniter` 7.0.0 e
    `python-dateutil` 4.0.0 (o resto, `psycopg` incluído, já estava). Todas com mais de 7 dias de publicação e com os hashes do
    `uv.lock` conferidos contra o PyPI em 04/12/2026 (a mais nova, o próprio Procrastinate, tinha 15 dias). O Procrastinate roda
    em Python 3.14 e PostgreSQL 18 sem ajuste. O Trivy (varredura de dependências) é obrigatório no CI por causa dele.

## Desvios do que foi pedido, e por quê

- **O fechamento do `app_worker` foi um pouco além do literal.** A proposta pedia sem `mesa.comentario.texto` e sem título,
  descrição nem `restrito` de `mesa.tarefa`. A migration fecha **todo** acesso do `app_worker` a card, compartilhamento,
  comentário, histórico de status e `v_wip_por_pessoa`, e as funções de card. Deixar o `SELECT` por coluna sobraria uma
  política `USING (true)` que o S5 poderia reabrir sem ver.
- **O que o `app_worker` mantém fora de `mesa`** (`atendimento`, `gip`, `core`, `EXECUTE` de `auditoria.registrar()`) foi
  **de propósito deixado como estava**: é o que o S5 usa, e fechar sem uso real seria adivinhar. Fica registrado, e a matriz de
  privilégios o trava: qualquer mudança aparece em revisão.
- **O worker roda cada tarefa no arranque.** O Procrastinate agenda a última marca de cada tarefa periódica quando um worker
  sobe; não há como desligar sem trocar a biblioteca. É inofensivo (as tarefas são idempotentes, com `queueing_lock`), e a
  decisão 12 o aproveita.

## O que não entra

- **E-mail, WhatsApp e Google Calendar:** o e-mail, as preferências e o resumo entraram no #37 ([ADR 0010](0010-canais-de-saida-para-a-equipe.md)); WhatsApp e Google Calendar ficam condicionados a aval externo e a PR próprio. Nada disso nesta entrega.
- **Texto de comentário ou título de card em qualquer mensagem de saída:** nunca. O título só aparece no sininho, lido ao vivo
  sob a RLS.
- **Reaproveitar o `app_worker` para o notificador:** descartado (decisão 1).
- **Um segundo serviço de fila (Redis, RabbitMQ) ou o Keycloak no caminho crítico:** o PostgreSQL já é a dependência de tudo.
- **Alertar card sem política de SLA, pausado ou encerrado:** não há prazo correndo.

## Consequências e riscos residuais

| Risco | Situação |
| --- | --- |
| A fila não tem RLS | Exceção documentada e travada em teste. O notificador é o único com acesso, e o `args` dos jobs não leva texto nem id. Se ele for comprometido, lê e apaga jobs; **não lê card, comentário nem contato**. |
| Comprometer o `app_notificador` | Só executa duas funções. O pior caso é gerar o que já seria gerado e apagar notificação vencida (que a retenção apagaria). Não grava na auditoria. |
| Alerta até 10 minutos depois de o card estourar | Aceito: é a cadência da tarefa. O selo no card é calculado na hora. |
| Um job `doing` de worker morto fica até 5 min depois dos 30 s | Aceito: é a cadência de `encerrar_jobs_parados`. Nada fica parcial e a rodada seguinte refaz. |
| Pausa longa do worker | Sem montanha de jobs (`queueing_lock`). A primeira rodada depois gera o que faltou, no limite de 500 por rodada. |
| Duas réplicas ao mesmo tempo | Seguro (try-lock, livro e transação). Em compensação, uma delas devolve 0 na rodada em que perdeu o lock. |
| Atualizar o Procrastinate | Exige uma migration nova (teste compara o SQL vendorizado) e passar de novo pela regra dos 7 dias e pelo Trivy. |
| Quem passa a ser responsável depois do alerta não o recebe | Desenho: ele recebe a atribuição, e a chefia e a coordenação já foram avisadas. |
| `app_worker` ainda lê `atendimento.contato` (cifrado) | Mantido para o S5; sem a chave privada, não decifra (ADR 0005). |

## Verificação

- Banco (`db/tests/test_worker_alertas_sla.py`, com `app.agora_simulada`): atenção só ao responsável, e uma vez; sem responsável,
  aos coordenadores e não à chefia; estourado ao responsável, à coordenação e à chefia; card restrito só a quem vê; responsável
  que perdeu o acesso não recebe; pausado, encerrado e sem política não alertam; novo vencimento re-arma e o não lido antigo
  some; estourado substitui o de atenção não lido e **não apaga o que a pessoa já leu**; encerrar tira o não lido mesmo com o
  card visível; primeira ação feita tira o de primeira ação; os dois relógios geram alertas diferentes; notificação de SLA
  incoerente é recusada pelo banco; apagar o alerta leva as notificações; auditoria agregada só com `n > 0`, pelo corpo da
  função, com a cadeia fechando; o notificador audita sem nenhum acesso à auditoria; o limite corta a rodada e o resto sai na
  seguinte; limite inválido é recusado; rodada em curso em outra conexão devolve 0 sem esperar; retenção por 30, 90 dias e teto
  de 200 e só isso; livro de alertas só de card encerrado há mais de 180 dias; lote de 1; **linha travada é pulada, não esperada**.
- Matriz e endurecimento (`db/tests/test_matriz_privilegios.py`, `test_endurecimento.py`): matriz de todos os papéis igual à
  referência; nenhum papel com superpoder, com membro, com `CREATE` ou `TEMP` no banco; o notificador só executa as duas funções
  e mexe na fila; `app_worker` fechado em `mesa`; só o notificador chama as funções do worker; a fila só mora no schema
  próprio, sem RLS e só com o acesso do notificador; o SQL da migration é o do pacote instalado.
- Worker (`apps/api/tests/unit/test_worker_app.py`, sem banco): configuração e limites; a URL da API nunca é aceita no lugar da
  do notificador; a lista fechada de tarefas, cada uma com fila e `queueing_lock`; o agendamento periódico; o job só leva o
  `timestamp`; tarefa que falha loga só tipo e nome; healthcheck sem banco sai com 1 sem vazar nada.
- Worker com Postgres real e **processos de verdade** (`apps/api/tests/integration/test_worker_banco.py`): **dois workers
  de pé** geram cada alerta uma vez, com **um** evento de auditoria agregado e a cadeia fechando; a trava de fila recusa o mesmo
  job duas vezes; seis rodadas simultâneas direto no banco geram cada alerta uma vez; `SIGTERM` sai com 0, tira o registro da
  fila e o healthcheck acompanha; `SIGTERM` com job em andamento **espera o job terminar**; **`kill -9` com o job preso**: nenhum
  estado parcial, o job órfão é encerrado como falho por outro worker e a rodada seguinte entrega **uma vez só**; falha de
  tarefa vai ao log só com tipo e nome, e a falha desfaz tudo; o login real do notificador não lê tabela da aplicação nem
  escreve na auditoria. Os testes de processo pulam no Windows (sinais POSIX) e rodam no CI e na imagem.
- API (`apps/api/tests/integration/test_notificacoes_banco.py`): o alerta aparece no sino sem autor, com o relógio e o título ao
  vivo, e ninguém mais o vê; o de estourado substitui o de atenção não lido e convive com o já lido; **encerrar o card
  (concluído ou cancelado) tira o não lido da lista e da contagem, o lido fica e o card segue visível**.
- Web (Vitest): os quatro textos; o ícone e as cores do selo, sem foto e sem `style=`; o cliente recusa tipo de SLA sem relógio
  e relógio em tipo comum; o build tem zero `style=`.
- Fora do automático, conferido à mão no compose local: o worker saudável sem porta publicada, e o sininho em
  `http://localhost:8000/`.

## Pendências para o #37 em diante

- Preferências por tipo de aviso e horário de silêncio, o outbox e o e-mail, com o consentimento definido antes.
- Resumo diário e a regra "o que vira mensagem externa" (nunca título nem texto de comentário; só o link para o sininho).
- WhatsApp (#38) e Google Calendar (#39), cada um com a própria revisão de LGPD e de supply chain.
- Rever, com o uso real da equipe, os limiares (80 % do prazo), a cadência de 10 minutos e os tetos de 200.
