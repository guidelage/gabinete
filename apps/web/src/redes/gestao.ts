// Gestão de perfis monitorados e de fontes do Radar (PR #66). Editar e pausar; nada é apagado nos perfis (o histórico de
// métricas é permanente), e as fontes passam pela trava de SSRF no servidor (só https público).

import { pedir, type Buscar } from "../mesa/api";
import { CATEGORIAS_PAUTA, type CategoriaPauta } from "./inteligencia";
import type { Rede } from "./api";

export interface CanalMandato {
  id: string;
  rede: Rede;
  nome: string | null;
  handle: string | null;
  url: string | null;
  ativo: boolean;
}
export interface ConcorrenteLinha {
  id: string;
  nome: string;
  partido_ou_cargo: string | null;
  rede: Rede;
  handle: string;
  url_perfil: string | null;
  ativo: boolean;
}
export interface Perfis {
  canais: CanalMandato[];
  concorrentes: ConcorrenteLinha[];
  pode_escrever: boolean;
}
export interface FonteRadar {
  id: string;
  nome: string;
  url_rss: string;
  categoria: CategoriaPauta;
  ativo: boolean;
}
export interface Fontes {
  itens: FonteRadar[];
  pode_gerir: boolean;
}

const ehObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehPerfis = (v: unknown): v is Perfis => ehObj(v) && Array.isArray(v.canais) && Array.isArray(v.concorrentes) && typeof v.pode_escrever === "boolean";
const ehFonte = (v: unknown): v is FonteRadar =>
  ehObj(v) && typeof v.id === "string" && typeof v.nome === "string" && typeof v.url_rss === "string" && typeof v.ativo === "boolean" && (CATEGORIAS_PAUTA as readonly string[]).includes(String(v.categoria));
const ehFontes = (v: unknown): v is Fontes => ehObj(v) && Array.isArray(v.itens) && v.itens.every(ehFonte) && typeof v.pode_gerir === "boolean";
const ehCanal = (v: unknown): v is CanalMandato => ehObj(v) && typeof v.id === "string" && typeof v.rede === "string";
const ehNulo = (v: unknown): v is null => v === null;
const seg = encodeURIComponent;

export function criarClienteGestao(buscar: Buscar = fetch) {
  return {
    perfis: () => pedir(buscar, "/redes/perfis", ehPerfis),
    salvarCanal: (rede: Rede, corpo: { handle: string | null; nome: string; url: string | null; ativo: boolean }) =>
      pedir(buscar, `/redes/canais/${seg(rede)}`, ehCanal, { metodo: "PUT", corpo }),
    fontes: () => pedir(buscar, "/redes/fontes-radar", ehFontes),
    criarFonte: (corpo: { nome: string; url_rss: string; categoria: CategoriaPauta }) => pedir(buscar, "/redes/fontes-radar", ehFonte, { metodo: "POST", corpo }),
    editarFonte: (id: string, corpo: Partial<{ nome: string; url_rss: string; categoria: CategoriaPauta; ativo: boolean }>) =>
      pedir(buscar, `/redes/fontes-radar/${seg(id)}`, ehFonte, { metodo: "PATCH", corpo }),
    apagarFonte: (id: string) => pedir(buscar, `/redes/fontes-radar/${seg(id)}`, ehNulo, { metodo: "DELETE" }),
    pausarConcorrente: (id: string, ativo: boolean) => pedir(buscar, `/redes/concorrentes/${seg(id)}`, ehObj, { metodo: "PATCH", corpo: { ativo } }),
  };
}
export type ClienteGestao = ReturnType<typeof criarClienteGestao>;
