import { MessagesSquare, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Tooltip } from "../components/ui/Tooltip";
import { cn } from "../lib/cn";
import { contadorCurto } from "../notificacoes/texto";
import type { ClienteEquipe, Membro } from "./api";
import { ChatInterno, type AreaDeRecado } from "./ChatInterno";

/** De quanto em quanto tempo a contagem de mensagens não lidas é perguntada com o chat fechado (só com a aba visível). */
export const INTERVALO_NAO_LIDAS_CHAT_MS = 60_000;

/** Total de mensagens diretas não lidas, para o contador do botão. Pausa com a aba escondida; falha em silêncio. */
export function useNaoLidasDoChat(cliente: ClienteEquipe, ativo: boolean): [number, (total: number) => void] {
  const [total, setTotal] = useState(0);
  useEffect(() => {
    if (!ativo) return;
    let vivo = true;
    const ler = async () => {
      if (document.hidden) return;
      const r = await cliente.conversas();
      if (vivo && r.ok) setTotal(r.dados.reduce((soma, c) => soma + c.nao_lidas, 0));
    };
    void ler();
    const t = window.setInterval(() => void ler(), INTERVALO_NAO_LIDAS_CHAT_MS);
    return () => {
      vivo = false;
      window.clearInterval(t);
    };
  }, [cliente, ativo]);
  return [total, setTotal];
}

interface BotaoChatProps {
  aberto: boolean;
  naoLidas: number;
  aoAlternar: () => void;
  idDaJanela: string;
}

/** O botão do chat na topbar: balão com o contador de não lidas (o mesmo desenho do sininho). */
export function BotaoChat({ aberto, naoLidas, aoAlternar, idDaJanela }: BotaoChatProps) {
  return (
    <Tooltip content="Chat interno" side="bottom">
      <button
        type="button"
        aria-expanded={aberto}
        aria-controls={aberto ? idDaJanela : undefined}
        aria-label={naoLidas > 0 ? `Chat interno, ${naoLidas} ${naoLidas === 1 ? "mensagem não lida" : "mensagens não lidas"}` : "Chat interno"}
        onClick={aoAlternar}
        className={cn(
          "relative inline-flex size-9 cursor-pointer items-center justify-center rounded-campo border bg-superficie text-texto transicao active:scale-[0.96] motion-reduce:active:scale-100",
          aberto ? "border-foco" : "border-borda-campo hover:border-texto",
        )}
      >
        <MessagesSquare aria-hidden="true" focusable="false" size={18} />
        {naoLidas > 0 && (
          <span
            aria-hidden="true"
            data-contador
            className="absolute -top-1.5 -right-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-campo bg-primaria px-1 text-[0.625rem] leading-none font-bold text-sobre-primaria tabular-nums"
          >
            {contadorCurto(naoLidas)}
          </span>
        )}
      </button>
    </Tooltip>
  );
}

/** Evento que a Equipe dispara ao trocar de aba (o `replaceState` do endereço não gera evento nenhum). */
export const EVENTO_ABA_EQUIPE = "gabinete:aba-equipe";

/** Pede ao app para abrir o chat flutuante já na conversa com uma pessoa (detail: o id dela). */
export const EVENTO_ABRIR_CHAT = "gabinete:abrir-chat";

/**
 * Abre a conversa 1:1 com a pessoa: no chat flutuante, ou, se a tela já é a aba Mensagens (onde o flutuante some), na própria
 * conversa da aba.
 */
export function abrirChatCom(pessoaId: string): void {
  if (window.location.hash.startsWith("#/equipe/mensagens")) {
    window.location.hash = `#/equipe/mensagens/${pessoaId}`;
    return;
  }
  window.dispatchEvent(new CustomEvent<string>(EVENTO_ABRIR_CHAT, { detail: pessoaId }));
}

const naAbaMensagens = () => window.location.hash.startsWith("#/equipe/mensagens");

/** Está na aba Mensagens da Equipe (o chat em tela cheia)? Acompanha o endereço e a troca de aba. */
export function useNaAbaMensagens(): boolean {
  const [na, setNa] = useState(naAbaMensagens);
  useEffect(() => {
    const ler = () => setNa(naAbaMensagens());
    window.addEventListener("hashchange", ler);
    window.addEventListener("popstate", ler);
    window.addEventListener(EVENTO_ABA_EQUIPE, ler);
    ler();
    return () => {
      window.removeEventListener("hashchange", ler);
      window.removeEventListener("popstate", ler);
      window.removeEventListener(EVENTO_ABA_EQUIPE, ler);
    };
  }, []);
  return na;
}

interface BotaoChatFlutuanteProps {
  naoLidas: number;
  aoAbrir: () => void;
}

