# ADR 0017: Agenda da equipe, conexão Google Calendar/Meet e mural oficial

Data: 11/12/2026. Status: aceita. PR #62, migration `0041`. Mantém a cifra em repouso
([ADR 0005](0005-politica-de-chaves-e-cifra-do-contato.md)), papéis sem superpoderes
([ADR 0003](0003-rls-e-papeis-sem-superpoderes.md)), a trilha de auditoria
([ADR 0004](0004-trilha-de-auditoria-imutavel.md)), a saída só por Sininho e e-mail
([ADR 0010](0010-canais-de-saida-para-a-equipe.md)) e a CSP cirúrgica ([ADR 0014](0014-csp-style-src-attr-e-motion.md)).
**Interage com a regra 6 do `CLAUDE.md`**: a Agenda é interna (sem IA, sem canal de cidadão, sem dado de cidadão). O Google
Calendar é um conector novo pedido de forma explícita para este PR; por isso **nasce desligado** (sem as variáveis, a conexão
responde 503 e a Agenda funciona inteira em modo local), no mesmo desenho do ADR 0015.

## Decisão

1. **Agenda só por funções.** `equipe.compromisso` e `equipe.compromisso_participante` são `FORCE ROW LEVEL SECURITY` e o
   `app_api` só tem `SELECT`. Criar, editar, cancelar, responder e gravar o link do Meet são funções `SECURITY DEFINER`
   (`equipe.compromisso_*`). Escopo `equipe`: todo membro ativo vê; escopo `pessoal`: só quem criou e quem foi convidado
   (nem a chefia nem o deputado leem o pessoal alheio; quem não vê recebe o mesmo 404 de um compromisso que não existe).
   Editar e cancelar: quem criou, `chefia` e `deputado`. Cada convidado responde só por si.
2. **Convite no Sininho como ponteiro.** `mesa.notificacao` ganha o tipo `convite_agenda` e `compromisso_id` (só o id: nunca
   título nem horário na notificação). Cancelar apaga o convite em cascata.
3. **Mural oficial** (`equipe.mural_aviso`, `equipe.mural_leitura`): comunicados editáveis, fixáveis e arquiváveis, com
   confirmação de ciência. Leitura: membro ativo; aviso de área só para a área, chefia, deputado e quem escreveu. Publicar,
   fixar, editar e arquivar: `chefia`, `deputado` e o **coordenador da própria área** (aviso para todos, sem área, é só da
   gestão). É outra coisa que o "mural" de bate-papo da 0033. A categoria `plenario` é gravada sem acento (chave ASCII); a
   tela escreve "Plenário".
4. **Conexão Google com OAuth2 de servidor.** Escopo mínimo `calendar.events` (mais `openid email`, só para mostrar a conta).
   - **`state` anti-CSRF preso à sessão:** `<instante>.<aleatório>.<HMAC-SHA-256>`, com o hash do cookie de sessão como chave,
     e o mesmo valor num cookie `__Host-gabinete_google` (HttpOnly, Secure, SameSite=Lax, 10 min). O callback confere, em
     tempo constante, cookie == URL, a assinatura (emitido para ESTA sessão) e o prazo, **antes** de olhar `code` ou `error`.
   - **`redirect_uri` fixo:** `{origem_publica}/integracoes/google/callback`, montado no servidor; com
     `GABINETE_GOOGLE_REDIRECT_PERMITIDOS` preenchida, tem que estar na lista (a subida falha se não estiver). O destino
     depois do callback é fixo (`/#/agenda?google=conectado|cancelado|erro`): nenhum parâmetro do pedido escolhe para onde
     ir (zero open redirect).
   - **Falha fechado:** sem `GABINETE_GOOGLE_CLIENT_ID` e `GABINETE_GOOGLE_CLIENT_SECRET` (ou sem as chaves de cifra), 503
     `google_indisponivel`; `GET /integracoes/google/status` segue respondendo (`disponivel: false`).
5. **Tokens só cifrados.** `core.integracao_google` guarda o access e o refresh token no envelope do ADR 0005 (DEK por
   pessoa, AES-256-GCM por campo, DEK embrulhada em RSA-OAEP-256), com AAD próprio
   (`gabinete:core.integracao_google:v1` + usuário + coluna). Além das colunas pedidas (`access_token_cifrado`,
   `refresh_token_cifrado`), a tabela guarda `dek_cifrada` e `chave_versao`: sem elas o envelope do ADR 0005 não abre. A RLS
   só devolve a própria linha; nenhum papel de serviço alcança a tabela; um `CHECK` recusa token em claro (byte de versão e
   tamanho). A API nunca devolve token, e nem token nem e-mail do Google vão para log ou auditoria (a auditoria leva só o id
   de quem conectou ou desconectou).
6. **O que vai ao Google.** Só título, início, fim e o pedido de sala do Meet (`conferenceDataVersion=1`, `sendUpdates=none`).
   Nunca descrição, local nem convidados: o convite do gabinete é o do Sininho. O compromisso é criado e confirmado ANTES de
   falar com o Google; falha do Google nunca o desfaz (`meet_status: "falhou"`). Cancelar apaga o evento no Google em melhor
   esforço. Editar um compromisso NÃO sincroniza o evento do Google (limite conhecido; o link do Meet segue valendo).
7. **Preferências do perfil em `core.perfil`**, não em `core.usuario` (que o `app_api` não escreve): `telefone_pessoal`,
   `assinatura_mensagem`, `aviso_whatsapp_urgente` e `animacoes_ativas`. O aviso por WhatsApp é **só preferência gravada**:
   o sistema não envia WhatsApp (ADR 0010 e regra 6). A auditoria (`perfil.dados_alterar`) leva só os nomes dos campos.
