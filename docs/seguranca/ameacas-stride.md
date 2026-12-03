# Modelo de ameaças (STRIDE): Plataforma Base

Data: 28/11/2026. Código: `main` em `621699b`. Revisar a cada fatia que mude o banco, a API, a infra ou o CI; o portão
(S7) exige uma versão atualizada para plataforma, Mesa e formulário.

Cada controle aponta para a **evidência**: um teste, um arquivo ou um workflow. O que ainda não existe está marcado
como pendente, com a semana do plano. Nenhum dado real existe hoje: o risco residual é avaliado para quando houver.

## Escopo

| Componente | Estado hoje | Onde |
| --- | --- | --- |
| PostgreSQL 18 (banco `gabinete`) | Implementado: esquemas, RLS, papéis, auditoria, com testes de banco no CI | `db/migrations/sql/` (`0001_base.sql` e seguintes), `db/tests/` |
| Banco `acervo` | Criado vazio, só no compose local | `infra/db/init/02-bancos.sql` |
| API FastAPI (BFF) | `/healthz`, `/readyz`, `/me`, login e logout OIDC (`/auth/*`) e a tela na mesma origem, com cabeçalhos de segurança e guarda de CSRF | `apps/api/src/gabinete_api/` |
| Containers locais | `db`, `migrate`, `api` e `dex`, com portas presas em `127.0.0.1` | `infra/compose.yaml`, `apps/api/Dockerfile.dev` |
| Dex (IdP de dev) | No ar; o BFF faz login nele (PR #16) | `infra/dex/config.dev.yaml` |
| CI e supply chain | `ci.yml`, `seguranca.yml` e Dependabot | `.github/` |
| BFF com OIDC e sessão | Login, callback e logout contra o Dex de dev (PR #16) e, no spike do [ADR 0002](../adr/0002-idp-gerenciado-via-oidc.md), contra o Zitadel Cloud Free, o IdP de homologação e pré-lançamento. Destino: Google Workspace, quando houver domínio | `apps/api/src/gabinete_api/auth/` |
| `intake` (formulário) e `worker` | **Futuro (S5)**; os papéis de banco e as tabelas já existem | — |

## Fluxo de dados e fronteiras de confiança

```mermaid
flowchart LR
  subgraph internet["Internet (não confiável)"]
    eq["Equipe no navegador"]
    cid["Cidadão"]
  end
  subgraph app["Aplicação"]
    bff["BFF / API<br/>(sessão e OIDC)"]
    intake["intake<br/>(S5)"]
    worker["worker<br/>(S5)"]
  end
  idp["IdP OIDC<br/>Dex em dev, Zitadel em homologação,<br/>Google Workspace depois (ADR 0002)"]
  subgraph pg["PostgreSQL 18"]
    gab[("gabinete")]
    acv[("acervo")]
  end
  op["Operador<br/>(app_migrator)"]
  ci["GitHub Actions,<br/>registries, PyPI"]

  eq -- "F1: HTTPS, cookie de sessão" --> bff
  bff -- "F2: code + PKCE" --> idp
  cid -- "F3: formulário" --> intake
  bff -- "F4: app_api + app.usuario_id" --> gab
  intake -- "F5: app_intake, só INSERT" --> gab
  worker -- "F6: app_worker" --> gab
  op -- "F7: migrations" --> gab
  ci -- "F8: imagens e dependências" --> app
```

Fronteiras: **internet ↔ aplicação** (F1, F3); **aplicação ↔ banco** (F4 a F6: o banco não confia na aplicação além do
papel de login); **operador ↔ banco** (F7: o papel mais poderoso); **CI ↔ fornecedores** (F8: código de terceiros).

## Ativos, em ordem de gravidade

1. **Contato e relato do cidadão** (`atendimento.*`): Restrito. Vazar fere a LGPD e a confiança no mandato.
2. **Integridade da trilha de auditoria** (`auditoria.evento`): sem ela não há como provar quem fez o quê.
3. **Identidade e papéis da equipe** (`core.*`, sessão): quem controla isso controla o resto.
4. **Credenciais** (senhas reais dos papéis, segredo OIDC, chaves): nível Segredo.
5. **Pipeline** (CI, imagens, dependências): o caminho para pôr código malicioso em produção.

Escala do risco residual: **Alto** expõe dado de cidadão ou apaga rastro sem detecção; **Médio** exige que outro
controle falhe antes; **Baixo** tem dano limitado ou só existe em dev.

## S: Falsificação de identidade

| ID | Ameaça | Controle implementado (evidência) | Pendente | Residual |
| --- | --- | --- | --- | --- |
| S1 | A API (ou uma injeção de SQL nela) grava em `app.usuario_id` o ID de outra pessoa e passa a agir como ela, inclusive para ler contato | O valor vale só na transação (`set_config(..., true)`); o `app_api` não ignora a RLS, então o máximo é o que **algum** usuário real pode fazer; SQL só parametrizado (plano, V1) e Semgrep `p/python`. Desde o PR #13: `app.usuario_id` só é gravado em `gabinete_api/auth/contexto.py`, a partir do `usuario_id` que `core.sessao_validar()` devolve para o cookie, nunca de header, query string ou corpo (`test_cliente_nao_forja_outro_usuario_por_header_ou_query`); a regra `gabinete-usuario-id-so-no-contexto` barra o nome em qualquer outro arquivo da aplicação, com teste próprio no `seguranca.yml`. Era o achado A2 | Login OIDC no BFF (ADR 0002). Resta o caminho que nenhuma regra fecha: código da API comprometido ou injeção de SQL numa rota, que poderiam chamar `set_config` dentro da transação de trabalho (por isso SQL só parametrizado) | Médio |
| S2 | Token ou código OIDC forjado ou interceptado (login como outra pessoa) | Desde o PR #16 (`auth/oidc.py`, `auth/rotas.py`): authorization code + PKCE **só S256** do lado do BFF, mesmo que o IdP aceite `plain`; cliente confidencial (`client_secret_basic`); `state` comparado em tempo constante com o cookie `__Host-gabinete_login` (10 min) e consumido uma vez no servidor (`core.login_pendente`, migration `0006`); `nonce` e `code_verifier` nunca vão ao navegador. ID token: algoritmo assimétrico conferido no cabeçalho antes de verificar (`none` e HS256 com o segredo do cliente recusados), assinatura pela JWKS do IdP, `iss` exato, `aud`, `azp`, `exp`/`iat` e `nonce` (`test_id_token_com_claim_errada_e_recusado`, `test_alg_none_e_hs256_com_o_segredo_do_cliente_sao_recusados_antes_de_verificar`, `test_state_reusado_e_recusado_e_auditado`, `test_callback_sem_cookie_de_login_e_recusado`). Tokens são descartados depois do callback: o navegador só recebe o cookie da sessão. No Dex de dev, também só `code` e PKCE `S256`. No Zitadel (spike do ADR 0002): o discovery anuncia só `S256`, o token veio `RS256` e `aud` com duas entradas e `azp` passou pela regra de `azp` (`test_aud_em_lista_com_azp_certo_passa`); a homologação exige `amr` com `mfa` (`GABINETE_OIDC_AMR_EXIGIDO='["mfa"]'`), que veio com a passkey | O `amr` prova MFA, não passkey: "só passkey" depende da política de login da instância Zitadel. No Google Workspace (destino), não contar com `amr`/`acr`: o MFA passa a ser garantido pela política do Workspace e o BFF confere `hd`. Mix-up entre IdPs (ASVS 10.2.2) não se aplica com um IdP por vez | Baixo |
| S3 | Mesmo `sub` vindo de outro emissor e mapeado para a conta errada | `UNIQUE (emissor, sub)`; `CHECK` exige `https://` (ou `http://localhost` em dev) no emissor. Desde o PR #16: o BFF aceita só o emissor configurado (`GABINETE_OIDC_EMISSOR`, igualdade exata com o `issuer` do discovery e o `iss` do token) e resolve o usuário por `core.identidade_resolver(emissor, claim)`, também por igualdade exata (`test_resolver_sem_vinculo_exato_nao_acha_ninguem`). A claim é configurável (`sub` ou `oid`), e o `hd` do Google Workspace pode ser exigido. O `app_api` deixou de ler todos os vínculos (só o admin de identidade e o próprio usuário; o `app_worker`, nada) | Trocar de IdP é trocar as variáveis `GABINETE_OIDC_*` e cadastrar os vínculos novos; o vínculo antigo não vale para o emissor novo. `UNIQUE (usuario_id, emissor)` deixa a pessoa ter o vínculo do Zitadel e o do Google ao mesmo tempo durante a migração (ADR 0002). Antes do revínculo em lote: definir a saída dos vínculos antigos (a aplicação não tem `DELETE`). O rastro do vínculo existe desde a `0008`: inserir, alterar, apagar e truncar viram evento, com a pessoa ou o papel de banco que rodou o comando e sem o `sub` (`test_revinculo_em_lote_para_um_segundo_emissor`) | Baixo |
| S4 | Senhas de dev (Dex, papéis `dev-*`) usadas fora de dev | São públicas de propósito e documentadas; portas presas em `127.0.0.1` | S4: papéis de staging e produção pelo Terraform, com senha no Key Vault | Baixo |
| S5 | Sessão roubada, adivinhada ou fixada (agir como alguém depois do login dele) | Migration `0004` e `auth/sessao.py`: token aleatório de 256 bits, sem dado do usuário; o banco guarda só o SHA-256 (`test_criar_guarda_so_o_hash_e_nunca_o_token`); 30 min de inatividade e 12 h de vida decididos pelo banco; usuário desativado perde a sessão na hora; cookie `__Host-`, `Secure`, `HttpOnly`, `SameSite=Lax`. Desde o PR #16, as rotas usam essa camada: o callback cria uma sessão nova e revoga a que o navegador trazia (fixação, `test_login_novo_revoga_a_sessao_anterior_do_navegador`); o logout é `POST` atrás da guarda de CSRF, revoga no servidor, apaga o cookie e manda `Clear-Site-Data: "cookies", "storage"` (ASVS 14.3.1, `test_logout_revoga_a_sessao_apaga_cookie_e_limpa_o_navegador`, `test_logout_exige_mesma_origem`). Logout no IdP quando ele anuncia `end_session_endpoint` (`test_logout_com_end_session_do_idp_devolve_a_url_dele`); no Zitadel isso foi validado de ponta a ponta no spike do ADR 0002, com o `post_logout_redirect_uri` (`{origem}/`) cadastrado. Dex e Google não anunciam, e aí o logout é só local | Com o Google Workspace (destino do ADR 0002), a sessão Google continua no navegador depois do logout (ASVS 7.6.1): em computador compartilhado, a pessoa precisa sair da conta Google também | Baixo |

## T: Adulteração

| ID | Ameaça | Controle implementado (evidência) | Pendente | Residual |
| --- | --- | --- | --- | --- |
| T1 | Apagar ou editar evento de auditoria | Gatilhos recusam `UPDATE`, `DELETE` e `TRUNCATE`, até para o dono (`test_update_delete_truncate_bloqueados_ate_para_o_dono`); nenhum papel grava direto (`test_ninguem_grava_direto_na_tabela`); cadeia de hash e `verificar_cadeia()` (`test_adulteracao_com_gatilho_desligado_e_detectada`, `test_remocao_da_cauda_e_detectada_pela_cabeca`). **O dono consegue desligar o gatilho** (achado A4): isso é detectado, não impedido | S5: âncora diária da cabeça em Blob imutável e envio ao Log Analytics. Sem a âncora, quem reescreve a cadeia inteira **e** a cabeça não é detectado | **Alto** até a S5 |
| T2 | Reescrever o histórico do card ou retroagir a conclusão | `evento_tarefa` e `comentario` imutáveis (`test_historico_do_card_e_imutavel`, `test_comentario_so_para_quem_ve_o_card_e_nao_se_edita`); `concluido_em` vem do relógio do banco (`test_data_de_conclusao_e_sempre_o_relogio_do_banco`). Desde a `0014`, comentar e incluir ou remover link viram eventos de auditoria (`tarefa.comentar`, `tarefa.link_incluir`, `tarefa.link_remover`), sem o texto e sem a URL | — | Baixo |
| T3 | Criar ou mover card em área alheia, ou assinar como outra pessoa | RLS com `WITH CHECK` e `criado_por = app.usuario_atual()` (`test_criar_card_exige_ser_da_area_e_assinar_com_o_proprio_id`); estagiário não conclui (`test_estagiario_nao_conclui_coordenador_conclui`); sem `DELETE` (`test_ninguem_apaga_card_pela_aplicacao`). Matriz de autorização como teste desde o PR #14 (`test_matriz_autorizacao.py`): 7 perfis × 9 cards × 7 ações (441 combinações, todas pelo UUID direto), com a expectativa vinda de um oráculo escrito a partir da especificação, mais cenários nomeados de IDOR horizontal e vertical. Sem a `0005`, 33 combinações falham. Desde o PR #20, a mesma regra pelas rotas do BFF (`test_mesa_banco.py`): 7 perfis × 6 cenários × 6 ações com sessão real, card pelo UUID direto, 404 igual para invisível e inexistente (`test_card_invisivel_e_inexistente_respondem_igual`). Migration `0007`: o `app_api` só grava as colunas que a pessoa escolhe (`test_app_api_nao_grava_coluna_que_o_banco_calcula_ou_que_nao_muda`); o responsável tem que ser da área, ou a vista do card vazaria para ele (`test_responsavel_precisa_ser_da_area`); confidencialidade só muda pela coordenação da área, nos dois sentidos (`test_so_a_coordenacao_muda_a_confidencialidade`); status só pelo `mesa.mover()`, com lock otimista Desde o PR #23, `GET /mesa/areas/{id}/membros` lista quem pode ser responsável pela mesma função do gatilho (`test_quem_esta_na_lista_pode_ser_responsavel_e_quem_nao_esta_nao`), só para quem escreve na área ou o deputado, com 404 igual para área inexistente ou sem acesso e sem e-mail (`test_matriz_http_membros`, `test_membros_seguem_a_regra_do_responsavel_e_nao_expoem_email`); a tela só mostra o que o banco permite, e a decisão continua no banco | Regras de serviço da `0007` (confidencialidade e WIP) valem para quem age como pessoa; o dono e o worker não passam por elas | Baixo |
| T4 | Formulário forjando status ou mandando lixo | Política do `app_intake` só aceita `status = 'nova'`; `payload` precisa ser objeto JSON de até 16 KiB (`test_intake_nao_pode_forjar_status_nem_enviar_lixo`) | S5: validação de schema no intake | Baixo |
| T5 | Dependência, Action ou imagem adulterada (caso Trivy, março/2026) | Actions por SHA de commit; imagens por digest; assinatura cosign do Trivy conferida na fixação; `setup-uv` com `checksum` e `require-checksums`; hashes no `uv.lock`; Dependabot com cooldown de 7 dias; Trivy, Semgrep, gitleaks e SBOM a cada PR (`seguranca.yml`); proveniência da imagem do `uv` verificada a cada PR (`gh attestation verify`: workflow oficial do `astral-sh/uv`, commit da tag); pacote da API construído pelo `uv_build` sem dependência de build, com `--require-build-hashes` no CI e na imagem | A imagem `python:3.14-slim` sem verificação de proveniência; `--require-build-hashes` ainda experimental no uv 0.13; a imagem do `uv` sem cooldown (a idade é conferida na revisão) | Baixo |
| T6 | Escrever no sistema de arquivos do container da API ou do Dex | `read_only: true`, `/tmp` em `tmpfs`, `cap_drop: [ALL]`, `no-new-privileges`; a API roda como usuário sem privilégio (uid 10001) | Os containers `db` e `migrate` não têm esse endurecimento (o Postgres precisa escrever); equivalentes no Container Apps na S4 | Baixo |
| T7 | Script injetado na tela (XSS), tela embutida em outro site (clickjacking) ou dependência npm adulterada | A tela sai do BFF na mesma origem com CSP `script-src 'self'; style-src 'self'; default-src 'none'; frame-ancestors 'none'`, sem `unsafe-inline` nem `unsafe-eval`, e `X-Frame-Options: DENY` (`test_raiz_serve_o_shell_com_csp_estrita`); nada é renderizado com `style` inline (Vitest, `Tela.test.tsx`) e o `index.html` do build não tem script nem estilo inline; o React escapa o texto que vem do `/me`; o token fica em cookie `HttpOnly`. Desde o PR #22: `font-src 'self'` (fonte auto-hospedada, nada de fora nem `data:`), tema inicial por arquivo da mesma origem (`/assets/tema-inicial.js`), e o único dado no navegador é a preferência de tema (`gabinete.tema`, só `claro`, `escuro` ou `sistema`), lida com validação; a regra do Semgrep `gabinete-storage-so-tema` barra `localStorage`, `sessionStorage` e IndexedDB no resto do `apps/web`, e o `identidade.test.ts` barra `style`, `innerHTML` e cor direta no código; `pnpm-lock.yaml` com integridade, `--frozen-lockfile`, versões com 7 dias (`minimumReleaseAge`), Trivy com dependências de build e Semgrep `p/typescript` e `p/react` | Trusted Types e SRI quando a tela crescer; revisão de cada PR do Dependabot npm | Baixo |
| T8 | Mexer no calendário para esticar ou encurtar prazos do SLA, ou forjar o SLA de um card | Só o dono das tabelas grava em `core.calendario` e `core.calendario_ano` (`test_aplicacao_nao_escreve_no_calendario`); cada linha exige norma e link `https://`; toda mudança vira evento de auditoria e o recálculo dos cards abertos também (`sla.recalcular`); os `sla_*` ficam fora dos GRANTs de coluna e o INSERT descarta o que vier (`test_app_api_nao_escreve_sla`, `test_sla_enviado_no_insert_e_descartado`); a política é fotografada na criação; tipo de outra área é recusado | Carga anual do calendário revisada por duas pessoas, com a fonte conferida | Baixo |
| T9 | Forjar a hora do banco para mudar o resultado do SLA | O relógio simulado (`app.agora_simulada`) só vale em sessão aberta por superusuário; o `app_api` loga como ele mesmo e o valor é ignorado (`test_relogio_simulado_nao_vale_para_o_app_api`) | — | Baixo |

## R: Repúdio

| ID | Ameaça | Controle implementado (evidência) | Pendente | Residual |
| --- | --- | --- | --- | --- |
| R1 | Ação sem rastro porque o serviço "esqueceu" de registrar | O gatilho do card audita criação e movimento sozinho (`test_movimento_grava_evento_do_card_e_auditoria_sozinho`); mudança de papel é auditada (`papel.conceder`); toda leitura de contato é auditada (`test_ver_contato_funciona_para_atendimento_e_deixa_rastro`). O BFF registra em transação própria, que sobrevive ao rollback da rota: sessão inválida, acesso negado e CSRF recusado (PR #13) e, desde o PR #16, `auth.login_sucesso` e `auth.logout` (com o autor) e `auth.login_falha` com um motivo fixo (`state_invalido`, `state_vencido_ou_reusado`, `nonce_invalido`, `usuario_desconhecido`, `usuario_desativado`, `idp_indisponivel` e outros), nunca token, code, `state`, `sub` ou e-mail (`test_login_completo_cria_sessao_e_audita`, `test_usuario_sem_vinculo_e_recusado`). Desde a `0007`, edição do card vira `tarefa.editar` com os nomes dos campos (e de/para de responsável e confidencialidade), nunca título, descrição ou motivo (`test_editar_audita_os_campos_sem_o_conteudo`), e passar do limite de WIP vira `tarefa.wip_excedido`. Desde o PR #27, cada requisição tem um `request_id` gerado no servidor, devolvido em `X-Request-ID`, gravado em `http.requisicao` e no evento de auditoria, inclusive no que o gatilho grava (migration `0012`), o que liga o log à trilha ([inventário de logs](inventario-de-logs.md)) | S4: logs no Log Analytics, com retenção | Baixo |
| R2 | Gravar evento **sem autor** com um usuário na sessão | `registrar()` tira o ator da transação, não do parâmetro (`test_ator_vem_do_usuario_da_transacao_e_nao_do_chamador`). Desde a migration `0002`, com usuário na transação, `p_ator_tipo` diferente de `usuario` é recusado e a ação volta junto (`test_com_usuario_na_sessao_ninguem_esconde_o_autor`). Era o achado A1 | — | Baixo |
| R3 | Discutir a hora do evento | `ocorrido_em` vem do `clock_timestamp()` do banco e entra no hash em UTC. Desde a `0011`, o evento do card (`mesa.evento_tarefa.quando`) grava o mesmo carimbo que o gatilho do SLA usou, e o SLA pode ser refeito a partir dele (`mesa.sla_recalcular`) | — | Baixo |

## I: Exposição de informação

| ID | Ameaça | Controle implementado (evidência) | Pendente | Residual |
| --- | --- | --- | --- | --- |
| I1 | Ler contato de cidadão sem precisar | `app_api` sem `SELECT` na tabela (`test_aplicacao_nao_le_contato_direto`); só `ver_contato()`, que exige área ou motivo e audita (`test_ver_contato_recusa_quem_nao_e_do_atendimento_e_exige_motivo_da_chefia`); `FORCE` RLS (`test_dados_sensiveis_com_force_rls`); regra do Semgrep `gabinete-contato-so-por-ver-contato`. Desde o PR #28 ([ADR 0005](../adr/0005-politica-de-chaves-e-cifra-do-contato.md)): contato cifrado no app, AES-256-GCM por campo com DEK por contato embrulhada em RSA-OAEP-256 (RSA-3072), AAD amarrando linha, demanda e coluna; o worker só tem a chave pública e não decifra nada (`test_worker_nao_decifra_o_que_esta_no_banco`); a API decifra só depois de `ver_contato()` (`ler_contato()`, `test_atendimento_le_e_decifra_com_auditoria`); a migration `0013` confere o formato; regra do Semgrep `gabinete-cripto-so-no-modulo` | S4: provedor do Key Vault (`unwrapKey`, a privada não sai do cofre). Índice cego: quem tiver a chave do índice e o banco confirma se um telefone está cadastrado (ADR 0005) | Médio (índice cego) |
| I2 | O formulário fica em claro na quarentena | `app_intake` só insere e não lê de volta (`test_intake_so_insere_e_nao_le_de_volta`); `FORCE` RLS | S5: o worker apaga ou minimiza o `payload` depois de cifrar o contato; `ip_hash` como HMAC com chave, não hash simples | Médio |
| I3 | Dado pessoal vazando para a trilha de auditoria ou para o log do banco | Desde a migration `0003`, `registrar()` recusa e-mail, telefone brasileiro e chave de telefone **antes** do `INSERT`, com mensagem fixa que não repete o valor (`test_detalhe_recusa_telefone_sem_ecoar_o_numero`, `test_detalhe_nao_aceita_texto_com_cara_de_email`); o `CHECK detalhe_sem_dado_pessoal` é a segunda linha de defesa (`test_check_da_tabela_barra_mesmo_sem_passar_por_registrar`); id, data, hash e protocolo passam (`test_detalhe_aceita_id_data_hash_e_protocolo`); eventos guardam `ator_id`, não nome. Eram os achados A5 e A6 | Nome e endereço em texto livre (o `motivo` de `ver_contato()`) não são detectáveis por regex: orientar na interface. Formatos de telefone que a regex deixa passar de propósito: ADR 0004 | Médio (nome e endereço) |
| I4 | Enumerar protocolos ou descobrir o status de outra pessoa | Protocolo sequencial, mas a consulta exige o hash do código e devolve só `status_publico` (`test_consulta_publica_por_protocolo_e_codigo`) | S5: código com entropia suficiente, ALTCHA e rate limit; consulta por POST (ASVS 14.2.1) | Baixo |
| I5 | A API revelar infraestrutura ou documentação | `/readyz` falha fechado e sem detalhe (`test_readyz_falha_fechado_sem_vazar_detalhe`); `/docs` e `/openapi.json` só em dev (`test_documentacao_da_api_so_em_dev`); cabeçalhos `nosniff`, `no-store`, CSP `default-src 'none'` (`test_cabecalhos_de_seguranca_em_toda_resposta`); `uvicorn --no-server-header` | — | Baixo |
| I11 | Link do card usado para phishing, para vazar credencial ou para abrir a tela de origem a partir da página de destino | `mesa.link_tarefa` só aceita https, sem `usuario:senha@`, sem espaço nem controle (CHECK da `0014`, validação da API com `urlsplit` e `urlSegura()` na tela); o domínio aparece ao lado do título; o link abre com `rel="noopener noreferrer"`; só quem escreve na área inclui. Auditoria guarda o domínio, não o caminho (que pode ter o id do arquivo) | Domínio qualquer, por decisão: uma lista de domínios permitidos seria mais restrita | Baixo |
| I12 | Nome de etiqueta ou filtro da Mesa carregando dado de cidadão para fora do card: no nome (que todos veem), na auditoria, no log, na URL ou no navegador | Etiqueta é catálogo curto (1 a 40 caracteres, NFC, sem controle), criada só pela coordenação (área) ou chefia (gabinete), com a dica "Nunca dado de cidadão" na tela; auditoria `etiqueta.criar`, `etiqueta.desativar`, `tarefa.etiqueta_aplicar` e `tarefa.etiqueta_remover` só com ids e cor, nunca o nome (`0015`). Card não recebe etiqueta de outra área (gatilho), e card invisível é recusado pela RLS antes da regra, sem dizer a área. Filtros e busca ficam só na memória da tela: nunca na URL (ASVS 14.2.1) nem no `localStorage`, e o filtro vai na query string só da chamada à API (que não registra a URL no log, I10) | O nome de uma etiqueta do gabinete é visto por todas as áreas: a orientação na tela é a única barreira contra um nome indevido | Baixo |
| I10 | Dado pessoal, segredo ou o `DETAIL` de um erro do banco no log da API ou do Postgres | PR #27: log da API em JSON de campos fechados, com nome de evento fixo (argumentos descartados, regra do Semgrep `gabinete-log-evento-fixo`), rota pelo modelo e nunca pela URL, exceção só com tipo, `sqlstate` e frames de toda a cadeia (`test_excecao_encadeada_sai_so_com_tipos_sqlstate_e_frames`, `test_erro_real_do_banco_encadeado_nao_vaza_o_detail`); `uvicorn.error` e bibliotecas no mesmo formatador (`test_logger_de_terceiros_sai_em_json_sem_argumentos_nem_texto`); log de acesso do uvicorn desligado; Postgres com `log_error_verbosity = terse` (sem `DETAIL`) e `log_min_error_statement = panic` (sem a linha `STATEMENT`, que gravaria SQL avulso com literal), conferido no compose | S4: os mesmos parâmetros no Postgres gerenciado e acesso restrito ao Log Analytics | Baixo |
| I9 | Vazar a tabela de sessões e entrar com o que estiver nela | Só o hash SHA-256 do token fica no banco; nenhum papel de aplicação lê `core.sessao` (`test_nenhum_papel_le_ou_grava_a_tabela`); as funções devolvem só o `usuario_id` para o hash que o chamador já tem, com `EXECUTE` só para o `app_api` (`test_funcoes_de_sessao_security_definer_com_search_path_e_acl_minimo`) | — | Baixo |
| I6 | Segredo no repositório ou em log | gitleaks no histórico inteiro; `.env` e `*.key` no `.gitignore`; a URL do banco é `SecretStr`, sem valor padrão (`test_senha_do_banco_nao_aparece_na_representacao_da_config`). Desde o PR #19, o log de acesso do uvicorn não grava query string (`code` e `state` do callback OIDC, ou qualquer outro parâmetro): o filtro fica no logger `uvicorn.access`, instalado por `criar_app()`, e vale para qualquer forma de rodar a API (`test_uvicorn_real_nao_grava_query_no_log_de_acesso`, com h11 e httptools) | S4: Key Vault com identidade gerenciada | Baixo |
| I7 | Card marcado `restrito` lido por quem é da área | Migration `0005`: card restrito só para chefia, deputado, responsável, quem criou e coordenador ou assessor da área dona; estagiário não vê; compartilhamento não abre; comentário, histórico e compartilhamento herdam a regra; escrever exige ver o card (`test_idor_vertical_estagiaria_nao_le_nem_abre_card_restrito_da_propria_area`, `test_compartilhamento_antigo_nao_vaza_card_que_virou_restrito`, matriz) | — | Baixo |
| I8 | Tráfego sem TLS | Em dev, tudo em `127.0.0.1` | S4: TLS 1.2+ e Postgres com `sslmode=verify-full` (ASVS V12) | Baixo em dev |

## D: Negação de serviço

| ID | Ameaça | Controle implementado (evidência) | Pendente | Residual |
| --- | --- | --- | --- | --- |
| D1 | Inundar o formulário | `payload` limitado a 16 KiB | S5: ALTCHA, rate limit, hostname próprio para o intake | Médio |
| D2 | Banco lento travando a API | `/readyz` com `connect_timeout` (padrão 2 s); `/healthz` não toca no banco (`test_healthz_nao_depende_do_banco`) | — | Baixo |
| D3 | A auditoria virar gargalo | Cada evento trava a linha da cabeça (`FOR UPDATE`): grava um por vez | Medir na S3; aceitável no volume de um gabinete | Baixo |
| D4 | BFF sobe antes do IdP, ou o IdP cai | Healthcheck do Dex no compose (`wget --spider` em `/dex/healthz`) e, desde o PR #16, a `api` depende do Dex com `condition: service_healthy`. Com o IdP fora do ar, o login volta para a tela com aviso e um `auth.login_falha` (`idp_indisponivel`), e o logout local funciona do mesmo jeito (`test_idp_fora_do_ar_no_login_volta_para_a_tela`, `test_idp_fora_do_ar_nao_impede_o_logout_local`); chamadas ao IdP com timeout de 5 s e sem seguir redirect | O Zitadel Cloud Free (ADR 0002) não tem SLA contratado e tem limites de plano: queda ou limite atingido impede login novo (as sessões abertas seguem). Registrar os limites no runbook antes de pôr a equipe | Baixo |
| D5 | Encher o banco de logins pendentes (`/auth/login` não exige sessão) | Pendentes vencidos são apagados a cada login novo, e há teto de 10.000 (`test_pendentes_vencidos_somem_no_login_seguinte_e_ha_teto`): acima disso o login recusa, e o que já existe não é afetado | S5: rate limit por IP no `/auth/login` | Baixo |
| D6 | Listagem de cards pesada (página sem limite ou `OFFSET` alto) | Desde o PR #20: no máximo 200 por página, paginação por cursor (keyset em `criado_em, id`, sem `OFFSET`), cursor e filtros validados com 422 (`test_parametros_invalidos_da_listagem`); título e descrição com tamanho máximo no esquema e no banco. Desde o PR #24, a busca no título tem no máximo 80 caracteres e vai como parâmetro do `ILIKE`, com `%`, `_` e `\` tratados como texto (`test_busca_trata_curinga_como_texto`), e o resumo por status conta sob a RLS, sem revelar card invisível (`test_resumo_conta_por_status_sob_a_rls`) | Rate limit por sessão (S5); índice de texto no título se a Mesa crescer | Baixo |

## E: Elevação de privilégio

| ID | Ameaça | Controle implementado (evidência) | Pendente | Residual |
| --- | --- | --- | --- | --- |
| E1 | Papel da aplicação com `SUPERUSER`, `BYPASSRLS` ou `CREATEROLE` | Criados com `NOSUPERUSER NOBYPASSRLS NOCREATEROLE` (`infra/db/init/01-roles.sql`); a migration aborta se algum tiver esses atributos; teste `test_papeis_da_aplicacao_sem_superpoderes`; regra do Semgrep `gabinete-papel-sem-superpoderes` | — | Baixo |
| E2 | Sequestrar função `SECURITY DEFINER` pelo `search_path` | Todas com `SET search_path = pg_catalog, pg_temp` (`test_security_definer_sempre_com_search_path_fixo`); `EXECUTE` revogado de `PUBLIC` por padrão (`test_public_nao_tem_privilegio_em_nada`) | — | Baixo |
| E3 | Conceder papel a si mesmo | Só o `admin_identidade` concede, nunca para si (`test_so_admin_de_identidade_concede_papel_e_nunca_a_si_mesmo`); revogar vale na hora (`test_papel_revogado_perde_efeito_na_hora`) | Plano: conta de administração separada da conta de chefia | Baixo |
| E4 | Credencial do `app_migrator` (dono de tudo, com `CREATEROLE`) | Não é superusuário nem `BYPASSRLS` (a migration aborta se for); a API conecta como `app_api` (`config.py`) e só o serviço `migrate` usa o `app_migrator` | S4: só no pipeline de deploy, com senha no Key Vault e acesso por janela registrada | Médio |
| E5 | Comprometer o `app_worker`, que passa pela RLS em quase tudo | Ainda não existe código de worker; não lê a auditoria (`test_so_o_auditor_le_a_trilha`) | S5: worker sem porta exposta; avaliar papéis por tarefa | Médio |
| E6 | Escapar do container | `cap_drop: [ALL]`, `no-new-privileges`, usuário sem privilégio, imagem sem `pip` | S4: equivalentes no Container Apps | Baixo |
| E7 | Token do CI usado para escrever no repositório | `permissions: {}` no topo e só `contents: read` no job; `persist-credentials: false`; nenhum segredo nos workflows; PRs do Dependabot rodam sem segredo | S4: deploy por OIDC do GitHub, sem segredo de longa duração | Baixo |

## Achados confirmados em teste (28 e 29/11/2026)

Rodados num PostgreSQL 18.7 novo, com a migration e o seed sintético, por um arquivo de sondas **fora** do repositório.
Cada sonda passava **porque a fraqueza existia**.

| ID | O que foi confirmado | Como reproduzir (como o papel indicado) | Ameaça |
| --- | --- | --- | --- |
| A1 | Com usuário na sessão, `registrar(..., p_ator_tipo => 'servico')` gravava o evento com `ator_id` nulo. **Corrigido** pela migration `0002` (29/11/2026): agora é recusado | `app_api` com usuário: `SELECT auditoria.registrar('x', 'teste', 'x', '{}', 'servico')` | R2 |
| A2 | A API troca `app.usuario_id` no meio da transação e passa a ver o que a chefia vê. **Mitigado** no PR #13: ponto único em `auth/contexto.py`, valor só de `core.sessao_validar()`, regra do Semgrep para o resto do código. O banco continua confiando no processo da API (ver S1) | `app_api` como estagiária: `SELECT set_config('app.usuario_id', '<id da chefia>', true)` | S1 |
| A3 | O `app_worker` tem `SELECT` em `atendimento.contato` e política `USING (true)`. **Fechado** no PR #28: o worker lê só texto cifrado e não tem a chave privada (ADR 0005) | `SELECT * FROM atendimento.contato` como `app_worker` | I1, E5 |
| A4 | O dono das tabelas desliga o gatilho de imutabilidade | `ALTER TABLE auditoria.evento DISABLE TRIGGER evento_imutavel` como `app_migrator` | T1 |
| A5 | Telefone passava no `CHECK` do `detalhe`. **Corrigido** pela migration `0003` (29/11/2026) | `registrar(..., '{"motivo": "ligar 21 99999-0000"}')` | I3 |
| A6 | Quando um `CHECK` falha, o Postgres devolve a linha inteira no `DETAIL` do erro e grava no log do servidor ("Failing row contains (...)"), com o dado que se queria barrar. Achado durante a correção do A5; **corrigido** na mesma `0003`: `registrar()` recusa antes do `INSERT`, sem `DETAIL` | `registrar(..., '{"quem": "fulano@exemplo.invalid"}')` na `0001`: o e-mail aparece no `DETAIL` e no log | I3 |

A1 era falha de código e foi corrigida na migration `0002`; A5 e A6 foram corrigidos na `0003`. A2 foi mitigado no
PR #13 (ponto único e regra do Semgrep). A3 foi fechado no PR #28 pelo envelope assimétrico (ADR 0005): o worker cifra,
mas não decifra. A4 é limite conhecido do desenho, e o que o fecha é a âncora imutável (S5).

## Pendências, por semana

- **S2:** a matriz de autorização nas rotas do BFF (T3) entrou no PR #20, com a API de cards. Login OIDC (S2, S3, S5), o BFF esperar o Dex (D4)
  e os eventos de login (R1) entraram no PR #16. O IdP foi decidido no ADR 0002: Zitadel Cloud Free em homologação.
  Antes da equipe real faltam:
  - a governança da instância: duas contas administrativas dedicadas com passkey;
  - a política de login sem senha;
  - a avaliação jurídica da região `us1`.
- **Quando houver o domínio do mandato:** spike do Google Workspace (logout local, `hd`, ausência de `amr`/`acr`),
  saída dos vínculos antigos e revínculo antes da entrada da equipe completa (S3 e ADR 0002). A auditoria do vínculo
  entrou na migration `0008` (PR #21).
- **S3:** cifra do contato com envelope assimétrico e worker que só cifra (I1, A3) entrou no PR #28, com o ADR 0005;
  logs estruturados e inventário (R1, I10) entraram no PR #27;
  política de chaves.
- **S4:** Key Vault, TLS e `verify-full`, papéis pelo Terraform, deploy por OIDC (S4, I6, I8, E4, E7);
  `log_error_verbosity = terse` e `log_min_error_statement = panic` no Azure Postgres, logs no Log Analytics com
  retenção e acesso restrito (I10).
- **S5:** âncora diária da auditoria (T1); expurgo do `payload` e `ip_hash` com HMAC (I2); ALTCHA e rate limit (D1, I4).
