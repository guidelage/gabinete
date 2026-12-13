// Regras puras do editor de fluxos (PR #64): geometria, ligação, desfazer e rótulos. Sem React e sem DOM; o palco só
// desenha o que sai daqui e os testes conferem as regras (ciclo, destino do gatilho, ação só leva a ação) sem navegador.

import { ROTULO_ACAO, ROTULO_OPERADOR, type Aresta, type Catalogo, type Gatilho, type Grafo, type No, type TipoDeAcao, type TipoDeNo } from "./api";

export const LARGURA_NO = 224;
export const ALTURA_NO = 76;
/** Distância (em pixels do canvas) em que a ponta da ligação "imanta" na porta de entrada de um nó. */
export const RAIO_IMA = 36;
export const MAX_NOS = 30;
export const MAX_ARESTAS = 60;

export interface Ponto {
  x: number;
  y: number;
}

/** A saída fica no meio da borda direita; a entrada, no meio da borda esquerda. */
export const saidaDe = (n: Pick<No, "x" | "y">): Ponto => ({ x: n.x + LARGURA_NO, y: n.y + ALTURA_NO / 2 });
export const entradaDe = (n: Pick<No, "x" | "y">): Ponto => ({ x: n.x, y: n.y + ALTURA_NO / 2 });

const arred = (n: number): number => Math.round(n * 10) / 10;

/** Curva de Bézier horizontal entre duas portas (a mesma gramática do organograma, na horizontal). */
export function caminhoDaLigacao(de: Ponto, para: Ponto): string {
  const folga = Math.max(48, Math.abs(para.x - de.x) / 2);
  return `M ${arred(de.x)} ${arred(de.y)} C ${arred(de.x + folga)} ${arred(de.y)}, ${arred(para.x - folga)} ${arred(para.y)}, ${arred(para.x)} ${arred(para.y)}`;
}

export function nosPorId(g: Grafo): Map<string, No> {
  return new Map(g.nos.map((n) => [n.id, n]));
}

function idLivre(g: Grafo, prefixo: string): string {
  const usados = new Set(g.nos.map((n) => n.id));
  for (let i = 1; i <= MAX_NOS + 1; i += 1) if (!usados.has(`${prefixo}${i}`)) return `${prefixo}${i}`;
  return `${prefixo}${usados.size + 1}`;
}

export function configPadrao(tipo: TipoDeNo, gatilho: Gatilho, catalogo: Catalogo | null, acao: TipoDeAcao = "notificar"): Record<string, unknown> {
  if (tipo === "gatilho") return {};
  if (tipo === "condicao") {
    const campo = catalogo?.gatilhos.find((g) => g.tipo === gatilho)?.campos[0];
    if (!campo) return { campo: "", op: "igual", valor: "" };
    return { campo: campo.campo, op: campo.operadores[0] ?? "igual", valor: campo.valores?.[0] ?? (campo.tipo === "numero" ? 1 : "") };
  }
  if (acao === "criar_card") return { acao, area: "legislativo", titulo: "Novo card da automação", descricao: "", prioridade: "media" };
  if (acao === "aplicar_etiqueta") return { acao, etiqueta_id: "" };
  if (acao === "atribuir_responsavel") return { acao, usuario_id: "" };
  return { acao: "notificar", usuarios: [], area: "chefia" };
}

export function adicionarNo(g: Grafo, tipo: Exclude<TipoDeNo, "gatilho">, pos: Ponto, gatilho: Gatilho, catalogo: Catalogo | null, acao: TipoDeAcao = "notificar"): { grafo: Grafo; id: string } | null {
  if (g.nos.length >= MAX_NOS) return null;
  const id = idLivre(g, tipo === "condicao" ? "c" : "a");
  const no: No = { id, tipo, x: Math.round(pos.x), y: Math.round(pos.y), config: configPadrao(tipo, gatilho, catalogo, acao) };
  return { grafo: { ...g, nos: [...g.nos, no] }, id };
}

