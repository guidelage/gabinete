import { useMemo } from "react";

import type { BairroNoMapa } from "./bairros-rio";
import type { Colorido } from "./camadas-mapa";
import { GEOMETRIA_BAIRROS_RIO, PROJECAO_BAIRROS_RIO, VIEWBOX_BAIRROS_RIO } from "./geometria-bairros-rio";
import { numero, percentual } from "./graficos-eleitorais";
import { MapaCoropletico, type AreaMapa, type MarcadorMapa } from "./MapaCoropletico";
import { projetar } from "./projecao";

const [LARGURA, ALTURA] = VIEWBOX_BAIRROS_RIO.split(" ").slice(2).map(Number) as [number, number];

export interface MapaBairrosRioProps {
  /** Bairros com voto, por código da malha (o que não tem polígono não entra aqui: vai para a reconciliação). */
  bairros: ReadonlyMap<string, BairroNoMapa>;
  cores: Colorido;
  selecionadoId: string | null;
  aoSelecionar: (id: string | null) => void;
  rodape: string;
  marcadores?: readonly MarcadorMapa[];
  marcadorAtivoId?: string | null;
  aoAbrirMarcador?: (id: string) => void;
  acoes?: React.ReactNode;
  className?: string;
}

/** Projeta locais de votação sobre a malha da Capital; o que cai fora do município é descartado. */
export function marcadoresNaCapital(locais: readonly { id: string; lat: number; lon: number; rotulo: string; linhas: readonly string[] }[]): MarcadorMapa[] {
  return locais.flatMap((l) => {
    const { x, y } = projetar(PROJECAO_BAIRROS_RIO, l.lon, l.lat);
    return x < 0 || y < 0 || x > LARGURA || y > ALTURA ? [] : [{ id: l.id, x, y, rotulo: l.rotulo, linhas: l.linhas }];
  });
}

/** Os bairros oficiais da Capital (malha do IPP/Data.Rio, Barra Olímpica incluída), coloridos pela camada. */
export function MapaBairrosRio({ bairros, cores, selecionadoId, aoSelecionar, rodape, marcadores, marcadorAtivoId, aoAbrirMarcador, acoes, className }: MapaBairrosRioProps) {
  const areas = useMemo<AreaMapa[]>(
    () =>
      GEOMETRIA_BAIRROS_RIO.map((g) => {
        const b = bairros.get(g.codigo);
        const l = b?.linha;
        const detalhe = [l?.percentual_local != null ? `${percentual(l.percentual_local)} local` : null, l?.colocacao_local != null ? `${l.colocacao_local}º lugar` : null].filter(Boolean).join(" · ");
        const semDisputa = b?.linhas[0]?.sem_disputa_em; // as linhas de um polígono são do mesmo município
        const delta = semDisputa ? `Sem disputa em ${semDisputa}` : b?.delta_votos != null ? `Δ ${b.delta_votos > 0 ? "+" : b.delta_votos < 0 ? "−" : ""}${numero(Math.abs(b.delta_votos))}` : null;
        const linhasTip = [g.nome, [b ? `${numero(b.votos)} votos` : "sem votos", detalhe].filter(Boolean).join(" · "), delta].filter((x): x is string => Boolean(x));
        return {
          id: g.codigo,
          nome: g.nome,
          d: g.d,
          cx: g.cx,
          cy: g.cy,
          faixa: cores.faixas.get(g.codigo) ?? cores.padrao,
          rotulo: `${g.nome}: ${linhasTip.slice(1).join("; ")}`,
          linhas: linhasTip,
        };
      }),
    [bairros, cores],
  );
  return (
    <MapaCoropletico
      rotuloMapa="Mapa dos bairros da Capital: bairros coloridos pela camada escolhida"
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
