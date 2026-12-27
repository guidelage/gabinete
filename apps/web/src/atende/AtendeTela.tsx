import { ChevronRight, Download, Plus, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { AvisoCifra } from "../components/ui/aviso-cifra";
import { FalhaDeCarga } from "../components/ui/falha-carga";
import { Badge } from "../components/ui/badge";
import { Button, ButtonLink } from "../components/ui/button";
import { FiltrosDaLista } from "../components/ui/filtros-lista";
import { Seletor } from "../components/ui/seletor";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { SegmentedControl, type OpcaoSegmento } from "../components/ui/segmented-control";
import { NomeModulo } from "../components/ui/shell";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import { urlExportarAtendimento } from "../lib/exportar";
import { CLASSE_PRIORIDADE, PONTO_PRIORIDADE, ROTULO_PRIORIDADE, ROTULO_STATUS } from "../mesa/regras";
import {
  CANAIS_ABERTURA,
  ROTULO_CANAL,
  ROTULO_STATUS_ATENDE,
  mensagemErroAtende,
  type AreaDestino,
  type CanalAbertura,
  type ClienteAtende,
  type DemandaResumo,
  type FiltroRetorno,
  type OrgaoRj,
  type PeriodoDias,
  type StatusPublico,
  PERIODOS_DIAS,
} from "./api";
import type { ClienteCrm, PessoaParaProtocolo } from "../crm/api";
import { DetalheProtocolo } from "./DetalheProtocolo";
import { MUNICIPIOS_RJ, nomeMunicipioRj } from "./municipios-rj";
import { NovoProtocolo } from "./NovoProtocolo";
import { PainelCanais } from "./PainelCanais";
import type { ClienteConversas, Contadores } from "./api-conversas";
import { ConversasTela } from "./ConversasTela";
import type { criarClientePerfil } from "../perfil/api";

type FiltroStatus = "todas" | StatusPublico;

const ROTULO_PERIODO: Record<PeriodoDias, string> = {
  todos: "Todo o período",
  "7": "Últimos 7 dias",
  "30": "Últimos 30 dias",
  "90": "Últimos 90 dias",
};

const ATALHOS_RETORNO: readonly { valor: FiltroRetorno; rotulo: string }[] = [
  { valor: "pronta", rotulo: "Pronta para responder" },
  { valor: "entregar", rotulo: "Aprovada · falta entregar" },
];

const DICA_BUSCA =
  "A busca é cifrada: use a palavra inteira do nome, o telefone completo com DDD, o e-mail completo ou o protocolo.";
type AbaDisk = "conversas" | "fila" | "canais";

const ABAS_DISK: readonly OpcaoSegmento<AbaDisk>[] = [
  { valor: "fila", rotulo: "Fila" },
  { valor: "canais", rotulo: "Canais" },
];

export interface AtendeTelaProps {
  cliente: ClienteAtende;
  protocoloDoLink: string | null;
  aoFecharProtocoloDoLink: () => void;
  abrirNovoNaCarga?: boolean;
  aoConsumirAbrirNovo?: () => void;
  /** CRM30: sugestão de cidadão já cadastrado no "Novo protocolo". */
  clienteCrm?: ClienteCrm;
  /** O "Novo protocolo" abre já vinculado a esta pessoa (vem do dossiê do CRM30). */
  pessoaInicial?: PessoaParaProtocolo | null;
  /** Disk30 Conversas (PR #63): sem o cliente, a aba Conversas não aparece (os testes antigos seguem iguais). */
  clienteConversas?: ClienteConversas;
  clientePerfil?: Pick<ReturnType<typeof criarClientePerfil>, "perfilCompleto">;
  usuarioId?: string;
  /** "#/disk/conversa/<id>": abre a aba Conversas já nessa conversa. */
  conversaDoLink?: string | null;
  /** Quem tem acesso ao CRM30 vê o "Abrir Dossiê 360°" no Inspetor. */
  podeAbrirDossie?: boolean;
}

const BADGE_STATUS: Record<StatusPublico, "neutro" | "destaque" | "sucesso" | "perigo"> = {
  recebida: "destaque",
  em_analise: "neutro",
  encaminhada: "neutro",
  respondida: "sucesso",
  arquivada: "neutro",
};

/** Colunas fixas da fila no desktop (CSS Grid, as mesmas no cabeçalho e em cada linha: tudo alinha na vertical); abaixo de 1280px a linha empilha. */
const ABERTAS: readonly StatusPublico[] = ["recebida", "em_analise", "encaminhada"];

function textoEspera(dias: number): string {
  if (dias === 0) return "Aguarda desde hoje";
  return dias === 1 ? "Aguarda há 1 dia" : `Aguarda há ${dias} dias`;
}

/**
 * Tela principal do Disk30 (`#/disk`, alias `#/atende`): a entrada e o retorno ao cidadão. Uma busca só (nome,
 * telefone, e-mail ou protocolo), a lista com quem pediu, o órgão, há quantos dias aguarda e o andamento no Flow30
 * (onde a equipe executa), e o rodapé com os totais.
 */
export function AtendeTela({
  cliente,
  protocoloDoLink,
  aoFecharProtocoloDoLink,
  abrirNovoNaCarga = false,
  aoConsumirAbrirNovo,
  clienteCrm,
  pessoaInicial = null,
  clienteConversas,
  clientePerfil,
  usuarioId = "",
  conversaDoLink = null,
  podeAbrirDossie = false,
}: AtendeTelaProps) {
  const { avisar } = useAvisos();

  const [itens, setItens] = useState<DemandaResumo[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [porStatus, setPorStatus] = useState<Record<string, number>>({});
  const [podeEscrever, setPodeEscrever] = useState(false);
  const [areasDestino, setAreasDestino] = useState<AreaDestino[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);

  // Filtros da fila (só em memória)
  const [statusFiltro, setStatusFiltro] = useState<FiltroStatus>("todas");
  const [canalFiltro, setCanalFiltro] = useState<CanalAbertura | "">("");
  const [municipioFiltro, setMunicipioFiltro] = useState("");
  const [orgaoFiltro, setOrgaoFiltro] = useState("");
  const [diasFiltro, setDiasFiltro] = useState<PeriodoDias>("todos");
  const [orgaos, setOrgaos] = useState<OrgaoRj[]>([]);
  const [falhaOrgaos, setFalhaOrgaos] = useState(false);
  const [tentativaOrgaos, setTentativaOrgaos] = useState(0);
  const [retornoFiltro, setRetornoFiltro] = useState<FiltroRetorno | null>(null);
  const [porRetorno, setPorRetorno] = useState<Partial<Record<FiltroRetorno, number>>>({});
  const [incluirContato, setIncluirContato] = useState(false);

  // Busca única (POST: o texto nunca vai para a URL)
  const [busca, setBusca] = useState("");
  const [resultados, setResultados] = useState<DemandaResumo[] | null>(null);
  const [buscaAplicada, setBuscaAplicada] = useState("");
  const [buscando, setBuscando] = useState(false);
  const [erroBusca, setErroBusca] = useState<string | null>(null);

  const [aba, setAba] = useState<AbaDisk>(conversaDoLink !== null && clienteConversas !== undefined ? "conversas" : "fila");
  const [naoLidas, setNaoLidas] = useState<number | null>(null);
  const temConversas = clienteConversas !== undefined && clientePerfil !== undefined;

  // O link de uma conversa (notificação, Encaminhar) abre a aba Conversas.
  useEffect(() => {
    if (conversaDoLink !== null && temConversas) setAba("conversas");
  }, [conversaDoLink, temConversas]);

  // O selo de não lidas aparece na aba antes mesmo de abri-la.
  useEffect(() => {
    if (clienteConversas === undefined) return;
    let vivo = true;
    void clienteConversas.listar({ aba: "todas", limite: 1 }).then((r) => {
      if (vivo && r.ok) setNaoLidas(r.dados.contadores.nao_lidas);
    });
    return () => {
      vivo = false;
    };
  }, [clienteConversas]);

  const abasDisk = useMemo<readonly OpcaoSegmento<AbaDisk>[]>(
    () =>
      temConversas
        ? [
            { valor: "conversas", rotulo: "Conversas", ...(naoLidas !== null ? { contador: naoLidas } : {}) },
            { valor: "fila", rotulo: "Fila de protocolos" },
            { valor: "canais", rotulo: "Canais" },
          ]
        : ABAS_DISK,
    [temConversas, naoLidas],
  );
  const [criando, setCriando] = useState(false);
  const [pessoaDoNovo, setPessoaDoNovo] = useState<PessoaParaProtocolo | null>(null);
  const [aberto, setAberto] = useState<{ id: string; aba: "resumo" | "resposta" } | null>(null);
  const pedido = useRef(0);

  const carregar = useCallback(
    async (continuar: string | null) => {
      const meu = ++pedido.current;
      setCarregando(true);
      const r = await cliente.listar({
        status_publico: statusFiltro === "todas" ? null : statusFiltro,
        canal: canalFiltro || null,
        retorno: retornoFiltro,
        municipio_ibge: municipioFiltro || null,
        orgao_rj_id: orgaoFiltro || null,
        dias: diasFiltro,
        cursor: continuar,
      });
      if (meu !== pedido.current) return;
      setCarregando(false);
      if (!r.ok) {
        setErro(mensagemErroAtende(r.codigo, r.status));
        return;
      }
      setErro(null);
      setItens((atual) => (continuar && atual ? [...atual, ...r.dados.itens] : r.dados.itens));
      setCursor(r.dados.proximo_cursor);
      setPorStatus(r.dados.por_status);
      setPorRetorno(r.dados.por_retorno ?? {});
      setPodeEscrever(r.dados.pode_escrever);
      if (r.dados.areas_destino) setAreasDestino(r.dados.areas_destino);
    },
    [cliente, statusFiltro, canalFiltro, retornoFiltro, municipioFiltro, orgaoFiltro, diasFiltro],
  );

  useEffect(() => {
    void carregar(null);
  }, [carregar]);

  useEffect(() => {
    let vivo = true;
    void cliente.orgaos().then((r) => {
      if (!vivo) return;
      setFalhaOrgaos(!r.ok);
      if (r.ok) setOrgaos(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, tentativaOrgaos]);

  useEffect(() => {
    if (abrirNovoNaCarga && podeEscrever) {
      setPessoaDoNovo(pessoaInicial);
      setCriando(true);
      aoConsumirAbrirNovo?.();
    }
  }, [abrirNovoNaCarga, podeEscrever, aoConsumirAbrirNovo, pessoaInicial]);

  const totalGeral = useMemo(() => Object.values(porStatus).reduce((acc, n) => acc + n, 0), [porStatus]);
  const aguardandoResposta = useMemo(() => ABERTAS.reduce((acc, s) => acc + (porStatus[s] ?? 0), 0), [porStatus]);

  const opcoesSegmento = useMemo<OpcaoSegmento<FiltroStatus>[]>(
    () => [
      { valor: "todas", rotulo: "Todas", contador: totalGeral },
      { valor: "recebida", rotulo: "Recebidas", contador: porStatus.recebida ?? 0 },
      { valor: "em_analise", rotulo: "Em análise", contador: porStatus.em_analise ?? 0 },
      { valor: "encaminhada", rotulo: "Encaminhadas", contador: porStatus.encaminhada ?? 0 },
      { valor: "arquivada", rotulo: "Arquivadas", contador: porStatus.arquivada ?? 0 },
    ],
    [porStatus, totalGeral],
  );

  async function buscar() {
    const texto = busca.trim();
    if (texto.length < 2) {
      setErroBusca("Digite um nome, telefone, e-mail ou protocolo.");
      return;
    }
    setErroBusca(null);
    setBuscando(true);
    const r = await cliente.consultar(texto);
    setBuscando(false);
    if (!r.ok) {
      setErroBusca(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    setResultados(r.dados.itens);
    setBuscaAplicada(texto);
  }

  function limparBusca() {
    setBusca("");
    setResultados(null);
    setBuscaAplicada("");
    setErroBusca(null);
  }

  const lista = resultados ?? itens ?? [];
  const filtrosAtivos = [canalFiltro, municipioFiltro, orgaoFiltro, diasFiltro !== "todos"].filter(Boolean).length;
  function limparFiltros() {
    limparBusca();
    setCanalFiltro("");
    setMunicipioFiltro("");
    setOrgaoFiltro("");
    setDiasFiltro("todos");
  }
  const demandaAberta = aberto ?? (protocoloDoLink ? { id: protocoloDoLink, aba: "resumo" as const } : null);

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-col gap-3 border-b border-borda pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="etiqueta m-0 text-texto-fraco">Módulo 02 · Atendimento ao cidadão</p>
          <h1 className="m-0 mt-1 font-display text-2xl font-extrabold tracking-tight text-texto">
            <NomeModulo base="Disk" tom="texto" ativo />
          </h1>
          <p className="m-0 mt-1 text-sm text-texto-fraco">
            Entrada e retorno ao cidadão. A equipe executa no Flow30; aqui você acompanha e responde.
          </p>
        </div>
        {podeEscrever && (
          <Button variante="primaria" onClick={() => setCriando(true)} className="shrink-0">
            <Plus aria-hidden="true" focusable="false" size={16} />
            Novo protocolo
          </Button>
        )}
      </header>

      <SegmentedControl rotulo="Visão do Disk30" opcoes={abasDisk} valor={aba} aoMudar={setAba} />

      {aba === "conversas" && temConversas && (
        <ConversasTela
          clienteAtende={cliente}
          cliente={clienteConversas}
          clientePerfil={clientePerfil}
          usuarioId={usuarioId}
          conversaDoLink={conversaDoLink}
          podeAbrirDossie={podeAbrirDossie}
          aoContadores={(c: Contadores) => setNaoLidas(c.nao_lidas)}
        />
      )}

      {aba === "canais" && <PainelCanais cliente={cliente} aoSimular={() => void carregar(null)} />}

      {aba === "fila" && (
        <>
        <section aria-label="Resumo do atendimento">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              { id: "recebida" as const, rotulo: "Recebidas", filete: "border-t-destaque" },
              { id: "em_analise" as const, rotulo: "Em análise", filete: "border-t-estagio-a-fazer" },
              { id: "encaminhada" as const, rotulo: "Encaminhadas", filete: "border-t-estagio-revisao" },
              { id: "respondida" as const, rotulo: "Respondidas", filete: "border-t-sucesso" },
            ].map((k) => (
              <button
                key={k.id}
                type="button"
                onClick={() => {
                  limparBusca();
                  setRetornoFiltro(null);
                  setStatusFiltro(statusFiltro === k.id ? "todas" : k.id);
                }}
                className={cn(
                  "flex cursor-pointer flex-col justify-between rounded-painel border border-t-[3px] border-borda-cartao bg-cartao p-3.5 text-left text-texto shadow-cartao transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:border-texto-fraco motion-reduce:active:scale-100",
                  k.filete,
                  statusFiltro === k.id && "bg-selecao",
                )}
              >
                <span className="etiqueta text-texto-fraco">{k.rotulo}</span>
                <span className="mt-2 font-display text-2xl leading-none font-extrabold tabular-nums">
                  {itens === null && !erro ? "…" : (porStatus[k.id] ?? 0)}
                </span>
              </button>
            ))}
          </div>
        </section>

        <section aria-label="Busca e filtros" className="space-y-3">
          {/* Uma busca só: campo, limpar e botão na mesma linha e na mesma altura. */}
          <form
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              void buscar();
            }}
            className="flex h-11 items-center gap-1 rounded-pilula border border-borda-campo bg-superficie py-1 pr-1 pl-4 shadow-cartao transicao focus-within:border-texto"
          >
            <Search aria-hidden="true" focusable="false" size={16} className="shrink-0 text-texto-fraco" />
            <input
              type="search"
              aria-label="Buscar por nome, telefone, e-mail ou protocolo"
              aria-describedby="disk-busca-dica"
              placeholder="Buscar por nome, telefone, e-mail ou protocolo..."
              value={busca}
              maxLength={200}
              autoComplete="off"
              onChange={(e) => setBusca(e.target.value)}
              className="h-full min-w-0 flex-1 border-0 bg-transparent px-2 text-base text-texto outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {(busca || resultados !== null) && (
              <button
                type="button"
                aria-label="Limpar busca"
                onClick={limparBusca}
                className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-texto-fraco transicao hover:text-texto"
              >
                <X aria-hidden="true" focusable="false" size={15} />
              </button>
            )}
            <Button type="submit" variante="primaria" disabled={buscando} className="h-full shrink-0 rounded-pilula px-5">
              {buscando ? "Buscando…" : "Buscar"}
            </Button>
          </form>
          <p id="disk-busca-dica" className="mx-0 mt-0 px-4 text-xs text-texto-fraco">
            {DICA_BUSCA}
          </p>
          {erroBusca && <Alert variante="perigo">{erroBusca}</Alert>}

          <div role="group" aria-label="Retorno ao cidadão" className="flex flex-wrap items-center gap-2">
            {ATALHOS_RETORNO.map((a) => {
              const ativo = retornoFiltro === a.valor;
              return (
                <button
                  key={a.valor}
                  type="button"
                  aria-pressed={ativo}
                  onClick={() => {
                    limparBusca();
                    setStatusFiltro("todas");
                    setRetornoFiltro(ativo ? null : a.valor);
                  }}
                  className={cn(
                    "inline-flex h-9 cursor-pointer items-center gap-2 rounded-pilula border px-3 text-xs font-semibold transicao active:scale-[0.97] motion-reduce:active:scale-100",
                    ativo
                      ? "border-texto bg-selecao text-texto"
                      : "border-borda-cartao bg-cartao text-texto-fraco [@media(any-hover:hover)]:hover:text-texto",
                  )}
                >
                  {a.rotulo}
                  <span className="font-mono text-[0.6875rem] text-texto tabular-nums">{porRetorno[a.valor] ?? 0}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              rotulo="Filtrar por status"
              className="h-9 p-[3px] [&_[role=tab]]:h-7"
              opcoes={opcoesSegmento}
              valor={statusFiltro}
              aoMudar={(novo) => {
                limparBusca();
                setRetornoFiltro(null);
                setStatusFiltro(novo);
              }}
            />
          </div>

          {falhaOrgaos && (
            <FalhaDeCarga texto="Não foi possível carregar a lista de órgãos." aoTentar={() => setTentativaOrgaos((n) => n + 1)} />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <FiltrosDaLista ativos={filtrosAtivos} aoLimpar={limparFiltros}>
              <Seletor
                aria-label="Filtrar por canal"
                value={canalFiltro}
                aoMudar={(escolha) => {
                  limparBusca();
                  setCanalFiltro(escolha as CanalAbertura | "");
                }}
                className="h-9 w-40 text-sm max-sm:w-full"
              >
                <option value="">Todos os canais</option>
                {CANAIS_ABERTURA.map((c) => (
                  <option key={c} value={c}>
                    {ROTULO_CANAL[c]}
                  </option>
                ))}
              </Seletor>
              <Seletor
                aria-label="Filtrar por município" buscavel buscaPlaceholder="Buscar município…"
                value={municipioFiltro}
                aoMudar={(escolha) => {
                  limparBusca();
                  setMunicipioFiltro(escolha);
                }}
                className="h-9 w-52 text-sm max-sm:w-full"
              >
                <option value="">Todos os municípios</option>
                {MUNICIPIOS_RJ.map((m) => (
                  <option key={m.codigo} value={m.codigo}>
                    {m.nome}
                  </option>
                ))}
              </Seletor>
              <Seletor
                aria-label="Filtrar por órgão" buscavel buscaPlaceholder="Buscar órgão…"
                value={orgaoFiltro}
                aoMudar={(escolha) => {
                  limparBusca();
                  setOrgaoFiltro(escolha);
                }}
                className="h-9 w-56 text-sm max-sm:w-full"
              >
                <option value="">Todos os órgãos</option>
                {orgaos.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.sigla} · {o.nome}
                  </option>
                ))}
              </Seletor>
              <Seletor
                aria-label="Filtrar por período"
                value={diasFiltro}
                aoMudar={(escolha) => {
                  limparBusca();
                  setDiasFiltro(escolha as PeriodoDias);
                }}
                className="h-9 w-44 text-sm max-sm:w-full"
              >
                {PERIODOS_DIAS.map((p) => (
                  <option key={p} value={p}>
                    {ROTULO_PERIODO[p]}
                  </option>
                ))}
              </Seletor>
            </FiltrosDaLista>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <ButtonLink
              href={urlExportarAtendimento(
                {
                  status_publico: statusFiltro === "todas" ? null : statusFiltro,
                  canal: canalFiltro || null,
                  retorno: retornoFiltro,
                  municipio_ibge: municipioFiltro || null,
                  orgao_rj_id: orgaoFiltro || null,
                  dias: diasFiltro === "todos" ? null : diasFiltro,
                },
                incluirContato,
              )}
              download
              variante="secundaria"
              tamanho="compacto"
              className="h-9"
            >
              <Download aria-hidden="true" focusable="false" size={14} />
              Exportar CSV
            </ButtonLink>
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-texto">
              <input
                type="checkbox"
                checked={incluirContato}
                onChange={(e) => setIncluirContato(e.target.checked)}
                className="size-4 accent-primaria"
              />
              Incluir contato e endereço
            </label>
            {incluirContato && (
              <p role="note" className="m-0 text-xs text-texto-fraco">
                O arquivo sai do sistema com dado pessoal do cidadão. A leitura fica registrada na auditoria.
              </p>
            )}
          </div>

          {resultados !== null && (
            <Alert
              variante="neutro"
              acoes={
                <Button variante="fantasma" tamanho="compacto" onClick={limparBusca}>
                  Voltar à fila
                </Button>
              }
            >
              <strong className="tabular-nums">{resultados.length}</strong>{" "}
              {resultados.length === 1 ? "protocolo encontrado" : "protocolos encontrados"} para “{buscaAplicada}”.
            </Alert>
          )}
        </section>

        {erro && (
          <Alert
            variante="perigo"
            acoes={
              <Button variante="secundaria" tamanho="compacto" onClick={() => void carregar(null)}>
                Tentar de novo
              </Button>
            }
          >
            {erro}
          </Alert>
        )}

        <section aria-label="Protocolos" aria-busy={carregando}>
          {itens === null && !erro && (
            <Carregando className="overflow-hidden rounded-painel border border-borda-cartao bg-cartao">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="flex items-center gap-4 border-b border-borda px-4 py-3 last:border-b-0">
                  <div className="flex-1">
                    <Esqueleto className="mb-2 h-4 w-40" />
                    <Esqueleto className="h-3 w-2/3" />
                  </div>
                  <Esqueleto className="h-5 w-20" />
                </div>
              ))}
            </Carregando>
          )}

          {itens !== null && lista.length === 0 && !erro && (
            <div className="flex flex-col items-start justify-between gap-3 rounded-painel border border-borda-cartao bg-cartao p-5 shadow-cartao sm:flex-row sm:items-center">
              <div>
                <p className="m-0 text-sm font-semibold text-texto">Nenhum protocolo nesta visão</p>
                <p className="m-0 mt-0.5 text-xs text-texto-fraco">Ajuste a busca ou os filtros, ou abra um novo protocolo.</p>
              </div>
              {podeEscrever && (
                <Button variante="primaria" tamanho="compacto" onClick={() => setCriando(true)}>
                  <Plus aria-hidden="true" focusable="false" size={14} />
                  Novo protocolo
                </Button>
              )}
            </div>
          )}

          {itens !== null && lista.length > 0 && (
            <div className="overflow-hidden rounded-painel border border-borda-cartao bg-cartao shadow-cartao">
              <div
                aria-hidden="true"
                data-fila="cabecalho"
                className="hidden gap-x-4 border-b border-borda bg-trilho px-4 py-2 text-xs font-semibold text-texto-fraco xl:grid xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1.35fr)_8rem_6.5rem_5.75rem_7rem_6.5rem]"
              >
                <span>Denunciante</span>
                <span>Protocolo, tema e local</span>
                <span>Espera</span>
                <span>Status</span>
                <span>Prioridade</span>
                <span>Flow30</span>
                <span className="text-right">Ação</span>
              </div>
              <ul className="m-0 list-none p-0">
                {lista.map((d) => {
                  const local = [d.bairro, nomeMunicipioRj(d.municipio_ibge)].filter(Boolean).join(" · ");
                  const podeResponder =
                    d.card?.status === "concluido" && d.status_publico !== "respondida" && d.status_publico !== "arquivada";
                  // Só nesta fila a tela sabe que falta entregar (o resumo não traz a entrega).
                  const podeEntregar = podeEscrever && resultados === null && retornoFiltro === "entregar";
                  const acao = podeResponder ? "Responder" : podeEntregar ? "Entregar" : "Abrir";
                  const quem = d.contato?.nome ?? "Sem identificação";
                  const contatoLinha = [d.contato?.telefone, d.contato?.email].filter(Boolean).join(" · ");
                  const ilegivel = d.cifra_invalida === true;
                  return (
                    <li
                      key={d.id}
                      className="relative grid grid-cols-1 items-center gap-x-4 gap-y-2 border-b border-borda px-4 py-3 last:border-b-0 md:grid-cols-[minmax(0,1fr)_auto] xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1.35fr)_8rem_6.5rem_5.75rem_7rem_6.5rem] [@media(any-hover:hover)]:hover:bg-selecao"
                    >
                      <div className="min-w-0 md:col-start-1">
                        {/* O botão cobre a linha inteira (::after); a ação à direita fica por cima. */}
                        <button
                          type="button"
                          onClick={() => setAberto({ id: d.id, aba: "resumo" })}
                          className="block w-full min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left text-texto after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-foco"
                        >
                          <span className="block truncate text-sm font-semibold text-texto">
                            {ilegivel ? <AvisoCifra /> : quem}
                          </span>
                          <span className="block truncate text-xs text-texto-fraco tabular-nums">
                            {contatoLinha || (ilegivel ? "Contato indisponível com as chaves atuais" : "Sem telefone nem e-mail")}
                          </span>
                          <span className="sr-only">, protocolo {d.protocolo}</span>
                        </button>
                      </div>
                      <div className="min-w-0 md:col-start-1 xl:col-start-auto">
                        <span className="flex flex-wrap items-center gap-x-2 text-xs text-texto-fraco">
                          <span className="font-mono font-bold tabular-nums text-texto">{d.protocolo}</span>
                          {d.tema && <span className="truncate">{d.tema}</span>}
                          <span>{ROTULO_CANAL[d.canal]}</span>
                        </span>
                        <span className="block truncate text-xs text-texto-fraco">
                          {[d.orgao_rj?.sigla ?? null, local || null].filter(Boolean).join(" · ") || "Local não informado"}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 md:col-start-1 xl:contents">
                        <span className="flex items-center xl:justify-start" data-coluna="espera">
                          {d.aguardando_dias !== null ? (
                            <span
                              className={cn(
                                "rounded-pilula border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap tabular-nums",
                                d.aguardando_dias >= 7
                                  ? "border-urgente bg-urgente text-sobre-urgente"
                                  : "border-borda-cartao bg-trilho text-texto",
                              )}
                            >
                              {textoEspera(d.aguardando_dias)}
                            </span>
                          ) : (
                            <span className="hidden text-xs text-texto-fraco xl:inline">—</span>
                          )}
                        </span>
                        <span className="flex items-center" data-coluna="status">
                          <Badge variante={BADGE_STATUS[d.status_publico]}>{ROTULO_STATUS_ATENDE[d.status_publico]}</Badge>
                        </span>
                        <span className="flex items-center" data-coluna="prioridade">
                          {d.card ? (
                            <span
                              className={cn(
                                "inline-flex items-center gap-1 rounded-pilula border px-2 py-0.5 text-xs font-semibold whitespace-nowrap",
                                CLASSE_PRIORIDADE[d.card.prioridade],
                              )}
                            >
                              <span aria-hidden="true" className={cn("size-1.5 rounded-full", PONTO_PRIORIDADE[d.card.prioridade])} />
                              {ROTULO_PRIORIDADE[d.card.prioridade]}
                            </span>
                          ) : (
                            <span className="hidden text-xs text-texto-fraco xl:inline">—</span>
                          )}
                        </span>
                        <span className="min-w-0 text-xs text-texto-fraco" data-coluna="flow">
                          {d.card ? (
                            <>
                              <span className="xl:sr-only">Flow30: </span>
                              <span className="font-medium text-texto xl:truncate">
                                {ROTULO_STATUS[d.card.status as keyof typeof ROTULO_STATUS] ?? d.card.status}
                              </span>
                            </>
                          ) : (
                            <span className="hidden xl:inline">Sem card</span>
                          )}
                        </span>
                      </div>
                      <div className="relative z-10 flex items-center md:col-start-2 md:row-span-3 md:row-start-1 md:justify-end xl:col-start-auto xl:row-span-1 xl:row-start-auto">
                        <Button
                          variante={podeResponder ? "primaria" : "secundaria"}
                          tamanho="compacto"
                          onClick={() => setAberto({ id: d.id, aba: acao === "Abrir" ? "resumo" : "resposta" })}
                          aria-label={`${acao} protocolo ${d.protocolo}`}
                        >
                          {acao}
                          <ChevronRight aria-hidden="true" focusable="false" size={14} />
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-borda bg-trilho px-4 py-2.5 text-xs text-texto-fraco">
                <span>
                  <strong className="font-semibold tabular-nums text-texto">{lista.length}</strong>{" "}
                  {lista.length === 1 ? "protocolo na visão" : "protocolos na visão"}
                </span>
                <span>
                  <strong className="font-semibold tabular-nums text-texto">{aguardandoResposta}</strong> aguardando resposta
                </span>
              </footer>
            </div>
          )}

          {resultados === null && cursor && (
            <Button className="mt-3" variante="fantasma" disabled={carregando} onClick={() => void carregar(cursor)}>
              Carregar mais
            </Button>
          )}
        </section>
        </>
      )}

      {criando && podeEscrever && (
        <NovoProtocolo
          key={pessoaDoNovo?.id ?? "novo"}
          cliente={cliente}
          clienteCrm={clienteCrm}
          pessoaInicial={pessoaDoNovo}
          areasDestino={areasDestino}
          aoFechar={() => {
            setCriando(false);
            setPessoaDoNovo(null);
          }}
          aoCriar={() => {
            avisar("Protocolo aberto", "sucesso");
            void carregar(null);
          }}
        />
      )}

      {demandaAberta && (
        <DetalheProtocolo
          cliente={cliente}
          demandaId={demandaAberta.id}
          clienteCrm={clienteCrm}
          abaInicial={demandaAberta.aba}
          podeEscrever={podeEscrever}
          areasDestino={areasDestino}
          aoFechar={() => {
            setAberto(null);
            if (protocoloDoLink) aoFecharProtocoloDoLink();
          }}
          aoAtualizar={() => void carregar(null)}
        />
      )}
    </div>
  );
}
