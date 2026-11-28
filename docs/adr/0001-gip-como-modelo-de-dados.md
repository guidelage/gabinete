# ADR 0001: GIP como modelo de dados; RLS no banco; auditoria encadeada

Data: 28/11/2026. Status: aceita.

## Decisão
1. `bandeira → pauta → iniciativa → tarefas (cards)` é a estrutura do banco. Bandeira e pauta são tabelas distintas (`gip.bandeira`, `gip.pauta`).
   Pauta sem bandeira só existe como exceção justificada e aprovada pela chefia ou pelo deputado (constraint + gatilho).
2. Controle de acesso por linha (RLS) no Postgres, com `FORCE` nas tabelas de dado sensível. A aplicação conecta com papéis sem `BYPASSRLS`.
3. Trilha de auditoria em tabela única com cadeia de hash (`sha256(hash_anterior || linha canônica)`), `UPDATE/DELETE/TRUNCATE` bloqueados por gatilho,
   e âncora diária da cabeça da cadeia em armazenamento imutável (job, S5).
4. Contato de cidadão cifrado no aplicativo (AES-256-GCM, chave no Key Vault), índice cego por HMAC, leitura só por função auditada.

## Por quê
- A GIP é a metodologia-base do mandato; o cockpit é subproduto do modelo, não um relatório separado.
- RLS limita o dano de um IDOR ou de uma query esquecida; não substitui a camada de serviço.
- A cadeia de hash não impede um superusuário de adulterar, mas torna a adulteração detectável.

## Consequências / limites conhecidos
- Prazo legal ou regimental NÃO mora na política de SLA; só no card, com citação e link (`prazo_externo_*`).
- Feriados não foram semeados: entram por seed próprio, com fonte. Até lá, só sábado e domingo são não úteis.
- Testado em PostgreSQL 16.2; alvo 18. Portar para Azure Database for PostgreSQL na S6.
