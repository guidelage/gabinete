import { ExternalLink } from "lucide-react";

import { Sparkline } from "../components/ui/sparkline";
import type { CanalDoCockpit, Cockpit } from "./api";
import { NOME_REDE } from "./api";
import { BG_REDE, FILL_REDE, compacto, ehLinkSeguro, exato, pct } from "./formato";

const BLOCOS = 10;

/**
 * Barra segmentada em SVG puro: 10 blocos, os preenchidos na cor da rede (`fill-serie-*`, token) e o resto no trilho.
 * Sem `style=`: a geometria sai do `viewBox`, a cor da classe. O número vai escrito ao lado (`aria-label` e texto).
 */
export function BarraDeParticipacao({ canal, parte }: { canal: CanalDoCockpit["rede"]; parte: number }) {
  const cheios = Math.round(Math.min(1, Math.max(0, parte)) * BLOCOS);
  return (
    <svg
      role="img"
      aria-label={`${NOME_REDE[canal]}: ${pct(parte * 100)} das impressões`}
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

export function TabelaRedes({ cockpit }: { cockpit: Cockpit }) {
  const totalImpressoes = cockpit.total.atual.impressoes;
  return (
    <section aria-labelledby="redes-tabela-titulo" className="min-w-0 rounded-painel border border-borda-cartao bg-cartao shadow-cartao">
      <h2 id="redes-tabela-titulo" className="m-0 px-4 pt-4 pb-2 text-lg font-semibold">
        Comparativo das redes
      </h2>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[46rem] border-collapse text-sm">
          <caption className="sr-only">Seguidores, impressões, alcance e engajamento de cada rede no período</caption>
          <thead>
            <tr className="border-b border-borda-cartao">
              <th scope="col" className={TH}>Rede</th>
              <th scope="col" className={`${TH} text-right`}>Seguidores</th>
              <th scope="col" className={`${TH} text-right`}>Impressões</th>
              <th scope="col" className={`${TH} text-right`}>Alcance</th>
              <th scope="col" className={`${TH} text-right`}>Engajamento</th>
              <th scope="col" className={TH}>Participação nas impressões</th>
              <th scope="col" className={TH}>Tendência</th>
            </tr>
          </thead>
          <tbody>
            {cockpit.canais.map((c) => {
              const parte = totalImpressoes > 0 ? c.atual.impressoes / totalImpressoes : 0;
              const dados = c.ultimo_dia !== null;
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
                  <td className={NUM} title={c.seguidores.atual !== null ? exato(c.seguidores.atual) : undefined}>
                    {c.seguidores.atual !== null ? compacto(c.seguidores.atual) : "—"}
                  </td>
                  <td className={NUM} title={dados ? exato(c.atual.impressoes) : undefined}>{dados ? compacto(c.atual.impressoes) : "—"}</td>
                  <td className={NUM} title={dados ? exato(c.atual.alcance) : undefined}>{dados ? compacto(c.atual.alcance) : "—"}</td>
                  <td className={NUM}>{c.engajamento !== null ? pct(c.engajamento) : "—"}</td>
                  <td className="px-3 py-2.5">
                    {dados ? (
                      <span className="flex items-center gap-2">
                        <BarraDeParticipacao canal={c.rede} parte={parte} />
                        <span className="text-xs tabular-nums text-texto-fraco">{pct(parte * 100)}</span>
                      </span>
                    ) : (
                      <span className="text-xs text-texto-fraco">Sem registro</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <Sparkline valores={c.serie.map((p) => p.impressoes)} tom={c.rede} rotulo={`${c.nome}: impressões por dia`} />
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr data-linha="total" className="bg-trilho font-semibold">
              <th scope="row" className="px-3 py-2.5 text-left">Total das redes</th>
              <td className={NUM}>{cockpit.total.seguidores.atual !== null ? compacto(cockpit.total.seguidores.atual) : "—"}</td>
              <td className={NUM}>{cockpit.atualizado_em !== null ? compacto(cockpit.total.atual.impressoes) : "—"}</td>
              <td className={NUM}>{cockpit.atualizado_em !== null ? compacto(cockpit.total.atual.alcance) : "—"}</td>
              <td className={NUM}>{cockpit.total.engajamento !== null ? pct(cockpit.total.engajamento) : "—"}</td>
              <td className="px-3 py-2.5 text-xs font-normal text-texto-fraco">100% = soma das redes</td>
              <td className="px-3 py-2.5">
                <Sparkline valores={cockpit.total.serie.map((p) => p.impressoes)} tom="marca" rotulo="Total das redes: impressões por dia" />
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
