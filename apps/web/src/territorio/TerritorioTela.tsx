import { MapPin, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ROTULO_CANAL, ROTULO_STATUS_ATENDE, mensagemErroAtende, type ClienteAtende, type DemandaResumo, type Territorio } from "../atende/api";
import { nomeMunicipioRj } from "../atende/municipios-rj";
import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { SegmentedControl } from "../components/ui/segmented-control";
import { MenuExportar } from "../components/ui/menu-exportar";
import { NomeModulo } from "../components/ui/shell";
import { cn } from "../lib/cn";
import { urlExportarTerritorio, type FiltrosDisk30 } from "../lib/exportar";
import { tempoRelativo } from "../mesa/regras";
import { hashDoProtocolo } from "../rota";
import { AbaEleitoral } from "./AbaEleitoral";
import type { ClienteEleitoral } from "./eleitoral-api";
import { BarraFiltrosTerritorio, type FiltrosDaTela } from "./FiltrosTerritorio";
import { REGIOES_RJ, type RegiaoId } from "./geometria-rj";
import { HorizontalRankBars } from "./HorizontalRankBars";
import { MapaRJ, type SelecaoTerritorio } from "./MapaRJ";

export interface TerritorioTelaProps {
  cliente: ClienteAtende;
  /** Cliente do painel eleitoral (testes injetam um falso; em produção usa o `fetch` da mesma origem). */
  eleitoral?: ClienteEleitoral;
}

type AbaTerritorio = "presenca" | "eleitoral";

const TOTAL_MUNICIPIOS_RJ = 92;
const LIMITE_LISTA = 20;

const CARTAO = "rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao";
const CARTAO_KPI =
  "flex cursor-pointer flex-col justify-between gap-3 rounded-painel border border-borda-cartao bg-cartao p-4 text-left text-texto shadow-cartao transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:border-texto-fraco motion-reduce:active:scale-100 disabled:cursor-default disabled:opacity-100";

const nomeDaRegiao = (id: RegiaoId): string => REGIOES_RJ.find((r) => r.id === id)?.nome ?? id;

/**
 * Território (`#/territorio`): onde as demandas do Disk30 acontecem. Mapa do RJ em SVG local com bolhas por município,
 * quatro KPIs, dois rankings (municípios e órgãos) e a lista de protocolos do território selecionado. Só agregados e
 * códigos: o servidor não manda dado pessoal e esta tela não mostra nome de cidadão nem põe nada pessoal na URL.
 */
export function TerritorioTela({ cliente, eleitoral }: TerritorioTelaProps) {
  // "#/territorio?aba=eleitoral" (atalho do Cockpit para importar o CSV do TSE) abre direto a aba Eleitoral.
  const [aba, setAba] = useState<AbaTerritorio>(() => (/[?&]aba=eleitoral(?:&|$)/.test(window.location.hash) ? "eleitoral" : "presenca"));
  return (
    <div className="space-y-5">
      <SegmentedControl<AbaTerritorio>
        rotulo="Seções do Território"
        valor={aba}
        aoMudar={setAba}
        opcoes={[
          { valor: "presenca", rotulo: "Presença & Demandas" },
          { valor: "eleitoral", rotulo: "Eleitoral (TSE)" },
        ]}
      />
      {aba === "presenca" ? <PresencaEDemandas cliente={cliente} /> : <AbaEleitoral {...(eleitoral !== undefined ? { cliente: eleitoral } : {})} />}
    </div>
  );
}

