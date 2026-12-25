import {
  DndContext,
  DragOverlay,
  PointerSensor,
  defaultDropAnimationSideEffects,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type DropAnimation,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { CalendarRange, ChevronsLeft, ChevronsRight, Columns3, Download, Plus, Search, Table2 } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

import { Alert } from "../components/ui/alert";
import { Button, ButtonLink } from "../components/ui/button";
import { useRegistrarComandos, useTrecho, type Comando } from "../components/ui/comandos";
import { Combobox } from "../components/ui/combobox";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import { urlExportarMesa } from "../lib/exportar";
import { comTransicao } from "../lib/transicao";
import type { Area, CardLista, ClienteMesa, Etiqueta, Falha, FiltrosQuadro, Membro, Resumo, Status } from "./api";
import { STATUS, TODAS_AS_AREAS, contarFiltros } from "./api";
import { DetalheCard } from "./DetalheCard";
import { FiltrosMesa } from "./FiltrosMesa";
import { GerirEtiquetas } from "./GerirEtiquetas";
import { ItemCard } from "./ItemCard";
import { NovoCard } from "./NovoCard";
import { CabecalhoFlow } from "./CabecalhoFlow";
import { Cronograma } from "./Cronograma";
import { KpisArea, type KpiId } from "./KpisArea";
import { MenuMover } from "./MenuMover";
import { Tabela } from "./Tabela";
import { COLUNAS, ROTULO_STATUS, TRANSICOES, concluivel, ehDevolucao, mensagemDeErro, type Coluna } from "./regras";
import { RotulosDeArea } from "./rotulo-area";

const POR_PAGINA = 20;
/** Espera depois da última tecla na busca antes de perguntar ao servidor. */
export const ESPERA_BUSCA_MS = 300;
/** Molas amortecidas (ADR 0014 + Regra da Dopamina): overlay sólido no cursor e pouso suave. */
const MOLA_OVERLAY = { type: "spring" as const, stiffness: 460, damping: 30, mass: 0.65 };
const ANIMACAO_POUSO_OVERLAY: DropAnimation = {
  duration: 200,
  easing: "cubic-bezier(0.22, 1, 0.36, 1)",
  sideEffects: defaultDropAnimationSideEffects({
    styles: { active: { opacity: "0.45" } },
  }),
};

const IDS_COLUNAS = new Set<string>(COLUNAS.map((c) => c.id));

/** Onde uma tecla solta é texto ou escolha numa lista: ali os atalhos de uma tecla não valem. */
const ONDE_SE_DIGITA =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='combobox'], [role='listbox'], [role='menu']";

/**
 * Detecção de colisão precisa para Kanban com colunas vazias e preenchidas:
 * usa `pointerWithin` para nunca dar falso drop fora da coluna; quando o ponteiro está sobre um card DENTRO de uma
 * coluna, prioriza o card (para acertar exatamente o índice de inserção); na área vazia da coluna, devolve a coluna.
 */
const detectarColisaoKanban: CollisionDetection = (args) => {
  const dentro = pointerWithin(args);
  if (dentro.length <= 1) return dentro;
  const cards = dentro.filter((c) => !IDS_COLUNAS.has(String(c.id)));
  return cards.length > 0 ? cards : dentro;
};

/** Wrapper droppable de coluna do Kanban (@dnd-kit/core): conecta a área de pouso ao DndContext. */
function ColunaDroppable({
  id,
  ariaLabelledby,
  ariaBusy,
  className,
  children,
}: {
  id: string;
  ariaLabelledby: string;
  ariaBusy: boolean;
  className: string;
  children: ReactNode;
}) {
  const { setNodeRef } = useDroppable({ id, data: { tipo: "coluna", colunaId: id } });
  return (
    <section ref={setNodeRef} id={`coluna-${id}`} aria-labelledby={ariaLabelledby} aria-busy={ariaBusy} className={className}>
      {children}
    </section>
  );
}

/** Item ordenável da coluna (@dnd-kit/sortable): os vizinhos abrem espaço em tempo real acompanhando o ponteiro. */
function CardSortable({
  card,
  colunaId,
  mostrarStatus,
  aoAbrir,
  arrastavel,
  recemMovido,
  movimentoReduzido,
  aoPedirMover,
  descritoPor,
  ancoraRef,
  children,
}: {
  card: CardLista;
  colunaId: string;
  mostrarStatus: boolean;
  aoAbrir: (card: CardLista) => void;
  arrastavel: boolean;
  recemMovido: boolean;
  movimentoReduzido: boolean;
  aoPedirMover?: ((card: CardLista) => void) | undefined;
  descritoPor?: string | undefined;
  ancoraRef?: RefObject<HTMLLIElement | null> | undefined;
  children?: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: card.id,
    data: { tipo: "card", card, colunaId },
    disabled: !arrastavel,
  });

  const unirRef = useCallback(
    (no: HTMLLIElement | null) => {
      setNodeRef(no);
      if (ancoraRef) ancoraRef.current = no;
    },
    [setNodeRef, ancoraRef],
  );

  const estilo = movimentoReduzido
    ? undefined
    : {
        transform: CSS.Transform.toString(transform),
        transition: transition ?? "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
      };

  return (
    <li ref={unirRef} {...(estilo ? { style: estilo } : {})} className="relative">
      <ItemCard
        card={card}
        mostrarStatus={mostrarStatus}
        aoAbrir={aoAbrir}
        arrastavel={arrastavel}
        arrastando={isDragging}
        recemMovido={recemMovido}
        dragProps={arrastavel ? { ...attributes, ...listeners } : undefined}
        aoPedirMover={aoPedirMover}
        descritoPor={descritoPor}
      />
      {children}
    </li>
  );
}

interface EstadoStatus {
  itens: CardLista[];
  cursor: string | null;
  carregando: boolean;
  falha: Falha | null;
}

function vazio(): Record<Status, EstadoStatus> {
  const inicial = (): EstadoStatus => ({ itens: [], cursor: null, carregando: true, falha: null });
  return {
    backlog: inicial(),
    a_fazer: inicial(),
    em_andamento: inicial(),
    aguardando_terceiro: inicial(),
    em_revisao: inicial(),
    concluido: inicial(),
    cancelado: inicial(),
  };
}

export type Modo = "quadro" | "tabela" | "cronograma";
const MODOS: { valor: Modo; rotulo: string; Icone: typeof Columns3 }[] = [
  { valor: "quadro", rotulo: "Quadro", Icone: Columns3 },
  { valor: "tabela", rotulo: "Tabela", Icone: Table2 },
  { valor: "cronograma", rotulo: "Cronograma", Icone: CalendarRange },
];
/** Os filtros do painel "Filtrar" (a busca fica na barra). Só em memória: nunca na URL nem no navegador. */
const SEM_FILTROS: FiltrosQuadro = { prioridades: [], responsavel: null, etiquetas: [], prazos: [] };

/** Card novo só nasce em Backlog ou A fazer: o "+ Adicionar card" aparece só nessas colunas. */
const NASCE_EM: Partial<Record<string, "backlog" | "a_fazer">> = { backlog: "backlog", a_fazer: "a_fazer" };

