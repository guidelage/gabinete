# ADR 0002: IdP gerenciado via OIDC: Zitadel Cloud Free agora, Google Workspace quando houver domínio

Data: 29/11/2026. Status: aceita. Substitui a hipótese do plano (Entra ID Free sujeito ao spike de 01/12) para
homologação e pré-lançamento. Depende do [ADR 0003](0003-rls-e-papeis-sem-superpoderes.md) e do
[ADR 0004](0004-trilha-de-auditoria-imutavel.md), que continuam valendo sem mudança.

## Decisão

1. **O IdP de homologação e pré-lançamento é o Zitadel Cloud Free**, numa instância dedicada ao gabinete
   (`https://gabinete-dev-yqjo3e.us1.zitadel.cloud`). Motivos:
   - custo zero e sem cartão;
   - não exige domínio próprio nesta etapa;
   - passkeys (WebAuthn) sem trava de licença;
   - OIDC completo, com `end_session_endpoint`.

   O Dex continua só no desenvolvimento local (`infra/compose.yaml`).
2. **A migração para o Google Workspace (OIDC) é planejada, não opcional.** Ela acontece quando o domínio institucional
   do mandato for contratado e as contas Google da equipe existirem. Preferência: antes de a equipe completa entrar em
   produção, para que o revínculo seja de poucas pessoas e não um recadastro em massa.
3. **O IdP só autentica.** Papéis, áreas, RLS, sessão e auditoria ficam no PostgreSQL. A pessoa é o vínculo
   `(emissor, sub)` em `core.identidade_externa`. Nenhuma claim do IdP decide autorização: nem grupo, nem papel, nem
   e-mail.
4. **Trocar de IdP é configuração mais revínculo.** Na troca mudam as variáveis `GABINETE_OIDC_*` e entram os vínculos
   novos. Código, políticas e migrations não mudam.

### Configuração do Zitadel derivada do spike

| Item | Valor | Por quê |
| --- | --- | --- |
| Tipo de aplicação | Web, cliente **confidencial**, autenticação `client_secret_basic` | O segredo fica no BFF (Key Vault fora de dev, S4); o navegador nunca vê token |
| Fluxo | Authorization code + PKCE **`S256`** | O BFF só envia `S256` e recusa IdP que anuncie PKCE sem ele; o discovery do Zitadel anuncia só `S256` |
| `GABINETE_OIDC_EMISSOR` | `https://gabinete-dev-yqjo3e.us1.zitadel.cloud` | Igual ao `issuer` do discovery e ao `iss` do token, sem barra final |
| `GABINETE_OIDC_URL_INTERNA` | vazio | Fora do compose, servidor e navegador alcançam o mesmo endereço |
| `GABINETE_OIDC_ESCOPOS` | `openid` | Minimização: o BFF não usa nome nem e-mail do IdP |
| `GABINETE_OIDC_CLAIM_USUARIO` | `sub` | Identificador opaco e imutável do usuário no Zitadel. O Zitadel não emite `oid` |
| `aud` e `azp` | sem configuração extra | O Zitadel manda `aud` com duas entradas (Client ID e Project ID) e `azp`. O BFF exige o client_id em `aud` e, com mais de uma audiência, `azp` igual ao client_id |
| `GABINETE_OIDC_AMR_EXIGIDO` | `'["mfa"]'` | No login com passkey o token trouxe `amr: ["user", "mfa"]` |
| `GABINETE_OIDC_ACR_EXIGIDO` | vazio | O Zitadel não emitiu `acr`; exigi-lo travaria todo login |
| `GABINETE_OIDC_ALGORITMOS` | padrão (`RS256`, `ES256`, `PS256`, `EdDSA`) | O token veio em `RS256`; o discovery anuncia também `EdDSA` e ES/RS de outros tamanhos |
| Redirect URI | `{GABINETE_ORIGEM_PUBLICA}/auth/callback`, exata | É o que o BFF envia |
| Post-logout redirect URI | `{GABINETE_ORIGEM_PUBLICA}/`, exata | O logout abre o `end_session_endpoint` com `client_id` e `post_logout_redirect_uri` (RP-Initiated Logout) |

Em homologação, origem e redirect são `https` (o `config.py` recusa `http` fora de dev).

## Por quê

- **A portabilidade é do desenho, não da promessa.** O BFF fala OIDC padrão e guarda tudo do lado do servidor:
  - `state`, `nonce` e `code_verifier` ficam em `core.login_pendente`;
  - tokens são descartados no callback;
  - o navegador só leva o cookie de sessão `__Host-`.

  Quem pode o quê sai de `app.minhas_areas()` e `app.tem_papel()`, no banco, a partir do `usuario_id` resolvido por
  `core.identidade_resolver(emissor, sub)`. Por isso, trocar de IdP não mexe em autorização.
