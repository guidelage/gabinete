# ADR 0015: Entrada automática de denúncias (Formulário, e-mail e WhatsApp Cloud API) e Território

Data: 08/12/2026. Status: aceita, **com os canais externos desligados por padrão**. PR #55. Mantém a regra nº 1 do Disk30
(revisar, não digitar), o contato cifrado ([ADR 0005](0005-politica-de-chaves-e-cifra-do-contato.md)), papéis sem
superpoderes ([ADR 0003](0003-rls-e-papeis-sem-superpoderes.md)) e a trilha única de auditoria
([ADR 0004](0004-trilha-de-auditoria-imutavel.md)). **Interage com o [ADR 0010](0010-canais-de-saida-para-a-equipe.md) e a
regra 6 do `CLAUDE.md`**, que mantinham todo canal de entrada fora e o WhatsApp para um PR futuro.

## Decisão

1. **O código dos três canais entra neste PR; a ativação não.** `GABINETE_FORMULARIO_PUBLICO_ATIVO`,
   `GABINETE_EMAIL_INBOUND_ATIVO` e `GABINETE_WHATSAPP_INBOUND_ATIVO` nascem `false` em qualquer ambiente. Desligado, a rota
   responde `404`. Ligar um canal sem o segredo dele derruba a subida (falha fechado). **Virar a chave em produção depende do
   aval jurídico (LGPD) e, no WhatsApp, da Meta**; até lá a regra 6 do `CLAUDE.md` vale como está para o ambiente real. O
   simulador (`POST /atendimento/canais/simular`) só existe fora de produção e só grava dado sintético.
2. **WhatsApp: só a Cloud API oficial da Meta.** Verificação por `hub.verify_token` e entrega por `POST` com
   `X-Hub-Signature-256` conferido por `hmac.compare_digest` sobre os **bytes crus**. Nada de biblioteca não oficial nem de
   sessão de WhatsApp Web. Ignora grupo, status, eco do próprio número e reação. Mensagem que não é texto vira protocolo com um
   aviso, **sem baixar mídia** (nenhum upload de cidadão: ADR 0006 e 0007 seguem como únicos).
3. **E-mail inbound:** JSON neutro assinado com HMAC-SHA-256 (`X-Signature: sha256=...`), idempotente por Message-ID, com
   anti-laço (resposta automática, remetente de máquina e o próprio gabinete são ignorados). Só entrada: o sistema **não
   responde** ao cidadão por e-mail nem por WhatsApp.
4. **Quarentena e promoção atômica.** `atendimento.ingerir_entrada_automatica()` (`SECURITY DEFINER`, só o `app_api`, só
   **sem usuário na transação**) grava numa transação a entrada, a demanda, o contato **já cifrado pela API**, o card 1:1 no
   Flow30 (área Atendimento, `backlog`, `interno`, título só com protocolo e canal) e o andamento "Recebida automaticamente
   via {canal}". A quarentena guarda só metadados. Idempotência por `(canal, origem_externa_id)` sob advisory lock e índice
   único parcial; o retry do provedor devolve o mesmo protocolo. A tentativa que falha fica como `erro` (código fixo, zero
   conteúdo) e não ocupa a chave.
5. **Anti-abuso no banco**, para valer entre réplicas: 5 envios por hora por IP (guardado só como HMAC) e teto por hora por
   canal (200 no formulário, 600 nos demais). O formulário tem honeypot, aceite de privacidade obrigatório e corpo estrito.
6. **Sem CSRF só onde não há cookie:** `/webhooks/*` e `/publico/*` (nenhuma sessão ali). Todo o resto segue a guarda.
7. **Território** (`GET /atendimento/territorio`) e **Canais** (`GET /atendimento/canais`) devolvem só contagens, sob a RLS
   existente. O mapa é SVG local gerado do IBGE; as 8 Regiões de Governo vêm de `core.municipio_rj` (referência pública).

## Consequências

- Atrás de proxy, o IP do formulário só é confiável com o `--proxy-headers` do uvicorn e a lista de proxies (S4).
- O `app_api` ganha duas funções de serviço; a matriz de privilégios mudou em três linhas, todas do `app_api`.
- A conta `Entrada automática` (inativa, sem identidade externa) é a autora do card espelho.

## Atualização (PR #63, migration `0043`): Disk30 Conversas, gateway QR e mídia

Esta seção **revoga em parte** as decisões 2 e 3 acima, só para o atendimento 1:1 por conversa. O restante do ADR (formulário,
e-mail, quarentena, protocolo automático) segue como está.

