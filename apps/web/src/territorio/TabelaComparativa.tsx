import { ArrowDown, ArrowUp, Search } from "lucide-react";
import { useMemo, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Dica } from "../components/ui/Dica";
import { cn } from "../lib/cn";
import { normalizarBairro } from "./bairros-rio";
import type { LinhaPainel } from "./eleitoral-api";
import { comSinal, numero, percentual } from "./graficos-eleitorais";
import { Chips, ehNova, ordenarLocais, passa, type Coluna, type Recorte } from "./LocaisVotacao";

export interface LinhaComparativa {
  /** O mesmo id de seleção do mapa e do ranking. */
  id: string;
  linha: LinhaPainel;
  /** Bairro da Capital sem polígono: entra na soma, não no mapa. */
  foraDaMalha: boolean;
}

export interface TabelaComparativaProps {
  itens: readonly LinhaComparativa[];
  unidade: "Bairro" | "Município";
  ano: number | undefined;
  /** `null` = sem comparação: somem as colunas do ano anterior, Δ e Δ %. */
  anoComparacao: number | null;
  /** Por que não há comparação, quando o ano comparado existe e não tem este nível. */
  aviso: string | null;
  /** Total oficial do recorte: base do "%". */
  total: number;
  busca: string;
  aoBuscar: (busca: string) => void;
  selecionadoId: string | null;
  aoSelecionar: (id: string) => void;
}

type Atalho = "votos" | "comparacao" | "alta" | "queda" | "pct" | "nome";

const comPct = (v: number | null): string => (v === null ? "—" : `${v > 0 ? "+" : ""}${percentual(v)}`);
const tom = (delta: number | null) => cn((delta ?? 0) > 0 && "text-sucesso", (delta ?? 0) < 0 && "text-perigo");