8. **Backup operacional** (`equipe.backup_unidade()`, `GET /perfil/backup-unidade.json`): só `chefia` e `deputado`, decidido
   no banco. Entra: áreas, etiquetas, avisos do mural, compromissos de escopo `equipe` (sem convidados, link de Meet nem id do
   Google) e pautas do radar. Fica fora: token e conta Google, chaves, hashes, sessões, e-mail e telefone de pessoas,
   compromissos pessoais, tudo de cidadão (`crm.*`, `atendimento.*`) e o texto de cards, comentários e mensagens. Um evento
   `perfil.backup_exportar` com as contagens; `Cache-Control: no-store` e `Content-Disposition: attachment`.

## Por quê

- Permissão no banco, não na tela: a mesma lição das funções `equipe.gestao_*` (ADR 0003).
- O `state` preso à sessão fecha o login CSRF do OAuth: um atacante não consegue fazer a vítima conectar a conta Google dele
  (ele não tem o cookie de state da vítima nem a assinatura da sessão dela).
- Tokens do Google dão acesso ao calendário de uma pessoa: por isso cifrados, só abertos pela API e nunca devolvidos.

### Encaminhar pelo chat da equipe (migration 0042)

Compromisso da agenda e aviso do mural também podem ser encaminhados a um colega, à área ou ao mural do chat, pelo mesmo
`equipe.encaminhar` do ADR do PR #61 (tipos `compromisso` e `mural`). A regra é uma só: **o que a pessoa vê é o que o banco deixa
encaminhar a ela**. Compromisso `equipe` vai a toda pessoa ativa; `pessoal`, só a quem criou e aos convidados (nem a chefia lê o
pessoal alheio, então nem o encaminha). Aviso para todos vai a qualquer colega; aviso de área só a chefia, deputado, membros da
área e a quem criou, e por isso não cabe no mural geral (`canal_sem_acesso`), mas cabe na própria área. A visibilidade por
usuário virou `equipe._compromisso_visivel_por` e `equipe._mural_visivel_por`, chamadas pelas funções públicas e por
`_pode_ver_item`: uma fonte só. A mensagem guarda só o ponteiro; a prévia, resolvida na leitura sob o acesso de quem lê, leva
**só** título, categoria + dia (compromisso) e situação (`equipe`/`pessoal`; `fixado`/`ativo`/`arquivado`), nunca descrição,
local, link do Meet, convidados nem o conteúdo do aviso. Sem acesso ou item apagado: `disponivel: false`.

### Escala por regra (migration 0042)

A escala diz onde cada pessoa está (**Gabinete, Home office, Plantão, Evento, Férias, Folga**) sem cadastrar dia por dia, e
mora em `equipe.escala_regra`, **separada** de `equipe.compromisso`: não ocupa a grade horária da Agenda, não tem RSVP e não
entra em "Aguardando resposta". Uma regra é **recorrente** (`dias_semana` no padrão ISO, 1 = segunda a 7 = domingo, mais a
vigência `data_inicio`..`data_fim`, no máximo 366 dias) ou **pontual** (um dia ou um período curto, sem dias da semana).

- **Precedência por pessoa e dia:** a regra pontual **sempre** vence a recorrente (lançar uma exceção num dia não apaga a
  escala do trimestre); a recorrente só vale nos seus dias da semana; empate no mesmo grupo, a mais recente (`criado_em`, depois
  `id`). `equipe.escala_semana(inicio)` devolve a matriz resolvida (`origem`: `excecao` ou `recorrente`).
- **Vigência:** por pessoa, a regra recorrente ativa de `data_fim` mais distante que ainda não venceu; `vence_em_breve` com 14 dias
  ou menos. A tela mostra o selo e oferece **Renovar** (renovar é só `PATCH {"data_fim": ...}`).
- **Quem gere:** todo membro ativo **lê** a escala da equipe; criar, editar, renovar e encerrar são de chefia, deputado e
  coordenador, este só para pessoas das áreas que coordena. Só por funções `SECURITY DEFINER` (`escala_criar` em lote de 1 a 7
  regras para uma pessoa, `escala_editar` com patch jsonb, `escala_encerrar`); o `app_api` só tem `SELECT` nas colunas, **sem a
  observação**, que só chega a quem gere a pessoa.
- **Notificação única:** um lote avisa a pessoa **uma vez** (tipo `escala_atualizada`, ponteiro `escala_regra_id`, nunca tipo,
  dia nem observação); quem lança a própria escala não se avisa; renovar (só `data_fim`) e mexer só na observação não avisam;
  mudar tipo, dias da semana ou início avisa.
- **KPI:** os dias resolvidos de `folga` e `ferias` da semana somam em "Folgas e férias" (pessoa-dia; equipe toda e só os meus).
- **Encaminhar:** a regra ativa é encaminhável (`ref_tipo = 'escala'`, visível a todo membro ativo); a prévia leva "Escala: Férias",
  "Nome · dd/mm a dd/mm" e `ativa`/`encerrada`, nunca a observação. Regra encerrada aparece como encerrada, mas não se encaminha.
- **Auditoria:** `agenda.escala_criar`, `agenda.escala_editar` e `agenda.escala_encerrar` levam ids, tipo e datas, nunca a observação.

## Pendências (não bloqueiam o PR; bloqueiam LIGAR em produção)

- Aval do jurídico (LGPD) sobre o envio de título e horário a um terceiro (Google) e o cadastro das credenciais no Google
  Cloud (tela de consentimento, domínio do mandato; hoje a migração para o Google Workspace está só planejada, ADR 0002).
- Sincronizar edição de compromisso com o evento do Google (hoje só criar e apagar).
- Rotação de chave: a `chave_versao` já viaja na linha; reembrulhar a DEK de `core.integracao_google` entra no job de rotação
  junto com o do ADR 0005.
