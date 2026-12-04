"""Worker do gabinete (ADR 0009): tarefas periódicas na fila do PostgreSQL (Procrastinate), papel `app_notificador`.

O processo NÃO lê nenhuma tabela da aplicação. Cada tarefa é uma chamada a uma função SECURITY DEFINER do banco
(`mesa.sla_alertas_gerar`, `mesa.retencao_manter`), que decide o que lê, escreve e audita. Os argumentos de um job são,
no máximo, o número do agendamento: nunca texto, título, nome nem dado de cidadão.

- `config`: a configuração por ambiente (a URL do papel `app_notificador`; nenhum valor padrão para segredo);
- `app`: a fábrica do `procrastinate.App` e a lista fechada de tarefas;
- `__main__`: `python -m gabinete_api.worker` (SIGTERM termina o lote em andamento e sai);
- `saude`: `python -m gabinete_api.worker.saude`, o healthcheck do container, sem HTTP.
"""
