# ADR 0008: Notificações, @menções e Seguir card

Data: 04/12/2026. Status: aceita. Estende a Mesa (cards, comentários e a RLS da [migration 0005](../../db/migrations/sql/0005_card_restrito.sql)),
reaproveita `auditoria.registrar()` do [ADR 0004](0004-trilha-de-auditoria-imutavel.md), segue o princípio de papéis sem
superpoderes do [ADR 0003](0003-rls-e-papeis-sem-superpoderes.md) e mostra o nome e a foto da pessoa pelo
[ADR 0007](0007-perfil-nome-de-exibicao-foto-de-avatar-e-conta-no-idp.md). Não abre upload nenhum: a regra 6 do `CLAUDE.md`
continua como estava.

## Contexto

Com a equipe inteira no quadro, o que falta é saber **quando algo aconteceu num card que me interessa**: alguém me atribuiu
um card, alguém me chamou num comentário, o card que eu acompanho mudou de coluna. Hoje a pessoa descobre abrindo o quadro.
A equipe pediu três coisas juntas, porque se apoiam: um sininho com contagem, a possibilidade de chamar alguém com `@` num
comentário e um botão para seguir (ou parar de seguir) um card.

As restrições de sempre valem, e duas pesam mais aqui:

- **Um aviso é um vazamento em potencial.** O texto de um comentário ou o título de um card `restrito` copiado para dentro
  de uma notificação sobreviveria à perda de acesso da pessoa. A notificação não pode ser uma cópia do que ela avisa.
- **Chamar alguém não pode revelar quem vê o quê.** Se a API dissesse "essa pessoa não foi avisada porque não vê o card",
  qualquer pessoa descobriria o acesso alheio comparando o que mandou com o que ficou.

## Decisão

1. **A notificação é um ponteiro.** `mesa.notificacao` guarda só ids: a pessoa, o card, quem agiu e o comentário. O título do
   card e o nome e a foto de quem agiu vêm de um **join ao vivo, sob a RLS de quem lê**. Não há trecho de comentário, título,
   status nem área gravados. Consequência direta: o que muda no card (título, área, quem agiu trocou o nome) aparece certo
   sem job, e o que o leitor deixou de poder ver deixa de aparecer na hora.
2. **"A pessoa X vê o card Y?" tem uma só resposta, e ela não é pública.** `mesa.usuario_ve_card(usuario, card)` é a regra de
   `tarefa_ler` (0005) escrita com parâmetro, porque as políticas só sabem responder para a pessoa da sessão e notificar ou
   mencionar precisam responder por **outra** pessoa. Interno: chefia, deputado, o responsável e quem é membro ativo da
   área dona ou de área com quem o card foi compartilhado; restrito: chefia, deputado, o responsável, quem criou e
   coordenador ou assessor da área dona. Usuário inativo e card inexistente dão falso. Um teste compara a função com a RLS
   de verdade em **7 perfis × os cards**, para as duas nunca divergirem. A função é `SECURITY DEFINER`, com `search_path`
   fixo, e **o `app_api` não tem `EXECUTE`**: só gatilhos e outras funções `SECURITY DEFINER` a chamam. Com `EXECUTE`, ela
   viraria um oráculo de acesso.
3. **Seguir é uma linha por pessoa e card, e deixar de seguir não apaga.** `mesa.observador (tarefa_id, usuario_id,
   seguindo, origem)`. `seguindo = false` é **silenciado**: a linha fica, para o auto-seguir (sempre `ON CONFLICT DO NOTHING`)
   nunca reativar o que a pessoa desligou. A origem é `manual`, `criador`, `responsavel`, `comentario` ou `mencao`. A pessoa
   enxerga e altera **só a própria linha** e **só de card que vê**; ninguém apaga. **Teto de 200 observadores por card**,
   conferido no banco sob `pg_advisory_xact_lock(7004, …)`; o auto-seguir **nunca falha** por causa do teto (a ação que o
   causou, comentar ou atribuir, não quebra), e só o botão "Seguir" devolve 422 `limite_de_observadores`.
   Auto-seguem: quem cria o card, quem é atribuído, quem comenta e quem é mencionado.
