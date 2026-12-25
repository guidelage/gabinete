import { AlarmClock, CalendarClock, Eye, Landmark, Link2, ListChecks, Lock, MessageSquare, Paperclip, Pause } from "lucide-react";
import type { HTMLAttributes, KeyboardEvent, Ref } from "react";

import { Avatar } from "../components/ui/avatar";
import { cn } from "../lib/cn";
import type { CardLista } from "./api";
import { EtiquetaPilula } from "./EtiquetaPilula";
import { useRotuloDeArea } from "./rotulo-area";
import { nomesDosRevisores } from "./CampoRevisor";
import { CLASSE_PRIORIDADE, PONTO_PRIORIDADE, ROTULO_PRIORIDADE, ROTULO_STATUS, sinalDePrazo } from "./regras";
import { Dica } from "../components/ui/Dica";

interface ItemCardProps {
  card: CardLista;
  mostrarStatus?: boolean;
  aoAbrir: (card: CardLista) => void;
  /** Arrastar e soltar via @dnd-kit/core (PointerSensor): só quando a pessoa pode mover o card. Teclado usa M ou detalhe. */
  arrastavel?: boolean;
  arrastando?: boolean;
  /** Renderização flutuante dentro do DragOverlay: sem interação nem duplicação de data-card-id. */
  emOverlay?: boolean;
  /** Pouso suave após drop otimista ou movimentação pelo menu. */
  recemMovido?: boolean;
  /** Ref e props de ponteiro/ARIA vindos do useDraggable (@dnd-kit/core). */
  dragRef?: Ref<HTMLButtonElement> | undefined;
  dragProps?: HTMLAttributes<HTMLButtonElement> | undefined;
  /** Tecla M no cartão focado: a tela abre o menu "Mover para…". Só passa quando há para onde mover. */
  aoPedirMover?: ((card: CardLista) => void) | undefined;
  /** Id do texto (fora do botão) que diz "Pressione M para mover". */
  descritoPor?: string | undefined;
}

const PILULA = "inline-flex items-center gap-1.5 rounded-pilula border px-2 py-0.5 text-xs font-medium tabular-nums";
/** No cartão, até 2 etiquetas numa linha só; o resto vira "+N" (o nome de todas no title e para o leitor de tela). */
const ETIQUETAS_NO_CARTAO = 2;
/** No máximo 3 sinais coloridos por cartão: alerta de prazo, prioridade forte, etiquetas e (só se sobrar) checklist completo. */
export const MAXIMO_DE_SINAIS = 3;

/** Fora de campo de texto: o atalho de uma tecla só vale quando a pessoa não está digitando. */
function digitando(alvo: EventTarget | null): boolean {
  return alvo instanceof HTMLElement && (alvo.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(alvo.tagName));
}

/**
 * Cartão do quadro em 3 níveis (#40 + #46 @dnd-kit/core + DragOverlay). N1: título com filete lateral de 3px e cadeado
 * "Restrito" inline. N2: prioridade forte, prazo/SLA fundidos, checklist com mini-barra, contadores e avatar.
 * N3: até 2 etiquetas e "+N". Orçamento: no máximo 3 sinais coloridos (`data-sinal`).
 * É um botão: Enter ou clique abrem o detalhe; arrastar por ponteiro ou a tecla M movem entre colunas.
 */
