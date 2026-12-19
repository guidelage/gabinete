// Fixture da regra gabinete-web-dia-sem-toisostring-slice: NÃO pode ser acusada (dia de Brasília, ou ISO inteiro).
export const hoje = (agora: Date): string => agora.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
export const instante = (d: Date): string => d.toISOString();
export const hora = (d: Date): string => d.toISOString().slice(11, 16);
