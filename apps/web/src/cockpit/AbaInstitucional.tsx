import { ExternalLink } from "lucide-react";
import { useCallback, type ReactNode } from "react";

import { Card } from "../components/ui/card";
import type { ClienteCockpit, LinhaQ, Origem } from "./api";
import { useCarga } from "./carga";
import { BarrasAgrupadas, BarrasHorizontais, corDoEixo, Esperar, Nota, numero, SEM_DADO, SeloOrigem, SeloTipo } from "./pecas";

const Q = ["Q1", "Q2", "Q3"] as const;

function Celula({ v }: { v: number | null }) {
  return (
    <td className={v === null ? "px-2 py-2 text-right text-texto-fraco tabular-nums" : "px-2 py-2 text-right text-texto tabular-nums"}>
      {v === null ? SEM_DADO : numero(v)}
      {v === null && <span className="sr-only"> sem dado</span>}
    </td>
  );
}

/** Tabela Q1 | Q2 | Q3 | Total de um eixo. Quadrimestre sem registro é "—": só vira 0 quando o grupo teve registro no período. */
function TabelaQ({ rotulo, linhas, origem }: { rotulo: string; linhas: readonly LinhaQ[]; origem?: Origem | undefined }) {
  const corTotal = corDoEixo(origem)?.texto ?? "text-texto"; // o Total ganha a cor do eixo; o número continua escrito
  return (
    <div className="overflow-x-auto">
      <table aria-label={rotulo} className="w-full min-w-[26rem] border-collapse text-sm">
        <thead>
          <tr className="border-b border-borda text-left text-xs text-texto-fraco">
            <th scope="col" className="py-2 pr-3 font-semibold">
              Indicador
            </th>
            {Q.map((q) => (
              <th key={q} scope="col" className="px-2 py-2 text-right font-semibold">
                {q}
              </th>
            ))}
            <th scope="col" className="py-2 pl-2 text-right font-semibold">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => (
            <tr key={l.chave} data-linha={l.chave} className="border-b border-borda last:border-b-0">
              <th scope="row" className={l.destaque ? "py-2 pr-3 text-left font-bold text-texto" : "py-2 pr-3 text-left font-normal text-texto"}>
                {l.rotulo}
              </th>
              {Q.map((q) => (
                <Celula key={q} v={l[q]} />
              ))}
              <td className={l.total === null ? "py-2 pl-2 text-right text-texto-fraco tabular-nums" : `py-2 pl-2 text-right font-bold tabular-nums ${corTotal}`}>
                {l.total === null ? SEM_DADO : numero(l.total)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Fonte({ href, rotulo }: { href: string; rotulo: string }) {
  return (
    <a href={href} className="inline-flex items-center gap-1.5 text-sm font-semibold">
      {rotulo}
      <ExternalLink aria-hidden="true" focusable="false" size={14} />
    </a>
  );
}

function Secao({ id, titulo, sobretitulo, origens, link, children }: { id: string; titulo: string; sobretitulo: string; origens: readonly Origem[]; link: ReactNode; children: ReactNode }) {
  const cor = corDoEixo(origens[0]);
  return (
    <div className="relative">
      {/* Barra do eixo no topo da seção (solta da borda, como nos cartões do Cockpit). */}
      {cor && <span aria-hidden="true" data-eixo-barra="" className={`pointer-events-none absolute inset-x-5 top-0 z-10 h-[3px] rounded-b-full ${cor.ponto}`} />}
      <Card
        titulo={titulo}
        sobretitulo={sobretitulo}
        acoes={
          <span className="flex flex-wrap items-center justify-end gap-2">
            {origens.map((o) => (
              <SeloOrigem key={o} origem={o} />
            ))}
            {link}
          </span>
        }
        data-secao={id}
      >
        {children}
      </Card>
    </div>
  );
}

const agrupar = (l: LinhaQ) => ({ id: l.chave, rotulo: l.rotulo, origem: "IMPRENSA" as const, valores: { Q1: l.Q1, Q2: l.Q2, Q3: l.Q3 } });

/** Institucional: a produção do mandato por quadrimestre (fluxo) em Fiscalização, Atendimento, Imprensa e Agenda. */
export function AbaInstitucional({ cliente, ano }: { cliente: ClienteCockpit; ano: number }) {
  const buscar = useCallback(() => cliente.institucional(ano), [cliente, ano]);
  const carga = useCarga(buscar);
  return (
    <Esperar carga={carga} linhas={4}>
      {(d) => (
        <div className="space-y-5">
          <p className="m-0 text-xs text-texto-fraco">
            Produção de {d.ano} por quadrimestre: <SeloTipo tipo="fluxo" />. {d.quadrimestres.map((q) => q.rotulo).join(" · ")}.
          </p>

          <Secao id="fiscalizacao" titulo="Fiscalização" sobretitulo="Fiscal30" origens={[d.fiscalizacao.origem]} link={<Fonte href="#/fiscal" rotulo="Abrir Fiscal30" />}>
            <TabelaQ rotulo="Fiscalização por quadrimestre" linhas={d.fiscalizacao.linhas} origem={d.fiscalizacao.origem} />
            <Nota>{d.fiscalizacao.nota}</Nota>
          </Secao>

          <Secao id="atendimento" titulo="Atendimento & Mobilização" sobretitulo="Disk30 · Flow30 · CRM30" origens={d.atendimento.origens} link={<Fonte href="#/disk" rotulo="Abrir Disk30" />}>
            <TabelaQ rotulo="Atendimento e mobilização por quadrimestre" linhas={d.atendimento.linhas} origem={d.atendimento.origens[0]} />
            <p data-estoque="crm" className="m-0 mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-campo border border-borda px-3 py-2 text-sm text-texto">
              <SeloTipo tipo={d.atendimento.estoque.tipo} />
              <span className="font-semibold">{d.atendimento.estoque.rotulo}:</span>
              <span className="font-display font-extrabold tabular-nums">{numero(d.atendimento.estoque.valor)}</span>
              {d.atendimento.estoque.grupos !== null && <span className="text-texto-fraco tabular-nums">· {numero(d.atendimento.estoque.grupos)} grupos ativos</span>}
              <SeloOrigem origem={d.atendimento.estoque.origem} />
              <Fonte href="#/crm" rotulo="Abrir CRM30" />
            </p>
            <Nota>{d.atendimento.nota}</Nota>
          </Secao>

          <Secao id="imprensa" titulo="Imprensa" sobretitulo="Veiculações" origens={[d.imprensa.origem]} link={<Fonte href="#/redes" rotulo="Abrir Imprensa" />}>
            <TabelaQ rotulo="Imprensa por quadrimestre" linhas={[d.imprensa.total, d.imprensa.tier_1]} origem={d.imprensa.origem} />
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div data-grafico="imprensa-formato">
                <p className="m-0 mb-2 text-sm font-semibold text-texto">Por formato</p>
                {d.imprensa.formatos.length === 0 ? <p className="m-0 text-sm text-texto-fraco">Sem veiculações no ano.</p> : <BarrasAgrupadas rotulo="Veiculações por formato e quadrimestre" grupos={d.imprensa.formatos.map(agrupar)} />}
              </div>
              <div data-grafico="imprensa-veiculos">
                <p className="m-0 mb-2 text-sm font-semibold text-texto">Veículos com mais veiculações</p>
                <BarrasHorizontais rotulo="Veículos com mais veiculações" vazio="Sem veículos no ano." itens={d.imprensa.veiculos_top.map((v) => ({ id: v.veiculo, rotulo: v.tier_1 > 0 ? `${v.veiculo} (${v.tier_1} Tier 1)` : v.veiculo, valor: v.total }))} />
              </div>
            </div>
          </Secao>

          <Secao id="agenda" titulo="Agenda" sobretitulo="Compromissos da equipe" origens={[d.agenda.origem]} link={<Fonte href="#/agenda" rotulo="Abrir Agenda" />}>
            <TabelaQ rotulo="Agenda por quadrimestre" linhas={[d.agenda.total, ...d.agenda.categorias]} origem={d.agenda.origem} />
            <div data-grafico="agenda-categoria" className="mt-4">
              <p className="m-0 mb-2 text-sm font-semibold text-texto">Por categoria (total do ano)</p>
              <BarrasHorizontais rotulo="Compromissos por categoria" vazio="Sem compromissos no ano." itens={d.agenda.categorias.map((c) => ({ id: c.chave, rotulo: c.rotulo, valor: c.total }))} />
            </div>
            <Nota>{d.agenda.nota}</Nota>
          </Secao>
          <Nota>{d.notas.sem_dado}</Nota>
        </div>
      )}
    </Esperar>
  );
}
