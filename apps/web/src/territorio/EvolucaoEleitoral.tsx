import { useEffect, useState } from "react";

import { cn } from "../lib/cn";
import type { ClienteEleitoral, LinhaPainel, PainelEleitoral } from "./eleitoral-api";
import { BarrasDivergentes, comSinal, MapaDeCalorEleitoral, numero, percentual, Trajetoria } from "./graficos-eleitorais";
import { RIO } from "./PainelTerritorial";

const CARTAO = "rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao";
const TOP_ESCOLAS = 10;

/** As maiores escolas do Rio nos dois anos: o recorte em que há disputa comparável hoje. Sem dado, não aparece nada. */
function TopEscolasDoRio({ api, painel }: { api: ClienteEleitoral; painel: PainelEleitoral }) {
  const [linhas, setLinhas] = useState<readonly LinhaPainel[] | null>(null);
  const [falhou, setFalhou] = useState(false);
  const { ano, ano_comparacao, candidato } = painel;
  useEffect(() => {
    if (ano == null || ano_comparacao == null) return;
    const controle = new AbortController();
    setLinhas(null);
    setFalhou(false);
    void api.painel({ nivel: "local", municipio_ibge: RIO, ano, ano_comparacao, candidato: candidato ?? null, limite: TOP_ESCOLAS }, controle.signal).then((r) => {
      if (controle.signal.aborted) return;
      if (r.ok) setLinhas(r.dados.comparacao_sem_abertura ? [] : (r.dados.linhas ?? []).filter((l) => l.votos_comparacao !== null));
      else setFalhou(true);
    });
    return () => controle.abort();
  }, [api, ano, ano_comparacao, candidato]);

  if (ano_comparacao == null) return null;
  if (falhou) return <p className="m-0 text-sm text-texto-fraco">Não foi possível carregar as escolas do Rio de Janeiro.</p>;
  if (linhas === null || linhas.length === 0) return null;
  return (
    <section aria-label="Top escolas do Rio de Janeiro" className={CARTAO}>
      <h3 className="m-0 mb-1 font-display text-base font-extrabold text-texto">Top escolas do Rio de Janeiro</h3>
      <p className="m-0 mb-3 text-xs text-texto-fraco">
        As {linhas.length} escolas com mais votos em {ano}, comparadas com {ano_comparacao}.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[34rem] border-collapse text-sm">
          <thead>
            <tr className="border-b border-borda text-xs text-texto-fraco">
              <th scope="col" className="py-2 pr-3 text-left font-semibold">Escola</th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">{ano_comparacao}</th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">{ano}</th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">Variação (Δ)</th>
              <th scope="col" className="py-2 pl-3 text-right font-semibold">Δ %</th>
            </tr>
          </thead>
          <tbody>
            {linhas.map((l) => {
              const tom = cn((l.delta_votos ?? 0) > 0 && "text-sucesso", (l.delta_votos ?? 0) < 0 && "text-perigo");
              return (
                <tr key={l.chave} className="border-b border-borda last:border-b-0">
                  <th scope="row" className="py-1.5 pr-3 text-left font-medium text-texto">{l.nm_local_votacao || l.nome}</th>
                  <td className="px-3 py-1.5 text-right tabular-nums">{numero(l.votos_comparacao ?? 0)}</td>
                  <td className="px-3 py-1.5 text-right font-semibold text-texto tabular-nums">{numero(l.votos)}</td>
                  <td className={cn("px-3 py-1.5 text-right font-semibold tabular-nums", tom)}>{l.delta_votos === null ? "—" : comSinal(l.delta_votos)}</td>
                  <td className={cn("py-1.5 pl-3 text-right tabular-nums", tom)}>
                    {l.delta_percentual === null ? "nova" : `${l.delta_percentual > 0 ? "+" : ""}${percentual(l.delta_percentual)}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * Evolução entre eleições. Praça sem disputa num dos anos comparados fica de fora por padrão (senão o mapa de calor vira uma
 * parede de travessões); o botão as traz de volta.
 */
export function EvolucaoEleitoral({ api, painel }: { api: ClienteEleitoral; painel: PainelEleitoral }) {
  const [incluirSem, setIncluirSem] = useState(false);
  const calor = painel.mapa_de_calor;
  const trajetoria = painel.trajetoria;
  if (!calor || !trajetoria) return null;
  const pares = [painel.ano, painel.ano_comparacao].filter((a): a is number => a != null);
  const comparaveis = new Set(
    calor.linhas.filter((l) => l.celulas.every((c) => c.votos !== null || !pares.includes(c.ano))).map((l) => l.chave),
  );
  const semDisputa = calor.linhas.length - comparaveis.size;
  const mostrar = <T extends { chave: string }>(l: T): boolean => incluirSem || !calor.linhas.some((c) => c.chave === l.chave) || comparaveis.has(l.chave);
  const linhasCalor = calor.linhas.filter(mostrar);
  const soEm = painel.comparacao_so_em?.join(", ");
  const semComparacao = painel.ano_comparacao == null;
  const comparaveisDaTrajetoria = trajetoria.comparaveis ?? trajetoria.linhas.filter(mostrar);
  const soComparaveis = !incluirSem && !semComparacao && comparaveisDaTrajetoria.length > 0;
  const series = soComparaveis ? comparaveisDaTrajetoria : trajetoria.linhas;
  const tituloTrajetoria =
    series.length === 1 ? `Trajetória da praça${soComparaveis ? " comparável" : ""}` : `Trajetória das ${series.length > 1 ? `top ${series.length} ` : ""}praças`;
  const [um, varios] = painel.nivel === "municipio" ? ["cidade", "cidades"] : ["praça", "praças"];

  return (
    <div className="space-y-4">
      {!semComparacao && semDisputa > 0 && (
        <label className="flex cursor-pointer items-center justify-end gap-2 text-xs text-texto-fraco">
          <input type="checkbox" checked={incluirSem} onChange={(e) => setIncluirSem(e.target.checked)} className="size-4 accent-foco" />
          Incluir {semDisputa} {semDisputa === 1 ? um : varios} sem disputa em {painel.ano_comparacao}
        </label>
      )}
      <TopEscolasDoRio api={api} painel={painel} />
      {painel.ano_comparacao != null && painel.crescimento && painel.crescimento.altas.length + painel.crescimento.quedas.length > 0 && (
        <section aria-label="Crescimento absoluto" className={CARTAO}>
          <h3 className="m-0 mb-1 font-display text-base font-extrabold text-texto">Crescimento absoluto</h3>
          <p className="m-0 mb-3 text-xs text-texto-fraco">
            {painel.ano_comparacao} → {painel.ano}: maiores altas e quedas{soEm ? `, comparando só ${soEm}` : ""}.
          </p>
          <BarrasDivergentes altas={painel.crescimento.altas} quedas={painel.crescimento.quedas} rotulo="Variação de votos por praça" />
        </section>
      )}
      <section aria-label={tituloTrajetoria} className={CARTAO}>
        <h3 className="m-0 mb-3 font-display text-base font-extrabold text-texto">{tituloTrajetoria}</h3>
        <Trajetoria anos={trajetoria.anos} linhas={series} rotulo={`Votos ${series.length === 1 ? "da praça" : "das maiores praças"} ao longo das eleições importadas`} />
      </section>
      <section aria-label="Mapa de calor" className={CARTAO}>
        <h3 className="m-0 mb-3 font-display text-base font-extrabold text-texto">Mapa de calor (praça × ano)</h3>
        <MapaDeCalorEleitoral anos={calor.anos} linhas={linhasCalor} rotulo="Votos por praça e por eleição, com faixa de intensidade" />
      </section>
    </div>
  );
}
