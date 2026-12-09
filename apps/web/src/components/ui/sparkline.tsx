import { cn } from "../../lib/cn";

/**
 * Sparkline em SVG puro: uma linha (e a área sob ela) a partir de uma série de números. Cor por classe de token, nunca
 * hex nem `style=`. Sem série (ou com menos de 2 pontos) desenha só a linha de base, nunca um número inventado.
 */
export type TomDaSparkline = "marca" | "instagram" | "tiktok" | "youtube" | "x" | "invertido";

const LINHA: Record<TomDaSparkline, string> = {
  marca: "stroke-mapa-barra",
  instagram: "stroke-serie-instagram",
  tiktok: "stroke-serie-tiktok",
  youtube: "stroke-serie-youtube",
  x: "stroke-serie-x",
  invertido: "stroke-sobre-cartao-invertido",
};
const AREA: Record<TomDaSparkline, string> = {
  marca: "fill-mapa-barra/15",
  instagram: "fill-serie-instagram/15",
  tiktok: "fill-serie-tiktok/15",
  youtube: "fill-serie-youtube/15",
  x: "fill-serie-x/15",
  invertido: "fill-sobre-cartao-invertido/15",
};

const PONTO: Record<TomDaSparkline, string> = {
  marca: "fill-mapa-barra",
  instagram: "fill-serie-instagram",
  tiktok: "fill-serie-tiktok",
  youtube: "fill-serie-youtube",
  x: "fill-serie-x",
  invertido: "fill-sobre-cartao-invertido",
};

export interface SparklineProps {
  valores: readonly number[];
  rotulo: string;
  tom?: TomDaSparkline;
  largura?: number;
  altura?: number;
  className?: string;
}

/** Os pontos já em coordenadas do viewBox (y invertido), com 2 px de respiro. Exportado para o teste. */
export function pontosDaSerie(valores: readonly number[], largura: number, altura: number): [number, number][] {
  if (valores.length < 2) return [];
  const menor = Math.min(...valores);
  const maior = Math.max(...valores);
  const faixa = maior - menor || 1;
  const util = altura - 4;
  return valores.map((v, i) => [
    Number(((i / (valores.length - 1)) * largura).toFixed(2)),
    Number((2 + util - ((v - menor) / faixa) * util).toFixed(2)),
  ]);
}

export function Sparkline({ valores, rotulo, tom = "marca", largura = 96, altura = 28, className }: SparklineProps) {
  const pontos = pontosDaSerie(valores, largura, altura);
  const linha = pontos.map(([x, y]) => `${x},${y}`).join(" ");
  const ultimo = pontos.at(-1);
  return (
    <svg
      role="img"
      aria-label={rotulo}
      viewBox={`0 0 ${largura} ${altura}`}
      width={largura}
      height={altura}
      focusable="false"
      data-micro="sparkline"
      className={cn("shrink-0", className)}
    >
      {pontos.length < 2 ? (
        <line x1={0} y1={altura - 2} x2={largura} y2={altura - 2} strokeWidth={1.5} className="stroke-borda-cartao" />
      ) : (
        <>
          <polygon points={`0,${altura} ${linha} ${largura},${altura}`} className={AREA[tom]} />
          <polyline
            points={linha}
            fill="none"
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={LINHA[tom]}
          />
          {ultimo !== undefined && <circle cx={ultimo[0]} cy={ultimo[1]} r={2.25} className={PONTO[tom]} />}
        </>
      )}
    </svg>
  );
}