interface QuadroProps {
  cliente: ClienteMesa;
  usuarioId: string;
  /** Visão atual quando quem monta a tela a controla (o menu lateral e a paleta também trocam). Sem isso, a tela guarda a sua. */
  modo?: Modo;
  aoMudarModo?: (modo: Modo) => void;
  /**
   * Áreas e área atual quando quem monta a tela as controla (o menu lateral lista as áreas e troca de área). Sem isso,
   * a tela carrega as áreas e guarda a escolha, e o seletor de área aparece na barra (nos testes e fora do shell).
   */
  areas?: Area[];
  areaId?: string;
  aoMudarArea?: (id: string) => void;
  /**
   * Chefia e deputado (o `/me` diz): ganham a visão "Todas as áreas" (`areaId === "todas"`) no seletor de área, no Quadro,
   * na Tabela e no Cronograma. O servidor confere o papel de novo (403 para qualquer outro).
   */
  podeVerTodas?: boolean;
  /** Gestão de etiquetas aberta de fora (item do menu lateral). Sem isso, abre pelo painel "Filtrar". */
  gerindo?: boolean;
  aoMudarGerindo?: (aberto: boolean) => void;
  /** O nome de quem está logado: o destaque das @menções também o reconhece (a lista de @ não traz a própria pessoa). */
  usuarioNome?: string | undefined;
  usuarioHandle?: string | undefined;
  /**
   * Um card pedido pelo endereço (`#/mesa/card/<id>`, das notificações): abre por cima do quadro, em qualquer área, com
   * qualquer filtro e em qualquer página, também encerrado. Se a pessoa não o vê (ou ele não existe), um aviso único.
   */
  cardDoLink?: string | null | undefined;
  /** O card do endereço foi fechado (ou não abriu): quem controla o endereço volta para `#/mesa`. */
  aoFecharCardDoLink?: (() => void) | undefined;
  /**
   * A busca e os filtros que valiam quando a pessoa saiu desta tela (ex.: foi a Minha fila): voltam como estavam.
   * Só em memória, guardados por quem monta a tela; nunca na URL nem no navegador.
   */
  filtrosSalvos?: { busca: string; painel: FiltrosQuadro } | undefined;
  aoMudarFiltros?: ((f: { busca: string; painel: FiltrosQuadro }) => void) | undefined;
  /** "+ Nova demanda" do menu lateral: abre o "Novo card" assim que o Quadro puder criar, e avisa que consumiu o pedido. */
  abrirNovoNaCarga?: boolean | undefined;
  aoConsumirAbrirNovo?: (() => void) | undefined;
}

interface Abertura {
  id: string;
  /** Veio de soltar o card numa coluna: o detalhe abre já seguindo esse movimento (motivo, WIP, cancelar). */
  intencao?: Status;
}

/**
 * Visão "Por área": barra compacta (área, busca, "Filtrar", alternador Quadro | Tabela, novo card). No quadro, 6
 * colunas com o total real (resumo da área, sob a RLS, com os mesmos filtros) e "Carregar mais" pelo cursor; os cartões
 * movem por arrastar e soltar nativo (HTML5, só classes) quando a pessoa pode movê-los, e o teclado continua com os
 * botões do detalhe. Na tabela, a mesma área e os mesmos filtros. Os filtros ficam só em memória, compartilhados entre
 * as duas visões: nunca na URL (a busca pode ter nome de cidadão, ASVS 14.2.1) nem no armazenamento do navegador.
 */
