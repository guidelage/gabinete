import { ExternalLink } from "lucide-react";
import { Fragment, useCallback, useState, type ReactNode } from "react";

import { ButtonLink } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Interruptor } from "../components/ui/interruptor";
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

/** Uma linha Q1 | Q2 | Q3 | Total. Com `maximo`, o Total ganha uma micro-barra SVG proporcional (largura relativa ao maior total da tabela). */
function LinhaQTabela({ l, corTotal, barra, maximo }: { l: LinhaQ; corTotal: string; barra: string; maximo: number | null }) {
  const largura = maximo === null || maximo === 0 || l.total === null ? 0 : Math.max(l.total === 0 ? 0 : 3, (l.total / maximo) * 100);
  return (
    <tr data-linha={l.chave} className="border-b border-borda last:border-b-0">
      <th scope="row" className={l.destaque ? "py-2 pr-3 text-left font-bold text-texto" : "py-2 pr-3 text-left font-normal text-texto"}>
        {l.rotulo}
      </th>
      {Q.map((q) => (
        <Celula key={q} v={l[q]} />
      ))}
      <td className={l.total === null ? "py-2 pl-2 text-right text-texto-fraco tabular-nums" : `py-2 pl-2 text-right font-bold tabular-nums ${corTotal}`}>
        {maximo === null || l.destaque ? (
          <>
            {l.total === null ? SEM_DADO : numero(l.total)}
            {l.total === null && <span className="sr-only"> sem dado</span>}
          </>
        ) : (
          <span className="flex items-center justify-end gap-2">
            <svg aria-hidden="true" focusable="false" viewBox="0 0 100 6" preserveAspectRatio="none" data-micro="barra-total" className="block h-1.5 w-14 shrink-0">
              <rect x="0" y="0" width="100" height="6" rx="2" className="fill-trilho" />
              <rect x="0" y="0" width={largura} height="6" rx="2" data-barra="" className={barra} />
            </svg>
            <span className="w-10 text-right">
              {l.total === null ? SEM_DADO : numero(l.total)}
              {l.total === null && <span className="sr-only"> sem dado</span>}
            </span>
          </span>
        )}
      </td>
    </tr>
  );
}

function CabecalhoQ() {
  return (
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
  );
}

/**
 * Tabela Q1 | Q2 | Q3 | Total de um eixo. Quadrimestre sem registro é "—": só vira 0 quando o grupo teve registro no período.
 * `comBarras`: micro-barra proporcional na coluna Total das linhas que não são destaque (o total geral fica só em número).
 */
