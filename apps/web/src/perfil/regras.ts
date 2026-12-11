// Regras do perfil do lado da tela. São só para dar resposta rápida: quem decide é a API e, no fim, o banco (formato do
// nome, unicidade sem caixa e sem acento, nomes reservados, tipo da foto pelo CONTEÚDO, 2 MiB, antivírus, recorte).
// Nada aqui lê a foto nem a guarda: o `File` vai direto do navegador para o BFF, sem blob:, sem data: e sem
// armazenamento no navegador.

import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";

export const LIMITE_FOTO_BYTES = 2 * 1024 * 1024;
export const NOME_MINIMO = 2;
export const NOME_MAXIMO = 60;

const TIPOS_FOTO = ["image/png", "image/jpeg", "image/webp"] as const;
type TipoFoto = (typeof TIPOS_FOTO)[number];

const POR_EXTENSAO: Record<string, TipoFoto> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

/** O que o seletor de arquivos oferece (PDF e o resto ficam de fora). */
export const ACEITA_FOTO = [".png", ".jpg", ".jpeg", ".webp", ...TIPOS_FOTO].join(",");

// Espelho do CHECK `perfil_nome_exibicao_valido` (0017): começa por letra; depois letras, espaço, ponto, apóstrofo
// (reto ou curvo) e hífen; de 2 a 60 caracteres. Letras: latim básico e latim estendido até o U+017F (os acentos do
// português e dos nomes comuns). A API e o banco conferem de novo.
const LETRA = "A-Za-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u017f";
const NOME_VALIDO = new RegExp(`^[${LETRA}][${LETRA} .'\u2019-]{${NOME_MINIMO - 1},${NOME_MAXIMO - 1}}$`);