4. **@menção: o servidor limpa em silêncio e nunca devolve a lista.**
   - `mesa.comentario.mencionados uuid[]` é sanitizada por gatilho `BEFORE INSERT`: tira duplicado, o próprio autor, usuário
     inexistente ou inativo e **quem não vê o card**, e corta em **10**. A API valida o teto na entrada (422
     `mencionados_demais`).
   - A lista gravada **não volta pela API** e o `app_api` **não consegue lê-la**: `REVOKE SELECT` da tabela e `GRANT` por
     coluna, só com as colunas que já existiam. Se voltasse, o autor descobriria quem não vê o card comparando o que mandou
     com o que ficou.
   - O autocomplete usa `mesa.mencionaveis(card)`: só quem **também** vê o card, só para quem vê o card, **sem e-mail**.
   - O cliente envia os ids **só das pessoas cujo `@Nome` (exato) ainda está no texto**; apagou o trecho, o id não vai.
   - O destaque da menção no comentário é feito **no cliente, pelo nome exato**, ordenando do nome mais longo para o mais
     curto (`@Ana Paula Souza` ganha de `@Ana`). O servidor não devolve ids de mencionados.
5. **Quem é avisado de quê.** Tudo nasce de **gatilhos do banco**, nunca da API:

   | Tipo | Quem recebe | Funde? | Chega a quem silenciou o card? |
   | --- | --- | --- | --- |
   | `atribuicao` | o novo responsável (se não foi ele quem atribuiu) | não | sim |
   | `mencao` | cada mencionado válido do comentário | não | sim |
   | `comentario` | quem segue o card, menos o autor e os mencionados | sim | não |
   | `status` | quem segue o card, menos quem mudou e o recém-atribuído | sim | não |

   Ninguém é avisado do que ele mesmo fez. Atribuição e menção são **diretas**: chegam a quem silenciou o card e **não o
   fazem voltar a seguir**; o que o silenciou, ele desfaz sozinho, pelo botão.
6. **Comentário e status se fundem; o evento mais recente manda.** Existe no máximo **uma notificação não lida por (pessoa,
   card, tipo)** de comentário ou de status, garantida por índice único parcial. Um evento novo faz `ON CONFLICT DO UPDATE`:
   `contagem + 1`, **o `autor_id` e o `comentario_id` do evento mais recente** e `atualizada_em = clock_timestamp()`, então o
   item **volta ao topo** da lista. Depois de lida, o próximo evento abre outra notificação. A lista ordena por
   `atualizada_em`, não por `criada_em`.
7. **Ler é sob a RLS, e a notificação some quando o acesso some.** A pessoa só lê as próprias, **e só enquanto vê o card
   agora**: saiu da área, o card virou `restrito` ou o compartilhamento foi revogado, a notificação sai da lista e da
   contagem na hora, sem job; se o acesso voltar, ela volta. A pessoa só altera `lida_em`, e só de `NULL` para agora, nunca de
   volta (gatilho). Notificação de outra pessoa, inexistente ou de card que a pessoa deixou de ver: o **mesmo 404**.
8. **Retenção e teto: a poda mora no banco.** Lida há mais de **30 dias** sai; qualquer uma com mais de **90 dias** sai;
   **no máximo 200 por pessoa**, apagando as mais antigas e nunca uma das 200 mais novas. A poda roda de forma oportunista
   dentro de `mesa.notificar()`, é pequena e indexada e usa **`FOR UPDATE SKIP LOCKED`**: se outra transação segura a linha
   (a pessoa marcando como lida, outro comentário fundindo), a poda a **pula** em vez de esperar, e o que sobrar cai na
   próxima. O job por tempo é da #36.
9. **Cards que já existem entram acompanhados.** A migration faz o backfill: o criador e o responsável dos cards **abertos**
   passam a seguir (origem `criador` e `responsavel`), só se ainda veem o card, sem gerar notificação nem auditoria.
10. **A contagem é consultada a cada 60 segundos, sem renovar a sessão.** Não há SSE: um polling simples, atrás do mesmo
    BFF, sem conexão aberta por pessoa.
    - **Por que a sessão não pode ser renovada pelo polling.** `core.sessao_validar` renova a atividade a cada chamada; a
      tela chamando a cada minuto manteria a sessão viva até as 12 h e **anularia a inatividade de 30 minutos**. Por isso a
      rota usa `core.sessao_consultar`, que aplica **a mesma política de tempo** (inatividade, vida máxima, revogação,
      usuário inativo) **sem gravar**. É a única rota que não renova; abrir o sininho e todo o resto passam pela validação
      normal. Vale só para `app_api` (`EXECUTE` revogado do resto).
    - O ponto único de gravação do usuário da transação continua `auth/contexto.py`: a dependência `contexto_sem_renovar`
      mora lá, e a regra do Semgrep `gabinete-usuario-id-so-no-contexto` segue valendo.
    - `Cache-Control: no-store` na rota (e já global); a tela **para o polling em silêncio no 401**, sem mensagem de
      erro, e o intervalo de 60 s tem ±10 % de variação, dobra em caso de falha até 300 s, pausa com a aba escondida e
      consulta ao voltar.
    - O sucesso `200` da contagem sai do log `INFO` (vai a `DEBUG`), para o log de acesso não virar ruído de 1 linha por
      minuto por pessoa; falha continua a aparecer.