/**
 * Botão redondo no canto inferior direito que abre o chat de qualquer tela (o da topbar e o da sidebar seguem lá). Some
 * enquanto a janela do chat está aberta e na aba Mensagens (chat em tela cheia), para nunca cobrir envio nem rodapé.
 */
export function BotaoChatFlutuante({ naoLidas, aoAbrir, aberto }: BotaoChatFlutuanteProps & { aberto: boolean }) {
  const naAba = useNaAbaMensagens();
  if (naAba) return null;
  return (
    <Tooltip content={aberto ? "Fechar o chat" : "Chat interno"}>
      <button
        type="button"
        data-chat-flutuante
        aria-expanded={aberto}
        aria-label={
          aberto
            ? "Fechar o chat"
            : naoLidas > 0
              ? `Abrir o chat, ${naoLidas} ${naoLidas === 1 ? "mensagem não lida" : "mensagens não lidas"}`
              : "Abrir o chat"
        }
        onClick={aoAbrir}
        className={cn(
          "fixed right-4 bottom-4 z-40 inline-flex size-12 cursor-pointer items-center justify-center rounded-full border border-borda-cartao bg-primaria text-sobre-primaria shadow-cartao-alta transicao focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foco active:scale-[0.95] motion-reduce:active:scale-100 [@media(any-hover:hover)]:hover:scale-105",
          aberto && "max-sm:hidden",
        )}
      >
        {aberto ? <X aria-hidden="true" focusable="false" size={20} /> : <MessagesSquare aria-hidden="true" focusable="false" size={20} />}
        {!aberto && naoLidas > 0 && (
          <span
            aria-hidden="true"
            data-contador
            className="absolute -top-1.5 -right-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full border-2 border-fundo bg-perigo px-1 text-[0.6875rem] leading-none font-bold text-fundo tabular-nums"
          >
            {contadorCurto(naoLidas)}
          </span>
        )}
      </button>
    </Tooltip>
  );
}

export interface ChatFlutuanteProps {
  id: string;
  cliente: ClienteEquipe;
  usuarioId: string;
  areas: readonly AreaDeRecado[];
  somAtivo: boolean;
  aoFechar: () => void;
  aoMudarNaoLidas: (total: number) => void;
  /** Conversa pedida de fora (uma menção ou notificação que abre o chat já na pessoa). */
  conversaCom?: string | null;
}

/**
 * Janela de chat flutuante, à direita e acima de qualquer tela (o botão está na topbar). Não é modal: a pessoa segue
 * trabalhando atrás dela. Esc fecha e devolve o foco ao botão; no celular ocupa a tela toda. A lista de pessoas vem do
 * diretório da Equipe (lido ao abrir pela primeira vez) e o mesmo `ChatInterno` serve a aba Equipe › Mensagens.
 */
export function ChatFlutuante({ id, cliente, usuarioId, areas, somAtivo, aoFechar, aoMudarNaoLidas, conversaCom = null }: ChatFlutuanteProps) {
  const [membros, setMembros] = useState<readonly Membro[]>([]);
  const caixa = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let vivo = true;
    void cliente.resumo().then((r) => {
      if (vivo && r.ok) setMembros(r.dados.membros);
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  const aoTeclar = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        aoFechar();
      }
    },
    [aoFechar],
  );

  return (
    <div
      ref={caixa}
      id={id}
      role="dialog"
      aria-label="Chat interno"
      onKeyDown={aoTeclar}
      className="surge-popover fixed right-4 bottom-20 z-30 flex h-[min(36rem,calc(100dvh-6.5rem))] w-[min(24rem,calc(100vw-2rem))] origin-bottom-right flex-col overflow-hidden rounded-painel border border-borda-cartao bg-superficie text-texto shadow-cartao-alta max-sm:inset-0 max-sm:h-dvh max-sm:w-full max-sm:rounded-none max-sm:border-0"
    >
      <header className="flex items-center justify-between gap-2 border-b border-borda px-3 py-2">
        <h2 className="m-0 font-display text-sm font-bold tracking-tight text-texto">Chat interno</h2>
        <Tooltip content="Fechar o chat">
          <button
            type="button"
            aria-label="Fechar o chat"
            onClick={aoFechar}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-campo border border-transparent bg-transparent text-texto-fraco transicao hover:text-texto focus-visible:outline-2 focus-visible:outline-foco"
          >
            <X aria-hidden="true" focusable="false" size={18} />
          </button>
        </Tooltip>
      </header>
      <ChatInterno
        cliente={cliente}
        usuarioId={usuarioId}
        membros={membros}
        areas={areas}
        layout="empilhado"
        conversaCom={conversaCom}
        somAtivo={somAtivo}
        aoMudarNaoLidas={aoMudarNaoLidas}
        focarBusca
      />
    </div>
  );
}
