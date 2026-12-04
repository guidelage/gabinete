# ADR 0003: Isolamento por RLS e papéis de banco sem SUPERUSER nem BYPASSRLS

Data: 28/11/2026. Status: aceita. Detalha a decisão 2 do [ADR 0001](0001-gip-como-modelo-de-dados.md).
O IdP está no [ADR 0002](0002-idp-gerenciado-via-oidc.md).

## Decisão

1. **Quem vê e quem escreve cada linha é decidido no Postgres, com Row-Level Security.** A camada de serviço continua
   decidindo o resto, como quais campos cada papel muda, a exportação com segunda aprovação e o limite de WIP. A RLS
   é a rede de segurança.
2. **Um papel de banco por função**, e nenhum papel de aplicação com `SUPERUSER`, `BYPASSRLS` ou `CREATEROLE`:

   | Papel | Para quê | Pode |
   | --- | --- | --- |
   | `app_migrator` | Dono dos objetos; roda as migrations | Tudo nos próprios objetos. Tem `CREATEROLE`, mas não `SUPERUSER` nem `BYPASSRLS` |
   | `app_api` | Pessoas da equipe, pelo BFF | O que as políticas permitem ao usuário da transação |
   | `app_worker` | Jobs do S5 (promover formulário, coletores, âncora) | Fora de `mesa`, o que as políticas `USING (true)` dão (hoje só o que o S5 vai usar); **em `mesa` está fechado desde a 0019** ([ADR 0009](0009-worker-alertas-de-sla-e-retencao.md)). Não lê a auditoria |
   | `app_notificador` | O processo `worker` (fila, alertas de SLA, retenção). **Criado na 0019** | Nenhum `SELECT` em tabela da aplicação: só `EXECUTE` em `mesa.sla_alertas_gerar()` e `mesa.retencao_manter()` e acesso às tabelas do schema `procrastinate` (a fila, a única exceção à RLS, travada em teste). Não escreve na auditoria |
   | `app_intake` | Formulário público | Só `INSERT` na quarentena, `novo_protocolo()`, `consultar()` e `registrar()` |
   | `app_auditor` | Leitura da trilha | Só `SELECT` em `auditoria.evento` e as funções de verificação |

3. **A regra é checada em três lugares:** na criação dos papéis (`infra/db/init/01-roles.sql` em dev, Terraform em
   staging e produção); na própria migration, que aborta se algum papel de aplicação tiver esses atributos ou se quem
   migra for superusuário; e no CI, pelo teste `test_papeis_da_aplicacao_sem_superpoderes` e pela regra do Semgrep
   `gabinete-papel-sem-superpoderes`.
4. **O BFF grava só o ID do usuário**, e só para a transação: `SELECT set_config('app.usuario_id', :uid, true)`. Áreas
   e papéis o banco calcula (`app.minhas_areas()`, `app.tem_papel()`), e só contam vínculo e usuário ativos. Sem usuário
   na transação, as políticas que dependem de área ou papel não liberam nada (cards, GIP, atendimento). As tabelas de
   usuários, vínculos e papéis em `core` são legíveis por toda a aplicação, porque o login procura nelas antes de haver
   sessão. Exceção desde a migration `0006`: os vínculos (`core.identidade_externa`) saem por
   `core.identidade_resolver()`, e a leitura direta fica com o admin de identidade e o próprio usuário.
5. **`FORCE ROW LEVEL SECURITY` nas tabelas de dado sensível** (`atendimento.entrada`, `atendimento.demanda`,
   `atendimento.contato`, `mesa.tarefa`). Com `FORCE`, até o dono passa por política. Ele tem uma política explícita
   (`*_dono`), usada pelas funções `SECURITY DEFINER`.
6. **Nada é concedido a `PUBLIC`.** Funções novas nascem sem `EXECUTE` (`ALTER DEFAULT PRIVILEGES`), e cada `GRANT` é
   explícito.
7. **Toda função `SECURITY DEFINER` tem `SET search_path = pg_catalog, pg_temp`** e usa nomes qualificados.
8. **Tabela sem RLS só de propósito**: referência somente leitura e a auditoria, que não tem acesso direto. A lista
   fica num teste. As views usam `security_invoker`, então aplicam a RLS de quem consulta.

