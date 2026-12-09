import { Check, Eye, Send, Sparkles, Target, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Select, Textarea } from "../components/ui/campos";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { cn } from "../lib/cn";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { hashDaConversa, hashDoMural } from "../rota";
import {
  EMOJIS,
  LIMITE_TEXTO_MENSAGEM,
  ROTULO_EMOJI,
  type ClienteEquipe,
  type Conversa,
  type Emoji,
  type EscopoMensagens,
  type Membro,
  type Mensagem,
  type Reacao,
} from "./api";
import { horaCompleta } from "./tempo";

const ICONE_DA_REACAO: Record<Emoji, LucideIcon> = { ok: Check, aplauso: Sparkles, foco: Target, olho: Eye };
/** Atualização leve da conversa aberta (sem websocket na Onda 0): a cada 20 s e só com a aba visível. */
export const INTERVALO_DA_CONVERSA_MS = 20_000;

export interface AreaDeRecado {
  id: string;
  nome: string;
}

export interface MensagensProps {
  cliente: ClienteEquipe;
  usuarioId: string;
  /** Quem a pessoa pode procurar para uma conversa nova (o diretório da equipe). */
  membros: readonly Membro[];
  /** Áreas para o recado por área (o banco só mostra as que a pessoa vê). */
  areas: readonly AreaDeRecado[];
  /** A conversa direta pedida pelo endereço (`#/equipe/mensagens/<id>`). */
  conversaCom: string | null;
}

const mesmoEscopo = (a: EscopoMensagens, b: EscopoMensagens): boolean =>
  a.tipo === b.tipo &&
  (a.tipo !== "area" || (b.tipo === "area" && a.areaId === b.areaId)) &&
  (a.tipo !== "direta" || (b.tipo === "direta" && a.com === b.com));

/**
 * Aba "Mensagens": mural do gabinete, recados por área e conversas diretas 1:1. A RLS do banco decide quem vê o quê; a
 * tela nunca esconde nem revela: mensagem direta só aparece para autor e destinatário. O texto é renderizado como texto
 * (o React escapa; nada de HTML). Quem manda uma mensagem direta acende o sininho do destinatário (o som é do Sininho).
 */
