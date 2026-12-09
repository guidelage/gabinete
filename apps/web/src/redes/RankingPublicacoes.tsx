import { ExternalLink } from "lucide-react";
import { useState } from "react";

import { SegmentedControl } from "../components/ui/segmented-control";
import { Button } from "../components/ui/button";
import { NOME_FORMATO, NOME_REDE, type Formato, type PublicacaoDoRanking, type Rede } from "./api";
import { BG_REDE, FILL_REDE, FORMATOS_DO_FILTRO, dataBr, ehLinkSeguro, exato, pct } from "./formato";

const TETO_VISIVEL = 10;
type FiltroFormato = Formato | "todos";

export function RankingPublicacoes({ itens, rede }: { itens: readonly PublicacaoDoRanking[]; rede: Rede | "todas" }) {
  const [formato, setFormato] = useState<FiltroFormato>("todos");
  const [tudo, setTudo] = useState(false);
  const filtrados = itens.filter((p) => (rede === "todas" || p.rede === rede) && (formato === "todos" || p.formato === formato));
  const visiveis = tudo ? filtrados : filtrados.slice(0, TETO_VISIVEL);
  const maximo = visiveis.reduce((m, p) => Math.max(m, p.interacoes), 0);
  return (
    <section aria-labelledby="redes-ranking-titulo" className="min-w-0 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="redes-ranking-titulo" className="m-0 text-lg font-semibold">Melhores publicações</h2>
        <SegmentedControl<FiltroFormato>
          rotulo="Filtrar publicações por formato"
          valor={formato}
          aoMudar={(v) => {
            setFormato(v);
            setTudo(false);
          }}
          opcoes={[{ valor: "todos", rotulo: "Todos" }, ...FORMATOS_DO_FILTRO.map((f) => ({ valor: f, rotulo: NOME_FORMATO[f] }))]}
        />
      </div>
      {visiveis.length === 0 ? (
        <p className="m-0 text-sm text-texto-fraco">Nenhuma publicação registrada no período para estes filtros.</p>
      ) : (
        <ol aria-label="Ranking de publicações por interações" className="m-0 flex list-none flex-col gap-3 p-0">
          {visiveis.map((p, i) => {
            const largura = maximo > 0 ? Math.max(2, (p.interacoes / maximo) * 100) : 0;
            return (
              <li key={p.id} data-publicacao={p.id}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="w-5 shrink-0 text-xs tabular-nums text-texto-fraco">{i + 1}</span>
                    <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${BG_REDE[p.rede]}`} />
                    <span className="truncate font-semibold" title={p.titulo}>{p.titulo}</span>
                    {ehLinkSeguro(p.url_externa) && (
                      <a href={p.url_externa} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center text-link" aria-label={`Abrir "${p.titulo}" (abre em nova aba)`}>
                        <ExternalLink aria-hidden="true" focusable="false" size={13} />
                      </a>
                    )}
                  </span>
                  <span className="shrink-0 tabular-nums" title={`${exato(p.interacoes)} interações`}>
                    {exato(p.interacoes)} <span className="text-xs text-texto-fraco">interações</span>
                  </span>
                </div>
                <svg
                  role="img"
                  aria-label={`${p.interacoes} interações, ${p.engajamento === null ? "sem engajamento calculável" : `${pct(p.engajamento)} de engajamento`}`}
                  viewBox="0 0 100 6"
                  preserveAspectRatio="none"
                  focusable="false"
                  data-micro="barra-ranking"
                  className="mt-1 block h-1.5 w-full"
                >
                  <rect width={100} height={6} rx={2} className="fill-trilho" />
                  <rect width={largura} height={6} rx={2} className={FILL_REDE[p.rede]} />
                </svg>
                <p className="m-0 mt-1 text-xs text-texto-fraco">
                  {NOME_REDE[p.rede]} · {NOME_FORMATO[p.formato]} · {dataBr(p.publicado_em)}
                  {p.engajamento !== null && ` · ${pct(p.engajamento)} de engajamento`}
                </p>
              </li>
            );
          })}
        </ol>
      )}
      {!tudo && filtrados.length > TETO_VISIVEL && (
        <Button variante="secundaria" tamanho="compacto" className="mt-3" onClick={() => setTudo(true)}>
          Ver mais ({filtrados.length - TETO_VISIVEL})
        </Button>
      )}
    </section>
  );
}