- **O vínculo já suporta a transição.** `UNIQUE (usuario_id, emissor)` permite uma pessoa ter, ao mesmo tempo, um
  vínculo com o Zitadel e outro com o Google. `UNIQUE (emissor, sub)` impede que um `sub` aponte para duas pessoas.
  O BFF só aceita o emissor configurado, então o vínculo do IdP antigo não vale depois da troca (S3).
- **O spike cobriu os pontos que o plano exigia do IdP** (seção "Spike da S1"), exceto a governança:
  - passkey de ponta a ponta;
  - login OIDC do BFF, com code, PKCE e cliente confidencial;
  - claims de método de autenticação;
  - logout no IdP.

  O dono da instância segue em aberto (Consequências).
- **O Entra ID Free ficou para trás por risco, não por teste.** O plano registra relatos de login com passkey falhando
  em tenant Free (AADSTS135016) e a dúvida sobre exigir passkey sem Conditional Access pago. Este ADR não se apoia em
  teste no Entra.

## Alternativas avaliadas

| Opção | Domínio próprio | Custo | Passkeys | Logout no IdP | Situação |
| --- | --- | --- | --- | --- | --- |
| **Zitadel Cloud Free** | Não exige agora | Zero, sem cartão | Sim, sem trava de licença; `amr` com `mfa` comprovado no spike | Sim (`end_session_endpoint`, testado) | **Escolhido** para homologação e pré-lançamento |
| **Google Workspace / Cloud Identity** | **Exige** (domínio verificado) | Workspace é pago por usuário; Cloud Identity tem edição gratuita | Contas Google aceitam passkey; exigir passkey é política do console de administração | **Não**: o discovery do Google não anuncia `end_session_endpoint` | **Destino**, quando houver o domínio do mandato e as contas da equipe |
| **Microsoft Entra ID Free** | Não exige (domínio `onmicrosoft.com`) | Zero no Free | A documentação diz que sim, mas há relatos de AADSTS135016 no Free; forçar "só passkey" usa Conditional Access, que o plano não assume no Free | Sim | Descartado como primeiro passo: risco aberto e sem spike executado |
| **Keycloak self-hosted** | Exige endereço público com TLS | Infra própria (o plano estima +R$ 157 a R$ 180 por mês em produção) e +1 semana na S2 | Sim, sem licença | Sim | Descartado: fica fora do caminho crítico (CLAUDE.md) e operar o IdP vira superfície nossa para provar no portão |

As linhas do Google, do Entra e do Keycloak vêm do plano e da documentação pública. O único IdP testado de ponta a ponta
contra o BFF foi o Zitadel.

## Consequências / limites conhecidos

- **Plano gratuito tem limites.** Antes de pôr a equipe, conferir e registrar no runbook:
  - os limites vigentes do Zitadel Cloud Free (usuários, requisições, retenção de eventos);
  - o que acontece quando são atingidos.

  Não há SLA contratado. Uma queda do IdP impede login novo; as sessões abertas e o logout local seguem funcionando
  (D4).
- **Governança da instância (ponto 5 do spike, pendente):**
  - a instância pertence ao gabinete, com **duas contas administrativas dedicadas**, ambas com MFA por passkey;
  - nunca a conta pessoal de quem desenvolve, e nenhuma conta administrativa usada para entrar no sistema;
  - o segredo do cliente é nível Segredo ([classificação](../dados/classificacao.md)): fora do repositório, rotacionado
    se exposto, no Key Vault a partir da S4.
- **Política de login do Zitadel é parte do controle.** O BFF prova que houve MFA (`amr` com `mfa`), não que o fator foi
  passkey. "Só passkey" depende de a política de login da instância não oferecer senha, e isso se confere na própria
  instância a cada mudança.
- **Região da instância:** o nome `us1` indica hospedagem nos EUA. Hoje só há usuário sintético (`teste-gabinete`).
  Antes de cadastrar a equipe real (nome e e-mail), avaliar com o jurídico a transferência internacional desses dados,
  ou antecipar a migração para o Google.
