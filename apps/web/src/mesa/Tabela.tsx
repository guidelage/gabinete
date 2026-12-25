import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronUp, GripVertical, Landmark, ListChecks, Lock } from "lucide-react";
import { useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { useRegistrarComandos, type Comando } from "../components/ui/comandos";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Interruptor } from "../components/ui/interruptor";
import { cn } from "../lib/cn";
import { STATUS, type CardLista, type ClienteMesa, type Falha, type FiltrosQuadro, type Status } from "./api";
import {
  CLASSE_PRIORIDADE,
  PONTO_DO_STATUS,
  PONTO_PRIORIDADE,
  ROTULO_PRIORIDADE,
  ROTULO_STATUS,
  dataCurta,
  dataHora,
  prazoRelativo,
  sinalDePrazo,
  tempoRelativo,
} from "./regras";
import { RotulosDeArea } from "./rotulo-area";
import { ordenarCards, proximaOrdenacao, type ColunaOrdenavel, type Ordenacao } from "./tabela-ordenacao";
import { Dica } from "../components/ui/Dica";

export const POR_PAGINA_TABELA = 50;
/** Sem os encerrados: a tabela abre no trabalho em curso. */
export const STATUS_ABERTOS: readonly Status[] = STATUS.filter((s) => s !== "concluido" && s !== "cancelado");
/** Etiquetas sob o título: só os nomes, em cinza, até 3 e "+N" (a cor delas mora no detalhe e no cartão). */
const ETIQUETAS_VISIVEIS = 3;
const CABECALHO = "etiqueta sticky top-0 z-10 border-b border-borda-cartao bg-trilho px-3 py-2 text-left font-semibold text-texto-fraco";
const CELULA = "border-b border-borda px-3 py-2 align-top";

interface AlcasDaLinha {
  titulo: string;
  podeSubir: boolean;
  podeDescer: boolean;
  aoSubir: () => void;
  aoDescer: () => void;
}

const ACESSIBILIDADE_DND = {
  screenReaderInstructions: {
    draggable: "Para reordenar, pressione Espaço, mova com as setas e pressione Espaço de novo para soltar. Esc cancela.",
  },
  announcements: {
    onDragStart: () => "Card pego.",
    onDragOver: () => undefined,
    onDragEnd: () => "Card solto.",
    onDragCancel: () => "Reordenação cancelada.",
  },
};

const BOTAO_ORDEM =
  "inline-flex size-6 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent p-0 text-texto-fraco transicao hover:text-texto disabled:cursor-default disabled:opacity-40";

/**
 * Linha da tabela. Na ordem manual ela é ordenável (@dnd-kit) e ganha a primeira célula com a alça de arraste (teclado:
 * Espaço pega, setas movem, Espaço solta) e os botões Subir e Descer; fora dela é uma linha comum.
 */
function Linha({
  id,
  manual,
  alcas,
  aoAbrir,
  children,
}: {
  id: string;
  manual: boolean;
  alcas: AlcasDaLinha;
  aoAbrir: () => void;
  children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: !manual,
  });
  return (
    <tr
      ref={setNodeRef}
      style={manual ? { transform: CSS.Translate.toString(transform), transition } : undefined}
      onClick={aoAbrir}
      data-arrastando={isDragging ? "" : undefined}
      className={cn(
        "cursor-pointer transicao hover:bg-selecao [&:last-child>td]:border-b-0",
        isDragging && "relative z-10 bg-selecao shadow-cartao-alta",
      )}
    >
      {manual && (
        <td className={cn(CELULA, "w-24 whitespace-nowrap")} onClick={(e) => e.stopPropagation()}>
          <span className="inline-flex items-center gap-0.5">
            <button
              ref={setActivatorNodeRef}
              type="button"
              className={cn(BOTAO_ORDEM, "cursor-grab touch-none")}
              {...attributes}
              {...listeners}
              aria-label={`Arrastar para reordenar: ${alcas.titulo}`}
            >
              <GripVertical aria-hidden="true" focusable="false" size={14} />
            </button>
            <button type="button" className={BOTAO_ORDEM} disabled={!alcas.podeSubir} onClick={alcas.aoSubir} aria-label={`Subir: ${alcas.titulo}`}>
              <ChevronUp aria-hidden="true" focusable="false" size={14} />
            </button>
            <button type="button" className={BOTAO_ORDEM} disabled={!alcas.podeDescer} onClick={alcas.aoDescer} aria-label={`Descer: ${alcas.titulo}`}>
              <ChevronDown aria-hidden="true" focusable="false" size={14} />
            </button>
          </span>
        </td>
      )}
      {children}
    </tr>
  );
}

