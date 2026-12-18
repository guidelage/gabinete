# ADR 0005: Política de chaves e cifra do contato do cidadão (envelope assimétrico)

Data: 02/12/2026. Status: aceita. Fecha o achado A3 e a pendência I1 do [modelo de ameaças](../seguranca/ameacas-stride.md);
detalha o requisito V11 do plano (AES-256-GCM de campo, HMAC no índice cego, Key Vault).

## Decisão

1. **Envelope por contato, assimétrico.** Para cada contato (`atendimento.contato`):
   - uma **DEK** aleatória de 32 bytes cifra cada campo (nome, telefone, e-mail) em **AES-256-GCM**;
   - a DEK vai **embrulhada com a chave pública RSA-3072** da versão atual, em **RSA-OAEP com SHA-256 e MGF1-SHA-256,
     sem label** (o `RSA-OAEP-256` do Azure Key Vault), e fica em `dek_cifrada` (384 bytes);
   - a versão do par RSA fica em `chave_versao`.
2. **Quem cifra não decifra (fecha o A3).**
   - O **worker** (S5) recebe só a chave pública e a chave do índice (perfil `worker` do provedor): grava, mas não
     consegue abrir nada, nem o que ele mesmo gravou. Comprometer o worker não expõe os contatos já gravados.
   - A **API** decifra só depois de `atendimento.ver_contato()`, que confere a área ou o motivo e grava `contato.ver`
     **antes** de devolver a linha cifrada (serviço `ler_contato()`). Na S4, o desembrulho vira o `unwrapKey` do Key
     Vault: a chave privada nunca sai do cofre.
3. **Formato do campo cifrado:** `0x01` (versão do formato) + nonce aleatório de 12 bytes + texto cifrado + tag de 16
   bytes. Texto vazio ou só espaços é recusado antes de cifrar, então todo campo tem **30 bytes ou mais**; a migration
   `0013` confere o tamanho mínimo e o byte de versão.
4. **AAD** (dados associados, autenticados mas não cifrados): `gabinete:atendimento.contato:v1` seguido de
   `contato_id`, `demanda_id` e o nome da coluna, **cada parte com o tamanho em 4 bytes na frente** (sem ambiguidade de
   delimitador). Um campo não pode ser trocado de coluna, de linha nem religado a outra demanda. O worker gera o `id`
   do contato antes do `INSERT`, porque ele entra no AAD.
   - **`chave_versao` fica fora do AAD dos campos, de propósito.** Se entrasse, a rotação por reembrulho puro (só a
     DEK muda de embrulho) quebraria a leitura por AAD divergente. A versão já está amarrada pelo próprio embrulho: uma
     DEK embrulhada para a versão 1 só abre com a privada da versão 1.
5. **Índice cego** para a busca exata ("essa pessoa já tem demanda?"): **HMAC-SHA-256** com uma **chave separada**
   (32 bytes, versão em `indice_versao`), sobre `campo|valor normalizado` (`telefone|...` ou `email|...`), para que o
   mesmo texto nunca dê o mesmo índice nos dois campos.
   - Telefone em **E.164** (`+55` + DDD + número). Formatos aceitos, todos com o mesmo resultado:
     - nacional: `(21) 99999-9999` e `21999999999`;
     - com o 0 de longa distância: `021 99999-9999`;
     - com o código do país: `5521999999999` e `+55 21 99999-9999`;
     - fixo de 10 dígitos: `(21) 3333-4444`.

     DDD sem zero; celular com 9 dígitos começando em 9; fixo com 8 começando em 2 a 5. O DDD 55 não se confunde com
     o código do país (`(55) 99876-5432` dá `+5555998765432`). Código de operadora, número estrangeiro e vazio são
     recusados.
   - E-mail: NFKC, sem espaços nas pontas e em minúsculas (o `+sufixo` é mantido: é outro endereço para o provedor).
   - Telefone e e-mail são gravados já normalizados.
6. **Toda falha de decifragem é uma só:** chave errada, AAD divergente, tag, nonce ou texto adulterados, byte de versão
   desconhecido, blob curto ou falha no desembrulho viram `CifraInvalida`, com a mesma mensagem fixa e sem causa
   encadeada. No log, o evento `contato.decifrar_falhou` leva só o tipo do erro ([inventário de
   logs](../seguranca/inventario-de-logs.md)). O contato em claro não aparece em `repr`, traceback ou log.
7. **Um lugar só para a cifra.** Todo o código fica em `apps/api/src/gabinete_api/seguranca/`, sem dependência de
   FastAPI; vai para `packages/py/` quando o worker existir (S5). A regra do Semgrep `gabinete-cripto-so-no-modulo`
   barra `cryptography` em qualquer outro arquivo da aplicação. Dependência: `cryptography==50.0.2`, publicada em
   30/09/2026, que já vinha no lock pelo Authlib e pelo joserfc e agora é direta.

## Chaves

| Chave | Tamanho | Quem tem | Versão na linha | Rotação |
| --- | --- | --- | --- | --- |
| Par RSA do embrulho (pública) | RSA-3072 ou mais | worker e API | `chave_versao` | Versão nova; reembrulhar a DEK de cada linha |
| Par RSA do embrulho (privada) | RSA-3072 ou mais | só a API (Key Vault na S4) | `chave_versao` | Sai depois que nenhuma linha usa a versão |
| Chave do índice cego | 32 bytes | worker e API | `indice_versao` | Versão nova; recalcular os índices a partir do texto decifrado |

- **Várias versões ativas ao mesmo tempo.** O provedor carrega todas as versões presentes: a **escrita** usa sempre
  a versão atual (`GABINETE_CONTATO_CHAVE_ATUAL` e `GABINETE_CONTATO_INDICE_ATUAL`); a **leitura** usa a versão gravada
  na linha. Isso dá a janela de rotação sem indisponibilidade.
