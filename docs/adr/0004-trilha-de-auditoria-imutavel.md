# ADR 0004: Trilha de auditoria imutável e sem escrita direta

Data: 28/11/2026. Status: aceita. Detalha a decisão 3 do [ADR 0001](0001-gip-como-modelo-de-dados.md).

## Decisão

1. **Uma tabela só, `auditoria.evento`, com cadeia de hash.** O gatilho `BEFORE INSERT` (`auditoria.encadear()`):
   - trava a linha única de `auditoria.cabeca` (`FOR UPDATE`);
   - dá ao evento o próximo `seq`;
   - calcula `hash = sha256(hash_anterior || linha canônica)`, em UTF-8, com a hora em UTC;
   - avança a cabeça.
2. **Imutável, inclusive para o dono.** Gatilhos recusam `UPDATE`, `DELETE` e `TRUNCATE` em `auditoria.evento`, e
   `DELETE` e `TRUNCATE` em `auditoria.cabeca`.
3. **Ninguém grava direto na tabela.** Nenhum papel tem `INSERT` nela. O único caminho é `auditoria.registrar()`
   (`SECURITY DEFINER`), que:
   - tira o ator do usuário da transação (`app.usuario_atual()`), e não de um parâmetro;
   - devolve o `id` sem exigir `SELECT` na tabela.

   No código Python, a regra do Semgrep `gabinete-auditoria-so-por-registrar` barra SQL de escrita em
   `auditoria.evento`.
4. **Só o `app_auditor` lê** a trilha. `auditoria.verificar_cadeia()`, que refaz a cadeia e confere a cabeça, e
   `auditoria.cabeca_atual()` são do auditor e do worker.
5. **O banco audita sozinho o que é crítico**, mesmo que o serviço esqueça:
   - `tarefa.criar` e `tarefa.mover`, por gatilho em `mesa.tarefa`;
   - `papel.conceder`, por gatilho em `core.papel_global` e `core.membro_area`;
   - `contato.ver`, dentro de `atendimento.ver_contato()`.

   Login, falha de autorização e exportação virão do BFF, também por `registrar()`.
6. **Nada de dado pessoal em claro no `detalhe`** (migration `0003`). A função `auditoria.detalhe_tem_dado_pessoal()`
   reúne três regras: e-mail, telefone brasileiro e chave de JSON com nome de telefone (`telefone`, `celular`,
   `whatsapp`, `fone`, `tel`, `phone`). Ela é usada em dois lugares:
   - **`registrar()` recusa antes do `INSERT`**, com mensagem fixa e sem `DETAIL`. O valor não volta no erro nem vai
     ao log do Postgres (achado A6).
   - **O `CHECK detalhe_sem_dado_pessoal`** é a segunda linha de defesa, para quem gravasse sem passar por
     `registrar()`.

   O evento guarda o `ator_id`, não o nome. Outro `CHECK` exige ator quando o tipo é `usuario`.
7. **Âncora fora do banco** (S5): um job diário grava a cabeça (`seq` e hash) num Blob com imutabilidade e envia os
   eventos ao Log Analytics.

## Por quê

- O portão pede logs que não se alteram e saem do sistema que registram (ASVS 16.4.2 e 16.4.3). A separação
  institucional também depende de provar quem fez o quê.
- Gravar por função fixa o autor: um serviço comprometido não grava evento "em nome" de outra pessoa.
- Gatilho no banco não depende de lembrar. A migração de status e a leitura de contato ficam registradas mesmo se o
  código do serviço tiver um bug.
- A cadeia de hash torna a adulteração **detectável** até por quem desliga o gatilho. A âncora externa fecha o caso de
  quem reescreve tudo, inclusive a cabeça.

## Consequências / limites conhecidos

- **Detecta, não impede, o dono ou o superusuário.** O `app_migrator` consegue desligar o gatilho (achado A4 do
  [modelo de ameaças](../seguranca/ameacas-stride.md)). A edição de um evento ou a remoção do fim da cadeia aparecem em
  `verificar_cadeia()`. Mas quem reescrever eventos **e** cabeça de forma coerente só é pego pela âncora externa, que
  não existe até a S5.
- **Brecha no ator (achado A1), corrigida em 29/11/2026 pela migration `0002`:** quem chamava `registrar()` podia
  passar `p_ator_tipo = 'servico'` com um usuário na transação, e o evento saía sem `ator_id`. Agora, com usuário na
  transação, outro `p_ator_tipo` é recusado com `insufficient_privilege`, e a ação inteira volta junto (falha fechado).
  Sem usuário (worker, seeds), o serviço ainda escolhe entre `servico` e `sistema`.
