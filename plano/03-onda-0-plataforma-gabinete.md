# Onda 0 — Plataforma do gabinete (dez/2026–jan/2027)

> Versão revisada em 28/11/2026, com o ajuste de 29/11/2026 sobre o IdP ([ADR 0002](../docs/adr/0002-idp-gerenciado-via-oidc.md)). Fonte de verdade da Onda 0; substitui a versão de 27/11. Os widgets (cronograma e modelo GIP) estão no documento original e não vão neste arquivo.

Nov 27, 2026 · @Guilherme Delage

## Resumo

A Onda 0 entrega, até 31/01/2027, a plataforma base com login por passkeys, a Mesa de demandas v0, o formulário público com protocolo e a autoavaliação GIP. Nenhum dado real entra antes do portão de segurança (ASVS 5.0.0 nível 2), previsto para a semana de 11–17/01, com uma semana de folga antes da posse. A posse ocorre em sessões preparatórias a partir de 1º/02/2027 (Constituição do RJ, art. 107, § 3º).

**Entra na Onda 0**

- Plataforma base: monorepo, Postgres 18, IdP gerenciado com passkeys (Zitadel Cloud Free em homologação e pré-lançamento, Google Workspace quando houver domínio; ADR 0002), RBAC + row-level security, trilha de auditoria imutável, fila de jobs, CI com scanners.
- Mesa de demandas v0, sem IA: Kanban das 8 áreas, SLA, limite de cards em andamento, modelo GIP (bandeira → pauta → iniciativa → tarefa).
- Formulário público com protocolo, em hostname separado.
- Autoavaliação GIP digital (15 itens, coletiva).
- Acervo normativo: carga do federal e dos estados a partir do ctresb/leis, com busca textual por dispositivo.
- Início do coletor da ALERJ (proposições e Regimento), mais contribuição ao coletor de leis do RJ no ctresb/leis. Os dois são condicionais: só entram se a trilha crítica estiver em dia.

**Fica para a Onda 1 ou depois**

- Qualquer IA na Mesa ou na Central (triagem, sugestão de resposta).
- Instagram, entrada assistida do WhatsApp, mapa, CRMs.
- Upload de arquivos além do anexo de card e da foto de perfil (formulário público, demanda de cidadão, outros formatos). O anexo de card entrou no PR #32 (ver "Ajuste de 03/12/2026") e a foto de perfil, no PR #34 (ver "Ajuste de 04/12/2026").
- Embeddings e reranking do "Já existe?".

**Premissas**

- Construir as ferramentas é a função principal. Semanas de Natal e Ano-novo contam como meia semana.
- "Dado real" = qualquer dado de cidadão ou do gabinete (cards, bandeiras, autoavaliação). Dado público (acervo, proposições) não passa pelo portão, porque já é público e vive em banco separado.
- Valores de SLA, timeouts e prazos de correção neste documento são propostas internas, configuráveis. Prazos legais e regimentais só entram com citação da fonte.
- Não há verba antes de fevereiro: desenvolvimento local, nuvem só com crédito e só com dado sintético.

## O que mudou desde 26/11/2026

Nenhuma decisão tomada precisa ser reaberta. Um fato novo muda o ponto de partida da coleta da ALERJ: o ctresb/leis já tem leis do RJ de 2022 a 2026, coletadas em outubro pelo wrapper `www3` da ALERJ. Verificado em 27/11/2026.

