# ADR 0007: Perfil — nome de exibição, foto de avatar e atalho para a conta no IdP

Data: 04/12/2026. Status: aceita. Estende a regra 6 do `CLAUDE.md` (a foto de perfil é o segundo arquivo que o sistema
aceita), reaproveita o pipeline do [ADR 0006](0006-anexos-do-card-storage-e-politica-de-arquivos.md) sem a cifra de envelope,
mantém a fronteira do [ADR 0002](0002-idp-gerenciado-via-oidc.md) (papéis e áreas no PostgreSQL, nunca no IdP) e preserva a
regra E3 do [modelo de ameaças](../seguranca/ameacas-stride.md) (ninguém altera o próprio nome institucional).

## Contexto

Hoje a equipe se enxerga por iniciais e pelo nome do cadastro (`core.usuario.nome`), que é institucional e vem do
administrador. A equipe pediu duas coisas simples: poder escolher como aparece (um nome de exibição) e ter uma foto, para
achar rápido quem é quem num quadro com várias pessoas. Pediu também um caminho claro para trocar senha e passkey, que
moram no IdP e não no sistema.

As restrições são as de sempre: nada de dado de cidadão em dev, CSP estrita (nada de `blob:`, `data:` nem `style=`),
papéis e autorização fora do IdP, banco portável entre PostgreSQL local e Azure (sem extensão que o Postgres gerenciado
possa não ter) e a regra E3: o `core.usuario` só é escrito pelo `admin_identidade`, e nunca na linha dele mesmo.

## Decisão

1. **Uma tabela à parte, `core.perfil`; `core.usuario` não muda.** Uma linha por pessoa, criada na primeira vez que ela mexe
   no perfil. Sem linha, a pessoa não tem nome de exibição nem foto. A migration `0017` não acrescenta coluna, gatilho nem
   política a `core.usuario`; o teste de regressão do E3 (`test_so_admin_de_identidade_concede_papel_e_nunca_a_si_mesmo`)
   continua como estava, e um teste novo prova que ninguém altera o próprio nome institucional.
2. **Um só lugar resolve o nome: a view `core.pessoa`** (`security_invoker`, a RLS vale para quem consulta). Ela devolve
   `nome = coalesce(nome_exibicao, nome institucional)`, o nome institucional, o de exibição e a versão da foto, e **nunca**
   o e-mail. `/me`, a listagem do quadro e da tabela, a Minha fila, o detalhe, o histórico, os comentários e a lista de
   membros leem dela, então nome e foto são os mesmos em todo lugar.
3. **Nome de exibição: texto curto e restrito.** De 2 a 60 caracteres, começando por letra; só letras latinas (ASCII,
   Latin-1 e Latin Estendido-A), espaço, ponto, apóstrofo e hífen. Sem dígito, sem controle, sem invisível, sem combinante e
   sem outro alfabeto, para não virar disfarce (homóglifo cirílico, caractere de largura zero, inversão de direção). A API
   normaliza (NFC, espaços juntados e aparados); o `CHECK` do banco confere de novo. Alguns nomes são reservados (`admin`,
   `sistema`, `chefia`, `deputado`, `auditoria` e parentes), para ninguém passar por conta de serviço ou por papel.
4. **Unicidade sem caixa e sem acento, portável.** O banco guarda `nome_canonico`, mantido por gatilho: NFKD, tira acentos
   combinantes, ponto, apóstrofo e hífen, junta espaços e põe em minúsculas, com `normalize()` e `lower()` do próprio
   PostgreSQL 18 (sem `unaccent`, que o Postgres gerenciado da Azure pode não ter). `UNIQUE (nome_canonico)` faz o resto.
   O gatilho também recusa o nome institucional **de outra pessoa**. Conflito vira 409 `nome_em_uso`; nome fora do
   formato, 422 `nome_invalido`; reservado, 422 `nome_reservado`. Usuário desativado continua reservando o nome dele.
