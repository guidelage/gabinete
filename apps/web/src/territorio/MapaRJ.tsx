import { useMemo, useRef, useState, type KeyboardEvent } from "react";

import { nomeMunicipioRj } from "../atende/municipios-rj";
import type { TerritorioMunicipio, TerritorioRegiao } from "../atende/api";
import { cn } from "../lib/cn";
import { GEOMETRIA_RJ, REGIOES_RJ, VIEWBOX_RJ, type GeometriaMunicipio, type RegiaoId } from "./geometria-rj";

/** O que está selecionado no mapa: um município, uma região ou nada. */
export type SelecaoTerritorio = { tipo: "municipio"; codigo: string } | { tipo: "regiao"; id: RegiaoId } | null;

export interface MapaRJProps {
  porMunicipio: readonly TerritorioMunicipio[];
  porRegiao: readonly TerritorioRegiao[];
  selecao: SelecaoTerritorio;
  aoSelecionar: (selecao: SelecaoTerritorio) => void;
  className?: string;
}

const RAIO_MIN = 4;
const RAIO_MAX = 36;
const LARGURA_VB = 1000;
const ALTURA_VB = 715;

/** A letra do token de cor da região (`--mapa-regiao-a` ... `--mapa-regiao-h`) e o número que aparece no mapa. */
const LETRA: Record<RegiaoId, string> = Object.fromEntries(
  REGIOES_RJ.map((r, i) => [r.id, "abcdefgh"[i] ?? "a"]),
) as Record<RegiaoId, string>;
const NUMERO: Record<RegiaoId, number> = Object.fromEntries(REGIOES_RJ.map((r, i) => [r.id, i + 1])) as Record<RegiaoId, number>;

/** A trama de cada região (além da cor): sólido, duas diagonais, pontos, horizontal, vertical, xadrez de linhas e pontos esparsos. */
const TRAMAS: Record<string, { d?: string; pontos?: [number, number, number][] }> = {
  a: {},
  b: { d: "M-2 2L2 -2M0 8L8 0M6 10L10 6" },
  c: { d: "M-2 6L2 10M0 0L8 8M6 -2L10 2" },
  d: {
    pontos: [
      [2, 2, 1],
      [6, 6, 1],
    ],
  },
  e: { d: "M0 4H8" },
  f: { d: "M4 0V8" },
  g: { d: "M0 0L8 8M8 0L0 8" },
  h: { pontos: [[4, 4, 1.4]] },
};

/** Classes literais (o Tailwind só gera o que aparece escrito): a tinta de cada região no <pattern>. */
const FILL_REGIAO: Record<string, string> = {
  a: "fill-mapa-regiao-a",
  b: "fill-mapa-regiao-b",
  c: "fill-mapa-regiao-c",
  d: "fill-mapa-regiao-d",
  e: "fill-mapa-regiao-e",
  f: "fill-mapa-regiao-f",
  g: "fill-mapa-regiao-g",
  h: "fill-mapa-regiao-h",
};

const TEXTO_DEMANDAS = (n: number) => `${n} ${n === 1 ? "demanda" : "demandas"}`;

/** Raio da bolha: a ÁREA é proporcional ao total (raiz quadrada), com piso para a bolha de 1 não sumir. */
export function raioDaBolha(total: number, maximo: number): number {
  if (total <= 0 || maximo <= 0) return 0;
  return Math.max(RAIO_MIN, RAIO_MAX * Math.sqrt(total / maximo));
}

/** Intensidade (opacidade do miolo) de 0,35 a 0,85, proporcional ao total. */
export function intensidadeDaBolha(total: number, maximo: number): number {
  if (total <= 0 || maximo <= 0) return 0;
  return 0.35 + 0.5 * Math.min(1, total / maximo);
}

type Direcao = "esquerda" | "direita" | "cima" | "baixo";

/** O município mais próximo na direção da seta (para a navegação por teclado entre os 92). */
function vizinho(origem: GeometriaMunicipio, direcao: Direcao): GeometriaMunicipio | null {
  let melhor: GeometriaMunicipio | null = null;
  let menor = Number.POSITIVE_INFINITY;
  for (const g of GEOMETRIA_RJ) {
    if (g === origem) continue;
    const dx = g.cx - origem.cx;
    const dy = g.cy - origem.cy;
    const principal = direcao === "direita" ? dx : direcao === "esquerda" ? -dx : direcao === "baixo" ? dy : -dy;
    const lateral = direcao === "direita" || direcao === "esquerda" ? Math.abs(dy) : Math.abs(dx);
    if (principal <= 0.5 || lateral > principal * 1.6) continue;
    const distancia = principal * principal + lateral * lateral * 2;
    if (distancia < menor) {
      menor = distancia;
      melhor = g;
    }
  }
  return melhor;
}

