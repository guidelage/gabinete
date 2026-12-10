// Apoio dos testes de Redes: um cliente da Inteligência (PR #60) que responde "sem nada coletado", sem rede de verdade.
// Dados dos testes são sintéticos e marcados como tal; nenhuma tela de produção importa este arquivo.

import { vi } from "vitest";

import { ok } from "../mesa/teste-apoio";
import type {
  ClienteInteligencia,
  Comparativo,
  ListaConcorrentes,
  ListaPautas,
  ListaVideos,
  Padroes,
} from "./inteligencia";

export const PADROES_VAZIOS: Padroes = {
  cobertura: { total: 0, com_transcricao: 0, classificados: 0, com_views: 0 },
  por_formato: [],
  duracao_top: { media_segundos: null, videos: 0 },
  temas: [],
  ganchos: [],
};

export function clienteInteligenciaFalso(sobrescrever: Partial<Record<keyof ClienteInteligencia, unknown>> = {}): ClienteInteligencia {
  const vazio = {
    comparativo: vi.fn(async () => ok<Comparativo>({ itens: [], ultima_coleta: null })),
    concorrentes: vi.fn(async () => ok<ListaConcorrentes>({ itens: [], pode_escrever: true })),
    videos: vi.fn(async () => ok<ListaVideos>({ itens: [], total: 0, pode_escrever: true, marcas: ["⟦", "⟧"] })),
    padroes: vi.fn(async () => ok<Padroes>(PADROES_VAZIOS)),
    pautas: vi.fn(async () => ok<ListaPautas>({ itens: [], ultima_coleta: null, pode_escrever: true })),
  };
  return { ...vazio, ...sobrescrever } as unknown as ClienteInteligencia;
}
