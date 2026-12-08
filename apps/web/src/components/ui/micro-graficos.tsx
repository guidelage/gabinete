import { cn } from "../../lib/cn";

/** Micro-visualizações em SVG puro (zero dependência), 100% por classes de token: nada de cor direta nem style=. */

interface PilulasDaSemanaProps {
  /** Quantidade por dia (até 7 valores); a altura é proporcional ao maior. */
  valores: readonly number[];
  /** Sobre o card escuro invertido: usa os tokens do próprio card. */
  invertido?: boolean;
  rotulo: string;
  className?: string;
}

/** Sete pílulas verticais (uma por dia), em estilo "WeekPillBars": mostra a carga da semana de relance. */
export function PilulasDaSemana({ valores, invertido = false, rotulo, className }: PilulasDaSemanaProps) {
  const maior = Math.max(1, ...valores);
  const largura = 8;
  const espaco = 5;
  const altura = 28;
  const total = valores.length * largura + (valores.length - 1) * espaco;
  return (
    <svg
      role="img"
      aria-label={rotulo}
      viewBox={`0 0 ${total} ${altura}`}
      width={total}
      height={altura}
      focusable="false"
      data-micro="pilulas-da-semana"
      className={cn("shrink-0", className)}
    >
      {valores.map((v, i) => {
        const h = v === 0 ? 6 : 6 + (v / maior) * (altura - 6);
        return (
          <rect
            key={i}
            x={i * (largura + espaco)}
            y={altura - h}
            width={largura}
            height={h}
            rx={largura / 2}
            className={cn(
              v === 0
                ? invertido
                  ? "fill-sobre-cartao-invertido-fraco/30"
                  : "fill-borda-cartao"
                : invertido
                  ? "fill-sobre-cartao-invertido"
                  : "fill-estagio-a-fazer",
            )}
          />
        );
      })}
    </svg>
  );
}

interface AnelDeProgressoProps {
  /** De 0 a 1. */
  proporcao: number;
  invertido?: boolean;
  rotulo: string;
  tamanho?: number;
  className?: string;
}

/** Anel de progresso ("RingGauge"): trilho e arco com `stroke-dasharray`, saindo de cima. */
export function AnelDeProgresso({ proporcao, invertido = false, rotulo, tamanho = 44, className }: AnelDeProgressoProps) {
  const raio = 18;
  const circunferencia = 2 * Math.PI * raio;
  const p = Math.min(1, Math.max(0, proporcao));
  return (
    <svg
      role="img"
      aria-label={rotulo}
      viewBox="0 0 44 44"
      width={tamanho}
      height={tamanho}
      focusable="false"
      data-micro="anel"
      className={cn("shrink-0 -rotate-90", className)}
    >
      <circle
        cx="22"
        cy="22"
        r={raio}
        fill="none"
        strokeWidth="5"
        className={invertido ? "stroke-sobre-cartao-invertido-fraco/30" : "stroke-borda-cartao"}
      />
      <circle
        cx="22"
        cy="22"
        r={raio}
        fill="none"
        strokeWidth="5"
        strokeLinecap="round"
        strokeDasharray={`${(p * circunferencia).toFixed(2)} ${circunferencia.toFixed(2)}`}
        className={invertido ? "stroke-sobre-cartao-invertido" : "stroke-estagio-a-fazer"}
      />
    </svg>
  );
}
