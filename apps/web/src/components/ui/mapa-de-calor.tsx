import { useRef, useState, type KeyboardEvent } from "react";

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

/** "08h–10h" (travessão) para o tooltip: "Seg · 18h–20h · 5 ações". */
export const faixaCurta = (faixa: number): string => `${String(faixa * 2).padStart(2, "0")}h–${String(faixa * 2 + 2).padStart(2, "0")}h`;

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
  // Compacto (Central): células de 10 que escalam com o cartão. Completo (perfil, Equipe): células de 20 em tamanho
  // natural (a figura nunca passa de 420px), rótulos de 11px em mono.
  const lado = compacto ? 10 : 20;
  const folga = compacto ? 2 : 3;
  const margemEsq = compacto ? 0 : 34;
  const margemTopo = compacto ? 0 : 18;
  const fonte = compacto ? 7 : 11;
  const largura = margemEsq + COLUNAS * (lado + folga) - folga;
  const altura = margemTopo + LINHAS * (lado + folga) - folga;
  const svg = useRef<SVGSVGElement>(null);
  // Dica imediato no mouse e no foco do teclado; um único ponto de Tab (roving) e setas para andar pela grade.
  const [ativa, setAtiva] = useState<{ d: number; f: number } | null>(null);
  const [tab, setTab] = useState<{ d: number; f: number }>({ d: 0, f: 0 });

  function aoTeclar(e: KeyboardEvent<SVGRectElement>, d: number, f: number) {
    const passo: Record<string, [number, number]> = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] };
    const mov = passo[e.key];
    if (e.key === "Home") {
      e.preventDefault();
      foco(d, 0);
    } else if (e.key === "End") {
      e.preventDefault();
      foco(d, COLUNAS - 1);
    } else if (mov) {
      e.preventDefault();
      foco(Math.min(LINHAS - 1, Math.max(0, d + mov[0])), Math.min(COLUNAS - 1, Math.max(0, f + mov[1])));
    }
  }
  function foco(d: number, f: number) {
    setTab({ d, f });
    svg.current?.querySelector<SVGRectElement>(`rect[data-d="${d}"][data-f="${f}"]`)?.focus();
  }

  const texto = (d: number, f: number): string => {
    const v = grade.get(`${d}:${f}`) ?? 0;
    return `${DIAS_CURTOS[d]} · ${faixaCurta(f)} · ${v} ${v === 1 ? "ação" : "ações"}`;
  };

  return (
    <figure className={cn("m-0", compacto ? "w-full" : "w-full max-w-[420px]", className)}>
      <svg
        ref={svg}
        role="group"
        aria-label={`${rotulo}: ${total} ${total === 1 ? "ação" : "ações"}`}
        viewBox={`0 0 ${largura} ${altura}`}
        {...(compacto ? {} : { width: largura, height: altura })}
        focusable="false"
        data-micro="mapa-de-calor"
        className={cn("block h-auto overflow-visible", compacto ? "w-full" : "max-w-full")}
      >
        {!compacto &&
          [0, 3, 6, 9].map((f) => (
            <text key={f} x={margemEsq + f * (lado + folga)} y={11} fontSize={fonte} className="fill-texto-fraco font-mono">
              {String(f * 2).padStart(2, "0")}h
            </text>
          ))}
        {DIAS_CURTOS.map((nome, d) => (
          <g key={nome}>
            {!compacto && (
              <text x={0} y={margemTopo + d * (lado + folga) + lado - 5} fontSize={fonte} className="fill-texto-fraco font-mono">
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
                  rx={compacto ? 2 : 3}
                  data-nivel={nivel}
                  data-d={d}
                  data-f={f}
                  role="img"
                  aria-label={`${DIAS_LONGOS[d]}, ${rotuloDaFaixa(f)}: ${v} ${v === 1 ? "ação" : "ações"}`}
                  tabIndex={tab.d === d && tab.f === f ? 0 : -1}
                  onPointerEnter={() => setAtiva({ d, f })}
                  onPointerLeave={() => setAtiva(null)}
                  onFocus={() => {
                    setTab({ d, f });
                    setAtiva({ d, f });
                  }}
                  onBlur={() => setAtiva(null)}
                  onKeyDown={(e) => aoTeclar(e, d, f)}
                  className={cn(NIVEL_CLASSE[nivel], "cursor-default outline-none focus-visible:stroke-foco focus-visible:stroke-2")}
                />
              );
            })}
          </g>
        ))}
        {ativa !== null && (
          <DicaSvg
            texto={texto(ativa.d, ativa.f)}
            cx={margemEsq + ativa.f * (lado + folga) + lado / 2}
            topo={margemTopo + ativa.d * (lado + folga)}
            lado={lado}
            fonte={fonte}
            larguraTotal={largura}
          />
        )}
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

/** O tooltip da célula, em SVG puro (sem style=): caixa e texto posicionados por atributos, presos às bordas da figura. */
function DicaSvg({ texto, cx, topo, lado, fonte, larguraTotal }: { texto: string; cx: number; topo: number; lado: number; fonte: number; larguraTotal: number }) {
  const largura = Math.ceil(texto.length * fonte * 0.62 + fonte * 1.6);
  const altura = Math.ceil(fonte * 2);
  const x = Math.min(Math.max(cx - largura / 2, 0), Math.max(0, larguraTotal - largura));
  // Acima da célula; na primeira linha não há espaço em cima, então desce para baixo dela.
  const y = topo - altura - 3 >= -altura * 0.2 && topo > altura ? topo - altura - 3 : topo + lado + 3;
  return (
    <g pointerEvents="none" role="presentation" data-dica="">
      <rect x={x} y={y} width={largura} height={altura} rx={6} className="fill-superficie stroke-borda-cartao" strokeWidth={1} />
      <text x={x + largura / 2} y={y + altura / 2 + fonte * 0.34} fontSize={fonte} textAnchor="middle" className="fill-texto font-mono tabular-nums">
        {texto}
      </text>
    </g>
  );
}
