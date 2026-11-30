import { CalendarClock, Lock, UserRound } from "lucide-react";

import { Badge } from "../components/ui/badge";
import type { Card } from "./api";
import { ROTULO_PRIORIDADE, ROTULO_STATUS, dataCurta } from "./regras";

interface ItemCardProps {
  card: Card;
  /** Nome do responsável, se a tela souber; senão aparece só que há alguém. */
  nomeResponsavel?: string | undefined;
  mostrarStatus?: boolean;
  aoAbrir: (card: Card) => void;
}

/** Resumo denso de um card. É um botão: Enter ou clique abre o detalhe. */
export function ItemCard({ card, nomeResponsavel, mostrarStatus = false, aoAbrir }: ItemCardProps) {
  const responsavel =
    card.responsavel_id === null ? "Sem responsável" : (nomeResponsavel ?? "Responsável definido");
  return (
    <button
      type="button"
      onClick={() => aoAbrir(card)}
      className="block w-full cursor-pointer rounded-painel border border-borda bg-superficie p-3 text-left text-texto transicao hover:border-borda-campo"
    >
      <span className="block text-sm font-semibold leading-snug">{card.titulo}</span>
      <span className="mt-2 flex flex-wrap items-center gap-1.5">
        {mostrarStatus && <Badge>{ROTULO_STATUS[card.status]}</Badge>}
        <Badge variante={card.prioridade === "alta" ? "destaque" : "neutro"}>
          {ROTULO_PRIORIDADE[card.prioridade]}
        </Badge>
        {card.confidencialidade === "restrito" && (
          <Badge>
            <Lock aria-hidden="true" focusable="false" size={12} className="mr-1" />
            Restrito
          </Badge>
        )}
      </span>
      <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-texto-fraco">
        <span className="inline-flex items-center gap-1">
          <UserRound aria-hidden="true" focusable="false" size={14} />
          {responsavel}
        </span>
        {card.prazo_interno !== null && (
          <span className="inline-flex items-center gap-1 tabular-nums">
            <CalendarClock aria-hidden="true" focusable="false" size={14} />
            Prazo {dataCurta(card.prazo_interno)}
          </span>
        )}
      </span>
    </button>
  );
}
