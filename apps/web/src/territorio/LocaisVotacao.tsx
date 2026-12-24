import { ArrowDown, ArrowUp, Building2, Database, MapPinOff, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Seletor } from "../components/ui/seletor";
import { cn } from "../lib/cn";
import { normalizarBairro } from "./bairros-rio";
import type { LinhaPainel, RecorteExportacao } from "./eleitoral-api";
import { comSinal, numero, percentual } from "./graficos-eleitorais";
import { escolasDoBairro } from "./pinos";

const POR_PAGINA = 25;

/** Caso 1: a base não tem escolas (planilha por município/bairro). Nada de mapa vazio: explica e oferece o caminho. */
export function LocaisSemDetalhe({
  aoVerBairro,
  aoVerMunicipio,
  aoVerBases,
}: {
  aoVerBairro: () => void;
  aoVerMunicipio: () => void;
  aoVerBases: () => void;
}) {
  return (
    <section aria-label="Base sem locais de votação" data-sem-locais className="grid gap-3 rounded-campo border border-borda-cartao bg-superficie p-5">
      <span className="inline-flex items-center gap-2 text-texto-fraco">
        <MapPinOff aria-hidden="true" focusable="false" size={18} />
        <span className="etiqueta">Sem detalhamento por escola</span>
      </span>
      <h3 className="m-0 font-display text-lg font-extrabold text-texto">Esta base não tem locais de votação</h3>
      <p className="m-0 max-w-prose text-sm text-texto">
        Esta base foi carregada por município/bairro (planilha consolidada) e não possui detalhamento por escola. Os locais de votação aparecem quando a equipe técnica carregar o arquivo <code>votacao_secao</code> do TSE.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variante="secundaria" tamanho="compacto" onClick={aoVerBairro}>
          Ver por Bairro
        </Button>
        <Button variante="secundaria" tamanho="compacto" onClick={aoVerMunicipio}>
          Ver por Município
        </Button>
        <Button variante="fantasma" tamanho="compacto" onClick={aoVerBases}>
          <Database aria-hidden="true" focusable="false" size={14} />
          Abrir Bases carregadas
        </Button>
      </div>
    </section>
  );
}

/** Caso 1b: a base tem escolas, mas não neste recorte (ex.: outra cidade numa eleição de vereador). */
export function LocaisForaDoRecorte({
  cidade,
  votos,
  aoVerEstado,
  aoVerMunicipio,
}: {
  /** Nome do município filtrado; vazio = estado todo. */
  cidade: string;
  /** Total de votos do recorte, contando o que não tem escola. */
  votos: number;
  aoVerEstado: () => void;
  aoVerMunicipio: () => void;
}) {
  const onde = cidade ? `em ${cidade}` : "no estado";
  return (
    <section aria-label="Sem locais neste recorte" data-fora-do-recorte className="grid gap-3 rounded-campo border border-borda-cartao bg-superficie p-5">
      <span className="inline-flex items-center gap-2 text-texto-fraco">
        <MapPinOff aria-hidden="true" focusable="false" size={18} />
        <span className="etiqueta">Sem locais neste recorte</span>
      </span>
      <h3 className="m-0 font-display text-lg font-extrabold text-texto">
        {votos === 0 ? `Sem votos ${onde} nesta eleição` : `Nenhum local de votação carregado ${onde}`}
      </h3>
      <p className="m-0 max-w-prose text-sm text-texto">
        {votos === 0
          ? `Esta eleição tem locais de votação carregados, mas nenhum voto ${onde}.`
          : `Há ${numero(votos)} votos ${onde}, mas sem detalhamento por escola.`}
      </p>
      <div className="flex flex-wrap gap-2">
        {cidade !== "" && (
          <Button variante="secundaria" tamanho="compacto" onClick={aoVerEstado}>
            Ver locais de todo o estado
          </Button>
        )}
        <Button variante="secundaria" tamanho="compacto" onClick={aoVerMunicipio}>
          Ver por Município
        </Button>
      </div>
    </section>
  );
}

export type Coluna = "nome" | "endereco" | "zona" | "bairro" | "comparacao" | "votos" | "delta" | "pct";
const TEXTO: ReadonlySet<Coluna> = new Set(["nome", "endereco", "bairro"]);
export type Recorte = "todas" | "alta" | "queda" | "novas";