5. **Foto: o pipeline do ADR 0006, em modo avatar.**
   - Corpo bruto, sem multipart, **até 2 MiB**, lido em streaming com teto (413) e prazo (408). PNG, JPEG ou WebP, pelos
     magic bytes; o `Content-Type` só é conferido (415 se divergir). PDF e o resto são recusados.
   - Processo filho isolado (Pillow, limites de memória, CPU e arquivo): corrige a orientação EXIF, **recorta o quadrado do
     centro**, redimensiona para **256 x 256** e grava **WebP novo, sem metadados** (EXIF, GPS, XMP, ICC e qualquer byte
     depois do fim somem). Imagem acima de 40 megapixels é recusada no cabeçalho.
   - ClamAV sobre o WebP **que vai ser guardado**, com falha fechada fora de dev (503 `antivirus_indisponivel`).
   - Tudo isso acontece **antes de qualquer transação**. Se algo falha, nada foi gravado.
   - Teto no banco: 10 fotos novas por pessoa em 60 minutos (429 `limite_de_fotos`); remover não conta. O limitador de
     concorrência da API continua valendo.
6. **Storage sem cifra de envelope.** A foto vai ao mesmo container privado, sob a chave opaca `avatares/<uuid aleatório>`
   (o nome do arquivo nunca compõe o caminho). Diferente do anexo, **não há DEK**: o nome e a foto aparecem, por desenho,
   para toda a equipe autenticada, como o nome em `core.usuario` já aparece; cifrar por pessoa só adicionaria chave a
   rotacionar sem proteger nada que já não esteja à vista. A integridade fica: o banco guarda o **SHA-256** do WebP e a
   API o confere antes de entregar o primeiro byte (objeto adulterado: 500 `avatar_ilegivel`, nada sai).
7. **Trocar e remover: COMMIT primeiro, storage depois.**
   - Trocar: o objeto novo vai ao storage; a transação trava a linha, troca a chave e dá **COMMIT**; só então o objeto antigo
     é apagado, em melhor esforço. Se o storage falhar ao apagar, sobra um órfão sob chave opaca, que a conciliação
     (`gabinete_api.arquivos.conciliar`, que agora também varre `avatares/`) remove.
   - Falha **antes** do COMMIT: o objeto novo é removido. Falha **no** COMMIT (resultado incerto): o objeto novo **fica**
     e a falha é registrada (`perfil.avatar_commit_incerto`), porque apagá-lo poderia deixar uma linha apontando para o
     nada; a conciliação decide depois.
   - Remover: UPDATE, COMMIT e só então o objeto sai do storage.
8. **Servir: `GET /pessoas/{id}/avatar?v={versao}`, só para quem tem sessão.** Cabeçalhos: `Cache-Control: private,
   max-age=86400, immutable`, `Vary: Cookie`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox;
   default-src 'none'` e `Content-Disposition: inline`. A versão entra na URL e o servidor só entrega bytes quando `v` é a
   versão **atual**: versão velha ou ausente recebe **307** (sem cache) para a URL atual; sem foto, 404. A versão sobe a
   cada troca e a cada remoção, por gatilho (o cliente não escolhe), então trocar ou remover muda a URL e o cache do
   navegador nunca serve a foto velha sob a URL nova. O navegador nunca fala com o storage (CSP `img-src 'self'`).
9. **Cada pessoa altera só o próprio perfil.** `PATCH /perfil`, `PUT /perfil/avatar` e `DELETE /perfil/avatar` não recebem
   id: ele vem da sessão. A RLS do banco impõe o mesmo. Os três passam pela guarda de CSRF (método e origem). O papel
   `app_worker` não tem acesso à tabela.
10. **Auditoria só com ids.** `perfil.nome_alterar`, `perfil.avatar_trocar` e `perfil.avatar_remover`, escritos pelo gatilho
    por `auditoria.registrar()`, levam o id da pessoa e a operação (na foto, também a versão); **nunca** o nome de exibição
    nem a foto. O nome de
    exibição também não vai para o log da aplicação.
11. **Senha e passkey ficam no IdP; o sistema só aponta.** O botão "Alterar senha ou passkey" abre em outra aba
    (`target="_blank" rel="noopener noreferrer"`) a URL de `GABINETE_IDP_URL_CONTA`, e **só essa**. A variável é validada na
    subida (`https://`, com host, sem usuário, sem senha e sem fragmento; qualquer outra coisa derruba a subida) e a tela
    confere de novo. Vazia (o Dex local não tem página de conta), o botão não aparece. Nenhum token, parâmetro nem dado da
    pessoa vai na URL. Nome e foto **não** vêm de claim do IdP, e nada do perfil vai para o IdP: ao migrar para o Google
    Workspace só muda o valor da variável.
