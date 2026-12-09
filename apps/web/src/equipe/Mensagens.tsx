import { useCallback } from "react";

import { ChatInterno, INTERVALO_DA_CONVERSA_MS, type AreaDeRecado } from "./ChatInterno";
import type { ClienteEquipe, EscopoMensagens, Membro } from "./api";
import { hashDaConversa, hashDoMural } from "../rota";

export { INTERVALO_DA_CONVERSA_MS, type AreaDeRecado };

export interface MensagensProps {
  cliente: ClienteEquipe;
  usuarioId: string;
  /** Quem a pessoa pode procurar para uma conversa nova (o diretório da equipe). */
  membros: readonly Membro[];
  /** Áreas para o recado por área (o banco só mostra as que a pessoa vê). */
  areas: readonly AreaDeRecado[];
  /** A conversa direta pedida pelo endereço (`#/equipe/mensagens/<id>`). */
  conversaCom: string | null;
  /** O som de aviso da pessoa (preferência do banco). */
  somAtivo?: boolean;
}

/**
 * Aba "Mensagens" da Equipe: o mesmo chat da janela flutuante (`ChatInterno`), com a lista de conversas ao lado.
 * O endereço acompanha a conversa direta aberta, para o F5 e os links do sininho e do perfil voltarem aqui.
 */
export function Mensagens({ cliente, usuarioId, membros, areas, conversaCom, somAtivo = false }: MensagensProps) {
  const aoMudarEscopo = useCallback((escopo: EscopoMensagens | null) => {
    const alvo = escopo?.tipo === "direta" ? hashDaConversa(escopo.com) : hashDoMural();
    if (window.location.hash !== alvo) window.history.replaceState(null, "", alvo);
  }, []);
  return (
    <ChatInterno
      cliente={cliente}
      usuarioId={usuarioId}
      membros={membros}
      areas={areas}
      layout="lado-a-lado"
      conversaCom={conversaCom}
      somAtivo={somAtivo}
      aoMudarEscopo={aoMudarEscopo}
    />
  );
}
