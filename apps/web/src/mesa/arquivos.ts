// Regras de arquivo do lado da tela (anexos do card, ADR 0006). São só para dar resposta rápida: quem decide é a API
// (tipo pelo CONTEÚDO, 10 MiB, 20 por card, antivírus, recodificação). Nada aqui lê o arquivo nem o guarda: o `File` vai
// direto do navegador para o BFF, sem blob:, sem data: e sem armazenamento no navegador.

import { TIPOS_ANEXO, type TipoAnexo } from "./api";

export const LIMITE_BYTES = 10 * 1024 * 1024;
export const MAX_ANEXOS = 20;

const POR_EXTENSAO: Record<string, TipoAnexo> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  pdf: "application/pdf",
};

export const ROTULO_TIPO: Record<TipoAnexo, string> = {
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/webp": "WebP",
  "application/pdf": "PDF",
};

/** O que o seletor de arquivos oferece: as extensões e os tipos da lista fechada. */
export const ACEITA = [".png", ".jpg", ".jpeg", ".webp", ".pdf", ...TIPOS_ANEXO].join(",");

export const ehImagem = (tipo: TipoAnexo): boolean => tipo !== "application/pdf";

/** O tipo pelo que o navegador declarou; sem tipo (ou genérico), pela extensão. Fora da lista: null. */
export function tipoDoArquivo(arquivo: Pick<File, "name" | "type">): TipoAnexo | null {
  const mime = arquivo.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if ((TIPOS_ANEXO as readonly string[]).includes(mime)) return mime as TipoAnexo;
  if (mime === "" || mime === "application/octet-stream") {
    const extensao = arquivo.name.includes(".") ? (arquivo.name.split(".").pop() ?? "").toLowerCase() : "";
    return POR_EXTENSAO[extensao] ?? null;
  }
  return null;
}

/** Conferência rápida antes de enviar. Devolve o código fixo (o mesmo da API) ou null. A API confere tudo de novo. */
export function conferirArquivo(arquivo: Pick<File, "name" | "type" | "size">, jaNoCard: number): string | null {
  if (jaNoCard >= MAX_ANEXOS) return "limite_de_anexos";
  if (arquivo.size === 0) return "arquivo_vazio";
  if (arquivo.size > LIMITE_BYTES) return "arquivo_grande_demais";
  if (tipoDoArquivo(arquivo) === null) return "tipo_nao_permitido";
  return null;
}

/** "512 B", "48,3 KB", "1,2 MB" (vírgula decimal, como o resto da tela). */
export function tamanhoLegivel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const um = (n: number) => n.toFixed(1).replace(".", ",");
  if (bytes < 1024 * 1024) return `${um(bytes / 1024)} KB`;
  return `${um(bytes / (1024 * 1024))} MB`;
}

/** A lista de arquivos que o arrasto ou a colagem trouxe (vazia se não havia arquivo). */
export function arquivosDe(dados: DataTransfer | null | undefined): File[] {
  return dados?.files ? [...dados.files] : [];
}

/** O arrasto carrega arquivo? (`types` inclui "Files"; o texto e o card arrastado do quadro não contam.) */
export function arrastoTemArquivo(dados: DataTransfer | null | undefined): boolean {
  return dados?.types ? [...dados.types].includes("Files") : false;
}

const TIPOS_DE_ENTRADA_SEM_TEXTO = new Set(["file", "checkbox", "radio", "button", "submit", "reset", "range", "color"]);

/** O foco está num lugar onde se digita texto (campo, área de texto ou conteúdo editável)? */
export function eCampoDeTexto(alvo: EventTarget | null): boolean {
  if (!(alvo instanceof HTMLElement)) return false;
  if (alvo.isContentEditable || alvo instanceof HTMLTextAreaElement) return true;
  return alvo instanceof HTMLInputElement && !TIPOS_DE_ENTRADA_SEM_TEXTO.has(alvo.type);
}

/**
 * Os arquivos de um Ctrl+V que devem virar anexo, ou null para o navegador colar normalmente. Só intercepta quando a
 * área de transferência traz ARQUIVO (captura de tela, imagem copiada, arquivo copiado). Se vier arquivo junto com texto
 * e o foco estiver num campo de texto, o texto colado vence: ninguém perde o parágrafo que colou na descrição.
 */
export function arquivosDaColagem(e: Pick<ClipboardEvent, "clipboardData" | "target">): File[] | null {
  const arquivos = arquivosDe(e.clipboardData);
  if (arquivos.length === 0) return null;
  const temTexto = e.clipboardData ? [...e.clipboardData.types].includes("text/plain") : false;
  if (temTexto && eCampoDeTexto(e.target)) return null;
  return arquivos;
}
