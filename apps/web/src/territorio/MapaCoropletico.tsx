import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "../lib/cn";
import type { Escala } from "./escala-mapa";
import { usePanZoom } from "./usePanZoom";

/** Uma área do mapa (município ou bairro): a geometria, a faixa de cor (atributo `data-faixa`), o texto lido e o do tooltip. */
export interface AreaMapa {
  id: string;
  nome: string;
  d: string;
  cx: number;
  cy: number;
  /** Faixa da escala: "0".."5" (votos), "-3".."3" (delta), "x" (sem comparação), "o0".."o3" (oportunidade). */
  faixa: string;
  /** Texto lido por leitor de tela (nome + o valor da camada). */
  rotulo: string;
  /** Até 3 linhas do tooltip (a primeira é o nome). */
  linhas: readonly string[];
}
/** Um ponto sobre o mapa (local de votação), já em coordenadas do viewBox. */
export interface MarcadorMapa {
  id: string;
  x: number;
  y: number;
  rotulo: string;
  linhas: readonly string[];
}
export interface ItemLegenda {
  faixa: string;
  rotulo: string;
}

export interface MapaCoropleticoProps {
  rotuloMapa: string;
  largura: number;
  altura: number;
  areas: readonly AreaMapa[];
  escala: Escala;
  selecionadoId: string | null;
  aoSelecionar: (id: string | null) => void;
  legenda: readonly ItemLegenda[];
  /** Fonte e ano/eleição: sempre visíveis no rodapé do mapa. */
  rodape: string;
  marcadores?: readonly MarcadorMapa[];
  marcadorAtivoId?: string | null;
  aoAbrirMarcador?: (id: string) => void;
  /** Botões extras da barra do mapa (voltar, drill-down). */
  acoes?: ReactNode;
  className?: string;
}

type Direcao = "esquerda" | "direita" | "cima" | "baixo";
const DIRECAO: Record<string, Direcao> = { ArrowLeft: "esquerda", ArrowRight: "direita", ArrowUp: "cima", ArrowDown: "baixo" };