function TabelaQ({ rotulo, linhas, origem, comBarras = false }: { rotulo: string; linhas: readonly LinhaQ[]; origem?: Origem | undefined; comBarras?: boolean }) {
  const cor = corDoEixo(origem);
  const corTotal = cor?.texto ?? "text-texto"; // o Total ganha a cor do eixo; o número continua escrito
  const maximo = comBarras ? linhas.filter((l) => !l.destaque).reduce((m, l) => Math.max(m, l.total ?? 0), 0) : null;
  return (
    <div className="overflow-x-auto">
      <table aria-label={rotulo} className="w-full min-w-[26rem] border-collapse text-sm">
        <CabecalhoQ />
        <tbody>
          {linhas.map((l) => (
            <LinhaQTabela key={l.chave} l={l} corTotal={corTotal} barra={cor?.barra ?? "fill-mapa-barra"} maximo={maximo} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Faixa de seção dentro de uma tabela (uma linha só, com o texto que explica o que as linhas de baixo somam). */
function FaixaDeGrupo({ id, titulo, detalhe }: { id: string; titulo: string; detalhe: string }) {
  return (
    <tr data-grupo={id} className="bg-trilho/50">
      <th scope="colgroup" colSpan={5} className="px-2 py-1.5 text-left text-xs font-semibold text-texto">
        {titulo}
        <span className="ml-2 font-normal text-texto-fraco">{detalhe}</span>
      </th>
    </tr>
  );
}

const ehZerado = (l: LinhaQ) => l.total === null || l.total === 0;

/**
 * Fiscalização: os totais do eixo e, abaixo de "Encaminhamentos enviados", as duas quebras (por tipo e por órgão/destino).
 * Cada quebra soma o total de encaminhamentos (o servidor confere contra o CHECK do banco). "Ocultar zerados" esconde, nas
 * quebras, as linhas sem nenhum registro no ano (— ou 0); os totais do eixo nunca somem.
 */
function TabelaFiscalizacao({ linhas, origem }: { linhas: readonly LinhaQ[]; origem: Origem }) {
  const [ocultar, setOcultar] = useState(true);
  const totais = linhas.filter((l) => !l.chave.startsWith("tipo:") && !l.chave.startsWith("destino:"));
  const grupos = [
    { id: "tipo", titulo: "Por tipo", linhas: linhas.filter((l) => l.chave.startsWith("tipo:")) },
    { id: "destino", titulo: "Por órgão / destino", linhas: linhas.filter((l) => l.chave.startsWith("destino:")) },
  ];
  const zerados = grupos.reduce((n, g) => n + g.linhas.filter(ehZerado).length, 0);
  const corTotal = corDoEixo(origem)?.texto ?? "text-texto";
  const barra = corDoEixo(origem)?.barra ?? "fill-mapa-barra";
  return (
    <div>
      {zerados > 0 && (
        <div className="mb-2 flex justify-end">
          <Interruptor checked={ocultar} onChange={(e) => setOcultar(e.target.checked)} data-ocultar-zerados="">
            Ocultar zerados <span className="text-texto-fraco tabular-nums">({zerados})</span>
          </Interruptor>
        </div>
      )}
      <div className="overflow-x-auto">
        <table aria-label="Fiscalização por quadrimestre" className="w-full min-w-[26rem] border-collapse text-sm">
          <CabecalhoQ />
          {/* A quebra vem logo depois de "Encaminhamentos enviados"; os dossiês abertos e concluídos ficam acima, fora das quebras. */}
          <tbody>
            {totais.map((l) => (
              <Fragment key={l.chave}>
                <LinhaQTabela l={l} corTotal={corTotal} barra={barra} maximo={null} />
                {l.chave === "encaminhamentos" &&
                  grupos.map((g) => {
                    const visiveis = ocultar ? g.linhas.filter((x) => !ehZerado(x)) : g.linhas;
                    return (
                      <Fragment key={g.id}>
                        <FaixaDeGrupo id={g.id} titulo={g.titulo} detalhe="soma o total de encaminhamentos enviados" />
                        {visiveis.length === 0 ? (
                          <tr data-grupo-vazio={g.id}>
                            <td colSpan={5} className="px-2 py-2 text-xs text-texto-fraco">
                              Sem encaminhamentos neste recorte.
                            </td>
                          </tr>
                        ) : (
                          visiveis.map((x) => <LinhaQTabela key={x.chave} l={x} corTotal={corTotal} barra={barra} maximo={null} />)
                        )}
                      </Fragment>
                    );
                  })}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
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

/** A linha vira um grupo do gráfico Q1×Q2×Q3 com a cor da fonte que o servidor informou (nada de origem fixa no código). */
const agrupar = (origem: Origem) => (l: LinhaQ) => ({ id: l.chave, rotulo: l.rotulo, origem, valores: { Q1: l.Q1, Q2: l.Q2, Q3: l.Q3 } });

/** Sem registro nenhum no ano: em vez de 15 barras cinzas vazias, um aviso curto com o atalho de quem registra. */
const semRegistro = (l: LinhaQ) => (l.total ?? 0) === 0;

function VazioComAcao({ texto, href, rotulo }: { texto: string; href: string; rotulo: string }) {
  return (
    <div data-vazio="" className="flex flex-wrap items-center justify-between gap-3 rounded-campo border border-dashed border-borda-campo px-4 py-3">
      <p className="m-0 text-sm text-texto-fraco">{texto}</p>
      <ButtonLink href={href} tamanho="compacto">
        {rotulo}
      </ButtonLink>
    </div>
  );
}

/** Institucional: a produção do mandato por quadrimestre (fluxo) em Fiscalização, Atendimento, Imprensa e Agenda. */
export function AbaInstitucional({ cliente, ano }: { cliente: ClienteCockpit; ano: number }) {
  const buscar = useCallback(() => cliente.institucional(ano), [cliente, ano]);
  const carga = useCarga(buscar);
  return (
    <Esperar carga={carga} linhas={4}>
      {(d) => (
        <div className="space-y-5">
          <p className="m-0 text-xs text-texto-fraco">
            Produção de <span className="tabular-nums">{d.ano}</span> por quadrimestre: <SeloTipo tipo="fluxo" />. {d.quadrimestres.map((q) => q.rotulo).join(" · ")}.
          </p>

          <Secao id="fiscalizacao" titulo="Fiscalização" sobretitulo="Fiscal30" origens={[d.fiscalizacao.origem]} link={<Fonte href="#/fiscal" rotulo="Abrir Fiscal30" />}>
            <TabelaFiscalizacao linhas={d.fiscalizacao.linhas} origem={d.fiscalizacao.origem} />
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
            {semRegistro(d.imprensa.total) ? (
              <VazioComAcao texto={`Nenhuma veiculação registrada em ${d.ano}.`} href="#/redes" rotulo="Registrar veiculação" />
            ) : (
              <>
                <TabelaQ rotulo="Imprensa por quadrimestre" linhas={[d.imprensa.total, d.imprensa.tier_1]} origem={d.imprensa.origem} />
                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <div data-grafico="imprensa-formato">
                    <p className="m-0 mb-2 text-sm font-semibold text-texto">Por formato</p>
                    <BarrasAgrupadas rotulo="Veiculações por formato e quadrimestre" grupos={d.imprensa.formatos.map(agrupar(d.imprensa.origem))} />
                  </div>
                  <div data-grafico="imprensa-veiculos">
                    <p className="m-0 mb-2 text-sm font-semibold text-texto">Veículos com mais veiculações</p>
                    <BarrasHorizontais rotulo="Veículos com mais veiculações" vazio="Sem veículos no ano." itens={d.imprensa.veiculos_top.map((v) => ({ id: v.veiculo, rotulo: v.tier_1 > 0 ? `${v.veiculo} (${v.tier_1} Tier 1)` : v.veiculo, valor: v.total }))} />
                  </div>
                </div>
              </>
            )}
          </Secao>

          <Secao id="agenda" titulo="Agenda" sobretitulo="Compromissos da equipe" origens={[d.agenda.origem]} link={<Fonte href="#/agenda" rotulo="Abrir Agenda" />}>
            {semRegistro(d.agenda.total) ? (
              <VazioComAcao texto={`Nenhum compromisso da equipe em ${d.ano}.`} href="#/agenda" rotulo="Abrir Agenda" />
            ) : (
              // As 10 categorias aparecem uma vez só: a barra mora no Total da própria linha, sem segundo bloco abaixo.
              <TabelaQ rotulo="Agenda por quadrimestre" linhas={[d.agenda.total, ...d.agenda.categorias]} origem={d.agenda.origem} comBarras />
            )}
            <Nota>{d.agenda.nota}</Nota>
          </Secao>
        </div>
      )}
    </Esperar>
  );
}
