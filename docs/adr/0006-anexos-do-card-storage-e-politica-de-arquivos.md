# ADR 0006: Anexos do card — storage de objetos, cifra e política de arquivos

Data: 03/12/2026. Status: aceita. Revisa a regra 6 do `CLAUDE.md` e o item "Upload de arquivos" do [plano da Onda
0](../../plano/03-onda-0-plataforma-gabinete.md); reaproveita a cifra de envelope do [ADR 0005](0005-politica-de-chaves-e-cifra-do-contato.md);
atualiza o capítulo V5 (Arquivos) do ASVS e o [modelo de ameaças](../seguranca/ameacas-stride.md) (T10, T11, I13 a I15, D7, E8).

## Contexto

O plano deixou upload fora do v0 "para encolher a superfície de ataque". Com a Mesa em uso, a equipe passou a colar capturas
de tela e a anexar ofício em PDF no card, e a alternativa (links soltos no Drive) perde o controle de quem vê o quê. A regra
6 proibia a funcionalidade; ela passa a permitir **anexo de card** dentro de limites fechados, e continua proibindo
o resto (upload no formulário público, anexo em demanda de cidadão, qualquer formato fora da lista).

## Decisão

1. **Formatos: lista fechada, pelo conteúdo.** PNG, JPEG, WebP e PDF. Nunca SVG, HTML, GIF, HEIC, arquivo compactado nem
   executável. O tipo vale pelos **magic bytes** (`%PDF-` no byte 0, sem prefixo); o `Content-Type` e a extensão que o
   cliente mandou só são **conferidos**: tipo declarado diferente do detectado é recusado (415), e o `Content-Type` da
   resposta vem do banco (o detectado), nunca do cliente.
2. **Limites.** 10 MiB por arquivo (de entrada e de saída); 20 anexos por card; 60 envios por pessoa em 60 minutos; imagem
   de até 40 megapixels; lado maior de no máximo 4096 px na imagem guardada; miniatura de no máximo **96 px** no lado maior.
   Os tetos de tamanho, de card e de pessoa são conferidos **no banco** (migration `0016`); a API só falha mais cedo.
3. **Storage: objeto opaco e cifrado, fora do banco.**
   - **Azurite em dev** (emulador do Azure Blob) e **Azure Blob Storage** em staging e produção, atrás da interface
     `ProvedorDeStorage` (`colocar`, `ler`, `remover`, `listar`). O MinIO community foi descartado (fim de vida do
     repositório). O container é privado, sem acesso público, sem SAS e sem URL pré-assinada: **o navegador nunca fala com o
     storage**.
   - Chave do objeto: `anexos/<uuid aleatório>` e `anexos/<uuid>.mini`. O nome do arquivo nunca compõe o caminho.
   - Na S4 a API usa **identidade gerenciada** (`azure-identity` entra nesse PR) e a chave compartilhada da conta fica
     desligada; o host do storage entra na allowlist de saída (ASVS 13.2.4). Em dev, a chave local do Azurite vem de
     `infra/.env`.
4. **Cifra de envelope por anexo (ADR 0005, mesmo mecanismo).** Uma **DEK** de 32 bytes por anexo cifra o arquivo e a
   miniatura em **AES-256-GCM** (formato `0x01` + nonce de 12 bytes + texto cifrado + tag de 16 bytes). A DEK vai
   embrulhada em **RSA-OAEP-256** com o par do ADR 0005 e fica em `dek_cifrada` (versão em `chave_versao`).
   - **AAD:** `gabinete:mesa.anexo:v1` + `anexo_id` + `tarefa_id` + `chave_objeto` + a parte (`principal` ou `miniatura`),
     cada uma com 4 bytes de tamanho na frente. O objeto não troca de anexo, de card nem de parte.
   - O perfil `api` do provedor de chaves **embrulha e desembrulha** a DEK (na S4: `wrapKey` e `unwrapKey` do Key Vault).
     O `app_worker` não tem acesso à tabela: anexo não passa por ele.
   - **Separação por finalidade:** hoje o par RSA é o mesmo do contato e a separação está no AAD. Na S4 o Key Vault ganha
     **uma chave por finalidade** (contato e anexo), para a rotação de uma não mexer na outra.
