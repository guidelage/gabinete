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

function TabelaMensal({ rotulo, meses, linhas, comDelta }: { rotulo: string; meses: readonly string[]; linhas: readonly LinhaMensal[]; comDelta: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={rotulo} className="w-full min-w-[56rem] border-collapse text-sm">
        <thead>
          <tr className="border-b border-borda text-left text-xs text-texto-fraco">
            <th scope="col" className="py-2 pr-3 font-semibold">
              Indicador
            </th>
            {meses.map((m) => (
              <th key={m} scope="col" className="px-1.5 py-2 text-right font-semibold">
                {m}
              </th>
            ))}
            <th scope="col" className="px-2 py-2 font-semibold">
              Tendência
            </th>
            {comDelta && (
              <th scope="col" className="py-2 pl-2 text-right font-semibold">
                Δ do período
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => (
            <tr key={l.chave} data-linha={l.chave} className="border-b border-borda last:border-b-0">
              <th scope="row" className="py-2 pr-3 text-left font-semibold text-texto">
                <span className="flex flex-wrap items-center gap-1.5">
                  {redeDaChave(l.chave) && <span aria-hidden="true" data-ponto-rede={redeDaChave(l.chave)} className={cn("size-2 shrink-0 rounded-full", corDoIndicador(l.chave, l.origem)?.ponto)} />}
                  {l.rotulo}
                  <SeloOrigem origem={l.origem} chave={l.chave} />
                  <SeloTipo tipo={l.tipo} />
                </span>
              </th>
              {l.serie.map((v, i) => (
                <td key={i} data-mes={i + 1} className={v === null ? "px-1.5 py-2 text-right text-texto-fraco tabular-nums" : "px-1.5 py-2 text-right text-texto tabular-nums"}>
                  {v === null ? SEM_DADO : numero(v)}
                  {v === null && <span className="sr-only"> sem coleta</span>}
                </td>
              ))}
              <td className="px-2 py-2">
                <SerieMensal serie={l.serie} rotulo={`Série mensal de ${l.rotulo}`} tom={l.chave} origem={l.origem} />
              </td>
              {comDelta && (
                <td className="py-2 pl-2 text-right">
                  <Variacao valor={l.delta ?? null} className="justify-end" />
                </td>
              )}
            </tr>
          ))}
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
              comDelta
              linhas={d.linhas.map((l) => ({ chave: l.chave, rotulo: l.rotulo, origem: l.origem, tipo: l.tipo, serie: l.serie, delta: l.delta_pct }))}
            />
            <Nota>{d.notas.delta}</Nota>
          </Card>
          <Card titulo="Produção nas redes" sobretitulo="Fluxo" data-tabela="producao-redes">
            <TabelaMensal
              rotulo="Publicações e visualizações coletadas, mês a mês"
              meses={d.meses}
              comDelta={false}
              linhas={[
                { chave: "publicacoes", rotulo: d.publicacoes.rotulo, origem: d.publicacoes.origem, tipo: d.publicacoes.tipo, serie: d.publicacoes.total },
                ...d.publicacoes.por_rede.map((r) => ({ chave: r.chave, rotulo: `Publicações · ${r.rotulo}`, origem: r.origem, tipo: r.tipo, serie: r.serie })),
                { chave: "visualizacoes", rotulo: d.visualizacoes.rotulo, origem: d.visualizacoes.origem, tipo: d.visualizacoes.tipo, serie: d.visualizacoes.total },
              ]}
            />
            <Nota>{d.visualizacoes.nota}</Nota>
          </Card>
          <Nota>{d.notas.fluxo_estoque}</Nota>
          <Nota>{d.notas.sem_dado}</Nota>
        </div>
      )}
    </Esperar>
  );
}
