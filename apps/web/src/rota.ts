import { useCallback, useEffect, useRef, useState } from "react";

import { comTransicao } from "./lib/transicao";

// Rotas da tela por hash (#/inicio é a Central Base30; #/disk é o Disk30 e #/atende segue como alias compatível; #/territorio é o
// mapa do RJ do Disk30; #/crm é o CRM30 (base unificada de cidadãos, com o dossiê em #/crm/pessoa/<id>); #/equipe é a Equipe viva (pessoas, atividade e mensagens); #/redes é o cockpit de redes sociais; #/mesa é o
// Quadro, #/tabela, #/cronograma, #/fila): o BFF só serve "/", e o hash nunca vai ao servidor. Sem biblioteca.
// #/agenda é a Agenda da equipe (volta do Google com "?google=conectado|cancelado|erro|indisponivel"); #/mural é o Calendário & Mural da
// equipe; #/conexoes são as integrações (Google Calendar e Meet) e o painel de saúde; #/consulta é a Consulta30 (IA unificada e APIs
// públicas) e #/automacoes é o fluxograma de automações.
// "#/eu" e "#/perfil" abrem o Perfil sobre a rota atual (useLinkDoPerfil).
export const ROTAS = ["inicio", "equipe", "redes", "disk", "crm", "agenda", "mural", "conexoes", "consulta", "automacoes", "territorio", "fiscal", "cockpit", "mesa", "tabela", "cronograma", "fila"] as const;
export type Rota = (typeof ROTAS)[number];
export const ROTA_PADRAO: Rota = "inicio";

/** "#/fila" -> "fila"; "#/minha-fila" -> "fila". Outro hash (ex.: "#conteudo", do link de pular) não é rota: devolve null. */
export function rotaDoHash(hash: string): Rota | null {
  if (equipeDoHash(hash) !== null) return "equipe"; // pessoas, perfil e mensagens da Equipe
  if (cardDoHash(hash) !== null) return "mesa"; // o link de um card é a Mesa, com o card aberto
  if (protocoloDoHash(hash) !== null) return "disk"; // o link de um protocolo é o Disk30, com o detalhe aberto
  if (conversaDoHash(hash) !== null) return "disk"; // o link de uma conversa é o Disk30, na aba Conversas
  if (crmDoHash(hash) !== null) return "crm"; // o link de um dossiê é o CRM30, com a gaveta aberta
  if (fiscalDoHash(hash) !== null) return "fiscal"; // o link de um dossiê é o Fiscal30, com a gaveta aberta
  if (hash === "#/minha-fila") return "fila";
  if (hash === "#/atende") return "disk"; // alias compatível do nome antigo
  // "#/agenda?google=conectado": a query é do retorno do Google e não faz parte do nome da rota.
  const nome = hash.startsWith("#/") ? (hash.slice(2).split("?")[0] ?? "") : null;
  return nome !== null && (ROTAS as readonly string[]).includes(nome) ? (nome as Rota) : null;
}

/** Links que abrem o Perfil: o legado "#/eu" (antiga tela "Quem sou eu") e o atalho "#/perfil". */
export const HASH_DO_PERFIL = "#/eu";
export const HASHES_DO_PERFIL: readonly string[] = ["#/eu", "#/perfil"];

/**
 * "#/eu" abre o Perfil (na carga da página e quando o hash muda) e o endereço volta para a rota em que a pessoa está,
 * para o F5 e o botão Voltar não reabrirem o painel. Link salvo antes do login: o painel abre assim que a sessão existe.
 */
export function useLinkDoPerfil(rota: Rota, aoAbrir: () => void): void {
  const rotaAtual = useRef(rota);
  const abrir = useRef(aoAbrir);
  rotaAtual.current = rota;
  abrir.current = aoAbrir;
  useEffect(() => {
    const verificar = () => {
      if (!HASHES_DO_PERFIL.includes(window.location.hash)) return;
      window.history.replaceState(window.history.state, "", `#/${rotaAtual.current}`);
      abrir.current();
    };
    verificar();
    window.addEventListener("hashchange", verificar);
    return () => window.removeEventListener("hashchange", verificar);
  }, []);
}

let semTransicaoNaProxima = false;

/**
 * Navega já, sem View Transition. Os atalhos "+ Nova demanda" e "+ Novo protocolo" abrem uma janela (`<dialog>` no top
 * layer) logo depois da troca de tela; o snapshot da View Transition fica acima do top layer e cobriria a janela com a
 * tela antiga ou nova piscando. Sem o snapshot, a troca é síncrona e a janela abre limpa.
 */
export function irSemTransicao(hash: string): void {
  if (window.location.hash === hash) return; // sem hashchange, a marca ficaria pendurada para a próxima navegação
  semTransicaoNaProxima = true;
  window.location.hash = hash;
}

