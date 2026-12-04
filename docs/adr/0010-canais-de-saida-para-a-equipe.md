# ADR 0010: Canais de saída para a equipe: preferências, silêncio, outbox, e-mail e resumo matinal

Data: 04/12/2026. Status: aceita. Segunda entrega do fatiamento do worker (PR #37). Estende o worker do
[ADR 0009](0009-worker-alertas-de-sla-e-retencao.md) e as notificações do [ADR 0008](0008-notificacoes-mencoes-e-seguir-card.md),
mantém papéis sem superpoderes ([ADR 0003](0003-rls-e-papeis-sem-superpoderes.md)) e audita pelo caminho único do
[ADR 0004](0004-trilha-de-auditoria-imutavel.md). **Revisa a regra 6 do `CLAUDE.md`**: ela passa a autorizar, e só, o alerta
operacional de **saída** para a equipe, por e-mail. O WhatsApp só entra num PR futuro, depois do aval jurídico e da Meta. Não
abre upload nenhum.

## Contexto

O sininho avisa quem está com a aba aberta. Quem não está (a assessora em campo, o coordenador numa sessão) só vê o prazo
estourado no dia seguinte. A equipe pediu três coisas: ser avisada fora do sistema, escolher o que quer receber e não ser
chamada fora do expediente. Sair do sistema, porém, é o ponto onde um gabinete vaza dado: o que vai por e-mail fica em
servidor de terceiros, em caixa de entrada sem RLS, em tela de celular bloqueado.

Quatro restrições pesam mais do que o código:

- **O conteúdo do card não pode viajar.** Título de card já é dado de trabalho sensível (um card restrito pode ter como título o
  nome de uma pessoa); comentário e demanda de cidadão são pior. A defesa não pode ser "lembrar de não pôr".
- **O e-mail tem de chegar a quem de fato pode ver o card naquela hora**, não a quem podia ver quando o evento aconteceu.
- **Dois workers, um `kill -9` e um retry não podem mandar a mesma mensagem duas vezes** (nem deixar uma pela metade).
- **Quem manda para fora tem rota para a internet.** O notificador do ADR 0009 só falava com o banco; agora fala com um
  servidor SMTP, e esse destino não pode virar um proxy para dentro da rede.

## Decisão

1. **A regra 6 do `CLAUDE.md` é revisada, e só nisto.** Passa a autorizar **alerta operacional de saída para a equipe por
   e-mail** (atribuição, menção, comentário, mudança de coluna, prazo em atenção, prazo estourado e o resumo matinal). Continua
   proibido: IA, Instagram, CRM, qualquer upload além dos dois do ADR 0006 e 0007, e **qualquer canal de entrada**. O WhatsApp
   fica condicionado ao aval jurídico e da Meta e a um PR próprio, e só como saída de alerta operacional: conversa, resposta ou
   dado de cidadão pelo WhatsApp seguem fora. A regra 2 ganha a contagem nova de funções do notificador (seis).
2. **Mensagem de tipo fechado, sem texto livre.** O código só sabe montar `MensagemOperacional(tipo, card_id)` e
   `ResumoDiario(contagens, até 10 ids de card)`. Assunto e corpo saem de modelos fixos, sem lacuna de dado: o corpo é uma frase
   do tipo e o link `#/mesa/card/<uuid>` sobre a URL pública configurada. **Nunca** título, texto de comentário, nome, área nem
   dado de cidadão; para card restrito, nem a área. O link leva ao login: o que a pessoa vê é decidido pela RLS, na hora.
3. **O destino é só o `core.usuario.email`.** A pessoa não edita esse endereço, e ele é validado (sem quebra de linha, vírgula,
   `<>` nem espaço) antes de montar a mensagem: nada de injeção de cabeçalho nem de lista. A tela de preferências não aceita
   endereço.
4. **Preferências no banco, com padrão fechado.** `core.preferencia_notificacao` (pessoa, tipo, canal, ligado) e
   `core.preferencia_silencio` (faixa, "furar se urgente", hora do resumo, só dias úteis), com RLS (cada pessoa só as próprias
   linhas), sem `DELETE`. **Padrão: sininho ligado e e-mail desligado**: só chega e-mail a quem marcou (opt-in). O resumo só
   existe por e-mail. A auditoria (`perfil.preferencias_alterar`) leva só o id.
5. **Silêncio no fuso de São Paulo, só para o e-mail.** Faixa padrão 20:00 a 07:00, que pode cruzar a meia-noite; início igual
   ao fim significa sem silêncio. **O silêncio adia, não descarta**: o item fica pendente até o fim da faixa. Fura o silêncio só
   quem marcou "furar se urgente" **e** o aviso é urgente: prazo estourado, ou card de prioridade urgente. O sininho nunca é
   adiado (é passivo).
6. **Outbox no banco: `mesa.saida_externa`.** Uma linha por e-mail a mandar, com **só ids, tipo, estado e carimbos**: nenhuma
   coluna de texto livre (um teste lista as colunas) e **nenhum `GRANT` para ninguém**; só funções `SECURITY DEFINER` a alcançam.
   - **Chave de idempotência única** (`UNIQUE`): `evt:{tipo}:{card}:{pessoa}:{origem}` para eventos, `sla:{card}:{relógio}:{nível}:
     {vencimento}:{pessoa}:email` para prazos, `resumo:{pessoa}:{dia}` para o resumo. Reenfileirar a mesma coisa não duplica.
   - **Enfileirar passa pelas mesmas regras do sininho** (quem vê o card, preferência ligada) e tem **teto de 100 pendentes por
     pessoa**: um defeito que gerasse eventos em laço não inunda uma caixa de entrada.
   - **O alerta `estourado` substitui o de `atencao` pendente** e ainda não reservado, da mesma pessoa, card e relógio
     (`substituido`).
7. **Reservar, preparar, concluir: o worker nunca lê o outbox.** O `app_notificador` continua **sem `SELECT` em tabela da
   aplicação**; ganha `EXECUTE` em mais quatro funções (`resumo_enfileirar`, `saida_reservar`, `saida_preparar` e
   `saida_concluir`, seis ao todo).
   - `saida_reservar(limite, lease)`: `FOR UPDATE SKIP LOCKED`, devolve só `(id, token)`; dois workers nunca pegam o mesmo item.
     A reserva é um **lease** que vence sozinho (padrão 300 s): worker morto não trava o item. Cada reserva conta uma tentativa;
     **ao chegar a 5 sem concluir o item vira `falhou`** (`tentativas_esgotadas`), então um item venenoso não derruba o worker
     para sempre.
   - **`saida_preparar(id, token)` REVALIDA tudo na hora do envio** e só então entrega o endereço: pessoa ainda ativa, preferência
     ainda ligada, card ainda aberto e ainda visível a ela (`usuario_ve_card`), e silêncio (se a faixa mudou, adia em silêncio).
     O que falha vira `descartado` com motivo fixo (`inativo`, `sem_acesso`, `card_encerrado`, `preferencia_desligada`, `vazio`)
     e **não sai**. Quem perdeu o acesso entre o evento e o envio não recebe.
   - `saida_concluir(id, token, ok)`: `enviado`, ou falha com **backoff exponencial** (2, 4, 8 e 16 min; no máximo 1 h).
     Audita `saida.enviar`, `saida.falhar` e `saida.descartar`, por `auditoria.registrar()` **de dentro** da função, só com ids.
   - **Entrega pelo menos uma vez.** Se o worker morre depois de o SMTP aceitar e antes de concluir, o item volta e a mensagem
     pode sair duas vezes. O `Message-ID` é determinístico (`saida-{id}@domínio`), para o cliente de e-mail poder agrupar. É o
     preço de nunca perder um aviso; "exatamente uma vez" não existe com SMTP.
8. **Resumo matinal.** `mesa.resumo_enfileirar` roda a cada 5 minutos e, para quem optou, enfileira **um resumo por pessoa e por
   dia local** (`America/Sao_Paulo`) a partir da hora escolhida (padrão 07:30): se o worker ficou fora, recupera no mesmo dia
   (*catch-up*). Pula dia não útil pelo calendário oficial da migration 0011 (para quem pediu só dias úteis, que é o padrão).
   **Nunca sai vazio**: a contagem é feita na hora do envio e, sem nada a mostrar, o item é descartado (`vazio`). O conteúdo é
   quatro contagens (vencendo hoje, atrasados, prazos externos nos próximos 7 dias, notificações não lidas) e até 10 links;
   cobre só os cards em que a pessoa é responsável e que ela vê.
9. **Retenção.** `mesa.retencao_manter` passa a devolver também `saidas`: pendente com mais de 2 dias expira (`expirado`: aviso
   velho não vale mais); `enviado` e `descartado` com mais de 30 dias e `falhou` com mais de 90 saem do outbox.
10. **O provedor é uma interface com uma implementação: `smtplib`.** `ProvedorDeEmail` (`enviar_aviso`, `enviar_resumo`) só
    aceita os tipos do item 2. `ProvedorSmtp` serve o Mailpit em dev e qualquer relay SMTP em produção (Azure Communication
    Services, Resend…) **só por configuração**; trocar de provedor não toca no código. Roda numa thread (a chamada é bloqueante),
    uma conexão por mensagem.
    - **Host só da configuração, e numa lista de permitidos** (`GABINETE_SMTP_HOSTS_PERMITIDOS`; ASVS 5.0.0 V13.2.4). O worker
      não sobe com host fora da lista.
    - **Fora de dev, o host tem de resolver só para endereço público**: loopback, rede privada, link-local (a metadata da nuvem
      está em 169.254.169.254), CGNAT, multicast e IPv4 embrulhado em IPv6 são recusados. É a defesa contra um DNS apontado de
      propósito para dentro da rede (SSRF por configuração). Risco residual: a resolução do `smtplib` é posterior à conferência
      (TOCTOU); a lista de permitidos e o fato de a configuração não vir de dado de usuário são o controle principal.
    - **TLS obrigatório e verificado fora de dev** (cadeia e nome do host, TLS 1.2 ou mais; STARTTLS ou TLS implícito).
      Credencial só trafega com TLS; usuário e senha andam juntos. Em dev, o Mailpit fala SMTP puro.
    - **Falha vira código fixo** (`destinatario_recusado`, `autenticacao`, `tls`, `tempo_esgotado`, `smtp`, `dns`,
      `destino_nao_permitido`, `destino_invalido`), nunca o texto da exceção: o erro do SMTP repete o endereço do destinatário.
    - **Uma regra do Semgrep (`gabinete-smtp-so-nos-canais`)** barra `smtplib` e `aiosmtplib` fora de `gabinete_api/canais/`.
11. **Falha fechada: o envio nasce desligado fora de dev.** `GABINETE_EMAIL_ATIVO` sem valor liga sozinho **só em dev e só com
    SMTP configurado**; em staging e produção alguém liga de propósito, e a configuração incompleta ou frouxa (sem TLS, host fora
    da lista, URL pública sem https, remetente inválido) **derruba o worker na subida**. Com o envio desligado, o worker loga
    `worker.email_desligado` e **não reserva nada** do outbox (o pendente expira pela retenção).
12. **Tarefas novas (lista fechada: agora seis).** `enfileirar_resumos` (a cada 5 min) e `enviar_saidas` (a cada minuto), ambas
    na fila `notificador`, com `queueing_lock` e só o `timestamp` como argumento. O envio faz até 4 rodadas de 5 mensagens por
    execução. O trabalho de verdade mora no banco; o Python reserva, prepara, envia e conclui.
13. **API e interface enxutas.** `GET` e `PUT /perfil/preferencias` (sessão, CSRF, RLS, corpo com enum e horário `HH:MM`,
    `extra="forbid"`, 422 com código fixo). Na gaveta de Perfil, a seção **Notificações**: matriz tipo × canal (sininho e
    e-mail), silêncio, "furar se urgente", hora do resumo e "só dias úteis". Só as primitivas que já existem; zero `style=`; o
    e-mail do cadastro aparece como informação, nunca como campo.
14. **Mailpit em dev, por digest, como exceção `dev-only`.** O compose ganha `axllent/mailpit:v1.34.0@sha256:23a2ef85…1a4e`
    (a v1.34.0 tem mais de 7 dias). Escuta o SMTP só na rede interna e publica a interface só em `127.0.0.1:8025`; roda como
    usuário `65532`, com `read_only`, `tmpfs` em `/tmp` (o SQLite dele grava lá), `cap_drop: ALL` e `no-new-privileges`.
    - **Exceção ao Trivy, só em dev:** a imagem traz **7 achados HIGH do Alpine** (sem versão do Mailpit limpa hoje: a v1.34.0 e
      a v1.34.1 têm os mesmos). Eles **não são alcançáveis**: o Mailpit é Go e usa `crypto/tls` (não o OpenSSL do Alpine), e o
      `httpd` do busybox não roda. Mesmo padrão do Azurite no [ADR 0006](0006-anexos-do-card-storage-e-politica-de-arquivos.md).
      A imagem **não entra em nenhum ambiente além do compose local**; ao existir versão limpa com 7 dias ou mais, **troque o
      digest** e retire a exceção.
    - Staging e produção usam o relay SMTP pela configuração; o Mailpit não existe lá.

## Desvios do que foi pedido, e por quê

- **"Urgente" é definido por mim.** O pedido dizia "furar se urgente" sem dizer o que é. Adotei **prazo estourado ou card de
  prioridade `urgente`**: são os dois sinais que o sistema já tem, sem criar um conceito novo. Se a equipe quiser outro critério,
  é uma linha em `core.silencio_ate` e em `saida_enfileirar`.
- **O silêncio vale só para o e-mail.** O sininho é passivo (ninguém é chamado), então adiá-lo só esconderia um aviso.
- **O status de um card que foi concluído é descartado.** "Card mudou de coluna" para um card hoje encerrado deixou de ser
  operacional; sai como `card_encerrado`.

## O que não entra

- **WhatsApp e Google Calendar:** dependem de aval externo (jurídico e Meta; revisão do app no Google) e de PR próprio, com a
  revisão de LGPD e de cadeia de suprimentos de cada um.
- **Título de card, texto de comentário ou dado de cidadão em qualquer mensagem de saída:** nunca. Sem exceção "só para a chefia".
- **Endereço de e-mail editável pela pessoa**, e **mensagem para quem não é da equipe**: o destino é o cadastro.
- **Rastreamento de abertura e de clique, anexo e HTML:** o e-mail é texto simples, e o link é o do próprio Flow30.
- **Reenvio manual, caixa de saída na tela e métricas de entrega:** o estado do outbox só tem ids; ver o que saiu fica para quando
  houver necessidade real.

## Consequências e riscos residuais

| Risco | Situação |
| --- | --- |
| Vazar conteúdo de card pela caixa de entrada | O código **não tem como** montar texto a partir de dado do card (tipos fechados, sem campo livre); o outbox não tem coluna de texto; teste com sentinelas procura título, comentário e e-mail na mensagem, no outbox, no log e na auditoria. |
| E-mail para quem perdeu o acesso | Revalidado na hora do envio (usuário, preferência, card, acesso e silêncio). Janela residual: o instante entre `saida_preparar` e o SMTP (milissegundos). |
| E-mail duplicado | Possível se o worker morre depois do SMTP aceitar (entrega pelo menos uma vez). `Message-ID` determinístico. Aceito. |
| Mensagem em atraso | O silêncio adia por desenho; o pendente expira em 2 dias; o aviso de prazo estourado fura o silêncio só de quem pediu. |
| Caixa de entrada inundada | Teto de 100 pendentes por pessoa, chave de idempotência, 4 rodadas de 5 por minuto e a revalidação do card. |
| SSRF pelo host SMTP | Só da configuração, na lista de permitidos, com resolução obrigatoriamente pública fora de dev. TOCTOU entre a conferência e a conexão é residual (a configuração é do operador). |
| Credencial do relay no worker | Só em variável de ambiente do serviço `worker` (`SecretStr`, nunca em log nem em `repr`), só com TLS. O papel do banco do worker continua sem acesso a tabela. |
| Comprometer o `app_notificador` | Passa a executar seis funções. Pode forçar o envio do que já estaria na fila (que as funções revalidam) e **receber o endereço de quem tem item reservado por ele**; não lê card, comentário nem contato, não grava na auditoria. |
| Provedor de e-mail vê o aviso | Vê o tipo e o link do card, e o endereço. Não vê título, comentário nem dado de cidadão. A escolha do relay de produção (S4) passa pela mesma revisão de LGPD. |
| Mailpit com 7 HIGH do Alpine | Exceção só em dev, inalcançável e fora de todo ambiente real; trocar o digest quando houver versão limpa. |

## Verificação

- Banco (`db/tests/test_preferencias_saida.py`, com `app.agora_simulada`): padrões, RLS, auditoria só com id e valores inválidos
  recusados; silêncio (fuso, faixa que cruza a meia-noite, início = fim, urgente só se a pessoa pediu); enfileirar só com
  opt-in, sininho e e-mail independentes, chave de idempotência, quem não vê o card, teto de pendentes, `estourado`
  substituindo `atencao`; reservar, lease, backoff, teto de tentativas e reserva concorrente sem esperar linha travada;
  **revalidação na hora do envio** (inativo, preferência desligada, card encerrado, acesso perdido, silêncio mudou); resumo (uma
  vez por dia local, *catch-up*, dia não útil, só opt-in, nunca vazio, o que conta); retenção; auditoria só com ids e cadeia
  de hash fechando; sentinelas; o outbox sem coluna de texto e só alcançável por dono e funções. Matriz de privilégios
  atualizada em arquivo, de propósito.
- Provedor e configuração (`apps/api/tests/unit/test_canais_email.py`, `test_worker_saidas.py`, `test_worker_app.py`): tipos
  fechados; texto fixo; destino com injeção de cabeçalho ou lista recusado; endereço interno, multicast e IPv4 embrulhado
  recusados; allowlist; TLS verificado; falha vira código sem o texto original; configuração frouxa derruba a subida; o laço
  reservar, preparar, enviar e concluir.
- API (`apps/api/tests/integration/test_preferencias_banco.py`) e worker com Postgres real
  (`test_worker_banco.py`): preferências por pessoa, corpo inválido, CSRF e sessão; envio com o papel `app_notificador`, duas
  tarefas concorrentes enviando cada item uma vez, backoff e reenvio, revalidação, e log sem endereço, título nem id.
- Web (Vitest): matriz, horários, erro, sem `style=`; o build tem zero `style=`.
- Semgrep: a regra nova acusa `smtplib` fora do pacote e não acusa dentro (fixtures em `.semgrep/testes`).
- Ponta a ponta no compose local, com o Mailpit: alerta de prazo estourado e resumo matinal chegando, inspecionados na interface
  e na API do Mailpit (sem título, sem comentário, só o link).

## Pendências para o #38 em diante

- Filtro por atividade e inatividade, vários checklists nomeados, acabamentos de backend (#38); visão Cronograma e Calendário
  (#39); rodada de UX/UI (#40).
- WhatsApp e Google Calendar, quando o aval externo existir, cada um num PR com a revisão própria.
- Escolher o relay SMTP de produção (S4) e conferir SPF, DKIM e DMARC do domínio do mandato.
- Rever, com o uso real, a hora do resumo, o teto de 100 pendentes e a definição de "urgente".
