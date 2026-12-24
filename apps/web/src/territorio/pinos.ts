// Que escolas viram pino no mapa do nível Local (contas puras): o recorte escolhido sobre as linhas já filtradas na tabela.
import { casarBairro, normalizarBairro } from "./bairros-rio";
import type { LinhaPainel } from "./eleitoral-api";
import { comSinal, numero } from "./graficos-eleitorais";
import type { FiltroBairro } from "./LocaisVotacao";
import type { MarcadorMapa } from "./MapaCoropletico";
import { coordenadaDoRj } from "./projecao";

export type RecortePinos = "mais" | "menos" | "alta" | "queda" | "todas";
export const TOPO_PINOS = 50;
export const MAX_PINOS = 250;
export const ROTULO_RECORTE: Record<RecortePinos, string> = {
  mais: "Top 50 mais votadas",
  menos: "50 menos votadas",
  alta: "Maior alta (Δ+)",
  queda: "Em queda (Δ−)",
  todas: "Todas do filtro",
};

export const temCoordenada = (l: LinhaPainel): boolean => coordenadaDoRj(l.latitude, l.longitude) !== null;

/** `linhas` já vêm com coordenada: o recorte nunca gasta vaga com escola que não dá para plotar. */
export function recortarEscolas(linhas: readonly LinhaPainel[], recorte: RecortePinos): LinhaPainel[] {
  const delta = (l: LinhaPainel) => l.delta_votos ?? 0;
  if (recorte === "alta") return linhas.filter((l) => delta(l) > 0).sort((a, b) => delta(b) - delta(a)).slice(0, TOPO_PINOS);
  if (recorte === "queda") return linhas.filter((l) => delta(l) < 0).sort((a, b) => delta(a) - delta(b)).slice(0, TOPO_PINOS);
  const porVotos = [...linhas].sort((a, b) => (recorte === "menos" ? a.votos - b.votos : b.votos - a.votos));
  return porVotos.slice(0, recorte === "todas" ? MAX_PINOS : TOPO_PINOS);
}

/** As escolas do bairro pedido: igualdade normalizada no campo `bairro` (ou o polígono da malha), nunca trecho de nome. */
export function escolasDoBairro(linhas: readonly LinhaPainel[], filtro: FiltroBairro): LinhaPainel[] {
  const grafias = new Set(filtro.grafias.map(normalizarBairro));
  return linhas.filter(
    (l) => Boolean(l.bairro) && (grafias.has(normalizarBairro(l.bairro ?? "")) || (filtro.codigo !== null && casarBairro(l.bairro ?? "")?.codigo === filtro.codigo)),
  );
}

export interface PontoEscola {
  id: string;
  lat: number;
  lon: number;
  rotulo: string;
  linhas: readonly string[];
  raio: number;
  tom: NonNullable<MarcadorMapa["tom"]>;
}

/** O raio cresce com a raiz do valor (área proporcional), de 3 a 8 unidades. */
const raio = (valor: number, maximo: number) => 3 + 5 * Math.sqrt(maximo > 0 ? Math.min(1, valor / maximo) : 0);

/** Pinos das escolas: nos recortes de votos o tamanho é o volume; nos de variação, o tamanho do Δ e a cor diz o sentido. */
export function pontosDasEscolas(linhas: readonly LinhaPainel[], recorte: RecortePinos, anos: { ano: number | undefined; comparado: number | null }): PontoEscola[] {
  const porDelta = recorte === "alta" || recorte === "queda";
  const valor = (l: LinhaPainel) => (porDelta ? Math.abs(l.delta_votos ?? 0) : l.votos);
  const maximo = linhas.reduce((m, l) => Math.max(m, valor(l)), 0);
  return linhas.flatMap((l) => {
    const c = coordenadaDoRj(l.latitude, l.longitude);
    if (!c) return [];
    const compara = anos.comparado !== null && l.votos_comparacao !== null;
    const votos = compara ? `${anos.comparado} → ${anos.ano}: ${numero(l.votos_comparacao ?? 0)} → ${numero(l.votos)}` : `${numero(l.votos)} votos`;
    const delta = l.sem_disputa_em ? `Sem disputa em ${l.sem_disputa_em}` : l.delta_votos !== null && anos.comparado !== null ? `Δ ${comSinal(l.delta_votos)}` : "";
    const nome = l.nm_local_votacao || l.nome;
    return [
      {
        id: l.chave,
        lat: c[0],
        lon: c[1],
        rotulo: `${nome}: ${numero(l.votos)} votos`,
        linhas: [nome, l.bairro ?? "", votos, delta].filter(Boolean),
        raio: raio(valor(l), maximo),
        tom: porDelta ? (recorte === "alta" ? "alta" : "queda") : "votos",
      },
    ];
  });
}
