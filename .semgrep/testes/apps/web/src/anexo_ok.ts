// Fixture da regra gabinete-web-sem-blob-nem-data-url: NÃO pode ser acusada (o arquivo só trafega pelo BFF).
export const miniatura = (cardId: string, anexoId: string): string => `/mesa/cards/${cardId}/anexos/${anexoId}/miniatura`;
export const rotulo = "Os dados do anexo ficam no servidor";
export const enviar = (corpo: File): Promise<Response> => fetch("/mesa/cards/x/anexos", { method: "POST", body: corpo });
