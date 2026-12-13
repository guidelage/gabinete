// Apoio da Consulta30 conversacional (PR #65): cor do projeto por TOKEN (nunca hex), agrupamento por data e a passagem
// da pergunta da Central para a tela. A pergunta fica só em memória do módulo (NUNCA localStorage/sessionStorage: é
// texto do usuário) e é consumida uma única vez.

import type { ConversaResumo, CorProjeto } from "./api";

/** Classes literais (o Tailwind só gera o que enxerga no código). */
export const PONTO_DO_PROJETO: Record<CorProjeto, string> = {
  primaria: "bg-primaria",
  secundaria: "bg-estagio-andamento",
  sucesso: "bg-sucesso",
  atencao: "bg-destaque",
  perigo: "bg-perigo",
  neutra: "bg-texto-fraco",
};
export const ROTULO_COR: Record<CorProjeto, string> = {
  primaria: "Azul",
  secundaria: "Índigo",
  sucesso: "Verde",
  atencao: "Amarelo",
  perigo: "Vermelho",
  neutra: "Cinza",
};

export type FaixaDaConversa = "Fixadas" | "Hoje" | "Últimos 7 dias" | "Anteriores";
export const FAIXAS: readonly FaixaDaConversa[] = ["Fixadas", "Hoje", "Últimos 7 dias", "Anteriores"];

function inicioDoDia(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function faixaDe(c: Pick<ConversaResumo, "fixada" | "atualizado_em">, agora: Date = new Date()): FaixaDaConversa {
  if (c.fixada) return "Fixadas";
  const data = new Date(c.atualizado_em);
  if (Number.isNaN(data.getTime())) return "Anteriores";
  const dias = Math.round((inicioDoDia(agora) - inicioDoDia(data)) / 86_400_000);
  if (dias <= 0) return "Hoje";
  return dias < 7 ? "Últimos 7 dias" : "Anteriores";
}

export function agruparConversas(itens: readonly ConversaResumo[], agora: Date = new Date()): { faixa: FaixaDaConversa; itens: ConversaResumo[] }[] {
  return FAIXAS.map((faixa) => ({ faixa, itens: itens.filter((c) => faixaDe(c, agora) === faixa) })).filter((g) => g.itens.length > 0);
}

// --- pergunta que vem da Central --------------------------------------------------------------------------------------
let pendente: string | null = null;
export function guardarPerguntaDaCentral(texto: string): void {
  pendente = texto.trim() === "" ? null : texto.trim().slice(0, 4000);
}
export function consumirPerguntaDaCentral(): string | null {
  const t = pendente;
  pendente = null;
  return t;
}

export const CARTOES_INICIAIS: readonly { titulo: string; pergunta: string }[] = [
  { titulo: "Demandas paradas", pergunta: "Quais demandas do Flow30 estão paradas ou com prazo vencido?" },
  { titulo: "Atendimentos de hoje", pergunta: "Resuma os atendimentos do Disk30 que precisam de resposta hoje." },
  { titulo: "Lideranças por região", pergunta: "Quais lideranças do CRM30 atuam no meu território?" },
  { titulo: "Agenda da semana", pergunta: "O que está na agenda e na escala desta semana?" },
];

// --- formatação das respostas ---------------------------------------------------------------------------------------------
export interface BlocoDeResposta {
  /** Micro-cabeçalho do módulo (Flow30, Disk30...), quando o bloco começa por um. */
  titulo: string | null;
  paragrafos: string[];
  itens: string[];
}
const MODULOS = ["Flow30", "Disk30", "CRM30", "Agenda", "Escala", "Mural", "Redes", "Radar", "Território", "Nos arquivos anexados", "Sem acesso a"];

/** Separa a resposta por módulo: micro-cabeçalho, parágrafos e listas, em vez de um bloco corrido. Só apresentação. */
export function blocosDaResposta(texto: string): BlocoDeResposta[] {
  return texto
    .split(/\n{2,}/)
    .map((bloco) => bloco.split("\n").filter((l) => l.trim() !== ""))
    .filter((linhas) => linhas.length > 0)
    .map((linhas) => {
      const primeira = linhas[0] ?? "";
      const modulo = MODULOS.find((m) => primeira.startsWith(`${m}:`) || primeira.startsWith(`${m} `));
      const resto = modulo !== undefined ? [primeira.slice(modulo.length).replace(/^[:\s]+/, ""), ...linhas.slice(1)].filter((l) => l !== "") : linhas;
      const itens = resto.filter((l) => /^\s*[-•]\s+/.test(l)).map((l) => l.replace(/^\s*[-•]\s+/, ""));
      const paragrafos = resto.filter((l) => !/^\s*[-•]\s+/.test(l));
      return { titulo: modulo ?? null, paragrafos, itens };
    });
}