/** As praças lado a lado (ano comparado, ano, diferença, % e participação), com busca, filtros rápidos e ordenação. */
export function TabelaComparativa({ itens, unidade, ano, anoComparacao, aviso, total, busca, aoBuscar, selecionadoId, aoSelecionar }: TabelaComparativaProps) {
  const [recorte, setRecorte] = useState<Recorte>("todas");
  const [ordem, setOrdem] = useState<{ coluna: Coluna; crescente: boolean }>({ coluna: "votos", crescente: false });
  const comparando = anoComparacao !== null;
  const recorteEfetivo: Recorte = comparando ? recorte : "todas";
  const colunaEfetiva: Coluna = !comparando && ["comparacao", "delta", "pct"].includes(ordem.coluna) ? "votos" : ordem.coluna;
  const parte = unidade === "Bairro" ? "% da cidade" : "% do estado";

  const visiveis = useMemo(() => {
    const q = normalizarBairro(busca);
    const porLinha = new Map(itens.map((i) => [i.linha, i]));
    const filtradas = itens.map((i) => i.linha).filter((l) => passa(l, recorteEfetivo) && (q === "" || normalizarBairro(l.nome).includes(q)));
    return ordenarLocais(filtradas, colunaEfetiva, ordem.crescente).flatMap((l) => porLinha.get(l) ?? []);
  }, [itens, busca, recorteEfetivo, colunaEfetiva, ordem.crescente]);

  const soma = (de: (l: LinhaPainel) => number | null) => visiveis.reduce((s, i) => s + (de(i.linha) ?? 0), 0);
  const antes = soma((l) => l.votos_comparacao);
  const delta = soma((l) => l.delta_votos);
  const agora = soma((l) => l.votos);
  // Praça sem par (sem disputa) entra na soma do ano e não na do anterior: Δ e Δ % do total desmentiriam as duas colunas.
  const comPar = visiveis.filter((i) => i.linha.votos_comparacao !== null);
  const semPar = comPar.length < visiveis.length;
  const agoraComPar = comPar.reduce((s, i) => s + i.linha.votos, 0);
  const porQueSemDelta =
    comPar.length === 0
      ? "Nenhuma praça desta soma tem as duas eleições para comparar."
      : `Há praças sem par na soma. Só entre as comparáveis: ${numero(antes)} → ${numero(agoraComPar)} (${comSinal(delta)}). Veja também o indicador Crescimento vs. anterior.`;
  const semDelta = (
    <Dica content={porQueSemDelta} focavel>
      <span aria-label={`Sem total de diferença. ${porQueSemDelta}`}>—</span>
    </Dica>
  );
  const filtrado = visiveis.length !== itens.length;

  const ordenar = (coluna: Coluna, crescente: boolean) => setOrdem({ coluna, crescente });
  const cab = (c: Coluna, texto: string, direita = true, marca = true) => {
    const ativa = marca && colunaEfetiva === c;
    return (
      <th scope="col" aria-sort={ativa ? (ordem.crescente ? "ascending" : "descending") : "none"} className={cn("px-2 py-2", direita ? "text-right" : "text-left")}>
        <button
          type="button"
          onClick={() => ordenar(c, ativa ? !ordem.crescente : c === "nome")}
          className="inline-flex cursor-pointer items-center gap-1 rounded-campo text-xs font-semibold whitespace-nowrap text-texto-fraco transicao [@media(any-hover:hover)]:hover:text-texto focus-visible:outline-2 focus-visible:outline-foco"
        >
          {texto}
          {ativa && (ordem.crescente ? <ArrowUp aria-hidden="true" focusable="false" size={12} /> : <ArrowDown aria-hidden="true" focusable="false" size={12} />)}
        </button>
      </th>
    );
  };
  const atalho: Atalho | null =
    colunaEfetiva === "delta" ? (ordem.crescente ? "queda" : "alta") : colunaEfetiva === "nome" ? (ordem.crescente ? "nome" : null) : ordem.crescente ? null : (colunaEfetiva as Atalho);
  const atalhos: (readonly [Atalho, string])[] = comparando
    ? [["votos", `Votos ${ano}`], ["comparacao", `Votos ${anoComparacao}`], ["alta", "Maior alta"], ["queda", "Maior queda"], ["pct", "Maior %"], ["nome", "Nome"]]
    : [["votos", `Votos ${ano}`], ["nome", "Nome"]];

  return (
    <div data-tabela-comparativa className="grid min-w-0 gap-3">
      {aviso !== null && (
        <Alert variante="neutro">
          {aviso}
        </Alert>
      )}
      <label className="relative block">
        <span className="sr-only">{unidade === "Bairro" ? "Buscar bairro" : "Buscar município"}</span>
        <Search aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-texto-fraco" />
        <input
          type="search"
          value={busca}
          onChange={(e) => aoBuscar(e.target.value)}
          placeholder={unidade === "Bairro" ? "Buscar bairro" : "Buscar município"}
          className="h-10 w-full rounded-campo border border-borda-campo bg-superficie pr-2 pl-8 text-sm text-texto placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
        />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {comparando && (
          <Chips<Recorte>
            rotulo="Mostrar"
            valor={recorte}
            aoMudar={setRecorte}
            opcoes={[["todas", "Todos"], ["alta", "Em alta"], ["queda", "Em queda"], ["novas", `Novos em ${ano}`]]}
          />
        )}
        <Chips<Atalho>
          rotulo="Ordenar"
          valor={atalho}
          aoMudar={(a) => ordenar(a === "alta" || a === "queda" ? "delta" : a, a === "queda" || a === "nome")}
          opcoes={atalhos}
        />
      </div>
      {visiveis.length === 0 ? (
        <p className="m-0 py-3 text-sm text-texto-fraco">Nada encontrado para esse filtro.</p>
      ) : (
        <div className="relative max-h-[40rem] overflow-auto">
          <table className="w-full min-w-[34rem] border-collapse text-sm">
            <caption className="sr-only">Votos por {unidade === "Bairro" ? "bairro" : "município"}, lado a lado, com a diferença entre as eleições</caption>
            <thead className="sticky top-0 z-10 bg-cartao">
              <tr className="border-b border-borda">
                {cab("nome", unidade, false)}
                {comparando && cab("comparacao", `Votos ${anoComparacao}`)}
                {cab("votos", `Votos ${ano}`)}
                {comparando && cab("delta", "Diferença (Δ)")}
                {comparando && cab("pct", "Δ %")}
                {cab("votos", parte, true, false)}
              </tr>
            </thead>
            <tbody>
              {visiveis.map(({ id, linha: l, foraDaMalha }) => (
                <tr key={l.chave} data-linha={l.nome} className={cn("border-b border-borda last:border-b-0", selecionadoId === id && "bg-selecao")}>
                  <th scope="row" className="px-2 py-1.5 text-left font-medium text-texto">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        aria-pressed={selecionadoId === id}
                        onClick={() => aoSelecionar(id)}
                        className="cursor-pointer rounded-campo text-left font-medium text-texto focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:underline"
                      >
                        {l.nome}
                      </button>
                      {foraDaMalha && <Badge>Fora da malha</Badge>}
                    </span>
                  </th>
                  {comparando && <td className="px-2 py-1.5 text-right tabular-nums">{l.votos_comparacao === null ? "—" : numero(l.votos_comparacao)}</td>}
                  <td className="px-2 py-1.5 text-right font-semibold text-texto tabular-nums">{numero(l.votos)}</td>
                  {comparando && (
                    <td className={cn("px-2 py-1.5 text-right font-semibold tabular-nums", tom(l.delta_votos))}>
                      {l.sem_disputa_em ? (
                        <span className="text-xs font-normal whitespace-nowrap text-texto-fraco">Sem disputa em {l.sem_disputa_em}</span>
                      ) : l.delta_votos === null ? (
                        "—"
                      ) : (
                        comSinal(l.delta_votos)
                      )}
                    </td>
                  )}
                  {comparando && (
                    <td className={cn("px-2 py-1.5 text-right tabular-nums", tom(l.delta_votos))}>
                      {ehNova(l) ? <span className="text-xs text-texto-fraco">novo</span> : comPct(l.delta_percentual)}
                    </td>
                  )}
                  <td className="px-2 py-1.5 text-right text-texto-fraco tabular-nums">{total > 0 ? percentual((l.votos / total) * 100) : "—"}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr data-total className="border-t-2 border-borda font-semibold text-texto">
                <th scope="row" className="px-2 py-2 text-left">{filtrado ? "Total filtrado" : "Total"}</th>
                {comparando && <td className="px-2 py-2 text-right tabular-nums">{comPar.length === 0 ? "—" : numero(antes)}</td>}
                <td className="px-2 py-2 text-right tabular-nums">{numero(agora)}</td>
                {comparando && <td className={cn("px-2 py-2 text-right tabular-nums", !semPar && tom(delta))}>{semPar ? semDelta : comSinal(delta)}</td>}
                {comparando && <td className={cn("px-2 py-2 text-right tabular-nums", !semPar && tom(delta))}>{semPar ? "—" : comPct(antes > 0 ? (delta / antes) * 100 : null)}</td>}
                <td className="px-2 py-2 text-right tabular-nums">{total > 0 ? percentual((agora / total) * 100) : "—"}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
