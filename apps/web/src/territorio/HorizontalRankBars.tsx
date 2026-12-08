import { cn } from "../lib/cn";

export interface ItemRanking {
  id: string;
  rotulo: string;
  valor: number;
  /** Texto auxiliar abaixo do rótulo (ex.: o nome por extenso do órgão). */
  detalhe?: string;
}

export interface HorizontalRankBarsProps {
  /** Nome do ranking (leitor de tela). */
  rotulo: string;
  itens: readonly ItemRanking[];
  /** O item marcado (aria-pressed). */
  selecionadoId?: string | null;
  /** Clicar, Enter ou Espaço num item. Clicar no marcado de novo devolve o mesmo id: quem usa decide se limpa. */
  aoSelecionar: (id: string) => void;
  /** Quantos itens mostrar (padrão 10). */
  limite?: number;
  /** Texto de lista vazia. */
  vazio?: string;
  className?: string;
}

/**
 * Ranking em barras horizontais: cada linha é um `<button>` (HTML nativo, então Tab, Enter e Espaço vêm de graça) com a
 * posição, o rótulo, o total e a barra em SVG puro (`viewBox` 0 0 100 8, esticado). A largura da barra é proporcional ao
 * MAIOR total da lista. Cor só por token (`--mapa-barra`, 3:1 no cartão e no trilho); o número sempre vai escrito.
 */
export function HorizontalRankBars({
  rotulo,
  itens,
  selecionadoId = null,
  aoSelecionar,
  limite = 10,
  vazio = "Sem dados para os filtros escolhidos.",
  className,
}: HorizontalRankBarsProps) {
  const visiveis = itens.slice(0, limite);
  const maximo = visiveis.reduce((m, i) => Math.max(m, i.valor), 0);
  if (visiveis.length === 0) {
    return <p className={cn("m-0 text-sm text-texto-fraco", className)}>{vazio}</p>;
  }
  return (
    <ol aria-label={rotulo} className={cn("m-0 flex list-none flex-col gap-1 p-0", className)}>
      {visiveis.map((item, i) => {
        const marcado = item.id === selecionadoId;
        const largura = maximo > 0 ? Math.max(2, (item.valor / maximo) * 100) : 0;
        return (
          <li key={item.id}>
            <button
              type="button"
              aria-pressed={marcado}
              aria-label={`${item.rotulo}: ${item.valor} ${item.valor === 1 ? "demanda" : "demandas"}`}
              data-item={item.id}
              onClick={() => aoSelecionar(item.id)}
              className={cn(
                "flex w-full cursor-pointer flex-col gap-1 rounded-campo border px-2.5 py-1.5 text-left text-texto transicao active:scale-[0.99] motion-reduce:active:scale-100",
                marcado ? "border-foco bg-selecao" : "border-transparent bg-transparent [@media(any-hover:hover)]:hover:bg-selecao",
              )}
            >
              <span className="flex items-baseline gap-2 text-sm">
                <span aria-hidden="true" className="w-5 shrink-0 text-xs text-texto-fraco tabular-nums">
                  {i + 1}
                </span>
                <span aria-hidden="true" className="min-w-0 flex-1 truncate font-semibold">
                  {item.rotulo}
                </span>
                <span aria-hidden="true" className="shrink-0 font-display font-extrabold tabular-nums">
                  {item.valor}
                </span>
              </span>
              {item.detalhe && (
                <span aria-hidden="true" className="truncate pl-7 text-xs text-texto-fraco">
                  {item.detalhe}
                </span>
              )}
              <svg aria-hidden="true" focusable="false" viewBox="0 0 100 8" preserveAspectRatio="none" className="ml-7 block h-2 w-[calc(100%-1.75rem)]">
                <rect x="0" y="0" width="100" height="8" rx="2" className="fill-trilho" />
                <rect x="0" y="0" width={largura} height="8" rx="2" data-barra="" className="fill-mapa-barra" />
              </svg>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
