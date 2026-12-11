// Layout e regras puras do organograma editável (PR #61). Sem React, sem DOM: o palco só desenha o que sai daqui, e os
// testes conferem a geometria, a ordem e as regras de movimento (ciclo, irmãos) sem navegador.
//
// A árvore é calculada de `gestor_id` por `montarArvore` (Organograma.tsx). Aqui ficam as posições AUTOMÁTICAS (árvore
// "arrumada": cada pai centralizado sobre os filhos), as posições livres que a pessoa salvou (`organograma_x/y`, que mandam
// sobre as automáticas), as curvas dos conectores e a regra do que significa soltar um cartão da bandeja.

import type { ArvoreDoOrganograma } from "./Organograma";

export interface Medidas {
  /** Largura e altura do cartão. */
  largura: number;
  altura: number;
  /** Espaço horizontal entre irmãos e vertical entre gerações. */
  espacoX: number;
  espacoY: number;
}

export const MEDIDAS_COMPACTO: Medidas = { largura: 288, altura: 72, espacoX: 28, espacoY: 72 };
export const MEDIDAS_DETALHADO: Medidas = { largura: 320, altura: 96, espacoX: 28, espacoY: 72 };

export interface Posicao {
  x: number;
  y: number;
}

export interface Ligacao {
  de: string;
  para: string;
}

export interface Disposicao {
  /** Canto superior esquerdo de cada cartão, em pixels do canvas (a posição livre salva, quando há; senão a automática). */
  posicoes: Map<string, Posicao>;
  /** Ids em ordem de leitura (pai antes dos filhos, irmãos da esquerda para a direita; os soltos no quadro por último). */
  ordemDeLeitura: string[];
  ligacoes: Ligacao[];
  /** Caixa que contém todos os cartões (pode começar em coordenada negativa: o quadro é livre). */
  x: number;
  y: number;
  largura: number;
  altura: number;
}

/** A menor caixa que contém todos os cartões de `posicoes`. Vazio: caixa de um cartão na origem. */
export function limitesDe(posicoes: ReadonlyMap<string, Posicao>, medidas: Pick<Medidas, "largura" | "altura">): { x: number; y: number; largura: number; altura: number } {
  if (posicoes.size === 0) return { x: 0, y: 0, largura: medidas.largura, altura: medidas.altura };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of posicoes.values()) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + medidas.largura);
    maxY = Math.max(maxY, p.y + medidas.altura);
  }
  return { x: minX, y: minY, largura: maxX - minX, altura: maxY - minY };
}

/**
 * Posiciona a floresta visível. `visiveis` null = todos. Cada subárvore ocupa a largura dos filhos (ou a do cartão, se
 * maior) e o pai fica no meio do vão entre o primeiro e o último filho; várias raízes ficam lado a lado.
 */
export function dispor(
  arvore: Pick<ArvoreDoOrganograma, "raizes" | "filhos">,
  medidas: Medidas,
  visiveis: ReadonlySet<string> | null,
  /** Posições livres salvas: mandam sobre as automáticas. Raiz sem ninguém abaixo e com posição fixa não ocupa vaga no layout. */
  fixas: ReadonlyMap<string, Posicao> = new Map(),
): Disposicao {
  const { largura, altura, espacoX, espacoY } = medidas;
  const abaixo = (id: string): string[] => (arvore.filhos.get(id) ?? []).filter((f) => visiveis === null || visiveis.has(f));
  const faixa = new Map<string, number>();
  const medir = (id: string, visitados: Set<string>): number => {
    if (visitados.has(id)) return largura;
    visitados.add(id);
    const fs = abaixo(id);
    const soma = fs.reduce((t, f) => t + medir(f, visitados), 0) + espacoX * Math.max(0, fs.length - 1);
    const w = Math.max(largura, soma);
    faixa.set(id, w);
    return w;
  };
  const visiveisRaizes = arvore.raizes.filter((r) => visiveis === null || visiveis.has(r));
  const soltasNoQuadro = visiveisRaizes.filter((r) => fixas.has(r) && abaixo(r).length === 0);
  const raizes = visiveisRaizes.filter((r) => !soltasNoQuadro.includes(r));
  const visitados = new Set<string>();
  for (const r of raizes) medir(r, visitados);

  const posicoes = new Map<string, Posicao>();
  const ordemDeLeitura: string[] = [];
  const ligacoes: Ligacao[] = [];
  const emColocacao = new Set<string>(); // o nó entra aqui antes dos filhos: um laço nos vínculos não recursa sem fim
  const colocar = (id: string, esquerda: number, nivel: number): void => {
    if (posicoes.has(id) || emColocacao.has(id)) return;
    emColocacao.add(id);
    const w = faixa.get(id) ?? largura;
    const fs = abaixo(id).filter((f) => !posicoes.has(f) && !emColocacao.has(f));
    ordemDeLeitura.push(id);
    const y = nivel * (altura + espacoY);
    if (fs.length === 0) {
      posicoes.set(id, { x: esquerda + (w - largura) / 2, y });
      return;
    }
    const somaFilhos = fs.reduce((t, f) => t + (faixa.get(f) ?? largura), 0) + espacoX * (fs.length - 1);
    let cursor = esquerda + (w - somaFilhos) / 2;
    const centros: number[] = [];
    for (const f of fs) {
      const wf = faixa.get(f) ?? largura;
      colocar(f, cursor, nivel + 1);
      centros.push((posicoes.get(f)?.x ?? cursor) + largura / 2);
      ligacoes.push({ de: id, para: f });
      cursor += wf + espacoX;
    }
    const meio = ((centros[0] ?? 0) + (centros[centros.length - 1] ?? 0)) / 2;
    posicoes.set(id, { x: meio - largura / 2, y });
  };
  let cursor = 0;
  const FOLGA_RAIZES = espacoX * 2;
  for (const r of raizes) {
    colocar(r, cursor, 0);
    cursor += (faixa.get(r) ?? largura) + FOLGA_RAIZES;
  }
  // Quem tem posição livre salva vai para onde a pessoa deixou (os soltos no quadro, sem ligação, só existem por isso).
  for (const id of soltasNoQuadro) {
    posicoes.set(id, fixas.get(id) ?? { x: 0, y: 0 });
    ordemDeLeitura.push(id);
  }
  for (const [id, fixa] of fixas) if (posicoes.has(id)) posicoes.set(id, fixa);
  return { posicoes, ordemDeLeitura, ligacoes, ...limitesDe(posicoes, medidas) };
}