function valorDe(l: LinhaPainel, c: Coluna): string | number | null {
  switch (c) {
    case "nome":
      return l.nm_local_votacao || l.nome;
    case "endereco":
      return l.endereco ?? "";
    case "zona":
      return l.nr_zona ?? null;
    case "bairro":
      return l.bairro ?? "";
    case "comparacao":
      return l.votos_comparacao;
    case "votos":
      return l.votos;
    case "delta":
      return l.delta_votos;
    case "pct":
      return l.delta_percentual;
  }
}

/** Ordena com nulos sempre no fim, qualquer que seja o sentido. */
export function ordenarLocais(linhas: readonly LinhaPainel[], coluna: Coluna, crescente: boolean): LinhaPainel[] {
  const sinal = crescente ? 1 : -1;
  return [...linhas].sort((a, b) => {
    const x = valorDe(a, coluna);
    const y = valorDe(b, coluna);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    if (TEXTO.has(coluna)) return sinal * String(x).localeCompare(String(y), "pt-BR");
    return sinal * (Number(x) - Number(y));
  });
}

/** Sem registro de voto no ano comparado, com disputa no município: a escola é nova para o candidato. */
export const ehNova = (l: LinhaPainel): boolean => !l.sem_disputa_em && l.votos_comparacao === 0;
export const passa = (l: LinhaPainel, r: Recorte): boolean =>
  r === "todas" || (r === "novas" ? ehNova(l) : r === "alta" ? (l.delta_votos ?? 0) > 0 : (l.delta_votos ?? 0) < 0);

const casaBusca = (l: LinhaPainel, q: string): boolean => q === "" || normalizarBairro(`${l.nm_local_votacao ?? l.nome} ${l.endereco ?? ""} ${l.bairro ?? ""}`).includes(q);

export function Chips<T extends string>({ rotulo, opcoes, valor, aoMudar }: { rotulo: string; opcoes: readonly (readonly [T, string])[]; valor: T | null; aoMudar: (v: T) => void }) {
  return (
    <div role="group" aria-label={rotulo} className="flex flex-wrap items-center gap-1.5">
      <span aria-hidden="true" className="text-xs text-texto-fraco">
        {rotulo}
      </span>
      {opcoes.map(([v, texto]) => (
        <button
          key={v}
          type="button"
          aria-pressed={valor === v}
          onClick={() => aoMudar(v)}
          className={cn(
            "inline-flex h-8 cursor-pointer items-center rounded-campo border px-2.5 text-xs font-semibold whitespace-nowrap transicao active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-foco",
            valor === v ? "border-texto bg-superficie text-texto shadow-cartao" : "border-borda-cartao bg-trilho text-texto-fraco [@media(any-hover:hover)]:hover:text-texto",
          )}
        >
          {texto}
        </button>
      ))}
    </div>
  );
}

/** O bairro pedido em "Ver escolas": igualdade no campo `bairro`, nunca trecho de nome ou endereço. */
export interface FiltroBairro {
  rotulo: string;
  /** Polígono da malha da Capital (aceita também os aliases dele); `null` fora da Capital. */
  codigo: string | null;
  grafias: readonly string[];
}

export interface TabelaLocaisProps {
  linhas: readonly LinhaPainel[];
  totalNoServidor: number;
  ano: number | undefined;
  /** `null` = sem comparação: somem as colunas do ano anterior e os filtros de alta e queda. */
  anoComparacao: number | null;
  /** Nenhuma escola tem coordenada: avisa como ganhar os pinos no mapa. */
  semCoordenadas: boolean;
  /** Recorte estadual: o município vai junto do nome da escola. */
  mostrarMunicipio: boolean;
  ativoId: string | null;
  aoAbrir: (id: string) => void;
  filtroBairro?: FiltroBairro | null;
  aoRemoverBairro?: () => void;
  /** Busca, zona e bairro em uso, para a exportação sair com o mesmo recorte. */
  aoMudarRecorte?: (recorte: RecorteExportacao) => void;
  /** As escolas que passam por todos os filtros da tabela: são elas que o mapa recorta em pinos. */
  aoMudarFiltradas?: (f: Filtradas) => void;
  /** Escola a trazer para a tela: a tabela solta o filtro que a esconde, vai à página dela e foca a linha. */
  localizar?: string | null;
  aoLocalizar?: () => void;
}

export interface Filtradas {
  linhas: readonly LinhaPainel[];
  zona: string;
  /** Texto da busca e do filtro rápido, para o rodapé do mapa dizer o que está valendo. */
  busca: string;
  recorte: Recorte;
}

/**
 * As escolas do recorte lado a lado (ano comparado, ano, variação), pesquisáveis, filtráveis e ordenáveis. É a lista do nível
 * Local com ou sem mapa: a linha escolhida e o pino do mapa são a mesma seleção.
 */