5. **Ordem do envio (nada lento segura transação).** A transação do banco só abre depois de tudo isto:
   1. a sessão e a permissão de escrita na área (transação curta, fechada);
   2. o corpo lido **em streaming**, com teto: passou de 10 MiB, corta com 413 sem esperar o fim; e com prazo total de 60 s;
   3. o tipo pelos magic bytes e a conferência do tipo declarado;
   4. **imagem:** recodificada num **processo filho** (Pillow); **PDF:** conferência de estrutura (item 7);
   5. **antivírus** (ClamAV) sobre o que será guardado;
   6. SHA-256, DEK nova e cifra do arquivo e da miniatura.

   Só então abre a transação: `INSERT` sob RLS (o gatilho trava o card com o advisory lock 7003 e confere os tetos), os
   objetos vão ao storage com **prazo curto** (10 s, uma nova tentativa) e o `COMMIT`. Falhou qualquer passo: a transação
   volta e os objetos já gravados são removidos (melhor esforço). Um semáforo (2 por processo) limita quantos arquivos
   são processados ao mesmo tempo.
6. **Imagem: recodificar é a defesa.** O processo filho roda `python -I` (isolado), com **ambiente mínimo** (sem segredo
   do pai), `RLIMIT_AS` de 1,5 GiB, `RLIMIT_CPU` de 20 s e `RLIMIT_FSIZE` zero, comunicação só por stdin e stdout e
   tempo máximo de 25 s no pai. Nele: só o formato detectado é aceito (`formats=[...]`); o teto de pixels vale no
   cabeçalho, antes de decodificar; animação vira o primeiro quadro; a orientação do EXIF é aplicada **antes** de
   descartá-lo; a imagem nova nasce de `frombytes` (pixels, sem `info`), então saem **EXIF (GPS e aparelho), XMP,
   comentários, miniatura embutida, perfil ICC e qualquer byte depois do fim da imagem** (polyglot). Morte do filho,
   estouro de memória, de CPU ou de tempo viram "imagem inválida"; a API segue de pé. O perfil ICC removido pode mudar
   de leve as cores de foto em gama larga.
7. **PDF: heurística, dita como tal.** `%PDF-` no byte 0, `%%EOF` no fim, sem `/Encrypt` e sem `/JavaScript`, `/JS`,
   `/Launch`, `/EmbeddedFile`, `/RichMedia` e `/XFA` **fora dos fluxos** (`stream` ... `endstream`), com os escapes `#xx`
   dos nomes resolvidos. Dentro de fluxo comprimido (objetos em `ObjStm`) a conferência não enxerga. O PDF **não é
   recodificado**: ele sai sempre como `attachment`, nunca abre dentro do site, e seus metadados (autor, produtor) ficam.
8. **Antivírus: ClamAV obrigatório em staging e produção** (ASVS 5.0.0 V5.4.3, nível 2), pelo protocolo `INSTREAM` do
   clamd, **sem biblioteca nova**. **Falha fechada:** sem resposta, tempo esgotado, `ERROR` ou resposta estranha, o arquivo
   **não é guardado** (503 `antivirus_indisponivel`). Só o modo de dev pode desligar (`GABINETE_ANTIVIRUS_MODO=desligado`);
   a configuração recusa o modo desligado fora de dev. A assinatura detectada não vai para log nem para a resposta.