1. **Conversa humana, 1:1 e reativa.** `atendimento.conversa`, `conversa_mensagem` e `conversa_anexo` guardam a conversa do
   cidadão com a equipe. O gabinete **responde** (antes não respondia), mas só a quem escreveu primeiro; não há disparo em
   massa, lista de transmissão nem mensagem iniciada pelo sistema. Telefone, nome, texto, transcrição e leitura da IA ficam
   cifrados como no [ADR 0005](0005-politica-de-chaves-e-cifra-do-contato.md); o índice cego é o HMAC do telefone do CRM30.
2. **Três modos de canal, atrás de um adaptador plugável:** `whatsapp_oficial` (Cloud API da Meta, a decisão 2 acima),
   `gateway_qr` (gateway HTTP configurável, estilo Evolution API ou ZapFlow, que conecta o número por QR Code) e `simulador`
   (só fora de produção, exige sessão com poder de escrita no Disk30). Todos nascem **desligados**; webhook sem segredo
   configurado responde `503` (falha fechada).
3. **Aval jurídico do `gateway_qr`: declarado, ainda sem comprovante no repositório.** Em 12/12/2026 o responsável pelo
   projeto declarou, na conversa de desenvolvimento deste PR, que existe aval jurídico para usar o fallback `gateway_qr`
   estritamente em atendimento humano 1:1, sem disparo em massa. **Quem avalizou, a data e o escopo não estão registrados
   aqui**: anexar o comprovante (ou o número do processo interno) a este ADR antes de ligar o canal em produção. Até lá vale
   a regra 6 do `CLAUDE.md`: a flag de ambiente fica `false` no ambiente real.
4. **Risco assumido: o gateway QR não é a API oficial.** Uma sessão de WhatsApp Web fora dos termos da Meta pode levar ao
   bloqueio do número, e o gateway é um serviço de terceiros que enxerga o conteúdo em claro. Por isso: serviço opcional
   no `compose.yml` sob `profiles: ["whatsapp-qr"]` (não sobe no `up` padrão nem no CI); webhook autenticado por segredo
   em tempo constante; trava anti-flood **no banco** (120 mensagens de entrada por hora e conversa; resposta só a quem
   escreveu antes, 5 por minuto na conversa, 60 por hora por pessoa e 120 por hora no gateway QR inteiro); QR Code servido
   por endpoint autenticado da API, só para chefia e deputado, sem `blob:` e sem expor o token do gateway.
5. **Mídia de entrada e de resposta** (imagem PNG, JPEG e WebP, PDF e áudio OGG, MP3, WAV, MP4 e WebM): passa a existir
   como **segunda classe de upload de cidadão**, além do anexo de card ([ADR 0006](0006-anexos-do-card-storage-e-politica-de-arquivos.md))
   e da foto de perfil ([ADR 0007](0007-perfil-nome-de-exibicao-foto-de-avatar-e-conta-no-idp.md)). Mesma política: tipo
   pelos *magic bytes*, antivírus, objeto cifrado no storage, teto de 10 MiB (16 MiB no áudio, o limite do WhatsApp), nome
   seguro, no máximo 5 anexos por mensagem, entrega por endpoint autenticado com `no-store` e `nosniff`.
