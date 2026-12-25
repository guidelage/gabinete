import { STATUS, type CardLista, type Prioridade } from "./api";

export type ColunaOrdenavel = "titulo" | "area" | "status" | "prioridade" | "responsavel" | "prazo" | "checklist" | "atividade";
export type Sentido = "asc" | "desc";
export interface Ordenacao {
  coluna: ColunaOrdenavel;
  sentido: Sentido;
}

const ORDEM_PRIORIDADE: Record<Prioridade, number> = { baixa: 0, media: 1, alta: 2, urgente: 3 };

/** Ciclo do clique no cabeçalho, como numa planilha: crescente, decrescente e sem ordenação (volta à ordem do servidor). */
export function proximaOrdenacao(atual: Ordenacao | null, coluna: ColunaOrdenavel): Ordenacao | null {
  if (atual?.coluna !== coluna) return { coluna, sentido: "asc" };
  return atual.sentido === "asc" ? { coluna, sentido: "desc" } : null;
}

const texto = (a: string, b: string) => a.localeCompare(b, "pt-BR", { sensitivity: "base", numeric: true });
const instante = (iso: string) => Date.parse(iso);

/** Valor comparável da coluna; `null` é "vazio" e sempre vai para o fim, em qualquer sentido. */
type Chave = string | number | null;

function chaveDe(c: CardLista, coluna: ColunaOrdenavel, areaDe: (c: CardLista) => string): Chave {
  switch (coluna) {
    case "titulo":
      return c.titulo;
    case "area":
      return areaDe(c);
    case "status":
      return STATUS.indexOf(c.status); // ordem do fluxo, não a alfabética
    case "prioridade":
      return ORDEM_PRIORIDADE[c.prioridade];
    case "responsavel":
      return c.responsavel_id === null ? null : (c.responsavel_nome ?? "");
    case "prazo":
    {
      // O mais próximo entre o interno e o legal: é o que a coluna mostra.
      const datas = [c.prazo_interno, c.prazo_externo].flatMap((d) => (d ? [instante(d)] : []));
      return datas.length ? Math.min(...datas) : null;
    }
    case "checklist":
      return c.checklist_total > 0 ? c.checklist_feitos / c.checklist_total : null;
    case "atividade":
      return instante(c.ultima_atividade_em);
  }
}

/** Ordena uma cópia (estável: empate mantém a ordem de chegada, também no sentido decrescente). */
export function ordenarCards(
  itens: readonly CardLista[],
  ordenacao: Ordenacao | null,
  areaDe: (c: CardLista) => string = () => "",
): CardLista[] {
  if (!ordenacao) return [...itens];
  const sinal = ordenacao.sentido === "asc" ? 1 : -1;
  return itens
    .map((c, i) => ({ c, i, k: chaveDe(c, ordenacao.coluna, areaDe) }))
    .sort((x, y) => {
      if (x.k === null || y.k === null) return x.k === y.k ? x.i - y.i : x.k === null ? 1 : -1;
      const d = typeof x.k === "string" && typeof y.k === "string" ? texto(x.k, y.k) : Number(x.k) - Number(y.k);
      return d === 0 || Number.isNaN(d) ? x.i - y.i : d * sinal;
    })
    .map((e) => e.c);
}