- **Rotação do par RSA, sem recifrar os campos:**
  1. sobe a versão nova, que vira a atual (as duas ficam ativas);
  2. cada linha é reembrulhada: a DEK abre com a privada antiga e é embrulhada com a pública nova; `chave_versao`
     passa de 1 para 2, e os campos cifrados não mudam (`reembrulhar()`, testado de 1 para 2, decifrando só com a 2);
  3. quando nenhuma linha usa mais a versão antiga, a privada dela sai.
- **Rotação da chave do índice:** exige decifrar e recalcular todos os índices, num job com privilégio próprio. O job e o
  `GRANT UPDATE` para ele entram na S4 ou na S5, com a função de rotação deste PR.
- **Provedor de chaves** (`ProvedorDeChaves`):
  - `ProvedorLocal`, para dev: lê do ambiente (em dev, `infra/.env`, fora do Git). As chaves são geradas por
    `python -m gabinete_api.seguranca.gerar_chaves_dev`, que nunca imprime chave e recusa sobrescrever uma versão;
  - o provedor do Azure Key Vault, na S4, com a mesma interface: chave pública exportada para o worker e `unwrapKey`
    na API, com identidade gerenciada.

  Configuração inválida falha fechado, e a mensagem cita a variável, nunca o valor. O perfil `worker` não aceita chave
  privada, nem por construção.

## Por quê

- **RSA-OAEP-256 em vez de X25519/ECIES:** o Key Vault desembrulha com RSA-OAEP-256 dentro do cofre, sem a chave
  privada sair de lá. Com X25519, que o Key Vault não oferece, a privada ficaria na memória da API.
- **Envelope em vez de RSA direto nos campos:** o RSA só cifra alguns bytes. A DEK por contato também permite rotacionar
  o embrulho sem recifrar os campos.
- **AES-GCM com nonce aleatório:** são 3 campos por contato com uma DEK nova por contato, muito longe do limite de
  colisão do nonce de 96 bits.

## Riscos residuais

- **Índice cego:** quem tiver a chave do índice e o banco consegue **confirmar** se um telefone está cadastrado, porque
  são poucos os telefones possíveis (força bruta offline). A chave fica só no worker e na API, e na S4 vai para o Key
  Vault.
- **Memória:** o Python não apaga com garantia a DEK nem o texto claro da memória depois do uso.
- **Quem controla a API** pode chamar `ver_contato()`, mas cada leitura fica na trilha de auditoria, com o ator e o
  motivo.
- **Mascaramento por papel:** pela matriz do plano, estagiário e outras áreas veem o contato mascarado. `ver_contato()`
  já recusa quem não é do atendimento (ou da chefia sem motivo), mas o mascaramento do estagiário do atendimento entra
  com a rota e a tela de atendimento, que ainda não existem.
- **Sem consumidor ainda:** nenhuma rota HTTP lê contato; o worker que grava é da S5. Este PR entrega o formato, o
  módulo, o serviço e os testes de ponta a ponta.

## Canário da chave e linha ilegível (PR #87)

- **Canário na subida:** a migration `0056` cria `core.cifra_canario`, uma linha por `chave_versao`: uma DEK de envelope
  próprio (AAD `gabinete:core.cifra_canario:v1` + versão), embrulhada com a chave pública, e um texto de verificação
  constante cifrado com ela. Nada fica em claro; abrir exige a chave privada. A API (e só ela: o worker não tem chave
  privada nem a tabela) abre o canário da versão atual ao subir. Se não abrir, **a API não sobe**
  (`ChaveCifraIncompativel`).
- **Primeira subida de uma versão** (instalação nova, upgrade de um banco que já tem dados, ou chave nova depois de
  rotação): antes de gravar, a API confere uma amostra do que já está cifrado (até 5 linhas de `crm.pessoa`,
  `atendimento.contato` e `atendimento.conversa`, só a DEK embrulhada) com o conjunto de chaves carregado. Se não abrir,
  aborta **sem** gravar: um canário gravado com a chave errada validaria a chave errada. A gravação é idempotente
  (`ON CONFLICT DO NOTHING` e releitura), então `api` e réplicas subindo juntas não brigam.
- **Rotação:** a linha de uma versão é imutável. Aposentar a chave privada antiga só depois de reembrulhar o que está
  na versão antiga; a subida avisa (aborta) se ainda houver dado nela.
- **Linha ilegível:** uma linha que não decifra não derruba a listagem. CRM30 e Disk30 devolvem `200` com
  `cifra_invalida: true` naquela linha (sem nome nem contato), log `critical` só com o id técnico e a versão da chave, e a
  tela mostra o rótulo. Editar uma pessoa ilegível é recusado: recifrar a partir de campos vazios apagaria o que ainda
  se recupera com a chave certa.
- **Fora do canário:** a chave HMAC do índice cego não é verificada (o banco não guarda o texto claro para recalcular o
  índice).

## Consequências

- A migration `0013` adiciona `dek_cifrada` e `indice_versao` e confere o formato do envelope:
  - tamanho mínimo e byte de versão dos campos;
  - índice existe se e só se o campo existir;
  - pelo menos um campo;
  - versões maiores que zero.

  RLS e GRANTs não mudam: o `app_api` continua sem `SELECT` e o `app_worker` continua com `INSERT` e `SELECT`, agora só
  de texto cifrado.
- Pendências da S4: provedor do Key Vault (chave RSA-HSM ou RSA de 3072 bits, `unwrapKey` com identidade gerenciada),
  chave do índice como segredo do Key Vault e job de rotação.
