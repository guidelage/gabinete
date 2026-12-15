import { ExternalLink } from "lucide-react";

import { Sparkline } from "../components/ui/sparkline";
import { Tooltip } from "../components/ui/Tooltip";
import type { CanalDoCockpit, Cockpit } from "./api";
import { NOME_REDE } from "./api";
import { ROTULO_FONTE_PUBLICA } from "./KpisRedes";
import { Numero } from "./Numero";
import { BG_REDE, FILL_REDE, ehLinkSeguro, pct } from "./formato";

const BLOCOS = 10;

/**
 * Barra segmentada em SVG puro: 10 blocos, os preenchidos na cor da rede (`fill-serie-*`, token) e o resto no trilho.
 * Sem `style=`: a geometria sai do `viewBox`, a cor da classe. O número vai escrito ao lado (`aria-label` e texto).
 */
export function BarraDeParticipacao({ canal, parte, base = "impressões" }: { canal: CanalDoCockpit["rede"]; parte: number; base?: "impressões" | "visualizações" }) {
  const cheios = Math.round(Math.min(1, Math.max(0, parte)) * BLOCOS);
  return (
    <svg
      role="img"
      aria-label={`${NOME_REDE[canal]}: ${pct(parte * 100)} das ${base}`}
      viewBox="0 0 100 8"
      width={80}
      height={8}
      focusable="false"
      data-micro="barra-segmentada-rede"
      className="shrink-0"
    >
      {Array.from({ length: BLOCOS }, (_, i) => (
        <rect
          key={i}
          x={i * 10}
          y={0}
          width={9}
          height={8}
          rx={2}
          data-cheio={i < cheios}
          className={i < cheios ? FILL_REDE[canal] : "fill-trilho"}
        />
      ))}
    </svg>
  );
}

const TH = "px-3 py-2 text-left text-xs font-semibold text-texto-fraco";
const NUM = "px-3 py-2.5 text-right tabular-nums";

/** Número da rede no período; vindo das publicações coletadas, leva o rótulo "métricas públicas" no Tooltip. */
function Celula({ valor, publica }: { valor: number | null; publica: boolean }) {
  if (valor === null) return <span className="tabular-nums">—</span>;
  return publica ? (
    <Tooltip content={ROTULO_FONTE_PUBLICA}>
      <span data-fonte="publica" className="inline-flex items-baseline gap-1 tabular-nums">
        <Numero valor={valor} />
        <span aria-hidden="true" className="text-[0.65rem] text-texto-fraco">públ.</span>
        <span className="sr-only"> ({ROTULO_FONTE_PUBLICA.toLowerCase()})</span>
      </span>
    </Tooltip>
  ) : (
    <Numero valor={valor} />
  );
}