export function removerNo(g: Grafo, id: string): Grafo {
  const alvo = g.nos.find((n) => n.id === id);
  if (!alvo || alvo.tipo === "gatilho") return g; // o gatilho é o ponto de partida: nunca sai
  return { nos: g.nos.filter((n) => n.id !== id), arestas: g.arestas.filter((a) => a.de !== id && a.para !== id) };
}

export function moverNo(g: Grafo, id: string, x: number, y: number): Grafo {
  return { ...g, nos: g.nos.map((n) => (n.id === id ? { ...n, x: Math.round(x), y: Math.round(y) } : n)) };
}

export function mudarConfig(g: Grafo, id: string, config: Record<string, unknown>): Grafo {
  return { ...g, nos: g.nos.map((n) => (n.id === id ? { ...n, config } : n)) };
}

/** Alcança `alvo` a partir de `origem` seguindo as arestas? (ligar `de -> para` fecharia um ciclo se `para` alcança `de`.) */
export function alcanca(arestas: readonly Aresta[], origem: string, alvo: string): boolean {
  const vistos = new Set<string>();
  const pilha = [origem];
  while (pilha.length > 0) {
    const atual = pilha.pop();
    if (atual === undefined || vistos.has(atual)) continue;
    if (atual === alvo) return true;
    vistos.add(atual);
    for (const a of arestas) if (a.de === atual) pilha.push(a.para);
  }
  return false;
}

export type MotivoDeRecusa = "mesmo_no" | "repetida" | "entrada_do_gatilho" | "acao_so_leva_a_acao" | "ciclo" | "limite" | "no_inexistente";
export const TEXTO_DA_RECUSA: Record<MotivoDeRecusa, string> = {
  mesmo_no: "Um bloco não pode ligar a ele mesmo.",
  repetida: "Esses dois blocos já estão ligados.",
  entrada_do_gatilho: "Nada liga no gatilho: ele é o começo do fluxo.",
  acao_so_leva_a_acao: "Depois de uma ação só pode vir outra ação.",
  ciclo: "Essa ligação criaria um ciclo.",
  limite: "O fluxo chegou ao limite de ligações.",
  no_inexistente: "Bloco não encontrado.",
};

/** Pode ligar `de -> para`? As mesmas regras do servidor (que revalida tudo). */
export function podeLigar(g: Grafo, de: string, para: string): MotivoDeRecusa | null {
  const por = nosPorId(g);
  const a = por.get(de);
  const b = por.get(para);
  if (!a || !b) return "no_inexistente";
  if (de === para) return "mesmo_no";
  if (g.arestas.some((x) => x.de === de && x.para === para)) return "repetida";
  if (b.tipo === "gatilho") return "entrada_do_gatilho";
  if (a.tipo === "acao" && b.tipo !== "acao") return "acao_so_leva_a_acao";
  if (g.arestas.length >= MAX_ARESTAS) return "limite";
  if (alcanca(g.arestas, para, de)) return "ciclo";
  return null;
}

export function ligar(g: Grafo, de: string, para: string): Grafo {
  return podeLigar(g, de, para) === null ? { ...g, arestas: [...g.arestas, { de, para }] } : g;
}

export function desligar(g: Grafo, de: string, para: string): Grafo {
  return { ...g, arestas: g.arestas.filter((a) => !(a.de === de && a.para === para)) };
}

/** O nó cuja ENTRADA está mais perto de `ponto`, dentro do raio do ímã, que aceite a ligação vinda de `de`. */
export function alvoDoIma(g: Grafo, de: string, ponto: Ponto): string | null {
  let melhor: { id: string; d: number } | null = null;
  for (const n of g.nos) {
    if (podeLigar(g, de, n.id) !== null) continue;
    const e = entradaDe(n);
    const d = Math.hypot(e.x - ponto.x, e.y - ponto.y);
    // Soltar sobre o corpo do cartão também vale: a distância ao centro da entrada fica dentro de metade da largura.
    const dentro = ponto.x >= n.x && ponto.x <= n.x + LARGURA_NO && ponto.y >= n.y && ponto.y <= n.y + ALTURA_NO;
    const efetiva = dentro ? 0 : d;
    if (efetiva <= RAIO_IMA && (melhor === null || efetiva < melhor.d)) melhor = { id: n.id, d: efetiva };
  }
  return melhor?.id ?? null;
}