| Item | O que encontrei | Impacto |
| --- | --- | --- |
| **ctresb/leis (fato novo)** | O índice do repositório (commit `c9f21b4`, 02/11/2026) tem 1.335 arquivos do RJ: a Constituição do RJ (compilação da ALERJ, baixada em 15/10/2026) e 1.334 leis ordinárias de 2022 a 2026, baixadas em 21/10/2026. LC e EC do RJ ainda sem arquivos. README e COBERTURA.md continuam dizendo "RJ: nada coletado", porque descrevem a base inicial. O repo cresceu para cerca de 1,49 milhão de arquivos (decretos, reguladores, municipais, jurisprudência do STF e do STJ). [repo](https://github.com/ctresb/leis) | Decisão 14 mantida. O coletor de leis do RJ vira extensão de `scripts/estados/rj.py` (antes de 2022, LC, EC), não código do zero. Nosso coletor próprio foca proposições e Regimento. A carga usa checkout parcial, nunca o repo inteiro. |
| WhatsApp Business Messaging Policy | A política segue proibindo a WhatsApp Business Platform para partidos, políticos, candidatos, campanhas e serviços políticos. Órgãos de governo só via Solution Provider. A página não exibe data. [política](https://business.whatsapp.com/policy) | Decisão 9 mantida. Fora da Onda 0. |
| Instagram, resposta privada | Uma mensagem por comentário, até 7 dias; nova mensagem só se a pessoa responder, em até 24 h. Com Instagram Login, as permissões são `instagram_business_basic` e `instagram_business_manage_comments`. [doc da Meta](https://developers.facebook.com/documentation/instagram-platform/private-replies.md) | Decisão 10 mantida. Onda 1. |
| OWASP ASVS | A 5.0.0 (maio/2025) segue como versão estável; a próxima será o patch 5.0.1. São 345 requisitos: 70 de L1, 183 de L2. Nível 2 = 253 requisitos. Os IDs mudaram em relação à 4.0.3 (há capítulos novos de tokens, OAuth/OIDC e WebRTC). [OWASP/ASVS](https://github.com/OWASP/ASVS) | O checklist usa os IDs da 5.0.0, tirados do CSV oficial. |
| Constituição do RJ (via ctresb) | Art. 107, § 3º: sessões preparatórias a partir de 1º de fevereiro do 1º ano da legislatura, para a posse. Art. 101: a compilação traz requerimento de informação com limite de doze por ano e prazo de trinta dias, mas o STF declarou inconstitucional a expressão "A qualquer Deputado" do caput na ADI 4.700 (13/12/2021). Ver "Ajustes de 28/11/2026". | Fixa o prazo da Onda 0. O art. 101 não vale como regra do deputado individual; instrumento e prazo vão ao jurídico. Usado na Onda 2. |
| Azure Database for PostgreSQL | PostgreSQL 18 suportado (menor 18.6). O 19 está em preview só em East Asia. Página atualizada em 20/11/2026. [Microsoft Learn](https://learn.microsoft.com/azure/postgresql/flexible-server/concepts-supported-versions) | Usar Postgres 18 em todos os ambientes. |
| Keycloak | Versão 26.8.2. Passkeys têm suporte oficial desde a 26.4. [anúncio](https://www.keycloak.org/2025/09/passkeys-support-26-4) | Virou plano B em 28/11 (ver veredito sobre o IdP). Antes: viabilizava "SSO com MFA (passkeys)" auto-hospedado. |
| Langfuse | Servidor na v4. Auto-hospedar exige Postgres, ClickHouse, Redis/Valkey e S3. SDK Python 5.2.0. [self-hosting](https://langfuse.com/self-hosting.md) | Decisão mantida. Escolher nuvem ou auto-hospedagem antes da Onda 1, porque os traces terão texto de cidadão. |
| Trivy | Em março/2026, o binário v0.69.4, as imagens 0.69.5 e 0.69.6 e as tags do `trivy-action` e do `setup-trivy` foram comprometidos. A versão atual é a v0.76.2. [Aqua](https://www.aquasec.com/blog/trivy-supply-chain-attack-what-you-need-to-know/) | Toda Action fixada por SHA completo, nunca por tag. Entra no checklist. |
| Node.js | Node 26 está em Active LTS até 27/10/2027; 24 e 22 em manutenção. [endoflife.date](https://endoflife.date/nodejs) | Usar Node 26 no build do frontend. |
| Versões de bibliotecas | Conferidas no PyPI, npm e nas tags do GitHub. Tabela na seção de stack. | Todas fixadas no lockfile. |
| ALERJ, dados abertos | A busca não achou portal novo de dados abertos nem sistema novo de proposições. | Decisão 14 mantida: pedir exportação à Casa. |
| Querido Diário | Não reverificado, porque o radar de diários é da Onda 2. | Pendência mantida. |

## Ajustes de 28/11/2026

Cinco decisões suas entram no plano, um fato novo derruba a premissa sobre o art. 101 da Constituição do RJ e três ajustes mudam o cronograma e o custo. As seções abaixo substituem o que o resto do documento disse antes sobre Keycloak, TypeScript 7 e prazo de 30 dias.

**Decisões confirmadas**

- ctresb/leis: o PR de backfill do RJ estende `scripts/estados/rj.py` (leis anteriores a 2022, LC e EC). Nosso coletor cobre só proposições e Regimento. A carga usa checkout parcial.
- "Dado real" é dado de cidadão ou do gabinete. O acervo público fica em banco separado e fora do portão de 17/01.
- Esforço GIP: as duas contas ficam no banco (`gip.v_esforco_bandeira` e `gip.v_esforco_ciclo`). A visão principal exclui rotinas administrativas do denominador; a visão total fica ao lado, nunca no lugar.
- Art. 107, § 3º da Constituição do RJ (sessões preparatórias a partir de 1º/02/2027) segue como base do prazo da Onda 0.
- Os arquivos 00 a 02 e este plano sobem ao Projeto. As 15 afirmações da autoavaliação GIP saem na próxima sessão, com as skills `gip-gabinetes-impacto-positivo` e `mandato-ritos-legislativo`.

**Fato novo que precisa da sua confirmação: ADI 4.700**

O STF, por unanimidade, declarou inconstitucional a expressão "A qualquer Deputado" no caput do art. 101 da Constituição do RJ (julgamento em 13/12/2021, publicação em 17/12/2021, relator Gilmar Mendes). A tese diz que não se pode conferir a parlamentar, individualmente, o poder de requisitar informações ao Executivo; o parlamentar mantém o direito de pedir informação como cidadão (CF, art. 5º, XXXIII). Fontes: [resumo do julgado](https://informativos.trilhante.com.br/julgados/stf-adi-4700-df) e [Informativo 1041 do STF](https://www.stf.jus.br/arquivo/informativo/documento/informativo1041.htm).

O documento tratava o art. 101 como regra vigente para o deputado individual (12 pedidos por ano, 30 dias, crime de responsabilidade). Isso sai do plano:

- O prazo de 30 dias foi retirado da tabela de SLA e do tipo "Pedido de informação".
- O módulo de pedidos de informação (Onda 2) só é desenhado depois que o jurídico disser qual instrumento e qual caminho (Mesa, comissão, LAI) valem para o deputado individual.
- As perguntas ao jurídico ganham um bloco próprio sobre o art. 101.

O que eu verifiquei: o resumo do julgado e o informativo. Falta o inteiro teor do acórdão e o texto vigente do art. 101, para o jurídico confirmar.

## Ajuste de 03/12/2026

A Mesa passou a precisar de anexo no card (captura de tela colada com `Ctrl+V` e ofício em PDF); a alternativa eram links soltos no Drive, sem controle de quem vê o quê. O item "Upload de arquivos" sai da lista do que fica para depois, **só para o anexo de card**, dentro de limites fechados.

| Item | Decisão |
| --- | --- |
| Escopo | Anexo de card da Mesa: PNG, JPEG, WebP e PDF, até 10 MiB, 20 por card. Continuam fora: upload no formulário público, anexo em demanda de cidadão, qualquer outro formato, IA sobre o arquivo. A regra 6 do `CLAUDE.md` foi reescrita nesse sentido. |
| Storage | Azurite em dev; Azure Blob Storage em staging e produção (S4, identidade gerenciada). O MinIO community foi descartado por fim de vida. Container privado, sem SAS e sem URL pré-assinada: só o BFF fala com o storage. |
| Cifra | Envelope por anexo (DEK AES-256-GCM, embrulhada com o par RSA do ADR 0005), com AAD que amarra o objeto ao anexo e ao card. Na S4, uma chave por finalidade no Key Vault. |
| Segurança | Tipo pelo conteúdo; imagem recodificada em processo filho (sem EXIF, GPS, XMP, ICC nem bytes depois do fim); PDF por heurística e sempre `attachment`; ClamAV obrigatório em staging e produção, com falha fechada (ASVS V5.4.3). |
| Auditoria | Incluir e remover pelo gatilho da tabela; baixar o **original** de card restrito por `mesa.anexo_auditar_download()`. Nunca o nome do arquivo. |
| Cronograma | O anexo é o **PR #32**. Perfil passa a ser o #34, Notificações o #35, Worker e integrações o #36 e o restante do backlog vai de #37 em diante. Nenhuma semana da trilha crítica muda. |
| Pendências da S4 | Identidade gerenciada no storage, allowlist de saída (storage e atualização do ClamAV), política de *soft delete* e retenção do container (com o jurídico) e chave por finalidade no Key Vault. |

Detalhes e riscos residuais: [ADR 0006](../docs/adr/0006-anexos-do-card-storage-e-politica-de-arquivos.md).

## Ajuste de 04/12/2026

O perfil da pessoa (PR #34): como ela quer ser vista, uma foto e o caminho para trocar senha e passkey. A foto é o **segundo e último arquivo** que o sistema aceita na Onda 0; a regra 6 do `CLAUDE.md` a cita à parte.

| Item | Decisão |
| --- | --- |
| Escopo | Nome de exibição, foto de perfil e o botão "Alterar senha ou passkey" no IdP. Continuam fora: foto de cidadão ou de contato, foto vinda do IdP ou de URL externa, remoção por terceiros e moderação do conteúdo da imagem (backlog). |
| Banco | Migration `0017`: tabela `core.perfil` (uma linha por pessoa) e a view `core.pessoa`, que resolve `coalesce(nome de exibição, nome institucional)` e a versão da foto em um só lugar. **`core.usuario` não muda**: o nome institucional segue somente leitura, e a regra E3 do STRIDE e o teste dela ficam como estavam. |
| Nome | De 2 a 60 caracteres, só letras latinas, espaço, ponto, apóstrofo e hífen. Único **sem caixa e sem acento**, por uma coluna canônica mantida por gatilho (`normalize()` e `lower()` do PostgreSQL 18, sem `unaccent`), portável para o Postgres da Azure. Recusa o nome institucional de outra pessoa e uma lista de nomes reservados. |
| Foto | PNG, JPEG ou WebP, até 2 MiB, pelo pipeline do ADR 0006 (magic bytes, processo filho, ClamAV com falha fechada): vira WebP 256 x 256, recortado do centro, sem metadados. Teto de 10 fotos por pessoa por hora, no banco. **Sem cifra de envelope**: nome e foto são visíveis a toda a equipe. O SHA-256 fica no banco e é conferido ao servir. |
| Troca e remoção | **COMMIT no banco primeiro**, só depois o objeto antigo sai do storage. Falha antes do COMMIT remove o novo; falha no COMMIT mantém os dois; a conciliação limpa os órfãos. |
| Servir | `GET /pessoas/{id}/avatar?v=N`, só com sessão, `Cache-Control: private`, `Vary: Cookie`, `nosniff` e CSP `sandbox`. A versão entra na URL, e versão velha redireciona (307) para a atual: trocar ou remover nunca reaproveita o cache. |
| IdP | `GABINETE_IDP_URL_CONTA`, validada como `https://` na subida e na tela, vazia no Dex local (o botão some). Papéis e áreas continuam no PostgreSQL; nome e foto não vêm de claim. |
| Cronograma | Nenhuma semana da trilha crítica muda. Notificações seguem como o #35, Worker e integrações como o #36. |

Detalhes e riscos residuais: [ADR 0007](../docs/adr/0007-perfil-nome-de-exibicao-foto-de-avatar-e-conta-no-idp.md).

## Ajuste de 04/12/2026: notificações, @menções e Seguir card

O sininho, o `@` nos comentários e o botão Seguir (PR #35): saber quando algo aconteceu num card que interessa, sem abrir o quadro. Nenhum arquivo, nenhum canal de fora do gabinete (e-mail e WhatsApp ficam no #36) e nenhuma mudança na regra 6 do `CLAUDE.md`.

| Item | Decisão |
| --- | --- |
| Escopo | Notificação de atribuição, menção, comentário e mudança de status; `@menção` com autocomplete; seguir e silenciar um card. Ficam para o #36: alerta de SLA (80 % e estourado), e-mail, WhatsApp, preferências por tipo e o job de retenção por tempo. O filtro por atividade e inatividade vai para um PR próprio. |
| Princípio | A notificação é um **ponteiro**: só ids. O título do card e o nome de quem agiu vêm de join ao vivo, sob a RLS de quem lê, então perder o acesso ao card tira a notificação da lista e da contagem na hora. Nunca há texto de comentário nem título gravado. |
| Banco | Migration `0018`: `mesa.observador` (quem segue; silenciar é `seguindo = false` e a linha fica; teto de 200 por card), `mesa.notificacao` (fusão de comentário e status não lidos, retenção de 30 dias lidas e 90 todas, teto de 200 por pessoa, poda com `FOR UPDATE SKIP LOCKED`), `mesa.comentario.mencionados` (limpa em silêncio por gatilho, no máximo 10, **ilegível** para a aplicação), `mesa.usuario_ve_card` (a regra de `tarefa_ler` para outra pessoa, **sem `EXECUTE` para o `app_api`**) e `core.sessao_consultar`. Os gatilhos do comentário e do card (`mesa.tarefa`, porque `mesa.evento_tarefa` só guarda mudança de status) geram os avisos; os cards abertos entram com criador e responsável seguindo. |
| Sessão | A tela consulta a contagem a cada 60 s. Se o polling renovasse a sessão, a inatividade de 30 minutos nunca venceria: a rota usa `sessao_consultar`, que aplica a mesma política **sem gravar a atividade** (STRIDE S7). Sem SSE. |
| Auditoria e log | `tarefa.seguir`, `tarefa.deixar_de_seguir` (só quando a pessoa muda) e `n_mencionados` em `tarefa.comentar`, tudo só com ids. Criar e ler notificação não se audita. O sucesso do polling sai do log em `DEBUG`. |
| Interface | Sininho com popover e abas, link `#/mesa/card/<uuid>` que abre o card em qualquer área, filtro ou página, botão Seguir no detalhe e combobox de `@` no próprio campo do comentário. |
| Cronograma | Nenhuma semana da trilha crítica muda. Worker e integrações seguem como o #36. |

Detalhes e riscos residuais: [ADR 0008](../docs/adr/0008-notificacoes-mencoes-e-seguir-card.md).

## Ajuste de 04/12/2026: worker, alertas de SLA e retenção

O worker (PR #36): o processo que acorda sozinho para avisar do prazo no sininho e limpar o que venceu. O PR #36 original (worker e integrações) foi **fatiado em quatro**, e só o primeiro entra aqui. Nenhum arquivo, **nenhum canal de fora do gabinete** e nenhuma mudança na regra 6 do `CLAUDE.md`.

| Item | Decisão |
| --- | --- |
| Fatiamento | #36 worker, alertas de SLA no sininho e retenção por tempo; #37 preferências por tipo de aviso, outbox, e-mail e resumo diário, com a revisão da regra 6 (ADR 0010); #38 WhatsApp; #39 Google Calendar. O restante do backlog vai de #40 em diante. *(Fatiamento revisto no ajuste seguinte, de 04/12/2026: #38, #39 e #40 mudaram.)* Nenhuma semana da trilha crítica muda. |
| Papéis | `app_notificador` é a identidade do processo `worker`: sem `SELECT` em tabela da aplicação, só `EXECUTE` em duas funções `SECURITY DEFINER` e acesso à fila. O `app_worker` segue sendo o papel do S5 (formulário e coletores) e fica **fechado em `mesa`** (sem comentário e sem card). A matriz de privilégios de todos os papéis é conferida em teste. |
| Fila | Procrastinate 3.12.0, no PostgreSQL, em schema próprio (`procrastinate`, fora de `public` e de `mesa`). Exceção consciente à RLS, travada em teste: só o `app_notificador` acessa, e o `args` dos jobs não leva texto. |
| Alertas | Em 80 % do prazo (responsável; sem responsável, coordenação da área) e ao estourar (responsável, coordenação e chefia), só para quem vê o card. Um livro com chave única garante um alerta mesmo com duas réplicas, retry ou `kill -9`. O alerta **não lido** some quando o card encerra, quando a primeira ação acontece ou quando o vencimento muda, e o de estourado substitui o de atenção não lido. |
| Retenção | Notificações (30 dias lidas, 90 todas, teto de 200 por pessoa) e livro de alertas (180 dias depois do card encerrado, prazo técnico), em lotes e sem esperar linha travada. |
| Auditoria e log | Um evento agregado `sla.alerta_gerar` (só a contagem), gravado de dentro da função do banco, sem `INSERT` do notificador; a cadeia de hash continua fechando. Log com lista fechada de eventos e falha de tarefa só com o tipo do erro. |
| Execução | Quatro tarefas periódicas, lista fechada; `SIGTERM` espera o job; `kill -9` não deixa estado parcial; healthcheck sem HTTP; container `read_only`, sem capacidades e sem porta. |
| Cronograma | Nenhuma semana da trilha crítica muda. |

Detalhes e riscos residuais: [ADR 0009](../docs/adr/0009-worker-alertas-de-sla-e-retencao.md).

## Ajuste de 04/12/2026: canais de saída para a equipe (e-mail), preferências e resumo matinal

O PR #37: avisar a equipe **fora do sistema**, só para quem pediu, sem chamar fora do expediente e sem nunca levar conteúdo de card. A **regra 6 do `CLAUDE.md` foi revisada** (a primeira vez desde os anexos e a foto): passa a autorizar **alerta operacional de saída para a equipe por e-mail**. Continuam fora IA, Instagram, CRM, qualquer outro upload e qualquer canal de **entrada**. O WhatsApp só entra como saída de alerta operacional, num PR futuro, depois do aval jurídico e da Meta (a política dele, citada nas decisões 9 e 10, segue valendo).

| Item | Decisão |
| --- | --- |
| Escopo | Preferências por tipo de aviso e canal (sininho, e-mail), horário de silêncio no fuso de São Paulo, outbox no banco, `ProvedorDeEmail` (SMTP) e **resumo matinal** (uma vez por dia local, só dia útil por padrão, nunca vazio). Padrão: sininho ligado, e-mail desligado (opt-in). |
| O que sai | **Só o tipo do aviso e o link do card.** Mensagem de tipo fechado, sem campo de texto: nunca título, texto de comentário, nome nem dado de cidadão; para card restrito, nem a área. O destino é só o e-mail do cadastro. A revalidação (pessoa ativa, preferência, card aberto e visível, silêncio) é feita **na hora do envio**. |
| Entrega | Outbox com chave de idempotência, reserva por lease (`SKIP LOCKED`), backoff exponencial, teto de 5 tentativas e de 100 pendentes por pessoa. Pelo menos uma vez; `Message-ID` determinístico. O `app_notificador` continua sem `SELECT` em tabela: passa a executar seis funções `SECURITY DEFINER`. |
| Rede | Host SMTP só da configuração, em lista de permitidos; fora de dev, endereço público e TLS verificado. Envio **desligado por padrão** fora de dev (falha fechada). Regra do Semgrep confina `smtplib` ao pacote de canais. |
| Dev | Mailpit no compose, por digest, só em `127.0.0.1`, como exceção `dev-only` ao Trivy (7 achados HIGH do Alpine, inalcançáveis; o mesmo padrão do Azurite). |
| Fatiamento revisto | **#38** filtro por atividade e inatividade, vários checklists nomeados e acabamentos de backend; **#39** visão Cronograma e Calendário; **#40** rodada dedicada de UX/UI (disponibilidade das telas, componentes, transições e animações, e a troca da paleta Terracota pela nova: laranja, azul-escuro, branco e amarelo sutil). **WhatsApp e Google Calendar** ficam condicionados aos gates externos (aval jurídico e da Meta; revisão do app no Google) e a PR próprio. |
| Cronograma | Nenhuma semana da trilha crítica muda. O relay de produção, SPF, DKIM e DMARC entram na S4. |

Detalhes e riscos residuais: [ADR 0010](../docs/adr/0010-canais-de-saida-para-a-equipe.md).

## Trilha crítica e trilha condicional

Só a trilha crítica define o prazo. O PR de backfill do RJ ao ctresb/leis e o coletor de proposições só trabalham em semana que começou com a sexta anterior em dia, e nunca atrasam o go-live da Mesa.

| Trilha | O que contém | Regra |
| --- | --- | --- |
| Crítica | Plataforma base (monorepo, Postgres, IdP, RLS, auditoria, CI com scanners); Mesa v0; portão ASVS L2 (S7); produção e passkeys da equipe (S8) | Não corta e não atrasa. Tudo o mais cede para protegê-la. |
| Condicional | PR de backfill do RJ ao ctresb/leis (leis anteriores a 2022, LC, EC); coletor de proposições | Congela na primeira sexta fora do prazo. Volta na primeira sexta em dia. Se não voltar, vai para a Onda 1. |

Os demais itens seguem a ordem de corte de "Se atrasar". O Regimento Interno não depende do coletor: é baixado uma vez, à mão, na S1.

**Critério de "em dia" na sexta de cada semana (até 18h)**

| Semana | Sexta | Só está em dia se |
| --- | --- | --- |
| S1 | 04/12 | CI verde no main; compose sobe API, banco e IdP de dev; migration 0001 aplicada na Postgres 18 com os testes de banco verdes; spike do IdP decidido |
| S2 | 11/12 | login OIDC no BFF em dev; matriz de autorização (papel × ação × recurso) 100% verde |
| S3 | 18/12 | Kanban usado com dado sintético; verificação da cadeia de auditoria passa |
| S4 | 24/12 | ambiente de staging definido (local ou nuvem temporária) com só dado sintético; Terraform validado |
| S5 | 31/12 | worker promove entrada da quarentena para demanda e card, com SLA |
| S6 | 08/01 | zero achado alto ou crítico aberto; tempo de restauração medido |
| S7 | 15/01 | autoverificação dos 253 itens com evidência, revisão independente concluída e go/no-go assinado (prazo final do portão: 17/01, um domingo) |

As datas de sexta são antecipadas nas semanas de Natal e Ano-novo (24/12 e 31/12), porque contam como meia semana.

## Veredito sobre o IdP

**Decisão de 29/11/2026 ([ADR 0002](../docs/adr/0002-idp-gerenciado-via-oidc.md)).** O IdP de homologação e pré-lançamento é o **Zitadel Cloud Free**:

- custo zero, sem cartão e sem domínio próprio nesta etapa;
- passkeys sem trava de licença;
- OIDC completo, com `end_session_endpoint`.

A migração para o **Google Workspace** está planejada para quando o domínio do mandato for contratado e as contas da equipe existirem, de preferência antes da entrada da equipe completa. O Entra ID Free saiu como primeiro passo pelos riscos abertos abaixo, sem spike executado nele. O Keycloak continua fora do caminho crítico.

O spike foi feito contra o Zitadel, com usuário sintético e nenhum dado real, nos mesmos 5 pontos:

1. **Passkey:** login de ponta a ponta, com `amr: ["user", "mfa"]`.
2. **OIDC do BFF:** code + PKCE `S256`, cliente confidencial `client_secret_basic`, `iss`, `aud`, `exp`, `iat` e `nonce` validados.
3. **Claims:** `sub` opaco; `aud` com duas entradas mais `azp`; sem `acr`.
4. **Logout:** `end_session_endpoint` com `post_logout_redirect_uri`, de ponta a ponta.
5. **Dono da instância:** **pendente**. A instância é do gabinete, com duas contas administrativas dedicadas com passkey e nunca a sua conta pessoal.

Restam três condições antes da equipe real:

- conferir a política de login sem senha;
- registrar os limites do plano Free;
- avaliar com o jurídico a região `us1` da instância.

A S2 não fica travada: o BFF já faz login OIDC desde o PR #16.

O que vem abaixo, até a tabela de resultados, é a análise de 28/11, mantida como histórico.

Troque: o Keycloak sai do caminho crítico e o Microsoft Entra ID (tenant Free) vira o IdP-alvo, condicionado a um spike de 3 horas na terça (01/12) que prova passkeys de ponta a ponta. Sem o spike decidido, não começo a S2.

**Por que trocar**

- Custo: o Keycloak em produção custa cerca de R$ 157 por mês só de container (1 vCPU, 2 GiB, sempre ligado), fora banco e manutenção. O Entra Free custa R$ 0.
- Prazo: realm como código, tema, atualização de versão e backup do IdP competem com a Mesa na S2. Minha estimativa, não medida: 1 a 2 semanas de uma pessoa só.
- Superfície: o que acontece dentro do IdP deixa de ser nosso para provar no portão. O BFF continua sendo.
- Portabilidade: o BFF fala OIDC padrão (code + PKCE, cliente confidencial) e lê `OIDC_ISSUER`, `OIDC_CLIENT_ID` e o segredo do ambiente. Nenhuma claim proprietária além de `sub` (ou `oid`), mapeada para `core.usuario`. Em dev o IdP é o Dex, que já está no compose. Trocar de IdP é trocar variáveis.

**O que não está resolvido**

- A documentação da Microsoft diz que passkeys (FIDO2) estão em todas as edições do Entra, inclusive Free ([Microsoft Learn](https://learn.microsoft.com/en-us/entra/identity/authentication/how-to-enable-passkey-fido2)).
- Três pessoas relatam na [Tech Community](https://techcommunity.microsoft.com/t5/microsoft-entra/passkey-sign-in-fails-in-entra-free-tenants-aadsts135016-fido/m-p/4547136) (post de 14/08/2026, confirmações em 06/11 e 21/11/2026, sem resposta da Microsoft) que o login com passkey falha em tenant Free com o erro AADSTS135016, "FIDO sign-in is disabled via policy", embora o cadastro funcione. É relato de usuários, não confirmação da Microsoft.
- Forçar "só passkey" é feito com Conditional Access e authentication strength. A página da Microsoft trata essa etapa como opcional e não diz se exige licença paga. Não assumo que dá no Free.
- Não verifiquei se o ID token traz `amr` ou `acr` que o BFF possa usar para provar qual fator foi usado.

**Spike da S1 (terça, 01/12, no máximo 3 horas, tenant novo, usuário de teste, nenhum dado real)**

1. Registrar uma passkey e entrar com ela, sem AADSTS135016.
2. Fazer o login OIDC (code + PKCE, cliente confidencial) do BFF local, validando `iss`, `aud` e `nonce`.
3. Anotar quais claims de método de autenticação o token traz.
4. Confirmar que logout e revogação de sessão funcionam.
5. Definir quem é o dono do tenant: conta do gabinete com dois administradores, nunca a sua conta pessoal.

| Resultado do spike | O que acontece |
| --- | --- |
| Passa nos 5 pontos | Entra Free vira o IdP. O ADR 0002 passa a se chamar "IdP gerenciado via OIDC". |
| Passkey falha no Free, o resto passa | A decisão é sua. Opção A: MFA pelo Authenticator até a passkey funcionar, se o item 6.3.3 do ASVS admitir (conferir no CSV oficial). Opção B: voltar ao Keycloak. Não decido sozinho, porque "só passkeys" era decisão fechada. |
| Falha no OIDC ou no token | Keycloak em Container Apps, com +R$ 157 a R$ 180 por mês em produção e +1 semana na S2, pagos com o corte da trilha condicional. |

Pendência que não depende de nós: se a TI da ALERJ já tem SSO institucional e exigir usá-lo, o IdP é o dela e o BFF só troca as variáveis. A pergunta vai no ofício.

## Custo na Azure

O desenho completo com IdP gerenciado custa cerca de R$ 684 por mês (US$ 127); com Keycloak, R$ 864. A versão enxuta custa cerca de R$ 295 (US$ 55). Até fevereiro o plano é R$ 0: desenvolvimento local e, no máximo, uma janela curta de staging paga com crédito.

Base de cálculo: preços de varejo da [Azure Retail Prices API](https://prices.azure.com/api/retail/prices), região Brazil South, consultados em 28/11/2026. Câmbio implícito de R$ 5,376 por US$ 1, que é a razão BRL/USD da própria API. Sem impostos, sem desconto e sem tráfego de saída. É ordem de grandeza: o uso real pode mudar o resultado.

| Componente | R$/mês | US$/mês | Premissa |
| --- | --- | --- | --- |
| PostgreSQL Flexible Server B1ms, 32 GB, 24 h | 175 | 32,5 | R$ 0,1882 por hora × 730 h, mais R$ 1,1746 por GB. Backup incluso não verificado. |
| Container Apps de produção (api 0,5 vCPU e 1 GiB; intake e worker 0,25 vCPU e 0,5 GiB; 1 réplica cada, 24 h) | 147 | 27 | Franquia de 180 mil vCPU-s e 360 mil GiB-s por mês desconsiderada: reduz menos de US$ 2. |
| Container Apps de staging, escalando a zero | 10 | 2 | Estimativa. |
| Keycloak em Container Apps (1 vCPU, 2 GiB, 24 h) | 157 | 29 | Só no desenho antigo; o staging dele soma cerca de R$ 23. |
| Zitadel Cloud Free | 0 | 0 | IdP de homologação e pré-lançamento (ADR 0002). Limites do plano a registrar no runbook. |
| Google Workspace | não estimado | não estimado | Destino do ADR 0002, cobrado por usuário. Entra na conta quando houver o domínio do mandato. |
| Entra ID Free | 0 | 0 | Fora do primeiro passo (ADR 0002). |
| Key Vault (2 cofres) e Blob imutável de 5 GB | 2 | 0,5 | Operações e armazenamento mínimos. |
| Log Analytics | 0 | 0 | Primeiros 5 GB por mês grátis; acima disso R$ 24,73 por GB. |
| Container Registry Basic | 27 | 5 | Opcional: a alternativa é o GHCR, cujos limites no plano gratuito não verifiquei. |

| Cenário | O que roda | R$/mês | US$/mês |
| --- | --- | --- | --- |
| Completo com Keycloak | staging e produção do gabinete, mais servidor próprio do acervo | 864 | 161 |
| Completo com IdP gerenciado | o mesmo, sem Keycloak | 684 | 127 |
| Produção única | sem staging permanente; 2 servidores de banco (gabinete e acervo) | 500 | 93 |
| Enxuta | 1 servidor com 2 bancos (gabinete e acervo); os 3 apps em 0,25 vCPU; staging escala a zero | 295 | 55 |
| Até fevereiro | desenvolvimento local, sem nuvem | 0 | 0 |
| Staging temporário de 3 semanas | 1 servidor de banco e 3 apps pequenos, uma única vez | 195 | 36 |

**Plano de R$ 0 até fevereiro**

- Desenvolvimento: Docker Compose local (Postgres, API e Dex). R$ 0.
- CI: GitHub Actions com scanners de código aberto (ruff, mypy, pytest, Semgrep, gitleaks, Trivy, Syft). A franquia de minutos do repositório privado precisa ser conferida na sua conta; não verifiquei.
- Staging nas S4 a S7: as mesmas imagens rodando local, com ZAP e Schemathesis contra o compose. O Terraform é escrito e validado offline (`terraform validate`), sem `apply`.
- Janela opcional de nuvem (S5 a S7, 3 semanas, cerca de R$ 195): paga com crédito, nunca com dinheiro seu. A [página da conta gratuita da Azure](https://azure.microsoft.com/en-us/pricing/free-services/) anuncia US$ 200 de crédito nos primeiros 30 dias; o [Azure for Students](https://learn.microsoft.com/en-us/azure/education-hub/about-azure-for-students) dá US$ 100 por ano, exige ser estudante em tempo integral de instituição que concede grau e verificação por e-mail acadêmico. Sua elegibilidade não foi verificada: uma pós pode não qualificar, e conta Azure antiga talvez não receba o crédito de conta nova. Comece o relógio do crédito só na S5.
- Só dado sintético em assinatura de crédito. Não recomendo dado real em assinatura de estudante ou conta pessoal: titularidade e continuidade ficariam com uma pessoa, não com o gabinete.

**Contradição que o plano ainda não resolve**

Produção e soft launch estão na S8 e na S9 (18 a 31/01), mas não há dinheiro antes de fevereiro. Sem produção paga, o dado real só entra se a ALERJ hospedar. Se até a S7 não houver hospedagem da ALERJ nem fonte de custeio definida, vale a mesma regra de "Se atrasar": a decisão sobe ao deputado. O portão de 17/01 continua valendo, e o sistema fica pronto para receber dado real quando houver onde hospedar. Quem paga e com qual verba vai ao jurídico, no bloco de custeio.

## Versões rebaixadas

Só o TypeScript volta de versão. O Python 3.14 fica, porque o lockfile resolve e os testes passam nele; o Keycloak sai do stack da Onda 0. A tabela de stack mais abaixo foi corrigida nessas linhas.

| Item | Antes | Agora | Motivo |
| --- | --- | --- | --- |
| TypeScript | 7.0.2 | 5.9.3, fixada | Evita atrito com lint, checagem de tipos e bibliotecas. Só sobe depois do portão, com CI verde. |
| Python | 3.14 | 3.14, mantida | O `uv lock` resolveu e os testes de banco (63) e da API (9) passaram em 3.14 nesta sessão. A 3.15 só depois do portão. |
| Keycloak 26.8.2 e Authlib | no stack | Authlib fica; Keycloak sai | IdP gerenciado via OIDC (veredito acima). O Dex v2.46.1 serve só ao desenvolvimento local. |
| Cliente HTTP dos testes | httpx | httpx2 2.16.0 | O TestClient do Starlette 1.10 exige o httpx2; com o httpx, o aviso de depreciação quebra a suíte. |
| PostgreSQL | 18 | 18, mantida | A migration passou 63 testes na 16.2, única disponível onde construi. Rodar na 18 é o primeiro passo da S1. |
| Imagens do compose | — | por digest | O digest não muda sem aviso; o Trivy roda sobre ele. |

## Cronograma semana a semana

São nove semanas, de 30/11/2026 a 31/01/2027. O portão fica na S7 para sobrar a S9 como folga; produção e dado real só a partir da S8.

As barras marcam a semana de cada entrega; o portão e o go/no-go estão destacados, e a linha tracejada é a posse. A faixa clara cobre as duas semanas de feriado.

### S1 · 30/11–06/12 · Fundação

- Plataforma: monorepo; CI com ruff, mypy, pytest, Semgrep, gitleaks, Trivy e Syft (SBOM); Actions fixadas por SHA; Docker Compose local com Postgres 18 e Dex (IdP só de desenvolvimento).
- Spike do IdP: **feito em 29/11** contra o Zitadel Cloud Free, em vez do Entra ID Free, com usuário sintético e nenhum dado real. Resultado e decisão no ADR 0002.
- Segurança: classificação de dados em 4 níveis; modelo de ameaças STRIDE da plataforma base; ADRs 0001–0004 (modelo GIP, IdP gerenciado, RLS, auditoria).
- Mesa: migrations dos esquemas `core`, `gip`, `mesa`, `atendimento` e `auditoria`; seed sintético.
- Acervo: checkout parcial do ctresb/leis fixado num commit; inventário das bases da ALERJ (URLs, paginação, tempo de resposta, robots.txt).
- Institucional: rascunho do ofício à ALERJ (exportação das bases, regras de hospedagem, dono do código e dos dados); perguntas ao jurídico sobre o art. 73 da Lei 9.504/97.
- **Pronto quando:** CI verde no `main` com todos os scanners; `docker compose up` sobe API, banco e Dex; spike do IdP decidido.

### S2 · 07–13/12 · Identidade e autorização

- Plataforma: IdP gerenciado configurado conforme o ADR 0002 (Zitadel com política de login só por passkey; o BFF exige `amr` com `mfa`); BFF com OIDC (code + PKCE, cliente confidencial); sessão no servidor; cookie `__Host-`.
- Segurança: políticas de RLS e a matriz de autorização escrita como testes (papel × ação × recurso), incluindo IDOR.
- Acervo: loader (YAML, validação, segmentação por artigo) rodando no federal e em 3 UFs piloto.
- Institucional: ofício enviado pelo deputado eleito; pedido de reunião com a TI da ALERJ.
- **Pronto quando:** login OIDC em dev (Dex) e em homologação (Zitadel, por passkey); matriz de autorização 100% verde; 3 UFs carregadas com dispositivos.

### S3 · 14–20/12 · Mesa v0 e auditoria

- Mesa: API de cards, transições de status, motor de SLA com calendário de dias úteis, limite de WIP; telas "por área" e "minha fila".
- Segurança: trilha de auditoria com cadeia de hash; logs estruturados e inventário de logs; criptografia de campo para o contato do cidadão, com chave no Key Vault.
- Acervo: carga completa do escopo da Onda 0 (cerca de 331 mil normas); busca textual em português por dispositivo.
- **Pronto quando:** Kanban usável com dado sintético; a busca devolve o dispositivo com link da fonte; a verificação da cadeia de auditoria passa.

### S4 · 21–27/12 · Staging (meia semana, Natal)

- Plataforma: staging via Terraform, aplicado na Azure só se houver crédito (senão, local com as mesmas imagens) (Container Apps, PostgreSQL 18, Key Vault, Log Analytics, Blob com imutabilidade); deploy por OIDC do GitHub, sem segredo de longa duração; cabeçalhos de segurança.
- Condicional: coletor ALERJ, fetcher em ritmo baixo, com cópia bruta, SHA-256 e detecção de mudança, rodando à noite.
- **Pronto quando:** staging no ar só com dado sintético; se o coletor entrou, ele retoma depois de interrompido sem refazer páginas.

### S5 · 28/12–03/01 · Formulário (meia semana, Ano-novo)

- Formulário: app estático em hostname próprio e serviço `intake` com papel de banco que só faz INSERT na quarentena; ALTCHA, rate limit, limite de tamanho; protocolo com código de consulta.
- Mesa: o worker promove a entrada da quarentena para demanda + card com SLA.
- Condicional: PR ao ctresb/leis com o backfill do RJ (leis anteriores a 2022, LC e EC), se a sexta anterior estiver em dia e a ALERJ aguentar bem o ritmo baixo.
- **Pronto quando:** o formulário em staging cria demanda e card; a consulta por protocolo exige o código.

### S6 · 04–10/01 · GIP e endurecimento

- GIP: cadastro de bandeiras, pautas e iniciativas; filtro D (pauta fora das bandeiras só como exceção justificada); autoavaliação digital.
- Segurança: ZAP (baseline e full scan) e Schemathesis contra staging; correções; primeiro teste de restauração de backup.
- Evals: abrir o dataset das 30 perguntas de regimento com o artigo esperado.
- **Pronto quando:** zero achado alto ou crítico aberto; tempo de restauração medido.

### S7 · 11–17/01 · Portão

- Autoverificação dos 253 itens do ASVS L2, cada um com evidência ou N/A justificado.
- Revisão independente por alguém que não construiu o sistema.
- Simulação de incidente (conta de assessor comprometida) com post-mortem.
- Acervo: 50 leis reescritas como "ideias" para medir o recall@10 da busca textual, linha de base da Onda 1.
- **Pronto quando:** go/no-go assinado e registrado na trilha de auditoria.

### S8 · 18–24/01 · Produção

- Ambiente de produção onde a TI da ALERJ permitir, com restauração testada também lá.
- Cadastro presencial das passkeys da equipe, duas por pessoa. Se o domínio do mandato já existir, migrar para o Google Workspace antes do cadastro, para não revincular todo mundo depois (ADR 0002).
- Carga das bandeiras e pautas reais, a partir do seu diagnóstico.
- Autoavaliação GIP com a equipe (2 pessoas ou mais) no planejamento de janeiro.
- **Pronto quando:** equipe logada em produção; primeiras pautas reais na Mesa.

### S9 · 25–31/01 · Folga e soft launch

- Mesa em uso interno real; runbooks de incidente, restauração e saída de pessoa; manual de 1 página.
- Formulário pronto para entrar na saudação do WhatsApp Business no dia 1.
- **Pronto quando:** runbooks testados; primeiros números de SLA aparecendo.

### Se atrasar

O portão não comprime. Corta-se nesta ordem: (1) autoavaliação digital, feita em papel na primeira rodada; (2) visão calendário; (3) coletor de proposições, que passa para o início da Onda 1 (as leis do RJ seguem via ctresb); (4) formulário público, que entra na primeira semana de fevereiro. Plataforma, portão e Mesa não saem. O PR de backfill do RJ e o coletor de proposições são condicionais: congelam na primeira sexta fora do prazo e nunca atrasam o go-live da Mesa.

Se a TI da ALERJ não responder sobre hospedagem até a S7, a decisão sobe ao deputado: adiar o dado real ou ir para nuvem externa com aval formal. Não é decisão para tomar sozinho.

## Modelo de dados da Mesa de demandas

Toda tarefa aponta para uma iniciativa, uma demanda de cidadão ou uma rotina, e daí herda a bandeira. Assim o cockpit GIP da Onda 3 sai dos mesmos dados, sem redigitar nada.

Nota de 28/11: o SQL desta seção é ilustrativo. A fonte de verdade é a migration testada `db/migrations/sql/0001_base.sql` (63 testes, rodados na PostgreSQL 16.2; a 18 é o primeiro passo da S1). Três regras valem sobre o que está escrito abaixo: ninguém escreve direto em `auditoria.evento`, só `auditoria.registrar()` grava; o contato do cidadão só é lido por `atendimento.ver_contato()`, que deixa rastro; e as tabelas sensíveis usam `FORCE ROW LEVEL SECURITY`.

Pauta sem bandeira só entra como exceção aprovada. A demanda do cidadão ganha pauta depois da triagem e vira card; tudo passa pela trilha de auditoria.

### Esquemas

| Esquema | O que guarda | Classificação |
| --- | --- | --- |
| `core` | usuários, áreas, papéis, calendário de dias úteis | Interno |
| `gip` | ciclos, bandeiras, pautas, iniciativas, fontes, atores institucionais, registros de preditor, autoavaliação | Interno |
| `mesa` | tipos de demanda, políticas de SLA, tarefas (cards), eventos, comentários, compartilhamentos | Interno |
| `atendimento` | quarentena do formulário, demandas, contatos (cifrados) | Restrito |
| `auditoria` | eventos com cadeia de hash | Restrito |
| `mobilizacao` | reservado para o CRM territorial da Onda 1; nasce vazio, com papéis e RLS próprios | Restrito |
| banco `acervo` | normas, dispositivos, cargas, coleta da ALERJ | Público |

### Entidades

| Entidade | Campos-chave | Regras |
| --- | --- | --- |
| `gip.ciclo` | ano, semestre, início, fim | Planejamento e avaliação (fluxos B e C) acontecem por ciclo. |
| `gip.bandeira` | ciclo, nome, descrição, ordem, ativa | Alerta quando houver mais de 3 ativas (preditor 1). O sistema registra o seu diagnóstico; não sugere bandeira. |
| `gip.pauta` | bandeira (opcional), objeto, janela, status, motivo da exceção, quem aprovou | `CHECK`: tem bandeira, ou tem motivo de exceção e aprovação da chefia (fluxo D). Nunca chamar bandeira de pauta. |
| `gip.iniciativa` | pauta, perfil (legislar, fiscalizar, articular), preditores (1–5), eixo, instrumento, diagnóstico, janela, status, pautou debate, com articulação, resultado | Pauta obrigatória. Eixo, instrumento e diagnóstico vêm de listas fechadas da caixa de ferramentas. |
| `gip.fonte` | tipo (proposição, ato de diário, indicador, norma, notícia), URL, título, capturado em, SHA-256 | Liga N:N com iniciativa. Sem fonte não há citação. |
| `gip.ator` | nome, tipo (parlamentar, secretaria, prefeitura, entidade, imprensa) | Versão mínima até o CRM da Onda 2. Só atores institucionais. |
| `gip.registro_preditor` | preditor (3 ou 4), descrição, data, evidência | Partido e cargos de liderança: registro manual, como já decidido. |
| `gip.autoavaliacao` e `_resposta` | ciclo, data, participantes, item (1–15), bloco (1–3), nota (1–5) | Exige 2 participantes ou mais. Leitura por bloco: 5–10 fraco, 11–15 pontual, 16–20 consistente, 21–25 coração do mandato. |
| `mesa.area` e `core.membro_area` | área; usuário, área, papel na área | Uma pessoa pode estar em mais de uma área. |
| `mesa.tipo_demanda` | área, nome, política de SLA, checklist de pronto | O checklist é a definição de "pronto" daquele tipo. |
| `mesa.tarefa` (card) | título, área, responsável, tipo, origem, iniciativa, demanda, rotina, status, prioridade, tamanho, prazo interno, prazo externo + base legal, SLA, confidencialidade, finalidade, versão | `CHECK`: iniciativa, demanda ou rotina. Prazo externo só com citação e link da base legal. `finalidade = 'institucional'`. Versão para lock otimista. |
| `mesa.evento_tarefa` | tarefa, de, para, quem, quando, motivo | Base do relógio de SLA e das métricas. Nunca editado. |
| `atendimento.entrada` | payload validado, recebida em, hash do IP, status | Quarentena. O serviço público só tem INSERT aqui. |
| `atendimento.demanda` | protocolo, hash do código de consulta, canal, município (IBGE), bairro, tema, relato, pauta, status público | O status público é o único campo que o cidadão consulta. |
| `atendimento.contato` | nome, telefone e e-mail cifrados; índice cego (HMAC) de telefone e e-mail | Lê só quem é do atendimento ou da chefia. Toda leitura vira evento de auditoria. |

Os textos das 15 afirmações da autoavaliação vêm do material da GIP. Não os reproduzi aqui, para não inventar redação: entram como seed a partir da metodologia.

### Status do card

1. Backlog
2. A fazer
3. Em andamento (conta no limite de WIP)
4. Aguardando terceiro (pausa o SLA)
5. Em revisão (obrigatório para tudo que sai do gabinete: nada sai sem aprovação humana)
6. Concluído (exige o checklist de pronto do tipo) ou Cancelado (exige motivo)

### Áreas, tipos de card e SLA

Os SLAs abaixo são valores iniciais internos, para calibrar depois de 4 semanas de uso. Contam dias úteis pelo `core.calendario`. Prazo externo é outra coisa: vem da lei ou do Regimento e só entra com citação.

| Área | Tipos de card (exemplos) | SLA interno inicial (proposta) | Prazo externo |
| --- | --- | --- | --- |
| Atendimento | demanda de cidadão | protocolo na hora; 1º contato humano em 2 d.u.; encaminhamento em 10 d.u. | — |
| Legislativo | minuta, emenda, relatoria, acompanhamento de tramitação | 1ª ação em 3 d.u. | prazos regimentais, só com artigo citado |
| Fiscalização | pedido de informação, análise de ato | minuta em 5 d.u. | Sem prazo fixado no sistema: o art. 101 da CE-RJ perdeu a expressão "A qualquer Deputado" (ADI 4.700); instrumento e prazo a confirmar com o jurídico |
| Comunicação | peça de conteúdo, resposta à imprensa | imprensa no mesmo dia útil | — |
| Articulação e agenda | reunião, articulação com ator | confirmação em 2 d.u. | — |
| Mobilização | evento, ação territorial | definido no card | — |
| Administrativo | rotina | 5 d.u. | prazos administrativos da Casa, com fonte |
| Chefia | decisão, aprovação de exceção | 2 d.u. | — |

- Alerta ao responsável aos 80% do SLA; aos 100%, alerta ao coordenador e à chefia.
- Limite de WIP inicial: 3 cards "em andamento" por pessoa. Passar disso exige o coordenador, e fica registrado.
- Cards da mobilização não carregam dado pessoal de lideranças; isso fica no CRM territorial, em esquema separado.

### Permissões

| Ação | Deputado | Chefia | Coordenador | Assessor | Estagiário | Auditor | Admin de identidade |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Ver cards da própria área | todas | todas | sim | sim | sim | não | não |
| Ver cards de outras áreas | sim | sim | só compartilhados | só compartilhados | não | não | não |
| Criar e mover cards | na área chefia | sim | área | área | área, sem concluir | não | não |
| Ver contato do cidadão | com motivo | com motivo | atendimento; nas outras, mascarado | atendimento; nas outras, mascarado | mascarado | não | não |
| Exportar dados | não | com 2ª aprovação e marca d'água | não | não | não | não | não |
| Bandeira e pauta | aprova | cria e edita | propõe | propõe | não | não | não |
| Pauta fora das bandeiras | aprova | aprova | pede | pede | não | não | não |
| Iniciativa | lê | sim | área | propõe | não | não | não |
| Ler trilha de auditoria | sim | sim | não | não | não | sim | não |
| Conceder papéis | não | aprova | não | não | não | não | executa, sem ver dados |

Ponto cego: você é chefia e quem constrói o sistema. Mitigação: conta diária só com papel de chefia; conta de administração separada, com passkey em chave física guardada; acesso ao banco de produção só por janela temporária registrada; resumo semanal das ações administrativas para o deputado.

### Row-level security

O BFF valida a sessão e grava só o ID do usuário na transação; áreas e papéis o banco calcula. O papel `app_api` não é dono das tabelas e não tem `BYPASSRLS`.

```sql
-- Em cada transação da API (vale só dentro dela):
-- SELECT set_config('app.usuario_id', :uid, true);

CREATE FUNCTION app.usuario_atual() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.usuario_id', true), '')::uuid $$;

CREATE FUNCTION app.minhas_areas() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = core, pg_temp
  AS $$ SELECT coalesce(array_agg(area_id), '{}') FROM core.membro_area
        WHERE usuario_id = app.usuario_atual() AND ativo $$;

CREATE FUNCTION app.tem_papel(p text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = core, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM core.papel_global
        WHERE usuario_id = app.usuario_atual() AND papel = p AND ativo) $$;

ALTER TABLE mesa.tarefa ENABLE ROW LEVEL SECURITY;
ALTER TABLE mesa.tarefa FORCE ROW LEVEL SECURITY;

CREATE POLICY tarefa_ler ON mesa.tarefa FOR SELECT TO app_api USING (
  app.tem_papel('chefia') OR app.tem_papel('deputado')
  OR area_id = ANY (app.minhas_areas())
  OR responsavel_id = app.usuario_atual()
  OR EXISTS (SELECT 1 FROM mesa.compartilhamento c
             WHERE c.tarefa_id = tarefa.id
               AND c.area_id = ANY (app.minhas_areas()))
);

CREATE POLICY tarefa_escrever ON mesa.tarefa FOR UPDATE TO app_api
  USING (app.tem_papel('chefia') OR area_id = ANY (app.minhas_areas()))
  WITH CHECK (app.tem_papel('chefia') OR area_id = ANY (app.minhas_areas()));
```

Regras de negócio finas (estagiário não conclui, exportação com 2ª aprovação) ficam na camada de serviço. `INSERT` segue o mesmo padrão, com `WITH CHECK`; `DELETE` não é concedido ao `app_api`, porque cancelar é um status. A RLS é a rede de segurança contra IDOR, não o único controle.

### Trilha de auditoria

```sql
CREATE TABLE auditoria.evento (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ocorrido_em   timestamptz NOT NULL DEFAULT clock_timestamp(),
  ator_id       uuid,
  ator_tipo     text NOT NULL CHECK (ator_tipo IN ('usuario', 'servico', 'sistema')),
  acao          text NOT NULL,   -- ex.: tarefa.mover, contato.ver, papel.conceder
  recurso       text NOT NULL,
  recurso_id    text,
  detalhe       jsonb NOT NULL DEFAULT '{}',  -- nunca dado pessoal em claro
  request_id    uuid,
  hash_anterior bytea NOT NULL,
  hash          bytea NOT NULL
);
REVOKE ALL ON auditoria.evento FROM PUBLIC;
GRANT INSERT ON auditoria.evento TO app_api, app_worker, app_intake;
GRANT SELECT ON auditoria.evento TO app_auditor;
```

- Um gatilho `BEFORE INSERT` trava a linha única de `auditoria.cabeca`, calcula `hash = sha256(hash_anterior || linha canônica)` e avança a cabeça. Outro gatilho recusa `UPDATE` e `DELETE`.
- Um job diário grava o hash da cabeça no Blob com imutabilidade e manda os eventos ao Log Analytics. Se alguém reescrever o banco, a cadeia não fecha.
- Vira evento: login, falha de login, falha de autorização, leitura de contato, exportação, concessão de papel, mudança de status, exceção de bandeira.

### Separação institucional × eleitoral

Todas as tabelas do gabinete têm `finalidade` travada em `'institucional'`. Não existe rota de exportação de contatos. A mobilização terá esquema e papéis próprios. Isso dá a trilha que a decisão 16 pede; o enquadramento jurídico continua com o jurídico.

### O que o cockpit já consegue calcular

- Esforço por bandeira: soma do tamanho (P=1, M=3, G=8) dos cards concluídos, por bandeira herdada, contra a meta de cerca de 70% nas 3 bandeiras.
- Dispersão: pautas aprovadas como exceção, com motivo.
- Preditor 2: iniciativas marcadas como "pautou debate". Preditor 5: iniciativas "com articulação". Preditores 3 e 4: registros manuais.
- Decidido em 28/11: o sistema guarda as duas contas, e a visão principal exclui rotinas administrativas do denominador dos 70%.

## Portão de segurança (OWASP ASVS 5.0.0, nível 2)

O portão passa quando os 253 requisitos de L1 e L2 estão atendidos com evidência ou marcados N/A com justificativa, e quando os oito critérios abaixo estão fechados. Antes disso, nenhum dado de cidadão ou do gabinete entra em nenhum ambiente.

### Critérios de passagem

- [ ] Todos os requisitos L1 e L2 aplicáveis marcados "atende", com link para a evidência (teste, configuração versionada ou captura); cada N/A com uma linha de justificativa.
- [ ] Zero achado crítico ou alto aberto no Semgrep, Trivy, gitleaks, ZAP (full scan em staging) e Schemathesis.
- [ ] Matriz de autorização 100% verde, com teste de IDOR em todo endpoint que recebe ID de recurso.
- [ ] Modelo de ameaças STRIDE atualizado para plataforma, Mesa e formulário.
- [ ] Restauração de backup testada, com tempo e perda de dados medidos.
- [ ] Simulação de incidente (sessão roubada de assessor) com post-mortem escrito.
- [ ] Revisão independente do checklist por alguém que não construiu o sistema (TI da ALERJ ou profissional de segurança).
- [ ] Go/no-go registrado na trilha de auditoria.

A lista completa sai do CSV oficial da OWASP para `docs/seguranca/asvs-5.0.0-l2.csv`, com colunas de aplicabilidade, controle, evidência e status. A tabela abaixo é o mapa: o que cada capítulo exige deste sistema e os IDs que mais pesam.

### Mapa por capítulo

| Capítulo | L1+L2 | Como atendemos (IDs principais) | N/A no v0 |
| --- | --: | --- | --- |
| V1 Encoding e sanitização | 27 | SQL só parametrizado via SQLAlchemy (1.2.4); React escapa por padrão e `dangerouslySetInnerHTML` é bloqueado por regra do Semgrep (1.2.1, 3.2.2); nada de `eval` (1.3.2); Markdown do acervo renderizado com sanitização (1.3.5); coletor só acessa hosts de uma allowlist (1.3.6) | LDAP, XPath, LaTeX, JNDI, memcache (1.2.6–1.2.8, 1.3.8–1.3.9) |
| V2 Validação e lógica de negócio | 11 | Schemas Pydantic estritos no servidor (2.2.1–2.2.2); transições de status validadas (2.3.1); limites por usuário documentados e aplicados (2.1.3, 2.3.2); transações (2.3.3); ALTCHA, rate limit e limite de tamanho no formulário (2.4.1) | travamento de recurso limitado (2.3.4) |
| V3 Frontend | 19 | Cookies `__Host-`, `Secure`, `HttpOnly`, `SameSite` (3.3.1–3.3.4); HSTS (3.4.1); CORS fixo (3.4.2); CSP com `frame-ancestors 'none'` (3.4.3, 3.4.6); `nosniff` e Referrer-Policy (3.4.4–3.4.5); Mesa e formulário em hostnames separados (3.5.4) | `postMessage` (3.5.5), se não for usado |
| V4 API | 10 | `Content-Type` correto em toda resposta (4.1.1); API sem redirecionar HTTP para HTTPS (4.1.2); cabeçalhos de proxy só de fonte confiável (4.1.3) | GraphQL (4.3), WebSocket (4.4) |
| V5 Arquivos | 9 | Só o anexo de card e a foto de perfil aceitam arquivo (ADR 0006 e ADR 0007; a foto reaproveita o mesmo pipeline, com teto de 2 MiB e saída em WebP 256 x 256): tipos, extensões e tamanho documentados (5.1.1) e conferidos no servidor e no banco (5.2.1); tipo pelo conteúdo, não pela extensão (5.2.2); cota de 20 anexos por card e 60 envios por pessoa por hora (5.2.4, nível 3, adotado além do exigido); imagem acima de 40 megapixels recusada no cabeçalho, antes de decodificar (5.2.6, nível 3, idem); arquivo fora do banco, em container privado, nunca servido como código (5.3.1); caminho do objeto gerado internamente, nome nunca no caminho (5.3.2); nome do arquivo sanitizado e `Content-Disposition` com `filename*` (5.4.1–5.4.2); ClamAV obrigatório em staging e produção, com falha fechada (5.4.3) | arquivo compactado (5.2.3, 5.2.5, 5.3.3), porque nenhum formato compactado é aceito; upload no formulário público e em demanda de cidadão |
| V6 Autenticação | 35 | Só passkeys no IdP (política de login do Zitadel, ADR 0002), com verificação de usuário (6.3.3); sem contas padrão (6.3.2); caminhos de autenticação documentados, sem caminho oculto (6.1.3, 6.3.4); anti força bruta (6.3.1); recuperação de passkey perdida com prova de identidade presencial, sem pular o MFA (6.4.3–6.4.4); assinatura das asserções do IdP sempre validada (6.8.2); força de autenticação conferida via `amr` com `mfa` (6.8.4; o Zitadel não emite `acr`, e no Google Workspace a garantia passa a ser a política do Workspace) | senhas (6.2), se nenhum usuário tiver senha; OTP e SMS (6.5, 6.6); SAML (6.8.3) |
| V7 Sessão | 18 | Sessão no servidor com token de referência aleatório (7.2.1–7.2.3); sessão nova a cada login (7.2.4); inatividade e vida máxima documentadas, proposta inicial de 30 min e 12 h (7.1.1, 7.3.1–7.3.2); logout invalida no servidor (7.4.1); desativar usuário encerra todas as sessões (7.4.2); admin encerra sessões (7.4.5); reautenticação para mudar fator (7.5.1); logout coerente entre app e IdP (7.6.1) | — |
| V8 Autorização | 7 | Matriz de permissões documentada, inclusive por campo (8.1.1–8.1.2); função e dado restritos (8.2.1–8.2.2) via serviço + RLS; contato mascarado por campo (8.2.3); decisão sempre no servidor (8.3.1) | multi-tenant (8.4.1) |
| V9 Tokens autocontidos | 7 | O BFF valida o ID token do IdP: assinatura, algoritmos permitidos, chave do emissor pré-configurado, validade, tipo e audiência (9.1.1–9.2.3). Nenhum JWT chega ao navegador | — |
| V10 OAuth e OIDC | 29 | Tokens nunca no navegador (10.1.1); code + PKCE + `state` + `nonce` (10.2.1, 10.4.6, 10.5.1); cliente confidencial autenticado (10.4.10); redirect URIs exatas (10.4.1); código de uso único e curto (10.4.2–10.4.3); só os grants necessários, sem implicit nem password (10.4.4); refresh com expiração absoluta e revogável (10.4.8–10.4.9); escopos mínimos (10.4.11); `sub` como identidade (10.5.2); `aud` conferido (10.5.4); consentimento configurado e decisão documentada (10.7) | mix-up entre servidores (10.2.2), com um único IdP |
| V11 Criptografia | 14 | Política de chaves e inventário criptográfico (11.1.1–11.1.2); biblioteca `cryptography` e Key Vault (11.2.1); AES-256-GCM para campos (11.3.2–11.3.3); HMAC-SHA-256 no índice cego (11.4.1); `secrets` para todo valor imprevisível (11.5.1); argon2id se existir alguma senha (11.4.2) | — |
| V12 Comunicação | 9 | TLS 1.2+ com 1.3 preferido, fora e dentro (12.1.1, 12.2.1, 12.3.1, 12.3.3); Postgres com `sslmode=verify-full` (12.3.2) | mTLS (12.1.3) |
| V13 Configuração | 13 | Inventário de comunicações (13.1.1); identidades gerenciadas entre serviços (13.2.1–13.2.2); sem credencial padrão (13.2.3); allowlist de saída (13.2.4–13.2.5); segredos só no Key Vault, com mínimo privilégio (13.3.1–13.3.2); sem `.git`, debug, listagem, TRACE nem `/docs` do FastAPI em produção (13.4.1–13.4.5) | — |
| V14 Proteção de dados | 9 | Classificação em 4 níveis com requisitos por nível (14.1.1–14.1.2); nada sensível em URL, por isso a consulta de protocolo é POST (14.2.1); sem rastreador de terceiros (14.2.3); `Cache-Control: no-store` (14.3.2); nada sensível em `localStorage` (14.3.3); `Clear-Site-Data` no logout (14.3.1) | — |
| V15 Código e arquitetura | 13 | Prazos de correção de dependência vulnerável documentados (15.1.1); SBOM CycloneDX via Syft a cada build (15.1.2); Actions e imagens fixadas por SHA; schemas de entrada explícitos contra mass assignment (15.3.3); resposta só com os campos necessários (15.3.1); IP real só de cabeçalho confiável (15.3.4); chamadas externas sem seguir redirect (15.3.2) | — |
| V16 Logs e erros | 16 | Inventário de logs (16.1.1); quem, quando, onde e o quê, em UTC (16.2.1–16.2.2); login e falha de autorização logados (16.3.1–16.3.2); proteção contra log injection (16.4.1); logs imutáveis e enviados a sistema separado (16.4.2–16.4.3); erro genérico ao usuário (16.5.1); falha fecha, não abre (16.5.3) | — |
| V17 WebRTC | 7 | — | capítulo inteiro |

### Além do ASVS

- Prazos de correção propostos (15.1.1): crítica em 72 h, alta em 7 dias, média em 30 dias.
- Trivy sempre em versão posterior ao incidente de março/2026 e verificado por checksum; nunca v0.69.4, nem as imagens 0.69.5 e 0.69.6.
- Sem LLM no v0, então o OWASP Top 10 para LLMs entra no portão da Onda 1, junto com a triagem por IA.

## Plano de carga do acervo normativo

A carga lê o ctresb/leis em checkout parcial, fixado num commit, e grava cerca de 331 mil normas, segmentadas por dispositivo, num banco público separado do banco do gabinete. O RJ entra parcial (leis ordinárias de 2022 a 2026 e a Constituição); o resto vem do backfill que vamos contribuir ao próprio ctresb.

### Escopo da Onda 0

Contagem de arquivos `.md` no índice do commit `c9f21b4` (02/11/2026), fora das pastas internas que começam com `_`. O loader reconta na S2.

| Camada | Pastas do ctresb | Arquivos | Onda 0 |
| --- | --- | --: | --- |
| Federal | leis ordinárias, leis complementares, emendas constitucionais, decretos-lei, leis delegadas + `constituicao.md` | 29.585 | sim |
| Estados e DF | leis ordinárias, leis complementares, emendas constitucionais, decretos-lei, leis promulgadas, leis delegadas, constituições | 301.587 (inclui 26 constituições) | sim |
| RJ (dentro de Estados) | Constituição + leis ordinárias de 2022 a 2026 | 1.335 | sim |
| Infralegal | decretos (301.378 estaduais, 109.616 federais), resoluções, portarias, MPs, reguladores | 837.194 | Onda 1 em diante |
| Municipal | no RJ, 2.841 normas de 16 municípios | 38.760 | depois |
| Jurisprudência | STF (7.490), STJ, TST, TNU, TRFs | 11.700 | Onda 1, para "lei parecida já caiu no STF?" |

Uma amostra de 54 leis do AC (2020) ocupa 500 KB, cerca de 9 KB por arquivo. Isso põe o escopo na ordem de 3 GB de Markdown; o número real sai da S2.

### Download

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/ctresb/leis fonte-ctresb
cd fonte-ctresb
git sparse-checkout set --no-cone \
  '/constituicao.md' \
  '/federal/leis-ordinarias/' '/federal/leis-complementares/' \
  '/federal/emendas-constitucionais/' '/federal/decretos-lei/' '/federal/leis-delegadas/' \
  '/estaduais/*/constituicao/' '/estaduais/*/leis-ordinarias/' \
  '/estaduais/*/leis-complementares/' '/estaduais/*/emendas-constitucionais/' \
  '/estaduais/*/decretos-lei/' '/estaduais/*/leis-promulgadas/' '/estaduais/*/leis-delegadas/'
git rev-parse HEAD   # gravado em acervo.carga.repo_commit
```

Nunca clonar o repositório inteiro: são cerca de 1,49 milhão de arquivos, e o próprio mantenedor relata 133,8 GB na pasta local (com os originais).

### Pipeline

1. **Ler:** separar o cabeçalho YAML (`yaml.safe_load`) do corpo.
2. **Validar:** modelo Pydantic com os campos que o ctresb garante em todo arquivo (`titulo`, `tipo`, `numero`, `data`, `versao_texto`, `fonte`, `baixado_em`); o resto opcional. Falha vai para `acervo.rejeitado` com o motivo.
3. **Chave:** `urn` quando existe; senão, esfera + UF + tipo + número + data. Duplicata vira relatório, nunca sobrescreve.
4. **Segmentar:** dispositivos por regex de artigo, parágrafo, inciso e alínea, tolerando negrito (`**Art. 1º**`) e HTML (as leis do RJ trazem tabelas HTML). Norma sem "Art." vira um dispositivo único marcado `sem_segmentacao`.
5. **Indexar:** `tsvector` em português com `unaccent`, por dispositivo (GIN); trigram na ementa; filtros por UF, tipo, ano e situação. Embeddings só na Onda 1, depois de escolher o modelo e medir os tokens.
6. **Registrar:** `acervo.carga` com commit, arquivos lidos, aceitos, rejeitados e duração.
7. **Atualizar:** toda semana, `git fetch --depth 1` e `git diff --name-status <commit antigo> <novo>` nas mesmas pastas; upsert do que mudou, baixa lógica do que saiu.

```sql
CREATE TEXT SEARCH CONFIGURATION pt_unaccent (COPY = portuguese);
ALTER TEXT SEARCH CONFIGURATION pt_unaccent
  ALTER MAPPING FOR hword, hword_part, word WITH unaccent, portuguese_stem;

CREATE TABLE acervo.carga (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repo_commit  text NOT NULL,
  iniciada_em  timestamptz NOT NULL DEFAULT now(),
  lidos int, aceitos int, rejeitados int
);

CREATE TABLE acervo.norma (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  esfera        text NOT NULL CHECK (esfera IN ('federal', 'estadual')),
  uf            char(2),
  tipo          text NOT NULL,
  numero        text,
  data          date,
  titulo        text NOT NULL,
  ementa        text,
  situacao      text,
  revogada      boolean,
  versao_texto  text NOT NULL,
  urn           text UNIQUE,
  fonte_url     text NOT NULL,
  caminho_repo  text NOT NULL UNIQUE,
  sha256        bytea NOT NULL,
  baixado_em    date NOT NULL,
  carga_id      bigint NOT NULL REFERENCES acervo.carga
);

CREATE TABLE acervo.dispositivo (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  norma_id  uuid NOT NULL REFERENCES acervo.norma ON DELETE CASCADE,
  ordem     int  NOT NULL,
  rotulo    text NOT NULL,   -- "Art. 5º", "§ 1º", "III", "a"
  caminho   text NOT NULL,   -- "art. 5, § 1, III"
  texto     text NOT NULL,
  tsv       tsvector GENERATED ALWAYS AS (to_tsvector('pt_unaccent', texto)) STORED
);
CREATE INDEX ON acervo.dispositivo USING gin (tsv);

-- "Já existe?" v0: busca textual, sem embeddings
SELECT n.titulo, n.uf, d.rotulo, n.fonte_url, ts_rank_cd(d.tsv, q) AS rank
FROM acervo.dispositivo d
JOIN acervo.norma n ON n.id = d.norma_id,
     websearch_to_tsquery('pt_unaccent', :ideia) q
WHERE d.tsv @@ q AND (:uf IS NULL OR n.uf = :uf)
ORDER BY rank DESC
LIMIT 10;
```

### Checagens de qualidade

- Contagem por UF e tipo igual à do índice do repo no mesmo commit.
- Taxa de segmentação por UF (normas com ao menos um artigo). UF fora do padrão vai para investigação.
- 50 normas conferidas à mão contra a fonte oficial do cabeçalho.
- Rejeitados e duplicatas em relatório versionado.
- Na interface, o mesmo aviso do ctresb: texto informativo, não substitui o Diário Oficial. Toda citação leva o link da fonte oficial.

### Coleta da ALERJ

São duas trilhas. As leis do RJ entram contribuindo ao ctresb; proposições e Regimento ficam num coletor próprio, também público.

**Trilha A, leis do RJ, via ctresb.** O `scripts/estados/rj.py` já cobre leis ordinárias, complementares e emendas pelo wrapper `www3.alerj.rj.gov.br/lotus_notes/default.asp` (ids 53, 52 e 51), com cache bruto e parada em 401, 403 ou 429. Nossa parte: abrir uma issue para combinar com o mantenedor, rodar o backfill anterior a 2022 e as LC e EC em ritmo baixo, e mandar o PR, que também corrige a pendência desatualizada do README.

**Trilha B, coletor próprio.** Inventário da S1:

| Base | Endereço conhecido | Uso |
| --- | --- | --- |
| Legislação (LO, LC, EC) | `www3.alerj.rj.gov.br/lotus_notes/default.asp?id=53`, `52`, `51` | Trilha A |
| Constituição do RJ | `default.asp?id=73` | já no ctresb |
| Regimento Interno | `default.asp?id=74` | assistente do regimento (Onda 1) |
| Proposições 2023–2027 | `alerjln1.alerj.rj.gov.br/scpro2327.nsf` | radar legislativo (Onda 1) e mapa de poder |
| Proposições 2027–2031 | desconhecido | confirmar em fevereiro, sem chutar o nome da base |
| Tramitação, comissões, ordem do dia | a inventariar | radar legislativo |

Regras do coletor:

- Uma requisição por vez, no máximo uma a cada 3 segundos, em janela noturna (proposta; o servidor da Casa já mostrou lentidão).
- Para tudo em 401, 403 ou 429 e só retoma depois de checagem humana. Bloqueio não se contorna.
- User-Agent identificado, com e-mail de contato do gabinete; respeita o robots.txt.
- Retomável por checkpoint de página; cópia bruta `.html.gz` com SHA-256 para provar a origem.
- Detecção de mudança: hash do conteúdo normalizado (sem contadores, datas de renderização e IDs de sessão). Hash novo vira nova versão, com o diff guardado.
- Tabelas: `coleta.fonte`, `coleta.documento` (URL canônica, UNID do Notes), `coleta.versao` (SHA-256, caminho bruto, status HTTP, latência, capturado em) e `coleta.execucao`.
- Medir p50 e p95 de resposta por base. Esses números vão para o ofício: a exportação poupa o servidor da Casa.

### Ofício à ALERJ

- Bases: leis, proposições, tramitação e Regimento consolidado.
- Formato: qualquer exportação estruturada (CSV, JSON, XML) ou acesso de leitura, com periodicidade combinada.
- TI: o que pode ficar em nuvem externa, quem é dono do código e dos dados, se existe provedor de identidade institucional.
- Um contato técnico do lado da Casa.

A camada federal de projetos de lei (API v2 da Câmara, LexML) entra no "Já existe?" v1, na Onda 1.

## Stack e repositório

Python com FastAPI atrás de um BFF, Postgres 18 com RLS, IdP gerenciado com passkeys (Zitadel Cloud Free agora, Google Workspace depois; ADR 0002), e React no front, tudo em containers no Azure. São dois repositórios: o monorepo privado do gabinete e um repositório público para o acervo e o coletor, que também alimenta o ctresb/leis.

### Stack com versões conferidas em 27/11/2026

| Camada | Escolha | Versão | Por quê |
| --- | --- | --- | --- |
| Backend | Python | 3.14 (a 3.15.2 já saiu) | Subir para 3.15 quando todas as dependências tiverem wheel. |
| Ferramentas Python | uv, ruff, mypy | 0.13.10, 0.17.6, 2.4.1 | Um lockfile, um linter, tipagem no CI. |
| API e BFF | FastAPI, Starlette, Pydantic, pydantic-settings, Uvicorn | 0.165.0, 1.10.0, 2.14.4, 2.16.3, 0.54.0 | Backend que as vagas pedem; o OpenAPI gera o cliente do front. |
| Banco | PostgreSQL com pg\_trgm e unaccent | 18 (Azure: 18.6) | RLS, busca textual e, na Onda 1, vetores no mesmo banco. |
| Vetores (Onda 1) | pgvector | 0.8.7 | Fica pronto, sem uso na Onda 0. |
| ORM e migrations | SQLAlchemy, Alembic, psycopg | 2.1.9, 1.20.1, 3.3.9 |  |
| Fila de jobs | Procrastinate | 3.12.0 | Fila no próprio Postgres, sem Redis. Temporal fica para a Onda 2. |
| Identidade | IdP gerenciado (Zitadel Cloud Free, depois Google Workspace; ADR 0002) + Authlib no BFF | Dex 2.46.1 em dev, 1.9.10 | Sem operar IdP próprio. A interface é OIDC padrão, então trocar de IdP (inclusive para o SSO da ALERJ) é configuração. Plano B: Keycloak. |
| Criptografia | cryptography + Key Vault | 50.0.2 | AES-GCM de campo com envelope de chave. |
| Logs e traces | structlog, OpenTelemetry SDK | 26.1.0, 1.45.2 | JSON estruturado, enviado ao Log Analytics. |
| Gateway de LLM | módulo próprio `llm_gateway` | — | Só a interface na Onda 0. LangGraph 1.2.24, langchain-core 1.8.5 e o SDK do Langfuse 5.2.0 entram na Onda 1. |
| Frontend | React, Vite, TypeScript, TanStack Router e Query, Tailwind | 19.3.1, 8.4.0, 5.9.3, 1.170.46 e 5.108.4, 4.3.5 | SPA servida pelo BFF no mesmo hostname. TypeScript fixado em 5.9.3 até o portão. |
| Cliente da API | openapi-typescript, openapi-fetch, zod | 7.13.0, 0.17.0, 4.6.7 | Tipos gerados do OpenAPI; nada escrito à mão. |
| Anti-bot do formulário | ALTCHA | 3.7.0 | Prova de trabalho auto-hospedada; nenhum dado vai a terceiro. |
| JS | Node.js, pnpm | 26 LTS (26.13.1), 12.23.0 | Só no build. |
| Testes | pytest, Hypothesis, Schemathesis, Vitest, Playwright | 9.2.0, 6.170.23, 4.34.4, 5.1.2, 1.65.1 |  |
| Segurança no CI | Semgrep, gitleaks, Trivy, Syft, ZAP | 1.187.0, 8.30.1, 0.76.2, 1.57.2, 2.17.1 |  |
| Infra | Azure Container Apps, Azure Database for PostgreSQL flexible server, Key Vault, Log Analytics, Blob com imutabilidade | — | Cobre a lacuna de Azure das vagas; containers permitem migrar para a ALERJ. |
| IaC | Terraform | 1.17.2 | Serve também à AWS. OpenTofu 1.13.10 é a alternativa de licença aberta. |

Fontes das versões: PyPI, npm e tags dos repositórios no GitHub, consultados em 27/11/2026.

### Monorepo privado `gabinete`

```text
gabinete/
├── apps/
│   ├── api/                    FastAPI: BFF + API interna
│   │   ├── src/gabinete_api/
│   │   │   ├── auth/           OIDC, sessão, CSRF
│   │   │   ├── core/           config, banco, set_config da RLS, erros
│   │   │   ├── gip/            bandeiras, pautas, iniciativas, autoavaliação
│   │   │   ├── mesa/           cards, SLA, WIP
│   │   │   ├── atendimento/    demandas, contatos cifrados
│   │   │   └── auditoria/
│   │   └── tests/
│   │       ├── authz/          matriz papel × ação × recurso, com IDOR
│   │       ├── unit/
│   │       └── integration/    Postgres real em container
│   ├── worker/                 Procrastinate: SLA, quarentena, âncora da auditoria
│   ├── intake/                 serviço público do formulário (hostname próprio, só INSERT)
│   ├── web/                    React: Mesa, GIP, autoavaliação
│   └── form/                   formulário público (estático)
├── packages/
│   ├── py/dominio/             tipos e regras compartilhadas
│   ├── py/seguranca/           cifra de campo, índice cego, helpers de RLS
│   ├── py/llm_gateway/         interface única para LLM (stub na Onda 0)
│   └── ts/api-client/          gerado do OpenAPI
├── db/
│   ├── migrations/             Alembic
│   ├── tests/                  testes de banco: RLS, auditoria, atendimento, GIP
│   └── seeds/                  só dados sintéticos
├── infra/
│   ├── compose.yaml            dev local: Postgres 18 + Dex (IdP só de dev)
│   ├── dex/                    config do IdP de desenvolvimento
│   └── terraform/              envs/{staging,prod}, modules/
├── docs/
│   ├── adr/
│   ├── seguranca/              ameaças, asvs-5.0.0-l2.csv, inventários, política de chaves
│   ├── dados/                  classificação, dicionário
│   └── runbooks/               incidente, restauração, saída de pessoa
├── evals/                      datasets de regimento e "Já existe?"
├── .github/workflows/          ci.yml, seguranca.yml, deploy.yml
├── CODEOWNERS
└── SECURITY.md
```

### Repositório público `acervo-legislativo` (MIT)

```text
acervo-legislativo/
├── carga/            loader do ctresb/leis (sparse checkout, validação, segmentação)
├── coletor_alerj/    inventário, fetcher, detecção de mudança
├── sql/              esquema acervo e coleta, configuração pt_unaccent
├── evals/            50 leis reescritas como ideias (recall@10)
└── docs/             fontes, limites, como contribuir
```

O gabinete consome esse repositório como pacote. O que é de leis do RJ vai como PR ao ctresb/leis, não fica só aqui.

### CI e ambientes

- Em todo PR: ruff, mypy e checagem de tipos do TypeScript; pytest (unitário, integração e matriz de autorização) e Vitest; Semgrep com regras próprias; gitleaks; Trivy em dependências e imagens; SBOM do Syft anexado ao build.
- Toda semana: ZAP full scan e Schemathesis contra staging.
- Actions e imagens base fixadas por SHA ou digest; atualizações por PR automático.
- Deploy só por OIDC do GitHub para o Azure; nenhum segredo de longa duração no repositório.
- `dev`: Compose local, dado sintético. `staging`: Azure, região Brazil South se todos os serviços estiverem disponíveis lá (conferir na S4), sempre com dado sintético. `prod`: onde a TI da ALERJ permitir, com a mesma imagem e o mesmo Terraform.

## Pendências, riscos e fontes

Três pendências travam datas: a resposta da TI da ALERJ sobre hospedagem trava a S8, e a escolha do revisor independente trava a S7. O custeio da produção também trava a S8 se a ALERJ não hospedar. O spike do IdP, que travava a S2, foi decidido em 29/11 (ADR 0002). As demais não seguram a Onda 0.

### Pendências

- [ ] Regras da TI da ALERJ sobre nuvem externa e dono do código e dos dados (trava a S8).
- [ ] Revisor independente do portão, definido até a S4 (trava a S7).
- [ ] Base de proposições da legislatura 2027–2031 e exportação institucional (ofício na S1–S2; confirmar em fevereiro).
- [ ] Quem da equipe já estará nomeado antes de 1º/02, para cadastrar passkeys e fazer a autoavaliação.
- [ ] Validação jurídica da separação institucional × eleitoral (art. 73 da Lei 9.504/97).
- [ ] Textos das 15 afirmações da autoavaliação GIP, do material da metodologia.
- [ ] Pedidos de informação do deputado individual: o STF retirou "A qualquer Deputado" do art. 101 da CE-RJ (ADI 4.700); falta o jurídico dizer qual instrumento, caminho e prazo valem, conferindo o Regimento.
- [ ] Denominador do esforço GIP (decidido em 28/11: duas contas no banco, visão principal sem rotinas administrativas).
- [ ] Langfuse em nuvem ou auto-hospedado, antes da Onda 1.
- [ ] Dedicação integral; estagiário a partir da Onda 2.
- [ ] Para ondas seguintes: cobertura do Querido Diário, classificação da conta do WhatsApp Business App, revisão do app pela Meta, calendário orçamentário.
- [x] Spike do IdP: feito em 29/11 contra o Zitadel Cloud Free; decisão no ADR 0002.
- [ ] Governança da instância Zitadel: duas contas administrativas dedicadas com passkey, nunca a sua conta pessoal; política de login sem senha; limites do plano Free no runbook.
- [ ] Região `us1` da instância Zitadel: avaliar com o jurídico antes de cadastrar a equipe real, ou antecipar a migração para o Google Workspace.
- [ ] Domínio do mandato e contas Google da equipe, para a migração do ADR 0002. Antes do revínculo: spike do Google (logout só local, `hd`, sem `amr`/`acr`) e auditoria do cadastro de vínculo.
- [ ] Custeio: quem paga a produção e com qual verba, já que não há dinheiro antes de fevereiro (trava a S8 sem hospedagem da ALERJ).
- [ ] SSO institucional da ALERJ: se existe e se a Casa exige usá-lo (pergunta no ofício).

### Riscos

| Risco | Efeito | Mitigação |
| --- | --- | --- |
| TI da ALERJ sem resposta até a S7 | Sem produção, sem dado real no dia 1 | Ofício na S1; se não houver resposta, a decisão sobe ao deputado. |
| Equipe nomeada só depois da posse | Cadastro de passkeys e autoavaliação atrasam | Cadastro na primeira semana de fevereiro; autoavaliação com quem já estiver (2 pessoas ou mais). |
| Servidor da ALERJ lento ou bloqueando | Coletor para | Leis do RJ via ctresb; insistir na exportação. Nunca contornar bloqueio. |
| Trabalho solo com Natal e Ano-novo no meio | Atraso | Ordem de corte definida; o portão não comprime. |
| Você é chefia e administrador ao mesmo tempo | Poder demais numa pessoa só | Contas separadas, acesso temporário registrado, resumo semanal ao deputado. |
| Supply chain do CI (caso Trivy) | Roubo de segredo do pipeline | Pin por SHA, SBOM, OIDC sem segredo longo, versões posteriores ao incidente. |
| ctresb/leis mantido por uma pessoa, que pede apoio para armazenamento | Fonte pode parar | Fixar commit e guardar cópia das pastas usadas no nosso storage; contribuir com código. |
| Zitadel Cloud Free sem SLA ou com limite de plano atingido | Login novo para; as sessões abertas seguem | Limites registrados no runbook; o BFF é agnóstico, e trocar de IdP é configuração mais revínculo (ADR 0002). |
| Migração para o Google Workspace tarde demais | Revínculo em massa da equipe já cadastrada | Migrar antes do cadastro da equipe completa (S8), se o domínio existir; spike do Google antes. |
| Sem dinheiro antes de fevereiro | Sem produção paga na S8; dado real só entra se a ALERJ hospedar | Plano de R$ 0 (local, critério de sexta, staging com crédito). Sem hospedagem nem custeio até a S7, a decisão sobe ao deputado. |
| Premissa do art. 101 da CE-RJ caiu (ADI 4.700) | Módulo de pedidos de informação da Onda 2 seria desenhado sobre regra que não vale para o deputado individual | Bloco próprio nas perguntas ao jurídico; nenhum prazo de 30 dias no sistema; Onda 2 só depois da resposta. |

### Fontes consultadas em 27/11/2026

- [ctresb/leis](https://github.com/ctresb/leis): README, COBERTURA.md, índice de arquivos e [`scripts/estados/rj.py`](https://github.com/ctresb/leis/blob/c9f21b4ab11aa0d7ca6fe861d75028e94219c2d6/scripts/estados/rj.py), commit `c9f21b4` (02/11/2026)
- [Constituição do RJ, compilação da ALERJ, no ctresb](https://github.com/ctresb/leis/blob/c9f21b4ab11aa0d7ca6fe861d75028e94219c2d6/estaduais/RJ/constituicao/1989/constituicao-rj-alerj.md): arts. 101 e 107, § 3º (conferir no texto oficial da ALERJ antes de citar fora do gabinete)
- [OWASP ASVS](https://github.com/OWASP/ASVS) e o [CSV da 5.0.0](https://github.com/OWASP/ASVS/blob/master/5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.csv)
- [WhatsApp Business Messaging Policy](https://business.whatsapp.com/policy)
- [Instagram Platform, Private Replies](https://developers.facebook.com/documentation/instagram-platform/private-replies.md)
- [Azure Database for PostgreSQL, versões suportadas](https://learn.microsoft.com/azure/postgresql/flexible-server/concepts-supported-versions)
- [Keycloak, suporte a passkeys](https://www.keycloak.org/2025/09/passkeys-support-26-4)
- [Langfuse, self-hosting](https://langfuse.com/self-hosting.md)
- [Aqua Security, incidente do Trivy](https://www.aquasec.com/blog/trivy-supply-chain-attack-what-you-need-to-know/)
- [endoflife.date, Node.js](https://endoflife.date/nodejs)
- Versões de bibliotecas: PyPI, npm e tags dos repositórios no GitHub
- ADI 4.700 (STF): [resumo do julgado](https://informativos.trilhante.com.br/julgados/stf-adi-4700-df) e [Informativo 1041](https://www.stf.jus.br/arquivo/informativo/documento/informativo1041.htm), consultados em 28/11/2026; falta o inteiro teor do acórdão
- Microsoft Entra ID: [passkeys (FIDO2) e licenças](https://learn.microsoft.com/en-us/entra/identity/authentication/how-to-enable-passkey-fido2) e [relato de falha AADSTS135016 em tenant Free](https://techcommunity.microsoft.com/t5/microsoft-entra/passkey-sign-in-fails-in-entra-free-tenants-aadsts135016-fido/m-p/4547136), 28/11/2026
- Zitadel Cloud Free: spike de 29/11/2026 (discovery, login, claims e logout). As evidências estão no [ADR 0002](../docs/adr/0002-idp-gerenciado-via-oidc.md)
- Custos: [Azure Retail Prices API](https://prices.azure.com/api/retail/prices), região Brazil South, e [preços do Container Apps](https://azure.microsoft.com/en-us/pricing/details/container-apps/), 28/11/2026
- Créditos: [conta gratuita da Azure](https://azure.microsoft.com/en-us/pricing/free-services/) e [Azure for Students](https://learn.microsoft.com/en-us/azure/education-hub/about-azure-for-students), 28/11/2026