11. **Auditoria só com ids; criar e ler notificação não se audita.** `tarefa.seguir` e `tarefa.deixar_de_seguir` só quando
    a **pessoa** muda o estado (o auto-seguir deriva de eventos que já são auditados), e `tarefa.comentar` ganha
    `n_mencionados` (só a contagem). Auditar "quem foi avisado" seria um grafo social, com volume alto e derivado de
    eventos já registrados. Nenhum log leva texto de comentário nem título: as rotas novas não criam evento de log e
    aparecem só como `http.requisicao`, pelo modelo da rota.
12. **Interface.**
    - **Sininho** na barra, antes do menu da conta: botão com contador (`99+` acima de 99; o rótulo diz "N notificações
      não lidas"), **popover** (não gaveta) com as abas **Não lidas** e **Todas** (setas, `Home` e `End`), "Marcar todas
      como lidas" e "Carregar mais". Cada item é um link `#/mesa/card/<id>`.
    - **Deep-link** `#/mesa/card/<uuid>` abre o card por `GET /mesa/cards/{id}`, **mesmo com filtro ativo, em outra página
      da lista ou com o card encerrado**, e troca de área só se a pessoa vê a área. Fechar volta a `#/mesa` sem acumular
      histórico.
    - **Seguir** no topo do detalhe do card: botão `aria-pressed`, otimista com reversão se a API falhar, e o "N
      seguindo" que só conta quem **ainda** vê o card.
    - **Autocomplete de `@`** no comentário: combobox ARIA 1.2 no próprio `<textarea>`, lista **abaixo do campo** (sem
      `style=`), `Enter` e `Tab` escolhem, `Esc` fecha **só a lista**, `Ctrl+Enter` envia. Aceita nome com espaço (a busca
      continua enquanto não houver quebra de linha, até 40 caracteres) e filtra sem acento nem caixa.

## Desvios da proposta, e por quê

- **O gatilho do card é em `mesa.tarefa`, não em `mesa.evento_tarefa`.** A proposta supunha que a atribuição passava por
  `mesa.evento_tarefa`, mas essa tabela só registra **mudança de status**. Trocar o responsável não deixa evento nenhum. O
  gatilho `mesa.tarefa_notificar` olha `OLD` e `NEW` do próprio card (criou, trocou o responsável, mudou o status). Quem
  atribui e muda o status no mesmo `UPDATE` não duplica o aviso do recém-atribuído.

## O que não entra

- **Alerta de SLA (80 % e estourado).** `sla_situacao` é função do relógio, não um evento; precisa do agendador do worker
  (#36).
- **E-mail, WhatsApp e preferências por tipo de aviso:** ficam para a #36.
- **Texto do comentário ou título do card dentro da notificação:** nunca (decisão 1).
- **Filtro de cards por atividade ou inatividade:** PR próprio.
- **SSE ou WebSocket:** o polling basta nesta escala e não prende conexão.
- **Mencionar quem não vê o card:** o servidor corta em silêncio, e a lista nem é devolvida.

## Consequências e riscos residuais

| Risco | Situação |
| --- | --- |
| Quem silenciou um card recebe, mesmo assim, atribuição e menção | Desenho: são diretas. Silenciar não esconde alguém que te chamou. |
| O polling deixa a sessão cair em 30 min mesmo com a aba aberta | É o objetivo. O 401 para o polling em silêncio e o próximo clique leva ao login. |
| Notificação já criada de um card que a pessoa perdeu o direito de ver | Não aparece (a leitura exige o card visível agora), mas a linha **continua no banco** até a poda; guarda só ids. |
| Contagem em atraso de até 60 s | Aceito; abrir o sininho, marcar como lida e a volta à aba consultam na hora. |
| Teto de 200 observadores | Um card muito comentado pode chegar nele; o auto-seguir deixa de incluir gente nova sem avisar, e o botão "Seguir" mostra o limite. |
| Pessoa menciona alguém que depois perde o acesso | A notificação some da lista dela; a menção no texto do comentário continua visível a quem vê o card. |
| Um comentário menciona mais de 10 pessoas | A API devolve 422; no banco, o corte em silêncio a 10 é a segunda barreira. |
| Poda atrasada | Só roda quando alguém é notificado; uma pessoa sem novos avisos mantém linhas velhas até a #36. Nunca passam de 200 e só guardam ids. |

## Verificação

- Banco (`db/tests/test_mesa_notificacoes.py`): equivalência de `usuario_ve_card` com a RLS nos 7 perfis, inativo e card
  inexistente; sem `EXECUTE` para o `app_api`; seguir e deixar de seguir só da própria pessoa, sem escolher origem nem
  apagar, auditados só com ids; o auto-seguir não gera auditoria; teto de 200 sem quebrar a ação; menção limpa em silêncio,
  lista ilegível e auditoria só com a contagem; menção de card restrito só a quem vê; mencionáveis sem inativo nem e-mail;
  atribuição, comentário, status e card criado com responsável; fusão com o evento mais recente e volta ao topo; atribuição
  e menção nunca se fundem; silenciado recebe o direto e **não volta a seguir**; `lida_em` só de `NULL` para agora; ninguém
  lê nem marca a de outro; notificação sem texto nem título; acesso perdido e recuperado, saída da área e card restrito;
  poda por teto, por 30 e 90 dias e **sem esperar linha travada**; `sessao_consultar` não renova e respeita inatividade,
  vida máxima, revogação e usuário inativo, e só o `app_api` a executa.
- API (`apps/api/tests/integration/test_notificacoes_banco.py`): 401 sem cookie; `no-store` e só o número; a contagem **não
  renova** a sessão e as outras rotas renovam; sessão ociosa há mais de 30 minutos é 401 e não ressuscita; menção sem
  revelar a lista; lista com título ao vivo e sem texto de comentário; marcar uma e todas; mesmo 404 para a de outra pessoa
  e a inexistente; perdeu acesso, some; paginação por cursor sem repetir; `mencionados` mal formados e acima de 10 são 422;
  seguir e deixar de seguir, 404 uniforme e CSRF; teto de observadores em 422; mencionáveis; o `200` do polling fora do
  `INFO` (e o `401`, dentro). Que título e texto não entram no log vale pela lista fechada de campos de `logs.py`: as
  rotas novas não criaram evento de log.
- Web (Vitest com timers falsos e teclado do combobox): polling de 60 s, variação, backoff, pausa, volta e 401; sininho
  (contador, abas, setas, marcar, carregar mais, `Esc`); gatilho do `@` (nome com espaço, e-mail, linha de baixo, limite);
  ids só dos `@Nome` ainda presentes, no máximo 10; destaque do nome mais longo para o mais curto; Seguir otimista com
  reversão; deep-link com filtro ativo, outra página e card encerrado; o build tem zero `style=`.
- Fora do automático, a conferir à mão no compose local: sininho, popover, abas, deep-link, botão Seguir e autocomplete,
  nos dois temas e em 375 px, com o console sem violação de CSP.

## Pendências para a #36

O #36 foi fatiado em quatro PRs ([ADR 0009](0009-worker-alertas-de-sla-e-retencao.md)):

- ~~Job de retenção por tempo no worker~~ e ~~alerta de SLA em 80 % e ao estourar~~: **entraram no #36** (a poda
  oportunista continua como segunda barreira).
- E-mail e as preferências por tipo de aviso, com a sessão e o consentimento definidos antes: **#37**. WhatsApp: **#38**.
  Google Calendar: **#39**.
- Rever o teto de 200 observadores e o de 200 notificações com o uso real da equipe.

## Atualização: revisão e devolução (PR #111, migration 0060)

- Dois tipos novos, ainda ponteiros: `revisao` (ao revisor do card; sem revisor elegível, à coordenação da área; sem
  coordenador ativo, à chefia) e `devolucao` (ao responsável). O autor do movimento não recebe.
- Não têm preferência própria: o Sininho sempre recebe e o e-mail segue a preferência de e-mail de "status", com o
  texto fixo de sempre (ADR 0010). O motivo da devolução não vai no e-mail; no Sininho é lido ao vivo do histórico.
- Quem recebe um deles não recebe o "status" do mesmo movimento. Saiu da revisão, o pedido não lido é marcado como
  lido e o e-mail ainda na fila é descartado.
- O item já reservado ou em nova tentativa é conferido de novo por `mesa.saida_preparar`: pedido de revisão de card
  que saiu da revisão, e devolução de card que voltou à revisão ou se encerrou, são descartados como `substituido`.
- Trocar o revisor com o card em revisão avisa só quem não estava no conjunto anterior.
- Cada aviso de devolução mostra o motivo do próprio momento, não o da devolução mais recente.
