// Fixture da regra gabinete-web-sem-blob-nem-data-url: TEM de ser acusada (5 achados), leitura do arquivo no navegador.
export const a = URL.createObjectURL(new Blob(["x"]));
export function b(leitor: FileReader, arquivo: File): void {
  leitor.readAsDataURL(arquivo);
}
export const c = (tela: HTMLCanvasElement): string => tela.toDataURL("image/png");
export const d = "blob:https://exemplo.invalid/x";
export const e = `data:image/png;base64,AAAA`;
