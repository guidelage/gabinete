# ADR 0016: CRM30, base unificada de cidadãos, e cargos com organograma

Data: 10/12/2026. Status: aceita. PR #59, migration `0038`. Mantém a cifra do contato
([ADR 0005](0005-politica-de-chaves-e-cifra-do-contato.md)), papéis sem superpoderes
([ADR 0003](0003-rls-e-papeis-sem-superpoderes.md)) e a trilha única de auditoria
([ADR 0004](0004-trilha-de-auditoria-imutavel.md)). **Interage com a regra 6 do `CLAUDE.md`** ("sem CRM na Onda 0"): o CRM30 é
a base de pessoas que o Disk30 já formava (um contato por protocolo), agora reunida e consultável; não há canal novo, upload
novo nem IA.

## Decisão

1. **`crm.pessoa` é a mesma cifra do contato, com envelope próprio.** Nome, telefone, e-mail, endereço e observação ficam
   só cifrados (AES-256-GCM, DEK por pessoa embrulhada em RSA-OAEP-256). O AAD é `gabinete:crm.pessoa:v1` + id da pessoa +
   coluna, então um blob do CRM nunca decifra como contato do Disk30 e vice-versa. Metadados que não identificam sozinhos
   (categoria, situação, município, bairro, origem, etiquetas) ficam em claro.
2. **Busca por índice cego.** `telefone_hmac`, `email_hmac` e `crm.pessoa_termo_idx` (HMAC de cada palavra do nome; casa
   palavra inteira) usam a mesma chave de índice do ADR 0005, com versão. O texto da busca vai só no corpo de um `POST`
   (`/crm/pessoas/buscar` e `/crm/pessoas/sugerir`); nunca em URL, log ou auditoria.
3. **Só por funções.** As tabelas do schema `crm` são `FORCE ROW LEVEL SECURITY`, sem política para papel de aplicação. O
   `app_api` executa funções `SECURITY DEFINER` com `search_path` fixo; cada uma abre com o portão de leitura (chefia,
   deputado ou membro de `atendimento` ou `articulacao`) ou de escrita (sem o deputado) e grava um evento: `crm.listar` (um por listagem,
   com contagem), `crm.ver`, `crm.sugerir`, `crm.criar`, `crm.editar` (só nomes de campo), `crm.vincular`, `crm.sincronizar`,
   `crm.hidratar` e `crm.exportar`. `app_worker`, `app_intake`, `app_auditor` e `app_notificador` não têm acesso ao schema.
   A regra do Semgrep `gabinete-crm-so-por-funcoes` barra SQL direto.
4. **Vínculo preguiçoso com o Disk30.** `atendimento.demanda.pessoa_id` aponta para a pessoa. A abertura de protocolo reusa
   a pessoa escolhida (ou a que casa por telefone ou e-mail) e conta os protocolos dela. Para o que já existia, a migration
   cria **cascas** (`cifra_pendente`) a partir dos índices do contato de cada protocolo, sem decifrar nada no banco; a API
   **hidrata** a casca quando alguém a abre: lê o contato pelo caminho auditado do Disk30, recifra no envelope do CRM e o
   banco só aceita se os índices da casca conferirem com os do contato do protocolo ligado. Mudar só `pessoa_id` não mexe em
   `atualizada_em` (não reabre fila).
5. **Mascaramento como no Disk30.** Chefia, deputado e quem conclui em `atendimento` ou `articulacao` veem telefone e e-mail inteiros; o
   estagiário vê mascarado. A exportação CSV traz contato só para quem vê inteiro e só com `incluir_contato=true`; sem
   busca textual (só filtros que não são dado pessoal), com `no-store`, BOM e proteção contra injeção de fórmula.
6. **Cargos e organograma são rótulos.** `core.usuario` ganha `titulo_cargo` e `gestor_id`, com `CHECK` de formato, de não
   ser o próprio gestor e um gatilho contra ciclo e hierarquia acima de 32 níveis. Só chefia e deputado alteram, por
   `equipe.gestao_hierarquia()`. A tela Cargos mostra a matriz de capacidades N1 a N4 mais Auditoria e Admin Identidade,
   **derivada das regras que o banco já aplica** (`apps/api/src/gabinete_api/equipe/cargos.py`; um teste de banco confere os
   pilares). Nada na RLS, nas funções ou nas rotas lê cargo ou gestor para decidir acesso.

## Ajuste de acesso e de rótulos (antes do merge do PR #59)