const arred = (n: number): number => Math.round(n * 100) / 100;

/** Curva (Bézier cúbica) da base do gestor ao topo do subordinado. Sempre o mesmo formato "M C", para o `motion` interpolar. */
export function caminhoDaLigacao(de: Posicao, para: Posicao, medidas: Pick<Medidas, "largura" | "altura">): string {
  const x1 = de.x + medidas.largura / 2;
  const y1 = de.y + medidas.altura;
  const x2 = para.x + medidas.largura / 2;
  const y2 = para.y;
  const meio = (y1 + y2) / 2;
  return `M ${arred(x1)} ${arred(y1)} C ${arred(x1)} ${arred(meio)}, ${arred(x2)} ${arred(meio)}, ${arred(x2)} ${arred(y2)}`;
}

/** Todos os descendentes (filhos, netos...) de `id`, pelos vínculos reais da árvore. */
export function descendentes(filhos: ReadonlyMap<string, readonly string[]>, id: string): Set<string> {
  const saida = new Set<string>();
  const pilha = [...(filhos.get(id) ?? [])];
  while (pilha.length > 0) {
    const atual = pilha.pop();
    if (atual === undefined || saida.has(atual)) continue;
    saida.add(atual);
    pilha.push(...(filhos.get(atual) ?? []));
  }
  return saida;
}

/** Os ancestrais de `id` (gestor, gestor do gestor...), pelos vínculos reais. */
export function ancestrais(pai: ReadonlyMap<string, string>, id: string): string[] {
  const saida: string[] = [];
  let atual = pai.get(id);
  while (atual !== undefined && !saida.includes(atual)) {
    saida.push(atual);
    atual = pai.get(atual);
  }
  return saida;
}

/** Mover `id` para baixo de `gestor` fecha um laço? (O banco também recusa; isto evita a ida e volta.) */
export function criaCiclo(filhos: ReadonlyMap<string, readonly string[]>, id: string, gestor: string): boolean {
  return gestor === id || descendentes(filhos, id).has(gestor);
}

export type Solta =
  | { tipo: "nada" }
  | { tipo: "ciclo" }
  | { tipo: "vincular"; gestor: string }
  | { tipo: "posicionar"; clienteX: number; clienteY: number };

/**
 * O que significa soltar, no quadro, um cartão que veio da bandeja "Sem gestor definido":
 * - sobre outro cartão: passa a reportar a ele (recusa antes se fechar um ciclo);
 * - sobre o espaço livre do quadro: fica onde foi solto (a tela converte o ponto para coordenada do canvas);
 * - sobre a bandeja, sobre si mesmo ou fora do quadro: nada.
 * Os cartões que já estão no quadro não passam por aqui: eles se movem livremente e só mudam de gestor pela linha de ligação.
 */
export function significadoDaSolta(args: {
  id: string;
  sobre:
    | { tipo: "bandeja" }
    | { tipo: "cartao"; id: string; depoisDoMeio: boolean }
    | { tipo: "palco"; clienteX: number; clienteY: number }
    | { tipo: "vazio" };
  filhos: ReadonlyMap<string, readonly string[]>;
}): Solta {
  const { id, sobre, filhos } = args;
  if (sobre.tipo === "vazio" || sobre.tipo === "bandeja") return { tipo: "nada" };
  if (sobre.tipo === "palco") return { tipo: "posicionar", clienteX: sobre.clienteX, clienteY: sobre.clienteY };
  if (sobre.id === id) return { tipo: "nada" };
  if (criaCiclo(filhos, id, sobre.id)) return { tipo: "ciclo" };
  return { tipo: "vincular", gestor: sobre.id };
}

/**
 * "Auto-organizar": a árvore limpa de TODO o organograma (ignora o filtro de área), sempre nas medidas do cartão detalhado
 * (o maior), para que nenhuma densidade sobreponha cartões. Devolve só quem a sessão pode mover: o banco recusa o lote
 * se houver alguém intocável, então quem não é movível continua onde está.
 */
export function posicoesAutomaticas(
  arvore: Pick<ArvoreDoOrganograma, "raizes" | "filhos">,
  nos: readonly { id: string; pode_mover: boolean }[],
): { id: string; x: number; y: number }[] {
  const { posicoes } = dispor(arvore, MEDIDAS_DETALHADO, null);
  const movivel = new Set(nos.filter((n) => n.pode_mover).map((n) => n.id));
  return [...posicoes.entries()].filter(([id]) => movivel.has(id)).map(([id, p]) => ({ id, x: Math.round(p.x), y: Math.round(p.y) }));
}
