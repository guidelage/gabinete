import { CalendarClock, ChevronDown, ChevronLeft, ChevronRight, Landmark, Lock, SlidersHorizontal, Timer, X } from "lucide-react";
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { Seletor } from "../components/ui/seletor";
import { useRegistrarComandos, type Comando } from "../components/ui/comandos";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Interruptor } from "../components/ui/interruptor";
import { cn } from "../lib/cn";
import {
  DIAS_ABREVIADOS,
  DIAS_LONGOS,
  MESES,
  type Dia,
  diaDaSemana,
  fimDaSemana,
  hojeNoGabinete,
  igual,
  inicioDaSemana,
  lerData,
  paraIso,
  somar,
} from "../lib/datas";
import type { CardLista, ClienteMesa, Falha, Feriado, FiltrosQuadro, RespostaCalendario } from "./api";
import {
  CHIPS_POR_DIA_NO_MES,
  DESCRICAO_TIPO_PRAZO,
  ROTULO_TIPO_PRAZO,
  type Chip,
  type Escala,
  type TipoPrazo,
  agruparPorDia,
  dataPorExtenso,
  deslocar,
  feriadosPorDia,
  janelaDe,
  rotuloDoFeriado,
  tituloCurtoDaJanela,
  tituloDaJanela,
} from "./agenda";
import {
  CLASSE_SITUACAO_PRAZO,
  CLASSE_SITUACAO_SLA,
  PONTO_DO_STATUS,
  ROTULO_PRIORIDADE,
  ROTULO_SITUACAO_PRAZO,
  ROTULO_SITUACAO_SLA,
  ROTULO_STATUS,
  dataCurta,
  mensagemDeErro,
} from "./regras";
import { RotulosDeArea, useRotuloDeArea } from "./rotulo-area";
import { Dica } from "../components/ui/Dica";

const POR_PAGINA_SEM_PRAZO = 50;
const LARGURA_DA_GRADE = "(min-width: 48rem)";
/** A partir de 1280px (o `xl` do Tailwind) o painel "Sem prazo" fica na lateral, aberto. Em px: é só a abertura padrão. */
const LARGURA_DO_PAINEL = "(min-width: 1280px)";

const ICONE_TIPO = { externo: Landmark, interno: CalendarClock, sla: Timer } as const;
// Além do ícone e do rótulo escrito (a cor nunca é o único sinal): externo tem filete grosso à esquerda, interno é
// plano e o SLA é tracejado. Atrasado e atenção usam os mesmos pares de cor do prazo do cartão.
const CLASSE_BASE_TIPO: Record<TipoPrazo, string> = {
  externo: "border-borda-campo border-l-4 border-l-marca-azul bg-superficie text-texto",
  interno: "border-borda-cartao bg-cartao text-texto",
  sla: "border-dashed border-borda-campo bg-transparent text-texto-fraco",
};

/** A consulta de mídia vale agora? Sem `matchMedia` (testes), vale `padrao`. */
function useConsulta(consulta: string, padrao: boolean): boolean {
  const assinar = useCallback(
    (aviso: () => void) => {
      if (typeof window.matchMedia !== "function") return () => undefined;
      const lista = window.matchMedia(consulta);
      lista.addEventListener("change", aviso);
      return () => lista.removeEventListener("change", aviso);
    },
    [consulta],
  );
  return useSyncExternalStore(
    assinar,
    () => (typeof window.matchMedia === "function" ? window.matchMedia(consulta).matches : padrao),
    () => padrao,
  );
}

/** Tela larga (grade de 7 colunas) ou estreita (agenda por dia). Sem `matchMedia` (testes), vale larga. */
const useGradeLarga = () => useConsulta(LARGURA_DA_GRADE, true);

/** O que o leitor de tela fala do chip: tipo, título, data, situação, prioridade e se é restrito. */
export function descricaoDoChip(chip: Chip, areaDoCard: string | null = null): string {
  const { card, tipo } = chip;
  const situacao =
    tipo === "sla"
      ? card.sla_situacao
        ? ROTULO_SITUACAO_SLA[card.sla_situacao]
        : null
      : card.situacao_prazo && card.situacao_prazo !== "sem_prazo" && card.situacao_prazo !== "em_dia"
        ? ROTULO_SITUACAO_PRAZO[card.situacao_prazo]
        : null;
  return [
    `${DESCRICAO_TIPO_PRAZO[tipo]}: ${card.titulo}`,
    dataCurta(chip.dia),
    ROTULO_STATUS[card.status],
    situacao,
    `prioridade ${ROTULO_PRIORIDADE[card.prioridade].toLowerCase()}`,
    card.confidencialidade === "restrito" ? "restrito" : null,
    areaDoCard !== null ? `área ${areaDoCard}` : null,
  ]
    .filter((p): p is string => p !== null)
    .join(", ");
}

