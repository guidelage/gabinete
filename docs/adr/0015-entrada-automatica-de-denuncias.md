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
