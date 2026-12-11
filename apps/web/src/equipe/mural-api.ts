// Cliente do Mural oficial (`/equipe/mural`, migration 0041), na mesma origem. Leitura e escrita são decididas pelo banco
// (aviso de área só para a área; publicar, fixar e arquivar só chefia, deputado e coordenador da área); aqui há só o formato.

import { pedir, type Buscar } from "../mesa/api";

export const CATEGORIAS_MURAL = ["comunicado", "escala", "plenario", "urgente", "geral"] as const;
export type CategoriaMural = (typeof CATEGORIAS_MURAL)[number];
export const ROTULO_MURAL: Record<CategoriaMural, string> = {
  comunicado: "Comunicado",
  escala: "Escala",
  plenario: "Plenário",
  urgente: "Urgente",
  geral: "Geral",
};

export interface Leitura {
  id: string;
  nome: string;
  lido_em: string;
}

export interface AvisoDoMural {
  id: string;
  titulo: string;
  conteudo: string;
  categoria: CategoriaMural;
  fixado: boolean;
  area_id: string | null;
  area_codigo: string | null;
  area_nome: string | null;
  criado_por: string;
  criado_por_nome: string;
  criado_em: string;
  arquivado_em: string | null;
  pode_gerir: boolean;
  confirmaram: Leitura[];
  total_confirmaram: number;
  lido_por_mim: boolean;
}

export interface AreaPublicavel {
  id: string;
  codigo: string;
  nome: string;
}

export interface MuralDaEquipe {
  avisos: AvisoDoMural[];
  pode_publicar_geral: boolean;
  areas_publicaveis: AreaPublicavel[];
}

export interface AvisoNovo {
  titulo: string;
  conteudo: string;
  categoria: CategoriaMural;
  fixado: boolean;
  area_id?: string | null;
}

export type AvisoMudanca = Partial<{ titulo: string; conteudo: string; categoria: CategoriaMural; fixado: boolean; arquivado: boolean }>;

export interface ConfirmacaoDeLeitura {
  aviso_id: string;
  total: number;
  lido_por_mim: boolean;
  confirmaram: Leitura[];
}

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const ehTexto = (v: unknown): v is string => typeof v === "string";
const ehTextoOuNulo = (v: unknown): v is string | null => v === null || typeof v === "string";

function ehLeitura(v: unknown): v is Leitura {
  return ehObjeto(v) && ehTexto(v.id) && ehTexto(v.nome) && ehTexto(v.lido_em);
}

export function ehAviso(v: unknown): v is AvisoDoMural {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.titulo) &&
    ehTexto(v.conteudo) &&
    (CATEGORIAS_MURAL as readonly unknown[]).includes(v.categoria) &&
    typeof v.fixado === "boolean" &&
    ehTextoOuNulo(v.area_id) &&
    ehTextoOuNulo(v.area_codigo) &&
    ehTextoOuNulo(v.area_nome) &&
    ehTexto(v.criado_por) &&
    ehTexto(v.criado_por_nome) &&
    ehTexto(v.criado_em) &&
    ehTextoOuNulo(v.arquivado_em) &&
    typeof v.pode_gerir === "boolean" &&
    Array.isArray(v.confirmaram) &&
    v.confirmaram.every(ehLeitura) &&
    typeof v.total_confirmaram === "number" &&
    typeof v.lido_por_mim === "boolean"
  );
}

function ehMural(v: unknown): v is MuralDaEquipe {
  return (
    ehObjeto(v) &&
    Array.isArray(v.avisos) &&
    v.avisos.every(ehAviso) &&
    typeof v.pode_publicar_geral === "boolean" &&
    Array.isArray(v.areas_publicaveis) &&
    v.areas_publicaveis.every((a) => ehObjeto(a) && ehTexto(a.id) && ehTexto(a.codigo) && ehTexto(a.nome))
  );
}

function ehConfirmacao(v: unknown): v is ConfirmacaoDeLeitura {
  return (
    ehObjeto(v) &&
    ehTexto(v.aviso_id) &&
    typeof v.total === "number" &&
    typeof v.lido_por_mim === "boolean" &&
    Array.isArray(v.confirmaram) &&
    v.confirmaram.every(ehLeitura)
  );
}

const seg = encodeURIComponent;

export function criarClienteMural(buscar: Buscar = fetch) {
  return {
    listar: (arquivados = false) => pedir(buscar, `/equipe/mural?arquivados=${arquivados ? "true" : "false"}`, ehMural),
    publicar: (corpo: AvisoNovo) => pedir(buscar, "/equipe/mural", ehAviso, { metodo: "POST", corpo }),
    alterar: (id: string, corpo: AvisoMudanca) =>
      pedir(buscar, `/equipe/mural/${seg(id)}`, ehAviso, { metodo: "PATCH", corpo }),
    confirmarLeitura: (id: string) =>
      pedir(buscar, `/equipe/mural/${seg(id)}/confirmar-leitura`, ehConfirmacao, { metodo: "POST" }),
  };
}

export type ClienteMural = ReturnType<typeof criarClienteMural>;