/** NFC, espaços (inclusive os sem quebra) juntados e aparados: o mesmo que a API faz antes de gravar. */
export function normalizarNome(bruto: string): string {
  return bruto.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** Vazio é válido (volta ao nome institucional). Devolve o código fixo da API ou null. */
export function conferirNome(bruto: string): string | null {
  const nome = normalizarNome(bruto);
  return nome === "" || NOME_VALIDO.test(nome) ? null : "nome_invalido";
}

// Espelho do CHECK `perfil_chamado_como_valido` (0037): o mesmo alfabeto do nome de exibição, de 2 a 30 caracteres.
export const CHAMADO_MAXIMO = 30;
const CHAMADO_VALIDO = new RegExp(`^[${LETRA}][${LETRA} .'\u2019-]{1,${CHAMADO_MAXIMO - 1}}$`);

/** Vazio é válido (volta ao primeiro nome). Devolve o código fixo da API ou null. */
export function conferirChamado(bruto: string): string | null {
  const texto = normalizarNome(bruto);
  return texto === "" || CHAMADO_VALIDO.test(texto) ? null : "chamado_como_invalido";
}

/** Como chamar a pessoa na saudação e nas listas: o que ela escolheu, ou o primeiro nome do nome de exibição. */
export function comoChamar(p: { nome: string; chamado_como?: string | null | undefined }): string {
  const escolhido = p.chamado_como?.trim();
  return escolhido ? escolhido : (p.nome.trim().split(/\s+/)[0] ?? p.nome);
}

// Espelho do CHECK do @handle (0024): 3 a 30 caracteres, só a-z, 0-9, ponto, hífen e sublinhado, começando e terminando em
// letra ou dígito, sem dois separadores juntos. Os reservados (`chefia`, `todos`, `here`...) são do servidor: a tela
// só avisa depois da resposta, sem repetir a lista aqui.
export const HANDLE_MINIMO = 3;
export const HANDLE_MAXIMO = 30;
const HANDLE_VALIDO = /^[a-z0-9](?:[a-z0-9._-]{1,28}[a-z0-9])?$/;

/** Sem espaços nas pontas, sem o "@" que a pessoa possa ter digitado, e em minúsculas: o mesmo que a API faz. */
export function normalizarHandle(bruto: string): string {
  return bruto.normalize("NFKC").trim().replace(/^@/, "").toLowerCase();
}

/** Devolve o código fixo da API (`handle_invalido`) ou null. Vazio é inválido: o handle nunca fica sem valor. */
export function conferirHandle(bruto: string): string | null {
  const h = normalizarHandle(bruto);
  const ok = h.length >= HANDLE_MINIMO && h.length <= HANDLE_MAXIMO && HANDLE_VALIDO.test(h) && !/[._-]{2}/.test(h);
  return ok ? null : "handle_invalido";
}

/** O tipo pelo que o navegador declarou; sem tipo (ou genérico), pela extensão. Fora da lista: null. */
export function tipoDaFoto(arquivo: Pick<File, "name" | "type">): TipoFoto | null {
  const mime = arquivo.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if ((TIPOS_FOTO as readonly string[]).includes(mime)) return mime as TipoFoto;
  if (mime === "" || mime === "application/octet-stream") {
    const extensao = arquivo.name.includes(".") ? (arquivo.name.split(".").pop() ?? "").toLowerCase() : "";
    return POR_EXTENSAO[extensao] ?? null;
  }
  return null;
}

/** Conferência rápida antes de enviar. Devolve o código fixo (o mesmo da API) ou null. A API confere tudo de novo. */
export function conferirFoto(arquivo: Pick<File, "name" | "type" | "size">): string | null {
  if (arquivo.size === 0) return "arquivo_vazio";
  if (arquivo.size > LIMITE_FOTO_BYTES) return "arquivo_grande_demais";
  if (tipoDaFoto(arquivo) === null) return "tipo_nao_permitido";
  return null;
}

// Mensagens do perfil. Valem ANTES das gerais: "nome_invalido" e "arquivo_grande_demais" têm outro sentido nos anexos e
// nas etiquetas. Nunca repetem o nome digitado nem o nome do arquivo.
const MENSAGEM_PERFIL: Record<string, string> = {
  telefone_invalido: "Use só números, espaço, parênteses, hífen e o + do início (de 8 a 20 caracteres). Ex.: (21) 99999-0000.",
  assinatura_invalida: "A assinatura vai de 1 a 120 caracteres, sem quebra de linha.",
  nome_invalido:
    "Use de 2 a 60 caracteres: só letras, espaços, ponto, apóstrofo e hífen, começando por uma letra. Sem números nem emojis.",
  nome_em_uso: "Esse nome já está em uso por outra pessoa (maiúsculas e acentos contam como iguais). Escolha outro.",
  nome_reservado: "Esse nome é reservado. Escolha outro.",
  chamado_como_invalido:
    "Use de 2 a 30 caracteres: só letras, espaços, ponto, apóstrofo e hífen, começando por uma letra. Sem números nem emojis.",
  chamado_como_reservado: "Esse nome é reservado. Escolha outro.",
  handle_invalido:
    "Use de 3 a 30 caracteres: letras minúsculas sem acento, números, ponto, hífen e sublinhado. Comece e termine por letra ou número, e não junte dois símbolos.",
  handle_reservado: "Esse @handle é reservado. Escolha outro.",
  handle_indisponivel: "Esse @handle não está disponível. Escolha outro.",
  handle_limite_de_trocas: "Você já trocou de @handle 3 vezes nos últimos 30 dias. Tente de novo mais tarde.",
  limite_de_fotos: "Você já trocou de foto muitas vezes na última hora. Tente de novo mais tarde.",
  arquivo_grande_demais: "A foto passa de 2 MB. Escolha uma menor.",
  tipo_nao_permitido: "Use uma imagem PNG, JPEG ou WebP.",
  tipo_diferente_do_declarado: "O conteúdo do arquivo não é do tipo que o nome indica. Salve de novo como PNG, JPEG ou WebP.",
  imagem_pixels: "A foto é grande demais (mais de 40 megapixels). Reduza e envie de novo.",
  imagem_grande_demais: "A foto, depois de tratada, passou do limite. Escolha outra.",
  armazenamento_indisponivel: "O armazenamento de fotos não está ativado neste ambiente.",
  avatar_ilegivel: "Esta foto falhou na verificação de integridade e não foi aberta.",
};

/** Mensagem em português para a pessoa. Nunca repete texto técnico do servidor. */
export function mensagemDoPerfil(f: Pick<Falha, "status" | "codigo">): string {
  return MENSAGEM_PERFIL[f.codigo] ?? mensagemDeErro(f);
}
