// Casos que a regra gabinete-web-hora-sem-fuso tem que acusar: 4 achados.
export const hora = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
export const dia = (iso: string) => new Date(iso).toLocaleDateString("pt-BR");
export const curto = (d: Date) => d.toLocaleDateString();
export const mesmoDia = (a: Date, b: Date) => a.toDateString() === String(b);
