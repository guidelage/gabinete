import { Crosshair, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as PonteiroReact } from "react";

import { nomeMunicipioRj } from "../atende/municipios-rj";
import type { TerritorioMunicipio, TerritorioRegiao } from "../atende/api";
import { SegmentedControl, type OpcaoSegmento } from "../components/ui/segmented-control";
import { nivelDeCalor } from "../components/ui/mapa-de-calor";
import { cn } from "../lib/cn";
import { GEOMETRIA_RJ, REGIOES_RJ, type GeometriaMunicipio, type RegiaoId } from "./geometria-rj";
import {
  PASSO_DO_ZOOM,
  VISTA_INICIAL,
  agruparEmHexagonos,
  centralizar,
  deslocar,
  estaVisivel,
  limitar,
  nivelDeZoom,
  pontosDoHexagono,
  vistaDaRegiao,
  zoomEm,
  type Vista,
} from "./vista";

/** As três leituras do mapa: regiões (coroplético), círculos proporcionais e hexágonos (hexbin). */
export type VisualizacaoMapa = "regioes" | "circulos" | "hexagonos";
const VISUALIZACOES: readonly OpcaoSegmento<VisualizacaoMapa>[] = [
  { valor: "regioes", rotulo: "Regiões" },
  { valor: "circulos", rotulo: "Círculos" },
  { valor: "hexagonos", rotulo: "Hexágonos" },
];
/** Raio do hexágono, em unidades do mapa: malha fina de micro-hexágonos (~35 colunas no estado inteiro). */
const RAIO_HEXAGONO = 17;

/** O que está selecionado no mapa: um município, uma região ou nada. */
export type SelecaoTerritorio = { tipo: "municipio"; codigo: string } | { tipo: "regiao"; id: RegiaoId } | null;

export interface MapaRJProps {
  porMunicipio: readonly TerritorioMunicipio[];
  porRegiao: readonly TerritorioRegiao[];
  selecao: SelecaoTerritorio;
  aoSelecionar: (selecao: SelecaoTerritorio) => void;
  className?: string;
  /** A leitura com que o mapa abre (padrão: regiões). */
  visualizacaoInicial?: VisualizacaoMapa;
}

const RAIO_MIN = 4;
const RAIO_MAX = 36;

/** A letra de cada região (atributo `data-r`, para seletores e testes) e o número que aparece no mapa. */
const LETRA: Record<RegiaoId, string> = Object.fromEntries(
  REGIOES_RJ.map((r, i) => [r.id, "abcdefgh"[i] ?? "a"]),
) as Record<RegiaoId, string>;
const NUMERO: Record<RegiaoId, number> = Object.fromEntries(REGIOES_RJ.map((r, i) => [r.id, i + 1])) as Record<RegiaoId, number>;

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

type Ativo = { tipo: "municipio"; codigo: string } | { tipo: "regiao"; id: RegiaoId } | { tipo: "hex"; chave: string } | null;

/**
 * Mapa do Estado do Rio de Janeiro em SVG puro e 100% local: os 92 municípios sombreados por região (tinta E trama, então as
 * 8 regiões se distinguem sem depender só da cor), bolhas em (cx, cy) com raio e intensidade proporcionais ao total, números
 * das regiões e legenda. Município é botão (um só Tab; setas andam entre vizinhos), região é botão (círculo numerado ou
 * legenda). Enter, Espaço e clique selecionam; o mesmo gesto de novo limpa. Zero imagem externa, zero `<style>`, zero `style=`.
 */