## Por quê

- IDOR e "esqueci o `WHERE`" são os erros mais comuns em sistema com dado por área. Com RLS, a query errada devolve
  vazio em vez de outra área.
- Calcular área e papel no banco tira essa decisão do BFF: ele não tem como mandar o papel errado, só o ID.
- Um papel por função limita o estrago. Um intake público comprometido só consegue inserir na quarentena; nem lê o que
  inseriu.
- `BYPASSRLS` ou `SUPERUSER` num papel de aplicação anularia todas as políticas sem aviso. Por isso a regra é checada
  em três lugares, e não só documentada.

## Consequências / limites conhecidos

- **A RLS confia em `app.usuario_id`.** Quem controla o código da API, ou consegue injetar SQL nela, troca o valor e
  age como qualquer usuário. O teste confirmou isso (achado A2 do [modelo de ameaças](../seguranca/ameacas-stride.md)).
  A RLS impede o erro, não a API comprometida. Fecha na S2: sessão no servidor, o ID gravado num único ponto do BFF e
  uma regra do Semgrep barrando `set_config('app.usuario_id'` fora dele.
- **O `app_worker` passa pela RLS em quase tudo**, inclusive `atendimento.contato` (achado A3). É um serviço interno,
  sem porta exposta, mas comprometê-lo expõe muito. Restringir por tarefa quando o worker existir (S5).
  **Atualização (04/12/2026, ADR 0009):** o processo `worker` que existe hoje não é o `app_worker`, e sim o
  `app_notificador`, que não lê tabela nenhuma da aplicação. Em `mesa` o `app_worker` foi fechado (sem card, comentário,
  compartilhamento nem histórico). Fora de `mesa` ele segue como estava até o S5 reabrir, com teste, só o que precisar. A
  **matriz de privilégios de todos os papéis** (`db/tests/matriz_privilegios.json`) é conferida em teste: mudar o acesso de
  um papel sem mudar o arquivo quebra o CI.
- **O `app_migrator` tem `CREATEROLE`** porque a migration cria os papéis que faltam. Em staging e produção quem cria os
  papéis é o Terraform: avaliar tirar o atributo lá. A credencial desse papel é nível Segredo.
- Nas tabelas com RLS só ligada (sem `FORCE`), o dono passa sem política. É aceitável porque o dono nunca é o papel de
  login da aplicação.
- Política que depende de outra tabela pode recursar: `mesa.area_da_tarefa()` (`SECURITY DEFINER`) quebra o ciclo
  entre `tarefa` e `compartilhamento`. Cada função assim é mais um ponto a revisar.
- A coluna `mesa.tarefa.confidencialidade` ainda não muda quem lê (pendência S2/S3).
- A RLS não substitui a matriz de autorização por endpoint, com teste de IDOR, que é da S2.
- Portabilidade para Azure Database for PostgreSQL (papéis, `ALTER DEFAULT PRIVILEGES`, dono do banco) na S6.

## Evidência

Testes em `db/tests/`, rodados no CI contra PostgreSQL 18:

- `test_endurecimento.py`:
  - `test_papeis_da_aplicacao_sem_superpoderes`
  - `test_login_real_com_papel_da_aplicacao`
  - `test_todas_as_tabelas_tem_rls_exceto_a_lista_esperada`
  - `test_dados_sensiveis_com_force_rls`
  - `test_public_nao_tem_privilegio_em_nada`
  - `test_security_definer_sempre_com_search_path_fixo`
  - `test_intake_so_enxerga_o_que_precisa`
- `test_mesa_rls.py`:
  - `test_cada_um_ve_so_o_que_a_area_permite`
  - `test_sem_usuario_na_sessao_nao_ve_nada`
  - `test_criar_card_exige_ser_da_area_e_assinar_com_o_proprio_id`
  - `test_estagiario_nao_conclui_coordenador_conclui`
- `test_gip_core.py`:
  - `test_so_admin_de_identidade_concede_papel_e_nunca_a_si_mesmo`
  - `test_papel_revogado_perde_efeito_na_hora`
  - `test_usuario_desativado_perde_area_e_papel`
