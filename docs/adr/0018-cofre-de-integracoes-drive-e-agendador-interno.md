# ADR 0018: Cofre de Integrações, Google Drive na Pasta Raiz e Agendador interno

Data: 13/12/2026. Status: aceita. PR #66, migration `0047`. Mantém a cifra em repouso
([ADR 0005](0005-politica-de-chaves-e-cifra-do-contato.md)), papéis sem superpoderes
([ADR 0003](0003-rls-e-papeis-sem-superpoderes.md)), a trilha de auditoria
([ADR 0004](0004-trilha-de-auditoria-imutavel.md)), o worker fechado ([ADR 0009](0009-worker-alertas-de-sla-e-retencao.md)),
o OAuth2 do Google ([ADR 0017](0017-agenda-google-calendar-meet-e-mural-oficial.md)) e a CSP cirúrgica
([ADR 0014](0014-csp-style-src-attr-e-motion.md)). **Interage com a regra 6 do `CLAUDE.md`**: nenhum canal novo liga sozinho
(o modo do WhatsApp continua uma variável de ambiente, por causa do aval jurídico), o Drive só lê e vincula documentos
**institucionais** da Pasta Raiz do gabinete, e o agendador nasce com as três rotinas **pausadas**.

## Decisão

1. **Cofre de Integrações (`core.integracao_config`).** Chaves e configurações de conector salvas pela interface ficam SÓ
   cifradas: o mesmo envelope do ADR 0005 (DEK por linha, AES-256-GCM, AAD `gabinete:core.integracao_config:v1` + nome da
   chave, DEK embrulhada em RSA-OAEP-256). A lista de chaves é **fechada** e vive em dois lugares que um teste obriga a ser
   iguais: `core.cofre_conector`/`core.cofre_sensivel` (banco, com `CHECK` na tabela) e o catálogo da API.
   - **Gestão** (listar, gravar, remover): só `chefia` e `deputado`, por funções `SECURITY DEFINER` (`core.cofre_*`); o
     `app_api` não tem permissão alguma na tabela. A auditoria leva o **nome** da chave e do conector, nunca o valor nem a
     máscara.
   - **`GET` nunca devolve segredo.** Resposta: `configurado`, `origem` (`cofre`, `env` ou `nenhuma`), `mascara` (`••••` e os
     últimos 4 caracteres; para valor não sensível, o próprio valor), `atualizado_em` e `atualizado_por`.
   - **Precedência segura:** valor no Cofre → variável de ambiente (`infra/.env`) → nada. Sem linha no Cofre o processo usa
     exatamente o `Settings` do ambiente (zero regressão em teste e CI). Com linha, a API monta um `Settings` efetivo
     (validado de novo; se a combinação for inválida, ele é ignorado e o do ambiente vale) e o troca **na hora** no processo;
     as outras réplicas o recarregam em até 20 s.
   - **Resolução em runtime:** `core.cofre_resolver()` devolve só texto **cifrado** (para a pessoa ativa ou para o caminho
     de serviço); abrir o envelope exige a chave privada, que só a API tem. O worker (perfil `worker`) nunca decifra.
2. **Google Drive reaproveita o OAuth2 cifrado de cada pessoa** (`core.integracao_google`). O consentimento do Drive é
   **opcional** (`/integracoes/google/autorizar?drive=1` soma `drive.readonly` e `drive.file`; sem o parâmetro, nada muda).
   Todas as chamadas levam `supportsAllDrives=true` e `includeItemsFromAllDrives=true` (funciona com pasta compartilhada de
   Gmail hoje e Drive Compartilhado do Workspace amanhã). A API trabalha **estritamente dentro da Pasta Raiz**
   (`drive_pasta_raiz_id`, no Cofre ou no ambiente): listar, buscar, vincular e importar conferem que o arquivo descende da
   raiz (cadeia de pais, no máximo 8 níveis) e recusam o resto, inclusive o que está no Drive pessoal.
   - **Sem `blob:`.** O que vai à conversa da Consulta30 é metadado mais o **texto exportado** (Docs, Sheets e texto
     simples), limitado a 20 000 caracteres e tratado como DADO. O card guarda só o link `https://drive.google.com/` ou
     `https://docs.google.com/` e o nome (`mesa.card_drive_anexo`, com `CHECK` no banco); a visibilidade é a do card.
3. **Agendador interno.** O **relógio é o worker** (`app_notificador`), a **execução é da API** (que tem as chaves e o
   motor). O worker ganha DUAS funções de `core` (`agendamento_reservar` e `agendamento_concluir`, além das seis de `mesa`
   do ADR 0009/0010) e o `USAGE` do schema `core`; nenhuma tabela. Reservar usa `FOR UPDATE SKIP LOCKED` e um lease de 10
   minutos (sem execução dupla, mesmo com réplicas; worker morto devolve a rotina ao relógio). O worker chama
   `POST /integracoes/agendamentos/interno/{rotina}` com `X-Agendador-Token` (comparação em tempo constante, mínimo de 24
   caracteres, 503 sem token), fora da guarda de CSRF como o `coleta-automatica`, e conclui com o status e o resumo.
   - Rotinas: `coleta_redes` (inscritos do YouTube dos canais e concorrentes, com a chave do Cofre; Instagram, TikTok e X
     seguem pelo coletor externo), `radar_rss` (feeds de `social.fonte_radar`) e `automacoes_avaliar` (gatilhos periódicos
     do PR #64). As três nascem **pausadas**.
4. **Anti-burocracia.** Respostas rápidas do Disk30 (`atendimento.resposta_rapida`, texto institucional da equipe), importação
   em lote de CSV para um Grupo do CRM30 (mesma cifra, mesma deduplicação por HMAC e mesma auditoria agregada do CRM30; a
   planilha nunca é gravada) e fontes do Radar e perfis monitorados editáveis na interface.
   - **CSV:** UTF-8 ou Latin-1, até 2 MiB e 2 000 linhas; célula que começa com `=`, `+`, `-` ou `@` é neutralizada; nada
     da planilha vai a log ou auditoria (só contagens).
   - **RSS:** só `https://`, sem credencial na URL, porta 443, e o host precisa resolver SOMENTE para endereços públicos,
     conferido ao salvar e de novo a cada busca; sem redirecionamento; resposta com teto; XML sem `DOCTYPE` nem `ENTITY`.

## Consequências

- Trocar uma chave deixa de exigir reiniciar o container nem editar `infra/.env`; quem tem `chefia` ou `deputado` passa a
  poder substituir um segredo do mandato. A mitigação é a trilha (quem e quando, sem o valor) e a remoção a qualquer
  momento. Fora do Cofre, as variáveis de ambiente seguem valendo.
- O worker deixa de ser "só seis funções de `mesa`": são oito funções (seis de `mesa`, duas de `core`). A matriz de
  privilégios (`db/tests/matriz_privilegios.json`) e o teste do notificador travam isso.
- Risco residual: DNS que muda entre a conferência e a conexão (rebinding) numa fonte RSS. Mitigado por resolver de novo a
  cada busca, sem redirecionamento e por rodar a API sem rota para a rede interna em produção (S4).