function vizinho(areas: readonly AreaMapa[], origem: AreaMapa, direcao: Direcao): AreaMapa | null {
  let melhor: AreaMapa | null = null;
  let menor = Number.POSITIVE_INFINITY;
  for (const g of areas) {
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

type Ativo = { tipo: "area" | "marcador"; id: string } | null;

/**
 * Mapa coroplético em SVG puro e 100% local (os mapas eleitorais do Estado e da Capital usam este núcleo): pan e zoom pelo
 * `viewBox`, cor por classe CSS discreta (`data-esc` + `data-faixa`), legenda interativa, tooltip desenhado em SVG e
 * marcadores clicáveis. Zero `style=`, zero `title=`, zero imagem ou tile externo. Cada área é um botão (um só Tab; as
 * setas andam entre vizinhas); Enter, Espaço e clique selecionam e o mesmo gesto de novo limpa.
 */
export function MapaCoropletico({
  rotuloMapa,
  largura,
  altura,
  areas,
  escala,
  selecionadoId,
  aoSelecionar,
  legenda,
  rodape,
  marcadores = [],
  marcadorAtivoId = null,
  aoAbrirMarcador,
  acoes,
  className,
}: MapaCoropleticoProps) {
  const pz = usePanZoom(largura, altura);
  const { vista, k, zoom } = pz;
  const [ativo, setAtivo] = useState<Ativo>(null);
  const [faixaFoco, setFaixaFoco] = useState<string | null>(null);
  const [foco, setFoco] = useState<string | null>(null);
  const refs = useRef(new Map<string, SVGPathElement>());
  const porId = useMemo(() => new Map(areas.map((a) => [a.id, a])), [areas]);
  const entrada = selecionadoId && porId.has(selecionadoId) ? selecionadoId : foco && porId.has(foco) ? foco : (areas[0]?.id ?? "");
  const selecionada = selecionadoId ? porId.get(selecionadoId) : undefined;
  const hover = ativo?.tipo === "area" && ativo.id !== selecionadoId ? porId.get(ativo.id) : undefined;

  function alternar(id: string) {
    if (pz.cliqueSuprimido()) return;
    aoSelecionar(selecionadoId === id ? null : id);
  }
  function aoTeclar(e: KeyboardEvent<SVGPathElement>, a: AreaMapa) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      alternar(a.id);
      return;
    }
    const direcao = DIRECAO[e.key];
    if (direcao) {
      e.preventDefault();
      const prox = vizinho(areas, a, direcao);
      if (prox) {
        setFoco(prox.id);
        pz.garantirVisivel(prox.cx, prox.cy);
        refs.current.get(prox.id)?.focus();
      }
    } else if (e.key === "Escape" && selecionadoId) {
      aoSelecionar(null);
    }
  }

  // Dica em SVG (sem HTML posicionado por style=), de tamanho constante na tela e preso às bordas da vista.
  const alvo = useMemo(() => {
    if (ativo?.tipo === "area") {
      const a = porId.get(ativo.id);
      return a ? { x: a.cx, y: a.cy, r: 6, linhas: a.linhas } : null;
    }
    if (ativo?.tipo === "marcador") {
      const m = marcadores.find((x) => x.id === ativo.id);
      return m ? { x: m.x, y: m.y, r: 6, linhas: m.linhas } : null;
    }
    return null;
  }, [ativo, porId, marcadores]);
  const linhas = alvo?.linhas ?? [];
  const larguraTip = alvo ? (Math.max(...linhas.map((l, i) => l.length * (i === 0 ? 10 : 8.6)), 60) + 28) * k : 0;
  const alturaTip = (linhas.length * 21 + 16) * k;
  let tipX = 0;
  let tipY = 0;
  if (alvo) {
    tipX = Math.min(Math.max(alvo.x - larguraTip / 2, vista.x + 6 * k), vista.x + vista.w - larguraTip - 6 * k);
    tipY = alvo.y - alvo.r * k - alturaTip - 10 * k;
    if (tipY < vista.y + 6 * k) tipY = Math.min(alvo.y + alvo.r * k + 10 * k, vista.y + vista.h - alturaTip - 6 * k);
  }

  return (
    <div className={className}>
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">{acoes}</div>
        <div role="group" aria-label="Zoom do mapa" className="flex flex-wrap items-center gap-1.5">
          <BotaoMapa rotulo="Aproximar" aoClicar={pz.aproximar} desabilitado={zoom >= 7.99}>
            <ZoomIn aria-hidden="true" focusable="false" size={15} />
            <span aria-hidden="true">+</span>
          </BotaoMapa>
          <BotaoMapa rotulo="Afastar" aoClicar={pz.afastar} desabilitado={zoom <= 1.01}>
            <ZoomOut aria-hidden="true" focusable="false" size={15} />
            <span aria-hidden="true">−</span>
          </BotaoMapa>
          <BotaoMapa rotulo="Resetar" aoClicar={pz.resetar} desabilitado={zoom <= 1.01 && vista.x === 0 && vista.y === 0}>
            <RotateCcw aria-hidden="true" focusable="false" size={14} />
            Resetar
          </BotaoMapa>
          <span data-dica-zoom className="hidden text-xs text-texto-fraco [@media(any-hover:hover)]:inline">
            Ctrl + roda para zoom
          </span>
          <span role="status" aria-live="polite" data-zoom className="min-w-10 text-right text-xs text-texto-fraco tabular-nums">
            {zoom.toFixed(1).replace(".", ",")}×
          </span>
        </div>
      </div>

      <div data-mapa-palco className="rounded-painel border border-borda-cartao bg-mapa-fundo p-2 sm:p-3">
        <svg
          ref={pz.svg}
          role="group"
          aria-label={rotuloMapa}
          viewBox={`${vista.x.toFixed(2)} ${vista.y.toFixed(2)} ${vista.w.toFixed(2)} ${vista.h.toFixed(2)}`}
          data-esc={escala}
          data-zoom={zoom.toFixed(2)}
          className={cn("block h-auto w-full select-none", pz.arrastando ? "cursor-grabbing" : zoom > 1.01 ? "cursor-grab" : "", zoom > 1.01 ? "touch-none" : "touch-pan-y")}
          onPointerLeave={() => setAtivo(null)}
          {...pz.ponteiro}
        >
          <g data-camada="areas">
            {areas.map((a) => (
              <path
                key={a.id}
                ref={(el) => {
                  if (el) refs.current.set(a.id, el);
                  else refs.current.delete(a.id);
                }}
                d={a.d}
                fillRule="evenodd"
                role="button"
                tabIndex={a.id === entrada ? 0 : -1}
                aria-label={a.rotulo}
                aria-pressed={selecionadoId === a.id}
                data-area={a.id}
                data-faixa={a.faixa}
                data-esmaecido={(selecionadoId !== null && a.id !== selecionadoId) || (faixaFoco !== null && a.faixa !== faixaFoco)}
                className="mapa-area"
                onClick={() => {
                  setFoco(a.id);
                  alternar(a.id);
                }}
                onKeyDown={(e) => aoTeclar(e, a)}
                onPointerEnter={() => setAtivo({ tipo: "area", id: a.id })}
                onFocus={() => {
                  setFoco(a.id);
                  pz.garantirVisivel(a.cx, a.cy);
                  setAtivo({ tipo: "area", id: a.id });
                }}
                onBlur={() => setAtivo((x) => (x?.tipo === "area" && x.id === a.id ? null : x))}
              />
            ))}
          </g>

          {/* Contorno por cima dos vizinhos: um filete navy sob o ouro garante contraste nos dois temas. */}
          {hover && <path d={hover.d} fillRule="evenodd" aria-hidden="true" className="mapa-realce-ouro" data-realce="ativo" />}
          {selecionada && (
            <>
              <path d={selecionada.d} fillRule="evenodd" aria-hidden="true" className="mapa-realce-base" />
              <path d={selecionada.d} fillRule="evenodd" aria-hidden="true" className="mapa-realce-ouro" data-forte="true" data-realce="selecao" />
            </>
          )}

          {marcadores.length > 0 && (
            <g data-camada="marcadores">
              {marcadores.map((m) => (
                <circle
                  key={m.id}
                  cx={m.x}
                  cy={m.y}
                  r={(marcadorAtivoId === m.id ? 6.5 : 4.5) * k}
                  role="button"
                  tabIndex={0}
                  aria-label={m.rotulo}
                  data-marcador={m.id}
                  data-ativo={marcadorAtivoId === m.id}
                  className="mapa-marcador"
                  onClick={() => !pz.cliqueSuprimido() && aoAbrirMarcador?.(m.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      aoAbrirMarcador?.(m.id);
                    }
                  }}
                  onPointerEnter={() => setAtivo({ tipo: "marcador", id: m.id })}
                  onFocus={() => setAtivo({ tipo: "marcador", id: m.id })}
                  onBlur={() => setAtivo((x) => (x?.tipo === "marcador" && x.id === m.id ? null : x))}
                />
              ))}
            </g>
          )}

          {alvo && (
            <g aria-hidden="true" data-tooltip="" pointerEvents="none">
              <rect x={tipX} y={tipY} width={larguraTip} height={alturaTip} rx={6 * k} strokeWidth={1 * k} className="fill-cartao stroke-borda-cartao" />
              {linhas.map((l, i) => (
                <text
                  key={`${i}-${l}`}
                  x={tipX + 14 * k}
                  y={tipY + (24 + i * 21) * k}
                  fontSize={(i === 0 ? 17 : 14) * k}
                  fontWeight={i === 0 ? "700" : "500"}
                  className={i === 0 ? "fill-texto tabular-nums" : "fill-texto-fraco tabular-nums"}
                >
                  {l}
                </text>
              ))}
            </g>
          )}
        </svg>

        <ul aria-label="Legenda do mapa" data-legenda className="m-0 mt-2 flex list-none flex-wrap items-center gap-1.5 p-0">
          {legenda.map((item) => (
            <li key={item.faixa}>
              <button
                type="button"
                aria-pressed={faixaFoco === item.faixa}
                data-legenda-faixa={item.faixa}
                onClick={() => setFaixaFoco((f) => (f === item.faixa ? null : item.faixa))}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-campo border px-2 py-1 text-xs text-texto tabular-nums transicao active:scale-[0.97] motion-reduce:active:scale-100",
                  faixaFoco === item.faixa ? "border-foco bg-selecao" : "border-borda-cartao bg-transparent [@media(any-hover:hover)]:hover:bg-selecao",
                )}
              >
                <svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" data-esc={escala} className="size-4 shrink-0">
                  <rect x="1" y="1" width="14" height="14" rx="3" data-faixa={item.faixa} className="mapa-amostra-faixa" />
                </svg>
                {item.rotulo}
              </button>
            </li>
          ))}
        </ul>
        <p data-rodape-mapa className="m-0 mt-2 text-xs text-texto-fraco tabular-nums">
          {rodape}
        </p>
      </div>
    </div>
  );
}

export function BotaoMapa({ rotulo, aoClicar, desabilitado = false, children }: { rotulo: string; aoClicar: () => void; desabilitado?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={rotulo}
      disabled={desabilitado}
      onClick={aoClicar}
      className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-campo border border-borda-campo bg-superficie px-2.5 text-xs font-semibold text-texto transicao active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 motion-reduce:active:scale-100 [@media(any-hover:hover)]:enabled:hover:border-texto focus-visible:outline-2 focus-visible:outline-foco"
    >
      {children}
    </button>
  );
}