export function MapaRJ({ porMunicipio, porRegiao, selecao, aoSelecionar, className, visualizacaoInicial = "regioes" }: MapaRJProps) {
  const totais = useMemo(() => new Map(porMunicipio.map((m) => [m.municipio_ibge, m.total])), [porMunicipio]);
  const totaisRegiao = useMemo(() => new Map(porRegiao.map((r) => [r.regiao, r.total])), [porRegiao]);
  const maximo = useMemo(() => porMunicipio.reduce((m, x) => Math.max(m, x.total), 0), [porMunicipio]);
  const maximoRegiao = useMemo(() => porRegiao.reduce((m, x) => Math.max(m, x.total), 0), [porRegiao]);
  /** Nível (0 a 4) de intensidade da região, para o preenchimento coroplético e a amostra da legenda. */
  const nivelRegiao = (id: RegiaoId) => nivelDeCalor(totaisRegiao.get(id) ?? 0, maximoRegiao);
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

  const hexagonos = useMemo(
    () =>
      agruparEmHexagonos(
        GEOMETRIA_RJ.map((g) => ({ codigo: g.codigo, cx: g.cx, cy: g.cy, total: totais.get(g.codigo) ?? 0 })),
        RAIO_HEXAGONO,
      ),
    [totais],
  );
  const maximoHex = useMemo(() => hexagonos.reduce((m, h) => Math.max(m, h.total), 0), [hexagonos]);

  const [ativo, setAtivo] = useState<Ativo>(null);
  const [foco, setFoco] = useState<string>(() => {
    const maisAtingido = porMunicipio[0]?.municipio_ibge;
    return maisAtingido && porCodigo.has(maisAtingido) ? maisAtingido : (GEOMETRIA_RJ[0]?.codigo ?? "");
  });
  const refs = useRef(new Map<string, SVGPathElement>());
  const svg = useRef<SVGSVGElement>(null);
  const [modo, setModo] = useState<VisualizacaoMapa>(visualizacaoInicial);
  const [vista, setVista] = useState<Vista>(VISTA_INICIAL);
  const [arrastando, setArrastando] = useState(false);
  const reduzido = Boolean(useReducedMotion());
  const animacao = useRef<number | null>(null);
  const arrasto = useRef<{ x: number; y: number; vista: Vista; moveu: boolean } | null>(null);
  const suprimirClique = useRef(false);
  const vistaRef = useRef(vista);
  vistaRef.current = vista;
  const zoom = nivelDeZoom(vista);
  // Tamanho do que deve ficar legível na tela (rótulos, tooltip, números das regiões): acompanha o zoom ao contrário.
  const k = vista.w / VISTA_INICIAL.w;
  const neutro = modo !== "regioes";

  const parar = useCallback(() => {
    if (animacao.current !== null) cancelAnimationFrame(animacao.current);
    animacao.current = null;
  }, []);
  // Vai até a vista pedida: em ~220 ms com saída suave, ou direto com "reduzir movimento".
  const irPara = useCallback(
    (alvo: Vista) => {
      parar();
      const destino = limitar(alvo);
      if (reduzido || typeof requestAnimationFrame !== "function") {
        setVista(destino);
        return;
      }
      const origem = vistaRef.current;
      const inicio = performance.now();
      const passo = (agora: number) => {
        const t = Math.min(1, (agora - inicio) / 220);
        const e = 1 - (1 - t) ** 3;
        setVista({
          x: origem.x + (destino.x - origem.x) * e,
          y: origem.y + (destino.y - origem.y) * e,
          w: origem.w + (destino.w - origem.w) * e,
          h: origem.h + (destino.h - origem.h) * e,
        });
        animacao.current = t < 1 ? requestAnimationFrame(passo) : null;
      };
      animacao.current = requestAnimationFrame(passo);
    },
    [parar, reduzido],
  );
  useEffect(() => parar, [parar]);

  // Roda do mouse: aproxima ou afasta mantendo parado o ponto sob o cursor. Ouvinte nativo e não passivo (o React registra
  // a roda como passiva e não deixaria evitar a rolagem da página).
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const aoRolar = (e: WheelEvent) => {
      e.preventDefault();
      parar();
      const caixa = el.getBoundingClientRect();
      if (caixa.width === 0 || caixa.height === 0) return;
      const fator = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0016));
      setVista((v) => zoomEm(v, fator, (e.clientX - caixa.left) / caixa.width, (e.clientY - caixa.top) / caixa.height));
    };
    el.addEventListener("wheel", aoRolar, { passive: false });
    return () => el.removeEventListener("wheel", aoRolar);
  }, [parar]);

  // Arrastar (pan): só depois de 4 px de movimento, para o clique simples seguir selecionando.
  function aoApertar(e: PonteiroReact<SVGSVGElement>) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    arrasto.current = { x: e.clientX, y: e.clientY, vista: vistaRef.current, moveu: false };
  }
  function aoMover(e: PonteiroReact<SVGSVGElement>) {
    const a = arrasto.current;
    const el = svg.current;
    if (!a || !el) return;
    const dx = e.clientX - a.x;
    const dy = e.clientY - a.y;
    if (!a.moveu) {
      if (Math.hypot(dx, dy) < 4) return;
      a.moveu = true;
      parar();
      setArrastando(true);
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // sem captura, o arrasto segue enquanto o ponteiro estiver sobre o mapa
      }
    }
    const caixa = el.getBoundingClientRect();
    if (caixa.width === 0) return;
    const escala = a.vista.w / caixa.width;
    setVista(deslocar(a.vista, -dx * escala, -dy * escala));
  }
  function aoSoltar(e: PonteiroReact<SVGSVGElement>) {
    const a = arrasto.current;
    arrasto.current = null;
    if (!a?.moveu) return;
    setArrastando(false);
    try {
      svg.current?.releasePointerCapture(e.pointerId);
    } catch {
      // já solto
    }
    // O clique que o navegador dispara ao soltar não é uma seleção.
    suprimirClique.current = true;
    setTimeout(() => {
      suprimirClique.current = false;
    }, 0);
  }

  const aproximar = () => irPara(zoomEm(vistaRef.current, PASSO_DO_ZOOM));
  const afastar = () => irPara(zoomEm(vistaRef.current, 1 / PASSO_DO_ZOOM));
  const resetar = () => irPara(VISTA_INICIAL);
  const irParaMetropolitana = () => irPara(vistaDaRegiao("metropolitana"));
  /** O município com foco do teclado nunca fica fora da área visível. */
  const garantirVisivel = (g: GeometriaMunicipio) => {
    if (!estaVisivel(vistaRef.current, g.cx, g.cy)) irPara(centralizar(vistaRef.current, g.cx, g.cy));
  };

  const codigoSelecionado = selecao?.tipo === "municipio" ? selecao.codigo : null;
  const regiaoSelecionada = selecao?.tipo === "regiao" ? selecao.id : null;
  // O Tab entra no município selecionado (ou no que tinha foco).
  const entrada = codigoSelecionado && porCodigo.has(codigoSelecionado) ? codigoSelecionado : foco;

  function alternarMunicipio(codigo: string) {
    if (suprimirClique.current) return;
    aoSelecionar(codigoSelecionado === codigo ? null : { tipo: "municipio", codigo });
  }
  function alternarRegiao(id: RegiaoId) {
    if (suprimirClique.current) return;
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
        garantirVisivel(prox);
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

  // Dica (nome + contagem), desenhado em SVG: sem HTML posicionado por style=.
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
        linha3: `Região ${nomeRegiao(g.regiao)}`,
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
        linha3: `${GEOMETRIA_RJ.filter((g) => g.regiao === ativo.id).length} municípios`,
      };
    }
    if (ativo?.tipo === "hex") {
      const h = hexagonos.find((x) => x.chave === ativo.chave);
      if (!h) return null;
      const nomes = h.codigos.map((c) => nomeMunicipioRj(c) ?? c);
      return {
        x: h.cx,
        y: h.cy,
        r: RAIO_HEXAGONO * 0.9,
        linha1: nomes.length > 1 ? `${nomes[0]} e mais ${nomes.length - 1}` : (nomes[0] ?? "Hexágono"),
        linha2: TEXTO_DEMANDAS(h.total),
        linha3: nomes.length > 1 ? nomes.slice(1, 3).join(" · ") : `Região ${nomeRegiao(porCodigo.get(h.codigos[0] ?? "")?.regiao ?? "metropolitana")}`,
      };
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nomeRegiao é estável (só lê REGIOES_RJ)
  }, [ativo, porCodigo, totais, totaisRegiao, centros, maximo, hexagonos]);

  // O tooltip tem tamanho constante na tela (multiplica por k) e fica preso às bordas da vista.
  const larguraTooltip = alvo ? (Math.max(alvo.linha1.length * 10.5, alvo.linha2.length * 9.5, alvo.linha3.length * 8.5) + 28) * k : 0;
  const alturaTooltip = 78 * k;
  let tooltipX = 0;
  let tooltipY = 0;
  if (alvo) {
    tooltipX = Math.min(Math.max(alvo.x - larguraTooltip / 2, vista.x + 6 * k), vista.x + vista.w - larguraTooltip - 6 * k);
    tooltipY = alvo.y - alvo.r - alturaTooltip - 10 * k;
    if (tooltipY < vista.y + 6 * k) tooltipY = Math.min(alvo.y + alvo.r + 10 * k, vista.y + vista.h - alturaTooltip - 6 * k);
  }

  const hexSelecionado = codigoSelecionado ? hexagonos.find((h) => h.codigos.includes(codigoSelecionado))?.chave : undefined;
  const realceHover = ativo?.tipo === "municipio" && ativo.codigo !== codigoSelecionado ? porCodigo.get(ativo.codigo) : undefined;
  const realceSelecionado = codigoSelecionado ? porCodigo.get(codigoSelecionado) : undefined;

  return (
    <div className={className}>
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl rotulo="Visualização do mapa" opcoes={VISUALIZACOES} valor={modo} aoMudar={setModo} />
        <div role="group" aria-label="Zoom do mapa" className="flex flex-wrap items-center gap-1.5">
          <BotaoDoMapa rotulo="Aproximar" aoClicar={aproximar} desabilitado={zoom >= 7.99}>
            <ZoomIn aria-hidden="true" focusable="false" size={15} />
            <span aria-hidden="true">+</span>
          </BotaoDoMapa>
          <BotaoDoMapa rotulo="Afastar" aoClicar={afastar} desabilitado={zoom <= 1.01}>
            <ZoomOut aria-hidden="true" focusable="false" size={15} />
            <span aria-hidden="true">−</span>
          </BotaoDoMapa>
          <BotaoDoMapa rotulo="Resetar" aoClicar={resetar} desabilitado={zoom <= 1.01 && vista.x === 0 && vista.y === 0}>
            <RotateCcw aria-hidden="true" focusable="false" size={14} />
            Resetar
          </BotaoDoMapa>
          <BotaoDoMapa rotulo="Região Metropolitana" aoClicar={irParaMetropolitana}>
            <Crosshair aria-hidden="true" focusable="false" size={14} />
            Região Metropolitana
          </BotaoDoMapa>
          <span role="status" aria-live="polite" data-zoom className="min-w-10 text-right text-xs text-texto-fraco tabular-nums">
            {zoom.toFixed(1).replace(".", ",")}×
          </span>
        </div>
      </div>
      <div data-palco className="rounded-painel border border-palco-contorno bg-palco-fundo p-2 shadow-cartao sm:p-3">
      <svg
        ref={svg}
        role="group"
        aria-label="Mapa do Estado do Rio de Janeiro: demandas por município e por região"
        viewBox={`${vista.x.toFixed(2)} ${vista.y.toFixed(2)} ${vista.w.toFixed(2)} ${vista.h.toFixed(2)}`}
        data-modo={modo}
        data-zoom={zoom.toFixed(2)}
        className={cn(
          "block h-auto w-full select-none",
          arrastando ? "cursor-grabbing" : zoom > 1.01 ? "cursor-grab" : "",
          zoom > 1.01 ? "touch-none" : "touch-pan-y",
        )}
        onPointerLeave={() => setAtivo(null)}
        onPointerDown={aoApertar}
        onPointerMove={aoMover}
        onPointerUp={aoSoltar}
        onPointerCancel={aoSoltar}
      >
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
                {...(neutro ? { "data-neutro": "true" } : { "data-r": LETRA[g.regiao], "data-nivel": nivelRegiao(g.regiao) })}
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
                  garantirVisivel(g);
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

        {modo !== "hexagonos" && (
          <g aria-hidden="true" data-camada="bolhas">
            {bolhas.map((g) => {
              const total = totais.get(g.codigo) ?? 0;
              // Em "Círculos" o número vai escrito dentro de cada bolha, então o raio tem um piso maior.
              const raio = modo === "circulos" ? Math.max(raioDaBolha(total, maximo), 11) : raioDaBolha(total, maximo);
              return (
                <g key={g.codigo}>
                  <circle
                    cx={g.cx}
                    cy={g.cy}
                    r={raio}
                    fillOpacity={intensidadeDaBolha(total, maximo)}
                    data-pico={nivelDeCalor(total, maximo) === 4}
                    data-bolha={g.codigo}
                    data-total={total}
                    className="mapa-bolha"
                  />
                  {modo === "circulos" && <Contagem x={g.cx} y={g.cy} valor={total} k={k} />}
                </g>
              );
            })}
          </g>
        )}

        {modo === "hexagonos" && (
          <g data-camada="hexagonos" role="presentation">
            {hexagonos.map((h) => (
              <g key={h.chave} data-hexagono={h.chave} data-total={h.total} onPointerEnter={() => setAtivo({ tipo: "hex", chave: h.chave })}>
                <polygon
                  points={pontosDoHexagono(h.cx, h.cy, RAIO_HEXAGONO - 0.8)}
                  data-nivel={nivelDeCalor(h.total, maximoHex)}
                  data-selecionado={h.chave === hexSelecionado}
                  className="mapa-celula"
                />
                {/* Células pequenas: o número só aparece nas mais acesas (o resto vai no tooltip). */}
                {nivelDeCalor(h.total, maximoHex) >= 3 && <Contagem x={h.cx} y={h.cy} valor={h.total} k={k} />}
              </g>
            ))}
          </g>
        )}

        <g data-camada="regioes" display={neutro ? "none" : undefined}>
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
                  r={15 * k}
                  strokeWidth={(marcada ? 4 : 2) * k}
                  className={cn("fill-palco-fundo-alto", marcada ? "stroke-palco-n4" : "stroke-palco-texto-fraco")}
                />
                <text
                  x={c.x}
                  y={c.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={18 * k}
                  fontWeight="700"
                  className="pointer-events-none fill-palco-texto"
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
              rx={6 * k}
              strokeWidth={1.5 * k}
              className="fill-palco-fundo-alto stroke-palco-contorno"
            />
            <text x={tooltipX + 14 * k} y={tooltipY + 24 * k} fontSize={19 * k} fontWeight="700" className="fill-palco-texto tabular-nums">
              {alvo.linha1}
            </text>
            <text x={tooltipX + 14 * k} y={tooltipY + 46 * k} fontSize={17 * k} fontWeight="600" className="fill-palco-n4 tabular-nums">
              {alvo.linha2}
            </text>
            <text x={tooltipX + 14 * k} y={tooltipY + 67 * k} fontSize={14 * k} className="fill-palco-texto-fraco">
              {alvo.linha3}
            </text>
          </g>
        )}
      </svg>
      <div aria-hidden="true" data-escala className="mt-2 flex items-center justify-end gap-2 text-xs text-palco-texto-fraco">
        <span>Menos</span>
        <span className="size-3 rounded-sm bg-palco-n1" />
        <span className="size-3 rounded-sm bg-palco-n2" />
        <span className="size-3 rounded-sm bg-palco-n3" />
        <span className="size-3 rounded-sm bg-palco-n4" />
        <span>Mais</span>
      </div>
      </div>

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
                  <rect x="1" y="1" width="18" height="18" rx="4" strokeWidth="1" data-r={LETRA[r.id]} data-nivel={nivelRegiao(r.id)} className="mapa-amostra stroke-palco-contorno" />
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

function BotaoDoMapa({ rotulo, aoClicar, desabilitado = false, children }: { rotulo: string; aoClicar: () => void; desabilitado?: boolean; children: React.ReactNode }) {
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

/** A contagem escrita no mapa: um chip (fundo do cartão, texto na cor do texto: contraste garantido) de tamanho constante na tela. */
function Contagem({ x, y, valor, k }: { x: number; y: number; valor: number; k: number }) {
  const texto = String(valor);
  const largura = (texto.length * 10 + 12) * k;
  const altura = 20 * k;
  return (
    <g data-contagem="" pointerEvents="none">
      <rect x={x - largura / 2} y={y - altura / 2} width={largura} height={altura} rx={altura / 2} className="fill-palco-fundo-alto stroke-palco-texto-fraco" strokeWidth={1 * k} />
      <text x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize={14 * k} fontWeight="700" className="fill-palco-texto font-mono">
        {texto}
      </text>
    </g>
  );
}