function classeDoChip(chip: Chip): string {
  const { card, tipo } = chip;
  if (tipo === "sla") {
    return card.sla_situacao === "estourado" || card.sla_situacao === "atencao"
      ? cn(CLASSE_SITUACAO_SLA[card.sla_situacao], "border-dashed")
      : CLASSE_BASE_TIPO.sla;
  }
  if (card.situacao_prazo === "atrasado" || card.situacao_prazo === "atencao") {
    return cn(CLASSE_SITUACAO_PRAZO[card.situacao_prazo], tipo === "externo" && "border-l-4");
  }
  return CLASSE_BASE_TIPO[tipo];
}

function ChipDePrazo({
  chip,
  aoAbrir,
  semFoco,
  completo = false,
}: {
  chip: Chip;
  aoAbrir: (id: string) => void;
  /** Na grade larga o teclado anda pelos dias (tabindex móvel) e abre o painel do dia; o chip só atende o mouse. */
  semFoco: boolean;
  completo?: boolean;
}) {
  const Icone = ICONE_TIPO[chip.tipo];
  const { card } = chip;
  const areaDoCard = useRotuloDeArea(card.area_id); // só no modo "Todas as áreas"
  return (
    <Dica content={`${DESCRICAO_TIPO_PRAZO[chip.tipo]} ${dataCurta(chip.dia)}: ${card.titulo}${areaDoCard !== null ? ` (${areaDoCard})` : ""}${chip.tipo === "externo" && card.prazo_externo_base_legal ? `. Base legal: ${card.prazo_externo_base_legal}` : ""}`} className="flex w-full min-w-0">
      <button
        type="button"
        tabIndex={semFoco ? -1 : undefined}
        aria-label={descricaoDoChip(chip, areaDoCard)}
        onClick={() => aoAbrir(card.id)}
        className={cn(
          "flex min-h-6 w-full min-w-0 cursor-pointer items-start gap-1 rounded-campo border px-1.5 py-0.5 text-left text-xs transicao hover:border-texto-fraco hover:shadow-cartao active:scale-[0.985] max-md:min-h-10 max-md:items-center",
          classeDoChip(chip),
        )}
      >
        {/* O tipo é o ícone e o filete (externo grosso, interno plano, SLA tracejado); o rótulo escrito é para o leitor de tela. */}
        <Icone aria-hidden="true" focusable="false" size={12} className="mt-0.5 shrink-0" />
        <span className="sr-only">{ROTULO_TIPO_PRAZO[chip.tipo]}: </span>
        <span aria-hidden="true" className={cn("min-w-0 flex-1 leading-snug", completo ? "break-words" : "line-clamp-2 break-words")}>
          {card.titulo}
        </span>
        {completo && areaDoCard !== null && (
          <span aria-hidden="true" data-area-do-card="" className="etiqueta shrink-0 text-texto-fraco">
            {areaDoCard}
          </span>
        )}
        {card.confidencialidade === "restrito" && (
          <Lock aria-hidden="true" focusable="false" size={11} className="shrink-0 text-texto-fraco" />
        )}
        {completo && card.responsavel_nome && (
          <Avatar
            nome={card.responsavel_nome}
            tamanho="pequeno"
            decorativo
            usuarioId={card.responsavel_id ?? undefined}
            versao={card.responsavel_avatar_versao}
          />
        )}
      </button>
    </Dica>
  );
}