function PresencaEDemandas({ cliente }: { cliente: ClienteAtende }) {
  const [filtros, setFiltros] = useState<FiltrosDaTela>({ dias: "todos", status: null, canal: null });
  const [orgao, setOrgao] = useState<{ id: string; sigla: string } | null>(null);
  const [selecao, setSelecao] = useState<SelecaoTerritorio>(null);

  const [dados, setDados] = useState<Territorio | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const pedidoMapa = useRef(0);

  const [itens, setItens] = useState<DemandaResumo[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [erroLista, setErroLista] = useState<string | null>(null);
  const [carregandoLista, setCarregandoLista] = useState(false);
  const pedidoLista = useRef(0);

  const carregarMapa = useCallback(async () => {
    const meu = ++pedidoMapa.current;
    setCarregando(true);
    const r = await cliente.territorio({
      status: filtros.status,
      canal: filtros.canal,
      orgao_rj_id: orgao?.id ?? null,
      dias: filtros.dias,
    });
    if (meu !== pedidoMapa.current) return;
    setCarregando(false);
    if (!r.ok) {
      setErro(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    setErro(null);
    setDados(r.dados);
  }, [cliente, filtros, orgao]);

  useEffect(() => {
    void carregarMapa();
  }, [carregarMapa]);

  const carregarLista = useCallback(
    async (continuar: string | null) => {
      const meu = ++pedidoLista.current;
      setCarregandoLista(true);
      const r = await cliente.listar({
        status_publico: filtros.status,
        canal: filtros.canal,
        orgao_rj_id: orgao?.id ?? null,
        dias: filtros.dias,
        municipio_ibge: selecao?.tipo === "municipio" ? selecao.codigo : null,
        regiao: selecao?.tipo === "regiao" ? selecao.id : null,
        cursor: continuar,
        limite: LIMITE_LISTA,
      });
      if (meu !== pedidoLista.current) return;
      setCarregandoLista(false);
      if (!r.ok) {
        setErroLista(mensagemErroAtende(r.codigo, r.status));
        return;
      }
      setErroLista(null);
      setItens((atual) => (continuar && atual ? [...atual, ...r.dados.itens] : r.dados.itens));
      setCursor(r.dados.proximo_cursor);
    },
    [cliente, filtros, orgao, selecao],
  );

  useEffect(() => {
    void carregarLista(null);
  }, [carregarLista]);

  const regiaoTop = dados?.por_regiao[0];
  const orgaoTop = dados?.por_orgao[0];
  const nomeSelecao =
    selecao?.tipo === "municipio"
      ? (nomeMunicipioRj(selecao.codigo) ?? selecao.codigo)
      : selecao?.tipo === "regiao"
        ? `Região ${nomeDaRegiao(selecao.id)}`
        : null;

  const itensMunicipios = useMemo(
    () => (dados?.por_municipio ?? []).map((m) => ({ id: m.municipio_ibge, rotulo: m.nome, valor: m.total, detalhe: nomeDaRegiao(m.regiao) })),
    [dados],
  );
  const itensOrgaos = useMemo(
    () => (dados?.por_orgao ?? []).map((o) => ({ id: o.orgao_id, rotulo: o.sigla, valor: o.total, detalhe: o.nome })),
    [dados],
  );

  function alternarOrgao(id: string) {
    if (orgao?.id === id) {
      setOrgao(null);
      return;
    }
    const o = dados?.por_orgao.find((x) => x.orgao_id === id);
    if (o) setOrgao({ id: o.orgao_id, sigla: o.sigla });
  }
  function alternarMunicipio(codigo: string) {
    setSelecao(selecao?.tipo === "municipio" && selecao.codigo === codigo ? null : { tipo: "municipio", codigo });
  }

  const primeiraCarga = dados === null && erro === null;
  const filtrosExportacao: FiltrosDisk30 = {
    status_publico: filtros.status,
    canal: filtros.canal,
    orgao_rj_id: orgao?.id ?? null,
    dias: filtros.dias,
  };
  const urlsExportacao = {
    csv: urlExportarTerritorio("csv", filtrosExportacao),
    pdf: urlExportarTerritorio("pdf", filtrosExportacao),
    pptx: urlExportarTerritorio("pptx", filtrosExportacao),
  };

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-col gap-3 border-b border-borda pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="etiqueta m-0 text-texto-fraco">Módulo 02 · Atendimento ao cidadão</p>
          <h1 className="m-0 mt-1 font-display text-2xl font-extrabold tracking-tight text-texto">
            Território <span className="text-texto-fraco">·</span> <NomeModulo base="Disk" tom="texto" ativo />
          </h1>
          <p className="m-0 mt-1 text-sm text-texto-fraco">
            De onde vêm as demandas do estado do Rio de Janeiro. Só totais por município, região e órgão: nenhum dado de cidadão.
          </p>
        </div>
        <MenuExportar urls={urlsExportacao} />
        </div>
        <BarraFiltrosTerritorio filtros={filtros} aoMudar={setFiltros} />
        {orgao && (
          <div className="flex items-center gap-2 text-sm text-texto">
            <span className="etiqueta text-texto-fraco">Órgão</span>
            <button
              type="button"
              aria-label={`Remover filtro do órgão ${orgao.sigla}`}
              onClick={() => setOrgao(null)}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-pilula border border-texto bg-superficie px-3 text-xs font-semibold text-texto shadow-cartao transicao"
            >
              {orgao.sigla}
              <X aria-hidden="true" focusable="false" size={13} />
            </button>
          </div>
        )}
      </header>

      {erro && (
        <Alert
          variante="perigo"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={() => void carregarMapa()}>
              Tentar de novo
            </Button>
          }
        >
          {erro}
        </Alert>
      )}

      <section aria-label="Indicadores do território" aria-busy={carregando}>
        <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4">
          <div
            data-cartao="invertido"
            className="flex flex-col justify-between gap-3 rounded-painel border border-borda-cartao-invertido bg-cartao-invertido p-4 text-sobre-cartao-invertido shadow-cartao-alta"
          >
            <span className="etiqueta text-sobre-cartao-invertido-fraco">Georreferenciadas</span>
            {primeiraCarga ? (
              <Esqueleto className="h-9 w-16" />
            ) : (
              <span className="font-display text-4xl leading-none font-extrabold tabular-nums">{dados?.georreferenciadas ?? "—"}</span>
            )}
            <span className="text-xs text-sobre-cartao-invertido-fraco">
              {dados ? `de ${dados.total} · ${dados.sem_municipio} sem município informado` : "Carregando"}
            </span>
          </div>

          <div className={cn(CARTAO_KPI, "cursor-default")}>
            <span className="etiqueta text-texto-fraco">Municípios atingidos</span>
            {primeiraCarga ? (
              <Esqueleto className="h-9 w-16" />
            ) : (
              <span className="font-display text-4xl leading-none font-extrabold tabular-nums">{dados?.municipios_atingidos ?? "—"}</span>
            )}
            <span className="text-xs text-texto-fraco">de {TOTAL_MUNICIPIOS_RJ} municípios</span>
          </div>

          <button
            type="button"
            disabled={!regiaoTop}
            onClick={() => regiaoTop && setSelecao({ tipo: "regiao", id: regiaoTop.regiao })}
            className={CARTAO_KPI}
          >
            <span className="etiqueta text-texto-fraco">Região com mais demandas</span>
            {primeiraCarga ? (
              <Esqueleto className="h-9 w-32" />
            ) : (
              <span className="font-display text-2xl leading-tight font-extrabold">{regiaoTop?.nome ?? "—"}</span>
            )}
            <span className="text-xs text-texto-fraco tabular-nums">{regiaoTop ? `${regiaoTop.total} demandas` : "Sem demandas"}</span>
          </button>

          <button type="button" disabled={!orgaoTop} onClick={() => orgaoTop && alternarOrgao(orgaoTop.orgao_id)} className={CARTAO_KPI}>
            <span className="etiqueta text-texto-fraco">Órgão / hospital mais demandado</span>
            {primeiraCarga ? (
              <Esqueleto className="h-9 w-32" />
            ) : (
              <span className="font-display text-2xl leading-tight font-extrabold">{orgaoTop?.sigla ?? "—"}</span>
            )}
            <span className="truncate text-xs text-texto-fraco tabular-nums">
              {orgaoTop ? `${orgaoTop.total} demandas · ${orgaoTop.nome}` : "Sem demandas"}
            </span>
          </button>
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <section aria-label="Mapa do território" aria-busy={carregando} className={CARTAO}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 font-display text-base font-extrabold text-texto">Mapa do estado do Rio de Janeiro</h2>
            {nomeSelecao && (
              <button
                type="button"
                aria-label={`Limpar seleção: ${nomeSelecao}`}
                onClick={() => setSelecao(null)}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-pilula border border-texto bg-superficie px-3 text-xs font-semibold text-texto shadow-cartao transicao"
              >
                <MapPin aria-hidden="true" focusable="false" size={13} />
                {nomeSelecao}
                <X aria-hidden="true" focusable="false" size={13} />
              </button>
            )}
          </div>
          {primeiraCarga ? (
            <Carregando>
              <Esqueleto className="h-80 w-full" />
            </Carregando>
          ) : (
            <MapaRJ
              porMunicipio={dados?.por_municipio ?? []}
              porRegiao={dados?.por_regiao ?? []}
              selecao={selecao}
              aoSelecionar={setSelecao}
            />
          )}
          {dados && dados.total === 0 && !erro && (
            <p className="m-0 mt-3 text-sm text-texto-fraco">Nenhuma demanda com esses filtros. O mapa mostra o território sem bolhas.</p>
          )}
          {dados && dados.sem_municipio > 0 && (
            <p className="m-0 mt-3 text-xs text-texto-fraco">
              <strong className="tabular-nums text-texto">{dados.sem_municipio}</strong>{" "}
              {dados.sem_municipio === 1 ? "demanda sem município informado não aparece" : "demandas sem município informado não aparecem"} no mapa.
            </p>
          )}
        </section>

        <section aria-label="Protocolos do território" aria-busy={carregandoLista} className={cn(CARTAO, "flex max-h-[44rem] flex-col")}>
          <h2 className="m-0 font-display text-base font-extrabold text-texto">Protocolos</h2>
          <p className="m-0 mt-0.5 mb-3 text-xs text-texto-fraco">{nomeSelecao ?? "Todo o estado"}</p>

          {erroLista && (
            <Alert
              variante="perigo"
              acoes={
                <Button variante="secundaria" tamanho="compacto" onClick={() => void carregarLista(null)}>
                  Tentar de novo
                </Button>
              }
            >
              {erroLista}
            </Alert>
          )}

          {itens === null && !erroLista && (
            <Carregando texto="Carregando protocolos…">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="border-b border-borda py-3 last:border-b-0">
                  <Esqueleto className="mb-2 h-4 w-32" />
                  <Esqueleto className="h-3 w-2/3" />
                </div>
              ))}
            </Carregando>
          )}

          {itens !== null && itens.length === 0 && !erroLista && (
            <div className="rounded-campo border border-borda-cartao bg-trilho p-3">
              <p className="m-0 text-sm font-semibold text-texto">Nenhum protocolo neste território</p>
              <p className="m-0 mt-0.5 text-xs text-texto-fraco">Troque a seleção ou ajuste os filtros.</p>
            </div>
          )}

          {itens !== null && itens.length > 0 && (
            <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0">
              {itens.map((d) => {
                const local = nomeMunicipioRj(d.municipio_ibge);
                return (
                  <li key={d.id} className="border-b border-borda last:border-b-0">
                    <a
                      href={hashDoProtocolo(d.id)}
                      className="flex flex-col gap-1 rounded-campo px-1 py-2.5 text-texto no-underline transicao [@media(any-hover:hover)]:hover:bg-selecao"
                    >
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-mono text-sm font-bold tabular-nums">{d.protocolo}</span>
                        <Badge variante={d.status_publico === "recebida" ? "destaque" : d.status_publico === "respondida" ? "sucesso" : "neutro"}>
                          {ROTULO_STATUS_ATENDE[d.status_publico]}
                        </Badge>
                      </span>
                      <span className="text-xs text-texto-fraco">
                        {[d.tema, ROTULO_CANAL[d.canal], d.orgao_rj?.sigla ?? null, local].filter(Boolean).join(" · ")}
                      </span>
                      <span className="text-xs text-texto-fraco">{tempoRelativo(d.criada_em)}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
          )}

          {cursor && (
            <Button className="mt-2" variante="fantasma" tamanho="compacto" disabled={carregandoLista} onClick={() => void carregarLista(cursor)}>
              Carregar mais
            </Button>
          )}
        </section>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-label="Top municípios do RJ" className={CARTAO}>
          <h2 className="m-0 mb-3 font-display text-base font-extrabold text-texto">Top municípios do RJ</h2>
          {primeiraCarga ? (
            <Carregando>
              <Esqueleto className="h-40 w-full" />
            </Carregando>
          ) : (
            <HorizontalRankBars
              rotulo="Municípios com mais demandas"
              itens={itensMunicipios}
              selecionadoId={selecao?.tipo === "municipio" ? selecao.codigo : null}
              aoSelecionar={alternarMunicipio}
              vazio="Nenhum município com demandas nesta visão."
            />
          )}
        </section>

        <section aria-label="Top órgãos" className={CARTAO}>
          <h2 className="m-0 mb-3 font-display text-base font-extrabold text-texto">Top órgãos</h2>
          {primeiraCarga ? (
            <Carregando>
              <Esqueleto className="h-40 w-full" />
            </Carregando>
          ) : (
            <HorizontalRankBars
              rotulo="Órgãos e hospitais com mais demandas"
              itens={itensOrgaos}
              selecionadoId={orgao?.id ?? null}
              aoSelecionar={alternarOrgao}
              vazio="Nenhum órgão com demandas nesta visão."
            />
          )}
        </section>
      </div>
    </div>
  );
}