// --- desfazer ----------------------------------------------------------------------------------------------------------
export interface Historico {
  passado: Grafo[];
}
export const LIMITE_DESFAZER = 50;
export const historicoVazio: Historico = { passado: [] };
export function empurrar(h: Historico, antes: Grafo): Historico {
  return { passado: [...h.passado, antes].slice(-LIMITE_DESFAZER) };
}
export function desfazer(h: Historico): { historico: Historico; grafo: Grafo | null } {
  const ultimo = h.passado[h.passado.length - 1];
  return ultimo === undefined ? { historico: h, grafo: null } : { historico: { passado: h.passado.slice(0, -1) }, grafo: ultimo };
}

// --- rótulos -----------------------------------------------------------------------------------------------------------
export interface PessoaMarcavel {
  id: string;
  nome: string;
  handle: string | null;
}

/** "@ana" ou "Ana": como a pessoa marcada aparece no bloco (nunca só o id). */
export const marca = (p: PessoaMarcavel): string => (p.handle ? `@${p.handle}` : p.nome);

export function resumoDoNo(no: No, catalogo: Catalogo | null, gatilho: Gatilho, pessoas: readonly PessoaMarcavel[]): { titulo: string; detalhe: string } {
  if (no.tipo === "gatilho") return { titulo: "Gatilho", detalhe: catalogo?.gatilhos.find((g) => g.tipo === gatilho)?.rotulo ?? gatilho };
  if (no.tipo === "condicao") {
    const c = no.config as { campo?: string; op?: string; valor?: unknown };
    return { titulo: "Se", detalhe: c.campo ? `${c.campo} ${ROTULO_OPERADOR[c.op ?? ""] ?? c.op ?? ""} ${String(c.valor ?? "")}`.trim() : "Escolha a condição" };
  }
  const acao = String(no.config.acao ?? "") as TipoDeAcao;
  const titulo = ROTULO_ACAO[acao] ?? "Ação";
  const nome = (id: unknown) => {
    const p = pessoas.find((x) => x.id === id);
    return p ? marca(p) : "alguém";
  };
  if (acao === "notificar") {
    const ids = Array.isArray(no.config.usuarios) ? no.config.usuarios : [];
    const alvos = [...ids.map(nome), ...(typeof no.config.area === "string" && no.config.area ? [`área ${no.config.area}`] : [])];
    return { titulo, detalhe: alvos.length > 0 ? alvos.join(", ") : "Escolha quem avisar" };
  }
  if (acao === "criar_card") return { titulo, detalhe: String(no.config.titulo ?? "") };
  if (acao === "atribuir_responsavel") return { titulo, detalhe: no.config.usuario_id ? nome(no.config.usuario_id) : "Escolha a pessoa" };
  return { titulo, detalhe: no.config.etiqueta_id ? "Etiqueta escolhida" : "Escolha a etiqueta" };
}

/** O bloco está completo para salvar e ativar? (o servidor confere de novo) */
export function problemaDoNo(no: No): string | null {
  if (no.tipo === "condicao") {
    const c = no.config as { campo?: string; valor?: unknown };
    if (!c.campo || c.valor === "" || c.valor === undefined) return "Complete a condição.";
  }
  if (no.tipo === "acao") {
    const a = String(no.config.acao ?? "");
    if (a === "notificar") {
      const n = Array.isArray(no.config.usuarios) ? no.config.usuarios.length : 0;
      if (n === 0 && !no.config.area) return "Escolha quem será avisado.";
    }
    if (a === "criar_card" && String(no.config.titulo ?? "").trim().length < 3) return "Dê um título ao card.";
    if (a === "aplicar_etiqueta" && !no.config.etiqueta_id) return "Escolha a etiqueta.";
    if (a === "atribuir_responsavel" && !no.config.usuario_id) return "Escolha a pessoa.";
  }
  return null;
}
