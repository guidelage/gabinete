import { useCallback, useEffect, useState } from "react";

import { comTransicao } from "./lib/transicao";

// Rotas da tela por hash (#/mesa é o Quadro, #/tabela, #/cronograma, #/fila, #/eu): o BFF só serve "/", e o hash nunca vai ao servidor. Sem biblioteca.
export const ROTAS = ["mesa", "tabela", "cronograma", "fila", "eu"] as const;
export type Rota = (typeof ROTAS)[number];
export const ROTA_PADRAO: Rota = "mesa";

/** "#/fila" -> "fila". Outro hash (ex.: "#conteudo", do link de pular) não é rota: devolve null. */
export function rotaDoHash(hash: string): Rota | null {
  if (cardDoHash(hash) !== null) return "mesa"; // o link de um card é a Mesa, com o card aberto
  const nome = hash.startsWith("#/") ? hash.slice(2) : null;
  return nome !== null && (ROTAS as readonly string[]).includes(nome) ? (nome as Rota) : null;
}

export function useRota(): Rota {
  const [rota, setRota] = useState<Rota>(() => rotaDoHash(window.location.hash) ?? ROTA_PADRAO);
  useEffect(() => {
    const mudou = () => {
      const nova = rotaDoHash(window.location.hash);
      // "#conteudo" (pular para o conteúdo) mantém a rota atual. Trocar de visão passa pela View Transition (quando há).
      if (nova !== null) comTransicao(() => setRota(nova));
    };
    window.addEventListener("hashchange", mudou);
    return () => window.removeEventListener("hashchange", mudou);
  }, []);
  return rota;
}

// Link para um card: "#/mesa/card/<uuid>" (notificações e links colados). É rota da Mesa: o card abre em cima do quadro.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O id do card de "#/mesa/card/<uuid>". Qualquer outra coisa (inclusive um id que não seja UUID) devolve null. */
export function cardDoHash(hash: string): string | null {
  const m = /^#\/mesa\/card\/([^/?#]+)$/.exec(hash);
  return m?.[1] !== undefined && UUID.test(m[1]) ? m[1].toLowerCase() : null;
}

/** O endereço que abre um card (a tela de notificações aponta para ele). */
export const hashDoCard = (id: string): string => `#/mesa/card/${id}`;

/**
 * O card que o endereço pede para abrir (ou null) e como fechá-lo. Fechar volta para "#/mesa" SEM abrir outra entrada no
 * histórico e sem recarregar: o mesmo link pode ser aberto de novo depois.
 */
export function useCardNoHash(): { cardId: string | null; fechar: () => void } {
  const [cardId, setCardId] = useState<string | null>(() => cardDoHash(window.location.hash));
  useEffect(() => {
    const mudou = () => {
      const hash = window.location.hash;
      const id = cardDoHash(hash);
      // Outra rota fecha o card; "#conteudo" (pular para o conteúdo) e "#/mesa/card/lixo" não mexem em nada.
      if (id !== null) setCardId(id);
      else if (rotaDoHash(hash) !== null) setCardId(null);
    };
    window.addEventListener("hashchange", mudou);
    return () => window.removeEventListener("hashchange", mudou);
  }, []);
  const fechar = useCallback(() => {
    if (cardDoHash(window.location.hash) !== null) window.history.replaceState(null, "", "#/mesa");
    setCardId(null);
  }, []);
  return { cardId, fechar };
}
