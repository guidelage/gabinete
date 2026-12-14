// Cliente do Google Drive restrito à Pasta Raiz (PR #66, ADR 0018). O servidor só lista, busca, vincula e anexa o que está
// DENTRO da Pasta Raiz; o navegador nunca recebe token do Google nem arquivo: só metadado, link `https://drive|docs.google.com`
// e o texto extraído que vai direto para a conversa da Consulta30. Nenhum URL de objeto no navegador.

import { pedir, type Buscar } from "../mesa/api";

export interface ItemDrive {
  id: string;
  nome: string;
  mime_type: string;
  eh_pasta: boolean;
  modificado_em: string | null;
  link: string | null;
  tamanho_bytes: number | null;
}
export interface ListaDrive {
  pasta_id: string;
  raiz: boolean;
  itens: ItemDrive[];
}
export interface DocumentoDoCard {
  id: string;
  tarefa_id: string;
  drive_file_id: string;
  nome: string;
  mime_type: string;
  web_view_link: string;
  vinculado_por: string;
  vinculado_em: string;
}
export interface AnexoDoDrive {
  id: string;
  nome: string;
  mime_type: string;
  tamanho_bytes: number;
  tem_texto: boolean;
  mensagem_id: string | null;
  origem: "drive";
}

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehItem = (v: unknown): v is ItemDrive => ehObjeto(v) && typeof v.id === "string" && typeof v.nome === "string" && typeof v.eh_pasta === "boolean";
const ehLista = (v: unknown): v is ListaDrive => ehObjeto(v) && typeof v.pasta_id === "string" && Array.isArray(v.itens) && v.itens.every(ehItem);
const ehBusca = (v: unknown): v is { itens: ItemDrive[] } => ehObjeto(v) && Array.isArray(v.itens) && v.itens.every(ehItem);
const ehDocumento = (v: unknown): v is DocumentoDoCard =>
  ehObjeto(v) && typeof v.id === "string" && typeof v.drive_file_id === "string" && typeof v.web_view_link === "string";
const ehDocumentos = (v: unknown): v is DocumentoDoCard[] => Array.isArray(v) && v.every(ehDocumento);
const ehAnexo = (v: unknown): v is AnexoDoDrive => ehObjeto(v) && typeof v.id === "string" && v.origem === "drive";
const ehNulo = (v: unknown): v is null => v === null;
const seg = encodeURIComponent;

export function criarClienteDrive(buscar: Buscar = fetch) {
  return {
    listar: (pastaId?: string, q?: string) => {
      const consulta = new URLSearchParams();
      if (pastaId !== undefined) consulta.set("pasta_id", pastaId);
      if (q !== undefined && q.trim() !== "") consulta.set("q", q.trim());
      const texto = consulta.toString();
      return pedir(buscar, `/integracoes/google/drive/listar${texto === "" ? "" : `?${texto}`}`, ehLista);
    },
    buscar: (termo: string) => pedir(buscar, "/integracoes/google/drive/buscar", ehBusca, { metodo: "POST", corpo: { termo } }),
    documentosDoCard: (cardId: string) => pedir(buscar, `/mesa/cards/${seg(cardId)}/drive-anexos`, ehDocumentos),
    vincular: (cardId: string, arquivoId: string) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/drive-anexos`, ehDocumento, { metodo: "POST", corpo: { arquivo_id: arquivoId } }),
    desvincular: (cardId: string, anexoId: string) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/drive-anexos/${seg(anexoId)}`, ehNulo, { metodo: "DELETE" }),
    anexarNaConsulta: (conversaId: string, arquivoId: string) =>
      pedir(buscar, `/consulta/conversas/${seg(conversaId)}/anexar-drive`, ehAnexo, { metodo: "POST", corpo: { arquivo_id: arquivoId } }),
  };
}
export type ClienteDrive = ReturnType<typeof criarClienteDrive>;
