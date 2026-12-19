// Fixture da regra gabinete-web-dia-sem-toisostring-slice: os 4 cortes abaixo SÃO acusados (dia UTC, não o de Brasília).
export const hoje = (): string => new Date().toISOString().slice(0, 10);
export const amanha = (d: Date): string => d.toISOString().slice(0, 10);
export const outro = (d: Date): string => d.toISOString().substring(0, 10);
export const terceiro = (d: Date): string => d.toISOString().split("T")[0] ?? "";