export function ItemCard({
  card,
  mostrarStatus = false,
  aoAbrir,
  arrastavel = false,
  arrastando = false,
  emOverlay = false,
  recemMovido = false,
  dragRef,
  dragProps,
  aoPedirMover,
  descritoPor,
}: ItemCardProps) {
  const sinal = sinalDePrazo(card);
  const rotuloArea = useRotuloDeArea(card.area_id);
  const temEtiquetas = card.etiquetas.length > 0;
  const completo = card.checklist_total > 0 && card.checklist_feitos === card.checklist_total;
  // O checklist completo só vira verde se o orçamento de sinais coloridos (máx. 3) ainda tem folga.
  const usados = (sinal?.nivel ? 1 : 0) + 1 + (temEtiquetas ? 1 : 0);
  const verde = completo && usados < MAXIMO_DE_SINAIS;
  // Nome e foto vêm do próprio card, já resolvidos no banco (core.pessoa): os mesmos em todo lugar.
  const nome = card.responsavel_id === null ? null : (card.responsavel_nome ?? "Responsável definido");
  // O prazo legal tem ícone, palavra ("Legal") e, sem alerta, contorno próprio: a cor nunca é o único sinal.
  const legal = sinal?.origem === "externo";
  const IconeDoPrazo = legal ? Landmark : sinal?.origem === "interno" ? CalendarClock : sinal?.pausado ? Pause : AlarmClock;
  const sobra = card.etiquetas.length - ETIQUETAS_NO_CARTAO;

  function aoTeclar(e: KeyboardEvent<HTMLButtonElement>) {
    dragProps?.onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (!aoPedirMover || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.key.toLowerCase() !== "m") return;
    if (digitando(e.target)) return;
    e.preventDefault();
    aoPedirMover(card);
  }

  return (
    <button
      ref={dragRef}
      type="button"
      {...dragProps}
      data-card-id={emOverlay ? undefined : card.id}
      data-arrastavel={arrastavel ? "true" : undefined}
      onClick={emOverlay ? undefined : () => aoAbrir(card)}
      onKeyDown={emOverlay ? undefined : aoTeclar}
      tabIndex={emOverlay ? -1 : dragProps?.tabIndex}
      aria-roledescription={arrastavel ? "card arrastável" : undefined}
      aria-keyshortcuts={aoPedirMover ? "M" : undefined}
      aria-describedby={aoPedirMover ? descritoPor : undefined}
      className={cn(
        "group relative block w-full cursor-pointer overflow-hidden rounded-painel border border-borda-cartao bg-cartao py-2.5 pr-3 pl-4 text-left text-texto",
        "shadow-cartao transition-[translate,scale,rotate,box-shadow,border-color,opacity,background-color] duration-150 ease-snappy [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:shadow-cartao-alta",
        "active:translate-y-0 active:scale-[0.97] motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:scale-100",
        arrastavel && !emOverlay && "touch-none cursor-grab active:cursor-grabbing",
        arrastando && !emOverlay && "scale-[0.98] border-dashed border-foco/60 bg-selecao/35 opacity-50 shadow-none",
        emOverlay && "cursor-grabbing border-solid border-foco/80 bg-cartao opacity-100 shadow-cartao-alta ring-2 ring-foco/20",
        recemMovido && !emOverlay && "card-pousou border-sucesso/60 ring-2 ring-sucesso/25",
      )}
    >
      {/* Filete lateral de 3px: o mesmo sinal do prazo atrasado ou em atenção (não é um sinal a mais). */}
      {sinal?.nivel && (
        <span
          aria-hidden="true"
          data-sinal="alerta"
          className={cn("absolute inset-y-0 left-0 w-[3px]", sinal.nivel === "perigo" ? "bg-perigo" : "bg-destaque")}
        />
      )}

      {/* Só no modo "Todas as áreas": a área do card, num micro-rótulo discreto acima do título. */}
      {rotuloArea !== null && (
        <span data-area-do-card="" className="etiqueta mb-1 block truncate text-texto-fraco">
          <span className="sr-only">Área: </span>
          {rotuloArea}
        </span>
      )}

      {/* N1: o título. */}
      <span className="line-clamp-2 block text-sm leading-snug font-semibold">
        {card.confidencialidade === "restrito" && (
          <Dica content="Restrito">
            <span className="mr-1 inline-flex align-[-1px] text-texto-fraco">
              <Lock aria-hidden="true" focusable="false" size={12} />
              <span className="sr-only">Restrito. </span>
            </span>
          </Dica>
        )}
        <span data-titulo-card="">{card.titulo}</span>
      </span>

      {/* N2: uma linha de rodapé. */}
      <span className="mt-2 flex items-center gap-x-2 gap-y-1">
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-texto-fraco">
          <span data-sinal="prioridade" className={cn(PILULA, "etiqueta", CLASSE_PRIORIDADE[card.prioridade])}>
            <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", PONTO_PRIORIDADE[card.prioridade])} />
            {ROTULO_PRIORIDADE[card.prioridade]}
          </span>
          {sinal !== null && (
            <Dica content={sinal.frase}>
              <span
                data-sinal={sinal.nivel ? "alerta" : undefined}
                className={cn(
                  "inline-flex items-center gap-1 tabular-nums",
                  legal && sinal.nivel === null && cn(PILULA, "border-borda-campo text-texto"),
                  sinal.nivel === "perigo" && cn(PILULA, "border-perigo bg-perigo-suave text-perigo"),
                  sinal.nivel === "atencao" && cn(PILULA, "border-destaque text-texto"),
                )}
              >
                <IconeDoPrazo aria-hidden="true" focusable="false" size={12} />
                <span aria-hidden="true">{sinal.texto}</span>
                <span className="sr-only">{sinal.frase}</span>
              </span>
            </Dica>
          )}
          {mostrarStatus && <span>{ROTULO_STATUS[card.status]}</span>}
          {card.checklist_total > 0 && (
            <span className={cn("inline-flex items-center gap-1 tabular-nums", verde && "text-sucesso")} data-sinal={verde ? "checklist" : undefined}>
              <ListChecks aria-hidden="true" focusable="false" size={12} />
              {card.checklist_feitos}/{card.checklist_total}
              <progress
                aria-hidden="true"
                max={card.checklist_total}
                value={card.checklist_feitos}
                className={cn("progresso w-6", verde && "completo")}
              />
              <span className="sr-only"> itens do checklist feitos</span>
            </span>
          )}
          {/* Contadores (sem pílula, sem cor): comentários, anexos e links. */}
          {card.comentarios_total > 0 && (
            <Dica content="Comentários">
              <span className="inline-flex items-center gap-0.5 tabular-nums">
                <MessageSquare aria-hidden="true" focusable="false" size={12} />
                {card.comentarios_total}
                <span className="sr-only"> {card.comentarios_total === 1 ? "comentário" : "comentários"}</span>
              </span>
            </Dica>
          )}
          {card.anexos_total > 0 && (
            <Dica content="Anexos">
              <span className="inline-flex items-center gap-0.5 tabular-nums">
                <Paperclip aria-hidden="true" focusable="false" size={12} />
                {card.anexos_total}
                <span className="sr-only"> {card.anexos_total === 1 ? "anexo" : "anexos"}</span>
              </span>
            </Dica>
          )}
          {card.links_total > 0 && (
            <Dica content="Links">
              <span className="inline-flex items-center gap-0.5 tabular-nums">
                <Link2 aria-hidden="true" focusable="false" size={12} />
                {card.links_total}
                <span className="sr-only"> {card.links_total === 1 ? "link" : "links"}</span>
              </span>
            </Dica>
          )}
          {card.tem_descricao && <span className="sr-only">Tem descrição</span>}
        </span>
        <Avatar nome={nome} usuarioId={card.responsavel_id} versao={card.responsavel_avatar_versao} className="ml-auto" />
      </span>

      {/* Só em revisão: quem precisa agir agora. Sem cor, para não gastar o orçamento de sinais. */}
      {card.status === "em_revisao" && Boolean(card.revisores_efetivos?.length) && (
        <span data-revisor-do-card="" className="mt-1.5 flex min-w-0 items-center gap-1 text-xs text-texto-fraco">
          <Eye aria-hidden="true" focusable="false" size={12} className="shrink-0" />
          <span className="truncate">Revisa: {nomesDosRevisores(card.revisores_efetivos ?? [])}</span>
        </span>
      )}

      {/* N3: etiquetas numa linha só. */}
      {temEtiquetas && (
        <span data-sinal="etiquetas" className="mt-2 flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden">
          <span className="sr-only">Etiquetas: </span>
          {card.etiquetas.slice(0, ETIQUETAS_NO_CARTAO).map((e) => (
            <EtiquetaPilula key={e.id} etiqueta={e} compacta className="max-w-[45%] shrink" />
          ))}
          {sobra > 0 && (
            <Dica content={card.etiquetas.map((e) => e.nome).join(", ")} className="shrink-0">
              <span className="shrink-0 text-xs text-texto-fraco tabular-nums">
                +{sobra}
                <span className="sr-only">
                  {" "}
                  {sobra === 1 ? "etiqueta" : "etiquetas"}:{" "}
                  {card.etiquetas
                    .slice(ETIQUETAS_NO_CARTAO)
                    .map((e) => e.nome)
                    .join(", ")}
                </span>
              </span>
            </Dica>
          )}
        </span>
      )}
    </button>
  );
}
