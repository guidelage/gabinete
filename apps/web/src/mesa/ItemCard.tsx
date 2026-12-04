import { AlignLeft, CalendarClock, Link2, ListChecks, Lock, MessageSquare, Paperclip } from "lucide-react";
import type { DragEvent } from "react";

import { Avatar } from "../components/ui/avatar";
import { cn } from "../lib/cn";
import type { CardLista } from "./api";
import { EtiquetaPilula } from "./EtiquetaPilula";
import { SeloSla } from "./SeloSla";
import {
  CLASSE_PRAZO,
  CLASSE_PRIORIDADE,
  ROTULO_PRAZO,
  ROTULO_PRIORIDADE,
  ROTULO_STATUS,
  dataCurta,
  estadoDoPrazo,
} from "./regras";

interface ItemCardProps {
  card: CardLista;
  mostrarStatus?: boolean;
  aoAbrir: (card: CardLista) => void;
  /** Arrastar e soltar: só quando a pessoa pode mover o card. O teclado usa os botões do detalhe. */
  arrastavel?: boolean;
  arrastando?: boolean;
  aoComecarArrastar?: (card: CardLista, e: DragEvent<HTMLButtonElement>) => void;
  aoTerminarArrastar?: () => void;
}

const PILULA = "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums";
/** No cartão, até 3 etiquetas; o resto vira "+N" (o nome de todas no title e para o leitor de tela). */
const ETIQUETAS_NO_CARTAO = 3;

/**
 * Cartão do quadro: título, prioridade com peso de cor, e um rodapé de micro-indicadores (prazo com cor semântica,
 * checklist feitos/total, descrição, restrito) com o avatar do responsável. É um botão: Enter ou clique abrem o
 * detalhe; arrastar move entre colunas (HTML5 nativo, só classes, nada de style=).
 */
