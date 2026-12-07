import {
  ArrowRight,
  Bell,
  CalendarRange,
  CheckCircle2,
  ChevronRight,
  Columns3,
  Compass,
  Headset,
  ListTodo,
  Lock,
  Plus,
  Radar,
  ShieldCheck,
  Table2,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { Usuario } from "../api";
import { usuarioTemAcessoAtende, type ClienteAtende } from "../atende/api";
import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { BarraSegmentada } from "../components/ui/barra-segmentada";
import { Button, ButtonLink } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { NomeModulo } from "../components/ui/shell";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import type { Area, CardLista, ClienteMesa, Falha, Membro, Prioridade } from "../mesa/api";
import { NovoCard } from "../mesa/NovoCard";
import {
  CLASSE_PRIORIDADE,
  ROTULO_PRIORIDADE,
  ROTULO_STATUS,
  mensagemDeErro,
  prazoRelativo,
  sinalDePrazo,
} from "../mesa/regras";
import type { ClienteNotificacoes } from "../notificacoes/api";
import { hashDoCard } from "../rota";

const LIMITE_WIP = 3;
const MAX_FILA_DESTAQUE = 5;

/** Presets oficiais de física (docs/design/CATALOGO-MOTION.md). */
const MOLA_FADE = { type: "spring" as const, stiffness: 420, damping: 32 };
const STAGGER_SEGUNDOS = 0.045;

const PESO_PRIORIDADE: Record<Prioridade, number> = {
  urgente: 0,
  alta: 1,
  media: 2,
  baixa: 3,
};

interface ModuloEcossistema {
  numero: string;
  base: string;
  descricao: string;
  icone: LucideIcon;
  estado: "ativo" | "proximo" | "em_breve";
  selo: string;
}

const MODULOS_ECOSSISTEMA: readonly ModuloEcossistema[] = [
  {
    numero: "01",
    base: "Flow",
    descricao: "Gestão de demandas, prazos, SLA e colaboração entre áreas do gabinete.",
    icone: Workflow,
    estado: "ativo",
    selo: "Ativo",
  },
  {
    numero: "02",
    base: "Atende",
    descricao: "Atendimento ao cidadão, protocolos, triagem e proteção LGPD.",
    icone: Headset,
    estado: "ativo",
    selo: "Ativo",
  },
  {
    numero: "03",
    base: "Fiscal",
    descricao: "Fiscalização, vistorias em campo e contratos.",
    icone: ShieldCheck,
    estado: "em_breve",
    selo: "Em breve",
  },
  {
    numero: "04",
    base: "Radar",
    descricao: "Acompanhamento legislativo e pautas.",
    icone: Radar,
    estado: "em_breve",
    selo: "Em breve",
  },
  {
    numero: "05",
    base: "Eixo",
    descricao: "Iniciativas e projetos estratégicos do mandato.",
    icone: Compass,
    estado: "em_breve",
    selo: "Em breve",
  },
];

const ATALHOS_FLOW = [
  { rotulo: "Quadro", href: "#/mesa", icone: Columns3 },
  { rotulo: "Tabela", href: "#/tabela", icone: Table2 },
  { rotulo: "Cronograma", href: "#/cronograma", icone: CalendarRange },
  { rotulo: "Minha fila", href: "#/fila", icone: ListTodo },
] as const;

export function saudacaoDoHorario(agora = new Date()): string {
  const hora = agora.getHours();
  if (hora < 12) return "Bom dia";
  if (hora < 18) return "Boa tarde";
  return "Boa noite";
}

export function dataEditorialHoje(agora = new Date()): string {
  const texto = new Intl.DateTimeFormat("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(agora);
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/)[0] || nome;
}

/** Ordena cards da fila por urgência real: atrasados -> atenção/vence hoje -> prioridade -> prazo interno. */
function ordenarPrioritarios(itens: CardLista[], hoje: Date): CardLista[] {
  const pesoSinal = (c: CardLista) => {
    const s = sinalDePrazo(c, hoje);
    if (s?.nivel === "perigo") return 0;
    if (s?.nivel === "atencao" || prazoRelativo(c.prazo_interno, hoje) === "hoje") return 1;
    return 2;
  };
  return [...itens].sort((a, b) => {
    const sa = pesoSinal(a);
    const sb = pesoSinal(b);
    if (sa !== sb) return sa - sb;
    const pa = PESO_PRIORIDADE[a.prioridade];
    const pb = PESO_PRIORIDADE[b.prioridade];
    if (pa !== pb) return pa - pb;
    if (a.prazo_interno && b.prazo_interno) return a.prazo_interno.localeCompare(b.prazo_interno);
    if (a.prazo_interno) return -1;
    if (b.prazo_interno) return 1;
    return b.ultima_atividade_em.localeCompare(a.ultima_atividade_em);
  });
}

export interface HubInicioProps {
  usuario: Usuario;
  cliente: ClienteMesa;
  clienteNotificacoes: ClienteNotificacoes;
  clienteAtende?: ClienteAtende | undefined;
  areas: Area[] | null;
  aoAbrirAvisos: () => void;
  aoAbrirNovoProtocolo?: (() => void) | undefined;
  /** Injeção opcional de relógio para testes determinísticos. */
  agora?: Date;
}

/**
 * Hub Inicial Base30 (`#/inicio`): tela de entrada autenticada da plataforma do gabinete.
 * 100% alimentada pelos endpoints reais já existentes (`/me`, `/mesa/minha-fila`, `/mesa/notificacoes/contagem`).
 * Módulos futuros (`02`–`05`) ficam claramente sinalizados como roadmap, sem métricas inventadas.
 */
export function HubInicio({
  usuario,
  cliente,
  clienteNotificacoes,
  clienteAtende,
  areas,
  aoAbrirAvisos,
  aoAbrirNovoProtocolo,
  agora,
}: HubInicioProps) {
  const reduzido = Boolean(useReducedMotion());
  const { avisar } = useAvisos();
  const dataRef = useMemo(() => agora ?? new Date(), [agora]);
  const temAcessoAtende = useMemo(() => usuarioTemAcessoAtende(usuario), [usuario]);

  const [itensFila, setItensFila] = useState<CardLista[] | null>(null);
  const [cursorFila, setCursorFila] = useState<string | null>(null);
  const [falhaFila, setFalhaFila] = useState<Falha | null>(null);
  const [naoLidas, setNaoLidas] = useState<number | null>(null);
  const [resumoAtende, setResumoAtende] = useState<string | null>(null);
  const [podeCriarProtocolo, setPodeCriarProtocolo] = useState(false);
  const [criando, setCriando] = useState(false);
  const [membrosUnicaArea, setMembrosUnicaArea] = useState<Membro[]>([]);
  const pedido = useRef(0);

  const carregar = useCallback(async () => {
    const meu = ++pedido.current;
    const [rFila, rNotif, rAtende] = await Promise.all([
      cliente.minhaFila(null, null),
      clienteNotificacoes.contagem(),
      temAcessoAtende && clienteAtende ? clienteAtende.listar({ limite: 1 }) : Promise.resolve(null),
    ]);
    if (meu !== pedido.current) return;
    if (rFila.ok) {
      setItensFila(rFila.dados.itens);
      setCursorFila(rFila.dados.proximo_cursor);
      setFalhaFila(null);
    } else {
      setFalhaFila(rFila);
    }
    if (rNotif.ok) {
      setNaoLidas(rNotif.dados.nao_lidas);
    }
    if (rAtende && rAtende.ok) {
      const recebidas = rAtende.dados.por_status.recebida ?? 0;
      const emAnalise = rAtende.dados.por_status.em_analise ?? 0;
      setResumoAtende(`${recebidas} recebidas · ${emAnalise} em análise`);
      setPodeCriarProtocolo(rAtende.dados.pode_escrever);
    }
  }, [cliente, clienteNotificacoes, clienteAtende, temAcessoAtende]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const areasVisiveis = useMemo(() => (areas ?? []).filter((a) => a.ve_cards), [areas]);
  const areasEscrita = useMemo(() => areasVisiveis.filter((a) => a.pode_escrever), [areasVisiveis]);
  const podeCriar = areasEscrita.length > 0;
  const unicaAreaEscrita = areasEscrita.length === 1 ? areasEscrita[0] : undefined;

  useEffect(() => {
    if (!criando || !unicaAreaEscrita) return;
    let vivo = true;
    void cliente.membros(unicaAreaEscrita.id).then((r) => {
      if (vivo) setMembrosUnicaArea(r.ok ? r.dados : []);
    });
    return () => {
      vivo = false;
    };
  }, [criando, unicaAreaEscrita, cliente]);

  const lista = itensFila ?? [];
  const atrasadasOuHoje = useMemo(
    () =>
      lista.filter((c) => {
        const s = sinalDePrazo(c, dataRef);
        return s?.nivel === "perigo" || prazoRelativo(c.prazo_interno, dataRef) === "hoje";
      }).length,
    [lista, dataRef],
  );
  const emAndamento = useMemo(
    () => lista.filter((c) => c.status === "em_andamento" && !(c.convidado && c.responsavel_id !== usuario.id)).length,
    [lista, usuario.id],
  );
  const prioritarios = useMemo(
    () => ordenarPrioritarios(lista, dataRef).slice(0, MAX_FILA_DESTAQUE),
    [lista, dataRef],
  );

  const nomeArea = useCallback(
    (c: CardLista) => (areas ?? []).find((a) => a.id === c.area_id)?.nome ?? c.area_codigo,
    [areas],
  );

  const resumoFlow = useMemo(() => {
    const partes: string[] = [];
    if (areas !== null) {
      partes.push(`${areasVisiveis.length} ${areasVisiveis.length === 1 ? "área" : "áreas"}`);
    }
    if (itensFila !== null) {
      partes.push(`${itensFila.length}${cursorFila ? "+" : ""} na sua fila`);
    }
    return partes.join(" · ");
  }, [areas, areasVisiveis.length, itensFila, cursorFila]);

  const irPara = (hash: string) => {
    window.location.hash = hash;
  };

  return (
    <div className="space-y-6 pb-4">
      {/* Cabeçalho editorial limpo */}
      <header className="flex flex-col gap-4 border-b border-borda pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="etiqueta m-0 text-texto-fraco">
            Plataforma Base30 · Gabinete Gabriel Costenaro
          </p>
          <h1 className="m-0 mt-1.5 font-display text-2xl font-extrabold tracking-tight text-texto sm:text-3xl">
            {saudacaoDoHorario(dataRef)}, {primeiroNome(usuario.nome)}
          </h1>
          <p className="m-0 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-texto-fraco">
            {usuario.handle && (
              <>
                <span className="font-mono text-xs text-texto-fraco">@{usuario.handle}</span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span>{dataEditorialHoje(dataRef)}</span>
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {podeCriar && (
            <Button variante="primaria" onClick={() => setCriando(true)}>
              <Plus aria-hidden="true" focusable="false" size={16} />
              Nova demanda
            </Button>
          )}
          <ButtonLink variante="secundaria" href="#/mesa">
            Abrir Flow30
            <ArrowRight aria-hidden="true" focusable="false" size={15} />
          </ButtonLink>
        </div>
      </header>

      {falhaFila && (
        <Alert
          variante="perigo"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={() => void carregar()}>
              Tentar de novo
            </Button>
          }
        >
          {mensagemDeErro(falhaFila)}
        </Alert>
      )}

      {/* Faixa de Pulso Real (4 KPIs clicáveis, filete superior semântico de 3px) */}
      <section aria-label="Pulso real">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <button
            type="button"
            onClick={() => irPara("#/fila")}
            className="group flex cursor-pointer flex-col justify-between rounded-painel border border-t-[3px] border-borda-cartao border-t-estagio-a-fazer bg-cartao p-3.5 text-left text-texto shadow-cartao transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:shadow-cartao-alta motion-reduce:active:scale-100"
          >
            <span className="etiqueta text-texto-fraco">Na minha fila</span>
            <span className="mt-2 flex items-baseline justify-between gap-2">
              {itensFila === null && !falhaFila ? (
                <Esqueleto className="h-7 w-12" />
              ) : (
                <span className="font-display text-2xl leading-none font-extrabold tabular-nums">
                  {itensFila !== null ? `${itensFila.length}${cursorFila ? "+" : ""}` : "—"}
                </span>
              )}
              <ChevronRight
                aria-hidden="true"
                focusable="false"
                size={15}
                className="text-texto-fraco transicao [@media(any-hover:hover)]:group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
              />
            </span>
          </button>

          <button
            type="button"
            onClick={() => irPara("#/fila")}
            className={cn(
              "group flex cursor-pointer flex-col justify-between rounded-painel border border-t-[3px] border-borda-cartao bg-cartao p-3.5 text-left text-texto shadow-cartao transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:shadow-cartao-alta motion-reduce:active:scale-100",
              atrasadasOuHoje > 0 ? "border-t-perigo" : "border-t-borda-campo",
            )}
          >
            <span className="etiqueta text-texto-fraco">Atrasadas / Hoje</span>
            <span className="mt-2 flex items-baseline justify-between gap-2">
              {itensFila === null && !falhaFila ? (
                <Esqueleto className="h-7 w-12" />
              ) : (
                <span
                  className={cn(
                    "font-display text-2xl leading-none font-extrabold tabular-nums",
                    atrasadasOuHoje > 0 && "text-perigo",
                  )}
                >
                  {itensFila !== null ? atrasadasOuHoje : "—"}
                </span>
              )}
              <ChevronRight
                aria-hidden="true"
                focusable="false"
                size={15}
                className="text-texto-fraco transicao [@media(any-hover:hover)]:group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
              />
            </span>
          </button>

          <button
            type="button"
            onClick={() => irPara("#/mesa")}
            className="group flex cursor-pointer flex-col justify-between rounded-painel border border-t-[3px] border-borda-cartao border-t-estagio-andamento bg-cartao p-3.5 text-left text-texto shadow-cartao transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:shadow-cartao-alta motion-reduce:active:scale-100"
          >
            <span className="etiqueta text-texto-fraco">Em andamento (WIP)</span>
            <span className="mt-2 flex items-end justify-between gap-2">
              {itensFila === null && !falhaFila ? (
                <Esqueleto className="h-7 w-16" />
              ) : (
                <span className="flex flex-col gap-1.5">
                  <span className="font-display text-2xl leading-none font-extrabold tabular-nums">
                    {itensFila !== null ? `${emAndamento}/${LIMITE_WIP}` : "—"}
                  </span>
                  {itensFila !== null && (
                    <>
                      <progress
                        aria-hidden="true"
                        max={LIMITE_WIP}
                        value={Math.min(emAndamento, LIMITE_WIP)}
                        className="sr-only"
                      />
                      <BarraSegmentada
                        valor={Math.min(emAndamento, LIMITE_WIP)}
                        max={LIMITE_WIP}
                        segmentos={LIMITE_WIP}
                        tom={emAndamento >= LIMITE_WIP ? "atencao" : "estagio"}
                        compacta
                        className="w-20"
                      />
                    </>
                  )}
                </span>
              )}
              <ChevronRight
                aria-hidden="true"
                focusable="false"
                size={15}
                className="text-texto-fraco transicao [@media(any-hover:hover)]:group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
              />
            </span>
          </button>

          <button
            type="button"
            onClick={aoAbrirAvisos}
            className={cn(
              "group flex cursor-pointer flex-col justify-between rounded-painel border border-t-[3px] border-borda-cartao bg-cartao p-3.5 text-left text-texto shadow-cartao transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:shadow-cartao-alta motion-reduce:active:scale-100",
              (naoLidas ?? 0) > 0 ? "border-t-acento" : "border-t-borda-campo",
            )}
          >
            <span className="etiqueta flex items-center gap-1.5 text-texto-fraco">
              <Bell aria-hidden="true" focusable="false" size={12} />
              Avisos não lidos
            </span>
            <span className="mt-2 flex items-baseline justify-between gap-2">
              {naoLidas === null ? (
                <Esqueleto className="h-7 w-12" />
              ) : (
                <span className="font-display text-2xl leading-none font-extrabold tabular-nums">
                  {naoLidas > 99 ? "99+" : naoLidas}
                </span>
              )}
              <ChevronRight
                aria-hidden="true"
                focusable="false"
                size={15}
                className="text-texto-fraco transicao [@media(any-hover:hover)]:group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
              />
            </span>
          </button>
        </div>
      </section>

      {/* Grade dos 5 Módulos do Ecossistema (01 a 05) */}
      <section aria-labelledby="hub-modulos-titulo">
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <h2 id="hub-modulos-titulo" className="m-0 font-display text-base font-bold tracking-tight text-texto">
            Módulos do ecossistema
          </h2>
          <span className="font-mono text-xs tabular-nums text-texto-fraco">01 — 05</span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {MODULOS_ECOSSISTEMA.map((m, idx) => {
            const Icone = m.icone;
            const ehFlow = m.base === "Flow";
            const ehAtende = m.base === "Atende";
            const ativo = ehFlow || (ehAtende && temAcessoAtende);
            const selo = ehAtende && !temAcessoAtende ? "Restrito" : m.selo;
            const badgeVariante =
              ativo ? "sucesso" : m.estado === "proximo" ? "destaque" : "neutro";

            return (
              <motion.article
                key={m.numero}
                data-modulo={m.base.toLowerCase()}
                aria-disabled={ativo ? undefined : "true"}
                initial={reduzido ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={
                  reduzido
                    ? { duration: 0.01 }
                    : { ...MOLA_FADE, delay: idx * STAGGER_SEGUNDOS }
                }
                className={cn(
                  "flex flex-col justify-between rounded-painel border p-4",
                  ativo
                    ? "border-borda-cartao bg-cartao shadow-cartao"
                    : "border-borda bg-trilho/60 text-texto-fraco",
                  ehFlow && "md:col-span-2",
                )}
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <span
                        className={cn(
                          "inline-flex size-8 shrink-0 items-center justify-center rounded-campo border",
                          ativo
                            ? "border-borda-cartao bg-trilho text-texto"
                            : "border-borda bg-superficie/70 text-texto-fraco",
                        )}
                      >
                        <Icone aria-hidden="true" focusable="false" size={17} />
                      </span>
                      <div>
                        <span className="block font-mono text-[0.6875rem] font-semibold tabular-nums text-texto-fraco">
                          {m.numero}
                        </span>
                        <h3 className="m-0 font-display text-base leading-tight font-bold text-texto">
                          <NomeModulo base={m.base} tom="texto" ativo={ativo} />
                        </h3>
                      </div>
                    </div>
                    <Badge variante={badgeVariante}>{selo}</Badge>
                  </div>

                  <p className="m-0 mt-2.5 text-sm leading-relaxed text-texto-fraco">
                    {m.descricao}
                  </p>

                  {ehFlow && resumoFlow && (
                    <p className="m-0 mt-2 font-mono text-xs tabular-nums text-texto-fraco">
                      {resumoFlow}
                    </p>
                  )}
                  {ehAtende && temAcessoAtende && resumoAtende && (
                    <p className="m-0 mt-2 font-mono text-xs tabular-nums text-texto-fraco">
                      {resumoAtende}
                    </p>
                  )}
                  {ehAtende && !temAcessoAtende && (
                    <p className="m-0 mt-2 text-xs text-texto-fraco">
                      Acesso restrito à equipe de Atendimento, Chefia e Deputado (LGPD).
                    </p>
                  )}
                </div>

                {ehFlow && (
                  <nav
                    aria-label="Atalhos do Flow30"
                    className="mt-4 flex flex-wrap items-center gap-2 border-t border-borda pt-3"
                  >
                    {ATALHOS_FLOW.map((a) => {
                      const IconeAtalho = a.icone;
                      return (
                        <a
                          key={a.href}
                          href={a.href}
                          className="inline-flex h-8 items-center gap-1.5 rounded-campo border border-borda-cartao bg-superficie px-2.5 text-xs font-semibold text-texto no-underline transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:bg-selecao motion-reduce:active:scale-100"
                        >
                          <IconeAtalho aria-hidden="true" focusable="false" size={14} className="text-texto-fraco" />
                          {a.rotulo}
                        </a>
                      );
                    })}
                  </nav>
                )}

                {ehAtende && temAcessoAtende && (
                  <nav
                    aria-label="Atalhos do Atende30"
                    className="mt-4 flex flex-wrap items-center gap-2 border-t border-borda pt-3"
                  >
                    <a
                      href="#/atende"
                      className="inline-flex h-8 items-center gap-1.5 rounded-campo border border-borda-cartao bg-superficie px-2.5 text-xs font-semibold text-texto no-underline transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:bg-selecao motion-reduce:active:scale-100"
                    >
                      <ListTodo aria-hidden="true" focusable="false" size={14} className="text-texto-fraco" />
                      Fila de triagem
                    </a>
                    {(podeCriarProtocolo || !clienteAtende) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (aoAbrirNovoProtocolo) aoAbrirNovoProtocolo();
                          else window.location.hash = "#/atende";
                        }}
                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-campo border border-borda-cartao bg-superficie px-2.5 text-xs font-semibold text-texto transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:bg-selecao motion-reduce:active:scale-100"
                      >
                        <Plus aria-hidden="true" focusable="false" size={14} className="text-texto-fraco" />
                        Novo protocolo
                      </button>
                    )}
                  </nav>
                )}
              </motion.article>
            );
          })}
        </div>
      </section>

      {/* Bloco "Sua fila agora" (até 5 cards prioritários reais) */}
      <section aria-labelledby="hub-fila-titulo">
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <h2 id="hub-fila-titulo" className="m-0 font-display text-base font-bold tracking-tight text-texto">
            Sua fila agora
          </h2>
          <a href="#/fila" className="text-xs font-semibold text-link underline underline-offset-2">
            Ver toda a fila
          </a>
        </div>

        {itensFila === null && !falhaFila && (
          <Carregando className="overflow-hidden rounded-painel border border-borda-cartao bg-cartao">
            {Array.from({ length: 3 }, (_, i) => (
              <div key={i} className="flex items-center gap-4 border-b border-borda px-4 py-3 last:border-b-0">
                <div className="flex-1">
                  <Esqueleto className="mb-2 h-4 w-2/3" />
                  <Esqueleto className="h-3 w-1/3" />
                </div>
                <Esqueleto className="h-5 w-16" />
              </div>
            ))}
          </Carregando>
        )}

        {itensFila !== null && prioritarios.length === 0 && !falhaFila && (
          <div className="flex flex-col items-start justify-between gap-3 rounded-painel border border-borda-cartao bg-cartao p-5 shadow-cartao sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-campo border border-sucesso/30 bg-sucesso-suave text-sucesso">
                <CheckCircle2 aria-hidden="true" focusable="false" size={18} />
              </span>
              <div>
                <p className="m-0 text-sm font-semibold text-texto">Sua fila está em dia</p>
                <p className="m-0 mt-0.5 text-xs text-texto-fraco">
                  Nenhum card aberto sob sua responsabilidade no momento.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ButtonLink variante="secundaria" tamanho="compacto" href="#/mesa">
                Ir ao Quadro
              </ButtonLink>
              {podeCriar && (
                <Button variante="primaria" tamanho="compacto" onClick={() => setCriando(true)}>
                  <Plus aria-hidden="true" focusable="false" size={14} />
                  Nova demanda
                </Button>
              )}
            </div>
          </div>
        )}

        {itensFila !== null && prioritarios.length > 0 && (
          <ul className="m-0 list-none overflow-hidden rounded-painel border border-borda-cartao bg-cartao p-0 shadow-cartao">
            {prioritarios.map((c) => {
              const sinal = sinalDePrazo(c, dataRef);
              const forte = c.prioridade === "urgente" || c.prioridade === "alta";
              return (
                <li key={c.id} className="border-b border-borda last:border-b-0">
                  <a
                    href={hashDoCard(c.id)}
                    className="group flex items-center justify-between gap-3 px-4 py-3 text-texto no-underline transicao active:scale-[0.995] [@media(any-hover:hover)]:hover:bg-selecao motion-reduce:active:scale-100"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-texto">
                        {c.confidencialidade === "restrito" && (
                          <span className="mr-1 inline-flex align-[-1px] text-texto-fraco" title="Restrito">
                            <Lock aria-hidden="true" focusable="false" size={12} />
                            <span className="sr-only">Restrito. </span>
                          </span>
                        )}
                        {c.titulo}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-texto-fraco">
                        {c.convidado ? (
                          <span
                            data-convidado-area
                            className="inline-flex items-center rounded-campo border border-borda-cartao bg-trilho px-1.5 py-0 font-medium text-texto-fraco"
                          >
                            Convidado · {nomeArea(c)}
                          </span>
                        ) : (
                          <span>{nomeArea(c)}</span>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{ROTULO_STATUS[c.status]}</span>
                      </span>
                    </span>

                    <span className="flex shrink-0 items-center gap-2">
                      {sinal !== null && (
                        <span
                          title={sinal.frase}
                          className={cn(
                            "text-xs tabular-nums",
                            sinal.nivel === "perigo" && "rounded-campo border border-perigo bg-perigo-suave px-1.5 py-0.5 font-medium text-perigo",
                            sinal.nivel === "atencao" && "rounded-campo border border-destaque bg-destaque px-1.5 py-0.5 font-medium text-sobre-destaque",
                            sinal.nivel === null && "text-texto-fraco",
                          )}
                        >
                          <span aria-hidden="true">{sinal.texto}</span>
                          <span className="sr-only">{sinal.frase}</span>
                        </span>
                      )}
                      {forte && (
                        <span
                          className={cn(
                            "etiqueta hidden rounded-campo border px-2 py-0.5 font-medium sm:inline-flex",
                            CLASSE_PRIORIDADE[c.prioridade],
                          )}
                        >
                          {ROTULO_PRIORIDADE[c.prioridade]}
                        </span>
                      )}
                      <ChevronRight
                        aria-hidden="true"
                        focusable="false"
                        size={16}
                        className="text-texto-fraco transicao [@media(any-hover:hover)]:group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
                      />
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {criando && podeCriar && (
        <NovoCard
          cliente={cliente}
          {...(unicaAreaEscrita
            ? { area: unicaAreaEscrita, membros: membrosUnicaArea }
            : { areasDestino: areasEscrita, membros: [] })}
          aoFechar={() => setCriando(false)}
          aoCriar={() => {
            setCriando(false);
            avisar("Card criado", "sucesso");
            void carregar();
          }}
        />
      )}
    </div>
  );
}
