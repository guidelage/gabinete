import { ArrowDown, ArrowUp, Building2, FileUp, MapPinOff, Search } from "lucide-react";
import { useMemo, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { cn } from "../lib/cn";
import { normalizarBairro } from "./bairros-rio";
import type { LinhaPainel } from "./eleitoral-api";
import { comSinal, numero, percentual } from "./graficos-eleitorais";

const POR_PAGINA = 25;

/** Caso 1: a base não tem escolas (planilha por município/bairro). Nada de mapa vazio: explica e oferece o caminho. */
export function LocaisSemDetalhe({
  aoVerBairro,
  aoVerMunicipio,
  aoImportar,
}: {
  aoVerBairro: () => void;
  aoVerMunicipio: () => void;
  aoImportar: () => void;
}) {
  return (
    <section aria-label="Base sem locais de votação" data-sem-locais className="grid gap-3 rounded-campo border border-borda-cartao bg-superficie p-5">
      <span className="inline-flex items-center gap-2 text-texto-fraco">
        <MapPinOff aria-hidden="true" focusable="false" size={18} />
        <span className="etiqueta">Sem detalhamento por escola</span>
      </span>
      <h3 className="m-0 font-display text-lg font-extrabold text-texto">Esta base não tem locais de votação</h3>
      <p className="m-0 max-w-prose text-sm text-texto">
        Esta base foi importada por município/bairro (planilha consolidada) e não possui detalhamento por escola. Para ver locais de votação, importe o arquivo <code>votacao_secao</code> do TSE.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variante="secundaria" tamanho="compacto" onClick={aoVerBairro}>
          Ver por Bairro
        </Button>
        <Button variante="secundaria" tamanho="compacto" onClick={aoVerMunicipio}>
          Ver por Município
        </Button>
        <Button variante="primaria" tamanho="compacto" onClick={aoImportar}>
          <FileUp aria-hidden="true" focusable="false" size={14} />
          Importar do TSE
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

type Coluna = "nome" | "endereco" | "zona" | "bairro" | "votos" | "pct" | "delta";
const TEXTO: ReadonlySet<Coluna> = new Set(["nome", "endereco", "bairro"]);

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
    case "votos":
      return l.votos;
    case "pct":
      return l.pct;
    case "delta":
      return l.delta_votos;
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

/**
 * Caso 2: escolas carregadas, mas sem coordenadas. Em vez de um mapa escuro sem ponto, a área principal vira uma tabela ampla,
 * pesquisável e ordenável (busca, zona, ordem por coluna e páginas), com um aviso discreto de como ganhar os pinos.
 */
export function TabelaLocais({ linhas, totalNoServidor }: { linhas: readonly LinhaPainel[]; totalNoServidor: number }) {
  const [busca, setBusca] = useState("");
  const [zona, setZona] = useState("");
  const [coluna, setColuna] = useState<Coluna>("votos");
  const [crescente, setCrescente] = useState(false);
  const [pagina, setPagina] = useState(1);

  const zonas = useMemo(() => [...new Set(linhas.flatMap((l) => (l.nr_zona != null ? [l.nr_zona] : [])))].sort((a, b) => a - b), [linhas]);
  const filtradas = useMemo(() => {
    const q = normalizarBairro(busca);
    return linhas.filter(
      (l) => (zona === "" || String(l.nr_zona) === zona) && (q === "" || normalizarBairro(`${l.nm_local_votacao ?? l.nome} ${l.endereco ?? ""} ${l.bairro ?? ""}`).includes(q)),
    );
  }, [linhas, busca, zona]);
  const ordenadas = useMemo(() => ordenarLocais(filtradas, coluna, crescente), [filtradas, coluna, crescente]);
  const totalPaginas = Math.max(1, Math.ceil(ordenadas.length / POR_PAGINA));
  const atual = Math.min(pagina, totalPaginas);
  const visiveis = ordenadas.slice((atual - 1) * POR_PAGINA, atual * POR_PAGINA);

  const ordenar = (c: Coluna) => {
    if (c === coluna) setCrescente((v) => !v);
    else {
      setColuna(c);
      setCrescente(TEXTO.has(c));
    }
    setPagina(1);
  };
  const cab = (c: Coluna, texto: string, direita = false) => {
    const ativa = coluna === c;
    return (
      <th scope="col" aria-sort={ativa ? (crescente ? "ascending" : "descending") : "none"} className={cn("px-2 py-2 font-semibold", direita ? "text-right" : "text-left")}>
        <button
          type="button"
          onClick={() => ordenar(c)}
          className="inline-flex cursor-pointer items-center gap-1 rounded-campo text-xs font-semibold text-texto-fraco transicao [@media(any-hover:hover)]:hover:text-texto focus-visible:outline-2 focus-visible:outline-foco"
        >
          {texto}
          {ativa && (crescente ? <ArrowUp aria-hidden="true" focusable="false" size={12} /> : <ArrowDown aria-hidden="true" focusable="false" size={12} />)}
        </button>
      </th>
    );
  };

  return (
    <section aria-label="Locais de votação" data-tabela-locais className="grid min-w-0 gap-3">
      <Alert variante="neutro">
        <strong>{numero(totalNoServidor)} escolas carregadas sem coordenadas geográficas.</strong> Para projetar os pinos no mapa e agrupar por bairro, reimporte anexando também <code>eleitorado_local_votacao.zip</code> do TSE.
      </Alert>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_11rem]">
        <label className="relative mb-4 block self-end">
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
            className="h-9 w-full rounded-campo border border-borda-campo bg-superficie pr-2 pl-8 text-sm text-texto placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
          />
        </label>
        <Campo id="locais-zona" rotulo="Zona">
          <Seletor
            id="locais-zona"
            value={zona} buscavel buscaPlaceholder="Buscar zona…"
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
        </Campo>
      </div>
      {ordenadas.length === 0 ? (
        <p className="m-0 py-3 text-sm text-texto-fraco">Nenhuma escola para esse filtro.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[46rem] border-collapse text-sm">
            <caption className="sr-only">Locais de votação com votos, participação no recorte e variação</caption>
            <thead>
              <tr className="border-b border-borda">
                {cab("nome", "Escola")}
                {cab("endereco", "Endereço")}
                {cab("zona", "Zona", true)}
                {cab("bairro", "Bairro")}
                {cab("votos", "Votos", true)}
                {cab("pct", "% do recorte", true)}
                {cab("delta", "Δ vs. ano anterior", true)}
              </tr>
            </thead>
            <tbody>
              {visiveis.map((l) => (
                <tr key={l.chave} className="border-b border-borda align-top last:border-b-0">
                  <th scope="row" className="px-2 py-2 text-left font-medium text-texto">
                    <span className="inline-flex items-start gap-1.5">
                      <Building2 aria-hidden="true" focusable="false" size={13} className="mt-0.5 shrink-0 text-texto-fraco" />
                      {l.nm_local_votacao || l.nome}
                    </span>
                  </th>
                  <td className="px-2 py-2 text-texto-fraco">{l.endereco || "—"}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{l.nr_zona ?? "—"}</td>
                  <td className="px-2 py-2 text-texto-fraco">{l.bairro || "—"}</td>
                  <td className="px-2 py-2 text-right font-semibold text-texto tabular-nums">{numero(l.votos)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{percentual(l.pct)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">
                    {l.sem_disputa_em ? <span className="text-xs whitespace-nowrap text-texto-fraco">Sem disputa em {l.sem_disputa_em}</span> : l.delta_votos == null ? "—" : comSinal(l.delta_votos)}
                  </td>
                </tr>
              ))}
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
    </section>
  );
}