export function TabelaLocais({ linhas, totalNoServidor, ano, anoComparacao, semCoordenadas, mostrarMunicipio, ativoId, aoAbrir, filtroBairro = null, aoRemoverBairro, aoMudarRecorte, aoMudarFiltradas, localizar = null, aoLocalizar }: TabelaLocaisProps) {
  const [busca, setBusca] = useState("");
  const [zona, setZona] = useState("");
  const [recorte, setRecorte] = useState<Recorte>("todas");
  const [ordem, setOrdem] = useState<{ coluna: Coluna; crescente: boolean }>({ coluna: "votos", crescente: false });
  const [pagina, setPagina] = useState(1);
  const comparando = anoComparacao !== null;
  const temBairro = linhas.some((l) => Boolean(l.bairro));
  const recorteEfetivo: Recorte = comparando ? recorte : "todas";
  const colunaEfetiva: Coluna = !comparando && ["comparacao", "delta", "pct"].includes(ordem.coluna) ? "votos" : ordem.coluna;

  const zonas = useMemo(() => [...new Set(linhas.flatMap((l) => (l.nr_zona != null ? [l.nr_zona] : [])))].sort((a, b) => a - b), [linhas]);
  const doBairro = useMemo(() => (filtroBairro ? escolasDoBairro(linhas, filtroBairro) : linhas), [linhas, filtroBairro]);
  useEffect(() => {
    const grafias = filtroBairro ? [...new Set(doBairro.map((l) => l.bairro ?? ""))].filter(Boolean) : [];
    aoMudarRecorte?.({ busca, zona, bairros: filtroBairro && grafias.length === 0 ? filtroBairro.grafias : grafias });
  }, [busca, zona, filtroBairro, doBairro, aoMudarRecorte]);
  const filtradas = useMemo(() => {
    const q = normalizarBairro(busca);
    return doBairro.filter(
      (l) =>
        (zona === "" || String(l.nr_zona) === zona) &&
        passa(l, recorteEfetivo) &&
        casaBusca(l, q),
    );
  }, [doBairro, busca, zona, recorteEfetivo]);
  useEffect(() => aoMudarFiltradas?.({ linhas: filtradas, zona, busca, recorte: recorteEfetivo }), [filtradas, zona, busca, recorteEfetivo, aoMudarFiltradas]);
  const ordenadas = useMemo(() => ordenarLocais(filtradas, colunaEfetiva, ordem.crescente), [filtradas, colunaEfetiva, ordem.crescente]);
  const totalPaginas = Math.max(1, Math.ceil(ordenadas.length / POR_PAGINA));
  const atual = Math.min(pagina, totalPaginas);
  const visiveis = ordenadas.slice((atual - 1) * POR_PAGINA, atual * POR_PAGINA);

  // Escola escolhida no mapa: a tabela vai até a página dela. Só a troca da seleção move a página.
  useEffect(() => {
    const i = ordenadas.findIndex((l) => l.chave === ativoId);
    if (i >= 0) setPagina(Math.floor(i / POR_PAGINA) + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ativoId]);

  const secao = useRef<HTMLElement>(null);
  const [procurada, setProcurada] = useState<string | null>(null);
  useEffect(() => {
    if (localizar === null) return;
    aoLocalizar?.();
    const alvo = linhas.find((l) => l.chave === localizar);
    if (!alvo) return;
    // Só cai o filtro que esconde a escola: os outros ficam.
    if (filtroBairro && escolasDoBairro([alvo], filtroBairro).length === 0) aoRemoverBairro?.();
    if (zona !== "" && String(alvo.nr_zona) !== zona) setZona("");
    if (!passa(alvo, recorteEfetivo)) setRecorte("todas");
    if (!casaBusca(alvo, normalizarBairro(busca))) setBusca("");
    setProcurada(localizar);
    // Só um pedido novo dispara.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localizar]);
  // Vai à página da escola e, com a linha já na tela, rola e foca.
  useEffect(() => {
    if (procurada === null) return;
    const i = ordenadas.findIndex((l) => l.chave === procurada);
    if (i < 0) return;
    const destino = Math.floor(i / POR_PAGINA) + 1;
    if (destino !== atual) {
      setPagina(destino);
      return;
    }
    const botao = [...(secao.current?.querySelectorAll<HTMLElement>("[data-local]") ?? [])].find((e) => e.dataset.local === procurada);
    botao?.scrollIntoView?.({ block: "center" });
    botao?.focus();
    setProcurada(null);
  }, [procurada, ordenadas, atual]);

  const ordenar = (coluna: Coluna, crescente: boolean) => {
    setOrdem({ coluna, crescente });
    setPagina(1);
  };
  const cab = (c: Coluna, texto: string, direita = false) => {
    const ativa = colunaEfetiva === c;
    return (
      <th scope="col" aria-sort={ativa ? (ordem.crescente ? "ascending" : "descending") : "none"} className={cn("px-2 py-2 font-semibold", direita ? "text-right" : "text-left")}>
        <button
          type="button"
          onClick={() => ordenar(c, ativa ? !ordem.crescente : TEXTO.has(c))}
          className="inline-flex cursor-pointer items-center gap-1 rounded-campo text-xs font-semibold whitespace-nowrap text-texto-fraco transicao [@media(any-hover:hover)]:hover:text-texto focus-visible:outline-2 focus-visible:outline-foco"
        >
          {texto}
          {ativa && (ordem.crescente ? <ArrowUp aria-hidden="true" focusable="false" size={12} /> : <ArrowDown aria-hidden="true" focusable="false" size={12} />)}
        </button>
      </th>
    );
  };
  const atalho =
    colunaEfetiva === "votos" && !ordem.crescente
      ? "votos"
      : colunaEfetiva === "comparacao" && !ordem.crescente
        ? "comparacao"
        : colunaEfetiva === "delta"
          ? ordem.crescente
            ? "queda"
            : "alta"
          : colunaEfetiva === "nome" && ordem.crescente
            ? "nome"
            : null;
  const atalhos: (readonly ["votos" | "comparacao" | "alta" | "queda" | "nome", string])[] = comparando
    ? [["votos", String(ano)], ["comparacao", String(anoComparacao)], ["alta", "Maior alta"], ["queda", "Maior queda"], ["nome", "Nome"]]
    : [["votos", String(ano)], ["nome", "Nome"]];

  return (
    <section ref={secao} aria-label="Locais de votação" data-tabela-locais className="grid min-w-0 gap-3">
      {semCoordenadas && (
        <Alert variante="neutro">
          <strong>{numero(totalNoServidor)} escolas carregadas sem coordenadas geográficas.</strong> Os pinos no mapa e o agrupamento por bairro aparecem quando a equipe técnica carregar o <code>eleitorado_local_votacao.zip</code> do TSE.
        </Alert>
      )}
      {totalNoServidor > linhas.length && (
        <Alert variante="atencao">
          <strong data-recorte-parcial>
            Recorte parcial: {numero(linhas.length)} de {numero(totalNoServidor)} escolas
          </strong>{" "}
          (as mais votadas em {ano}). Busca, filtros e ordenação valem só para elas; escolha uma cidade para ver todas.
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative block min-w-[14rem] flex-1">
          <span className="sr-only">Buscar escola, endereço ou bairro</span>
          <Search aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-texto-fraco" />
          <input
            type="search"
            value={busca}
            onChange={(e) => {
              setBusca(e.target.value);
              setPagina(1);
            }}
            placeholder="Buscar escola, endereço ou bairro"
            className="h-10 w-full rounded-campo border border-borda-campo bg-superficie pr-2 pl-8 text-sm text-texto placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
          />
        </label>
        <div className="w-44">
          <Seletor
            id="locais-zona"
            aria-label="Zona"
            value={zona}
            buscavel
            buscaPlaceholder="Buscar zona…"
            aoMudar={(escolha) => {
              setZona(escolha);
              setPagina(1);
            }}
          >
            <option value="">Todas as zonas</option>
            {zonas.map((z) => (
              <option key={z} value={z}>
                Zona {z}
              </option>
            ))}
          </Seletor>
        </div>
      </div>
      {filtroBairro && (
        <div data-filtro-bairro className="flex">
          <button
            type="button"
            aria-label={`Remover filtro de bairro ${filtroBairro.rotulo}`}
            onClick={() => {
              aoRemoverBairro?.();
              setPagina(1);
            }}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-campo border border-texto bg-superficie px-2.5 text-xs font-semibold text-texto transicao active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-foco"
          >
            Bairro: {filtroBairro.rotulo}
            <X aria-hidden="true" focusable="false" size={13} />
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {comparando && (
          <Chips<Recorte>
            rotulo="Mostrar"
            valor={recorte}
            aoMudar={(r) => {
              setRecorte(r);
              setPagina(1);
            }}
            opcoes={[["todas", "Todas"], ["alta", "Em alta"], ["queda", "Em queda"], ["novas", `Novas em ${ano}`]]}
          />
        )}
        <Chips
          rotulo="Ordenar"
          valor={atalho}
          aoMudar={(a) => ordenar(a === "alta" || a === "queda" ? "delta" : a, a === "queda" || a === "nome")}
          opcoes={atalhos}
        />
      </div>
      {ordenadas.length === 0 ? (
        <p className="m-0 py-3 text-sm text-texto-fraco">
          Nenhuma escola para esse filtro.{filtroBairro && !temBairro ? " As escolas desta base não informam o bairro." : ""}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[46rem] border-collapse text-sm">
            <caption className="sr-only">Locais de votação com os votos de cada eleição e a variação</caption>
            <thead>
              <tr className="border-b border-borda">
                {cab("nome", "Escola")}
                {cab("endereco", "Endereço")}
                {cab("zona", "Zona", true)}
                {temBairro && cab("bairro", "Bairro")}
                {comparando && cab("comparacao", String(anoComparacao), true)}
                {cab("votos", String(ano), true)}
                {comparando && cab("delta", "Variação (Δ)", true)}
                {comparando && cab("pct", "Δ %", true)}
              </tr>
            </thead>
            <tbody>
              {visiveis.map((l) => {
                const ativa = l.chave === ativoId;
                const delta = l.delta_votos;
                const tom = cn((delta ?? 0) > 0 && "text-sucesso", (delta ?? 0) < 0 && "text-perigo");
                return (
                  <tr key={l.chave} data-selecionada={ativa} className={cn("border-b border-borda align-top last:border-b-0", ativa && "bg-selecao")}>
                    <th scope="row" className="px-2 py-1.5 text-left font-medium text-texto">
                      <button
                        type="button"
                        aria-pressed={ativa}
                        data-local={l.chave}
                        onClick={() => aoAbrir(l.chave)}
                        className="inline-flex cursor-pointer items-start gap-1.5 rounded-campo text-left font-medium text-texto transicao focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:underline"
                      >
                        <Building2 aria-hidden="true" focusable="false" size={13} className="mt-0.5 shrink-0 text-texto-fraco" />
                        {l.nm_local_votacao || l.nome}
                      </button>
                      {mostrarMunicipio && l.municipio && <span className="block pl-5 text-xs font-normal text-texto-fraco">{l.municipio}</span>}
                    </th>
                    <td className="px-2 py-1.5 text-texto-fraco">{l.endereco || "—"}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{l.nr_zona ?? "—"}</td>
                    {temBairro && <td className="px-2 py-1.5 text-texto-fraco">{l.bairro || "—"}</td>}
                    {comparando && <td className="px-2 py-1.5 text-right tabular-nums">{l.votos_comparacao === null ? "—" : numero(l.votos_comparacao)}</td>}
                    <td className="px-2 py-1.5 text-right font-semibold text-texto tabular-nums">{numero(l.votos)}</td>
                    {comparando && (
                      <td className={cn("px-2 py-1.5 text-right font-semibold tabular-nums", tom)}>
                        {l.sem_disputa_em ? (
                          <span className="text-xs font-normal whitespace-nowrap text-texto-fraco">Sem disputa em {l.sem_disputa_em}</span>
                        ) : delta === null ? (
                          "—"
                        ) : (
                          comSinal(delta)
                        )}
                      </td>
                    )}
                    {comparando && (
                      <td className={cn("px-2 py-1.5 text-right tabular-nums", tom)}>
                        {ehNova(l) ? <span className="text-xs text-texto-fraco">nova</span> : l.delta_percentual === null ? "—" : `${l.delta_percentual > 0 ? "+" : ""}${percentual(l.delta_percentual)}`}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Páginas dos locais" className="flex items-center justify-between gap-2 text-xs text-texto-fraco tabular-nums">
        <Button variante="secundaria" tamanho="compacto" disabled={atual <= 1} onClick={() => setPagina(atual - 1)}>
          Anterior
        </Button>
        <span>
          Página {atual} de {totalPaginas} · {numero(ordenadas.length)} {ordenadas.length === 1 ? "escola" : "escolas"}
        </span>
        <Button variante="secundaria" tamanho="compacto" disabled={atual >= totalPaginas} onClick={() => setPagina(atual + 1)}>
          Próxima
        </Button>
      </nav>
      {comparando && <p className="m-0 text-xs text-texto-fraco">Entram as escolas com voto em {ano}; "nova" é a que não tinha registro de voto em {anoComparacao}.</p>}
    </section>
  );
}