export function ItemCard({
  card,
  mostrarStatus = false,
  aoAbrir,
  arrastavel = false,
  arrastando = false,
  aoComecarArrastar,
  aoTerminarArrastar,
}: ItemCardProps) {
  const prazo = estadoDoPrazo(card);
  const checklistCompleto = card.checklist_total > 0 && card.checklist_feitos === card.checklist_total;
  // Nome e foto vêm do próprio card, já resolvidos no banco (core.pessoa): os mesmos em todo lugar.
  const nome = card.responsavel_id === null ? null : (card.responsavel_nome ?? "Responsável definido");
  return (
    <button
      type="button"
      draggable={arrastavel}
      onDragStart={arrastavel ? (e) => aoComecarArrastar?.(card, e) : undefined}
      onDragEnd={arrastavel ? aoTerminarArrastar : undefined}
      onClick={() => aoAbrir(card)}
      aria-roledescription={arrastavel ? "card arrastável" : undefined}
      className={cn(
        "group block w-full cursor-pointer rounded-painel border border-borda-cartao bg-cartao p-3 text-left text-texto",
        "shadow-cartao transition-[translate,scale,box-shadow,border-color,opacity] duration-120 ease-snappy hover:-translate-y-px hover:border-texto-fraco hover:shadow-cartao-alta",
        "active:translate-y-0 active:scale-[0.99] motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:scale-100",
        arrastavel && "cursor-grab active:cursor-grabbing",
        arrastando && "scale-[0.97] opacity-50 shadow-none",
      )}
    >
      <span className="mb-2 flex flex-wrap items-center gap-1.5">
        <span className={cn(PILULA, "etiqueta py-0", CLASSE_PRIORIDADE[card.prioridade])}>
          {ROTULO_PRIORIDADE[card.prioridade]}
        </span>
        {mostrarStatus && (
          <span className={cn(PILULA, "border-borda-cartao text-texto-fraco")}>{ROTULO_STATUS[card.status]}</span>
        )}
        {card.confidencialidade === "restrito" && (
          <span className={cn(PILULA, "border-borda-cartao text-texto-fraco")}>
            <Lock aria-hidden="true" focusable="false" size={11} />
            Restrito
          </span>
        )}
      </span>
      <span className="block text-sm font-semibold leading-snug">{card.titulo}</span>
      {card.etiquetas.length > 0 && (
        <span className="mt-2 flex flex-wrap items-center gap-1">
          <span className="sr-only">Etiquetas: </span>
          {card.etiquetas.slice(0, ETIQUETAS_NO_CARTAO).map((e) => (
            <EtiquetaPilula key={e.id} etiqueta={e} compacta className="max-w-36" />
          ))}
          {card.etiquetas.length > ETIQUETAS_NO_CARTAO && (
            <span
              className="text-xs text-texto-fraco tabular-nums"
              title={card.etiquetas.map((e) => e.nome).join(", ")}
            >
              +{card.etiquetas.length - ETIQUETAS_NO_CARTAO}
              <span className="sr-only">
                {" "}
                {card.etiquetas.length - ETIQUETAS_NO_CARTAO === 1 ? "etiqueta" : "etiquetas"}:{" "}
                {card.etiquetas
                  .slice(ETIQUETAS_NO_CARTAO)
                  .map((e) => e.nome)
                  .join(", ")}
              </span>
            </span>
          )}
        </span>
      )}
      <span className="mt-3 flex items-center justify-between gap-2">
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          {prazo !== null && (
            <span className={cn(PILULA, CLASSE_PRAZO[prazo])}>
              <CalendarClock aria-hidden="true" focusable="false" size={12} />
              {dataCurta(card.prazo_interno)}
              {ROTULO_PRAZO[prazo] && <span className="sr-only"> ({ROTULO_PRAZO[prazo]})</span>}
            </span>
          )}
          <SeloSla {...card} />
          {card.checklist_total > 0 && (
            <span
              className={cn(
                PILULA,
                checklistCompleto ? "border-sucesso bg-sucesso-suave text-sucesso" : "border-borda-cartao text-texto-fraco",
              )}
            >
              <ListChecks aria-hidden="true" focusable="false" size={12} />
              {card.checklist_feitos}/{card.checklist_total}
              <span className="sr-only"> itens do checklist feitos</span>
            </span>
          )}
          {card.tem_descricao && (
            <span className="inline-flex items-center text-texto-fraco" title="Tem descrição">
              <AlignLeft aria-hidden="true" focusable="false" size={14} />
              <span className="sr-only">Tem descrição</span>
            </span>
          )}
          {/* Contadores sutis (sem pílula): comentários e links. O esforço fica fora da face do cartão. */}
          {card.comentarios_total > 0 && (
            <span className="inline-flex items-center gap-0.5 text-xs text-texto-fraco tabular-nums" title="Comentários">
              <MessageSquare aria-hidden="true" focusable="false" size={13} />
              {card.comentarios_total}
              <span className="sr-only"> {card.comentarios_total === 1 ? "comentário" : "comentários"}</span>
            </span>
          )}
          {card.anexos_total > 0 && (
            <span className="inline-flex items-center gap-0.5 text-xs text-texto-fraco tabular-nums" title="Anexos">
              <Paperclip aria-hidden="true" focusable="false" size={13} />
              {card.anexos_total}
              <span className="sr-only"> {card.anexos_total === 1 ? "anexo" : "anexos"}</span>
            </span>
          )}
          {card.links_total > 0 && (
            <span className="inline-flex items-center gap-0.5 text-xs text-texto-fraco tabular-nums" title="Links">
              <Link2 aria-hidden="true" focusable="false" size={13} />
              {card.links_total}
              <span className="sr-only"> {card.links_total === 1 ? "link" : "links"}</span>
            </span>
          )}
        </span>
        <Avatar nome={nome} usuarioId={card.responsavel_id} versao={card.responsavel_avatar_versao} />
      </span>
    </button>
  );
}
