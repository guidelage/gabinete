import { cn } from "../../lib/cn";

/**
 * Heatmap dia da semana x faixa de 2 h em SVG puro (zero dependência, zero `style=`, zero hex): as cores são classes de
 * token (`fill-calor-*`, rampa do `estilo.css`, conferida no `identidade.test.ts` nas 4 paletas e nos 2 modos). A cor é
 * só gradação: o número de cada célula vai SEMPRE no `<title>` (tooltip) e o resumo vai escrito no `aria-label` e numa
 * tabela só para leitor de tela.
 */
export interface CelulaDeCalor {
  /** 0 = segunda ... 6 = domingo. */
  dia_semana: number;
  /** 0 = 00h-02h ... 11 = 22h-24h. */
  faixa: number;
  total: number;
}

export const DIAS_CURTOS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"] as const;
export const DIAS_LONGOS = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"] as const;
const COLUNAS = 12;
const LINHAS = 7;

/** "08h-10h" para a faixa 4. */
export const rotuloDaFaixa = (faixa: number): string =>
  `${String(faixa * 2).padStart(2, "0")}h-${String(faixa * 2 + 2).padStart(2, "0")}h`;

const NIVEL_CLASSE = [
  "fill-trilho",
  "fill-calor-fraco",
  "fill-calor-medio",
  "fill-calor-forte",
  "fill-calor-maximo",
] as const;

/** 0 quando não há ação; 1 a 4 proporcional ao maior valor da grade. */
export function nivelDeCalor(total: number, maximo: number): 0 | 1 | 2 | 3 | 4 {
  if (total <= 0 || maximo <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((total / maximo) * 4))) as 1 | 2 | 3 | 4;
}

export interface MapaDeCalorProps {
  celulas: readonly CelulaDeCalor[];
  /** Nome da grade (leitor de tela), ex.: "Atividade do gabinete nos últimos 28 dias". */
  rotulo: string;
  /** Sem eixos nem legenda (cartão da Central). */
  compacto?: boolean;
  className?: string;
}

export function MapaDeCalor({ celulas, rotulo, compacto = false, className }: MapaDeCalorProps) {
  const grade = new Map<string, number>();
  for (const c of celulas) grade.set(`${c.dia_semana}:${c.faixa}`, c.total);
  const maximo = celulas.reduce((m, c) => Math.max(m, c.total), 0);
  const total = celulas.reduce((s, c) => s + c.total, 0);
  const porDia = DIAS_LONGOS.map((_, d) => celulas.filter((c) => c.dia_semana === d).reduce((s, c) => s + c.total, 0));
  const lado = 10;
  const folga = 2;
  const margemEsq = compacto ? 0 : 22;
  const margemTopo = compacto ? 0 : 12;
  const largura = margemEsq + COLUNAS * (lado + folga) - folga;
  const altura = margemTopo + LINHAS * (lado + folga) - folga;
  return (
    <figure className={cn("m-0", className)}>
      <svg
        role="img"
        aria-label={`${rotulo}: ${total} ${total === 1 ? "ação" : "ações"}`}
        viewBox={`0 0 ${largura} ${altura}`}
        focusable="false"
        data-micro="mapa-de-calor"
        className="block h-auto w-full"
      >
        {!compacto &&
          [0, 3, 6, 9].map((f) => (
            <text key={f} x={margemEsq + f * (lado + folga)} y={8} fontSize={7} className="fill-texto-fraco">
              {String(f * 2).padStart(2, "0")}h
            </text>
          ))}
        {DIAS_CURTOS.map((nome, d) => (
          <g key={nome}>
            {!compacto && (
              <text x={0} y={margemTopo + d * (lado + folga) + 8} fontSize={7} className="fill-texto-fraco">
                {nome}
              </text>
            )}
            {Array.from({ length: COLUNAS }, (_, f) => {
              const v = grade.get(`${d}:${f}`) ?? 0;
              const nivel = nivelDeCalor(v, maximo);
              return (
                <rect
                  key={f}
                  x={margemEsq + f * (lado + folga)}
                  y={margemTopo + d * (lado + folga)}
                  width={lado}
                  height={lado}
                  rx={2}
                  data-nivel={nivel}
                  className={NIVEL_CLASSE[nivel]}
                >
                  <title>{`${DIAS_LONGOS[d]}, ${rotuloDaFaixa(f)}: ${v} ${v === 1 ? "ação" : "ações"}`}</title>
                </rect>
              );
            })}
          </g>
        ))}
      </svg>
      <figcaption className="sr-only">
        <table>
          <caption>{rotulo}</caption>
          <thead>
            <tr>
              <th scope="col">Dia</th>
              <th scope="col">Ações</th>
            </tr>
          </thead>
          <tbody>
            {DIAS_LONGOS.map((nome, d) => (
              <tr key={nome}>
                <th scope="row">{nome}</th>
                <td>{porDia[d]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figcaption>
      {!compacto && (
        <div aria-hidden="true" className="mt-2 flex items-center justify-end gap-1.5 text-xs text-texto-fraco">
          menos
          {NIVEL_CLASSE.map((c, i) => (
            <svg key={i} viewBox="0 0 10 10" width={10} height={10} focusable="false">
              <rect width={10} height={10} rx={2} className={c} />
            </svg>
          ))}
          mais
        </div>
      )}
    </figure>
  );
}