- **Tentativa negada não vira evento no banco; o BFF registra à parte (desde o PR #13).** O evento grava na mesma
  transação da ação: se a ação falha, por exemplo `ver_contato()` recusando quem não é do atendimento, nada fica
  registrado ali. Isso é de propósito (só registra o que aconteceu). A tentativa negada é registrada pelo BFF numa
  transação própria (`gabinete_api/auth/contexto.py`), que sobrevive ao rollback da rota:
  - `auth.sessao_invalida`: cookie ausente, malformado ou recusado;
  - `auth.acesso_negado`: o banco recusou, com o autor da sessão;
  - `auth.csrf_recusado`.

  O `detalhe` leva só método, modelo da rota e motivo, nunca token, cookie ou dado pessoal
  (`test_acesso_negado_volta_a_transacao_mas_o_evento_fica`). Se a gravação do evento falhar, a resposta continua
  negando, e a falha vai para o log.
- **Telefone no `detalhe` (achado A5), corrigido em 29/11/2026 pela migration `0003`.** A regra exige que o número
  não encoste em letra, dígito, `_` ou `-`. É isso que deixa passar UUID, hash SHA-256 e protocolo `AAAA-NNNNNN`.
  - **Barrados:** celular com DDD em qualquer formatação, com ou sem `+55`, parênteses e separador (espaço, ponto
    ou hífen), inclusive compacto (`21999990000`, `5521999990000`); fixo com DDD formatado (`(21) 3333-4444`,
    `21 3333-4444`, `+552133334444`); celular sem DDD com separador (`99999-0000`, `9 9999-0000`); número JSON e
    chave de telefone em qualquer nível.
  - **Passam de propósito (risco residual):**
    - fixo compacto de 10 dígitos sem `+55` (`2133334444`), que colide com epoch em segundos;
    - número sem DDD e sem separador (`999990000`) e fixo ou celular antigo de 8 dígitos sem DDD (`3333-4444`,
      `9999-0000`), que colidem com ID, contagem e intervalo de anos (`2027-2031`);
    - separador fora de espaço, ponto e hífen (hífen Unicode, barra, espaço não separável);
    - número escrito por extenso ou espaçado dígito a dígito;
    - telefone estrangeiro.
  - **Falso positivo conhecido:** dois dígitos seguidos de um intervalo de anos ("art. 25 2026-2027") e qualquer número
    de 11 dígitos com os dois primeiros diferentes de 0 e o terceiro igual a 9. Um CPF sem pontuação nesse formato
    também é barrado, o que é desejável.
  - **Nome e endereço** em texto livre, como o `motivo` de `ver_contato()`, não são detectáveis por regex. Isso
    fica para a interface orientar.
- **Eventos gravados antes da `0003`** não podem ser corrigidos, porque a trilha é imutável. Se algum tiver telefone,
  a migration avisa, a constraint fica `NOT VALID` e a regra vale para os eventos novos.
- **O `CHECK` ainda repete a linha no `DETAIL`** se for ele a barrar. Isso só acontece com quem grava direto na
  tabela, o que nenhum papel de aplicação consegue: o caminho normal é o `registrar()`, que barra antes.
- **O erro da recusa não traz o valor, mas o texto do comando pode trazer.** Se o comando mandar o dado escrito no
  próprio SQL (literal) em vez de parâmetro, o Postgres grava o comando no log. O BFF sempre usa parâmetro.
- Um evento grava por vez, porque todos travam a mesma linha da cabeça. É aceitável no volume de um gabinete; medir na S3.
- `verificar_cadeia()` percorre a tabela inteira. Quando crescer, verificar a partir da última âncora.
- A tabela não tem expurgo: a retenção da trilha vai ser definida com o jurídico.
- `mesa.evento_tarefa` é o histórico operacional do card, também imutável, e não substitui a auditoria.

## Evidência

Testes em `db/tests/test_auditoria.py`, rodados no CI contra PostgreSQL 18:
- `test_cadeia_fecha_e_cada_evento_aponta_para_o_anterior`
- `test_ator_vem_do_usuario_da_transacao_e_nao_do_chamador`
- `test_servico_sem_usuario_grava_como_servico`
- `test_com_usuario_na_sessao_ninguem_esconde_o_autor` (A1)
- `test_sem_usuario_o_servico_pode_se_declarar_sistema`
- `test_ninguem_grava_direto_na_tabela`
- `test_so_o_auditor_le_a_trilha`
- `test_update_delete_truncate_bloqueados_ate_para_o_dono`
- `test_adulteracao_com_gatilho_desligado_e_detectada`
- `test_remocao_da_cauda_e_detectada_pela_cabeca`
- `test_detalhe_nao_aceita_texto_com_cara_de_email` (sem ecoar o e-mail, A6)
- `test_detalhe_recusa_telefone_sem_ecoar_o_numero` (20 formatos, A5 e A6)
- `test_detalhe_recusa_telefone_aninhado_ou_na_chave` (6 casos)
- `test_detalhe_aceita_id_data_hash_e_protocolo` (18 casos sem falso positivo)
- `test_check_da_tabela_barra_mesmo_sem_passar_por_registrar`
- `test_ator_usuario_exige_usuario_identificado`
- `test_cabeca_atual_so_para_auditor_e_worker`

Mais `test_movimento_grava_evento_do_card_e_auditoria_sozinho` (`test_mesa_rls.py`) e
`test_ver_contato_funciona_para_atendimento_e_deixa_rastro` (`test_atendimento.py`).