9. **Download só pelo BFF, sob RLS, sem texto claro não verificado.**
   - A transação só autoriza e lê a linha, e **fecha antes de falar com o storage**. A API baixa o objeto **inteiro**,
     desembrulha a DEK, decifra (a tag do GCM tem que fechar) e confere o SHA-256 do original **antes de mandar o primeiro
     byte**. Qualquer falha é a mesma resposta (500 `anexo_ilegivel`), e o log leva só o evento `anexo.integridade_falhou`.
   - Cabeçalhos: `Content-Type` do banco, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox;
     default-src 'none'`, `Cache-Control: no-store`. Imagem sai `inline`; PDF e `?baixar=1`, `attachment`. O nome vai em
     `filename*=UTF-8''<percent-encoded>` e o `filename` fixo é ASCII (`anexo-<8 hex>.<ext>`): nem aspas, nem quebra de
     linha, nem `/`, `\`, controle ou caractere bidirecional (RLO) saem no cabeçalho.
   - A CSP da tela não muda (`img-src 'self'`): a miniatura e a imagem são `<img src="/mesa/...">` do próprio BFF. Nada de
     `blob:` nem `data:`, e por isso não há pré-visualização feita no navegador.
10. **Remoção: o banco confirma primeiro.** `DELETE` e `COMMIT`; só depois o objeto e a miniatura saem do storage. Nunca existe
    linha viva apontando para arquivo já destruído. Se o storage falhar depois do `COMMIT`, sobra um **órfão cifrado, sob
    chave opaca**, com o evento `anexo.storage_limpeza_falhou`. Quem escreve na área remove (não há "só quem enviou").
11. **Auditoria só com ids, tipo e tamanho; nunca o nome.** `tarefa.anexo_incluir` e `tarefa.anexo_remover` saem do gatilho da
    tabela. `tarefa.anexo_baixar` é gravado por `mesa.anexo_auditar_download()` quando alguém abre o **original** de um anexo
    de card `restrito` (SECURITY INVOKER: quem não vê o card não gera evento nem descobre nada). Miniatura não audita, e
    card interno não gera evento de leitura.
12. **Conciliação de órfãos é manual.** `python -m gabinete_api.arquivos.conciliar` lista os objetos de `anexos/` sem linha no
    banco. Como o objeto vai ao storage antes do `COMMIT`, ele lê a lista, **espera** (padrão 120 s, mais que o prazo da
    transação) e só então compara com o banco: quem ainda não tem linha é órfão. Só apaga com `--apagar`.
13. **Retenção e LGPD.** O container de anexos **não usa WORM nem imutabilidade** (ao contrário da trilha de auditoria, ADR
    0004): remover precisa valer. A decisão sobre *soft delete* e prazo do container fica para a S4, com o jurídico (a
    retenção por nível ainda é pendência da [classificação](../dados/classificacao.md)). Restaurar o banco sem o storage
    deixa anexos sem objeto: a tela mostra 404 e o log registra `anexo.integridade_falhou`.
14. **Um lugar só para cada coisa.** Pillow só em `gabinete_api/arquivos/` (regra do Semgrep
    `gabinete-pillow-so-no-modulo-de-arquivos`); `cryptography` continua só em `gabinete_api/seguranca/` (por isso a cifra do
    anexo, `cifra_arquivo.py`, mora lá); na Web, nada de `createObjectURL`, `readAsDataURL` nem `blob:` (regra
    `gabinete-web-sem-blob-nem-data-url`).

## Dependências

| Pacote | Versão | Uso |
| --- | --- | --- |
| `pillow` | `13.0.0` | Só no processo filho de imagem |
| `azure-storage-blob` | `12.31.1` | `ProvedorAzureBlob` (e, por dependência, `azure-core`) |
| `azure-identity` | — | **Não entra agora.** Entra na S4, com a identidade gerenciada (a versão `1.27.1` tinha menos de 7 dias) |

Todas fixadas por versão exata, com mais de 7 dias de publicadas, e no `uv.lock`. Imagens de dev fixadas por digest:
`mcr.microsoft.com/azure-storage/azurite` e `clamav/clamav`. O Azurite roda como root dentro do container, mas com
`read_only`, `/tmp` em `tmpfs`, `cap_drop: [ALL]` e `no-new-privileges` (como usuário comum ele não consegue gravar o
banco de metadados no volume nomeado); só dev.

## Por quê

- **Recodificar em vez de "limpar":** remover metadados de um arquivo que entrou é lista negra; criar uma imagem nova só
  com os pixels é lista branca. Por isso o EXIF com GPS de um celular não vai para o card, e um HTML colado depois do `IEND`
  de um PNG não chega ao storage.
- **Processo filho em vez de thread:** decodificador de imagem é código nativo com histórico de falha de memória. Num
  processo à parte, com limites do sistema, o pior caso é o filho morrer.
- **Cifrar além do que o storage já faz:** a cifra do provedor protege o disco; a nossa protege contra quem lê o container
  (uma credencial vazada, um operador) sem ter a chave privada. É o mesmo princípio do contato (ADR 0005).
- **Corpo bruto, sem multipart:** o navegador envia o `File` direto, com o nome em `X-Nome-Arquivo` percent-encoded. A
  guarda de CSRF é por método e origem, não por tipo de corpo, e foi testada com `application/octet-stream` e `image/png`
  de origem cruzada (403) e da mesma origem (201).
- **Falha fechada no antivírus, mesmo custando disponibilidade:** anexo é conveniência; arquivo sem verificação em card de
  gabinete é o risco que o ASVS L2 manda não correr.

## Riscos residuais

- **PDF:** a heurística não é antivírus nem sandbox; o risco que sobra é o do leitor de PDF de quem baixa. Mitigação:
  `attachment` sempre, ClamAV, e a orientação de abrir só PDF que se reconhece.
- **Pillow e as bibliotecas nativas:** zero-day de decodificador continua possível. O filho limita memória, CPU, escrita e
  ambiente, mas **não** é um sandbox completo (sem seccomp nem rede isolada). Mitigação: versão fixa, `uv.lock`, Trivy no
  CI e atualização por prazo de correção (ASVS 15.1.1).
- **Documento de cidadão em card interno:** a tela avisa "Documento de cidadão só em card Restrito", mas não detecta o
  conteúdo. Card restrito herda a regra de quem vê (migration `0005`) e audita a abertura do original.
- **Qualidade da imagem:** JPEG e WebP são recodificados com perda (qualidade 85). Para guardar o original exato, anexar PDF.
- **Disponibilidade:** o envio depende de ClamAV e do storage no ar; sem eles o envio falha (e nada é guardado). A leitura
  não depende do antivírus.
- **Órfãos:** o objeto vai ao storage antes do `COMMIT`; se o próprio `COMMIT` falhar, o objeto fica sem linha, cifrado e
  com chave opaca, até a conciliação.
- **Assinaturas do ClamAV** precisam de acesso de saída para se atualizar (allowlist da S4).
- **Imagens de dev com achado conhecido (03/12/2026).** O Trivy 0.76.2 (HIGH e CRITICAL, só com correção publicada)
  achou 7 HIGH na imagem do Azurite 3.38.0 (Alpine 3.23.8: `busybox` e `ssl_client` com CVE-2026-140044; `libcrypto3` e
  `libssl3` com CVE-2026-107494 e CVE-2026-124709) e 1 HIGH na do ClamAV 1.5.5 (`libzstd1`, CVE-2026-124851). As correções
  já saíram nos repositórios das distribuições, mas ainda não nas imagens fixadas por digest. Para o Azurite fica aceito:
  ele só existe no compose de **dev** (em staging e produção o storage é o Azure Blob), sem porta publicada, com dados
  sintéticos, `read_only`, `cap_drop: [ALL]` e `no-new-privileges`. O ClamAV também roda assim em dev, mas é obrigatório
  em staging e produção: lá o digest precisa estar sem HIGH ou CRITICAL com correção publicada no prazo do ASVS 15.1.1,
  e isso entra nas pendências da S4. A imagem da API, que é a que o CI varre, ficou com 0 achados, inclusive `pillow`
  13.0.0, `azure-storage-blob` 12.31.1 e `azure-core` 1.41.0. Reavaliar ao trocar o digest de qualquer uma das duas.

## Consequências

- Migration `0016` (`mesa.anexo`): metadados, tetos, RLS e auditoria; sem `UPDATE`, sem acesso do `app_worker`.
- API: `GET`, `POST` e `DELETE` em `/mesa/cards/{id}/anexos`, `GET .../arquivo` e `GET .../miniatura`; `anexos_total` na
  listagem de cards. `contexto_do_usuario` ganhou o par `SessaoDeTrabalho`, que abre a transação sob demanda (rota lenta
  não segura conexão enquanto processa arquivo).
- Web: bloco "Anexos" no detalhe do card (botão, arrastar e soltar, `Ctrl+V`, miniatura, visualizador em `<dialog>`,
  download seguro de PDF) e o clipe com a contagem no cartão do quadro.
- Compose: `azurite` e `clamav`. A API não depende do ClamAV para subir: sem ele, o envio responde 503.
- A foto de perfil (ADR 0007) reaproveita este pipeline (corpo em streaming, magic bytes, processo filho, ClamAV) e o
  mesmo container, sob `avatares/<uuid>`, **sem** cifra de envelope: é a única exceção a este ADR. Fica fora desta
  política de anexos, e a regra 6 a cita à parte.
- Pendências da S4: identidade gerenciada no storage, chave por finalidade no Key Vault, allowlist de saída (storage e
  atualização do ClamAV), política de *soft delete* e retenção do container, TLS e um digest do ClamAV sem HIGH nem
  CRITICAL com correção publicada.