export function TabelaRedes({ cockpit }: { cockpit: Cockpit }) {
  const totalImpressoes = cockpit.total.atual.impressoes;
  const totalVisualizacoes = cockpit.total.atual.visualizacoes;
  const baseImpressoes = totalImpressoes > 0;
  const total = baseImpressoes ? totalImpressoes : totalVisualizacoes;
  const algumaPublica = cockpit.canais.some((c) => c.fonte_metricas === "publicas");
  return (
    <section aria-labelledby="redes-tabela-titulo" className="min-w-0 rounded-painel border border-borda-cartao bg-cartao shadow-cartao">
      <h2 id="redes-tabela-titulo" className="m-0 px-4 pt-4 pb-2 text-lg font-semibold">
        Comparativo das redes
      </h2>
      {algumaPublica && (
        <p data-fonte-publica className="m-0 px-4 pb-2 text-xs text-texto-fraco">
          Redes marcadas “públ.” não têm série privada: valem as {ROTULO_FONTE_PUBLICA.toLowerCase()} (visualizações e interações do período).
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[58rem] border-collapse text-sm">
          <caption className="sr-only">Seguidores, impressões, alcance, visualizações, interações e engajamento de cada rede no período</caption>
          <thead>
            <tr className="border-b border-borda-cartao">
              <th scope="col" className={TH}>Rede</th>
              <th scope="col" className={`${TH} text-right`}>Seguidores</th>
              <th scope="col" className={`${TH} text-right`}>Impressões</th>
              <th scope="col" className={`${TH} text-right`}>Alcance</th>
              <th scope="col" className={`${TH} text-right`}>Visualizações</th>
              <th scope="col" className={`${TH} text-right`}>Interações</th>
              <th scope="col" className={`${TH} text-right`}>Engajamento</th>
              <th scope="col" className={TH}>{baseImpressoes || !algumaPublica ? "Participação nas impressões" : "Participação nas visualizações"}</th>
              <th scope="col" className={TH}>Tendência</th>
            </tr>
          </thead>
          <tbody>
            {cockpit.canais.map((c) => {
              const publica = c.fonte_metricas === "publicas";
              const dados = c.ultimo_dia !== null || publica;
              const parte = total > 0 ? (baseImpressoes ? c.atual.impressoes : c.atual.visualizacoes) / total : 0;
              const valorSerie = publica ? (c.serie_publica ?? []).map((p) => p.visualizacoes) : c.serie.map((p) => p.impressoes);
              return (
                <tr key={c.rede} data-rede={c.rede} className="border-b border-borda-cartao">
                  <th scope="row" className="px-3 py-2.5 text-left font-normal">
                    <span className="flex items-center gap-2">
                      <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${BG_REDE[c.rede]}`} />
                      <span className="min-w-0">
                        <span className="block font-semibold">{c.nome}</span>
                        <span className="block text-xs text-texto-fraco">
                          {c.handle !== null ? `@${c.handle}` : "Handle a definir"}
                          {ehLinkSeguro(c.url) && (
                            <>
                              {" · "}
                              <a href={c.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-link underline">
                                perfil
                                <ExternalLink aria-hidden="true" focusable="false" size={11} />
                                <span className="sr-only">(abre em nova aba)</span>
                              </a>
                            </>
                          )}
                        </span>
                      </span>
                    </span>
                  </th>
                  <td className={NUM}>
                    <Numero valor={c.seguidores.atual} rotulo="seguidores" />
                  </td>
                  <td className={NUM}>{dados && !publica ? <Numero valor={c.atual.impressoes} rotulo="impressões" /> : "—"}</td>
                  <td className={NUM}>{dados && !publica ? <Numero valor={c.atual.alcance} rotulo="de alcance" /> : "—"}</td>
                  <td className={NUM}>
                    {dados && (publica || c.atual.visualizacoes > 0) ? <Celula valor={c.atual.visualizacoes} publica={publica} /> : "—"}
                  </td>
                  <td className={NUM}>
                    {dados && (publica || c.atual.interacoes > 0) ? <Celula valor={c.atual.interacoes} publica={publica} /> : "—"}
                  </td>
                  <td className={NUM}>{c.engajamento !== null ? pct(c.engajamento) : "—"}</td>
                  <td className="px-3 py-2.5">
                    {dados && total > 0 ? (
                      <span className="flex items-center gap-2">
                        <BarraDeParticipacao canal={c.rede} parte={parte} base={baseImpressoes ? "impressões" : "visualizações"} />
                        <span className="text-xs tabular-nums text-texto-fraco">{pct(parte * 100)}</span>
                      </span>
                    ) : dados ? (
                      <span className="flex items-center gap-2">
                        <BarraDeParticipacao canal={c.rede} parte={0} />
                        <span className="text-xs tabular-nums text-texto-fraco">{pct(0)}</span>
                      </span>
                    ) : (
                      <span className="text-xs text-texto-fraco">Sem registro</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <Sparkline valores={valorSerie} tom={c.rede} rotulo={`${c.nome}: ${publica ? "visualizações públicas" : "impressões"} por dia`} />
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr data-linha="total" className="bg-trilho font-semibold">
              <th scope="row" className="px-3 py-2.5 text-left">Total das redes</th>
              <td className={NUM}><Numero valor={cockpit.total.seguidores.atual} rotulo="seguidores" /></td>
              <td className={NUM}>{cockpit.atualizado_em !== null ? <Numero valor={cockpit.total.atual.impressoes} /> : "—"}</td>
              <td className={NUM}>{cockpit.atualizado_em !== null ? <Numero valor={cockpit.total.atual.alcance} /> : "—"}</td>
              <td className={NUM}>{cockpit.total.atual.visualizacoes > 0 ? <Numero valor={cockpit.total.atual.visualizacoes} /> : "—"}</td>
              <td className={NUM}>{cockpit.total.atual.interacoes > 0 ? <Numero valor={cockpit.total.atual.interacoes} /> : "—"}</td>
              <td className={NUM}>{cockpit.total.engajamento !== null ? pct(cockpit.total.engajamento) : "—"}</td>
              <td className="px-3 py-2.5 text-xs font-normal text-texto-fraco">100% = soma das redes</td>
              <td className="px-3 py-2.5">
                <Sparkline
                  valores={cockpit.total.fonte_metricas === "publicas" ? (cockpit.total.serie_publica ?? []).map((p) => p.visualizacoes) : cockpit.total.serie.map((p) => p.impressoes)}
                  tom="marca"
                  rotulo="Total das redes: por dia"
                />
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