/** O contexto de arrasto só existe na ordem manual (fora dela a tabela não leva nada do @dnd-kit, nem `style`). */
function ArrastoDaTabela({
  ativo,
  sensores,
  aoSoltar,
  children,
}: {
  ativo: boolean;
  sensores: ReturnType<typeof useSensors>;
  aoSoltar: (e: DragEndEvent) => void;
  children: ReactNode;
}) {
  if (!ativo) return <>{children}</>;
  return (
    <DndContext sensors={sensores} collisionDetection={closestCenter} onDragEnd={aoSoltar} accessibility={ACESSIBILIDADE_DND}>
      {children}
    </DndContext>
  );
}

/** Cabeçalho ordenável: um botão (teclado e leitor de tela) com a seta da ordem atual e `aria-sort` na célula. */
function Cab({
  coluna,
  ordenacao,
  aoOrdenar,
  children,
  className,
}: {
  coluna: ColunaOrdenavel;
  ordenacao: Ordenacao | null;
  aoOrdenar: (c: ColunaOrdenavel) => void;
  children: string;
  className?: string;
}) {
  const ativa = ordenacao?.coluna === coluna ? ordenacao.sentido : null;
  const Seta = ativa === "asc" ? ArrowUp : ativa === "desc" ? ArrowDown : ArrowUpDown;
  return (
    <th scope="col" className={cn(CABECALHO, className)} aria-sort={ativa === "asc" ? "ascending" : ativa === "desc" ? "descending" : "none"}>
      <Dica content={
          ativa === "asc"
            ? "Ordenado do menor ao maior; clique para inverter"
            : ativa === "desc"
              ? "Ordenado do maior ao menor; clique para limpar"
              : "Clique para ordenar"
        }>
        <button
          type="button"
          onClick={() => aoOrdenar(coluna)}
          className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 font-[inherit] text-inherit hover:text-texto"
        >
          {children}
          <Seta aria-hidden="true" focusable="false" size={12} className={cn(ativa === null && "opacity-40")} />
        </button>
      </Dica>
    </th>
  );
}

interface TabelaProps {
  cliente: ClienteMesa;
  areaId: string;
  filtros: FiltrosQuadro;
  aoAbrir: (id: string) => void;
  /** Muda quando algo foi salvo (detalhe, novo card): a tabela pede a primeira página de novo. */
  recarga: number;
}

/**
 * Visão em tabela da área (alternador "Quadro | Tabela"). Usa GET /mesa/cards com os MESMOS filtros do quadro, sob a
 * RLS, na ordem do servidor (mais novos primeiro) e "Carregar mais" pelo cursor. Clicar no cabeçalho ordena por aquela
 * coluna, como numa planilha (crescente, decrescente, sem ordenação), sobre os cards já carregados; a "Ordem manual"
 * (alça, Subir e Descer) é outro modo: ligá-la limpa a coluna ordenada, e ordenar por coluna a desliga.
 * Título fluido em até 2 linhas com as etiquetas em cinza logo abaixo; célula vazia é vazia (só o leitor de tela ouve
 * "Sem prazo"); prazo e atividade em palavras, com a data exata no title; cabeçalho preso ao rolar. Encerrados ficam
 * fora até ligar o interruptor. A linha inteira abre o detalhe; para o teclado, o título é um botão. Só o contêiner rola.
 */
