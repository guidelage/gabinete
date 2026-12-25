import {
  ArrowRight,
  Bell,
  CalendarRange,
  CheckCircle2,
  ChevronRight,
  Columns3,
  ContactRound,
  ListTodo,
  Lock,
  Plus,
  Table2,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { Usuario } from "../api";
import { usuarioTemAcessoAtende, usuarioTemAcessoCrm, type ClienteAtende } from "../atende/api";
import { usuarioTemAcessoCockpit } from "../cockpit/api";
import { usuarioTemAcessoFiscal } from "../fiscal/api";
import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { BarraSegmentada } from "../components/ui/barra-segmentada";
import { Button, ButtonLink } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { BLOCO_DO_MODULO, ICONE_DO_MODULO, type BaseDoModulo } from "../components/ui/icones-modulo";
import { AnelDeProgresso, PilulasDaSemana } from "../components/ui/micro-graficos";
import { NomeModulo } from "../components/ui/shell";
import { useAvisos } from "../components/ui/toast";
import { comoChamar } from "../perfil/regras";
import { cn } from "../lib/cn";
import type { Area, CardLista, ClienteMesa, Falha, Membro, Prioridade } from "../mesa/api";
import { NovoCard } from "../mesa/NovoCard";
import { BarraDeConsulta } from "./BarraDeConsulta";
import {
  CLASSE_PRIORIDADE,
  PONTO_PRIORIDADE,
  ROTULO_PRIORIDADE,
  ROTULO_STATUS,
  mensagemDeErro,
  prazoRelativo,
  sinalDePrazo,
} from "../mesa/regras";
import type { ClienteDoSininho } from "../notificacoes/api";
import type { ClienteEquipe } from "../equipe/api";
import type { ClienteRedes } from "../redes/api";
import { hashDoCard } from "../rota";
import { CartaoRedes } from "./CartaoRedes";
import { FaixaDeRotina } from "./FaixaDeRotina";
import { PulsoDaEquipe } from "./PulsoDaEquipe";
import { Dica } from "../components/ui/Dica";

const LIMITE_EM_ANDAMENTO = 3;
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
  base: BaseDoModulo;
  descricao: string;
  estado: "ativo" | "em_breve";
  selo: string;
}