export function Quadro({
  cliente,
  usuarioId,
  modo: modoDeFora,
  aoMudarModo,
  areas: areasDeFora,
  areaId: areaIdDeFora,
  aoMudarArea,
  podeVerTodas = false,
  gerindo: gerindoDeFora,
  aoMudarGerindo,
  usuarioNome,
  usuarioHandle,
  cardDoLink,
  aoFecharCardDoLink,
  filtrosSalvos,
  aoMudarFiltros,
  abrirNovoNaCarga = false,
  aoConsumirAbrirNovo,
}: QuadroProps) {
  const { avisar } = useAvisos();
  const [areasInternas, setAreas] = useState<Area[] | null>(null);
  const [falhaAreas, setFalhaAreas] = useState<Falha | null>(null);
  const [areaIdInterno, setAreaId] = useState<string>("");
  const areas = areasDeFora ?? areasInternas;
  const areaId = areaIdDeFora ?? areaIdInterno;
  const menuControla = areasDeFora !== undefined;
  const todas = areaId === TODAS_AS_AREAS && podeVerTodas;
  const [membros, setMembros] = useState<Membro[]>([]);
  const [porStatus, setPorStatus] = useState<Record<Status, EstadoStatus>>(vazio);
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [aberto, setAberto] = useState<Abertura | null>(null);
  const [criando, setCriando] = useState<"backlog" | "a_fazer" | null>(null);
  const [busca, setBusca] = useState(filtrosSalvos?.busca ?? "");
  const [buscaAplicada, setBuscaAplicada] = useState(filtrosSalvos?.busca ?? "");
  const [painel, setPainel] = useState<FiltrosQuadro>(filtrosSalvos?.painel ?? SEM_FILTROS);
  const [modoInterno, setModoInterno] = useState<Modo>("quadro");
  const modo = modoDeFora ?? modoInterno;
  const [etiquetas, setEtiquetas] = useState<Etiqueta[]>([]);
  const [versaoEtiquetas, setVersaoEtiquetas] = useState(0);
  const [gerindoInterno, setGerindoInterno] = useState(false);
  const gerindo = gerindoDeFora ?? gerindoInterno;
  const setGerindo = aoMudarGerindo ?? setGerindoInterno;
  const [recarga, setRecarga] = useState(0);
  const [arrastando, setArrastando] = useState<CardLista | null>(null);
  const [alvo, setAlvo] = useState<string | null>(null);
  const [recemMovido, setRecemMovido] = useState<string | null>(null);
  const [colunaPousou, setColunaPousou] = useState<string | null>(null);
  const movimentoReduzido = Boolean(useReducedMotion());
  const [encerrar, setEncerrar] = useState<CardLista | null>(null);
  const [anuncio, setAnuncio] = useState("");
  // Colunas recolhidas em trilho de 3rem: Encerrados por padrão. Só em memória.
  const [recolhidas, setRecolhidas] = useState<ReadonlySet<string>>(() => new Set(["encerrado"]));
  const [colunaVisivel, setColunaVisivel] = useState(0);
  const [moverDe, setMoverDe] = useState<string | null>(null);
  /** A área cujo resumo já respondeu: só então os KPIs dela saem, sem competir com o desenho das colunas. */
  const [prontaDe, setProntaDe] = useState("");
  /** Cards com um movimento em voo: trava por card (dois cards diferentes movem ao mesmo tempo). */
  const movendo = useRef<Set<string>>(new Set());
  const rolagemRef = useRef<HTMLDivElement>(null);
  const ancoraMenu = useRef<HTMLLIElement | null>(null);
  const timerPouso = useRef<number | null>(null);
  /** Snapshot do estado antes de iniciar um arrasto: permite preview posicional ao vivo e rollback limpo. */
  const snapshotArrasto = useRef<{
    card: CardLista;
    porStatus: Record<Status, EstadoStatus>;
    resumo: Resumo | null;
    indiceOriginal: number;
  } | null>(null);
  const porStatusRef = useRef(porStatus);
  porStatusRef.current = porStatus;
  // PointerSensor com 6px de distância: cliques simples abrem o card normalmente; arrasto físico começa suave a 60fps.
  const sensoresDnd = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const aoMudarFiltrosRef = useRef(aoMudarFiltros);
  aoMudarFiltrosRef.current = aoMudarFiltros;
  const doLink = useRef({ areaId, areas, fecharLink: aoFecharCardDoLink });
  doLink.current = { areaId, areas, fecharLink: aoFecharCardDoLink };

  // O card do endereço: pede o card direto (não depende de filtro, página nem área carregada), vai para a área dele se a
  // pessoa a vê e abre o detalhe. Inexistente e sem acesso respondem igual, e a tela também (um aviso, sem dizer qual).
  useEffect(() => {
    if (!cardDoLink) return;
    let vivo = true;
    void cliente.card(cardDoLink).then((r) => {
      if (!vivo) return;
      if (!r.ok) {
        avisar(mensagemDeErro(r), "erro");
        doLink.current.fecharLink?.();
        return;
      }
      const { areaId: atual, areas: lista } = doLink.current;
      if (atual !== TODAS_AS_AREAS && r.dados.area_id !== atual && (lista ?? []).some((a) => a.id === r.dados.area_id && a.ve_cards && a.ativa)) {
        (aoMudarArea ?? setAreaId)(r.dados.area_id);
      }
      setAberto({ id: r.dados.id });
    });
    return () => {
      vivo = false;
    };
    // O link é o único gatilho: área e lista de áreas entram pelo ref (trocar de área não pode reabrir o card).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardDoLink, cliente]);

  useEffect(() => {
    if (areasDeFora) return; // o menu lateral já carregou as áreas
    void cliente.areas().then((r) => {
      if (!r.ok) {
        setFalhaAreas(r);
        return;
      }
      setAreas(r.dados);
      // Abre na área da pessoa; sem área (ex.: deputado), na primeira que ela vê.
      const primeira = r.dados.find((a) => a.ativa && a.ve_cards && a.membro) ?? r.dados.find((a) => a.ativa && a.ve_cards);
      if (primeira) setAreaId(primeira.id);
    });
  }, [cliente, areasDeFora]);

  // A busca só vai ao servidor depois que a pessoa para de digitar.
  useEffect(() => {
    const t = window.setTimeout(() => setBuscaAplicada(busca), ESPERA_BUSCA_MS);
    return () => window.clearTimeout(t);
  }, [busca]);

  // Quem monta a tela guarda a busca e os filtros em memória, para voltarem depois de uma visita à Minha fila.
  useEffect(() => {
    aoMudarFiltrosRef.current?.({ busca, painel });
  }, [busca, painel]);

  const filtros = useMemo<FiltrosQuadro>(() => ({ ...painel, busca: buscaAplicada }), [painel, buscaAplicada]);
  const filtrando = Boolean(buscaAplicada.trim()) || contarFiltros(painel) > 0;

  /** Troca de área (aqui, ou no menu lateral): etiqueta e pessoa da área anterior não valem na nova (o resto dos filtros continua). */
  const [areaDosFiltros, setAreaDosFiltros] = useState(areaId);
  if (areaDosFiltros !== areaId) {
    // Ajuste durante o desenho (padrão do React para estado derivado): evita um pedido com a etiqueta da área antiga.
    setAreaDosFiltros(areaId);
    setPainel((f) => ({
      ...f,
      etiquetas: [],
      responsavel: f.responsavel === "meus" || f.responsavel === "sem_responsavel" ? f.responsavel : null,
    }));
  }
  function trocarArea(id: string) {
    (aoMudarArea ?? setAreaId)(id);
  }

  function limparTudo() {
    setBusca("");
    setBuscaAplicada("");
    setPainel(SEM_FILTROS);
  }

  /** Alterna Quadro | Tabela | Cronograma com a View Transition (quando há) e sem perder os filtros (ficam aqui, na memória). */
  function mudarModo(novo: Modo) {
    if (novo === modo) return;
    comTransicao(() => (aoMudarModo ?? setModoInterno)(novo));
  }

  // `visiveis` resolve nome e permissões de qualquer card; `ativas` é o que se escolhe (seletores e card novo).
  const visiveis = (areas ?? []).filter((a) => a.ve_cards);
  const ativas = visiveis.filter((a) => a.ativa);
  const area = todas ? undefined : visiveis.find((a) => a.id === areaId);
  useTrecho(todas ? "Todas as áreas" : area?.nome);
  /** A área do card: na visão de uma área é a dela; em "Todas as áreas", a do próprio card (quem pode o quê vem do banco, por área). */
  const areaDoCard = (card: CardLista): Area | undefined =>
    todas ? visiveis.find((a) => a.id === card.area_id) : area;
  const rotulosDeArea = useMemo(
    () => (todas ? new Map((areas ?? []).map((a) => [a.id, a.nome] as const)) : null),
    [todas, areas],
  );
  // Os comandos da paleta chamam sempre a versão mais recente destas funções (sem refazer a lista a cada desenho).
  const limparTudoRef = useRef(limparTudo);
  limparTudoRef.current = limparTudo;
  const trocarAreaRef = useRef(trocarArea);
  trocarAreaRef.current = trocarArea;

  const carregarStatus = useCallback(
    async (status: Status, cursor: string | null) => {
      if (!areaId) return;
      setPorStatus((atual) => ({ ...atual, [status]: { ...atual[status], carregando: true, falha: null } }));
      const r = await cliente.cards({ areaId, status, limite: POR_PAGINA, cursor, filtros, ordenar: "posicao" });
      setPorStatus((atual) => {
        const antes = atual[status];
        if (!r.ok) return { ...atual, [status]: { ...antes, carregando: false, falha: r } };
        return {
          ...atual,
          [status]: {
            // Um card movido na tela (otimista) pode reaparecer na página seguinte: nunca duplica.
            itens: cursor
              ? [...antes.itens, ...r.dados.itens.filter((novo) => !antes.itens.some((i) => i.id === novo.id))]
              : r.dados.itens,
            cursor: r.dados.proximo_cursor,
            carregando: false,
            falha: null,
          },
        };
      });
    },
    [cliente, areaId, filtros],
  );

  /** Pede a visão atual: na tabela, as colunas do quadro não vêm; o resumo (total da barra) vale para as duas. */
  const carregarVisao = useCallback(() => {
    if (!areaId) return;
    if (modo === "quadro") for (const s of STATUS) void carregarStatus(s, null);
    void cliente.resumo(areaId, filtros).then((r) => {
      setResumo(r.ok ? r.dados : null);
      setProntaDe(areaId);
    });
  }, [carregarStatus, cliente, areaId, filtros, modo]);

  /** Algo foi salvo (detalhe, novo card, arrasto, etiqueta): relê o quadro e avisa a tabela. */
  const recarregar = useCallback(() => {
    carregarVisao();
    setRecarga((n) => n + 1);
  }, [carregarVisao]);

  // Área, filtros ou visão mudaram: a tabela relê sozinha (as mesmas dependências); aqui, o quadro e o resumo.
  useEffect(() => {
    if (!areaId) return;
    setPorStatus(vazio());
    setResumo(null);
    carregarVisao();
  }, [areaId, carregarVisao]);


  // Catálogo de etiquetas da área (ativas e desativadas: o filtro também acha card antigo com a desativada).
  useEffect(() => {
    if (!areaId) return;
    if (todas) {
      setEtiquetas([]); // o catálogo é por área: em "Todas as áreas" o filtro por etiqueta não se oferece
      return;
    }
    let vivo = true;
    void cliente.etiquetas(areaId, true).then((r) => {
      if (vivo) setEtiquetas(r.ok ? r.dados : []);
    });
    return () => {
      vivo = false;
    };
  }, [areaId, todas, cliente, versaoEtiquetas]);

  useEffect(() => {
    if (!areaId) return;
    if (todas) {
      setMembros([]);
      return;
    }
    let vivo = true;
    void cliente.membros(areaId).then((r) => {
      if (vivo) setMembros(r.ok ? r.dados : []);
    });
    return () => {
      vivo = false;
    };
  }, [areaId, todas, cliente]);

  // --- arrastar e soltar (@dnd-kit/core + DragOverlay) e a tecla M -----------------------------------------------
  const podeMover = (card: CardLista) => Boolean(areaDoCard(card)?.pode_escrever) && TRANSICOES[card.status].length > 0;

  /** Para onde o card pode ir, nesta coluna (a mesma regra dos botões do detalhe; o banco confere de novo). */
  const destinos = (card: CardLista, col: Coluna): Status[] =>
    col.status.filter(
      (s) => TRANSICOES[card.status].includes(s) && (s !== "concluido" || (Boolean(areaDoCard(card)?.pode_concluir) && concluivel(card))),
    );

  /** As colunas para onde o card pode ir: as opções do arrastar e do menu "Mover para…" (a mesma lista). */
  const colunasDeDestino = (card: CardLista): Coluna[] => (podeMover(card) ? COLUNAS.filter((c) => destinos(card, c).length > 0) : []);

  /** Encontra o status atual de um card no estado `porStatus`. */
  function statusAtualDoCard(estado: Record<Status, EstadoStatus>, cardId: string): Status | null {
    for (const s of STATUS) {
      if (estado[s].itens.some((i) => i.id === cardId)) return s;
    }
    return null;
  }

  function colunaDeStatus(s: Status): Coluna | undefined {
    return COLUNAS.find((c) => c.status.includes(s));
  }

  function aoIniciarDnd(e: DragStartEvent) {
    const card = (e.active.data.current as { card?: CardLista } | undefined)?.card ?? null;
    if (!card || !podeMover(card)) return;
    const estadoAtual = porStatusRef.current;
    const indiceOriginal = estadoAtual[card.status].itens.findIndex((i) => i.id === card.id);
    snapshotArrasto.current = { card, porStatus: estadoAtual, resumo, indiceOriginal };
    setArrastando(card);
  }

  function aoPassarDnd(e: DragOverEvent) {
    const snap = snapshotArrasto.current;
    if (!snap || !e.over) {
      if (alvo !== null) setAlvo(null);
      return;
    }
    const overId = String(e.over.id);
    const overData = e.over.data.current as { tipo?: string; colunaId?: string } | undefined;
    const colDestinoId = overData?.colunaId ?? (IDS_COLUNAS.has(overId) ? overId : null);
    if (!colDestinoId) {
      if (alvo !== null) setAlvo(null);
      return;
    }
    const colDestino = COLUNAS.find((c) => c.id === colDestinoId);
    if (!colDestino) return;

    const ehMesmaColunaOrigem = colDestino.status.includes(snap.card.status);
    const opcoesDestino = destinos(snap.card, colDestino);
    const podeEntrar = ehMesmaColunaOrigem || opcoesDestino.length > 0;
    if (!podeEntrar) {
      if (alvo !== null) setAlvo(null);
      return;
    }
    if (alvo !== colDestinoId) setAlvo(colDestinoId);

    // Encerrados abre diálogo de confirmação no drop: não move na lista durante o hover.
    if (colDestino.id === "encerrado") return;

    const statusAlvo = ehMesmaColunaOrigem ? snap.card.status : opcoesDestino[0];
    if (!statusAlvo) return;

    // Preview posicional em tempo real: move a silhueta exatamente para o índice do ponteiro (mesma ou outra coluna).
    setPorStatus((atual) => {
      const statusAtual = statusAtualDoCard(atual, snap.card.id);
      if (!statusAtual) return atual;
      const listaAtual = atual[statusAtual].itens;
      const idxAtual = listaAtual.findIndex((i) => i.id === snap.card.id);
      if (idxAtual < 0) return atual;

      if (statusAtual === statusAlvo) {
        if (overId === snap.card.id || IDS_COLUNAS.has(overId)) return atual;
        const idxOver = listaAtual.findIndex((i) => i.id === overId);
        if (idxOver < 0 || idxOver === idxAtual) return atual;
        return {
          ...atual,
          [statusAtual]: { ...atual[statusAtual], itens: arrayMove(listaAtual, idxAtual, idxOver) },
        };
      }

      const itemMovido: CardLista = { ...listaAtual[idxAtual]!, status: statusAlvo };
      const semOrigem = listaAtual.filter((i) => i.id !== snap.card.id);
      const listaDestino = atual[statusAlvo].itens.filter((i) => i.id !== snap.card.id);
      const idxOver = IDS_COLUNAS.has(overId) ? listaDestino.length : listaDestino.findIndex((i) => i.id === overId);
      const inserirEm = idxOver < 0 ? listaDestino.length : idxOver;
      const novaDestino = [...listaDestino.slice(0, inserirEm), itemMovido, ...listaDestino.slice(inserirEm)];
      return {
        ...atual,
        [statusAtual]: { ...atual[statusAtual], itens: semOrigem },
        [statusAlvo]: { ...atual[statusAlvo], itens: novaDestino },
      };
    });
  }

  function aoCancelarDnd() {
    const snap = snapshotArrasto.current;
    snapshotArrasto.current = null;
    if (snap) {
      setPorStatus(snap.porStatus);
      setResumo(snap.resumo);
    }
    setArrastando(null);
    setAlvo(null);
  }

  function aoFinalizarDnd(e: DragEndEvent) {
    const snap = snapshotArrasto.current;
    snapshotArrasto.current = null;
    const overId = e.over ? String(e.over.id) : null;
    const overData = e.over?.data.current as { tipo?: string; colunaId?: string } | undefined;
    setArrastando(null);
    setAlvo(null);

    if (!snap) return;

    const colDestinoId = overId ? (overData?.colunaId ?? (IDS_COLUNAS.has(overId) ? overId : null)) : null;
    const colDestino = colDestinoId ? COLUNAS.find((c) => c.id === colDestinoId) : undefined;

    if (!colDestino) {
      setPorStatus(snap.porStatus);
      setResumo(snap.resumo);
      return;
    }

    // Encerrados: restaura lista e abre diálogo (Concluir / Cancelar com motivo).
    if (colDestino.id === "encerrado") {
      setPorStatus(snap.porStatus);
      setResumo(snap.resumo);
      if (destinos(snap.card, colDestino).length > 0) setEncerrar(snap.card);
      return;
    }

    const ehMesmaColuna = colDestino.status.includes(snap.card.status);
    const opcoes = destinos(snap.card, colDestino);
    if (!ehMesmaColuna && opcoes.length === 0) {
      setPorStatus(snap.porStatus);
      setResumo(snap.resumo);
      return;
    }

    const statusDestino = ehMesmaColuna ? snap.card.status : opcoes[0];
    if (!statusDestino) {
      setPorStatus(snap.porStatus);
      setResumo(snap.resumo);
      return;
    }

    // Calcula índice final exato na lista (tratando inclusive drop direto sem DragOver intermediário).
    const estadoAtual = porStatusRef.current;
    let listaFinal = estadoAtual[statusDestino].itens;
    let posicaoFinal = listaFinal.findIndex((i) => i.id === snap.card.id);
    if (posicaoFinal < 0) {
      const idxOver = overId && !IDS_COLUNAS.has(overId) ? listaFinal.findIndex((i) => i.id === overId) : listaFinal.length;
      posicaoFinal = idxOver < 0 ? listaFinal.length : idxOver;
    } else if (ehMesmaColuna && overId && !IDS_COLUNAS.has(overId) && overId !== snap.card.id) {
      const idxOver = listaFinal.findIndex((i) => i.id === overId);
      if (idxOver >= 0 && idxOver !== posicaoFinal) {
        listaFinal = arrayMove(listaFinal, posicaoFinal, idxOver);
        posicaoFinal = idxOver;
      }
    }

    // Mesma coluna e mesma posição: nada mudou.
    if (ehMesmaColuna && posicaoFinal === snap.indiceOriginal) {
      setPorStatus(snap.porStatus);
      return;
    }

    // Devolver da revisão pede o motivo: o card fica onde estava e o detalhe abre já no campo.
    if (ehDevolucao(snap.card.status, statusDestino)) {
      setPorStatus(snap.porStatus);
      setResumo(snap.resumo);
      setAberto({ id: snap.card.id, intencao: statusDestino });
      return;
    }

    void executarMovimentoPosicional(snap.card, statusDestino, posicaoFinal, snap.porStatus, snap.resumo);
  }

  useEffect(
    () => () => {
      if (timerPouso.current !== null) window.clearTimeout(timerPouso.current);
    },
    [],
  );

  // --- movimento otimista ----------------------------------------------------------------------------------------
  /** O card já na coluna nova, antes da resposta: o total das colunas e o resumo acompanham. */
  function aplicarMovimento(card: CardLista, para: Status) {
    const colDestino = COLUNAS.find((c) => c.status.includes(para))?.id ?? null;
    setRecemMovido(card.id);
    setColunaPousou(colDestino);
    if (timerPouso.current !== null) window.clearTimeout(timerPouso.current);
    timerPouso.current = window.setTimeout(() => {
      setRecemMovido((atual) => (atual === card.id ? null : atual));
      setColunaPousou((atual) => (atual === colDestino ? null : atual));
      timerPouso.current = null;
    }, 480);
    setPorStatus((atual) => ({
      ...atual,
      [card.status]: { ...atual[card.status], itens: atual[card.status].itens.filter((i) => i.id !== card.id) },
      [para]: { ...atual[para], itens: [{ ...card, status: para }, ...atual[para].itens.filter((i) => i.id !== card.id)] },
    }));
    setResumo((r) =>
      r
        ? {
            ...r,
            por_status: {
              ...r.por_status,
              [card.status]: Math.max(0, r.por_status[card.status] - 1),
              [para]: r.por_status[para] + 1,
            },
          }
        : r,
    );
  }

  /** O servidor aceitou: o card da resposta (com a versão nova) toma o lugar do otimista. */
  function confirmarMovimento(card: CardLista, para: Status, confirmado: CardLista) {
    setPorStatus((atual) => ({
      ...atual,
      [para]: { ...atual[para], itens: atual[para].itens.map((i) => (i.id === card.id ? confirmado : i)) },
    }));
  }

  /** O servidor recusou: o card volta à coluna e à versão de antes, como se nada tivesse acontecido. */
  function desfazerMovimento(card: CardLista, para: Status) {
    setPorStatus((atual) => ({
      ...atual,
      [para]: { ...atual[para], itens: atual[para].itens.filter((i) => i.id !== card.id) },
      [card.status]: {
        ...atual[card.status],
        itens: [card, ...atual[card.status].itens.filter((i) => i.id !== card.id)],
      },
    }));
    setResumo((r) =>
      r
        ? {
            ...r,
            por_status: {
              ...r.por_status,
              [card.status]: r.por_status[card.status] + 1,
              [para]: Math.max(0, r.por_status[para] - 1),
            },
          }
        : r,
    );
  }

  /** Movimento ou reordenação posicional otimista (mesma coluna ou coluna diferente), com rollback limpo. */
  async function executarMovimentoPosicional(
    cardOriginal: CardLista,
    para: Status,
    posicao: number,
    estadoAnterior: Record<Status, EstadoStatus>,
    resumoAnterior: Resumo | null,
  ) {
    if (movendo.current.has(cardOriginal.id)) {
      setPorStatus(estadoAnterior);
      setResumo(resumoAnterior);
      return;
    }
    movendo.current.add(cardOriginal.id);
    const mudouColuna = cardOriginal.status !== para;
    const colDestino = colunaDeStatus(para)?.id ?? null;

    setRecemMovido(cardOriginal.id);
    setColunaPousou(colDestino);
    if (timerPouso.current !== null) window.clearTimeout(timerPouso.current);
    timerPouso.current = window.setTimeout(() => {
      setRecemMovido((atual) => (atual === cardOriginal.id ? null : atual));
      setColunaPousou((atual) => (atual === colDestino ? null : atual));
      timerPouso.current = null;
    }, 480);

    // Garante o estado otimista na posição exata (inclusive quando o drop veio direto sem DragOver).
    setPorStatus((atual) => {
      const semOrigem = atual[cardOriginal.status].itens.filter((i) => i.id !== cardOriginal.id);
      const baseDestino = (mudouColuna ? atual[para].itens : semOrigem).filter((i) => i.id !== cardOriginal.id);
      const idx = Math.max(0, Math.min(posicao, baseDestino.length));
      const itemOtimista: CardLista = { ...cardOriginal, status: para, ordem: idx };
      const novaDestino = [...baseDestino.slice(0, idx), itemOtimista, ...baseDestino.slice(idx)];
      if (!mudouColuna) {
        return { ...atual, [para]: { ...atual[para], itens: novaDestino } };
      }
      return {
        ...atual,
        [cardOriginal.status]: { ...atual[cardOriginal.status], itens: semOrigem },
        [para]: { ...atual[para], itens: novaDestino },
      };
    });

    if (mudouColuna) {
      setResumo((r) =>
        r
          ? {
              ...r,
              por_status: {
                ...r.por_status,
                [cardOriginal.status]: Math.max(0, r.por_status[cardOriginal.status] - 1),
                [para]: r.por_status[para] + 1,
              },
            }
          : r,
      );
      setAnuncio(`"${cardOriginal.titulo}" movido para ${ROTULO_STATUS[para]}.`);
    } else {
      setAnuncio(`"${cardOriginal.titulo}" reordenado em ${ROTULO_STATUS[para]}.`);
    }

    const r = await cliente.mover(cardOriginal.id, { para, versao: cardOriginal.versao, posicao });
    movendo.current.delete(cardOriginal.id);
    if (r.ok) {
      confirmarMovimento(cardOriginal, para, r.dados);
      if (mudouColuna) {
        avisar(para === "concluido" ? "Card concluído" : `Card movido para ${ROTULO_STATUS[para]}`);
        setRecarga((n) => n + 1);
      }
      return;
    }

    setPorStatus(estadoAnterior);
    setResumo(resumoAnterior);
    if (r.codigo === "limite_wip" && areaDoCard(cardOriginal)?.coordena) {
      setAnuncio(`"${cardOriginal.titulo}" voltou para ${ROTULO_STATUS[cardOriginal.status]}: limite de cards em andamento.`);
      setAberto({ id: cardOriginal.id, intencao: para });
      return;
    }
    setAnuncio(`"${cardOriginal.titulo}" voltou para ${ROTULO_STATUS[cardOriginal.status]}.`);
    avisar(mensagemDeErro(r), "erro");
    if (r.codigo === "versao_desatualizada" || r.status === 404) recarregar();
  }

  /**
   * Move o card: execução do menu "Mover para…" e do "Concluir". A coluna muda na hora; o servidor confirma ou recusa.
   */
  async function executarMovimento(card: CardLista, para: Status) {
    if (movendo.current.has(card.id)) return;
    movendo.current.add(card.id);
    aplicarMovimento(card, para);
    setAnuncio(`"${card.titulo}" movido para ${ROTULO_STATUS[para]}.`);
    const r = await cliente.mover(card.id, { para, versao: card.versao });
    movendo.current.delete(card.id);
    if (r.ok) {
      confirmarMovimento(card, para, r.dados);
      avisar(para === "concluido" ? "Card concluído" : `Card movido para ${ROTULO_STATUS[para]}`);
      setRecarga((n) => n + 1); // KPIs (e a tabela, se estiver aberta) leem de novo
      return;
    }
    desfazerMovimento(card, para);
    if (r.codigo === "limite_wip" && areaDoCard(card)?.coordena) {
      setAnuncio(`"${card.titulo}" voltou para ${ROTULO_STATUS[card.status]}: limite de cards em andamento.`);
      setAberto({ id: card.id, intencao: para });
      return;
    }
    setAnuncio(`"${card.titulo}" voltou para ${ROTULO_STATUS[card.status]}.`);
    avisar(mensagemDeErro(r), "erro");
    if (r.codigo === "versao_desatualizada" || r.status === 404) recarregar();
  }

  async function moverPara(card: CardLista, col: Coluna) {
    const opcoes = destinos(card, col);
    const para = opcoes[0];
    if (!para) return;
    if (col.id === "encerrado") {
      // Concluir ou cancelar? Cancelar pede o motivo, no detalhe.
      setEncerrar(card);
      return;
    }
    if (ehDevolucao(card.status, para)) {
      setAberto({ id: card.id, intencao: para });
      return;
    }
    await executarMovimento(card, para);
  }

  function fecharMenuMover(devolverFoco: boolean) {
    const id = moverDe;
    setMoverDe(null);
    if (devolverFoco && id) document.querySelector<HTMLElement>(`[data-card-id="${id}"]`)?.focus();
  }

  function alternarColuna(id: string) {
    setRecolhidas((atual) => {
      const novo = new Set(atual);
      if (novo.has(id)) novo.delete(id);
      else novo.add(id);
      return novo;
    });
  }

  /** O índice de colunas leva a coluna ao começo da área rolável (sem animar com movimento reduzido). */
  function irParaColuna(id: string) {
    setRecolhidas((atual) => {
      if (!atual.has(id)) return atual;
      const novo = new Set(atual);
      novo.delete(id);
      return novo;
    });
    const reduzido = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document
      .getElementById(`coluna-${id}`)
      ?.scrollIntoView?.({ inline: "start", block: "nearest", behavior: reduzido ? "auto" : "smooth" });
  }

  function aoRolarQuadro() {
    const el = rolagemRef.current;
    if (!el) return;
    const colunas = [...el.children] as HTMLElement[];
    const i = colunas.findIndex((c) => c.offsetLeft + c.offsetWidth / 2 > el.scrollLeft + 8);
    setColunaVisivel(i < 0 ? colunas.length - 1 : i);
  }

  function concluirDireto(card: CardLista) {
    setEncerrar(null);
    return executarMovimento(card, "concluido");
  }

  // Comandos da paleta (Ctrl+K) que só esta tela sabe: pular de área, trocar a visão, novo card, limpar filtros e abrir
  // um card já carregado. Ids e títulos vêm da própria tela (nada novo é pedido ao servidor).
  const areasParaCriar = ativas.filter((a) => a.pode_escrever);
  const podeCriar = todas ? areasParaCriar.length > 0 : Boolean(area?.pode_escrever);
  useEffect(() => {
    if (abrirNovoNaCarga && podeCriar) {
      setCriando("backlog");
      aoConsumirAbrirNovo?.();
    }
  }, [abrirNovoNaCarga, podeCriar, aoConsumirAbrirNovo]);
  const cardsCarregados = useMemo(
    () => (modo === "quadro" ? STATUS.flatMap((st) => porStatus[st].itens) : []),
    [modo, porStatus],
  );
  const comandos = useMemo<Comando[]>(() => {
    const lista: Comando[] = [
      { id: "limpar", rotulo: "Limpar busca e filtros", grupo: "Visão", executar: () => limparTudoRef.current() },
    ];
    if (podeCriar) lista.push({ id: "novo-card", rotulo: "Novo card", grupo: "Ações", palavras: "criar adicionar demanda", executar: () => setCriando("backlog") });
    if (podeVerTodas) {
      lista.push({ id: "area-todas", rotulo: "Área: Todas as áreas", grupo: "Áreas", palavras: "mesa flow", executar: () => trocarAreaRef.current(TODAS_AS_AREAS) });
    }
    for (const a of ativas) {
      lista.push({ id: `area-${a.id}`, rotulo: `Área: ${a.nome}`, grupo: "Áreas", palavras: "mesa flow", executar: () => trocarAreaRef.current(a.id) });
    }
    for (const c of cardsCarregados) {
      lista.push({ id: `card-${c.id}`, rotulo: c.titulo, grupo: "Cards", palavras: ROTULO_STATUS[c.status], executar: () => setAberto({ id: c.id }) });
    }
    return lista;
    // mudarModo muda a cada desenho, mas só lê `modo` e as props de controle: a lista refaz quando elas mudam.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modo, podeCriar, podeVerTodas, ativas.map((a) => a.id).join(","), cardsCarregados]);
  useRegistrarComandos("quadro", comandos);

  // N abre o card novo e / foca a busca. Nunca enquanto a pessoa digita, com um diálogo aberto ou numa lista.
  useEffect(() => {
    function aoTeclar(e: KeyboardEvent) {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      const alvo = e.target;
      if (alvo instanceof Element && alvo.closest(ONDE_SE_DIGITA)) return;
      // Diálogo nativo ou popover (calendário, Sininho, chat): a tecla é de quem está aberto.
      if (document.querySelector("dialog[open], [role='dialog'], [aria-modal='true']")) return;
      if (e.key.toLowerCase() === "n" && podeCriar) {
        e.preventDefault();
        setCriando("backlog");
      } else if (e.key === "/") {
        const campo = document.getElementById("busca");
        if (!campo) return;
        e.preventDefault();
        campo.focus();
      }
    }
    document.addEventListener("keydown", aoTeclar);
    return () => document.removeEventListener("keydown", aoTeclar);
  }, [podeCriar]);

  if (falhaAreas) return <Alert variante="perigo">{mensagemDeErro(falhaAreas)}</Alert>;
  if (areas === null) {
    return (
      <Carregando>
        <div className="mb-3 flex gap-3">
          <Esqueleto className="h-9 w-44" />
          <Esqueleto className="h-9 w-64" />
          <Esqueleto className="h-9 w-24" />
        </div>
        <div className="flex gap-2 overflow-hidden rounded-painel bg-canvas p-2">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="flex w-[17rem] shrink-0 flex-col gap-2 rounded-painel border border-borda bg-trilho p-2">
              <Esqueleto className="h-4 w-1/2" />
              <Esqueleto className="h-20 w-full" />
              <Esqueleto className="h-16 w-full" />
            </div>
          ))}
        </div>
      </Carregando>
    );
  }
  if (visiveis.length === 0) {
    return (
      <>
        <Alert>
          Você não faz parte de nenhuma área da Mesa. Os cards em que você for responsável ou convidado aparecem em Minha fila.
        </Alert>
        {aberto !== null && (
          <DetalheCard
            cliente={cliente}
            cardId={aberto.id}
            areas={areas}
            usuarioId={usuarioId}
            usuarioNome={usuarioNome}
            usuarioHandle={usuarioHandle}
            {...(aberto.intencao ? { intencao: aberto.intencao } : {})}
            aoFechar={() => {
              setAberto(null);
              aoFecharCardDoLink?.();
            }}
            aoMudar={recarregar}
          />
        )}
      </>
    );
  }

  const umaArea = ativas.length === 1 && !podeVerTodas;
  const comAbas = aoMudarModo !== undefined; // no shell, as visões são as abas do cabeçalho; fora dele, o grupo "Visão"
  const ligados = new Set<KpiId>();
  if (!filtrando) ligados.add("aberto");
  if (painel.prazos?.includes("atrasado")) ligados.add("atrasados");
  if (painel.prazos?.includes("atencao")) ligados.add("atencao");
  if (painel.responsavel === "sem_responsavel") ligados.add("sem_responsavel");

  function alternarKpi(id: KpiId) {
    if (id === "aberto") {
      limparTudo();
      return;
    }
    setPainel((f) => {
      if (id === "sem_responsavel") return { ...f, responsavel: f.responsavel === "sem_responsavel" ? null : "sem_responsavel" };
      const prazo = id === "atrasados" ? "atrasado" : "atencao";
      const atuais = f.prazos ?? [];
      return { ...f, prazos: atuais.includes(prazo) ? atuais.filter((p) => p !== prazo) : [...atuais, prazo] };
    });
  }

  const seletorDeArea = !umaArea ? (
    // Com mais de uma área, o seletor em pílula fica sempre no cabeçalho: as áreas saíram do menu lateral.
    <div className="min-w-0">
      <Label htmlFor="area" className="sr-only">
        Área
      </Label>
      <Combobox
        id="area"
        valor={areaId}
        opcoes={[
          ...(podeVerTodas ? [{ valor: TODAS_AS_AREAS, rotulo: "Todas as áreas" }] : []),
          ...ativas.map((a) => ({ valor: a.id, rotulo: a.nome })),
        ]}
        aoMudar={trocarArea}
        buscaPlaceholder="Buscar área…"
        className="h-9 min-w-48 font-semibold"
      />
    </div>
  ) : null;

  const campoDeBusca = (
    <div className="w-full max-sm:min-w-0 max-sm:flex-1 sm:w-48">
      <Label htmlFor="busca" className="sr-only">
        Buscar no título
      </Label>
      <div className="relative">
        <Search
          aria-hidden="true"
          focusable="false"
          size={15}
          className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-texto-fraco"
        />
        <Input
          id="busca"
          type="search"
          aria-keyshortcuts="/"
          value={busca}
          maxLength={80}
          placeholder="Buscar no título"
          className="h-9 pl-8 text-xs max-lg:text-sm"
          onChange={(e) => setBusca(e.target.value)}
        />
      </div>
    </div>
  );
  const botaoFiltrar = (
    <FiltrosMesa
      filtros={painel}
      aoMudar={(f) => setPainel(f)}
      membros={membros}
      etiquetas={etiquetas}
      aoGerirEtiquetas={
        !aoMudarGerindo && (area?.gere_etiquetas || area?.gere_etiquetas_gabinete) ? () => setGerindo(true) : undefined
      }
      rodapeNoCelular={
        areaId && modo !== "cronograma" ? (
          <ButtonLink href={urlExportarMesa(areaId, filtros)} download variante="fantasma" tamanho="compacto">
            <Download aria-hidden="true" focusable="false" size={14} />
            Exportar CSV
          </ButtonLink>
        ) : undefined
      }
    />
  );
  const botaoLimpar = filtrando ? (
    <Button variante="fantasma" tamanho="compacto" className="h-9" onClick={limparTudo}>
      Limpar
    </Button>
  ) : null;
  const botaoNovoCard = podeCriar ? (
    <Button variante="primaria" tamanho="compacto" className="h-9" aria-keyshortcuts="N" onClick={() => setCriando("backlog")}>
      <Plus aria-hidden="true" focusable="false" size={16} />
      <span className="max-sm:sr-only">Novo card</span>
    </Button>
  ) : null;

  return (
    <RotulosDeArea.Provider value={rotulosDeArea}>
    <section
      aria-labelledby="t-quadro"
      className={cn("flex min-w-0 flex-col", modo === "cronograma" ? "shrink-0" : "min-h-0 flex-1")}
    >
      <p className="sr-only" aria-live="polite">
        {anuncio}
      </p>
      {/* Total da área (ou dos filtros) para o leitor de tela: o texto "16 cards na área" saiu da vista (#40). */}
      {resumo && modo !== "cronograma" && (
        <p className="sr-only" aria-live="polite">
          {resumo.total} {resumo.total === 1 ? "card" : "cards"}
          {filtrando ? " com estes filtros" : todas ? " em todas as áreas" : " na área"}
        </p>
      )}

      <CabecalhoFlow
        id="t-quadro"
        visao={modo}
        semAbas={!comAbas}
        titulo={
          <>
            {menuControla && <span className="sr-only">Flow30: </span>}
            {todas ? "Todas as áreas" : area?.nome}
          </>
        }
        tituloClasse={umaArea ? undefined : "sr-only"}
        seletorArea={seletorDeArea}
        acoes={
          // Cronograma: barra própria da visão (Filtrar e Novo card entram nela); Quadro e Tabela: busca e filtros aqui.
          modo === "cronograma" ? undefined : (
            <div role="search" aria-label="Quadro e filtros" className="ml-auto flex flex-wrap items-center gap-2 max-sm:w-full max-sm:flex-nowrap">
              {campoDeBusca}
              {botaoFiltrar}
              {botaoLimpar}
              {!comAbas && (
                <div role="group" aria-label="Visão" className="inline-flex h-9 items-center rounded-campo border border-borda-campo bg-superficie p-px">
                  {MODOS.map(({ valor, rotulo, Icone }) => (
                    <button
                      key={valor}
                      type="button"
                      aria-pressed={modo === valor}
                      onClick={() => mudarModo(valor)}
                      className={cn(
                        "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-campo border px-2.5 text-sm font-medium transicao",
                        modo === valor
                          ? "border-primaria bg-primaria text-sobre-primaria"
                          : "border-transparent bg-transparent text-texto-fraco hover:text-texto",
                      )}
                    >
                      <Icone aria-hidden="true" focusable="false" size={14} />
                      {rotulo}
                    </button>
                  ))}
                </div>
              )}
              {areaId && (
                <ButtonLink href={urlExportarMesa(areaId, filtros)} download variante="secundaria" tamanho="compacto" className="h-9 max-sm:hidden">
                  <Download aria-hidden="true" focusable="false" size={14} />
                  Exportar CSV
                </ButtonLink>
              )}
              {botaoNovoCard}
            </div>
          )
        }
        kpis={
          modo === "cronograma" ? undefined : (
            <KpisArea
              cliente={cliente}
              areaId={areaId}
              recarga={recarga}
              liberado={prontaDe === areaId}
              ligados={ligados}
              aoAlternar={alternarKpi}
            />
          )
        }
      />

      {modo === "cronograma" && (
        <Cronograma
          cliente={cliente}
          areaId={areaId}
          filtros={filtros}
          aoAbrir={(id: string) => setAberto({ id })}
          recarga={recarga}
          barra={
            <>
              {botaoFiltrar}
              {botaoLimpar}
              {!comAbas && (
                <div role="group" aria-label="Visão" className="inline-flex h-9 items-center rounded-campo border border-borda-campo bg-superficie p-px">
                  {MODOS.map(({ valor, rotulo, Icone }) => (
                    <button
                      key={valor}
                      type="button"
                      aria-pressed={modo === valor}
                      onClick={() => mudarModo(valor)}
                      className={cn(
                        "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-campo border px-2.5 text-sm font-medium transicao",
                        modo === valor
                          ? "border-primaria bg-primaria text-sobre-primaria"
                          : "border-transparent bg-transparent text-texto-fraco hover:text-texto",
                      )}
                    >
                      <Icone aria-hidden="true" focusable="false" size={14} />
                      {rotulo}
                    </button>
                  ))}
                </div>
              )}
              {botaoNovoCard}
            </>
          }
        />
      )}

      {modo === "tabela" && (
        <Tabela
          cliente={cliente}
          areaId={areaId}
          filtros={filtros}
          aoAbrir={(id) => setAberto({ id })}
          recarga={recarga}
        />
      )}

      {/* Quadro: índice de colunas (a navegação principal em 375px) e, abaixo, as colunas de 17rem com snap. A rolagem
          horizontal é só do quadro: a página nunca rola na horizontal. */}
      {modo === "quadro" && (
        <>
          <nav aria-label="Colunas do quadro" className="mb-1.5 shrink-0 overflow-x-auto">
            <ul className="m-0 flex list-none gap-1 p-0">
              {COLUNAS.map((col, i) => {
                const total = resumo ? col.status.reduce((soma, st) => soma + resumo.por_status[st], 0) : null;
                return (
                  <li key={col.id}>
                    <button
                      type="button"
                      aria-current={colunaVisivel === i ? "true" : undefined}
                      onClick={() => irParaColuna(col.id)}
                      className={cn(
                        "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-campo border px-2 text-xs font-semibold whitespace-nowrap transicao max-lg:h-10",
                        colunaVisivel === i
                          ? "border-borda-campo bg-selecao text-texto"
                          : "border-transparent bg-transparent text-texto-fraco hover:text-texto",
                      )}
                    >
                      <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", col.pontoEstagio)} />
                      {col.titulo}
                      <span className="tabular-nums text-texto-fraco">{total ?? "–"}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
          <DndContext
            sensors={sensoresDnd}
            collisionDetection={detectarColisaoKanban}
            accessibility={{
              screenReaderInstructions: {
                draggable: "Para mover este card pelo teclado, pressione M.",
              },
            }}
            onDragStart={aoIniciarDnd}
            onDragOver={aoPassarDnd}
            onDragEnd={aoFinalizarDnd}
            onDragCancel={aoCancelarDnd}
          >
          <div
            ref={rolagemRef}
            onScroll={aoRolarQuadro}
            className={cn(
              "relative flex min-h-96 min-w-0 flex-1 snap-x snap-proximity gap-2 overflow-x-auto overflow-y-hidden rounded-painel bg-canvas p-2",
              arrastando && "snap-none",
            )}
          >
            {COLUNAS.map((col) => {
              const estados = col.status.map((s) => porStatus[s]);
              // Colunas abertas preservam a ordem posicional (migration 0027); Encerrados combina concluído + cancelado.
              const itens =
                col.status.length === 1
                  ? estados[0]!.itens
                  : estados
                      .flatMap((e) => e.itens)
                      .sort((a, b) =>
                        a.criado_em === b.criado_em ? (a.id < b.id ? 1 : -1) : a.criado_em < b.criado_em ? 1 : -1,
                      );
              const haMais = estados.some((e) => e.cursor !== null);
              const carregando = estados.some((e) => e.carregando);
              const falha = estados.find((e) => e.falha)?.falha;
              const total = resumo ? col.status.reduce((soma, s) => soma + resumo.por_status[s], 0) : null;
              const idTitulo = `col-${col.id}`;
              const aceita = arrastando !== null && destinos(arrastando, col).length > 0;
              const nasce = NASCE_EM[col.id];
              const recolhida = recolhidas.has(col.id);
              const recolhivel = col.id === "backlog" || col.id === "encerrado";
              const contador = (
                <span className="etiqueta rounded-campo border border-borda-cartao bg-cartao px-2 py-0.5 tabular-nums text-texto-fraco">
                  {total ?? `${itens.length}${haMais ? "+" : ""}`}
                  <span className="sr-only">
                    {" "}
                    {(total ?? itens.length) === 1 ? "card" : "cards"}
                    {total !== null && itens.length < total ? `, ${itens.length} carregados` : ""}
                  </span>
                </span>
              );
              return (
                <ColunaDroppable
                  key={col.id}
                  id={col.id}
                  ariaLabelledby={idTitulo}
                  ariaBusy={carregando}
                  className={cn(
                    "relative flex min-h-0 shrink-0 snap-start flex-col rounded-painel border border-t-2 border-borda bg-trilho transicao",
                    recolhida ? "w-12" : "w-[17rem] max-sm:w-[calc(100vw-3rem)]",
                    col.estagio,
                    aceita && "border-dashed border-borda-campo/80",
                    alvo === col.id && "border-solid border-foco bg-selecao/45 ring-2 ring-foco/20",
                    colunaPousou === col.id && "border-sucesso/60 ring-2 ring-sucesso/25",
                  )}
                >
                  {recolhida ? (
                    <h2 id={idTitulo} className="m-0 min-h-0 flex-1">
                      <button
                        type="button"
                        aria-expanded={false}
                        onClick={() => alternarColuna(col.id)}
                        className="flex h-full w-full cursor-pointer flex-col items-center gap-3 border-0 bg-transparent px-1 py-3 text-texto transicao hover:bg-cartao"
                      >
                        <ChevronsRight aria-hidden="true" focusable="false" size={14} className="shrink-0 text-texto-fraco" />
                        <span data-titulo-coluna="" className="text-sm font-semibold [writing-mode:vertical-rl]">
                          {col.titulo}
                        </span>
                        {contador}
                      </button>
                    </h2>
                  ) : (
                    <h2 id={idTitulo} className="m-0 flex items-center gap-2 px-3 pt-2.5 pb-1.5 text-sm font-semibold">
                      <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", col.pontoEstagio)} />
                      <span data-titulo-coluna="" className="min-w-0 flex-1 truncate">
                        {col.titulo}
                      </span>
                      {contador}
                      {recolhivel && (
                        <button
                          type="button"
                          aria-expanded
                          aria-label={`Recolher a coluna ${col.titulo}`}
                          onClick={() => alternarColuna(col.id)}
                          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent text-texto-fraco transicao hover:text-texto max-lg:size-8"
                        >
                          <ChevronsLeft aria-hidden="true" focusable="false" size={14} />
                        </button>
                      )}
                    </h2>
                  )}
                  <div hidden={recolhida} className={cn("min-h-0 flex-1 flex-col", !recolhida && "flex")}>
                    <div className="min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-2">
                      {falha && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
                      <SortableContext items={itens.map((c) => c.id)} strategy={verticalListSortingStrategy}>
                        <ul className="m-0 flex list-none flex-col gap-2 p-0">
                          {itens.map((c) => {
                            const podeMenu = colunasDeDestino(c).length > 0;
                            const pousou = recemMovido === c.id;
                            return (
                              <CardSortable
                                key={c.id}
                                card={c}
                                colunaId={col.id}
                                mostrarStatus={col.status.length > 1}
                                aoAbrir={(card) => setAberto({ id: card.id })}
                                arrastavel={podeMover(c)}
                                recemMovido={pousou}
                                movimentoReduzido={movimentoReduzido}
                                aoPedirMover={podeMenu ? (card) => setMoverDe(card.id) : undefined}
                                descritoPor={`mover-${c.id}`}
                                ancoraRef={moverDe === c.id ? ancoraMenu : undefined}
                              >
                                {podeMenu && (
                                  <span id={`mover-${c.id}`} className="sr-only">
                                    Pressione M para mover este card.
                                  </span>
                                )}
                                {moverDe === c.id && (
                                  <MenuMover
                                    ancora={ancoraMenu}
                                    opcoes={colunasDeDestino(c).map((d) => ({ id: d.id, rotulo: d.titulo }))}
                                    aoFechar={fecharMenuMover}
                                    aoEscolher={(id) => {
                                      const destino = COLUNAS.find((x) => x.id === id);
                                      setMoverDe(null);
                                      if (destino) void moverPara(c, destino);
                                    }}
                                  />
                                )}
                              </CardSortable>
                            );
                          })}
                        </ul>
                      </SortableContext>
                      {carregando && itens.length === 0 && (
                        <div aria-hidden="true" className="flex flex-col gap-2">
                          <Esqueleto className="h-20 w-full" />
                          <Esqueleto className="h-14 w-full" />
                        </div>
                      )}
                      {!carregando && itens.length === 0 && !falha && (
                        <p className="m-0 py-6 text-center text-xs text-texto-fraco">
                          {aceita ? "Solte aqui" : "Nenhum card"}
                        </p>
                      )}
                      {haMais && (
                        <Button
                          variante="fantasma"
                          tamanho="compacto"
                          className="mt-2 w-full"
                          disabled={carregando}
                          onClick={() => {
                            for (const s of col.status) {
                              const cursor = porStatus[s].cursor;
                              if (cursor) void carregarStatus(s, cursor);
                            }
                          }}
                        >
                          Carregar mais
                        </Button>
                      )}
                    </div>
                    {nasce && podeCriar && (
                      <div className="px-2 pb-2">
                        <Button
                          variante="fantasma"
                          tamanho="compacto"
                          className="w-full justify-start text-texto-fraco hover:text-texto max-lg:h-10"
                          onClick={() => setCriando(nasce)}
                        >
                          <Plus aria-hidden="true" focusable="false" size={16} />
                          Adicionar card<span className="sr-only"> em {col.titulo}</span>
                        </Button>
                      </div>
                    )}
                  </div>
                </ColunaDroppable>
              );
            })}
          </div>
          <DragOverlay dropAnimation={movimentoReduzido ? null : ANIMACAO_POUSO_OVERLAY}>
            {arrastando ? (
              <motion.div
                initial={movimentoReduzido ? false : { scale: 1, rotate: 0 }}
                animate={movimentoReduzido ? { opacity: 1 } : { scale: 1.03, rotate: 1.5 }}
                transition={movimentoReduzido ? { duration: 0.01 } : MOLA_OVERLAY}
                className="pointer-events-none w-[16rem]"
              >
                <ItemCard card={arrastando} arrastando={false} emOverlay aoAbrir={() => undefined} />
              </motion.div>
            ) : null}
          </DragOverlay>
          </DndContext>
        </>
      )}

      {gerindo && area && (
        <GerirEtiquetas
          cliente={cliente}
          area={area}
          aoFechar={() => setGerindo(false)}
          aoMudar={() => {
            setVersaoEtiquetas((n) => n + 1);
            recarregar();
          }}
        />
      )}

      {encerrar && (
        <Dialog aberto aoFechar={() => setEncerrar(null)} sobretitulo="Encerrar card" titulo={encerrar.titulo}>
          <p className="mt-0">Como encerrar este card?</p>
          {!concluivel(encerrar) && encerrar.status === "em_andamento" && (
            <p className="mt-0 text-sm text-texto-fraco">Este tipo passa por revisão antes de concluir.</p>
          )}
          <div className="flex flex-wrap gap-2">
            {destinos(encerrar, COLUNAS[COLUNAS.length - 1] as Coluna).includes("concluido") && (
              <Button variante="primaria" onClick={() => void concluirDireto(encerrar)}>
                Concluir
              </Button>
            )}
            <Button
              variante="perigo"
              onClick={() => {
                setAberto({ id: encerrar.id, intencao: "cancelado" });
                setEncerrar(null);
              }}
            >
              Cancelar card (pede o motivo)
            </Button>
            <Button onClick={() => setEncerrar(null)}>Voltar</Button>
          </div>
        </Dialog>
      )}

      {aberto !== null && (
        <DetalheCard
          cliente={cliente}
          cardId={aberto.id}
          areas={areas}
          usuarioId={usuarioId}
          usuarioNome={usuarioNome}
          usuarioHandle={usuarioHandle}
          {...(aberto.intencao ? { intencao: aberto.intencao } : {})}
          aoFechar={() => {
            setAberto(null);
            aoFecharCardDoLink?.();
          }}
          aoMudar={recarregar}
        />
      )}
      {criando && (area || todas) && (
        <NovoCard
          cliente={cliente}
          {...(area ? { area } : { areasDestino: areasParaCriar })}
          membros={membros}
          statusInicial={criando}
          aoFechar={() => setCriando(null)}
          aoCriar={(card) => {
            setCriando(null);
            avisar("Card criado");
            recarregar();
            setAberto({ id: card.id });
          }}
        />
      )}
    </section>
    </RotulosDeArea.Provider>
  );
}
