# Classificação de dados (4 níveis)

Data: 28/11/2026; atualizada em 04/12/2026 com o perfil (`core.perfil`, ADR 0007) e com as notificações, os observadores e as @menções (`mesa.notificacao`, `mesa.observador`, `mesa.comentario.mencionados`, ADR 0008) e com o worker, o livro de alertas de SLA e a fila de jobs (`mesa.sla_alerta`, schema `procrastinate`, ADR 0009), com os checklists nomeados, a marca de atividade do card e a moderação da foto (`mesa.checklist`, `mesa.checklist_item`, `mesa.tarefa_atividade`, ADR 0011). Base: `db/migrations/sql/0001_base.sql` na `main` (`621699b`). Requisito: ASVS 5.0.0 14.1.1 e 14.1.2
(classificar os dados e dizer como cada nível é protegido).

Esta página descreve o que **existe hoje** no banco e no repositório. Quando uma tabela, coluna ou arquivo com dado
entrar, a classificação muda no mesmo PR.

## Os 4 níveis

| Nível | O que é | Exemplos daqui |
| --- | --- | --- |
| **1. Público** | Já é público ou foi feito para ser publicado. Não identifica pessoa comum. | Normas e proposições do acervo; feriados com fonte. |
| **2. Interno** | Trabalho do gabinete. Vazar não expõe cidadão, mas expõe a estratégia do mandato e dados da equipe. | Cards, bandeiras, pautas, iniciativas, catálogo de SLA, usuários da equipe. |
| **3. Restrito** | Dado pessoal de cidadão (LGPD) e a trilha de auditoria. | Relato, bairro e contato do cidadão; formulário em quarentena; eventos de auditoria. |
| **4. Segredo** | Credencial ou chave. Quem tem, entra ou decifra. | Senhas reais dos papéis do banco, segredo do cliente OIDC, chaves AES e HMAC. |

Dado de **cidadão** é sempre Restrito, mesmo quando parece banal (bairro, tema). Relato de quem escreve a um deputado
pode trazer dado pessoal sensível, como saúde ou opinião política: o tratamento é o do nível 3, sem exceção.

## O que cada nível exige

| Requisito | Público | Interno | Restrito | Segredo |
| --- | --- | --- | --- | --- |
| Quem acessa | Qualquer pessoa | Equipe autenticada, por área e papel (RLS) | Só quem precisa, pela área ou com motivo, e toda leitura de contato vira evento de auditoria | Só a identidade do serviço que usa; pessoas, por janela temporária registrada |
| No banco | Banco `acervo`, separado | RLS ligada | RLS com `FORCE`; contato cifrado no app (AES-256-GCM) com índice cego (HMAC-SHA-256) | Nunca no banco do gabinete |
| Fora do banco | Pode sair do gabinete | Não sai do gabinete; sem exportação | Nunca em log, URL, mensagem de erro ou `detalhe` de auditoria em claro | Nunca no Git, em log ou em variável impressa |
| Integridade | URL e SHA-256 da fonte | Histórico do card imutável | Auditoria com cadeia de hash | Rotação prevista na política de chaves |
| Dev e staging | Pode usar o real | Só sintético | Só sintético | Valores de dev públicos de propósito; os reais só no Key Vault |

"Só sintético" vale até o portão de segurança (S7). Antes dele, nenhum dado real entra em ambiente nenhum.

## Mapa do banco `gabinete`

Os esquemas reais são `app`, `core`, `gip`, `mesa`, `atendimento`, `auditoria` e `mobilizacao` (`0001_base.sql`,
linhas 41–47) e, desde a `0019`, o `procrastinate` (a fila de jobs do worker, abaixo). "gabinete" é o nome do **banco**, não de um esquema. O `acervo` é **outro banco** (abaixo).

"RLS" na tabela: **FORCE** = RLS ligada e forçada também para o dono das tabelas; **ligada** = RLS ligada (o dono
passa, mas o dono nunca é papel de login da aplicação); **sem** = sem RLS de propósito, e o teste
`test_todas_as_tabelas_tem_rls_exceto_a_lista_esperada` trava a lista.

