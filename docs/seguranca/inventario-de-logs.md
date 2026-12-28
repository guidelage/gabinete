# Inventário de logs

Controle ASVS 5.0.0 V16.1.1: cada fonte de log, o que ela grava, para quê e a garantia de que **nenhum dado pessoal ou
segredo** vai para o log. Mudou um evento ou um campo? Atualize esta página no mesmo PR.

Regra geral, que vale para todas as fontes: log não leva título ou descrição de card, relato ou contato de cidadão,
nome, e-mail, telefone, CPF, `sub` do IdP, cookie, token, `code`, `state`, query string nem o texto de exceção do banco.
Quem precisa saber **quem fez o quê** consulta a trilha de auditoria (`auditoria.evento`), que é imutável e encadeada
(ADR 0004). O log serve para operar e para correlacionar com ela, pelo `request_id`.

## 1. Fontes

| Fonte | Onde sai | Formato | Garantia de ausência de dado pessoal |
| --- | --- | --- | --- |
| API (`gabinete_api.*`) | stderr do container `api` | JSON, uma linha por evento (`logs.py`) | Campos de lista fechada; nome do evento fixo (regra do Semgrep `gabinete-log-evento-fixo`); argumentos de interpolação descartados; exceção sem texto em toda a cadeia |
| Worker (`gabinete_api.worker`, PR #36) | stderr do container `worker` | JSON, uma linha por evento, pelo **mesmo** `logs.py` | Mesma lista fechada de campos e mesma regra do Semgrep (`gabinete-log-evento-fixo`); eventos só com contagens e o nome fixo da tarefa; o job da fila não leva texto; tarefa que falha loga só o tipo e o `sqlstate` do erro (ver abaixo) |
| Uvicorn (`uvicorn`, `uvicorn.error`) | stderr do container `api` | JSON, pelo mesmo formatador | Só o modelo da mensagem, sem argumentos; exceção sem texto |
| Log de acesso do uvicorn (`uvicorn.access`) | **desligado** (`--no-access-log` no `Dockerfile.dev`) | — | Substituído por `http.requisicao`. Se alguém religar, o filtro do PR #19 tira a query e o formatador JSON tira os argumentos |
| Outras bibliotecas (psycopg, httpx, asyncio) | stderr do container `api`, a partir de WARNING | JSON, pelo handler do logger raiz | Sem o handler no raiz, elas cairiam no `logging.lastResort` e imprimiriam o texto da exceção |
| Postgres | stderr do container `db` | texto do Postgres | `log_error_verbosity = terse`: sem `DETAIL`, `HINT`, `QUERY` e `CONTEXT`, então a linha recusada por um `CHECK` ("Failing row contains") não vai para o log (achado A6). `log_min_error_statement = panic`: sem a linha `STATEMENT` do comando que falhou, que gravaria inteiro um SQL avulso com literal (o app manda os valores como parâmetro). Conferido no compose com um sentinela: só a mensagem de erro fica no log |
| Dex (IdP de dev) | stderr do container `dex` | texto do Dex | Só em dev, com contas fictícias. Em homologação o IdP é o Zitadel Cloud (ADR 0002), com log próprio fora do gabinete |
| Trilha de auditoria (`auditoria.evento`) | banco, imutável | linha por evento, encadeada por hash | `registrar()` recusa e-mail, telefone e chave de telefone antes do `INSERT` (0003); leva `request_id` desde a 0012 |

## 2. Campos de uma linha da API

| Campo | Sempre? | O que é |
| --- | --- | --- |
| `ts` | sim | Instante em UTC, ISO 8601 com milissegundos (`2026-12-01T22:31:05.123Z`) |
| `nivel` | sim | `info`, `warning`, `error` ou `critical` |
| `logger` | sim | Nome do logger (`gabinete_api.http`, `uvicorn.error`...) |
| `evento` | sim | Nome fixo do evento (tabela abaixo). Nome fora do padrão vira `evento_invalido`; logger de terceiros vira `terceiro.<logger>` |
| `mensagem` | só terceiros | O modelo da mensagem, sem os argumentos (`Started server process [%d]`) |
| `request_id` | quando há requisição | UUID gerado no servidor a cada requisição, devolvido em `X-Request-ID` e gravado na auditoria. O `X-Request-ID` que vier do cliente é ignorado |
| `metodo`, `rota`, `status`, `duracao_ms` | em `http.requisicao` | `rota` é o **modelo** da rota (`/mesa/cards/{card_id}`); sem rota casada, `nao_roteada`. Nunca o caminho real nem a query |
| `usuario_id` | em `http.requisicao`, com sessão | O UUID técnico do usuário. Nunca nome, e-mail ou `sub` |
| `tipo_erro`, `status_idp`, `sqlstate`, `motivo`, `acao` | por evento | Códigos técnicos fixos |
| `escopo` | em `consulta.busca_falhou` | Nome fixo do escopo da busca (`flow30`, `disk30`, `crm30`, `agenda`, `redes`, `territorio`). Nunca a pergunta nem os termos |
| `chave_versao`, `origem`, `recurso_id` | eventos de cifra (PR #87) | Versão da chave de cifra, nome fixo da tabela cifrada e o **id técnico** (UUID) da linha que não abriu. Nunca nome, telefone, e-mail, DEK nem chave |
| `n`, `n_notificacoes`, `n_alertas`, `n_saidas`, `n_enviadas`, `n_descartadas`, `n_falhas`, `tarefa` | nos eventos do worker | **Contagens** (quantos alertas, quantas notificações e alertas apagados, quantos jobs encerrados) e o **nome fixo** da tarefa (`alertas_sla`, `retencao_notificacoes`, `limpar_jobs`, `encerrar_jobs_parados`). Nunca id de card nem de pessoa, nem argumento de job |
| `motivo` (no worker) | em `worker.saida_falhou` e `worker.email_desligado` | **Código fixo** (`tempo_esgotado`, `smtp`, `tls`, `autenticacao`, `destinatario_recusado`, `dns`, `destino_nao_permitido`, `destino_invalido`, `item_invalido`, `erro_inesperado`, `flag_desligada`). Nunca o endereço nem o texto do erro do SMTP |
| `erro` | quando há exceção | Lista da cadeia (`__cause__` e `__context__`), cada elo com `tipo`, `sqlstate` (se for do psycopg) e `frames` (`arquivo:linha:função`). **Nunca o texto da exceção**, em nenhum elo |

Todo valor de texto é cortado em 200 caracteres. O JSON escapa a quebra de linha, então ninguém injeta uma linha falsa.

## 3. Eventos da API

| Evento | Nível | Quando | Campos além dos fixos | Finalidade |
| --- | --- | --- | --- | --- |
| `http.requisicao` | info (`debug` no sucesso do polling) | Toda resposta, inclusive 404, 422 e 500. **Exceção:** o `200` de `GET /mesa/notificacoes/contagem` sai em `debug` (ver abaixo) | `metodo`, `rota`, `status`, `duracao_ms`, `usuario_id` | Operação, latência e correlação com a auditoria |
| `http.erro_nao_tratado` | error | Exceção que nenhuma rota tratou; o middleware responde 500 genérico | `erro` | Diagnóstico sem expor dado |
| `readyz.banco_indisponivel` | warning | `/readyz` não fala com o banco | `erro` | Saúde do serviço |
| `app.tela_sem_index` | warning | `GABINETE_WEB_DIST` sem `index.html` | — | Configuração |
| `auth.idp_inacessivel` | warning | Discovery ou JWKS sem resposta do IdP | `tipo_erro` | Saúde do login |
| `auth.idp_resposta_invalida` | warning | IdP respondeu com status inesperado | `status_idp` | Saúde do login (sem a URL) |
| `auth.discovery_emissor_diferente` | error | O `issuer` do discovery não é o configurado | — | Segurança do login |
| `auth.idp_inacessivel_na_troca` | warning | Troca do `code` sem resposta do IdP | `tipo_erro` | Saúde do login |
| `entrada.falhou` | warning | A promoção da entrada automática falhou no banco | `tipo_erro`, `sqlstate` | Saúde da entrada automática |
| `entrada.banco_indisponivel` | warning | A entrada automática não conectou ao banco | `tipo_erro` | Saúde da entrada automática |
| `entrada.erro_nao_registrado` | warning | Não deu para gravar o erro da entrada na quarentena | — | Saúde da entrada automática |
| `entrada.honeypot` | info | Formulário público com o honeypot preenchido (descartado) | — | Detectar robô |
| `auth.idp_recusou_a_troca` | warning | IdP recusou a troca do `code` | `status_idp` | Login, sem o corpo, que ecoaria o `code` |
| `auth.login_pendente_falhou` | error | Não deu para guardar o login pendente | `erro` | Diagnóstico |
| `auth.callback_consumo_falhou` | error | Não deu para consumir o login pendente | `erro` | Diagnóstico |
| `auth.sessao_criacao_falhou` | error | Não deu para criar a sessão | `erro` | Diagnóstico |
| `auth.logout_revogacao_falhou` | error | Não deu para revogar a sessão no logout (o cookie é apagado mesmo assim) | `erro` | Diagnóstico |
| `contato.decifrar_falhou` | critical | A API não conseguiu decifrar um contato do Disk30 (chave errada, blob adulterado). Na lista e no detalhe do protocolo a linha sai com `cifra_invalida: true` e o resto segue (PR #87); `ler_contato()` continua levantando `CifraInvalida` | `tipo_erro`, `recurso_id` (id da demanda), `chave_versao` | Integridade da cifra (ADR 0005), sem o contato nem a chave |
| `crm.decifrar_falhou` | critical | A API não conseguiu decifrar uma pessoa do CRM30 (chave errada, blob adulterado); o item sai com `cifra_invalida: true` e sem campos, o resto da lista segue (PR #87) | `tipo_erro`, `recurso_id` (id da pessoa), `chave_versao` | Integridade da cifra (ADR 0005 e 0016), sem o valor nem a chave |
| `conversas.decifrar_falhou` | critical | A API não conseguiu decifrar o contato de uma conversa do Disk30 ao montar a lista; a conversa sai com `cifra_invalida: true`, sem nome nem telefone, e o resto da lista segue (PR #87). Abrir a conversa continua recusando (`500 cifra_invalida`) | `tipo_erro`, `recurso_id` (id da conversa), `chave_versao` | Integridade da cifra (ADR 0005 e 0015), sem o texto nem a chave |
| `cifra.canario_gravado` | info | Primeira subida da API com esta `chave_versao`: a amostra do que já está cifrado abriu e o canário foi gravado (migration `0056`) | `chave_versao`, `n` (linhas da amostra) | Marca o início da proteção; sem chave nem DEK |
| `cifra.canario_validado` | info | Subida da API: o canário da versão atual abriu com as chaves carregadas | `chave_versao` | Conferência de rotina |
| `cifra.canario_incompativel` | critical | O canário não abriu, ou a amostra do que já está cifrado não abriu: o conjunto de chaves carregado não é o dono dos dados. A API **não sobe** (`ChaveCifraIncompativel`) | `chave_versao` | Chave regerada, variável trocada ou backup sem o cofre; sem segredo na mensagem |
| `cifra.canario_amostra_incompativel` | critical | Qual linha da amostra não abriu (antes de gravar o primeiro canário) | `origem` (`crm.pessoa`, `atendimento.contato`, `atendimento.conversa`), `recurso_id`, `chave_versao` | Indica onde está o dado incompatível; só o id técnico |
| `cifra.canario_banco_indisponivel` | critical | Na subida, o banco não respondeu: nem validar nem gravar o canário. A API não sobe (`CanarioIndisponivel`, mensagem fixa, sem URL) | — | Falha fechada, sem a URL do banco |
| `crm.hidratar_falhou` | error | A hidratação de uma casca do backfill falhou (`motivo`: `campo_invalido` ou outro); a casca fica pendente e será tentada de novo | `motivo` | Saúde da migração lazy, sem id de pessoa nem dado |
| `consulta.busca_falhou` | warning (`info` na recusa de privilégio) | Um escopo da busca da Consulta30 falhou no banco: a resposta sai sem ele ("não consegui consultar agora" ou sem acesso) e os outros seguem | `escopo`, `tipo_erro`, `sqlstate` | Falha que antes era engolida em silêncio; sem a pergunta nem o texto do erro |
| `auditoria.registro_falhou` | error | O BFF não conseguiu gravar um evento de segurança | `acao`, `erro` | A trilha não pode falhar calada |
| `anexo.storage_indisponivel` | error | O storage de objetos não respondeu ao colocar, ler, remover ou listar (tempo curto, uma nova tentativa) | `acao` (`colocar`, `ler`, `remover`, `listar`) | Saúde do storage (ADR 0006), sem chave de objeto, nome nem URL |
| `anexo.storage_limpeza_falhou` | warning | Depois de um envio que falhou, ou de um `DELETE` já confirmado no banco, o objeto não pôde ser apagado: sobra um **órfão cifrado** | `acao` (`enviar`, `remover`) | Alimenta a conciliação manual de órfãos |
| `anexo.antivirus_indisponivel` | error | O ClamAV não respondeu, estourou o tempo ou devolveu resposta estranha; o envio falha fechado (503) | `motivo` (`conexao`, `resposta`) | Saúde do antivírus (ASVS 5.4.3) |
| `anexo.antivirus_detectou` | warning | O ClamAV marcou o arquivo como infectado; nada é guardado | — | Sinal de segurança. **Nunca** a assinatura, o nome do arquivo nem quem enviou (a requisição já leva `usuario_id` e `request_id`) |
| `anexo.processamento_falhou` | warning ou error | O processo filho de imagem estourou o tempo (`tempo`), morreu (`filho_morreu`) ou nem iniciou (`sem_processo`, error) | `motivo` | Saúde do decodificador e sinal de arquivo hostil |
| `anexo.integridade_falhou` | error | No download, o objeto sumiu do storage (`objeto_ausente`) ou a tag GCM ou o SHA-256 não fecharam (`cifra_ou_hash`); a resposta é 404 ou 500 genérica e nenhum byte sai | `motivo` | Adulteração, troca de objeto ou restauração parcial (T10) |

Eventos do perfil (PR #34, [ADR 0007](../adr/0007-perfil-nome-de-exibicao-foto-de-avatar-e-conta-no-idp.md)). Nenhum leva o
nome de exibição, o nome institucional nem o conteúdo da foto; a pessoa só aparece pelo `usuario_id` da requisição:

| Evento | Nível | Quando | Campos além dos fixos | Finalidade |
| --- | --- | --- | --- | --- |
| `perfil.storage_limpeza_falhou` | warning | Depois do COMMIT de uma troca ou remoção de foto, o objeto antigo não pôde ser apagado: sobra um **órfão** sob chave opaca | `acao` (`avatar_trocar`, `avatar_remover`, `avatar_moderar`) | A conciliação (`gabinete_api.arquivos.conciliar`) remove; serve para acompanhar a frequência |
| `perfil.avatar_commit_incerto` | error | O COMMIT da troca de foto falhou com resultado incerto: o objeto novo **fica** (apagá-lo poderia deixar a linha apontando para o nada) | — | Pede conferência da conciliação; deve ser raríssimo |
| `perfil.avatar_integridade_falhou` | error | Ao servir a foto, o objeto sumiu do storage (`objeto_ausente`) ou o SHA-256 não fechou (`hash`); a resposta é 404 ou 500 genérica e nenhum byte sai | `motivo` | Sinal de adulteração ou de storage restaurado sem o banco |

Notificações, @menções e Seguir card (PR #35, [ADR 0008](../adr/0008-notificacoes-mencoes-e-seguir-card.md)). **Nenhum evento
de log novo**: as rotas novas aparecem só como `http.requisicao`, pelo **modelo** da rota (`/mesa/notificacoes/{notificacao_id}/lida`,
`/mesa/cards/{card_id}/seguir`), sem id, sem título de card, sem texto de comentário, sem nome e sem a lista de mencionados.

- **Polling.** A tela chama `GET /mesa/notificacoes/contagem` a cada 60 s em toda aba aberta. O **sucesso** (`200`) dessa rota
  sai em `debug` (`ROTAS_DE_POLLING` em `logs.py`) para não afogar o `info` com uma linha por minuto por pessoa; qualquer
  falha (`401` de sessão vencida, `5xx`) continua em `info`. A rota **não renova** a sessão (STRIDE S7), então a linha de
  `401` também mostra a sessão que expirou por inatividade.
- **Auditoria** (`auditoria.evento`, só ids): `tarefa.seguir` e `tarefa.deixar_de_seguir`, **só quando a pessoa** muda o
  estado (o auto-seguir não gera evento), e `tarefa.comentar` ganha `n_mencionados` (só a contagem, nunca os ids nem o
  texto). **Criar e ler notificação não se audita** (STRIDE R4).

Checklists, atividade e moderação de foto (PR #38, [ADR 0011](../adr/0011-checklists-nomeados-atividade-do-card-e-moderacao-de-foto.md)).
**Nenhum evento de log novo.** As rotas novas (`/mesa/cards/{card_id}/checklists`, `/mesa/checklists/{checklist_id}`,
`/mesa/checklist-itens/{item_id}`, `/perfil/fotos-da-equipe` e `/pessoas/{usuario_id}/avatar/moderar`) aparecem só em
`http.requisicao`, pelo **modelo da rota**, sem id, título nem texto. A moderação reaproveita `perfil.storage_limpeza_falhou`
(com `acao` = `avatar_moderar`) quando o objeto da foto não pôde ser apagado depois do COMMIT.

- **Auditoria** (`auditoria.evento`, **só ids e totais**, nunca título nem texto): `tarefa.checklist_criar`,
  `tarefa.checklist_renomear`, `tarefa.checklist_remover` (com o total de itens apagados), `tarefa.checklist_reordenar`,
  `tarefa.checklist_item_incluir`, `tarefa.checklist_item_marcar`, `tarefa.checklist_item_editar`,
  `tarefa.checklist_item_remover` e `perfil.avatar_moderar` (os dois ids e o **motivo da lista fechada**). Marcar de novo sem
  mudar o valor não gera evento. A atividade do card (`mesa.tarefa_atividade`) é uma tabela, não um log: guarda só quando.

Worker, alertas de SLA e retenção (PR #36, [ADR 0009](../adr/0009-worker-alertas-de-sla-e-retencao.md)). O worker é outro
processo (`python -m gabinete_api.worker`), com o mesmo formato JSON. **Nenhum evento leva título de card, texto de
comentário, nome, id de card ou de pessoa**: o que ele sabe é um número de alertas e o nome da tarefa.

| Evento | Nível | Quando | Campos além dos fixos | Finalidade |
| --- | --- | --- | --- | --- |
| `worker.iniciado` | info | O worker abriu a conexão e vai pegar jobs | `acao` (`iniciar`) | Operação |
| `worker.encerrado` | info | O worker terminou o que fazia, tirou o registro da fila e vai sair (SIGTERM) | `acao` (`encerrar`) | Operação |
| `worker.alertas_gerados` | info | Cada rodada de alertas de SLA (a cada 10 min); `n = 0` quando nada era novo | `n`, `duracao_ms` | Operação e correlação com o evento de auditoria `sla.alerta_gerar` |
| `worker.retencao_concluida` | info | Cada execução da retenção das notificações e do outbox de e-mail (a cada 6 h) | `n_notificacoes`, `n_alertas`, `n_saidas`, `duracao_ms` | Conferir que a poda roda e quanto apaga |
| `worker.resumos_enfileirados` | info | Cada execução do enfileirador do resumo matinal (a cada 5 min); `n = 0` quando ninguém estava na hora | `n`, `duracao_ms` | Conferir que o resumo do dia é enfileirado uma vez por pessoa |
| `worker.saidas_processadas` | info | Cada execução do envio de e-mail (a cada minuto) **que tinha algo a processar** (sem item, não loga) | `n_enviadas`, `n_descartadas`, `n_falhas`, `duracao_ms` | Operação e correlação com os eventos de auditoria `saida.*` |
| `worker.saida_falhou` | warning ou error | Um e-mail não saiu: o provedor falhou (warning, com o código) ou o item veio inválido ou houve erro inesperado (error, só tipo e frames) | `motivo` | Diagnóstico do relay sem expor o destinatário |
| `worker.email_desligado` | warning | Uma vez, ao subir: o envio de e-mail está desligado (padrão fora de dev; a configuração só liga de propósito) | `motivo` (`flag_desligada`) | Lembrar que o outbox não está sendo esvaziado |
| `worker.jobs_antigos_removidos` | info | A limpeza diária dos jobs terminados há mais de 7 dias | `duracao_ms` | Operação |
| `worker.rotina_agendada` | info | O relógio do agendador interno executou uma rotina (ADR 0018) | `rotina` (nome fixo), `status` (ok, parcial, erro, ignorado), `duracao_ms`; nunca o token nem o corpo da resposta da API | Operação |
| `agendador.banco_falhou` / `agendador.rotina_falhou` | warning / error | Uma rotina do agendador falhou na API (rotina `coleta_redes`, `radar_rss` ou `automacoes_avaliar`) | `rotina`, `sqlstate` (ou o tipo do erro no traço); nunca a URL do feed, a chave nem texto de terceiros | Operação |
| `worker.jobs_parados_encerrados` | warning | Só quando há job `doing` de um worker sem batimento (morreu por `kill -9` ou queda do host) | `n` | Sinal de que um worker caiu no meio de um job |
| `worker.job_falhou` | error | Uma tarefa levantou exceção; o Procrastinate marca o job como falho | `tarefa`, `erro` (só tipo, `sqlstate` e frames; **nunca o texto**) | Diagnóstico sem expor dado: o `DETAIL` de um erro do Postgres pode trazer a linha |
| `worker.falha_fatal` | error | O processo não subiu (configuração ou banco) ou o laço caiu | `erro` (só tipo e frames) | O container sai com 1 e o compose o sobe de novo |

O healthcheck do worker (`python -m gabinete_api.worker.saude`) não usa o log: imprime em stderr só `worker.saude: falha (<TipoDoErro>)`
ou `nenhum worker com batimento recente`, e nunca a URL, o texto do erro nem o papel do banco.

- **Auditoria do e-mail da equipe** ([ADR 0010](../adr/0010-canais-de-saida-para-a-equipe.md)): `perfil.preferencias_alterar` (só `{usuario_id}`), `saida.enviar`,
  `saida.falhar` e `saida.descartar` (só o id do item, o tipo, o motivo fixo, as tentativas e o papel do banco: nem pessoa nem card), gravados por `auditoria.registrar()`
  **de dentro** das funções `SECURITY DEFINER` (o worker não tem `INSERT` na trilha). Nunca o endereço, o assunto nem o corpo.
- **Auditoria** (`auditoria.evento`, só ids e contagem): um evento agregado `sla.alerta_gerar` por rodada com `n > 0`, com
  `{n, papel_banco}` e ator `servico`, gravado por `auditoria.registrar()` **de dentro** da função `SECURITY DEFINER`: o
  `app_notificador` não tem `INSERT` na trilha. Sem id de card nem de pessoa. Rodada com `n = 0` não grava nada. A retenção
  não é auditada (o que ela apaga é derivado, e a poda do ADR 0008 já era assim).

O pipeline da foto reaproveita o código dos anexos e, por isso, os eventos `anexo.antivirus_indisponivel`,
`anexo.antivirus_detectou`, `anexo.processamento_falhou` e `anexo.storage_indisponivel` também aparecem para fotos.

## 4. Como isso é verificado

- `tests/unit/test_logs.py`, com valores-sentinela de e-mail, telefone, CPF, cookie, token, `code`, `state`, `DETAIL`
  do banco e mensagens de uma cadeia de exceções: nenhum aparece em nenhuma linha emitida. Toda linha é JSON válido,
  com os campos obrigatórios e só os da lista. Cobre 200, 401, 404, 422 e 500 não tratado, o `uvicorn.error` com
  exceção e as bibliotecas que caem no logger raiz.
- `tests/integration/test_logs_banco.py`, contra o Postgres real:
  - o `request_id` do cabeçalho é o mesmo do log, da auditoria do BFF e da auditoria gravada pelo gatilho do card;
  - um título de card com dado pessoal não aparece no log;
  - um erro de verdade do banco, com o `DETAIL` embrulhado por outra exceção, também não.
- `tests/unit/test_log_acesso.py` (PR #19): o uvicorn real não grava a query. Subindo por fábrica, os handlers do
  uvicorn ficam em JSON.
- `db/tests/test_request_id_auditoria.py`: `app.request_id` ausente, vazio ou fora do formato vira `NULL`, sem erro, em
  migration, seed, `app_migrator` e worker.
- Anexos (PR #32): `tests/integration/test_anexos_banco.py::test_nome_e_conteudo_do_arquivo_nunca_chegam_ao_log` (nome
  hostil, conteúdo e o cabeçalho `X-Nome-Arquivo` não aparecem em nenhuma linha; a assinatura do antivírus, em
  `test_arquivos_servico.py::test_clamd_infectado_e_recusa_sem_vazar_a_assinatura`), `test_objeto_ausente_no_storage_e_404_e_vira_log`
  (`anexo.integridade_falhou`), `test_storage_fora_na_remocao_deixa_orfao_cifrado_e_nao_desfaz_o_delete`
  (`anexo.storage_limpeza_falhou`) e `tests/unit/test_arquivos_imagem.py` (`anexo.processamento_falhou`); os campos
  novos ficam dentro da lista fechada `logs.CAMPOS`.
- Perfil (PR #34): `tests/integration/test_perfil_banco.py::test_nome_nao_vai_para_log_nem_para_auditoria` (o nome de
  exibição, também em minúsculas, não aparece em nenhuma linha de log, e o evento de auditoria leva só `usuario_id` e
  `operacao`),
  `test_objeto_ausente_no_storage_e_404_e_fica_registrado` e `test_foto_adulterada_no_storage_nao_sai`
  (`perfil.avatar_integridade_falhou`), `tests/unit/test_perfil.py::test_commit_com_resultado_incerto_mantem_os_dois_objetos_e_so_registra`
  (`perfil.avatar_commit_incerto`) e `test_falha_ao_apagar_o_antigo_nao_desfaz_a_troca` (`perfil.storage_limpeza_falhou`).
- Notificações (PR #35): `tests/integration/test_notificacoes_banco.py::test_polling_com_sucesso_nao_ocupa_o_log_em_info_e_a_falha_aparece`
  (o `200` da contagem não aparece em `info` e o `401` aparece; a listagem continua em `info`),
  `test_contagem_responde_sem_cache_e_so_com_o_numero` e, no banco, `test_mencao_corta_em_dez_e_a_auditoria_leva_so_a_contagem`
  e `test_seguir_e_deixar_de_seguir_sao_da_pessoa_e_auditados_so_com_ids` (auditoria só com ids). Que título e texto
  nunca entram no log vale pela regra geral deste inventário (campos de lista fechada, rota pelo modelo) e pelo teste de
  `test_logs_banco.py` que já cobre o título do card.
- Worker (PR #36): `tests/unit/test_worker_app.py::test_tarefa_que_falha_loga_so_o_tipo_e_o_nome_e_deixa_o_procrastinate_marcar_o_job`
  (a exceção traz CPF e e-mail no texto; a linha do log não), `test_a_tarefa_de_alertas_chama_so_a_funcao_do_banco_e_loga_so_a_contagem`
  e `test_a_retencao_repete_o_lote_ate_esvaziar_e_para_no_limite_de_rodadas` (só contagens, nenhum campo fora da lista) e
  `test_healthcheck_sem_banco_sai_com_1_e_so_diz_o_tipo_do_erro`. Com processo de verdade e Postgres real,
  `tests/integration/test_worker_banco.py`: `test_falha_da_tarefa_vai_para_o_log_so_com_o_tipo_e_o_nome` (um gatilho do
  banco levanta erro com CPF e e-mail; só o tipo, o `sqlstate` e o nome da tarefa saem) e, nos testes de dois workers e de
  `kill -9`, que nenhuma linha do log do worker contém título de card, nome de pessoa nem CPF e que só aparecem eventos da
  lista acima. A auditoria agregada: `db/tests/test_worker_alertas_sla.py::test_auditoria_agregada_so_com_n_maior_que_zero_pelo_corpo_da_funcao_e_a_cadeia_fecha`.
- Checklists e moderação (PR #38): `db/tests/test_checklists_nomeados.py::test_auditoria_so_com_ids_e_nunca_o_texto`,
  `test_remover_checklist_grava_um_evento_com_o_total_de_itens` e `test_marcar_de_novo_sem_mudar_nada_nao_gera_evento`;
  `tests/integration/test_checklists_banco.py::test_titulo_e_texto_nunca_chegam_a_auditoria`; e, na moderação,
  `db/tests/test_atividade_e_moderacao.py::test_chefia_remove_a_foto_de_outra_pessoa_e_deixa_rastro_so_com_ids` e
  `test_motivo_so_da_lista_fechada`.
- Semgrep `gabinete-log-evento-fixo` (fixtures em `.semgrep/testes`): barra f-string, `.format()`, `%`, `+`, variável e
  argumento posicional extra em chamadas de log. Vale também para `apps/api/src/gabinete_api/worker/`.

## 5. Pendências

- **S4:** envio ao Log Analytics, retenção e acesso restrito aos logs; `log_error_verbosity = terse` e `log_min_error_statement = panic`
  como parâmetros do Postgres gerenciado; logs do Zitadel no runbook.
- **S5:** imutabilidade (Blob) junto com a âncora da auditoria; logs do worker do formulário e dos coletores no mesmo
  formato (o worker de notificações do PR #36 já usa o formato).
- **PR #37 em diante:** quando o worker mandar e-mail, WhatsApp e Google Calendar, cada canal ganha os próprios eventos
  (só contagem e código de resultado), sem endereço de e-mail, telefone nem título de card.
- Traces (OpenTelemetry) ficam para depois da Onda 0.