12. **Interface.** Uma gaveta de Perfil, aberta pelo menu da conta (e pela paleta de comandos): a foto (enviar, trocar,
    remover), o nome institucional somente leitura, o campo do nome de exibição e o botão da conta no IdP. Sucesso avisa por
    Toast; erro fica no alerta da própria seção, com mensagem fixa que nunca repete o que a pessoa digitou nem o nome do
    arquivo. O `<Avatar>` mostra a foto pela URL com versão e **volta às iniciais** sozinho se a imagem falhar. Ao salvar,
    o quadro e a fila recarregam, para os cards mostrarem a pessoa como ela passou a aparecer.

## O que não entra

- Foto vinda do IdP (`picture`) ou de URL externa: quebraria a CSP e vazaria o acesso da equipe a um terceiro.
- Moderação do conteúdo da foto: o sistema garante que é uma imagem válida, limpa e quadrada; **o que ela mostra é
  responsabilidade de quem a envia**. Cada pessoa remove a própria foto quando quiser; **remoção por terceiros** (chefia ou
  administração) não existe nesta versão e fica no backlog, junto com a retenção.
- Nome de exibição com outro alfabeto, emoji ou número.
- Upload de foto de cidadão, de contato ou de qualquer outra entidade: a regra 6 continua valendo para todo o resto.

## Consequências e riscos residuais

| Risco | Situação |
| --- | --- |
| Um administrador cria um usuário cujo nome institucional já é o nome de exibição de outra pessoa | Possível: é ato do `admin_identidade`, e `core.usuario` não ganha gatilho (E3). A regra protege a pessoa comum, não o administrador. O caso fica visível na tela (dois nomes iguais) e se resolve renomeando o cadastro. |
| Cache de 24 h do navegador | Numa aba que não recarregou, o navegador pode mostrar por até 24 h a foto antiga, pela URL antiga. A cópia no storage some na hora; páginas novas já usam a URL nova. O cache é `private`: nada fica em proxy compartilhado. |
| Objeto órfão no storage | Falha ao apagar o antigo, ou falha no COMMIT. Sob chave opaca, sem nome; a conciliação remove. |
| Foto de pessoa desativada | Continua visível para a equipe autenticada, como o nome dela. |
| Conteúdo inadequado | Sem moderação automática e sem remoção por terceiros (ver acima): hoje só a própria pessoa remove a foto dela. |

## Verificação

- Banco: 0017 aplicada e idempotente na cadeia; `core.usuario` sem coluna, gatilho ou política nova; E3 intacto; unicidade
  (caixa, acento, pontuação, nome institucional alheio, usuário desativado); formato, reservados e teto de 10 por hora;
  RLS por linha; papéis sem acesso; auditoria só com ids; hardening (`REVOKE` de `PUBLIC`, `search_path` fixo, RLS ligada).
- API (com Azurite e ClamAV reais): ordem COMMIT antes do storage, falha antes e no COMMIT, cabeçalhos da foto, 307 e 404,
  recorte central, EXIF antes do recorte, polyglot, PDF recusado, 2 MiB, antivírus, objeto adulterado, CSRF, 401 sem sessão,
  cobertura de nome e foto em todas as listagens, auditoria e log sem nome nem foto, URL da conta em `https://`.
- Web: regras de nome e de foto, cliente (PUT com o próprio arquivo e **sem** o nome do arquivo), `Avatar` (foto, falha,
  troca de versão, remoção), a gaveta, o link da conta (só `https://`) e a cobertura em cartão, tabela, comentário,
  histórico, responsável e membros. O código-fonte não usa `blob:`, `data:` nem `createObjectURL`, e o build tem zero `style=`.
- Fora do automático, feita à mão no compose local em 04/12/2026: gaveta, troca e remoção da foto, nome em uso (409),
  nome inválido, botão da conta com `GABINETE_IDP_URL_CONTA` definida e vazia, nos dois temas e em 375 px, com o console
  sem violação de CSP e sem `style=` no DOM.

## Pendências para a S4

- Identidade gerenciada no storage e o host do storage na allowlist de saída (as mesmas do ADR 0006).
- `GABINETE_IDP_URL_CONTA` com o endereço da página de conta do Zitadel Cloud em homologação.
- Definir com o jurídico a retenção da foto de quem sai do gabinete (hoje a foto sai do storage só quando a própria pessoa a
  remove ou troca).