- **Revínculo na migração para o Google:** cada pessoa ganha um vínculo novo
  `('https://accounts.google.com', <sub do Google>)`, cadastrado pelo admin de identidade. Depois a configuração troca,
  e o vínculo do Zitadel deixa de valer. Limites de hoje:
  - a aplicação não tem `DELETE` em `core.identidade_externa`: os vínculos antigos ficam inertes até uma rotina de
    limpeza decidida à parte;
  - **resolvido na migration `0008`:** todo vínculo deixa rastro, inclusive em lote e sem usuário na transação
    (`identidade.vincular`, `identidade.alterar`, `identidade.desvincular`, `identidade.truncar`). O evento leva o id do
    vínculo, o usuário, o emissor, os nomes dos campos alterados e o papel de banco que rodou o comando, nunca o `sub`.
- **O Google muda três coisas na configuração** (a conferir num spike próprio antes da troca):
  - **Logout:** o Google OIDC não oferece `end_session_endpoint`. O logout encerra a sessão no BFF, apaga o cookie e
    manda `Clear-Site-Data: "cookies", "storage"`, mas a sessão Google continua no navegador. Em computador
    compartilhado, a pessoa precisa sair da conta Google.
  - **Força da autenticação:** não contar com `amr`/`acr` no ID token do Google. Se não vierem, o MFA passa a ser
    garantido pela política do Workspace (verificação em duas etapas obrigatória, passkey), e não pelo BFF. A
    configuração fica `GABINETE_OIDC_AMR_EXIGIDO` vazio.
  - **Domínio:** `GABINETE_OIDC_HD` igual ao domínio do mandato, para recusar contas Google de fora.
- **Mix-up entre IdPs** (ASVS 10.2.2) continua não se aplicando: o BFF fala com um IdP por vez. Se um dia aceitar dois ao
  mesmo tempo, este ADR precisa ser revisto.
- O plano (`plano/03-onda-0-plataforma-gabinete.md`, ajuste de 29/11) e o CLAUDE.md já refletem esta decisão. A
  análise do Entra de 28/11 fica no plano como histórico.

## Evidência

Spike contra a instância Zitadel Cloud Free, com o usuário sintético `teste-gabinete` e a passkey `Windows Hello PC`,
sem dado real:

- **Discovery:**
  - `issuer`: `https://gabinete-dev-yqjo3e.us1.zitadel.cloud`;
  - `code_challenge_methods_supported`: `["S256"]`;
  - `id_token_signing_alg_values_supported`: `EdDSA`, `RS256`, `RS384`, `RS512`, `ES256`, `ES384`, `ES512`;
  - `token_endpoint_auth_methods_supported`: `none`, `client_secret_basic`, `client_secret_post`, `private_key_jwt`;
  - `end_session_endpoint`: `https://gabinete-dev-yqjo3e.us1.zitadel.cloud/oidc/v1/end_session`.
- **Login e callback:** PKCE `S256`, cliente confidencial (`client_secret_basic`) e validação de assinatura (`RS256`),
  `iss`, `aud`, `exp`, `iat` e `nonce`, todos aprovados.
- **Claims do ID token:**
  - `sub`: opaco, numérico, 18 caracteres;
  - `oid` e `tid`: ausentes;
  - `aud`: duas entradas (Client ID e Project ID), com `azp`, `client_id`, `at_hash`, `iat` e `sid`;
  - `amr`: `["user", "mfa"]` no login com passkey;
  - `acr`: ausente.
- **Logout:** redirecionamento ao `end_session_endpoint` com `post_logout_redirect_uri`, validado de ponta a ponta.

Testes que cobrem o comportamento do BFF usado acima (`apps/api/tests/`):

- `unit/test_oidc.py`:
  - `test_aud_em_lista_com_azp_certo_passa`
  - `test_id_token_com_claim_errada_e_recusado` (inclui `azp` ausente com mais de uma audiência)
  - `test_amr_e_acr_desligados_por_padrao_e_exigidos_quando_configurados`
  - `test_idp_que_anuncia_pkce_sem_s256_e_recusado`
  - `test_hd_do_google_workspace_quando_configurado`
  - `test_logout_no_idp_so_quando_ele_anuncia_end_session`
- `integration/test_login_banco.py`:
  - `test_login_completo_cria_sessao_e_audita`
  - `test_logout_com_end_session_do_idp_devolve_a_url_dele`
  - `test_logout_revoga_a_sessao_apaga_cookie_e_limpa_o_navegador`

Rastro do revínculo (`db/tests/test_identidade_auditoria.py`, migration `0008`):

- `test_vincular_pelo_admin_de_identidade_e_evento_da_pessoa`
- `test_vincular_sem_usuario_na_transacao_e_evento_de_servico_com_o_papel`
- `test_revinculo_em_lote_para_um_segundo_emissor`
- `test_trocar_o_sub_registra_so_o_nome_do_campo`
- `test_desvincular_pelo_dono_deixa_rastro`