const DIRECAO_DA_TECLA: Record<string, Direcao> = {
  ArrowLeft: "esquerda",
  ArrowRight: "direita",
  ArrowUp: "cima",
  ArrowDown: "baixo",
};

type Ativo = { tipo: "municipio"; codigo: string } | { tipo: "regiao"; id: RegiaoId } | null;

/**
 * Mapa do Estado do Rio de Janeiro em SVG puro e 100% local: os 92 municípios sombreados por região (tinta E trama, então as
 * 8 regiões se distinguem sem depender só da cor), bolhas em (cx, cy) com raio e intensidade proporcionais ao total, números
 * das regiões e legenda. Município é botão (um só Tab; setas andam entre vizinhos), região é botão (círculo numerado ou
 * legenda). Enter, Espaço e clique selecionam; o mesmo gesto de novo limpa. Zero imagem externa, zero `<style>`, zero `style=`.
 */
export function MapaRJ({ porMunicipio, porRegiao, selecao, aoSelecionar, className }: MapaRJProps) {
  const totais = useMemo(() => new Map(porMunicipio.map((m) => [m.municipio_ibge, m.total])), [porMunicipio]);
  const totaisRegiao = useMemo(() => new Map(porRegiao.map((r) => [r.regiao, r.total])), [porRegiao]);
  const maximo = useMemo(() => porMunicipio.reduce((m, x) => Math.max(m, x.total), 0), [porMunicipio]);
  const porCodigo = useMemo(() => new Map(GEOMETRIA_RJ.map((g) => [g.codigo, g])), []);
  const centros = useMemo(() => {
    const soma = new Map<RegiaoId, { x: number; y: number; n: number }>();
    for (const g of GEOMETRIA_RJ) {
      const s = soma.get(g.regiao) ?? { x: 0, y: 0, n: 0 };
      soma.set(g.regiao, { x: s.x + g.cx, y: s.y + g.cy, n: s.n + 1 });
    }
    return new Map([...soma].map(([id, s]) => [id, { x: s.x / s.n, y: s.y / s.n }]));
  }, []);
  const bolhas = useMemo(
    () =>
      GEOMETRIA_RJ.filter((g) => (totais.get(g.codigo) ?? 0) > 0).sort(
        (a, b) => (totais.get(b.codigo) ?? 0) - (totais.get(a.codigo) ?? 0),
      ),
    [totais],
  );

  const [ativo, setAtivo] = useState<Ativo>(null);
  const [foco, setFoco] = useState<string>(() => {
    const maisAtingido = porMunicipio[0]?.municipio_ibge;
    return maisAtingido && porCodigo.has(maisAtingido) ? maisAtingido : (GEOMETRIA_RJ[0]?.codigo ?? "");
  });
  const refs = useRef(new Map<string, SVGPathElement>());

  const codigoSelecionado = selecao?.tipo === "municipio" ? selecao.codigo : null;
  const regiaoSelecionada = selecao?.tipo === "regiao" ? selecao.id : null;
  // O Tab entra no município selecionado (ou no que tinha foco).
  const entrada = codigoSelecionado && porCodigo.has(codigoSelecionado) ? codigoSelecionado : foco;

  function alternarMunicipio(codigo: string) {
    aoSelecionar(codigoSelecionado === codigo ? null : { tipo: "municipio", codigo });
  }
  function alternarRegiao(id: RegiaoId) {
    aoSelecionar(regiaoSelecionada === id ? null : { tipo: "regiao", id });
  }
  const rotuloMunicipio = (codigo: string) => `${nomeMunicipioRj(codigo) ?? codigo}: ${TEXTO_DEMANDAS(totais.get(codigo) ?? 0)}`;
  const nomeRegiao = (id: RegiaoId) => REGIOES_RJ.find((r) => r.id === id)?.nome ?? id;
  const rotuloRegiao = (id: RegiaoId) => `Região ${nomeRegiao(id)}: ${TEXTO_DEMANDAS(totaisRegiao.get(id) ?? 0)}`;

  function aoTeclarMunicipio(e: KeyboardEvent<SVGPathElement>, g: GeometriaMunicipio) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      alternarMunicipio(g.codigo);
      return;
    }
    const direcao = DIRECAO_DA_TECLA[e.key];
    if (direcao) {
      e.preventDefault();
      const prox = vizinho(g, direcao);
      if (prox) {
        setFoco(prox.codigo);
        refs.current.get(prox.codigo)?.focus();
      }
    } else if (e.key === "Escape" && selecao) {
      aoSelecionar(null);
    }
  }
  function aoTeclarBotao(e: KeyboardEvent<SVGGElement>, acao: () => void) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      acao();
    }
  }

  // Tooltip (nome + contagem), desenhado em SVG: sem HTML posicionado por style=.
  const alvo = useMemo(() => {
    if (ativo?.tipo === "municipio") {
      const g = porCodigo.get(ativo.codigo);
      if (!g) return null;
      return {
        x: g.cx,
        y: g.cy,
        r: raioDaBolha(totais.get(g.codigo) ?? 0, maximo),
        linha1: nomeMunicipioRj(g.codigo) ?? g.codigo,
        linha2: TEXTO_DEMANDAS(totais.get(g.codigo) ?? 0),
      };
    }
    if (ativo?.tipo === "regiao") {
      const c = centros.get(ativo.id);
      if (!c) return null;
      return {
        x: c.x,
        y: c.y,
        r: 15,
        linha1: `Região ${nomeRegiao(ativo.id)}`,
        linha2: TEXTO_DEMANDAS(totaisRegiao.get(ativo.id) ?? 0),
      };
    }
    return null;
  }, [ativo, porCodigo, totais, totaisRegiao, centros, maximo]);

  const larguraTooltip = alvo ? Math.max(alvo.linha1.length * 10.5, alvo.linha2.length * 9.5) + 28 : 0;
  const alturaTooltip = 58;
  let tooltipX = 0;
  let tooltipY = 0;
  if (alvo) {
    tooltipX = Math.min(Math.max(alvo.x - larguraTooltip / 2, 6), LARGURA_VB - larguraTooltip - 6);
    tooltipY = alvo.y - alvo.r - alturaTooltip - 10;
    if (tooltipY < 6) tooltipY = Math.min(alvo.y + alvo.r + 10, ALTURA_VB - alturaTooltip - 6);
  }

  const realceHover = ativo?.tipo === "municipio" && ativo.codigo !== codigoSelecionado ? porCodigo.get(ativo.codigo) : undefined;
  const realceSelecionado = codigoSelecionado ? porCodigo.get(codigoSelecionado) : undefined;

  return (
    <div className={className}>
      <svg
        role="group"
        aria-label="Mapa do Estado do Rio de Janeiro: demandas por município e por região"
        viewBox={VIEWBOX_RJ}
        className="block h-auto w-full"
        onPointerLeave={() => setAtivo(null)}
      >
        <defs>
          {REGIOES_RJ.map((r) => {
            const letra = LETRA[r.id];
            const trama = TRAMAS[letra] ?? {};
            return (
              <pattern key={r.id} id={`mapa-trama-${letra}`} patternUnits="userSpaceOnUse" width="8" height="8">
                <rect width="8" height="8" className={FILL_REGIAO[letra]} />
                {trama.d && <path d={trama.d} fill="none" strokeWidth="1" className="stroke-mapa-linha" />}
                {trama.pontos?.map(([x, y, raio]) => (
                  <circle key={`${x}-${y}`} cx={x} cy={y} r={raio} className="fill-mapa-linha" />
                ))}
              </pattern>
            );
          })}
        </defs>

        <g data-camada="municipios">
          {GEOMETRIA_RJ.map((g) => {
            const total = totais.get(g.codigo) ?? 0;
            const esmaecido =
              (codigoSelecionado !== null && g.codigo !== codigoSelecionado) ||
              (regiaoSelecionada !== null && g.regiao !== regiaoSelecionada);
            return (
              <path
                key={g.codigo}
                ref={(el) => {
                  if (el) refs.current.set(g.codigo, el);
                  else refs.current.delete(g.codigo);
                }}
                d={g.d}
                role="button"
                tabIndex={g.codigo === entrada ? 0 : -1}
                aria-label={rotuloMunicipio(g.codigo)}
                aria-pressed={codigoSelecionado === g.codigo}
                data-municipio={g.codigo}
                data-regiao={g.regiao}
                data-total={total}
                data-r={LETRA[g.regiao]}
                data-esmaecido={esmaecido}
                className="mapa-municipio"
                onClick={() => {
                  setFoco(g.codigo);
                  alternarMunicipio(g.codigo);
                }}
                onKeyDown={(e) => aoTeclarMunicipio(e, g)}
                onPointerEnter={() => setAtivo({ tipo: "municipio", codigo: g.codigo })}
                onFocus={() => {
                  setFoco(g.codigo);
                  setAtivo({ tipo: "municipio", codigo: g.codigo });
                }}
                onBlur={() => setAtivo((a) => (a?.tipo === "municipio" && a.codigo === g.codigo ? null : a))}
              />
            );
          })}
        </g>

        {regiaoSelecionada &&
          GEOMETRIA_RJ.filter((g) => g.regiao === regiaoSelecionada).map((g) => (
            <path key={g.codigo} d={g.d} aria-hidden="true" className="mapa-realce" data-realce="regiao" />
          ))}
        {realceSelecionado && (
          <path d={realceSelecionado.d} aria-hidden="true" className="mapa-realce" data-forte="true" data-realce="selecao" />
        )}
        {realceHover && <path d={realceHover.d} aria-hidden="true" className="mapa-realce" data-realce="ativo" />}

        <g aria-hidden="true" data-camada="bolhas">
          {bolhas.map((g) => {
            const total = totais.get(g.codigo) ?? 0;
            return (
              <circle
                key={g.codigo}
                cx={g.cx}
                cy={g.cy}
                r={raioDaBolha(total, maximo)}
                fillOpacity={intensidadeDaBolha(total, maximo)}
                data-bolha={g.codigo}
                data-total={total}
                className="mapa-bolha"
              />
            );
          })}
        </g>

        <g data-camada="regioes">
          {REGIOES_RJ.map((r) => {
            const c = centros.get(r.id);
            if (!c) return null;
            const marcada = regiaoSelecionada === r.id;
            return (
              <g
                key={r.id}
                role="button"
                tabIndex={0}
                aria-label={rotuloRegiao(r.id)}
                aria-pressed={marcada}
                data-regiao-botao={r.id}
                className="mapa-botao-svg"
                onClick={() => alternarRegiao(r.id)}
                onKeyDown={(e) => aoTeclarBotao(e, () => alternarRegiao(r.id))}
                onPointerEnter={() => setAtivo({ tipo: "regiao", id: r.id })}
                onFocus={() => setAtivo({ tipo: "regiao", id: r.id })}
                onBlur={() => setAtivo((a) => (a?.tipo === "regiao" && a.id === r.id ? null : a))}
              >
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={15}
                  strokeWidth={marcada ? 4 : 2}
                  className={cn("fill-cartao", marcada ? "stroke-foco" : "stroke-borda-campo")}
                />
                <text
                  x={c.x}
                  y={c.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize="18"
                  fontWeight="700"
                  className="pointer-events-none fill-texto"
                >
                  {NUMERO[r.id]}
                </text>
              </g>
            );
          })}
        </g>

        {alvo && (
          <g aria-hidden="true" data-tooltip="" pointerEvents="none">
            <rect
              x={tooltipX}
              y={tooltipY}
              width={larguraTooltip}
              height={alturaTooltip}
              rx="10"
              strokeWidth="1.5"
              className="fill-cartao-invertido stroke-borda-cartao-invertido"
            />
            <text x={tooltipX + 14} y={tooltipY + 24} fontSize="19" fontWeight="700" className="fill-sobre-cartao-invertido">
              {alvo.linha1}
            </text>
            <text x={tooltipX + 14} y={tooltipY + 46} fontSize="17" className="fill-sobre-cartao-invertido-fraco">
              {alvo.linha2}
            </text>
          </g>
        )}
      </svg>

      <ul aria-label="Regiões de governo" className="m-0 mt-3 grid list-none grid-cols-2 gap-1.5 p-0 sm:grid-cols-4">
        {REGIOES_RJ.map((r) => {
          const marcada = regiaoSelecionada === r.id;
          return (
            <li key={r.id}>
              <button
                type="button"
                aria-pressed={marcada}
                data-legenda={r.id}
                onClick={() => alternarRegiao(r.id)}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2 rounded-campo border px-2 py-1.5 text-left text-xs text-texto transicao active:scale-[0.98] motion-reduce:active:scale-100",
                  marcada ? "border-foco bg-selecao" : "border-borda-cartao bg-transparent [@media(any-hover:hover)]:hover:bg-selecao",
                )}
              >
                <svg aria-hidden="true" focusable="false" viewBox="0 0 20 20" className="size-5 shrink-0">
                  <rect x="1" y="1" width="18" height="18" rx="4" strokeWidth="1" data-r={LETRA[r.id]} className="mapa-amostra stroke-mapa-linha" />
                </svg>
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate font-semibold">
                    <span className="tabular-nums">{NUMERO[r.id]}</span> · {r.nome}
                  </span>
                  <span className="block text-texto-fraco tabular-nums">{TEXTO_DEMANDAS(totaisRegiao.get(r.id) ?? 0)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