6. **Áudio e leitura da IA.** A transcrição só roda com provedor configurado (**Whisper Local**, open-source no servidor e sem custo, serviço opcional
   `whisper-local` do compose com `profiles: ["audio-local"]`; ou BYOK **Gemini Free / OpenAI-compatível**; o Groq foi
   descartado no PR #65 e `groq_whisper` só resta como valor legado nos registros antigos); sem provedor o estado é honesto (`indisponivel`) e a equipe transcreve à mão. A leitura da IA tem um **modo local
   analítico** (sem rede) e um **modo BYOK opcional**, que só envia texto **depois de tirar CPF, telefone e e-mail** e com
   defesa contra prompt injection. O selo da leitura mostra qual modo gerou. IA nunca responde ao cidadão sozinha: o texto
   gerado vira rascunho, e a mensagem sai marcada `gerada_com_ia`.
7. **Quem acessa:** as mesmas regras do Disk30 (`app.area_disk30()` para ler, `chefia` ou `app.escreve_disk30()` para
   atender): chefia, deputado (só lê), Mobilização (`atendimento`) e Articulação Política (`articulacao`). A estagiária atende
   como no Disk30 e vê o contato mascarado (a máscara é da API). Comunicação e as demais áreas ficam de fora.
8. **Encaminhar.** `equipe.mensagem.ref_tipo` aceita `conversa`: só o ponteiro, conferido nas duas pontas por
   `app.area_disk30()` (via `_usuario_no_disk30`); a prévia mostra "Conversa do Disk30", o canal e o status, nunca dado pessoal.
9. **Camada de API (migration 0044 e `gabinete_api/conversas/`).** Três adaptadores atrás de um protocolo
   (`ProvedorWhatsApp`): `WhatsAppCloudAdapter` (Meta; `GET/POST /integracoes/whatsapp/webhook`, `hub.verify_token` e
   `X-Hub-Signature-256` em tempo constante), `WhatsAppGatewayQrAdapter` (Evolution API/ZapFlow;
   `POST /integracoes/whatsapp/gateway-webhook` com `X-Webhook-Secret` em tempo constante; `GET .../qr` e
   `POST .../desconectar` só para chefia e deputado; o QR sai como PNG validado, sem `blob:`) e
   `WhatsAppSimuladorAdapter` (só em dev). O modo vem de `GABINETE_WHATSAPP_CONVERSAS_MODO` (`desligado` por padrão);
   modo ligado sem os segredos faz a subida falhar, e webhook sem modo ou segredo responde `503`. Só os dois webhooks
   ficam fora do CSRF. A resposta ao cidadão grava `pendente`, chama o provedor **sem transação aberta** e atualiza a
   entrega; falha do provedor deixa a mensagem `falha`, visível. Conversa de um modo que foi desligado não sai por outro
   número. O Sininho ganhou `mencao_conversa` e `conversa_atribuida` (0044): só `conversa_id`, nunca texto, nome nem
   telefone; o `@handle` da nota é resolvido no banco (`conversa_mencionar_handles`). A tela e o `#/conexoes` são a
   próxima fatia.
10. **Pendência de verificação do gateway.** O serviço `whatsapp-gateway` do `compose` (perfil `whatsapp-qr`, imagem
    `evoapicloud/evolution-api:v2.3.7` por digest) e os caminhos HTTP que o adaptador chama (`/message/sendText`,
    `/message/sendMedia`, `/message/sendWhatsAppAudio`, `/instance/connect`, `/instance/connectionState`,
    `/instance/logout`, `/chat/getBase64FromMediaMessage`) seguem a documentação pública da Evolution API v2 e **foram
    testados só contra um transporte simulado**, nunca contra um gateway real nem um número de verdade. Conferir antes de
    qualquer uso fora do desenvolvimento.

11. **Tela (Fatia 3).** A aba `Conversas` do Disk30 (três colunas) e os cartões "WhatsApp (Disk30)" e "IA & Áudio" de
    `#/conexoes` usam só o que a API já devolve. O **simulador** (só em `dev`) ganhou `midia` (`imagem`, `documento` ou `audio`)
    e `transcricao`: o arquivo é sintético, gerado no servidor, e passa pelo mesmo preparo, antivírus, cifra e storage. O
    **Encaminhar** aceita `conversa` (`RefTipo` da API de Equipe; o banco já resolvia a prévia na 0043). O "Áudio IA" gera a voz
    e a envia como **arquivo**, a pedido explícito de quem atende; a IA não responde sozinha.
12. **CSP.** O player de áudio da conversa aponta para o endpoint autenticado da própria API, e com `default-src 'none'` o
    navegador o bloquearia. A CSP da tela ganhou **uma** diretiva, `media-src 'self'` (mesma origem; nada de `blob:`, `data:`
    nem origem externa). Todas as outras diretivas do ADR 0014 ficam como estão, e `test_raiz_serve_o_shell_com_csp_estrita` trava o conjunto.

### Consequências

- A matriz de privilégios cresceu em 15 linhas, todas `EXECUTE` do `app_api`; nenhum papel ganhou acesso a tabela.
- A regra 6 do `CLAUDE.md` foi atualizada para refletir conversa, resposta e mídia de entrada deste canal.
- Pendências: comprovante do aval jurídico, prazo de guarda das conversas e das mídias (jurídico) e rotação de chave para as
  três tabelas novas junto com o ritual do ADR 0005.

## Atualização do PR #65 (IA gratuita e privacidade)

- **Sem Groq.** A transcrição usa `whisper_local` (container `whisper-local`, imagem fixada por digest, sem porta no host e
  sem rede externa para o áudio) ou `gemini`/`openai_whisper` como BYOK. **Áudio de cidadão deve preferir o Whisper Local**:
  no plano gratuito, o provedor externo pode usar o conteúdo enviado para melhorar seus produtos.
- A leitura da IA e a Consulta30 usam o endpoint OpenAI-compatível do Gemini quando há `GABINETE_GEMINI_API_KEY`; o texto só
  sai **depois** de tirar CPF, telefone e e-mail. Sem chave, vale o Modo Local Analítico, sem rede.