export function Tabela({ cliente, areaId, filtros, aoAbrir, recarga }: TabelaProps) {
  const id = useId();
  const [itens, setItens] = useState<CardLista[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [encerrados, setEncerrados] = useState(false);
  const [manual, setManual] = useState(false);
  const [ordenacao, setOrdenacao] = useState<Ordenacao | null>(null);
  const [releitura, setReleitura] = useState(0);
  const [avisoOrdem, setAvisoOrdem] = useState("");
  const [falhaOrdem, setFalhaOrdem] = useState(false);
  const reordenando = useRef(false);
  const sensores = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const rotulosDeArea = useContext(RotulosDeArea); // só no modo "Todas as áreas"

  const status = encerrados ? STATUS : STATUS_ABERTOS;

  // Paleta (Ctrl+K): abrir qualquer card que a tabela já carregou. `aoAbrir` muda a cada desenho de quem monta a tela:
  // fica num ref para a lista só refazer quando os cards mudam (senão registraria de novo a cada desenho).
  const abrirRef = useRef(aoAbrir);
  abrirRef.current = aoAbrir;
  const comandos = useMemo<Comando[]>(
    () =>
      itens.map((c) => ({
        id: `card-${c.id}`,
        rotulo: c.titulo,
        grupo: "Cards",
        palavras: ROTULO_STATUS[c.status],
        executar: () => abrirRef.current(c.id),
      })),
    [itens],
  );
  useRegistrarComandos("tabela", comandos);

  useEffect(() => {
    let vivo = true;
    setCarregando(true);
    setFalha(null);
    const lista = encerrados ? STATUS : STATUS_ABERTOS;
    void cliente
      .cards({ areaId, status: lista, limite: POR_PAGINA_TABELA, cursor: null, filtros, ...(manual ? { ordenar: "posicao" as const } : {}) })
      .then((r) => {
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
  }, [cliente, areaId, filtros, encerrados, manual, releitura, recarga]); // recarga: algo foi salvo, relê a primeira página

  async function carregarMais() {
    if (!cursor) return;
    setCarregando(true);
    const r = await cliente.cards({
      areaId,
      status,
      limite: POR_PAGINA_TABELA,
      cursor,
      filtros,
      ...(manual ? { ordenar: "posicao" as const } : {}),
    });
    setCarregando(false);
    if (!r.ok) {
      setFalha(r);
      return;
    }
    setItens((atual) => [...atual, ...r.dados.itens]);
    setCursor(r.dados.proximo_cursor);
  }

  /**
   * Aplica a nova ordem na hora e confirma no servidor (`POST /mesa/cards/{id}/mover` com `posicao`, que chama
   * `mesa.posicionar`). A posição é a do card entre os de MESMO status (a ordem manual é por coluna do quadro). Se o
   * servidor recusar, a lista volta ao que era e o leitor de tela é avisado.
   */
  async function aplicarOrdem(nova: CardLista[], card: CardLista) {
    if (reordenando.current) return;
    const anterior = itens;
    const posicao = nova.filter((c) => c.status === card.status).findIndex((c) => c.id === card.id);
    reordenando.current = true;
    setFalhaOrdem(false);
    setItens(nova);
    setAvisoOrdem(`"${card.titulo}" movido para a posição ${posicao + 1} em ${ROTULO_STATUS[card.status]}.`);
    const r = await cliente.mover(card.id, { para: card.status, versao: card.versao, posicao });
    reordenando.current = false;
    if (r.ok) {
      setItens((atual) => atual.map((c) => (c.id === card.id ? { ...c, versao: r.dados.versao, ordem: r.dados.ordem } : c)));
      return;
    }
    setItens(anterior);
    setFalhaOrdem(true);
    setAvisoOrdem(`"${card.titulo}" voltou para a posição anterior: não foi possível reordenar.`);
    if (r.codigo === "versao_desatualizada" || r.status === 404) setReleitura((n) => n + 1);
  }

  /** Sobe (-1) ou desce (+1) o card até o vizinho mais próximo de mesmo status. */
  function passo(card: CardLista, sentido: -1 | 1) {
    const i = itens.findIndex((c) => c.id === card.id);
    let j = i + sentido;
    while (j >= 0 && j < itens.length && itens[j]?.status !== card.status) j += sentido;
    if (i < 0 || j < 0 || j >= itens.length) return;
    void aplicarOrdem(arrayMove(itens, i, j), card);
  }

  function aoSoltar(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const de = itens.findIndex((c) => c.id === active.id);
    const para = itens.findIndex((c) => c.id === over.id);
    const card = itens[de];
    if (!card || para < 0) return;
    if (itens[para]?.status !== card.status) {
      setAvisoOrdem(`A ordem vale dentro do mesmo status: "${card.titulo}" ficou onde estava.`);
      return;
    }
    void aplicarOrdem(arrayMove(itens, de, para), card);
  }

  const visiveis = useMemo(
    () => ordenarCards(itens, ordenacao, (c) => rotulosDeArea?.get(c.area_id) ?? ""),
    [itens, ordenacao, rotulosDeArea],
  );
  const idsOrdenaveis = useMemo(() => itens.map((c) => c.id), [itens]);

  function ordenarPor(coluna: ColunaOrdenavel) {
    setManual(false); // a coluna manda: a ordem manual só existe sem ordenação por coluna
    setOrdenacao((atual) => proximaOrdenacao(atual, coluna));
  }
  function alternarManual(ligado: boolean) {
    if (ligado) setOrdenacao(null); // ligar a ordem manual limpa a coluna ordenada
    setManual(ligado);
  }
  const temAnterior = (c: CardLista, i: number, sentido: -1 | 1) => {
    for (let j = i + sentido; j >= 0 && j < itens.length; j += sentido) if (itens[j]?.status === c.status) return true;
    return false;
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {/* Barra de ações: um contador só, à esquerda; o interruptor à direita. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="m-0 mr-auto text-sm text-texto-fraco tabular-nums" aria-live="polite">
          {carregando && itens.length === 0
            ? "Carregando…"
            : `${itens.length} ${itens.length === 1 ? "card" : "cards"}${cursor ? " carregados (há mais)" : ""}`}
        </p>
        <Interruptor checked={manual} onChange={(e) => alternarManual(e.target.checked)}>
          Ordem manual
        </Interruptor>
        <Interruptor checked={encerrados} onChange={(e) => setEncerrados(e.target.checked)}>
          Mostrar encerrados
        </Interruptor>
      </div>
      {ordenacao && (
        <p className="m-0 text-xs text-texto-fraco" data-aviso-ordenacao="">
          Ordenado por coluna{cursor ? " só entre os cards já carregados" : ""}. Ligar a "Ordem manual" limpa esta ordenação.
        </p>
      )}
      <p role="status" className="sr-only">
        {avisoOrdem}
      </p>
      {falhaOrdem && <Alert variante="perigo">Não foi possível reordenar o card. A ordem anterior foi restaurada.</Alert>}

      {falha && <Alert variante="perigo">Não foi possível carregar a tabela. Tente de novo.</Alert>}

      {/* Só este contêiner rola (na horizontal em tela estreita; na vertical, com o cabeçalho preso), nunca a página. */}
      <ArrastoDaTabela ativo={manual} sensores={sensores} aoSoltar={aoSoltar}>
      <div className="relative max-h-[calc(100dvh-15rem)] min-h-40 min-w-0 overflow-x-auto overflow-y-auto rounded-painel border border-borda-cartao bg-cartao">
        <table aria-describedby={`${id}-desc`} className="w-full min-w-[56rem] border-separate border-spacing-0 text-left text-sm">
          <caption id={`${id}-desc`} className="sr-only">
            {rotulosDeArea ? "Cards de todas as áreas" : "Cards da área"} em tabela, {manual ? "na ordem manual (arraste a alça ou use Subir e Descer)" : ordenacao ? "ordenados pela coluna escolhida; use o botão do cabeçalho para mudar" : "dos mais novos para os mais antigos"}. Ative a linha ou o título para abrir o card.
          </caption>
          <thead>
            <tr>
              {manual && (
                <th scope="col" className={cn(CABECALHO, "w-24")}>
                  Ordem
                </th>
              )}
              <Cab coluna="titulo" ordenacao={ordenacao} aoOrdenar={ordenarPor} className="min-w-[22rem]">Título</Cab>
              {rotulosDeArea && (
                <Cab coluna="area" ordenacao={ordenacao} aoOrdenar={ordenarPor}>Área</Cab>
              )}
              <Cab coluna="status" ordenacao={ordenacao} aoOrdenar={ordenarPor}>Status</Cab>
              <Cab coluna="prioridade" ordenacao={ordenacao} aoOrdenar={ordenarPor}>Prioridade</Cab>
              <Cab coluna="responsavel" ordenacao={ordenacao} aoOrdenar={ordenarPor}>Responsável</Cab>
              <Cab coluna="prazo" ordenacao={ordenacao} aoOrdenar={ordenarPor}>Prazo</Cab>
              <Cab coluna="checklist" ordenacao={ordenacao} aoOrdenar={ordenarPor}>Checklist</Cab>
              <Cab coluna="atividade" ordenacao={ordenacao} aoOrdenar={ordenarPor}>Atividade</Cab>
            </tr>
          </thead>
          <tbody>
            <SortableContext items={idsOrdenaveis} strategy={verticalListSortingStrategy} disabled={!manual}>
            {visiveis.map((c, indice) => {
              const nome = c.responsavel_id === null ? null : (c.responsavel_nome ?? "Responsável definido");
              const sobra = c.etiquetas.length - ETIQUETAS_VISIVEIS;
              const encerrado = c.status === "concluido" || c.status === "cancelado";
              const sinal = sinalDePrazo(c);
              const relativo = encerrado ? "" : prazoRelativo(sinal?.data ?? null);
              const completo = c.checklist_total > 0 && c.checklist_feitos === c.checklist_total;
              return (
                <Linha
                  key={c.id}
                  id={c.id}
                  manual={manual}
                  aoAbrir={() => aoAbrir(c.id)}
                  alcas={{
                    titulo: c.titulo,
                    podeSubir: !carregando && temAnterior(c, indice, -1),
                    podeDescer: !carregando && temAnterior(c, indice, 1),
                    aoSubir: () => passo(c, -1),
                    aoDescer: () => passo(c, 1),
                  }}
                >
                  <td className={cn(CELULA, "min-w-[22rem] max-w-[34rem]")}>
                    <button
                      type="button"
                      className="line-clamp-2 cursor-pointer border-0 bg-transparent p-0 text-left font-semibold text-texto hover:underline"
                    >
                      {c.confidencialidade === "restrito" && (
                        <Dica content="Restrito">
                          <span className="mr-1 inline-flex align-[-1px] text-texto-fraco">
                            <Lock aria-hidden="true" focusable="false" size={12} />
                            <span className="sr-only">Restrito. </span>
                          </span>
                        </Dica>
                      )}
                      {c.titulo}
                    </button>
                    {c.etiquetas.length > 0 && (
                      <Dica content={c.etiquetas.map((e) => e.nome).join(", ")} className="flex w-full min-w-0">
                        <span className="mt-0.5 block w-full truncate text-xs text-texto-fraco">
                          <span className="sr-only">Etiquetas: </span>
                          {c.etiquetas
                            .slice(0, ETIQUETAS_VISIVEIS)
                            .map((e) => e.nome)
                            .join(" · ")}
                          {sobra > 0 && (
                            <span className="tabular-nums">
                              {" "}
                              +{sobra}
                              <span className="sr-only"> {sobra === 1 ? "etiqueta" : "etiquetas"}</span>
                            </span>
                          )}
                        </span>
                      </Dica>
                    )}
                  </td>
                  {rotulosDeArea && (
                    <td className={cn(CELULA, "whitespace-nowrap text-texto-fraco")} data-area-do-card="">
                      {rotulosDeArea.get(c.area_id) ?? "Outra área"}
                    </td>
                  )}
                  <td className={cn(CELULA, "whitespace-nowrap")}>
                    <span className="inline-flex items-center gap-2">
                      <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", PONTO_DO_STATUS[c.status])} />
                      {ROTULO_STATUS[c.status]}
                    </span>
                  </td>
                  <td className={cn(CELULA, "whitespace-nowrap")}>
                    <span className={cn("etiqueta inline-flex items-center gap-1.5 rounded-pilula border px-2.5 py-0.5 text-xs font-medium", CLASSE_PRIORIDADE[c.prioridade])}>
                      <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", PONTO_PRIORIDADE[c.prioridade])} />
                      {ROTULO_PRIORIDADE[c.prioridade]}
                    </span>
                  </td>
                  <td className={CELULA}>
                    <span className="flex items-center gap-1.5">
                      <Avatar
                        nome={nome}
                        usuarioId={c.responsavel_id}
                        versao={c.responsavel_avatar_versao}
                        decorativo={nome !== null}
                      />
                      <span className={cn("truncate", nome === null && "text-texto-fraco")}>
                        {nome ?? "Sem responsável"}
                      </span>
                    </span>
                  </td>
                  <td className={cn(CELULA, "whitespace-nowrap tabular-nums")}>
                    {/* Célula vazia é vazia: sem prazo nem SLA só o leitor de tela ouve. */}
                    {sinal === null ? (
                      <span className="sr-only">Sem prazo</span>
                    ) : (
                      <Dica content={sinal.frase}>
                        <span className="inline-flex items-baseline gap-1.5">
                          <span
                            className={cn(
                              sinal.nivel === "perigo" && "rounded-campo border border-perigo bg-perigo-suave px-1.5 font-medium text-perigo",
                              sinal.nivel === "atencao" && "rounded-campo border border-destaque px-1.5 font-medium text-texto",
                            )}
                          >
                            <span aria-hidden="true" className="inline-flex items-center gap-1">
                              {sinal.origem === "externo" && <Landmark focusable="false" size={12} />}
                              {sinal.origem === "externo" ? "Legal " : ""}
                              {sinal.origem !== "sla" && sinal.data ? dataCurta(sinal.data) : sinal.texto}
                            </span>
                          </span>
                          {relativo && (
                            <span aria-hidden="true" className="text-xs text-texto-fraco">
                              {relativo}
                            </span>
                          )}
                          <span className="sr-only">{sinal.frase}</span>
                        </span>
                      </Dica>
                    )}
                  </td>
                  <td className={cn(CELULA, "whitespace-nowrap")}>
                    {c.checklist_total > 0 ? (
                      <span className={cn("inline-flex items-center gap-1 tabular-nums", completo ? "text-sucesso" : "text-texto-fraco")}>
                        <ListChecks aria-hidden="true" focusable="false" size={12} />
                        {c.checklist_feitos}/{c.checklist_total}
                        <span className="sr-only"> itens do checklist feitos</span>
                      </span>
                    ) : (
                      <span className="sr-only">Sem checklist</span>
                    )}
                  </td>
                  <td className={cn(CELULA, "whitespace-nowrap text-texto-fraco tabular-nums")}>
                    <Dica content={dataHora(c.ultima_atividade_em)} focavel>
                      <time dateTime={c.ultima_atividade_em}>
                        {tempoRelativo(c.ultima_atividade_em)}
                      </time>
                    </Dica>
                  </td>
                </Linha>
              );
            })}
            </SortableContext>
          </tbody>
        </table>
        {carregando && itens.length === 0 && !falha && (
          <Carregando className="flex flex-col gap-2 p-3">
            {Array.from({ length: 6 }, (_, i) => (
              <Esqueleto key={i} className="h-8 w-full" />
            ))}
          </Carregando>
        )}
        {!carregando && itens.length === 0 && !falha && (
          <p className="m-0 px-3 py-6 text-center text-sm text-texto-fraco">Nenhum card com estes filtros.</p>
        )}
      </div>
      </ArrastoDaTabela>

      {cursor && (
        <Button variante="secundaria" tamanho="compacto" className="self-center" disabled={carregando} onClick={() => void carregarMais()}>
          Carregar mais
        </Button>
      )}
    </div>
  );
}