function LinkDaFonte({ feriado }: { feriado: Feriado }) {
  // A fonte é um link só se for https (o banco já exige, a tela confere de novo), como o prazo externo no detalhe.
  const seguro = /^https:\/\//.test(feriado.fonte_url);
  return seguro ? (
    <a href={feriado.fonte_url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
      {feriado.fonte}
    </a>
  ) : (
    <span>{feriado.fonte}</span>
  );
}

interface CronogramaProps {
  cliente: ClienteMesa;
  areaId: string;
  filtros: FiltrosQuadro;
  aoAbrir: (id: string) => void;
  /** Muda quando algo foi salvo (detalhe, novo card): o cronograma pede a janela de novo. */
  recarga: number;
  /** Controles do Quadro que entram na barra desta visão (Filtrar, Limpar, Novo card). */
  barra?: ReactNode;
  /** Troca o "hoje" local até o servidor responder (testes). */
  hoje?: () => Dia;
}

/**
 * Visão Cronograma (terceiro modo do Quadro, rota `#/cronograma`): os prazos interno e externo dos cards da área, e o
 * vencimento do SLA se a pessoa ligar, num calendário de Mês ou Semana, com os feriados e pontos facultativos do
 * calendário oficial. Usa GET /mesa/calendario com os MESMOS filtros do quadro, sob a RLS. A grade larga é um `grid`
 * ARIA com tabindex móvel (setas, PageUp e PageDown, Home e End; Enter abre o painel do dia; Esc fecha); em tela
 * estreita vira uma agenda por dia, na mesma estrutura. Tudo por classe: zero `style=`.
 */
export function Cronograma({ cliente, areaId, filtros, aoAbrir, recarga, barra, hoje = hojeNoGabinete }: CronogramaProps) {
  const base = useId();
  const larga = useGradeLarga();
  const [escala, setEscala] = useState<Escala>("mes");
  const [foco, setFoco] = useState<Dia>(() => hoje());
  const [mostrarSla, setMostrarSla] = useState(false);
  const [mostrarEncerrados, setMostrarEncerrados] = useState(false);
  const [dados, setDados] = useState<RespostaCalendario | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [diaAberto, setDiaAberto] = useState<Dia | null>(null);
  const [opcoesAbertas, setOpcoesAbertas] = useState(false);
  const [seletorAberto, setSeletorAberto] = useState(false);
  const [anoSeletor, setAnoSeletor] = useState(() => foco.a);
  const painelLateral = useConsulta(LARGURA_DO_PAINEL, false);
  const grade = useRef<HTMLDivElement>(null);
  const painel = useRef<HTMLElement>(null);
  const seletorRef = useRef<HTMLDivElement>(null);
  const botaoPeriodo = useRef<HTMLButtonElement>(null);
  const devolverFoco = useRef(false);
  const moveuFoco = useRef(false);
  const navegou = useRef(false);
  const escopoAnterior = useRef("");

  const janela = useMemo(() => janelaDe(foco, escala), [foco, escala]);
  const de = paraIso(janela.de);
  const ate = paraIso(janela.ate);
  const escopo = JSON.stringify([areaId, filtros, mostrarSla, mostrarEncerrados]);

  useEffect(() => {
    let vivo = true;
    setCarregando(true);
    // Área, filtros ou chaves mudaram: os prazos antigos não valem. Só navegar pelas datas mantém a grade enquanto carrega.
    if (escopoAnterior.current !== escopo) {
      escopoAnterior.current = escopo;
      setDados(null);
      setDiaAberto(null);
    }
    setFalha(null);
    void cliente
      .calendario({ areaId, de, ate, incluirSla: mostrarSla, encerrados: mostrarEncerrados, filtros })
      .then((r) => {
        if (!vivo) return;
        setCarregando(false);
        if (!r.ok) {
          setFalha(r);
          setDados(null);
          return;
        }
        setDados(r.dados);
        // O "hoje" é o do banco (São Paulo). Se a pessoa ainda não navegou, o foco inicial acompanha esse dia.
        const dia = lerData(r.dados.hoje);
        if (dia && !navegou.current) setFoco((atual) => (igual(atual, hoje()) ? dia : atual));
      });
    return () => {
      vivo = false;
    };
    // `hoje` (teste) e `filtros` entram pelo `escopo`; recarga: algo foi salvo, relê a janela.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cliente, areaId, de, ate, escopo, recarga]);

  const hojeDoServidor = useMemo(() => (dados ? lerData(dados.hoje) : null), [dados]);
  const diaDeHoje = hojeDoServidor ?? hoje();
  const chipsPorDia = useMemo(
    () => agruparPorDia(dados?.itens ?? [], janela.de, janela.ate, mostrarSla),
    [dados, janela, mostrarSla],
  );
  const feriados = useMemo(() => feriadosPorDia(dados?.feriados ?? []), [dados]);
  const total = useMemo(() => [...chipsPorDia.values()].reduce((n, c) => n + c.length, 0), [chipsPorDia]);

  function irPara(novo: Dia) {
    navegou.current = true;
    setFoco(novo);
  }

  function mudarEscala(nova: Escala) {
    if (nova !== escala) setEscala(nova);
  }

  const irParaHoje = () => irPara(diaDeHoje);

  // Fecha o seletor rápido de Mês/Ano no Esc (devolvendo o foco ao gatilho) ou ao clicar fora.
  useEffect(() => {
    if (!seletorAberto) return;
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setSeletorAberto(false);
        botaoPeriodo.current?.focus();
      }
    };
    const aoClicarFora = (e: MouseEvent) => {
      if (seletorRef.current && e.target instanceof Node && !seletorRef.current.contains(e.target)) {
        setSeletorAberto(false);
      }
    };
    document.addEventListener("keydown", aoTeclar);
    document.addEventListener("mousedown", aoClicarFora);
    return () => {
      document.removeEventListener("keydown", aoTeclar);
      document.removeEventListener("mousedown", aoClicarFora);
    };
  }, [seletorAberto]);

  const anosDisponiveis = useMemo(() => {
    const inicio = Math.min(diaDeHoje.a, anoSeletor) - 5;
    const fim = Math.max(diaDeHoje.a, anoSeletor) + 6;
    return Array.from({ length: fim - inicio + 1 }, (_, i) => inicio + i);
  }, [diaDeHoje.a, anoSeletor]);

  // Depois de uma tecla de navegação, o foco acompanha o dia (o botão novo já foi desenhado).
  useEffect(() => {
    if (!moveuFoco.current) return;
    moveuFoco.current = false;
    grade.current?.querySelector<HTMLButtonElement>(`button[data-dia='${paraIso(foco)}']`)?.focus();
  }, [foco, dados]);

  function abrirDia(dia: Dia) {
    navegou.current = true;
    setFoco(dia);
    setDiaAberto(dia);
  }

  // Ao abrir o painel do dia, o foco vai para ele (o teclado entra na lista de prazos); Esc devolve ao dia.
  useEffect(() => {
    if (diaAberto) painel.current?.focus();
  }, [diaAberto]);

  function fecharDia() {
    setDiaAberto(null);
    devolverFoco.current = true;
    moveuFoco.current = true;
    setFoco((atual) => ({ ...atual })); // refaz o efeito de foco do dia
  }

  function aoTeclarNaGrade(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!(e.target instanceof HTMLElement) || !e.target.dataset.dia) return;
    const mover = (novo: Dia) => {
      e.preventDefault();
      moveuFoco.current = true;
      irPara(novo);
    };
    switch (e.key) {
      case "ArrowLeft":
        return mover(somar(foco, -1));
      case "ArrowRight":
        return mover(somar(foco, 1));
      case "ArrowUp":
        return mover(somar(foco, -7));
      case "ArrowDown":
        return mover(somar(foco, 7));
      case "Home":
        return mover(inicioDaSemana(foco));
      case "End":
        return mover(fimDaSemana(foco));
      case "PageUp":
        return mover(deslocar(foco, escala, -1));
      case "PageDown":
        return mover(deslocar(foco, escala, 1));
      case "Escape":
        if (diaAberto) {
          e.preventDefault();
          return fecharDia();
        }
    }
  }

  // Paleta (Ctrl+K): escala e "hoje". Ficam em ref para a lista não refazer a cada desenho.
  const irParaHojeRef = useRef(irParaHoje);
  irParaHojeRef.current = irParaHoje;
  const comandos = useMemo<Comando[]>(
    () => [
      { id: "cron-mes", rotulo: "Cronograma: ver por mês", grupo: "Visão", palavras: "calendário prazos", executar: () => setEscala("mes") },
      { id: "cron-semana", rotulo: "Cronograma: ver por semana", grupo: "Visão", palavras: "calendário prazos", executar: () => setEscala("semana") },
      { id: "cron-hoje", rotulo: "Cronograma: ir para hoje", grupo: "Visão", palavras: "calendário prazos", executar: () => irParaHojeRef.current() },
    ],
    [],
  );
  useRegistrarComandos("cronograma", comandos);

  const titulo = tituloDaJanela(foco, escala);
  const tituloCurto = tituloCurtoDaJanela(foco, escala);
  const limiteDeChips = larga && escala === "mes" ? CHIPS_POR_DIA_NO_MES : Number.POSITIVE_INFINITY;
  const idPainel = `${base}-dia`;
  const doDiaAberto = diaAberto ? (chipsPorDia.get(paraIso(diaAberto)) ?? []) : [];
  const feriadosDoDiaAberto = diaAberto ? (feriados.get(paraIso(diaAberto)) ?? []) : [];

  return (
    <section aria-labelledby={`${base}-titulo`} className="flex min-w-0 flex-col gap-3">
      <h2 id={`${base}-titulo`} className="sr-only">
        Cronograma de prazos: {titulo}
      </h2>

      {/* Barra única da visão. Em 375px só aparecem ‹ Hoje › e o título; o resto abre em "Opções" (a mesma árvore, sem cópia). */}
      <div className="relative flex flex-wrap items-center gap-x-3 gap-y-2">
        <div role="group" aria-label="Período" className="inline-flex items-center gap-1">
          <Button
            variante="secundaria"
            tamanho="compacto"
            className="h-9 w-9 px-0"
            aria-label={escala === "mes" ? "Mês anterior" : "Semana anterior"}
            onClick={() => irPara(deslocar(foco, escala, -1))}
          >
            <ChevronLeft aria-hidden="true" focusable="false" size={16} />
          </Button>
          <Button variante="secundaria" tamanho="compacto" className="h-9" onClick={irParaHoje}>
            Hoje
          </Button>
          <Button
            variante="secundaria"
            tamanho="compacto"
            className="h-9 w-9 px-0"
            aria-label={escala === "mes" ? "Próximo mês" : "Próxima semana"}
            onClick={() => irPara(deslocar(foco, escala, 1))}
          >
            <ChevronRight aria-hidden="true" focusable="false" size={16} />
          </Button>
        </div>
        <p aria-live="polite" className="sr-only">
          {titulo}
        </p>
        <div ref={seletorRef} className="relative min-w-0">
          <button
            ref={botaoPeriodo}
            type="button"
            aria-expanded={seletorAberto}
            aria-controls={`${base}-seletor-mes`}
            aria-haspopup="dialog"
            aria-label={`Escolher mês e ano: ${titulo}`}
            onClick={() => {
              setAnoSeletor(foco.a);
              setSeletorAberto((v) => !v);
            }}
            className="inline-flex h-9 max-w-full cursor-pointer items-center gap-1.5 rounded-campo border border-transparent px-2 font-display text-base font-bold text-texto transicao hover:border-borda-campo hover:bg-superficie hover:shadow-cartao active:scale-[0.98]"
          >
            <span className="truncate first-letter:uppercase">{tituloCurto.principal}</span>
            {tituloCurto.ano && (
              <span className="shrink-0 font-normal text-sm text-texto-fraco tabular-nums">{tituloCurto.ano}</span>
            )}
            <ChevronDown
              aria-hidden="true"
              focusable="false"
              size={16}
              className={cn("shrink-0 text-texto-fraco transition-transform duration-150", seletorAberto && "rotate-180")}
            />
          </button>
          {seletorAberto && (
            <div
              id={`${base}-seletor-mes`}
              role="dialog"
              aria-label="Escolher mês e ano"
              className="surge-popover origin-top-left absolute top-full left-0 z-30 mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-painel border border-borda-campo bg-superficie p-3 shadow-cartao-alta"
            >
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <Button
                  variante="secundaria"
                  tamanho="compacto"
                  className="h-8 w-8 px-0"
                  aria-label="Ano anterior"
                  onClick={() => setAnoSeletor((a) => a - 1)}
                >
                  <ChevronLeft aria-hidden="true" focusable="false" size={14} />
                </Button>
                <label htmlFor={`${base}-ano`} className="sr-only">
                  Ano
                </label>
                <Seletor
                  id={`${base}-ano`}
                  aria-label="Ano"
                  value={anoSeletor}
                  aoMudar={(escolha) => setAnoSeletor(Number(escolha))}
                  className="h-8 w-auto px-2 font-display text-sm font-bold"
                >
                  {anosDisponiveis.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </Seletor>
                <Button
                  variante="secundaria"
                  tamanho="compacto"
                  className="h-8 w-8 px-0"
                  aria-label="Próximo ano"
                  onClick={() => setAnoSeletor((a) => a + 1)}
                >
                  <ChevronRight aria-hidden="true" focusable="false" size={14} />
                </Button>
              </div>
              <div role="group" aria-label="Meses" className="grid grid-cols-3 gap-1">
                {MESES.map((nomeMes, idx) => {
                  const selecionado = anoSeletor === foco.a && idx === foco.m;
                  const ehMesAtual = anoSeletor === diaDeHoje.a && idx === diaDeHoje.m;
                  return (
                    <button
                      key={nomeMes}
                      type="button"
                      aria-pressed={selecionado}
                      aria-label={`${nomeMes} de ${anoSeletor}`}
                      onClick={() => {
                        const ultimo = new Date(anoSeletor, idx + 1, 0).getDate();
                        irPara({ a: anoSeletor, m: idx, d: Math.min(foco.d, ultimo) });
                        setSeletorAberto(false);
                        botaoPeriodo.current?.focus();
                      }}
                      className={cn(
                        "h-8 cursor-pointer rounded-campo border px-1.5 text-xs font-semibold capitalize transicao active:scale-[0.97]",
                        selecionado
                          ? "border-primaria bg-primaria text-sobre-primaria"
                          : ehMesAtual
                            ? "border-borda-campo bg-selecao text-texto hover:border-texto"
                            : "border-transparent bg-transparent text-texto hover:border-borda-campo hover:bg-trilho",
                      )}
                    >
                      {nomeMes.slice(0, 3)}
                    </button>
                  );
                })}
              </div>
              <div className="mt-2.5 flex items-center justify-between border-t border-borda pt-2">
                <Button
                  variante="fantasma"
                  tamanho="compacto"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    irParaHoje();
                    setSeletorAberto(false);
                    botaoPeriodo.current?.focus();
                  }}
                >
                  Ir para hoje
                </Button>
                <Button
                  variante="fantasma"
                  tamanho="compacto"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setSeletorAberto(false);
                    botaoPeriodo.current?.focus();
                  }}
                >
                  Fechar
                </Button>
              </div>
            </div>
          )}
        </div>
        <button
          type="button"
          aria-expanded={opcoesAbertas}
          aria-controls={`${base}-opcoes`}
          onClick={() => setOpcoesAbertas((v) => !v)}
          className="ml-auto inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-campo border border-borda-campo bg-superficie px-3 text-sm font-medium text-texto transicao md:hidden"
        >
          <SlidersHorizontal aria-hidden="true" focusable="false" size={16} />
          Opções
        </button>
        <div
          id={`${base}-opcoes`}
          className={cn(
            "z-20 basis-full flex-col items-start gap-3 rounded-painel border border-borda-campo bg-superficie p-3 shadow-cartao-alta md:contents",
            opcoesAbertas ? "flex" : "hidden",
          )}
        >
          <div
            role="group"
            aria-label="Escala"
            className="inline-flex h-9 items-center rounded-campo border border-borda-campo bg-superficie p-px"
          >
            {(
              [
                ["mes", "Mês"],
                ["semana", "Semana"],
              ] as const
            ).map(([valor, rotulo]) => (
              <button
                key={valor}
                type="button"
                aria-pressed={escala === valor}
                onClick={() => mudarEscala(valor)}
                className={cn(
                  "inline-flex h-8 cursor-pointer items-center rounded-campo border px-2.5 text-sm font-medium transicao",
                  escala === valor
                    ? "border-primaria bg-primaria text-sobre-primaria"
                    : "border-transparent bg-transparent text-texto-fraco hover:text-texto",
                )}
              >
                {rotulo}
              </button>
            ))}
          </div>
          <Interruptor checked={mostrarSla} onChange={(e) => setMostrarSla(e.target.checked)}>
            Mostrar metas de prazo
          </Interruptor>
          <Interruptor checked={mostrarEncerrados} onChange={(e) => setMostrarEncerrados(e.target.checked)}>
            Mostrar encerrados
          </Interruptor>
          {barra !== undefined && <div className="flex flex-wrap items-center gap-2 md:ml-auto">{barra}</div>}
        </div>
        <p className="sr-only" aria-live="polite">
          {carregando && dados === null ? "Carregando…" : `${total} ${total === 1 ? "prazo" : "prazos"} na janela`}
        </p>
      </div>

      <details className="text-xs text-texto-fraco">
        <summary className="inline-flex cursor-pointer items-center gap-1 rounded-campo px-1 py-0.5 font-semibold hover:text-texto">
          Legenda
        </summary>
        <ul aria-label="Legenda" className="m-0 mt-1 flex list-none flex-wrap items-center gap-x-4 gap-y-1 p-0">
          {(["externo", "interno", "sla"] as const)
            .filter((t) => t !== "sla" || mostrarSla)
            .map((t) => {
              const Icone = ICONE_TIPO[t];
              return (
                <li key={t} className="inline-flex items-center gap-1">
                  <Icone aria-hidden="true" focusable="false" size={12} />
                  {DESCRICAO_TIPO_PRAZO[t]}
                  <span className="text-texto-fraco">
                    {t === "externo" ? " (filete azul à esquerda)" : t === "sla" ? " (borda tracejada)" : ""}
                  </span>
                </li>
              );
            })}
        </ul>
      </details>

      {falha && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
      {dados?.truncado && (
        <Alert variante="atencao">
          Há mais prazos do que cabem nesta janela. Refine os filtros ou mude para a escala Semana para ver o resto.
        </Alert>
      )}
      {dados && !dados.calendario_confirmado && (
        <Alert variante="neutro">
          O calendário oficial ainda não foi carregado para parte deste período: feriados e pontos facultativos podem
          estar faltando. Nenhum dia é presumido.
        </Alert>
      )}

      <div className="flex min-w-0 flex-col gap-3 xl:flex-row xl:items-start">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
      {dados === null && !falha ? (
        <Carregando>
          <Esqueleto className="h-96 w-full" />
        </Carregando>
      ) : (
        <div
          ref={grade}
          role="grid"
          aria-label={`Prazos de ${titulo}`}
          aria-busy={carregando}
          onKeyDown={aoTeclarNaGrade}
          className={cn("min-w-0 overflow-hidden rounded-painel border border-borda-cartao bg-superficie", carregando && "opacity-70")}
        >
          {larga && (
            <div role="row" className="grid grid-cols-7 border-b border-borda-cartao bg-trilho">
              {DIAS_ABREVIADOS.map((d, i) => (
                <span key={d} role="columnheader" className="etiqueta px-2 py-1.5 text-texto-fraco">
                  <span aria-hidden="true">{d}</span>
                  <span className="sr-only">{DIAS_LONGOS[i]}</span>
                </span>
              ))}
            </div>
          )}
          {janela.semanas.map((semana) => (
            <div
              key={paraIso(semana[0] as Dia)}
              role="row"
              className={cn(larga ? "grid grid-cols-7" : "flex flex-col")}
            >
              {semana.map((dia, indice) => {
                const iso = paraIso(dia);
                const chips = chipsPorDia.get(iso) ?? [];
                const doDia = feriados.get(iso) ?? [];
                const ehHoje = igual(dia, diaDeHoje);
                const foraDoMes = escala === "mes" && dia.m !== foco.m;
                const ehFoco = igual(dia, foco);
                // Em tela estreita só entram os dias com alguma coisa (prazo, feriado) e o de hoje.
                if (!larga && chips.length === 0 && doDia.length === 0 && !ehHoje) return null;
                const visiveis = chips.slice(0, limiteDeChips);
                const resto = chips.length - visiveis.length;
                const rotulo = [
                  `${dataPorExtenso(dia)}, ${DIAS_LONGOS[indice]}`,
                  ehHoje ? "hoje" : null,
                  ...doDia.map(rotuloDoFeriado),
                  chips.length > 0 ? `${chips.length} ${chips.length === 1 ? "prazo" : "prazos"}` : null,
                ]
                  .filter((p): p is string => p !== null)
                  .join(", ");
                return (
                  <div
                    key={iso}
                    role="gridcell"
                    aria-selected={diaAberto !== null && igual(dia, diaAberto)}
                    className={cn(
                      "flex min-w-0 flex-col gap-1 border-b border-borda p-1.5",
                      larga && "border-r border-borda last:border-r-0",
                      larga && (escala === "semana" ? "min-h-72" : "min-h-28"),
                      foraDoMes ? "bg-canvas" : indice >= 5 ? "bg-trilho" : doDia.length > 0 && "bg-cartao",
                    )}
                  >
                    <button
                      type="button"
                      data-dia={iso}
                      tabIndex={ehFoco ? 0 : -1}
                      aria-label={rotulo}
                      aria-current={ehHoje ? "date" : undefined}
                      aria-expanded={larga ? diaAberto !== null && igual(dia, diaAberto) : undefined}
                      aria-controls={larga ? idPainel : undefined}
                      onClick={() => (larga ? abrirDia(dia) : irPara(dia))}
                      className={cn(
                        "inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-campo border px-1.5 py-0.5 text-sm tabular-nums transicao hover:border-borda-campo",
                        "border-transparent",
                        ehHoje && "font-bold",
                        foraDoMes && "text-texto-fraco",
                      )}
                    >
                      {!larga && <span className="font-medium">{DIAS_ABREVIADOS[indice]}</span>}
                      <span
                        aria-hidden="true"
                        className={cn(ehHoje && "rounded-campo bg-acento px-1.5 text-sobre-acento")}
                      >
                        {dia.d}
                      </span>
                      {(dia.d === 1 || !larga) && (
                        <span aria-hidden="true" className="etiqueta text-texto-fraco">
                          {(MESES[dia.m] ?? "").slice(0, 3)}
                        </span>
                      )}
                    </button>
                    {doDia.map((f) => (
                      <Dica key={f.data + f.descricao} content={rotuloDoFeriado(f)} className="flex w-full min-w-0">
                        <span className="etiqueta block w-full truncate text-texto-fraco">
                          {rotuloDoFeriado(f)}
                        </span>
                      </Dica>
                    ))}
                    {visiveis.length > 0 && (
                      <ul className="m-0 flex list-none flex-col gap-1 p-0">
                        {visiveis.map((chip) => (
                          <li key={chip.chave} className="min-w-0">
                            <ChipDePrazo chip={chip} aoAbrir={aoAbrir} semFoco={larga} />
                          </li>
                        ))}
                      </ul>
                    )}
                    {resto > 0 && (
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={`Ver os ${chips.length} prazos de ${dataPorExtenso(dia)}`}
                        onClick={() => abrirDia(dia)}
                        className="w-fit cursor-pointer rounded-campo border border-transparent px-1.5 py-0.5 text-xs font-semibold text-texto-fraco transicao hover:border-borda-campo hover:text-texto"
                      >
                        +{resto} mais
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          {!larga && total === 0 && (dados?.feriados.length ?? 0) === 0 && (
            <p className="m-0 p-4 text-center text-sm text-texto-fraco">Nenhum prazo nesta janela.</p>
          )}
        </div>
      )}

      {larga && diaAberto !== null && (
        <section
          ref={painel}
          id={idPainel}
          tabIndex={-1}
          aria-labelledby={`${idPainel}-titulo`}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              fecharDia();
            }
          }}
          className="rounded-painel border border-borda-campo bg-superficie p-3 outline-none focus-visible:ring-2 focus-visible:ring-foco"
        >
          <div className="mb-2 flex items-start justify-between gap-2">
            <h3 id={`${idPainel}-titulo`} className="m-0 text-base font-semibold">
              {DIAS_LONGOS[diaDaSemana(diaAberto)]}, {dataPorExtenso(diaAberto)}
              {igual(diaAberto, diaDeHoje) ? " (hoje)" : ""}
            </h3>
            <Button variante="fantasma" tamanho="compacto" aria-label="Fechar o dia" onClick={fecharDia}>
              <X aria-hidden="true" focusable="false" size={16} />
            </Button>
          </div>
          {feriadosDoDiaAberto.map((f) => (
            <p key={f.data + f.descricao} className="m-0 mb-2 text-sm">
              <strong>{rotuloDoFeriado(f)}</strong>
              <span className="text-texto-fraco">
                {" "}
                · {f.abrangencia.replace("_", " ")} · <LinkDaFonte feriado={f} />
              </span>
            </p>
          ))}
          {doDiaAberto.length === 0 ? (
            <p className="m-0 text-sm text-texto-fraco">Nenhum prazo neste dia.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {doDiaAberto.map((chip) => (
                <li key={chip.chave}>
                  <ChipDePrazo chip={chip} aoAbrir={aoAbrir} semFoco={false} completo />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      </div>

      <GavetaSemPrazo
        cliente={cliente}
        areaId={areaId}
        filtros={filtros}
        total={dados?.sem_prazo_total ?? null}
        aoAbrir={aoAbrir}
        recarga={recarga}
        larga={larga}
        lateral={painelLateral}
      />
      </div>
    </section>
  );
}

/**
 * "Sem prazo (N)": os abertos sem prazo interno nem externo, para nada sumir do radar. Fechada por padrão; ao abrir,
 * busca a primeira página e "Carregar mais" segue o cursor. O total vem da própria consulta da janela (mesmos filtros).
 */
function GavetaSemPrazo({
  cliente,
  areaId,
  filtros,
  total,
  aoAbrir,
  recarga,
  larga,
  lateral,
}: {
  cliente: ClienteMesa;
  areaId: string;
  filtros: FiltrosQuadro;
  total: number | null;
  aoAbrir: (id: string) => void;
  recarga: number;
  larga: boolean;
  /** A partir de 1280px: painel de 17rem ao lado da grade, aberto por padrão (a pessoa ainda pode recolher). */
  lateral: boolean;
}) {
  const id = useId();
  const rotulosDeArea = useContext(RotulosDeArea); // só no modo "Todas as áreas"
  const [escolha, setEscolha] = useState<boolean | null>(null);
  const aberta = escolha ?? lateral;
  const setAberta = (f: (v: boolean) => boolean) => setEscolha(f(aberta));
  const [itens, setItens] = useState<CardLista[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [falha, setFalha] = useState<Falha | null>(null);
  const escopo = JSON.stringify([areaId, filtros]);

  useEffect(() => {
    if (!aberta) return;
    let vivo = true;
    setCarregando(true);
    setFalha(null);
    void cliente.semPrazo({ areaId, filtros, limite: POR_PAGINA_SEM_PRAZO }).then((r) => {
      if (!vivo) return;
      setCarregando(false);
      if (!r.ok) {
        setFalha(r);
        setItens([]);
        setCursor(null);
        return;
      }
      setItens(r.dados.itens);
      setCursor(r.dados.proximo_cursor);
    });
    return () => {
      vivo = false;
    };
    // `filtros` entra pelo `escopo`; recarga: algo foi salvo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aberta, cliente, areaId, escopo, recarga]);

  async function carregarMais() {
    if (!cursor) return;
    setCarregando(true);
    const r = await cliente.semPrazo({ areaId, filtros, limite: POR_PAGINA_SEM_PRAZO, cursor });
    setCarregando(false);
    if (!r.ok) {
      setFalha(r);
      return;
    }
    setItens((atual) => [...atual, ...r.dados.itens]);
    setCursor(r.dados.proximo_cursor);
  }

  return (
    <section
      aria-labelledby={`${id}-titulo`}
      className="min-w-0 rounded-painel border border-borda-cartao bg-superficie xl:w-[17rem] xl:shrink-0"
    >
      <h3 id={`${id}-titulo`} className="m-0">
        <button
          type="button"
          aria-expanded={aberta}
          aria-controls={`${id}-lista`}
          onClick={() => setAberta((v) => !v)}
          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-painel border border-transparent px-3 py-2 text-left text-sm font-semibold transicao hover:border-borda-campo"
        >
          <span>
            Sem prazo{" "}
            <span className="font-normal text-texto-fraco tabular-nums">
              ({total === null ? "…" : total})
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            focusable="false"
            size={16}
            className={cn("shrink-0 text-texto-fraco transition-transform", aberta && "rotate-180")}
          />
        </button>
      </h3>
      {aberta && (
        <div id={`${id}-lista`} className="border-t border-borda px-3 py-2">
          {falha && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
          {carregando && itens.length === 0 && (
            <Carregando>
              <Esqueleto className="h-8 w-full" />
            </Carregando>
          )}
          {!carregando && itens.length === 0 && !falha && (
            <p className="m-0 py-2 text-sm text-texto-fraco">Nenhum card sem prazo.</p>
          )}
          <ul className={cn("m-0 grid list-none gap-1.5 p-0", larga && !lateral && "sm:grid-cols-2 lg:grid-cols-3")}>
            {itens.map((c) => (
              <li key={c.id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => aoAbrir(c.id)}
                  aria-label={`${c.titulo}, ${ROTULO_STATUS[c.status]}, prioridade ${ROTULO_PRIORIDADE[c.prioridade].toLowerCase()}${c.confidencialidade === "restrito" ? ", restrito" : ""}${rotulosDeArea ? `, área ${rotulosDeArea.get(c.area_id) ?? "outra"}` : ""}`}
                  className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-campo border border-borda-cartao bg-cartao px-2 py-1.5 text-left text-sm transicao hover:border-texto"
                >
                  <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", PONTO_DO_STATUS[c.status])} />
                  <span aria-hidden="true" className="line-clamp-2 min-w-0 flex-1 leading-snug break-words">
                    {c.titulo}
                  </span>
                  {rotulosDeArea && (
                    <span aria-hidden="true" data-area-do-card="" className="etiqueta shrink-0 text-texto-fraco">
                      {rotulosDeArea.get(c.area_id) ?? "Outra área"}
                    </span>
                  )}
                  {c.confidencialidade === "restrito" && (
                    <Lock aria-hidden="true" focusable="false" size={12} className="shrink-0 text-texto-fraco" />
                  )}
                  <span aria-hidden="true" className="etiqueta shrink-0 text-texto-fraco max-xl:inline xl:hidden">
                    {ROTULO_STATUS[c.status]}
                  </span>
                  {c.responsavel_nome && (
                    <Avatar
                      nome={c.responsavel_nome}
                      tamanho="pequeno"
                      decorativo
                      usuarioId={c.responsavel_id ?? undefined}
                      versao={c.responsavel_avatar_versao}
                    />
                  )}
                </button>
              </li>
            ))}
          </ul>
          {cursor && (
            <Button variante="fantasma" tamanho="compacto" className="mt-2" disabled={carregando} onClick={() => void carregarMais()}>
              Carregar mais
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
