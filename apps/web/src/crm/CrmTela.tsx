import { ChevronLeft, ChevronRight, Download, Plus, Search, Upload, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { AvisoCifra } from "../components/ui/aviso-cifra";
import { FalhaDeCarga } from "../components/ui/falha-carga";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { FiltrosDaLista } from "../components/ui/filtros-lista";
import { Seletor } from "../components/ui/seletor";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { SegmentedControl, type OpcaoSegmento } from "../components/ui/segmented-control";
import { NomeModulo } from "../components/ui/shell";
import { cn } from "../lib/cn";
import { MUNICIPIOS_RJ, nomeMunicipioRj } from "../atende/municipios-rj";
import { useAvisos } from "../components/ui/toast";
import { tempoRelativo } from "../mesa/regras";
import {
  CATEGORIAS,
  INFO_SEGMENTO,
  ORDENS,
  ROTULO_CATEGORIA,
  ROTULO_ORDEM,
  ROTULO_SITUACAO,
  SEGMENTOS,
  corpoExportacaoCrm,
  mensagemErroCrm,
  rotuloOrigem,
  type Categoria,
  type ClienteCrm,
  type GrupoCrm,
  type Ordem,
  type PaginaPessoas,
  type PessoaCrm,
  type PessoaParaProtocolo,
  type ResumoCrm,
  type Segmento,
  type Situacao,
} from "./api";
import { DossieCidadao } from "./DossieCidadao";
import { GruposCrm } from "./GruposCrm";
import { ImportarCsvGeral } from "./ImportarCsvGeral";
import { NovoContato } from "./NovoContato";

type AbaCrm = "todos" | "grupos" | "segmentos";

const ABAS: readonly OpcaoSegmento<AbaCrm>[] = [
  { valor: "todos", rotulo: "Contatos" },
  { valor: "grupos", rotulo: "Grupos e Listas" },
  { valor: "segmentos", rotulo: "Segmentos" },
];

/** As pílulas de filtro: cada uma liga um segmento OU uma situação (nunca os dois ao mesmo tempo). */
type Pilula = "todos" | "recorrentes" | "ativo" | "aguardando_retorno" | "liderancas" | "arquivado";
const PILULAS: readonly { id: Pilula; rotulo: string; segmento?: Segmento; situacao?: Situacao }[] = [
  { id: "todos", rotulo: "Todos" },
  { id: "recorrentes", rotulo: "Recorrentes", segmento: "recorrentes" },
  { id: "ativo", rotulo: "Ativo", situacao: "ativo" },
  { id: "aguardando_retorno", rotulo: "Aguardando retorno", situacao: "aguardando_retorno" },
  { id: "liderancas", rotulo: "Lideranças", segmento: "liderancas" },
  { id: "arquivado", rotulo: "Arquivado", situacao: "arquivado" },
];

const COLUNAS =
  "xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1.1fr)_7rem_9rem_5.5rem_7rem]";

const BADGE_SITUACAO: Record<Situacao, "neutro" | "destaque" | "sucesso"> = {
  ativo: "sucesso",
  aguardando_retorno: "destaque",
  arquivado: "neutro",
};

const POR_PAGINA = 20;

const numero = (n: number): string => n.toLocaleString("pt-BR");

function Kpi({
  rotulo,
  valor,
  apoio,
  invertido = false,
}: {
  rotulo: string;
  valor: string;
  apoio: string;
  invertido?: boolean;
}) {
  return (
    <div
      data-kpi={invertido ? "invertido" : "claro"}
      className={cn(
        "flex flex-col justify-between rounded-painel border p-4",
        invertido
          ? "border-borda-cartao-invertido bg-cartao-invertido text-sobre-cartao-invertido shadow-cartao"
          : "border-borda-cartao bg-cartao text-texto shadow-cartao",
      )}
    >
      <span className={cn("etiqueta", invertido ? "text-sobre-cartao-invertido-fraco" : "text-texto-fraco")}>{rotulo}</span>
      <span className="mt-3 font-display text-3xl leading-none font-extrabold tabular-nums">{valor}</span>
      <span className={cn("mt-2 text-xs", invertido ? "text-sobre-cartao-invertido-fraco" : "text-texto-fraco")}>{apoio}</span>
    </div>
  );
}

export interface CrmTelaProps {
  cliente: ClienteCrm;
  /** O dossiê pedido pelo endereço (`#/crm/pessoa/<id>`). */
  dossieDoLink: string | null;
  aoFecharDossieDoLink: () => void;
  /** Abre o "Novo protocolo" do Disk30 já vinculado a esta pessoa. */
  aoNovoProtocolo: (pessoa: PessoaParaProtocolo) => void;
  /** Quem tem o CRM30 mas não o Disk30 (Articulação Política) vê o protocolo como informação, sem link para tela bloqueada. */
  podeAbrirProtocolo?: boolean;
}

/**
 * CRM30 (`#/crm`): a base unificada de cidadãos, lideranças e entidades do mandato. Duas visões ("Todos" e "Segmentos"),
 * quatro números do gabinete, filtros e o dossiê 360° em gaveta. Nome, telefone e e-mail chegam decifrados pelo servidor
 * (ADR 0005) e ficam só em memória; a busca só sai ao confirmar (Enter ou "Buscar"), nunca a cada tecla.
 */
export function CrmTela({ cliente, dossieDoLink, aoFecharDossieDoLink, aoNovoProtocolo, podeAbrirProtocolo = true }: CrmTelaProps) {
  const [aba, setAba] = useState<AbaCrm>("todos");
  const [resumo, setResumo] = useState<ResumoCrm | null>(null);
  const [pagina, setPagina] = useState<PaginaPessoas | null>(null);
  const [erro, setErro] = useState<{ status: number; texto: string } | null>(null);
  const [carregando, setCarregando] = useState(false);

  const [busca, setBusca] = useState("");
  const [qAplicada, setQAplicada] = useState("");
  const [erroBusca, setErroBusca] = useState<string | null>(null);
  const [segmento, setSegmento] = useState<Segmento | "">("");
  const [situacao, setSituacao] = useState<Situacao | "">("");
  const [ordem, setOrdem] = useState<Ordem>("recente");
  const [grupoId, setGrupoId] = useState("");
  const [municipio, setMunicipio] = useState("");
  const [categoria, setCategoria] = useState<Categoria | "">("");
  const [etiqueta, setEtiqueta] = useState("");
  const [etiquetasDaBase, setEtiquetasDaBase] = useState<string[]>([]);
  const [falhaEtiquetas, setFalhaEtiquetas] = useState(false);
  const [gruposDaBase, setGruposDaBase] = useState<GrupoCrm[]>([]);
  const [numeroDaPagina, setNumeroDaPagina] = useState(1);
  const [incluirContato, setIncluirContato] = useState(false);

  const [aberto, setAberto] = useState<string | null>(null);
  const [criando, setCriando] = useState(false);
  const [importando, setImportando] = useState(false);
  const pedido = useRef(0);

  const { avisar } = useAvisos();
  const filtros = useMemo(
    () => ({
      q: qAplicada,
      segmento,
      situacao,
      municipio,
      categoria,
      etiqueta,
      grupo_id: grupoId,
      ordem,
      pagina: numeroDaPagina,
      por_pagina: POR_PAGINA,
    }),
    [qAplicada, segmento, situacao, municipio, categoria, etiqueta, grupoId, ordem, numeroDaPagina],
  );

  const carregarResumo = useCallback(async () => {
    const r = await cliente.resumo();
    if (r.ok) setResumo(r.dados);
  }, [cliente]);

  useEffect(() => {
    void carregarResumo();
  }, [carregarResumo]);
  useEffect(() => {
    let vivo = true;
    void cliente.grupos().then((r) => {
      if (vivo && r.ok) setGruposDaBase(r.dados.itens.filter((g) => !g.arquivado));
    });
    return () => {
      vivo = false;
    };
  }, [cliente, aba]);

  const pedidoEtiquetas = useRef(0);
  const carregarEtiquetas = useCallback(async () => {
    const meu = ++pedidoEtiquetas.current;
    const r = await cliente.etiquetas();
    if (meu !== pedidoEtiquetas.current) return;
    setFalhaEtiquetas(!r.ok);
    if (r.ok) setEtiquetasDaBase(r.dados.itens.map((e) => e.nome));
  }, [cliente]);

  useEffect(() => {
    void carregarEtiquetas();
  }, [carregarEtiquetas, aba]);

  const filtrosAtivos = [municipio, categoria, etiqueta, grupoId].filter(Boolean).length;
  function limparFiltros() {
    setMunicipio("");
    setCategoria("");
    setEtiqueta("");
    setGrupoId("");
    setNumeroDaPagina(1);
  }
  /** Muda um filtro e volta à primeira página. */
  function filtrar<T>(definir: (v: T) => void) {
    return (valor: string) => {
      definir(valor as T);
      setNumeroDaPagina(1);
    };
  }

  const carregar = useCallback(async () => {
    const meu = ++pedido.current;
    setCarregando(true);
    const r = await cliente.listar(filtros);
    if (meu !== pedido.current) return;
    setCarregando(false);
    if (!r.ok) {
      setErro({ status: r.status, texto: mensagemErroCrm(r.codigo, r.status) });
      return;
    }
    setErro(null);
    setPagina(r.dados);
  }, [cliente, filtros]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const pilulaAtiva: Pilula = useMemo(() => {
    const achada = PILULAS.find((p) => (p.segmento ?? "") === segmento && (p.situacao ?? "") === situacao);
    return achada?.id ?? "todos";
  }, [segmento, situacao]);
  // Um segmento sem pílula própria (ex.: "Sem interação recente") aparece como um filtro removível.
  const segmentoSemPilula = segmento !== "" && !PILULAS.some((p) => p.segmento === segmento);

  const opcoesPilula = useMemo<OpcaoSegmento<Pilula>[]>(
    () =>
      PILULAS.filter((p) => !grupoId || !p.segmento).map((p) => {
        const contador =
          p.id === "todos"
            ? resumo?.base_total
            : p.segmento
              ? resumo?.segmentos[p.segmento]
              : undefined;
        return contador === undefined ? { valor: p.id, rotulo: p.rotulo } : { valor: p.id, rotulo: p.rotulo, contador };
      }),
    [resumo, grupoId],
  );

  function escolherPilula(id: Pilula) {
    const p = PILULAS.find((x) => x.id === id);
    setSegmento(p?.segmento ?? "");
    setSituacao(p?.situacao ?? "");
    setNumeroDaPagina(1);
  }

  function verLista(s: Segmento) {
    limparFiltros(); // o cartão conta a base inteira: a lista abre sem outro recorte
    setSegmento(s);
    setSituacao("");
    setNumeroDaPagina(1);
    setAba("todos");
  }

  function buscar() {
    const texto = busca.trim();
    if (texto.length > 0 && texto.length < 2) {
      setErroBusca("Digite ao menos 2 caracteres do nome, telefone ou e-mail.");
      return;
    }
    setErroBusca(null);
    setNumeroDaPagina(1);
    setQAplicada(texto);
  }

  function limparBusca() {
    setBusca("");
    setQAplicada("");
    setErroBusca(null);
    setNumeroDaPagina(1);
  }

  const itens = pagina?.itens ?? [];
  const totalPaginas = pagina ? Math.max(1, Math.ceil(pagina.total / pagina.por_pagina)) : 1;
  const dossieAberto = aberto ?? dossieDoLink;
  const semAcesso = erro?.status === 403;

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-col gap-3 border-b border-borda pb-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <p className="etiqueta m-0 text-texto-fraco">Módulo 03 · Base de cidadãos</p>
          <h1 className="m-0 mt-1 font-display text-2xl font-extrabold tracking-tight text-texto">
            <NomeModulo base="CRM" tom="texto" ativo />
          </h1>
          <p className="m-0 mt-1 text-sm text-texto-fraco">
            Cada cidadão, liderança e entidade em um só cadastro, com o histórico de todos os protocolos do Disk30.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {aba === "todos" && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {/* Aba nova: um erro da API não derruba a tela; no sucesso o navegador só baixa o anexo. */}
              <form method="post" action="/crm/exportar.csv" target="_blank" className="m-0">
                {Object.entries(corpoExportacaoCrm(filtros, incluirContato)).map(([nome, valor]) => (
                  <input key={nome} type="hidden" name={nome} value={String(valor)} />
                ))}
                <Button type="submit" variante="secundaria" tamanho="compacto" className="h-9">
                  <Download aria-hidden="true" focusable="false" size={14} />
                  Exportar CSV
                </Button>
              </form>
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-texto">
                <input
                  type="checkbox"
                  checked={incluirContato}
                  onChange={(e) => setIncluirContato(e.target.checked)}
                  className="size-4 accent-primaria"
                />
                Incluir contato
              </label>
            </div>
          )}
          <Button variante="primaria" onClick={() => setCriando(true)} className="shrink-0">
            <Plus aria-hidden="true" focusable="false" size={16} />
            Novo contato
          </Button>
        </div>
      </header>
      {incluirContato && (
        <p role="note" className="m-0 -mt-3 text-xs text-texto-fraco">
          O arquivo sai do sistema com dado pessoal do cidadão. Só quem tem permissão de contato recebe o arquivo, e a leitura fica
          registrada na auditoria.
        </p>
      )}

      {semAcesso ? (
        <Alert variante="neutro">O CRM30 é restrito à equipe de Mobilização, Articulação Política, Chefia e Deputado.</Alert>
      ) : (
        <>
          <section aria-label="Resumo da base" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Kpi
              rotulo="Base total"
              valor={resumo ? numero(resumo.base_total) : "…"}
              apoio={resumo ? `${numero(resumo.novos_30d)} novos nos últimos 30 dias` : "Carregando"}
            />
            <Kpi
              rotulo="Com retorno entregue"
              valor={resumo ? numero(resumo.retorno_entregue) : "…"}
              apoio="Cidadãos que já receberam a resposta"
            />
            <Kpi
              rotulo="Taxa de recorrência"
              valor={resumo ? `${resumo.taxa_recorrencia.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` : "…"}
              apoio="Cidadãos com 2 ou mais protocolos"
            />
            <Kpi
              invertido
              rotulo="Protocolos vinculados"
              valor={resumo ? numero(resumo.protocolos_vinculados) : "…"}
              apoio="Protocolos do Disk30 ligados a um cadastro"
            />
          </section>

          <SegmentedControl rotulo="Visão do CRM30" opcoes={ABAS} valor={aba} aoMudar={setAba} />

          {aba === "segmentos" && (
            <section aria-label="Segmentos" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {SEGMENTOS.map((s) => {
                const info = INFO_SEGMENTO[s];
                const amostra = resumo?.amostras[s] ?? [];
                const total = resumo?.segmentos[s] ?? 0;
                return (
                  <article
                    key={s}
                    data-segmento={s}
                    className="flex flex-col justify-between rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <h2 className="m-0 font-display text-base font-bold tracking-tight text-texto">{info.rotulo}</h2>
                        <span className="font-display text-2xl leading-none font-extrabold tabular-nums text-texto">
                          {resumo ? numero(total) : "…"}
                        </span>
                      </div>
                      <p className="m-0 mt-1.5 text-sm text-texto-fraco">{info.descricao}</p>
                    </div>
                    <div className="mt-4 flex items-center justify-between gap-2">
                      <ul aria-label={`Amostra de ${info.rotulo}`} className="m-0 flex list-none items-center p-0">
                        {amostra.slice(0, 4).map((a) => (
                          <li
                            key={a.id}
                            className="-ml-1.5 inline-flex size-7 items-center justify-center rounded-full border-2 border-cartao bg-avatar text-[0.625rem] font-bold text-sobre-avatar first:ml-0"
                          >
                            {a.iniciais}
                          </li>
                        ))}
                      </ul>
                      <Button variante="fantasma" tamanho="compacto" onClick={() => verLista(s)} aria-label={`Ver lista: ${info.rotulo}`}>
                        Ver lista
                        <ChevronRight aria-hidden="true" focusable="false" size={14} />
                      </Button>
                    </div>
                  </article>
                );
              })}
            </section>
          )}

          {aba === "grupos" && <GruposCrm cliente={cliente} aoAbrirPessoa={setAberto} />}

          {aba === "todos" && (
            <>
              <section aria-label="Busca e filtros" className="space-y-3">
                <form
                  role="search"
                  onSubmit={(e) => {
                    e.preventDefault();
                    buscar();
                  }}
                  className="flex h-11 items-center gap-1 rounded-pilula border border-borda-campo bg-superficie py-1 pr-1 pl-4 shadow-cartao transicao focus-within:border-texto"
                >
                  <Search aria-hidden="true" focusable="false" size={16} className="shrink-0 text-texto-fraco" />
                  <input
                    type="search"
                    aria-label="Buscar por nome, telefone ou e-mail"
                    aria-describedby="crm-busca-dica"
                    placeholder="Buscar por nome, telefone ou e-mail..."
                    value={busca}
                    maxLength={200}
                    autoComplete="off"
                    onChange={(e) => setBusca(e.target.value)}
                    className="h-full min-w-0 flex-1 border-0 bg-transparent px-2 text-base text-texto outline-none [&::-webkit-search-cancel-button]:hidden"
                  />
                  {(busca || qAplicada) && (
                    <button
                      type="button"
                      aria-label="Limpar busca"
                      onClick={limparBusca}
                      className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-texto-fraco transicao hover:text-texto"
                    >
                      <X aria-hidden="true" focusable="false" size={15} />
                    </button>
                  )}
                  <Button type="submit" variante="primaria" className="h-full shrink-0 rounded-pilula px-5">
                    Buscar
                  </Button>
                </form>
                <p id="crm-busca-dica" className="mx-0 mt-0 px-4 text-xs text-texto-fraco">
                  A busca é cifrada: use a palavra inteira do nome, o telefone completo com DDD ou o e-mail completo.
                </p>
                {erroBusca && <Alert variante="perigo">{erroBusca}</Alert>}

                {falhaEtiquetas && (
                  <FalhaDeCarga texto="Não foi possível carregar as etiquetas." aoTentar={() => void carregarEtiquetas()} />
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SegmentedControl rotulo="Filtrar a base" opcoes={opcoesPilula} valor={pilulaAtiva} aoMudar={escolherPilula} />
                  <Button variante="secundaria" tamanho="compacto" onClick={() => setImportando(true)}>
                    <Upload aria-hidden="true" focusable="false" size={14} />
                    Importar CSV
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <FiltrosDaLista ativos={filtrosAtivos} aoLimpar={limparFiltros}>
                    <Seletor
                      aria-label="Filtrar por município" buscavel buscaPlaceholder="Buscar município…"
                      value={municipio}
                      aoMudar={filtrar(setMunicipio)}
                      className="h-9 w-52 rounded-pilula text-sm max-sm:w-full"
                    >
                      <option value="">Todos os municípios</option>
                      {MUNICIPIOS_RJ.map((m) => (
                        <option key={m.codigo} value={m.codigo}>
                          {m.nome}
                        </option>
                      ))}
                    </Seletor>
                    <Seletor
                      aria-label="Filtrar por categoria"
                      value={categoria}
                      aoMudar={filtrar(setCategoria)}
                      className="h-9 w-48 rounded-pilula text-sm max-sm:w-full"
                    >
                      <option value="">Todas as categorias</option>
                      {CATEGORIAS.map((c) => (
                        <option key={c} value={c}>
                          {ROTULO_CATEGORIA[c]}
                        </option>
                      ))}
                    </Seletor>
                    <Seletor
                      aria-label="Filtrar por etiqueta" buscavel buscaPlaceholder="Buscar etiqueta…"
                      value={etiqueta}
                      aoMudar={filtrar(setEtiqueta)}
                      className="h-9 w-48 rounded-pilula text-sm max-sm:w-full"
                    >
                      <option value="">Todas as etiquetas</option>
                      {etiquetasDaBase.map((nome) => (
                        <option key={nome} value={nome}>
                          {nome}
                        </option>
                      ))}
                    </Seletor>
                    {gruposDaBase.length > 0 && (
                      <Seletor
                        aria-label="Filtrar por grupo" buscavel buscaPlaceholder="Buscar grupo…"
                        value={grupoId}
                        aoMudar={(escolha) => {
                          // O grupo não se cruza com segmento (a API o ignoraria): o segmento sai junto.
                          if (escolha) setSegmento("");
                          filtrar(setGrupoId)(escolha);
                        }}
                        className="h-9 w-52 rounded-pilula text-sm max-sm:w-full"
                      >
                        <option value="">Todos os grupos</option>
                        {gruposDaBase.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.nome}
                          </option>
                        ))}
                      </Seletor>
                    )}
                  </FiltrosDaLista>
                  <Seletor
                    aria-label="Ordenar a lista"
                    value={ordem}
                    aoMudar={filtrar(setOrdem)}
                    className="h-9 w-52 rounded-pilula text-sm"
                  >
                    {ORDENS.map((o) => (
                      <option key={o} value={o}>
                        {ROTULO_ORDEM[o]}
                      </option>
                    ))}
                  </Seletor>
                </div>
                {segmentoSemPilula && (
                  <p className="m-0 flex items-center gap-2 text-sm text-texto-fraco">
                    Segmento:
                    <button
                      type="button"
                      onClick={() => escolherPilula("todos")}
                      aria-label={`Remover o filtro ${INFO_SEGMENTO[segmento].rotulo}`}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-pilula border border-borda-campo bg-superficie px-2.5 py-0.5 text-xs font-semibold text-texto"
                    >
                      {INFO_SEGMENTO[segmento].rotulo}
                      <X aria-hidden="true" focusable="false" size={12} />
                    </button>
                  </p>
                )}
              </section>

              {erro && !semAcesso && (
                <Alert
                  variante="perigo"
                  acoes={
                    <Button variante="secundaria" tamanho="compacto" onClick={() => void carregar()}>
                      Tentar de novo
                    </Button>
                  }
                >
                  {erro.texto}
                </Alert>
              )}

              <section aria-label="Pessoas da base" aria-busy={carregando}>
                {pagina === null && !erro && (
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

                {pagina !== null && itens.length === 0 && !erro && (
                  <div className="flex flex-col items-start justify-between gap-3 rounded-painel border border-borda-cartao bg-cartao p-5 shadow-cartao sm:flex-row sm:items-center">
                    <div>
                      <p className="m-0 text-sm font-semibold text-texto">Ninguém nesta visão</p>
                      <p className="m-0 mt-0.5 text-xs text-texto-fraco">Ajuste a busca ou os filtros, ou cadastre um novo contato.</p>
                    </div>
                    <Button variante="primaria" tamanho="compacto" onClick={() => setCriando(true)}>
                      <Plus aria-hidden="true" focusable="false" size={14} />
                      Novo contato
                    </Button>
                  </div>
                )}

                {pagina !== null && itens.length > 0 && (
                  <div className="overflow-hidden rounded-painel border border-borda-cartao bg-cartao shadow-cartao">
                    <div
                      aria-hidden="true"
                      data-crm="cabecalho"
                      className={cn(
                        "hidden gap-x-4 border-b border-borda bg-trilho px-4 py-2 text-xs font-semibold text-texto-fraco xl:grid",
                        COLUNAS,
                      )}
                    >
                      <span>Cidadão e contato</span>
                      <span>Categoria e município</span>
                      <span>Origem</span>
                      <span>Situação</span>
                      <span>Protocolos</span>
                      <span>Última interação</span>
                    </div>
                    <ul className="m-0 list-none p-0">
                      {itens.map((p) => (
                        <LinhaDaPessoa key={p.id} pessoa={p} aoAbrir={() => setAberto(p.id)} />
                      ))}
                    </ul>
                    <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-borda bg-trilho px-4 py-2.5 text-xs text-texto-fraco">
                      <span>
                        <strong className="font-semibold tabular-nums text-texto">{numero(pagina.total)}</strong>{" "}
                        {pagina.total === 1 ? "pessoa na visão" : "pessoas na visão"}
                      </span>
                      <span className="flex items-center gap-2">
                        <Button
                          variante="fantasma"
                          tamanho="compacto"
                          disabled={numeroDaPagina <= 1 || carregando}
                          onClick={() => setNumeroDaPagina((n) => Math.max(1, n - 1))}
                          aria-label="Página anterior"
                        >
                          <ChevronLeft aria-hidden="true" focusable="false" size={14} />
                        </Button>
                        <span className="tabular-nums">
                          Página {pagina.pagina} de {totalPaginas}
                        </span>
                        <Button
                          variante="fantasma"
                          tamanho="compacto"
                          disabled={numeroDaPagina >= totalPaginas || carregando}
                          onClick={() => setNumeroDaPagina((n) => n + 1)}
                          aria-label="Próxima página"
                        >
                          <ChevronRight aria-hidden="true" focusable="false" size={14} />
                        </Button>
                      </span>
                    </footer>
                  </div>
                )}
              </section>
            </>
          )}
        </>
      )}

      {importando && (
        <ImportarCsvGeral
          cliente={cliente}
          aoFechar={() => setImportando(false)}
          aoImportou={() => {
            void carregarResumo();
            void carregar();
            void cliente.grupos().then((r) => {
              if (r.ok) setGruposDaBase(r.dados.itens.filter((g) => !g.arquivado));
            });
          }}
        />
      )}

      {criando && (
        <NovoContato
          cliente={cliente}
          aoFechar={() => setCriando(false)}
          aoCriar={(p) => {
            setCriando(false);
            void carregarResumo();
            void carregar();
            void carregarEtiquetas();
            setAberto(p.id);
          }}
          aoAbrirExistente={(id) => {
            setCriando(false);
            setAberto(id);
          }}
        />
      )}

      {dossieAberto && (
        <DossieCidadao
          key={dossieAberto}
          cliente={cliente}
          pessoaId={dossieAberto}
          aoFechar={() => {
            setAberto(null);
            if (dossieDoLink) aoFecharDossieDoLink();
          }}
          aoNovoProtocolo={aoNovoProtocolo}
          podeAbrirProtocolo={podeAbrirProtocolo}
          aoAtualizar={() => {
            void carregar();
            void carregarResumo();
            void carregarEtiquetas();
          }}
        />
      )}
    </div>
  );
}

function LinhaDaPessoa({ pessoa: p, aoAbrir }: { pessoa: PessoaCrm; aoAbrir: () => void }) {
  const contatoLinha = [p.contato.telefone, p.contato.email].filter(Boolean).join(" · ");
  const local = [p.bairro, nomeMunicipioRj(p.municipio_ibge)].filter(Boolean).join(" · ");
  return (
    <li
      data-pessoa={p.id}
      className={cn(
        "relative grid grid-cols-1 items-center gap-x-4 gap-y-1.5 border-b border-borda px-4 py-3 last:border-b-0 [@media(any-hover:hover)]:hover:bg-selecao xl:gap-y-0",
        COLUNAS,
      )}
    >
      <div className="min-w-0">
        {/* O botão cobre a linha inteira (::after). */}
        <button
          type="button"
          onClick={aoAbrir}
          className="block w-full min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left text-texto after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-foco"
        >
          <span className="block truncate text-sm font-semibold text-texto">
            {p.cifra_invalida ? <AvisoCifra /> : (p.nome ?? "Sem nome")}
          </span>
          <span className="block truncate text-xs text-texto-fraco tabular-nums">
            {contatoLinha || (p.cifra_invalida ? "Dados indisponíveis com as chaves atuais" : "Sem telefone nem e-mail")}
          </span>
          <span className="sr-only">, abrir o dossiê</span>
        </button>
        {p.etiquetas.length > 0 && (
          <ul aria-label="Etiquetas" className="m-0 mt-1 flex list-none flex-wrap gap-1 p-0">
            {p.etiquetas.slice(0, 3).map((e) => (
              <li key={e.id} className="rounded-pilula border border-borda-cartao bg-trilho px-2 py-px text-[0.6875rem] text-texto">
                {e.nome}
              </li>
            ))}
            {p.etiquetas.length > 3 && <li className="text-[0.6875rem] text-texto-fraco">+{p.etiquetas.length - 3}</li>}
          </ul>
        )}
      </div>
      <div className="min-w-0">
        <span className="block truncate text-sm text-texto">{ROTULO_CATEGORIA[p.categoria]}</span>
        <span className="block truncate text-xs text-texto-fraco">{local || "Local não informado"}</span>
      </div>
      <span className="truncate text-xs text-texto-fraco xl:text-sm" data-coluna="origem">
        <span className="xl:sr-only">Origem: </span>
        {rotuloOrigem(p.origem_principal)}
      </span>
      <span className="flex items-center" data-coluna="situacao">
        <Badge variante={BADGE_SITUACAO[p.situacao]}>{ROTULO_SITUACAO[p.situacao]}</Badge>
      </span>
      <span className="text-sm tabular-nums text-texto" data-coluna="protocolos">
        <span className="text-xs text-texto-fraco xl:sr-only">Protocolos: </span>
        <span className="font-semibold">{p.total_protocolos}</span>
      </span>
      <span className="text-xs text-texto-fraco" data-coluna="ultima">
        {p.ultima_interacao ? tempoRelativo(p.ultima_interacao) : "Sem interação"}
      </span>
    </li>
  );
}