export function useRota(): Rota {
  const [rota, setRota] = useState<Rota>(() => rotaDoHash(window.location.hash) ?? ROTA_PADRAO);
  useEffect(() => {
    const mudou = () => {
      const nova = rotaDoHash(window.location.hash);
      // "#conteudo" (pular para o conteúdo) mantém a rota atual. Trocar de visão passa pela View Transition (quando há).
      if (nova === null) return;
      if (semTransicaoNaProxima) {
        semTransicaoNaProxima = false;
        setRota(nova);
      } else {
        comTransicao(() => setRota(nova));
      }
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

/** O id da demanda de "#/disk/protocolo/<uuid>" (ou do alias "#/atende/protocolo/<uuid>"). Outra coisa devolve null. */
export function protocoloDoHash(hash: string): string | null {
  const m = /^#\/(?:disk|atende)\/protocolo\/([^/?#]+)$/.exec(hash);
  return m?.[1] !== undefined && UUID.test(m[1]) ? m[1].toLowerCase() : null;
}

/** O endereço que abre um protocolo no Disk30. */
export const hashDoProtocolo = (id: string): string => `#/disk/protocolo/${id}`;

export function useProtocoloNoHash(): { protocoloId: string | null; fechar: () => void } {
  const [protocoloId, setProtocoloId] = useState<string | null>(() => protocoloDoHash(window.location.hash));
  useEffect(() => {
    const mudou = () => {
      const hash = window.location.hash;
      const id = protocoloDoHash(hash);
      if (id !== null) setProtocoloId(id);
      else if (rotaDoHash(hash) !== null) setProtocoloId(null);
    };
    window.addEventListener("hashchange", mudou);
    return () => window.removeEventListener("hashchange", mudou);
  }, []);
  const fechar = useCallback(() => {
    if (protocoloDoHash(window.location.hash) !== null) window.history.replaceState(null, "", "#/disk");
    setProtocoloId(null);
  }, []);
  return { protocoloId, fechar };
}

/** O id da pessoa de "#/crm/pessoa/<uuid>" (dossiê 360° aberto no CRM30). Só o id vai ao endereço: nunca nome nem contato. */
export function crmDoHash(hash: string): string | null {
  const m = /^#\/crm\/pessoa\/([^/?#]+)$/.exec(hash);
  return m?.[1] !== undefined && UUID.test(m[1]) ? m[1].toLowerCase() : null;
}

/** O id do dossiê de "#/fiscal/dossie/<uuid>" (Fiscal30). Só o id vai ao endereço: nunca título, órgão nem texto. */
export function fiscalDoHash(hash: string): string | null {
  const m = /^#\/fiscal\/dossie\/([^/?#]+)$/.exec(hash);
  return m?.[1] !== undefined && UUID.test(m[1]) ? m[1].toLowerCase() : null;
}

/** O endereço que abre um dossiê do Fiscal30. */
export const hashDoDossieFiscal = (id: string): string => `#/fiscal/dossie/${id}`;

/** O dossiê do Fiscal30 que o endereço pede para abrir (ou null) e como fechá-lo (volta a "#/fiscal" sem nova entrada no histórico). */
export function useDossieFiscalNoHash(): { dossieId: string | null; abrir: (id: string) => void; fechar: () => void } {
  const [dossieId, setDossieId] = useState<string | null>(() => fiscalDoHash(window.location.hash));
  useEffect(() => {
    const mudou = () => {
      const hash = window.location.hash;
      const id = fiscalDoHash(hash);
      if (id !== null) setDossieId(id);
      else if (rotaDoHash(hash) !== null) setDossieId(null);
    };
    window.addEventListener("hashchange", mudou);
    return () => window.removeEventListener("hashchange", mudou);
  }, []);
  const abrir = useCallback((id: string) => {
    window.history.replaceState(null, "", hashDoDossieFiscal(id));
    setDossieId(id);
  }, []);
  const fechar = useCallback(() => {
    if (fiscalDoHash(window.location.hash) !== null) window.history.replaceState(null, "", "#/fiscal");
    setDossieId(null);
  }, []);
  return { dossieId, abrir, fechar };
}

/** O endereço que abre o dossiê de uma pessoa no CRM30. */
export const hashDoDossie = (id: string): string => `#/crm/pessoa/${id}`;

export function useDossieNoHash(): { pessoaId: string | null; fechar: () => void } {
  const [pessoaId, setPessoaId] = useState<string | null>(() => crmDoHash(window.location.hash));
  useEffect(() => {
    const mudou = () => {
      const hash = window.location.hash;
      const id = crmDoHash(hash);
      if (id !== null) setPessoaId(id);
      else if (rotaDoHash(hash) !== null) setPessoaId(null);
    };
    window.addEventListener("hashchange", mudou);
    return () => window.removeEventListener("hashchange", mudou);
  }, []);
  const fechar = useCallback(() => {
    if (crmDoHash(window.location.hash) !== null) window.history.replaceState(null, "", "#/crm");
    setPessoaId(null);
  }, []);
  return { pessoaId, fechar };
}

/** O id da conversa de "#/disk/conversa/<uuid>" (Disk30 Conversas). Só o id vai ao endereço: nunca nome, telefone nem texto. */
export function conversaDoHash(hash: string): string | null {
  const m = /^#\/disk\/conversa\/([^/?#]+)$/.exec(hash);
  return m?.[1] !== undefined && UUID.test(m[1]) ? m[1].toLowerCase() : null;
}

/** O endereço que abre uma conversa no Disk30. */
export const hashDaConversaDisk = (id: string): string => `#/disk/conversa/${id}`;

/** A conversa que o endereço pede para abrir (ou null). Quem abre a aba Conversas consome o pedido. */
export function useConversaNoHash(): string | null {
  const [id, setId] = useState<string | null>(() => conversaDoHash(window.location.hash));
  useEffect(() => {
    const mudou = () => {
      const novo = conversaDoHash(window.location.hash);
      if (novo !== null) setId(novo);
      else if (rotaDoHash(window.location.hash) !== null) setId(null);
    };
    window.addEventListener("hashchange", mudou);
    return () => window.removeEventListener("hashchange", mudou);
  }, []);
  return id;
}

/** O que o endereço da Equipe pede: a aba, a pessoa cujo perfil abre e/ou a conversa direta (outra pessoa). */
export interface EquipeNoHash {
  aba: "pessoas" | "organograma" | "cargos" | "mensagens" | "gestao";
  pessoaId: string | null;
  conversaCom: string | null;
}

/**
 * "#/equipe" (pessoas), "#/equipe/pessoa/<uuid>" (perfil aberto), "#/equipe/mensagens" (mural) e
 * "#/equipe/mensagens/<uuid>" (conversa direta) e "#/equipe/gestao" (gestão da equipe: só chefia e deputado). Qualquer outra coisa (inclusive id que não seja UUID) devolve null.
 */
export function equipeDoHash(hash: string): EquipeNoHash | null {
  if (hash === "#/equipe") return { aba: "pessoas", pessoaId: null, conversaCom: null };
  if (hash === "#/equipe/mensagens") return { aba: "mensagens", pessoaId: null, conversaCom: null };
  if (hash === "#/equipe/organograma") return { aba: "organograma", pessoaId: null, conversaCom: null };
  if (hash === "#/equipe/cargos") return { aba: "cargos", pessoaId: null, conversaCom: null };
  if (hash === "#/equipe/gestao") return { aba: "gestao", pessoaId: null, conversaCom: null };
  const p = /^#\/equipe\/pessoa\/([^/?#]+)$/.exec(hash);
  if (p?.[1] !== undefined && UUID.test(p[1])) return { aba: "pessoas", pessoaId: p[1].toLowerCase(), conversaCom: null };
  const m = /^#\/equipe\/mensagens\/([^/?#]+)$/.exec(hash);
  if (m?.[1] !== undefined && UUID.test(m[1])) return { aba: "mensagens", pessoaId: null, conversaCom: m[1].toLowerCase() };
  return null;
}

export const hashDaPessoa = (id: string): string => `#/equipe/pessoa/${id}`;
export const hashDaConversa = (id: string): string => `#/equipe/mensagens/${id}`;
export const hashDoMural = (): string => "#/equipe/mensagens";

/** O que o endereço pede para a tela da Equipe, atualizado quando o hash muda (as notificações e a Central apontam para ele). */
export function useEquipeNoHash(): EquipeNoHash {
  const [pedido, setPedido] = useState<EquipeNoHash>(
    () => equipeDoHash(window.location.hash) ?? { aba: "pessoas", pessoaId: null, conversaCom: null },
  );
  useEffect(() => {
    const mudou = () => {
      const novo = equipeDoHash(window.location.hash);
      if (novo !== null) setPedido(novo);
    };
    window.addEventListener("hashchange", mudou);
    return () => window.removeEventListener("hashchange", mudou);
  }, []);
  return pedido;
}

export type RetornoGoogle = "conectado" | "cancelado" | "erro" | "indisponivel";

/** O resultado que o BFF põe no endereço ao voltar do consentimento do Google ("#/agenda?google=conectado"), ou null. */
export function retornoGoogleDoHash(hash: string): RetornoGoogle | null {
  const m = /^#\/(?:agenda|conexoes)\?google=(conectado|cancelado|erro|indisponivel)$/.exec(hash);
  return (m?.[1] as RetornoGoogle | undefined) ?? null;
}

/**
 * Lê o retorno do Google uma vez (na carga e se o hash mudar) e limpa o parâmetro do endereço (sem nova entrada no histórico),
 * para o F5 não repetir o aviso.
 */
export function useRetornoGoogle(aoVoltar: (resultado: RetornoGoogle) => void): void {
  const voltar = useRef(aoVoltar);
  voltar.current = aoVoltar;
  useEffect(() => {
    const verificar = () => {
      const r = retornoGoogleDoHash(window.location.hash);
      if (r === null) return;
      window.history.replaceState(window.history.state, "", window.location.hash.split("?")[0] ?? "#/agenda");
      voltar.current(r);
    };
    verificar();
    window.addEventListener("hashchange", verificar);
    return () => window.removeEventListener("hashchange", verificar);
  }, []);
}