Atenção: o `app_worker` tem política `USING (true)` nas tabelas de `atendimento`, `gip` e `core` com RLS, inclusive
`atendimento.contato` (onde, desde o PR #28, ele só lê texto cifrado e não tem a chave para abri-lo; ADR 0005). **Em `mesa`
ele está fechado desde a `0019`** (sem card, comentário, compartilhamento nem histórico; [ADR 0009](../adr/0009-worker-alertas-de-sla-e-retencao.md)).
O processo `worker` que existe hoje é outro papel, o `app_notificador`, que **não lê tabela nenhuma da aplicação**: só
executa duas funções e mexe na fila. A matriz de privilégios de todos os papéis é conferida em teste
(`db/tests/matriz_privilegios.json`).
As regras de "quem lê" abaixo valem para o `app_api`, isto é, para as pessoas. O `app_worker` (S5) é um serviço interno que passa
por elas (risco registrado no [modelo de ameaças](../seguranca/ameacas-stride.md)).

### `app`: sem dado

Só funções auxiliares das políticas de RLS (`usuario_atual`, `minhas_areas`, `tem_papel`, `pode_escrever_area`,
`pode_concluir_area`...). Nenhuma tabela.

### `core`: Interno

| Tabela | Nível | O que tem de sensível | RLS e acesso |
| --- | --- | --- | --- |
| `usuario` | Interno, **com dado pessoal da equipe** | Nome e e-mail institucional | ligada. `app_api` e `app_worker` leem; só `admin_identidade` escreve, nunca o próprio registro |
| `identidade_externa` | Interno, **com dado pessoal da equipe** | `sub` do IdP, que identifica a pessoa | ligada. Escrita só do `admin_identidade`, nunca o próprio registro. Desde a `0006`, o `app_api` lê só os vínculos do próprio usuário (o admin de identidade lê todos) e o `app_worker` não lê; o login resolve `(emissor, sub)` por `core.identidade_resolver()`, antes de haver sessão. Desde a `0008`, toda escrita no vínculo vira evento de auditoria com o id do vínculo, o usuário e o emissor, sem o `sub` |
| `membro_area` | Interno | Quem está em qual área, com qual papel | ligada. Escrita só do `admin_identidade`, nunca para si; toda mudança é auditada (`papel.conceder`) |
| `papel_global` | Interno | Quem é deputado, chefia, auditor ou admin | ligada. Mesma regra e mesma auditoria |
| `sessao` | Interno | Hash SHA-256 do token (o token em si é **Segredo** e vive só no cookie), dono, horários de atividade e revogação | **FORCE**. Nenhum papel de aplicação acessa a tabela; o `app_api` só usa as funções `core.sessao_*` (migration `0004`) |
| `login_pendente` | **Segredo** enquanto dura (10 min) | Hash do `state`, `nonce` e `code_verifier` do PKCE de um login em andamento. Nada da pessoa | **FORCE**. Nenhum papel de aplicação acessa a tabela; o `app_api` só usa `core.login_iniciar()` e `core.login_consumir()`, que apaga a linha ao ler (migration `0006`) |
| `perfil` | Interno, **com dado pessoal da equipe** | Nome de exibição (como a pessoa quer ser vista), a forma canônica dele (só para comparar), a chave opaca e o SHA-256 da foto e a versão da foto (`0017`, ADR 0007). Nome e foto aparecem para a equipe inteira, por desenho | ligada. Todo usuário autenticado **lê** as linhas; cada pessoa insere e atualiza **só a própria**; ninguém apaga; `app_worker`, `app_intake` e `app_auditor` sem acesso. A auditoria leva só ids e a versão da foto, nunca o nome nem a foto |
| `pessoa` (view) | Interno, **com dado pessoal da equipe** | `coalesce(nome de exibição, nome institucional)`, o nome institucional, o de exibição e a versão da foto. **Não** traz e-mail | `security_invoker`: a RLS de `usuario` e de `perfil` vale para quem consulta. É de onde a API lê nome e foto em todo lugar |
| `area` | Interno | As 8 áreas (referência) | sem. Só leitura para a aplicação |
| `calendario` | Interno (conteúdo público) | Feriados e pontos facultativos, sempre com a norma e o link (`0011`) | sem. Só leitura para a aplicação; toda mudança é auditada e recalcula o SLA dos cards abertos |
| `calendario_ano` | Interno (conteúdo público) | Anos com o calendário carregado e as fontes | sem. Só leitura para a aplicação |

O plano classifica `core` como Interno, e isso foi mantido. Mesmo assim, nome, e-mail e `sub` são dado pessoal da
equipe: por isso `auditoria.registrar()` e o `CHECK detalhe_sem_dado_pessoal` (migration `0003`) impedem e-mail e
telefone no `detalhe` da auditoria, e os eventos guardam o `ator_id`, não o nome.

### `gip`: Interno

| Tabelas | Nível | Observação | RLS e acesso |
| --- | --- | --- | --- |
| `ciclo`, `bandeira`, `pauta`, `iniciativa`, `registro_preditor` | Interno | Estratégia do mandato | ligada. Leem chefia, deputado, coordenador e assessor; escreve a chefia; coordenador e assessor propõem pauta e iniciativa, e o coordenador edita as iniciativas da própria área |
| `fonte`, `iniciativa_fonte` | Interno | A fonte é pública; saber que o mandato a acompanha é estratégia | ligada |
| `ator`, `iniciativa_ator` | Interno | Só atores institucionais (parlamentar, secretaria, prefeitura, entidade, imprensa), nunca pessoa comum | ligada |
| `eixo`, `instrumento`, `diagnostico` | Interno | Listas fechadas da caixa de ferramentas (nascem vazias) | ligada |
| `autoavaliacao`, `autoavaliacao_participante`, `autoavaliacao_resposta`, `autoavaliacao_item` | Interno | Notas da equipe sobre o próprio mandato | ligada. Finalizada, não muda mais (gatilhos) |

As views (`v_bandeiras_por_ciclo`, `v_autoavaliacao_blocos`, `v_esforco_bandeira`, `v_esforco_ciclo`) são
`security_invoker`: aplicam a RLS de quem consulta, nunca a do dono.

### `mesa`: Interno

| Tabela | Nível | Observação | RLS e acesso |
| --- | --- | --- | --- |
| `tarefa` | Interno; o card pode ser marcado `restrito` | Título e descrição livres; card de origem `demanda` aponta para uma demanda de cidadão | **FORCE**. Card interno: lê quem é da área, o responsável, áreas com quem foi compartilhado, chefia e deputado. Card restrito (migration `0005`): chefia, deputado, o responsável, quem criou e coordenador ou assessor da área dona, sem estagiário e sem compartilhamento. Escrever exige poder escrever na área e poder ver o card; sem `DELETE`. Desde a `0007`, o `app_api` só grava as colunas que a pessoa escolhe (nunca criador, área depois de criado, versão, conclusão, SLA nem finalidade); a confidencialidade só muda pela coordenação da área. Desde a `0009`, o card tem um checklist livre (`checklist`, itens `{texto, feito}`), texto livre como a descrição: a auditoria só registra que o campo mudou |
| `comentario` | Interno | **Texto livre**: pode receber dado de cidadão por descuido | ligada. Só quem vê o card (herda a regra do card restrito); imutável. Desde a `0014`: até 2000 caracteres, ao menos um que não seja branco, e auditoria `tarefa.comentar` só com ids (nunca o texto); o texto não vai para log |
| `link_tarefa` | Interno | Título e URL de referência (pasta ou documento do Drive). O caminho da URL pode carregar o id de um arquivo | ligada. Lê quem vê o card; inclui e remove quem escreve na área (`0014`). Só https, sem credenciais, sem branco nem controle, até 50 por card. Auditoria só com o domínio |
| `etiqueta` | Interno | Catálogo de etiquetas da área (`area_id`) ou do gabinete (`area_id` nulo), com nome curto e cor. O nome é visto por todos | ligada (`0015`). Leem todos os usuários; cria e desativa a coordenação da área ou, no gabinete, a chefia; só a coluna `ativa` muda; sem `DELETE`. Nome de 1 a 40 caracteres, NFC, único sem diferença de maiúscula por área (e no gabinete). Auditoria só com ids e cor |
| `tarefa_etiqueta` | Interno | Que etiqueta está em qual card | ligada (`0015`). Lê quem vê o card; aplica e remove quem escreve na área. Só etiqueta ativa da mesma área ou do gabinete, até 10 por card. Auditoria só com ids |
| `anexo` | Interno; **o arquivo pode ser sensível** (ofício, documento de cidadão) | Só **metadados**: nome (1 a 120 caracteres, sem `/`, `\`, controle nem bidi), tipo, tamanho, dimensões, SHA-256 do original, chave opaca do objeto e a DEK embrulhada. O arquivo mora no storage, cifrado (ADR 0006). O nome é livre: pode carregar dado de cidadão por descuido | ligada (`0016`). Lê quem vê o card (herda a regra do card restrito); envia e remove quem escreve na área; sem `UPDATE`; o `app_worker` não tem acesso. Tipo da lista fechada (PNG, JPEG, WebP e PDF), 1 byte a 10 MiB, 20 por card e 60 por pessoa por hora, conferidos no banco. Auditoria `tarefa.anexo_incluir` e `tarefa.anexo_remover` só com ids, tipo e tamanho, nunca o nome; `tarefa.anexo_baixar` só para o original de card restrito |
| `comentario.mencionados` (coluna) | Interno; **herda o nível do card** | Os ids que o autor marcou com `@`, depois da limpeza do gatilho (sem duplicado, sem o autor, sem inativo e **sem quem não vê o card**; no máximo 10). Revela quem foi avisado, então **nunca volta pela API** | `REVOKE SELECT` da tabela e `GRANT` por coluna (`0018`): o `app_api` lê `id, tarefa_id, autor_id, texto, criado_em`, e **não** essa coluna (o `app_worker` perdeu todo acesso ao comentário na `0019`). Só gatilhos do banco a leem. Auditoria só com a contagem (`n_mencionados`) |
| `observador` | Interno; **herda o nível do card** | Quem acompanha cada card: `tarefa_id`, `usuario_id`, `seguindo` (`false` = silenciado), `origem` (`manual`, `criador`, `responsavel`, `comentario`, `mencao`) e carimbos. **Só ids**, sem texto | ligada (`0018`). Cada pessoa lê e altera **só a própria linha** e só de card que vê; o `app_api` insere `(tarefa_id, usuario_id, seguindo)` e atualiza `seguindo`, nunca a origem; **sem `DELETE`**. Até 200 por card. Auditoria só com ids, e só quando a pessoa muda o estado |
| `notificacao` | Interno; **herda o nível do card** | Um **ponteiro**: `usuario_id`, `tipo` (`atribuicao`, `mencao`, `comentario`, `status` e, desde a `0019`, `sla_atencao` e `sla_estourado`), `tarefa_id`, `autor_id`, `comentario_id`, `contagem`, `relogio` (`primeira_acao` ou `conclusao`, só nos de SLA), `sla_alerta_id` e carimbos. O alerta de SLA nunca tem autor nem comentário (`CHECK`). **Nunca** guarda título, texto, status nem área: isso vem de join ao vivo | ligada (`0018`). Cada pessoa lê as **próprias** e **só enquanto vê o card agora**; altera só `lida_em`, de `NULL` para agora; **sem `INSERT` e sem `DELETE`** para a aplicação (só `mesa.notificar()` e `mesa.notificar_sla()` gravam; a poda e o job de retenção apagam). Lida há mais de 30 dias ou qualquer uma com mais de 90 saem; no máximo 200 por pessoa. O alerta de SLA **não lido** some quando o card encerra, quando a primeira ação acontece e quando o vencimento muda; o de estourado substitui o de atenção não lido. Não é auditada (STRIDE R4) |
| `sla_alerta` | Interno; **herda o nível do card** | O **livro** dos alertas de SLA já gerados: `tarefa_id`, `relogio`, `nivel` (`atencao` ou `estourado`), `vence_em` (o vencimento que valia) e `gerado_em`. **Só ids, datas e enums**, sem texto. `UNIQUE (tarefa_id, relogio, nivel, vence_em)`: é o que impede o alerta duplicado | ligada, **sem política e sem `GRANT` para papel nenhum** (`0019`): só as funções `SECURITY DEFINER` (dono das tabelas) leem e gravam. Some 180 dias depois do card encerrado (prazo **técnico**, não jurídico; as notificações que apontam para ele saem junto). A rodada que gera alertas grava um evento agregado `sla.alerta_gerar` (só a contagem) |
| `saida_externa` | Interno; **herda o nível do card** | O **outbox** do e-mail da equipe ([ADR 0010](../adr/0010-canais-de-saida-para-a-equipe.md), `0020`): `chave_idempotencia`, `canal` (`email`), `tipo`, `usuario_id`, `tarefa_id` (nulo no resumo), `urgente`, `estado` (`pendente`, `enviado`, `descartado`, `falhou`), `motivo` (código fixo), tentativas, reserva (lease) e carimbos. **Só ids, enums e datas**: nenhuma coluna de texto livre, nem o endereço de e-mail (ele é lido de `core.usuario` na hora do envio) | ligada, **sem política e sem `GRANT` para papel nenhum**: só as funções `SECURITY DEFINER` (dono das tabelas) a alcançam. Pendente com mais de 2 dias expira; enviado e descartado saem com 30 dias e falhou com 90 (`mesa.retencao_manter`) |
| `checklist` | Interno; **herda o nível do card** | Um checklist **nomeado** do card (`0021`): `tarefa_id`, `titulo` (1 a 80 caracteres, **texto livre**), `posicao` (do banco) e carimbos. Até 10 por card | ligada. Lê quem vê o card; cria, renomeia, reordena e remove quem escreve na área, também em card encerrado (como links e anexos). Auditoria só com ids e totais. Os workers não alcançam |
| `checklist_item` | Interno; **herda o nível do card** | Um item (`0021`): `checklist_id`, `tarefa_id` (chave estrangeira composta: nunca aponta para outro card), `texto` (1 a 200 caracteres, **texto livre**), `feito`, `posicao`. Até 50 por checklist e 200 por card | ligada. Mesma regra de `checklist`. Marcar não muda a versão do card. Auditoria só com ids, nunca o texto |
| `tarefa_atividade` | Interno; **herda o nível do card** | A marca de **quando** o card teve trabalho (`0022`): `tarefa_id` e `ultima_em`. **Nunca guarda quem**, para não virar medição de pessoas | ligada. Lê quem vê o card; só gatilhos `SECURITY DEFINER` escrevem (nenhum papel de aplicação tem escrita) |
| `evento_tarefa` | Interno | Histórico de status (base do SLA) | ligada. Gravado só pelo gatilho; só quem vê o card; imutável |
| `compartilhamento` | Interno | Que área vê qual card | ligada. Não mostra card restrito para quem não pode vê-lo; só card interno pode ser compartilhado |
| `convite_card` | Interno; **herda o nível do card** | Convite explícito por pessoa em card `interno` (`0025`, [ADR 0013](../adr/0013-colaboracao-cruzada-convite-card.md)): `tarefa_id`, `usuario_id`, `concedido_por`, `origem` (`manual`) e `criado_em`. **Só ids e enum**, sem texto | ligada. Só card `interno` aceita convite (na escrita e na leitura: se virar `restrito`, perde efeito na hora sem apagar a linha). Concede, lista todos e revoga só quem escreve na área do card; o convidado lê só a própria linha; até 20 por card; zero acesso para workers, intake e auditor. Auditoria `tarefa.convidar` e `tarefa.revogar_convite` só com ids |
| `politica_sla` | Interno | Valores internos de SLA, não prazos legais | ligada. Escreve só a chefia |
| `tipo_demanda`, `transicao_permitida` | Interno | Catálogo | sem. Só leitura para a aplicação |

A coluna `mesa.tarefa.confidencialidade` (`interno` ou `restrito`) decide quem lê e quem escreve desde a migration
`0005`. A regra de card restrito foi decidida em 29/11/2026, porque o plano listava o campo sem dizer quem o vê. Ela é
testada pela matriz de autorização (`db/tests/test_matriz_autorizacao.py`).

### `core` (preferências de notificação): Interno, com dado pessoal da equipe

| Tabela | Nível | O que tem | RLS e acesso |
| --- | --- | --- | --- |
| `preferencia_notificacao` | Interno, **com dado pessoal da equipe** | O que a pessoa quer receber: `usuario_id`, `tipo` (6 avisos e o resumo diário), `canal` (`sininho` ou `email`) e `ativo`. **Só ids e enums**; o e-mail de destino não mora aqui | ligada (`0020`). Cada pessoa lê e grava só as **próprias** linhas; sem `DELETE`; nenhum outro papel alcança. Escrita pela função `core.preferencias_salvar`, que audita um evento só com o id. Sem linha valem os padrões (sininho ligado, e-mail desligado) |
| `preferencia_silencio` | Interno, **com dado pessoal da equipe** | Faixa de silêncio (início e fim, horário de São Paulo), "furar se urgente", hora do resumo e "só dias úteis". Só horários e booleanos | ligada (`0020`). Mesma regra da anterior |

[ADR 0010](../adr/0010-canais-de-saida-para-a-equipe.md) define o que **sai do sistema** por e-mail: o endereço é o de `core.usuario` (**dado pessoal da equipe**, fica no banco onde
já estava), e a mensagem leva só o **tipo do aviso e o link do card**, que é Interno e leva ao login. Título de card,
texto de comentário e dado de cidadão **nunca** saem; para card restrito, nem a área. O provedor SMTP e a caixa da pessoa
passam a ver o tipo e o link; por isso o relay de produção passa por revisão de LGPD na S4.

### `procrastinate`: Interno (fila de jobs do worker)

| Tabela | Nível | Observação | RLS e acesso |
| --- | --- | --- | --- |
| `procrastinate_jobs`, `procrastinate_events`, `procrastinate_periodic_defers`, `procrastinate_workers` | Interno | A fila do Procrastinate 3.12.0 (ADR 0009). **Só ids e carimbos**: o `args` de cada job leva no máximo um número de agendamento, nunca texto, título nem dado de cidadão; o erro de um job não é guardado, só o estado | **sem RLS, de propósito** (exceção à regra, travada em `test_todas_as_tabelas_tem_rls_exceto_a_lista_esperada`): o SQL do pacote assume acesso irrestrito, então o controle é o `GRANT`. **Só o `app_notificador` (e o dono) acessa**; nenhum outro papel tem `USAGE` no schema. Job terminado some em 7 dias |

### `atendimento`: Restrito

| Tabela | Nível | O que tem | RLS e acesso |
| --- | --- | --- | --- |
| `entrada` | Restrito | Formulário em quarentena: `payload` **em claro** (até 16 KiB), `ip_hash`, `codigo_consulta_hash` | **FORCE**. `app_intake` só insere (status `nova`) e não lê de volta; `app_worker` lê e promove |
| `demanda` | Restrito | Relato, município, bairro, tema, protocolo, status público | **FORCE**. Leem atendimento, chefia e deputado; o `app_worker` lê tudo |
| `contato` | Restrito | Nome, telefone e e-mail **cifrados** (AES-256-GCM por campo, DEK por contato embrulhada em RSA-OAEP-256, ADR 0005); índices cegos HMAC-SHA-256 de telefone e e-mail; versões das chaves | **FORCE**. `app_api` não tem `SELECT` nem `INSERT` direto: leitura só por `atendimento.ver_contato()`, gravação só por `atendimento.registrar_contato()` e busca exata só por `atendimento.buscar_demandas_por_indice()` (`0028`), todas auditadas sem PII. O `app_worker` lê e insere, mas só tem a chave pública: não decifra. A `0013` confere o formato do envelope |
| `andamento` | Restrito | Linha do tempo operacional imutável da demanda (`tipo`, `ator_id`, `card_id` opcional, `nota` opcional até 2000 chars; `0029`) | **FORCE**. Leem atendimento, chefia e deputado; escrevem atendimento e chefia (`SELECT`/`INSERT` apenas — imutável por privilégio e por gatilho `BEFORE UPDATE OR DELETE`). Auditoria leva apenas UUIDs e `tipo`, nunca `nota` |
| `resposta` | Restrito | Rascunho, revisão e aprovação da resposta ao cidadão (`versao`, `texto`, `status`, `autor_id`, `revisor_id`, `motivo_devolucao`, `aprovada_em`; `0029`) | **FORCE**. Leem atendimento, chefia e deputado; rascunho por quem escreve no atendimento/chefia; aprovação e devolução (`em_revisao -> aprovada | devolvida`) exclusivas de `chefia`, `deputado` ou `coordenador` do atendimento (`atendimento.pode_aprovar_resposta()`). Respostas `aprovada`/`devolvida` são imutáveis; gatilho em `atendimento.demanda` bloqueia `respondida` sem resposta `aprovada`. Auditoria leva apenas UUIDs, `versao` e `status`, nunca `texto` nem `motivo_devolucao` |

O cidadão só consulta o `status_publico`, por `atendimento.consultar(protocolo, hash do código)`.

### `auditoria`: Restrito

| Tabela | Nível | O que tem | Acesso |
| --- | --- | --- | --- |
| `evento` | Restrito | Quem fez o quê e quando; `detalhe` em JSON, que nunca deve trazer dado pessoal em claro | Ninguém grava direto: só `auditoria.registrar()`. Só o `app_auditor` lê |
| `cabeca` | Restrito | Último `seq` e último hash da cadeia | Nenhum papel de aplicação acessa a tabela; leitura por `auditoria.cabeca_atual()` (auditor e worker) |

Detalhes em [ADR 0004](../adr/0004-trilha-de-auditoria-imutavel.md).

### `mobilizacao`: Restrito (vazio)

Reservado para o CRM territorial da Onda 1. Nasce vazio e **sem `USAGE` para nenhum papel**. Vai ter papéis e RLS
próprios quando existir, e nunca se mistura com o gabinete institucional.

## Banco `acervo`: Público (vazio)

Banco separado para normas e proposições, que só recebe dado público e nunca dado de cidadão nem do gabinete. Hoje é
criado **só no compose local** (`infra/db/init/02-bancos.sql`), vazio, com `REVOKE ALL ... FROM PUBLIC` e sem `CONNECT`
para os papéis da aplicação. O CI não cria esse banco.

## Fora do banco

| Onde | Nível | Proteção hoje |
| --- | --- | --- |
| `infra/.env` (`POSTGRES_PASSWORD` local) | Segredo (só desta máquina) | No `.gitignore`; o gitleaks varre o histórico inteiro |
| Senhas `dev-*` em `infra/db/init/01-roles.sql` e `db/tests/conftest.py` | **Públicas de propósito**, só para dev | Nunca reutilizar. Em staging e produção, os papéis vêm do Terraform com senha no Key Vault |
| Segredo do cliente e senhas em `infra/dex/config.dev.yaml` | Públicos de propósito, só para dev | Dex preso em `127.0.0.1`; não é o IdP de staging nem de produção |
| `db/seeds/0001_sintetico.sql` | Interno (fictício) | Domínio `@exemplo.invalid`; o script recusa rodar fora de `GABINETE_ENVIRONMENT=dev` |
| Storage de anexos (container `anexos` da conta `gabinete` no Azurite em dev; Azure Blob na S4), objetos `anexos/<uuid>` e `anexos/<uuid>.mini` | **Interno, tratado como Restrito** (o conteúdo pode ser documento de cidadão) | Objeto **cifrado** (AES-256-GCM com DEK por anexo, DEK embrulhada em RSA-OAEP-256; ADR 0006), com nome opaco; container privado, sem SAS e sem acesso público; só a API lê, depois da RLS, e entrega só depois de fechar a tag e o SHA-256. Imagem sai sem EXIF, GPS e ICC; PDF mantém seus metadados. Sem WORM nem imutabilidade (remover precisa valer); retenção e *soft delete* ficam com o jurídico (S4) |
| Storage de fotos de perfil (o mesmo container, objetos `avatares/<uuid>`) | **Interno** (a foto aparece para toda a equipe autenticada) | WebP 256 x 256 gerado pela API, sem metadados, **sem cifra de envelope** (por desenho: não protegeria nada que já não esteja à vista; ADR 0007), com nome opaco e SHA-256 no banco, conferido antes de entregar. Container privado; só a API lê, e só para quem tem sessão. Quem tem a credencial do storage **lê** as fotos; trocar o objeto é detectado pelo hash |
| Chave do Azurite (`GABINETE_STORAGE_CHAVE` em `infra/.env`) | Segredo (só desta máquina) | Chave de emulador, gerada por `gerar_chaves_dev.py`, no `.gitignore`; em staging e produção não existe chave compartilhada (identidade gerenciada) |
| Assinaturas do ClamAV (volume do compose) | Público | Banco de assinaturas baixado do espelho oficial; o container não recebe arquivo do gabinete em disco (o `clamd` lê pelo socket) |
| Preferência de tema no navegador (`localStorage`, chave `gabinete.tema`) | Público | Só `claro`, `escuro` ou `sistema`; nenhum dado de pessoa. É o único armazenamento do `apps/web` (regra do Semgrep `gabinete-storage-so-tema`); o logout apaga (`Clear-Site-Data`) |
| Mailpit (container `mailpit` do compose, interface em `127.0.0.1:8025`) | Interno (fictício) | Só dev: caixa de entrada de mentira, com os e-mails de teste dos dados sintéticos. Mensagens em `tmpfs`, perdidas ao recriar o container; no máximo 500. Não existe em staging nem em produção |
| Credencial do relay SMTP (`GABINETE_SMTP_USUARIO` e `GABINETE_SMTP_SENHA`) | Segredo | Só em staging e produção, só em variável de ambiente do serviço `worker` (`SecretStr`, nunca em log nem em `repr`) e só com TLS verificado; os reais no Key Vault (S4) |
| Logs da API (stdout) | Interno | Não podem carregar Restrito nem Segredo; a URL do banco é `SecretStr` (teste `test_senha_do_banco_nao_aparece_na_representacao_da_config`) |
| Artefatos do CI (SBOM e SARIF) | Interno | Repositório privado; ficam 30 dias |

## Pendências

- **Retenção por nível:** quanto tempo guardar cada tipo de dado. Definir com o jurídico; aqui não entra prazo inventado.
- **`entrada.payload` em claro depois da promoção:** o esquema não expurga a quarentena. O worker da S5 precisa apagar
  ou minimizar o `payload` depois de cifrar o contato.
- **`ip_hash`:** hash simples de IP se reverte por força bruta. Quando o intake existir (S5), precisa ser HMAC com chave.
- **Anexos** (`mesa.anexo`, ADR 0006): retenção do container, *soft delete* e prazo de guarda do arquivo removido;
  quem restaura o banco sem o storage (ou o contrário) deixa anexos sem objeto. Documento de cidadão só em card
  Restrito: a tela orienta, mas o conteúdo não é detectável. O **nome do arquivo** é texto livre, como o comentário.
- **Perfil** (`core.perfil`, ADR 0007): retenção da foto e do nome de exibição de quem sai do gabinete (hoje a foto só sai
  do storage quando a própria pessoa a troca ou remove, ou quando a chefia a remove com motivo da lista fechada, PR #38);
  o conteúdo da imagem não é analisado: a moderação é humana. Fora disso, nome e foto são visíveis a toda a equipe autenticada, inclusive os de quem foi desativado.
- **E-mail da equipe** ([ADR 0010](../adr/0010-canais-de-saida-para-a-equipe.md)): a caixa de entrada e o provedor SMTP ficam fora do nosso controle; a mensagem leva só o
  tipo do aviso e o link. Retenção do que o provedor guarda, escolha do relay de produção (região, contrato, operador) e
  SPF, DKIM e DMARC: com o jurídico, na S4. O outbox expira sozinho (2, 30 e 90 dias), mas o que já foi entregue não se
  recolhe.
- **Notificações e observadores** (ADR 0008 e 0009): o job de retenção por tempo e o alerta de SLA **entraram no PR #36**
  (a poda oportunista continua como segunda barreira). A linha de uma notificação de card que a pessoa deixou de ver
  continua no banco (só ids) até a retenção, mas não aparece na lista nem na contagem. Observador nunca é apagado: quem deixa de seguir
  fica como `seguindo = false`, e a linha acompanha o card.
- **Texto livre** (`mesa.comentario`, `tarefa.descricao`, `mesa.checklist.titulo`, `mesa.checklist_item.texto`, motivo em `ver_contato`): orientar na interface a não colar
  dado de cidadão. A auditoria barra e-mail e telefone (migration `0003`), mas nome e endereço não são detectáveis por
  regex.
- **Histórico legado da Consulta30** (`core.consulta_historico`, PR #64): desde o PR #120 a API não lê nem escreve nele, e a
  própria pessoa deixou de ter como apagar. As linhas (pergunta e resposta, que podem ter dado restrito) seguem protegidas
  pela RLS. O expurgo da tabela e das funções fica enfileirado para a próxima migration de higiene (base ainda em Onda 0).
- **Dicionário de dados** (`docs/dados/`, previsto no plano) e **política de chaves** (`docs/seguranca/`, S3).
- Um teste que falhe quando uma tabela nova entrar sem classificação (por exemplo, exigindo `COMMENT` com o nível).
