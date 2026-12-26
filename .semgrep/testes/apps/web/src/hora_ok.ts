// Casos autorizados: com o fuso do gabinete, e toLocaleString de número.
const FUSO = "America/Sao_Paulo";
export const hora = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { timeZone: FUSO, hour: "2-digit" });
export const dia = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
export const numero = (n: number) => n.toLocaleString("pt-BR");