const MODULOS_ECOSSISTEMA: readonly ModuloEcossistema[] = [
  {
    numero: "01",
    base: "Flow",
    descricao: "Gestão de demandas, prazos e colaboração entre as áreas do gabinete.",
    estado: "ativo",
    selo: "Ativo",
  },
  {
    numero: "02",
    base: "Disk",
    descricao: "Atendimento ao cidadão: protocolos, triagem e encaminhamento.",
    estado: "ativo",
    selo: "Ativo",
  },
  {
    numero: "03",
    base: "CRM",
    descricao: "Base unificada de cidadãos e lideranças, com o histórico de todos os protocolos.",
    estado: "ativo",
    selo: "Ativo",
  },
  {
    numero: "04",
    base: "Fiscal",
    descricao: "Fontes públicas, dossiês com evidências e encaminhamentos aos órgãos de controle.",
    estado: "ativo",
    selo: "Ativo",
  },
  {
    numero: "05",
    base: "Cockpit",
    descricao: "Visão executiva do mandato: indicadores, metas, comparativos e snapshots.",
    estado: "ativo",
    selo: "Ativo",
  },
  {
    numero: "06",
    base: "Radar",
    descricao: "Acompanhamento legislativo e pautas.",
    estado: "em_breve",
    selo: "Em breve",
  },
  {
    numero: "07",
    base: "Eixo",
    descricao: "Iniciativas e projetos estratégicos do mandato.",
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

const BASE_ATALHO =
  "inline-flex h-8 items-center gap-1.5 rounded-pilula border border-borda-cartao bg-superficie px-3 text-xs font-semibold text-texto no-underline transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:bg-selecao motion-reduce:active:scale-100";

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

/** Dias entre hoje (local) e uma data "AAAA-MM-DD" (negativo se já passou). */
function diasAte(iso: string, hoje: Date): number {
  const [a, m, d] = iso.slice(0, 10).split("-").map(Number);
  const alvo = Date.UTC(a ?? 0, (m ?? 1) - 1, d ?? 1);
  const base = Date.UTC(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
  return Math.round((alvo - base) / 86_400_000);
}

/** A data que a linha da fila mostra (a mais próxima entre prazo externo, interno e SLA), ou null. */
const dataDoPrazo = (c: CardLista, hoje: Date) => sinalDePrazo(c, hoje)?.data ?? null;

/** Ordena cards da fila por urgência real: atrasados -> atenção/vence hoje -> prioridade -> data mostrada. */
function ordenarPrioritarios(itens: CardLista[], hoje: Date): CardLista[] {
  const pesoSinal = (c: CardLista) => {
    const s = sinalDePrazo(c, hoje);
    if (s?.nivel === "perigo") return 0;
    if (s?.nivel === "atencao" || prazoRelativo(s?.data ?? null, hoje) === "hoje") return 1;
    return 2;
  };
  return [...itens].sort((a, b) => {
    const sa = pesoSinal(a);
    const sb = pesoSinal(b);
    if (sa !== sb) return sa - sb;
    const pa = PESO_PRIORIDADE[a.prioridade];
    const pb = PESO_PRIORIDADE[b.prioridade];
    if (pa !== pb) return pa - pb;
    const da = dataDoPrazo(a, hoje);
    const db = dataDoPrazo(b, hoje);
    if (da && db && da !== db) return da.localeCompare(db);
    if (da && !db) return -1;
    if (db && !da) return 1;
    return b.ultima_atividade_em.localeCompare(a.ultima_atividade_em);
  });
}

export interface HubInicioProps {
  usuario: Usuario;
  cliente: ClienteMesa;
  clienteNotificacoes: ClienteDoSininho;
  clienteAtende?: ClienteAtende | undefined;
  /** Equipe viva e redes (PR #56): sem o cliente, o bloco correspondente não aparece. */
  clienteEquipe?: ClienteEquipe | undefined;
  clienteRedes?: ClienteRedes | undefined;
  areas: Area[] | null;
  aoAbrirAvisos: () => void;
  aoAbrirNovoProtocolo?: (() => void) | undefined;
  /** Abre a janela flutuante do chat interno (atalho do Pulso da equipe). */
  aoAbrirChat?: (() => void) | undefined;
  /** Injeção opcional de relógio para testes determinísticos. */
  agora?: Date;
}

const CARTAO_KPI =
  "group flex cursor-pointer flex-col justify-between gap-3 rounded-painel border border-borda-cartao bg-cartao p-4 text-left text-texto shadow-cartao transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:shadow-cartao-alta motion-reduce:active:scale-100";
const SETA =
  "text-texto-fraco transicao [@media(any-hover:hover)]:group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0";

/**
 * Central do Base30 (`#/inicio`): tela de entrada autenticada, sem sidebar (a navbar em pílulas fica no topo).
 * Bento Grid Fintech: 4 KPIs (o primeiro, em card escuro invertido, é a atenção imediata), a fila prioritária e o
 * ecossistema de módulos. 100% alimentada pelos endpoints reais (`/me`, `/mesa/minha-fila`, contagem de avisos).
 */
export function HubInicio({
  usuario,
  cliente,
  clienteNotificacoes,
  clienteAtende,
  clienteEquipe,
  clienteRedes,
  areas,
  aoAbrirAvisos,
  aoAbrirNovoProtocolo,
  aoAbrirChat,
  agora,
}: HubInicioProps) {
  const reduzido = Boolean(useReducedMotion());
  const { avisar } = useAvisos();
  const dataRef = useMemo(() => agora ?? new Date(), [agora]);
  const temAcessoAtende = useMemo(() => usuarioTemAcessoAtende(usuario), [usuario]);
  const temAcessoCrm = useMemo(() => usuarioTemAcessoCrm(usuario), [usuario]);
  const temAcessoFiscal = useMemo(() => usuarioTemAcessoFiscal(usuario), [usuario]);
  const temAcessoCockpit = useMemo(() => usuarioTemAcessoCockpit(usuario), [usuario]);
  // O Cockpit só existe para Chefia e Deputado: para as demais pessoas ele nem aparece, e a numeração fecha sem buraco.
  const modulos = useMemo(
    () =>
      MODULOS_ECOSSISTEMA.filter((m) => m.base !== "Cockpit" || temAcessoCockpit).map((m, i) => ({ ...m, numero: String(i + 1).padStart(2, "0") })),
    [temAcessoCockpit],
  );

  const [itensFila, setItensFila] = useState<CardLista[] | null>(null);
  const [cursorFila, setCursorFila] = useState<string | null>(null);
  const [falhaFila, setFalhaFila] = useState<Falha | null>(null);
  const [naoLidas, setNaoLidas] = useState<number | null>(null);
  const [resumoDisk, setResumoDisk] = useState<string | null>(null);
  const [podeCriarProtocolo, setPodeCriarProtocolo] = useState(false);
  const [criando, setCriando] = useState(false);
  const [membrosUnicaArea, setMembrosUnicaArea] = useState<Membro[]>([]);
  const pedido = useRef(0);

  const carregar = useCallback(async () => {
    const meu = ++pedido.current;
    const [rFila, rNotif, rDisk] = await Promise.all([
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
    if (rDisk && rDisk.ok) {
      const recebidas = rDisk.dados.por_status.recebida ?? 0;
      const emAnalise = rDisk.dados.por_status.em_analise ?? 0;
      setResumoDisk(`${recebidas} recebidas · ${emAnalise} em análise`);
      setPodeCriarProtocolo(rDisk.dados.pode_escrever);
    }
  }, [cliente, clienteNotificacoes, clienteAtende, temAcessoAtende]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const areasVisiveis = useMemo(() => (areas ?? []).filter((a) => a.ve_cards && a.ativa), [areas]);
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
        return s?.nivel === "perigo" || prazoRelativo(s?.data ?? null, dataRef) === "hoje";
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
  // Prazos dos próximos 7 dias (hoje incluído): a carga da semana, só com o que já está na fila.
  const semana = useMemo(() => {
    const dias = Array.from({ length: 7 }, () => 0);
    for (const c of lista) {
      const data = dataDoPrazo(c, dataRef);
      if (!data || c.status === "concluido" || c.status === "cancelado") continue;
      const d = diasAte(data, dataRef);
      if (d >= 0 && d < 7) dias[d] = (dias[d] ?? 0) + 1;
    }
    return dias;
  }, [lista, dataRef]);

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
  const carregandoFila = itensFila === null && !falhaFila;
  const novoProtocolo = () => {
    if (aoAbrirNovoProtocolo) aoAbrirNovoProtocolo();
    else window.location.hash = "#/disk";
  };

  return (
    <div className="space-y-5 pb-4">
      {/* Cabeçalho editorial limpo */}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="etiqueta m-0 text-texto-fraco">Plataforma Base30 · Gabinete Gabriel Costenaro</p>
          <h1 className="m-0 mt-1.5 font-display text-2xl font-extrabold tracking-tight text-texto sm:text-3xl">
            {saudacaoDoHorario(dataRef)}, {comoChamar(usuario)}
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
          <ButtonLink variante="secundaria" href="#/mesa">
            Abrir Flow30
            <ArrowRight aria-hidden="true" focusable="false" size={15} />
          </ButtonLink>
        </div>
      </header>

      <BarraDeConsulta />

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

      <FaixaDeRotina
        hoje={dataRef}
        prazosHoje={itensFila !== null ? semana[0] ?? 0 : null}
        emAndamento={itensFila !== null ? emAndamento : null}
        avisos={naoLidas}
        semana={semana}
      />

      {/* Topo do Bento: 4 KPIs. O primeiro é o card escuro invertido (atenção imediata). */}
      <section aria-label="Pulso real">
        <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4">
          <button
            type="button"
            onClick={() => irPara("#/fila")}
            data-cartao="invertido"
            className="group flex cursor-pointer flex-col justify-between gap-3 rounded-painel border border-borda-cartao-invertido bg-cartao-invertido p-4 text-left text-sobre-cartao-invertido shadow-cartao-alta transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px motion-reduce:active:scale-100"
          >
            <span className="etiqueta text-sobre-cartao-invertido-fraco">Atrasadas / Hoje</span>
            <span className="flex items-end justify-between gap-2">
              {carregandoFila ? (
                <Esqueleto className="h-9 w-14" />
              ) : (
                <span className="font-display text-4xl leading-none font-extrabold tabular-nums">
                  {itensFila !== null ? atrasadasOuHoje : "—"}
                </span>
              )}
              {itensFila !== null && (
                <AnelDeProgresso
                  invertido
                  proporcao={lista.length > 0 ? atrasadasOuHoje / lista.length : 0}
                  rotulo={`${atrasadasOuHoje} de ${lista.length} cards pedem atenção hoje`}
                />
              )}
            </span>
            <span className="text-xs text-sobre-cartao-invertido-fraco">Pede atenção imediata</span>
          </button>

          <button type="button" onClick={() => irPara("#/fila")} className={CARTAO_KPI}>
            <span className="etiqueta text-texto-fraco">Na minha fila</span>
            <span className="flex items-end justify-between gap-2">
              {carregandoFila ? (
                <Esqueleto className="h-9 w-14" />
              ) : (
                <span className="font-display text-4xl leading-none font-extrabold tabular-nums">
                  {itensFila !== null ? `${itensFila.length}${cursorFila ? "+" : ""}` : "—"}
                </span>
              )}
              {itensFila !== null && <PilulasDaSemana valores={semana} rotulo="Prazos nos próximos 7 dias" />}
            </span>
            <span className="flex items-center justify-between text-xs text-texto-fraco">
              Prazos dos próximos 7 dias
              <ChevronRight aria-hidden="true" focusable="false" size={15} className={SETA} />
            </span>
          </button>

          <button type="button" onClick={() => irPara("#/mesa")} className={CARTAO_KPI}>
            <span className="etiqueta text-texto-fraco">Em andamento</span>
            <span className="flex items-end justify-between gap-2">
              {carregandoFila ? (
                <Esqueleto className="h-9 w-16" />
              ) : (
                <span className="font-display text-4xl leading-none font-extrabold tabular-nums">
                  {itensFila !== null ? `${emAndamento}/${LIMITE_EM_ANDAMENTO}` : "—"}
                </span>
              )}
            </span>
            {itensFila !== null && (
              <>
                <progress
                  aria-hidden="true"
                  max={LIMITE_EM_ANDAMENTO}
                  value={Math.min(emAndamento, LIMITE_EM_ANDAMENTO)}
                  className="sr-only"
                />
                <BarraSegmentada
                  valor={Math.min(emAndamento, LIMITE_EM_ANDAMENTO)}
                  max={LIMITE_EM_ANDAMENTO}
                  segmentos={LIMITE_EM_ANDAMENTO}
                  tom={emAndamento >= LIMITE_EM_ANDAMENTO ? "atencao" : "estagio"}
                  compacta
                  className="w-24"
                />
              </>
            )}
          </button>

          <button type="button" onClick={aoAbrirAvisos} className={CARTAO_KPI}>
            <span className="etiqueta flex items-center gap-1.5 text-texto-fraco">
              <Bell aria-hidden="true" focusable="false" size={12} />
              Avisos não lidos
            </span>
            <span className="flex items-end justify-between gap-2">
              {naoLidas === null ? (
                <Esqueleto className="h-9 w-14" />
              ) : (
                <span className="font-display text-4xl leading-none font-extrabold tabular-nums">
                  {naoLidas > 99 ? "99+" : naoLidas}
                </span>
              )}
              <ChevronRight aria-hidden="true" focusable="false" size={15} className={SETA} />
            </span>
            <span className="text-xs text-texto-fraco">Abre o sininho</span>
          </button>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.7fr_1fr]">
        {/* Esquerda: Fila prioritária agora e Pulso da equipe */}
        <div className="flex min-w-0 flex-col gap-5">
        <section
          aria-labelledby="hub-fila-titulo"
          className="min-w-0 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id="hub-fila-titulo" className="m-0 font-display text-base font-bold tracking-tight text-texto">
              Fila prioritária agora
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {podeCriar && (
                <Button variante="primaria" tamanho="compacto" onClick={() => setCriando(true)}>
                  <Plus aria-hidden="true" focusable="false" size={14} />
                  Nova demanda
                </Button>
              )}
              {temAcessoAtende && (podeCriarProtocolo || !clienteAtende) && (
                <Button variante="secundaria" tamanho="compacto" onClick={novoProtocolo}>
                  <Plus aria-hidden="true" focusable="false" size={14} />
                  Novo protocolo
                </Button>
              )}
              <a href="#/fila" className="text-xs font-semibold text-link underline underline-offset-2">
                Ver toda a fila
              </a>
            </div>
          </div>

          {carregandoFila && (
            <Carregando className="overflow-hidden rounded-campo border border-borda-cartao">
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
            <div className="flex flex-col items-start justify-between gap-3 rounded-campo bg-trilho p-4 sm:flex-row sm:items-center">
              <div className="flex items-start gap-3">
                <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-pilula border border-sucesso/30 bg-sucesso-suave text-sucesso">
                  <CheckCircle2 aria-hidden="true" focusable="false" size={18} />
                </span>
                <div>
                  <p className="m-0 text-sm font-semibold text-texto">Sua fila está em dia</p>
                  <p className="m-0 mt-0.5 text-xs text-texto-fraco">
                    Nenhum card aberto sob sua responsabilidade no momento.
                  </p>
                </div>
              </div>
              <ButtonLink variante="secundaria" tamanho="compacto" href="#/mesa">
                Ir ao Quadro
              </ButtonLink>
            </div>
          )}

          {itensFila !== null && prioritarios.length > 0 && (
            <ul className="m-0 list-none p-0">
              {prioritarios.map((c) => {
                const sinal = sinalDePrazo(c, dataRef);
                const relativo = sinal?.data && sinal.nivel !== null ? prazoRelativo(sinal.data, dataRef) : "";
                return (
                  <li key={c.id} className="border-b border-borda last:border-b-0">
                    <a
                      href={hashDoCard(c.id)}
                      className="group flex items-center justify-between gap-3 rounded-campo px-2 py-3 text-texto no-underline transicao active:scale-[0.995] [@media(any-hover:hover)]:hover:bg-selecao motion-reduce:active:scale-100"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-texto">
                          {c.confidencialidade === "restrito" && (
                            <Dica content="Restrito">
                              <span className="mr-1 inline-flex align-[-1px] text-texto-fraco">
                                <Lock aria-hidden="true" focusable="false" size={12} />
                                <span className="sr-only">Restrito. </span>
                              </span>
                            </Dica>
                          )}
                          {c.titulo}
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-texto-fraco">
                          {c.convidado ? (
                            <span
                              data-convidado-area
                              className="inline-flex items-center rounded-pilula border border-borda-cartao bg-trilho px-2 py-0 font-medium text-texto-fraco"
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
                          <Dica content={sinal.frase}>
                            <span
                              className={cn(
                                "text-xs tabular-nums",
                                sinal.nivel === "perigo" &&
                                  "rounded-pilula border border-perigo bg-perigo-suave px-2 py-0.5 font-medium text-perigo",
                                sinal.nivel === "atencao" &&
                                  "rounded-pilula border border-destaque bg-destaque px-2 py-0.5 font-medium text-sobre-destaque",
                                sinal.nivel === null && "text-texto-fraco",
                              )}
                            >
                              <span aria-hidden="true">{relativo ? `${sinal.origem === "externo" ? "Prazo legal" : "Prazo"} ${relativo}` : sinal.texto}</span>
                              <span className="sr-only">{sinal.frase}</span>
                            </span>
                          </Dica>
                        )}
                        <span
                          className={cn(
                            "etiqueta inline-flex items-center gap-1.5 rounded-pilula border px-2 py-0.5 font-medium max-sm:hidden",
                            CLASSE_PRIORIDADE[c.prioridade],
                          )}
                        >
                          <span aria-hidden="true" className={cn("size-1.5 rounded-full", PONTO_PRIORIDADE[c.prioridade])} />
                          {ROTULO_PRIORIDADE[c.prioridade]}
                        </span>
                        <ChevronRight aria-hidden="true" focusable="false" size={16} className={SETA} />
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {clienteEquipe && <PulsoDaEquipe cliente={clienteEquipe} agora={dataRef} aoAbrirChat={aoAbrirChat} />}
        </div>

        {/* Direita: Redes do mandato e Ecossistema Base30 */}
        <div className="flex min-w-0 flex-col gap-5">
        {clienteRedes && <CartaoRedes cliente={clienteRedes} />}
        <section aria-labelledby="hub-modulos-titulo" className="min-w-0">
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h2 id="hub-modulos-titulo" className="m-0 font-display text-base font-bold tracking-tight text-texto">
              Ecossistema Base30
            </h2>
            <span className="font-mono text-xs tabular-nums text-texto-fraco">{`01 — ${String(modulos.length).padStart(2, "0")}`}</span>
          </div>

          <div className="flex flex-col gap-3">
            {modulos.map((m, idx) => {
              const Icone = ICONE_DO_MODULO[m.base];
              const ehFlow = m.base === "Flow";
              const ehDisk = m.base === "Disk";
              const ehCrm = m.base === "CRM";
              const ehFiscal = m.base === "Fiscal";
              const ehCockpit = m.base === "Cockpit";
              const ativo = ehFlow || (ehDisk && temAcessoAtende) || (ehCrm && temAcessoCrm) || (ehFiscal && temAcessoFiscal) || ehCockpit;
              const selo = (ehDisk && !temAcessoAtende) || (ehCrm && !temAcessoCrm) || (ehFiscal && !temAcessoFiscal) ? "Restrito" : m.selo;
              const badgeVariante = ativo ? "sucesso" : "neutro";

              return (
                <motion.article
                  key={m.numero}
                  data-modulo={m.base.toLowerCase()}
                  aria-disabled={ativo ? undefined : "true"}
                  initial={reduzido ? false : { opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={reduzido ? { duration: 0.01 } : { ...MOLA_FADE, delay: idx * STAGGER_SEGUNDOS }}
                  className={cn(
                    "flex flex-col justify-between rounded-painel border p-4",
                    ativo ? "border-borda-cartao bg-cartao shadow-cartao" : "border-borda bg-trilho/60 text-texto-fraco",
                  )}
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <span
                          data-icone-modulo={m.base}
                          className={cn(
                            "inline-flex size-8 shrink-0 items-center justify-center rounded-campo border",
                            BLOCO_DO_MODULO[m.base] ?? "border-borda bg-superficie/70 text-texto-fraco",
                          )}
                        >
                          <Icone aria-hidden="true" focusable="false" size={17} />
                        </span>
                        <div>
                          <span className="block font-mono text-[0.6875rem] font-semibold tabular-nums text-texto-fraco">
                            {m.numero}
                          </span>
                          <h3 className="m-0 font-display text-base leading-tight font-bold text-texto">
                            <NomeModulo base={m.base} tom="texto" ativo={ativo} sufixo={!ehCockpit} />
                          </h3>
                        </div>
                      </div>
                      <Badge variante={badgeVariante}>{selo}</Badge>
                    </div>

                    <p className="m-0 mt-2.5 text-sm leading-relaxed text-texto-fraco">{m.descricao}</p>

                    {ehFlow && resumoFlow && (
                      <p className="m-0 mt-2 font-mono text-xs tabular-nums text-texto-fraco">{resumoFlow}</p>
                    )}
                    {ehDisk && temAcessoAtende && resumoDisk && (
                      <p className="m-0 mt-2 font-mono text-xs tabular-nums text-texto-fraco">{resumoDisk}</p>
                    )}
                    {ehCrm && !temAcessoCrm && (
                      <p className="m-0 mt-2 text-xs text-texto-fraco">
                        Acesso restrito à equipe de Mobilização, Articulação Política, Chefia e Deputado.
                      </p>
                    )}
                    {ehFiscal && !temAcessoFiscal && (
                      <p className="m-0 mt-2 text-xs text-texto-fraco">Acesso restrito à equipe de Fiscalização, Chefia e Deputado.</p>
                    )}
                    {ehDisk && !temAcessoAtende && (
                      <p className="m-0 mt-2 text-xs text-texto-fraco">
                        Acesso restrito à equipe de Mobilização, Chefia e Deputado.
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
                          <a key={a.href} href={a.href} className={BASE_ATALHO}>
                            <IconeAtalho aria-hidden="true" focusable="false" size={14} className="text-texto-fraco" />
                            {a.rotulo}
                          </a>
                        );
                      })}
                    </nav>
                  )}

                  {ehCrm && temAcessoCrm && (
                    <nav
                      aria-label="Atalhos do CRM30"
                      className="mt-4 flex flex-wrap items-center gap-2 border-t border-borda pt-3"
                    >
                      <a href="#/crm" className={BASE_ATALHO}>
                        <ContactRound aria-hidden="true" focusable="false" size={14} className="text-texto-fraco" />
                        Base de cidadãos
                      </a>
                    </nav>
                  )}

                  {ehFiscal && temAcessoFiscal && (
                    <nav
                      aria-label="Atalhos do Fiscal30"
                      className="mt-4 flex flex-wrap items-center gap-2 border-t border-borda pt-3"
                    >
                      <a href="#/fiscal" className={BASE_ATALHO}>
                        <ICONE_DO_MODULO.Fiscal aria-hidden="true" focusable="false" size={14} className="text-texto-fraco" />
                        Dossiês e fontes públicas
                      </a>
                    </nav>
                  )}

                  {ehCockpit && (
                    <nav
                      aria-label="Atalhos do Cockpit"
                      className="mt-4 flex flex-wrap items-center gap-2 border-t border-borda pt-3"
                    >
                      <a href="#/cockpit" className={BASE_ATALHO}>
                        <ICONE_DO_MODULO.Cockpit aria-hidden="true" focusable="false" size={14} className="text-texto-fraco" />
                        Abrir o Cockpit
                      </a>
                    </nav>
                  )}

                  {ehDisk && temAcessoAtende && (
                    <nav
                      aria-label="Atalhos do Disk30"
                      className="mt-4 flex flex-wrap items-center gap-2 border-t border-borda pt-3"
                    >
                      <a href="#/disk" className={BASE_ATALHO}>
                        <ListTodo aria-hidden="true" focusable="false" size={14} className="text-texto-fraco" />
                        Fila de triagem
                      </a>
                      {(podeCriarProtocolo || !clienteAtende) && (
                        <button type="button" onClick={novoProtocolo} className={cn(BASE_ATALHO, "cursor-pointer")}>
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
        </div>
      </div>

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
