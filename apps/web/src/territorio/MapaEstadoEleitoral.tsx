import { useMemo } from "react";

import { nomeMunicipioRj } from "../atende/municipios-rj";
import type { Colorido } from "./camadas-mapa";
import type { LinhaPainel } from "./eleitoral-api";
import { GEOMETRIA_RJ, VIEWBOX_RJ } from "./geometria-rj";
import { numero, percentual } from "./graficos-eleitorais";
import { MapaCoropletico, type AreaMapa, type MarcadorMapa } from "./MapaCoropletico";
import { PROJECAO_RJ, projetar } from "./projecao";

const [LARGURA, ALTURA] = VIEWBOX_RJ.split(" ").slice(2).map(Number) as [number, number];

export interface MapaEstadoEleitoralProps {
  /** Ranking do painel por município (`chave` = IBGE). */
  linhas: readonly LinhaPainel[];
  cores: Colorido;
  /** Contagens do cruzamento (leads do CRM30 e demandas do Disk30) por município. */
  presenca: ReadonlyMap<string, { leads: number; demandas: number }>;
  selecionadoId: string | null;
  aoSelecionar: (id: string | null) => void;
  rodape: string;
  marcadores?: readonly MarcadorMapa[];
  marcadorAtivoId?: string | null;
  aoAbrirMarcador?: (id: string) => void;
  acoes?: React.ReactNode;
  className?: string;
}

/** Projeta locais de votação (lat/lon) sobre a malha do Estado; o que cai fora do recorte é descartado. */
export function marcadoresNoEstado(locais: readonly { id: string; lat: number; lon: number; rotulo: string; linhas: readonly string[] }[]): MarcadorMapa[] {
  return locais.flatMap((l) => {
    const { x, y } = projetar(PROJECAO_RJ, l.lon, l.lat);
    return x < 0 || y < 0 || x > LARGURA || y > ALTURA ? [] : [{ id: l.id, x, y, rotulo: l.rotulo, linhas: l.linhas }];
  });
}

/** Os 92 municípios do RJ coloridos pela camada escolhida. Tooltip: votos, % local, colocação, delta, CRM30 e Disk30. */
export function MapaEstadoEleitoral({ linhas, cores, presenca, selecionadoId, aoSelecionar, rodape, marcadores, marcadorAtivoId, aoAbrirMarcador, acoes, className }: MapaEstadoEleitoralProps) {
  const porIbge = useMemo(() => new Map(linhas.map((l) => [l.chave, l])), [linhas]);
  const areas = useMemo<AreaMapa[]>(
    () =>
      GEOMETRIA_RJ.map((g) => {
        const nome = nomeMunicipioRj(g.codigo) ?? g.codigo;
        const l = porIbge.get(g.codigo);
        const p = presenca.get(g.codigo);
        const votos = l ? `${numero(l.votos)} votos` : "sem votos";
        const detalhe = [l?.percentual_local != null ? `${percentual(l.percentual_local)} local` : null, l?.colocacao_local != null ? `${l.colocacao_local}º lugar` : null]
          .filter(Boolean)
          .join(" · ");
        const delta = l?.sem_disputa_em ? `Sem disputa em ${l.sem_disputa_em}` : l?.delta_votos != null ? `Δ ${l.delta_votos > 0 ? "+" : l.delta_votos < 0 ? "−" : ""}${numero(Math.abs(l.delta_votos))}${l.delta_percentual != null ? ` (${percentual(l.delta_percentual)})` : ""}` : null;
        const presencaTxt = p ? `CRM30 ${numero(p.leads)} · Disk30 ${numero(p.demandas)}` : null;
        const linhasTip = [nome, [votos, detalhe].filter(Boolean).join(" · "), delta, presencaTxt].filter((x): x is string => Boolean(x));
        return {
          id: g.codigo,
          nome,
          d: g.d,
          cx: g.cx,
          cy: g.cy,
          faixa: cores.faixas.get(g.codigo) ?? cores.padrao,
          rotulo: `${nome}: ${linhasTip.slice(1).join("; ")}`,
          linhas: linhasTip,
        };
      }),
    [porIbge, presenca, cores],
  );
  return (
    <MapaCoropletico
      rotuloMapa="Mapa do Estado do Rio de Janeiro: 92 municípios coloridos pela camada escolhida"
      largura={LARGURA}
      altura={ALTURA}
      areas={areas}
      escala={cores.escala}
      selecionadoId={selecionadoId}
      aoSelecionar={aoSelecionar}
      legenda={cores.legenda}
      rodape={rodape}
      {...(marcadores !== undefined ? { marcadores } : {})}
      {...(marcadorAtivoId !== undefined ? { marcadorAtivoId } : {})}
      {...(aoAbrirMarcador !== undefined ? { aoAbrirMarcador } : {})}
      {...(acoes !== undefined ? { acoes } : {})}
      {...(className !== undefined ? { className } : {})}
    />
  );
}
