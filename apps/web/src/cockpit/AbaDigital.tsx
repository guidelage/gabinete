import { ExternalLink } from "lucide-react";
import { useCallback } from "react";

import { Card } from "../components/ui/card";
import { cn } from "../lib/cn";
import type { ClienteCockpit, Origem, Serie, TipoIndicador } from "./api";
import { useCarga } from "./carga";
import { corDoIndicador, Esperar, Nota, numero, redeDaChave, SEM_DADO, SerieMensal, SeloOrigem, SeloTipo, Variacao } from "./pecas";

interface LinhaMensal {
  chave: string;
  rotulo: string;
  origem: Origem;
  tipo: TipoIndicador;
  serie: Serie;
  /** Só as linhas de estoque do servidor trazem o Δ do período; as demais mostram "—". */
  delta?: number | null;
}

/** Soma dos meses COM dado; sem nenhum mês coletado é "—" (nunca zero inventado). */
export function totalDaSerie(serie: Serie): number | null {
  const com = serie.filter((v): v is number => v !== null);
  return com.length === 0 ? null : com.reduce((a, v) => a + v, 0);
}

/**
 * As duas tabelas usam o mesmo `<colgroup>` em percentuais com `table-fixed`: Jan–Dez caem uma sob a outra. A última coluna é o
 * Δ do período (estoque) ou o Total do ano (fluxo).
 */
function ColunasMensais() {
  return (
    <colgroup>
      <col className="w-[19%]" />
      {Array.from({ length: 12 }, (_, i) => (
        <col key={i} className="w-[5.4%]" />
      ))}
      <col className="w-[9.2%]" />
      <col className="w-[7%]" />
    </colgroup>
  );
}

function TabelaMensal({ rotulo, meses, linhas, ultima, comTipo = true }: { rotulo: string; meses: readonly string[]; linhas: readonly LinhaMensal[]; ultima: "delta" | "total"; comTipo?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={rotulo} className="w-full min-w-[60rem] table-fixed border-collapse text-sm">
        <ColunasMensais />
        <thead>
          <tr className="border-b border-borda text-left text-xs text-texto-fraco">
            <th scope="col" className="py-2 pr-3 font-semibold">
              Indicador
            </th>
            {meses.map((m) => (
              <th key={m} scope="col" className="px-1 py-2 text-right font-semibold">
                {m}
              </th>
            ))}
            <th scope="col" className="px-2 py-2 font-semibold">
              Tendência
            </th>
            <th scope="col" className="py-2 pl-2 text-right font-semibold">
              {ultima === "delta" ? "Δ do período" : "Total"}
            </th>
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => {
            const rede = redeDaChave(l.chave);
            const total = totalDaSerie(l.serie);
            return (
              <tr key={l.chave} data-linha={l.chave} className="border-b border-borda last:border-b-0">
                <th scope="row" className="py-2 pr-3 text-left font-semibold text-texto">
                  <span className="flex flex-wrap items-center gap-1.5">
                    {rede && <span aria-hidden="true" data-ponto-rede={rede} className={cn("size-2 shrink-0 rounded-full", corDoIndicador(l.chave, l.origem)?.ponto)} />}
                    {l.rotulo}
                    {/* Linha de rede: o ponto da rede já está antes do nome, então o selo SOCIAL vai sem ponto. */}
                    <SeloOrigem origem={l.origem} chave={l.chave} semPonto={rede !== null} />
                    {comTipo && <SeloTipo tipo={l.tipo} />}
                  </span>
                </th>
                {l.serie.map((v, i) => (
                  <td key={i} data-mes={i + 1} className={v === null ? "px-1 py-2 text-right text-texto-fraco tabular-nums" : "px-1 py-2 text-right text-texto tabular-nums"}>
                    {v === null ? SEM_DADO : numero(v)}
                    {v === null && <span className="sr-only"> sem coleta</span>}
                  </td>
                ))}
                <td className="px-2 py-2">
                  <SerieMensal serie={l.serie} rotulo={`Série mensal de ${l.rotulo}`} tom={l.chave} origem={l.origem} />
                </td>
                {ultima === "delta" ? (
                  <td className="py-2 pl-2 text-right">
                    <Variacao valor={l.delta ?? null} className="justify-end" />
                  </td>
                ) : (
                  <td data-total="" className={total === null ? "py-2 pl-2 text-right text-texto-fraco tabular-nums" : "py-2 pl-2 text-right font-bold text-texto tabular-nums"}>
                    {numero(total)}
                    {total === null && <span className="sr-only"> sem coleta no ano</span>}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Digital: série Jan–Dez por rede e canal, com sparkline em SVG e Δ do período. Mês sem coleta fica "—": nunca zero. */
export function AbaDigital({ cliente, ano }: { cliente: ClienteCockpit; ano: number }) {
  const buscar = useCallback(() => cliente.digital(ano), [cliente, ano]);
  const carga = useCarga(buscar);
  return (
    <Esperar carga={carga} linhas={3}>
      {(d) => (
        <div className="space-y-5">
          <Card
            titulo={`Audiência e base · ${d.ano}`}
            sobretitulo="Digital"
            acoes={
              <a href="#/redes" className="inline-flex items-center gap-1.5 text-sm font-semibold">
                Abrir Redes
                <ExternalLink aria-hidden="true" focusable="false" size={14} />
              </a>
            }
            data-tabela="digital"
          >
            <TabelaMensal
              rotulo="Seguidores por rede e novos contatos do CRM30, mês a mês"
              meses={d.meses}
              ultima="delta"
              linhas={d.linhas.map((l) => ({ chave: l.chave, rotulo: l.rotulo, origem: l.origem, tipo: l.tipo, serie: l.serie, delta: l.delta_pct }))}
            />
            <Nota>{d.notas.delta}</Nota>
          </Card>
          <Card titulo="Produção nas redes" sobretitulo="Fluxo · soma do mês" data-tabela="producao-redes">
            <TabelaMensal
              rotulo="Publicações e visualizações coletadas, mês a mês"
              meses={d.meses}
              ultima="total"
              comTipo={false}
              linhas={[
                { chave: "publicacoes", rotulo: d.publicacoes.rotulo, origem: d.publicacoes.origem, tipo: d.publicacoes.tipo, serie: d.publicacoes.total },
                ...d.publicacoes.por_rede.map((r) => ({ chave: r.chave, rotulo: `Publicações · ${r.rotulo}`, origem: r.origem, tipo: r.tipo, serie: r.serie })),
                { chave: "visualizacoes", rotulo: d.visualizacoes.rotulo, origem: d.visualizacoes.origem, tipo: d.visualizacoes.tipo, serie: d.visualizacoes.total },
              ]}
            />
            <Nota>{d.visualizacoes.nota}</Nota>
          </Card>
        </div>
      )}
    </Esperar>
  );
}