export function Mensagens({ cliente, usuarioId, membros, areas, conversaCom }: MensagensProps) {
  const [escopo, setEscopo] = useState<EscopoMensagens>(conversaCom ? { tipo: "direta", com: conversaCom } : { tipo: "mural" });
  const [itens, setItens] = useState<Mensagem[] | null>(null);
  const [proximo, setProximo] = useState<string | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [conversas, setConversas] = useState<Conversa[]>([]);
  const [texto, setTexto] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [falhaEnvio, setFalhaEnvio] = useState<Falha | null>(null);
  const [carregandoMais, setCarregandoMais] = useState(false);
  const pedido = useRef(0);
  const idCampo = useId();

  // O endereço manda: abrir "#/equipe/mensagens/<id>" (sininho, perfil) troca para a conversa.
  useEffect(() => {
    setEscopo(conversaCom ? { tipo: "direta", com: conversaCom } : (atual) => (atual.tipo === "direta" ? { tipo: "mural" } : atual));
  }, [conversaCom]);

  const carregarConversas = useCallback(async () => {
    const r = await cliente.conversas();
    if (r.ok) setConversas(r.dados);
  }, [cliente]);

  const carregar = useCallback(
    async (alvo: EscopoMensagens, silencioso: boolean) => {
      const meu = ++pedido.current;
      if (!silencioso) {
        setItens(null);
        setFalha(null);
      }
      const r = await cliente.mensagens(alvo);
      if (meu !== pedido.current) return;
      if (r.ok) {
        setItens(r.dados.itens);
        setProximo(r.dados.proximo_cursor);
        setFalha(null);
        if (alvo.tipo === "direta") {
          // Abrir a conversa lê as notificações dela; a lista de conversas se atualiza em seguida.
          void cliente.marcarConversaLida(alvo.com).then(() => carregarConversas());
        }
      } else if (!silencioso) {
        setFalha(r);
      }
    },
    [cliente, carregarConversas],
  );

  useEffect(() => {
    void carregar(escopo, false);
    void carregarConversas();
  }, [escopo, carregar, carregarConversas]);

  useEffect(() => {
    const t = window.setInterval(() => {
      if (!document.hidden) void carregar(escopo, true);
    }, INTERVALO_DA_CONVERSA_MS);
    return () => window.clearInterval(t);
  }, [escopo, carregar]);

  async function carregarAnteriores() {
    if (proximo === null) return;
    setCarregandoMais(true);
    const r = await cliente.mensagens(escopo, { cursor: proximo });
    setCarregandoMais(false);
    if (r.ok) {
      setItens((atual) => [...(atual ?? []), ...r.dados.itens]);
      setProximo(r.dados.proximo_cursor);
    } else setFalha(r);
  }

  async function enviar() {
    const limpo = texto.trim();
    if (limpo === "" || limpo.length > LIMITE_TEXTO_MENSAGEM || enviando) return;
    setEnviando(true);
    setFalhaEnvio(null);
    const corpo =
      escopo.tipo === "direta"
        ? { texto: limpo, destinatario_id: escopo.com }
        : escopo.tipo === "area"
          ? { texto: limpo, area_id: escopo.areaId }
          : { texto: limpo };
    const r = await cliente.enviar(corpo);
    setEnviando(false);
    if (!r.ok) {
      setFalhaEnvio(r); // o texto fica no campo: nada se perde
      return;
    }
    setTexto("");
    setItens((atual) => [r.dados, ...(atual ?? [])]);
    void carregarConversas();
  }

  async function reagir(m: Mensagem, emoji: Emoji) {
    const r = await cliente.reagir(m.id, emoji);
    if (r.ok) {
      setItens((atual) => (atual ?? []).map((x) => (x.id === m.id ? { ...x, reacoes: r.dados.reacoes } : x)));
    } else setFalha(r);
  }

  const nomeDe = useMemo(() => new Map(membros.map((m) => [m.id, m.nome])), [membros]);
  const outros = useMemo(() => membros.filter((m) => m.id !== usuarioId), [membros, usuarioId]);
  const titulo =
    escopo.tipo === "mural"
      ? "Mural do gabinete"
      : escopo.tipo === "area"
        ? `Recados de ${areas.find((a) => a.id === escopo.areaId)?.nome ?? "área"}`
        : `Conversa com ${nomeDe.get(escopo.com) ?? "colega"}`;
  const cronologico = useMemo(() => [...(itens ?? [])].reverse(), [itens]);
  const excedeu = texto.length > LIMITE_TEXTO_MENSAGEM;

  function aoTeclar(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void enviar();
    }
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[17rem_1fr]">
      <nav aria-label="Conversas" className="flex min-w-0 flex-col gap-4 rounded-painel border border-borda-cartao bg-cartao p-3 shadow-cartao">
        <a
          href={hashDoMural()}
          aria-current={escopo.tipo === "mural" ? "page" : undefined}
          className={cn(ITEM_DO_MENU, escopo.tipo === "mural" && ITEM_ATIVO)}
        >
          Mural do gabinete
        </a>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${idCampo}-area`} className="etiqueta text-texto-fraco">
            Recados por área
          </label>
          <Select
            id={`${idCampo}-area`}
            value={escopo.tipo === "area" ? escopo.areaId : ""}
            onChange={(e) => {
              const id = e.target.value;
              setEscopo(id === "" ? { tipo: "mural" } : { tipo: "area", areaId: id });
              if (window.location.hash !== hashDoMural()) window.history.replaceState(null, "", hashDoMural());
            }}
          >
            <option value="">Escolha uma área</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.nome}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="etiqueta text-texto-fraco">Mensagens diretas</span>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {conversas.map((c) => {
              const ativa = escopo.tipo === "direta" && escopo.com === c.id;
              return (
                <li key={c.id}>
                  <a
                    href={hashDaConversa(c.id)}
                    aria-current={ativa ? "page" : undefined}
                    className={cn(ITEM_DO_MENU, "gap-2", ativa && ITEM_ATIVO)}
                  >
                    <Avatar nome={c.nome} usuarioId={c.id} versao={c.avatar_versao} decorativo />
                    <span className="min-w-0 flex-1 truncate">{c.nome}</span>
                    {c.nao_lidas > 0 && (
                      <Badge variante="destaque">
                        {c.nao_lidas}
                        <span className="sr-only"> {c.nao_lidas === 1 ? "não lida" : "não lidas"}</span>
                      </Badge>
                    )}
                  </a>
                </li>
              );
            })}
            {conversas.length === 0 && <li className="px-2 text-sm text-texto-fraco">Nenhuma conversa ainda.</li>}
          </ul>
          <label htmlFor={`${idCampo}-nova`} className="etiqueta mt-1 text-texto-fraco">
            Nova conversa
          </label>
          <Select
            id={`${idCampo}-nova`}
            value=""
            onChange={(e) => {
              if (e.target.value !== "") window.location.hash = hashDaConversa(e.target.value);
            }}
          >
            <option value="">Escolha uma pessoa</option>
            {outros.map((m) => (
              <option key={m.id} value={m.id}>
                {m.nome}
              </option>
            ))}
          </Select>
        </div>
      </nav>

      <section aria-labelledby={`${idCampo}-titulo`} className="flex min-h-[28rem] min-w-0 flex-col rounded-painel border border-borda-cartao bg-cartao shadow-cartao">
        <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-borda px-4 py-3">
          <h2 id={`${idCampo}-titulo`} className="m-0 font-display text-base font-bold tracking-tight text-texto">
            {titulo}
          </h2>
          <p className="m-0 text-xs text-texto-fraco">
            {escopo.tipo === "direta"
              ? "Só você e a outra pessoa veem esta conversa."
              : escopo.tipo === "area"
                ? "Visível para a área, a chefia e o deputado."
                : "Visível para toda a equipe ativa. Use @handle para avisar alguém."}
          </p>
        </header>

        <div className="flex max-h-[min(32rem,60vh)] flex-1 flex-col gap-3 overflow-y-auto px-4 py-3" aria-live="polite">
          {falha !== null && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
          {itens === null && falha === null && (
            <Carregando>
              <Esqueleto className="mb-3 h-12 w-3/4" />
              <Esqueleto className="h-12 w-2/3" />
            </Carregando>
          )}
          {itens !== null && itens.length === 0 && falha === null && (
            <p className="m-0 py-8 text-center text-sm text-texto-fraco">
              {escopo.tipo === "direta" ? "Nenhuma mensagem ainda. Comece a conversa abaixo." : "Nenhum recado ainda."}
            </p>
          )}
          {proximo !== null && (
            <Button variante="fantasma" tamanho="compacto" disabled={carregandoMais} onClick={() => void carregarAnteriores()} className="self-center">
              Ver mensagens anteriores
            </Button>
          )}
          {cronologico.map((m) => (
            <MensagemBolha key={m.id} mensagem={m} minha={m.autor_id === usuarioId} aoReagir={(e) => void reagir(m, e)} />
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void enviar();
          }}
          className="border-t border-borda p-3"
        >
          <label htmlFor={`${idCampo}-texto`} className="sr-only">
            Escreva uma mensagem
          </label>
          <Textarea
            id={`${idCampo}-texto`}
            value={texto}
            rows={2}
            maxLength={LIMITE_TEXTO_MENSAGEM + 200}
            placeholder={escopo.tipo === "direta" ? "Escreva uma mensagem direta" : "Escreva um recado para a equipe"}
            aria-invalid={excedeu || undefined}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={aoTeclar}
          />
          {falhaEnvio !== null && (
            <p role="alert" className="m-0 mt-1 text-sm text-perigo">
              {falhaEnvio.codigo === "muitas_mensagens"
                ? "Muitas mensagens em pouco tempo. Espere um minuto."
                : falhaEnvio.status === 403
                  ? "Você não pode enviar neste canal."
                  : mensagemDeErro(falhaEnvio)}
            </p>
          )}
          <div className="mt-2 flex items-center justify-between gap-3">
            <span className={cn("text-xs tabular-nums", excedeu ? "text-perigo" : "text-texto-fraco")}>
              {texto.length}/{LIMITE_TEXTO_MENSAGEM} · Ctrl+Enter envia
            </span>
            <Button type="submit" variante="primaria" tamanho="compacto" disabled={enviando || texto.trim() === "" || excedeu}>
              <Send aria-hidden="true" focusable="false" size={14} />
              Enviar
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}

const ITEM_DO_MENU =
  "flex items-center rounded-campo border border-transparent px-2 py-1.5 text-sm text-texto no-underline transicao [@media(any-hover:hover)]:hover:bg-selecao";
const ITEM_ATIVO = "border-foco bg-selecao font-semibold";

function MensagemBolha({ mensagem, minha, aoReagir }: { mensagem: Mensagem; minha: boolean; aoReagir: (e: Emoji) => void }) {
  return (
    <article data-mensagem={mensagem.id} className={cn("flex max-w-[85%] gap-2.5", minha && "flex-row-reverse self-end")}>
      <Avatar nome={mensagem.autor_nome} usuarioId={mensagem.autor_id} versao={mensagem.autor_avatar_versao} decorativo />
      <div className={cn("min-w-0 rounded-painel border px-3 py-2", minha ? "border-borda-cartao bg-selecao" : "border-borda-cartao bg-superficie")}>
        <p className="m-0 flex flex-wrap items-baseline gap-x-2 text-xs text-texto-fraco">
          <span className="font-semibold text-texto">{minha ? "Você" : mensagem.autor_nome}</span>
          <time dateTime={mensagem.criado_em} className="tabular-nums">
            {horaCompleta(mensagem.criado_em)}
          </time>
        </p>
        <p className="m-0 mt-0.5 text-sm break-words whitespace-pre-wrap text-texto">{mensagem.texto}</p>
        <ul aria-label="Reações" className="m-0 mt-1.5 flex list-none flex-wrap gap-1 p-0">
          {EMOJIS.map((e) => {
            const r: Reacao = mensagem.reacoes.find((x) => x.emoji === e) ?? { emoji: e, total: 0, minha: false };
            const Icone = ICONE_DA_REACAO[e];
            return (
              <li key={e}>
                <button
                  type="button"
                  aria-pressed={r.minha}
                  aria-label={`${ROTULO_EMOJI[e]}: ${r.total} ${r.total === 1 ? "reação" : "reações"}`}
                  onClick={() => aoReagir(e)}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 rounded-pilula border px-2 py-0.5 text-xs tabular-nums transicao active:scale-[0.95] motion-reduce:active:scale-100",
                    r.minha ? "border-foco bg-selecao text-texto" : "border-borda-campo bg-superficie text-texto-fraco [@media(any-hover:hover)]:hover:bg-selecao",
                  )}
                >
                  <Icone aria-hidden="true" focusable="false" size={12} />
                  {r.total > 0 ? r.total : ROTULO_EMOJI[e]}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </article>
  );
}