- **Quem entra no CRM30:** chefia, deputado e membro ativo de `atendimento` ou de `articulacao` (função interna
  `crm._area_com_acesso`). Escrever exige chefia ou ser membro ativo da área (o estagiário
  escreve, com o limite da seção "Escrita de quem vê o contato mascarado"); contato inteiro e exportação com contato só
  para chefia, deputado e quem conclui na área (estagiário mascarado). Comunicação, administrativo,
  legislativo, fiscalização e as demais áreas continuam bloqueadas. Os portões são os mesmos; só o conjunto de áreas cresceu.
- **Efeito a ter em mente:** o dossiê lista os protocolos da pessoa (tema, status, data) por função `SECURITY DEFINER`, então
  um membro de `articulacao` enxerga essa linha do tempo (a partir da migration `0039` ele também abre o Disk30, ver a
  atualização no fim deste ADR). Os cards do Flow30 continuam sob a RLS de quem lê, nunca o restrito.
- **Hidratação sem Disk30:** recifrar a casca no envelope da pessoa exige ler o contato do protocolo, e as funções
  `atendimento.ver_contato*` seguem fechadas a quem não é do Disk30 (não foram afrouxadas). A função `crm.contatos_para_hidratar`
  lê, na alçada do CRM, só o contato (ainda cifrado no envelope do Disk30) de protocolos ligados a casca pendente, até 1.000
  por chamada, e grava um evento `crm.hidratar_ler` só com a contagem. Sem ela, quem é só de `articulacao` recebia `403` no
  resumo sempre que havia protocolo novo (achado do CI do PR #59; `test_articulacao_com_protocolo_sem_vinculo_nao_recebe_403`).
- **Cards do dossiê:** os cards do Flow30 ligados aos protocolos vêm de `crm.cards_da_pessoa` (alçada do CRM), que só
  devolve o card que quem consulta já pode abrir (`mesa.usuario_ve_card`); `atendimento.cards_vinculados` segue exclusivo do
  Disk30. Era a segunda origem de `403` para a Articulação Política (dossiê de pessoa com protocolo).
- **Rótulos (o `slug` não muda):** a área `atendimento` passa a se chamar "Mobilização" e `articulacao` passa a
  "Articulação Política". A área `mobilizacao`, que nasceu vazia na 0001, fica inativa (`ativa = false`, sem apagar linha)
  para não haver dois nomes iguais. "Atendimento ao cidadão" continua descrevendo a ação do Disk30, não uma área.

## Consequências

- A matriz de privilégios mudou só no `app_api`: as funções `crm.*`, quatro de `equipe.*` e `USAGE` em `crm`.
- Rotação de chave: a base do CRM entra no mesmo ritual do contato (versão de chave e de índice por linha); a rotina de
  recifra ainda é do ADR 0005 e precisa cobrir `crm.pessoa` quando for escrita, além das cópias do envelope em
  `crm.mesclagem` (migration `0063`). O prazo de guarda da base vale também para essa tabela.
- Um backup do banco sem as chaves não revela pessoa alguma; com a chave de índice e o banco, confirma-se se uma palavra
  de nome existe (risco residual do ADR 0005).
- A taxa de recorrência do resumo é recorrentes dividido por pessoas com ao menos um protocolo, em percentual.
- Pendentes: rate limit por usuário em busca e exportação (borda, S4); prazo de guarda da base de cidadãos (jurídico).

## Atualização (PR #60, migration `0039`): Disk30 também para a Articulação Política

A área `articulacao` passa a ter o mesmo acesso ao Disk30 (Atende30) que `atendimento`: ler e abrir protocolo, e ver o contato
(estagiário mascarado). Motivo: o dossiê do CRM30 leva ao protocolo, e a Articulação precisa abri-lo e criar um novo sem
cair em `403`. A regra mora em `app.area_disk30()`, `app.escreve_disk30()` e `app.conclui_disk30()`; as políticas e funções
do schema `atendimento` usam essas três. Aprovar resposta continua só de chefia, deputado e coordenador de `atendimento`.
Comunicação, administrativo e as demais áreas seguem sem acesso ao Disk30 e ao CRM30. Os trechos acima que dizem que o
Disk30 "segue só para `atendimento`" valem até a `0038`.

## Atualização (migration `0063`): mesclagem de cadastros duplicados

Telefone e e-mail são únicos, então a duplicata é a mesma pessoa cadastrada com contatos diferentes. A detecção é por nome
completo igual (`crm.homonimos`, índice cego; consulta auditada) ou por busca.

- **Quem mescla:** chefia, e coordenação e assessoria de Mobilização e de Articulação Política (`crm.pode_mesclar()`).
  Estagiário e deputado não: o estagiário vê o contato mascarado e sobrescreveria o dado real sem vê-lo.
- **O absorvido é arquivado com ponteiro** (`mesclada_em_id`), nunca apagado: sai de listas, contagens, buscas e
  exportações. Protocolos, conversas, grupos e etiquetas passam ao principal. Seus dados seguem cifrados na linha.
- **Contato descartado só continua levando ao principal se quem mescla pedir**, telefone e e-mail em separado e
  desmarcados na tela (`manter_telefone_antigo`, `manter_email_antigo` → `crm.indice_antigo`). O padrão é deixar livre:
  um número digitado errado não pode capturar as mensagens de outra pessoa. Sem o pedido, um novo protocolo por esse
  contato abre outro cadastro; conversa que já estava vinculada continua vinculada.
- **Link antigo do dossiê** (inclusive o enviado no chat, que é imutável) abre o principal.
- **Campo a campo:** a API lê, escolhe e recifra sob o id do principal (o AAD amarra a cifra ao cadastro). Se um dos dois
  não abre, a resposta é `409 contato_ilegivel` e nada muda. O bairro segue o município escolhido:
  o de outro município é descartado, em vez de compor um endereço que não existia em nenhum dos dois.
- **Uma transação só** (`crm.mesclar_pessoas`): trava os dois registros em ordem de id, recusa auto-mesclagem, cadastro já
  mesclado, versão desatualizada e mais de 20 etiquetas, e grava `crm.mesclar` na auditoria sem dado pessoal. Um gatilho
  impede que protocolo ou conversa criados durante a mesclagem fiquem presos no cadastro absorvido.
- **Edição concorrente:** o `PATCH` do cadastro trava a linha antes de ler (`crm.travar_para_edicao`); quem esperou uma
  mesclagem recebe `409` (`ja_mesclado` ou `cadastro_alterado`) em vez de gravar por cima.
- **Ordem das travas:** a edição usa `FOR NO KEY UPDATE`, que não barra chave estrangeira nem o gatilho de vínculo. A
  mesclagem pega `auditoria.cabeca` antes das linhas (a ordem de quem importa CSV ou abre protocolo) e, daí em diante,
  não espera linha ocupada (`lock_timeout` de 300 ms), porque o resto do banco trava a linha antes de auditar. Trava
  ocupada ou impasse viram `409 cadastro_alterado`: nada é gravado, basta repetir.
- **Sem desfazer pela tela.** Reverter é trabalho manual de banco, a partir de `crm.mesclagem`: uma linha por mesclagem
  com os dois cadastros como estavam (envelope cifrado, DEK embrulhada e índices cegos, nada em texto claro) e os ids de
  tudo que mudou de dono (protocolos, conversas, grupos, etiquetas, índices antigos, termos). A auditoria leva só o
  `mesclagem_id`. A tabela não tem `GRANT` para papel de aplicação. Ela guarda também a nota de origem dos grupos (texto
  livre, que já existia em `crm.grupo_membro`).

## Escrita de quem vê o contato mascarado (estagiário), no CRM30 e no Disk30

O estagiário de `atendimento` ou `articulacao` é membro da área, então `app.pode_escrever_area()` o deixa escrever. Versões
anteriores deste ADR (e o comentário da migration `0038`) diziam que ele não escrevia; a regra em vigor é a escrita
parcial:

- **Pode:** cadastrar pessoa e abrir protocolo com telefone e e-mail; preencher telefone ou e-mail que esteja vazio; editar
  os demais campos (nome, endereço, classificação, etiquetas), sem reenviar o contato.
- **Não pode:** trocar nem apagar (`""` ou `null`) telefone ou e-mail já preenchido, em `PATCH /crm/pessoas/{id}` e em
  `PATCH /atendimento/demandas/{id}/contato`. A resposta é 403 `contato_protegido` e nada do pedido é gravado. O valor não é
  comparado: aceitar o valor igual confirmaria um dado que ele não vê. Valor com `*` segue 422 `contato_mascarado`.
- Os dois registros são independentes: o contato do protocolo e o do cadastro são travados cada um pelo que ele guarda.
- A tela (`FormularioContato`) mostra o campo preenchido desabilitado.

A regra mora na API (`crm.servico.recusar_contato_protegido`), como o mascaramento: as funções `crm.atualizar_pessoa()` e
`atendimento.atualizar_contato()` recebem o contato já cifrado e não distinguem campo trocado de campo preservado.
