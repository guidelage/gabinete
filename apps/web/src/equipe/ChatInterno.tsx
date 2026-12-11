import { ArrowLeft, Check, Eye, Megaphone, Search, Send, SmilePlus, Sparkles, Target, Users, type LucideIcon } from "lucide-react";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { cn } from "../lib/cn";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { tocarAviso, tocarEnvio } from "../notificacoes/som";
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
} from "./api";
import { CartaoEncaminhado } from "./CartaoEncaminhado";
import { chaveDoDia, horaCurta, rotuloDoDia } from "./tempo";

const ICONE_DA_REACAO: Record<Emoji, LucideIcon> = { ok: Check, aplauso: Sparkles, foco: Target, olho: Eye };
/** Atualização leve da conversa aberta (sem websocket na Onda 0): a cada 20 s e só com a aba visível. */
export const INTERVALO_DA_CONVERSA_MS = 20_000;

export interface AreaDeRecado {
  id: string;
  nome: string;
}

export interface ChatInternoProps {
  cliente: ClienteEquipe;
  usuarioId: string;
  /** Quem a pessoa pode procurar para uma conversa nova (o diretório da equipe). */
  membros: readonly Membro[];
  /** Áreas para o recado por área (o banco só mostra as que a pessoa vê). */
  areas: readonly AreaDeRecado[];
  /** "lado-a-lado": lista e conversa juntas (aba Equipe). "empilhado": uma por vez, com botão Voltar (janela flutuante). */
  layout: "lado-a-lado" | "empilhado";
  /** A conversa direta pedida de fora (endereço, notificação, perfil). */
  conversaCom?: string | null;
  /** O som de aviso da pessoa (preferência do banco): envia e recebe em silêncio quando desligado. */
  somAtivo?: boolean;
  /** Roda quando a conversa aberta muda (a aba Equipe põe o endereço em dia). */
  aoMudarEscopo?: (escopo: EscopoMensagens | null) => void;
  /** Roda com o total de mensagens diretas não lidas, sempre que a lista de conversas é lida. */
  aoMudarNaoLidas?: (total: number) => void;
  /** Foca a busca ao montar (a janela flutuante abre já pronta para digitar). */
  focarBusca?: boolean;
  className?: string;
}

const mesmoEscopo = (a: EscopoMensagens | null, b: EscopoMensagens | null): boolean =>
  a !== null &&
  b !== null &&
  a.tipo === b.tipo &&
  (a.tipo !== "area" || (b.tipo === "area" && a.areaId === b.areaId)) &&
  (a.tipo !== "direta" || (b.tipo === "direta" && a.com === b.com));

/** Minúsculas e sem acento: a busca acha "Joao" para "João". */
const normalizar = (t: string): string => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

interface ItemDaLista {
  chave: string;
  escopo: EscopoMensagens;
  titulo: string;
  subtitulo: string;
  /** Foto (conversa direta) ou ícone (mural e áreas). */
  pessoa?: { id: string; nome: string; versao: number | null };
  Icone?: LucideIcon;
  naoLidas: number;
}

/**
 * Chat interno do gabinete, no estilo dos mensageiros: lista compacta de conversas (mural, áreas e diretas) com busca de
 * pessoas no topo, bolhas limpas (as minhas à direita), Enter envia e Shift+Enter quebra a linha. A RLS do banco decide
 * quem vê o quê; a tela nunca esconde nem revela. O texto é renderizado como texto (o React escapa; nada de HTML).
 * É o mesmo componente na janela flutuante (`layout="empilhado"`) e na aba Equipe › Mensagens (`"lado-a-lado"`).
 */
export function ChatInterno({
  cliente,
  usuarioId,
  membros,
  areas,
  layout,
  conversaCom = null,
  somAtivo = false,
  aoMudarEscopo,
  aoMudarNaoLidas,
  focarBusca = false,
  className,
}: ChatInternoProps) {
  const lado = layout === "lado-a-lado";
  const [escopo, setEscopo] = useState<EscopoMensagens | null>(
    conversaCom ? { tipo: "direta", com: conversaCom } : lado ? { tipo: "mural" } : null,
  );
  const [conversas, setConversas] = useState<Conversa[]>([]);
  const [busca, setBusca] = useState("");
  const idBase = useId();
  const campoBusca = useRef<HTMLInputElement>(null);
  const aoMudarNaoLidasRef = useRef(aoMudarNaoLidas);
  aoMudarNaoLidasRef.current = aoMudarNaoLidas;

  // O pedido de fora manda: abrir a conversa de alguém (sininho, perfil) troca para ela.
  useEffect(() => {
    if (conversaCom) setEscopo({ tipo: "direta", com: conversaCom });
  }, [conversaCom]);

  useEffect(() => {
    if (focarBusca && escopo === null) campoBusca.current?.focus();
  }, [focarBusca, escopo]);

  const carregarConversas = useCallback(async () => {
    const r = await cliente.conversas();
    if (!r.ok) return;
    setConversas(r.dados);
    aoMudarNaoLidasRef.current?.(r.dados.reduce((soma, c) => soma + c.nao_lidas, 0));
  }, [cliente]);

  useEffect(() => {
    void carregarConversas();
    const t = window.setInterval(() => {
      if (!document.hidden) void carregarConversas();
    }, INTERVALO_DA_CONVERSA_MS * 3);
    return () => window.clearInterval(t);
  }, [carregarConversas]);

  function escolher(novo: EscopoMensagens | null) {
    setEscopo(novo);
    aoMudarEscopo?.(novo);
  }

  const nomeDe = useMemo(() => new Map(membros.map((m) => [m.id, m])), [membros]);
  const itens = useMemo<ItemDaLista[]>(() => {
    const doMural: ItemDaLista = {
      chave: "mural",
      escopo: { tipo: "mural" },
      titulo: "Mural do gabinete",
      subtitulo: "Toda a equipe",
      Icone: Megaphone,
      naoLidas: 0,
    };
    const dasAreas = areas.map<ItemDaLista>((a) => ({
      chave: `area-${a.id}`,
      escopo: { tipo: "area", areaId: a.id },
      titulo: a.nome,
      subtitulo: "Recados da área",
      Icone: Users,
      naoLidas: 0,
    }));
    const diretas = [...conversas]
      .sort((a, b) => b.ultima_em.localeCompare(a.ultima_em))
      .map<ItemDaLista>((c) => ({
        chave: `direta-${c.id}`,
        escopo: { tipo: "direta", com: c.id },
        titulo: c.nome,
        subtitulo: "Conversa direta",
        pessoa: { id: c.id, nome: c.nome, versao: c.avatar_versao },
        naoLidas: c.nao_lidas,
      }));
    const comConversa = new Set(conversas.map((c) => c.id));
    const termo = normalizar(busca.trim());
    // Pessoas sem conversa só entram na busca: a lista fica curta e a busca é o caminho para falar com alguém novo.
    const novas =
      termo === ""
        ? []
        : membros
            .filter((m) => m.id !== usuarioId && !comConversa.has(m.id))
            .map<ItemDaLista>((m) => ({
              chave: `pessoa-${m.id}`,
              escopo: { tipo: "direta", com: m.id },
              titulo: m.nome,
              subtitulo: m.handle ? `@${m.handle} · nova conversa` : "Nova conversa",
              pessoa: { id: m.id, nome: m.nome, versao: m.avatar_versao },
              naoLidas: 0,
            }));
    const todos = [doMural, ...diretas, ...dasAreas, ...novas];
    return termo === "" ? todos : todos.filter((i) => normalizar(`${i.titulo} ${i.subtitulo}`).includes(termo));
  }, [areas, conversas, membros, busca, usuarioId]);

  const titulo = useMemo(() => {
    if (escopo === null) return "";
    if (escopo.tipo === "mural") return "Mural do gabinete";
    if (escopo.tipo === "area") return areas.find((a) => a.id === escopo.areaId)?.nome ?? "Área";
    return (
      nomeDe.get(escopo.com)?.nome ?? conversas.find((c) => c.id === escopo.com)?.nome ?? "Colega"
    );
  }, [escopo, areas, nomeDe, conversas]);

  const lista = (
    <section
      aria-label="Conversas"
      className={cn("flex min-h-0 min-w-0 flex-col", lado ? "rounded-painel border border-borda-cartao bg-cartao shadow-cartao" : "flex-1")}
    >
      <div className="border-b border-borda p-2.5">
        <label htmlFor={`${idBase}-busca`} className="sr-only">
          Buscar pessoas e conversas
        </label>
        <div className="relative">
          <Search aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-texto-fraco" />
          <input
            ref={campoBusca}
            id={`${idBase}-busca`}
            type="search"
            value={busca}
            placeholder="Buscar pessoas e conversas"
            autoComplete="off"
            onChange={(e) => setBusca(e.target.value)}
            className="h-9 w-full rounded-pilula border border-borda-campo bg-superficie pr-3 pl-8 text-sm text-texto transicao placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
          />
        </div>
      </div>
      <ul className="m-0 flex min-h-0 flex-1 list-none flex-col gap-0.5 overflow-y-auto p-1.5">
        {itens.map((i) => {
          const ativa = mesmoEscopo(escopo, i.escopo);
          return (
            <li key={i.chave}>
              <button
                type="button"
                aria-current={ativa ? "true" : undefined}
                onClick={() => {
                  escolher(i.escopo);
                  setBusca("");
                }}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2.5 rounded-campo border border-transparent bg-transparent px-2 py-1.5 text-left transicao [@media(any-hover:hover)]:hover:bg-selecao",
                  ativa && "border-borda-cartao bg-selecao",
                )}
              >
                {i.pessoa ? (
                  <Avatar nome={i.pessoa.nome} usuarioId={i.pessoa.id} versao={i.pessoa.versao} tamanho="medio" decorativo />
                ) : (
                  <span aria-hidden="true" className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-trilho text-texto-fraco">
                    {i.Icone && <i.Icone focusable="false" size={15} />}
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-sm text-texto", i.naoLidas > 0 ? "font-bold" : "font-medium")}>{i.titulo}</span>
                  <span className="block truncate text-xs text-texto-fraco">{i.subtitulo}</span>
                </span>
                {i.naoLidas > 0 && (
                  <Badge variante="destaque">
                    {i.naoLidas}
                    <span className="sr-only"> {i.naoLidas === 1 ? "não lida" : "não lidas"}</span>
                  </Badge>
                )}
              </button>
            </li>
          );
        })}
        {itens.length === 0 && <li className="px-2 py-4 text-center text-sm text-texto-fraco">Ninguém encontrado.</li>}
      </ul>
    </section>
  );

  const conversa =
    escopo === null ? null : (
      <ConversaAberta
        key={JSON.stringify(escopo)}
        cliente={cliente}
        usuarioId={usuarioId}
        escopo={escopo}
        titulo={titulo}
        pessoa={escopo.tipo === "direta" ? nomeDe.get(escopo.com) : undefined}
        somAtivo={somAtivo}
        aoEnviar={() => void carregarConversas()}
        aoLer={() => void carregarConversas()}
        {...(lado ? {} : { aoVoltar: () => escolher(null) })}
      />
    );

  if (lado) {
    return (
      <div className={cn("grid grid-cols-1 gap-4 lg:h-[34rem] lg:grid-cols-[19rem_1fr]", className)}>
        <div className="flex min-h-0 max-lg:max-h-72 flex-col">{lista}</div>
        {conversa ?? (
          <div className="flex min-h-[20rem] items-center justify-center rounded-painel border border-borda-cartao bg-cartao text-sm text-texto-fraco shadow-cartao">
            Escolha uma conversa.
          </div>
        )}
      </div>
    );
  }
  return <div className={cn("flex min-h-0 flex-1 flex-col", className)}>{escopo === null ? lista : conversa}</div>;
}

interface ConversaAbertaProps {
  cliente: ClienteEquipe;
  usuarioId: string;
  escopo: EscopoMensagens;
  titulo: string;
  pessoa?: Membro | undefined;
  somAtivo: boolean;
  aoEnviar: () => void;
  aoLer: () => void;
  aoVoltar?: () => void;
}

/** Uma conversa aberta: cabeçalho, bolhas (cronológicas, com divisor de dia) e o campo de envio. */
function ConversaAberta({ cliente, usuarioId, escopo, titulo, pessoa, somAtivo, aoEnviar, aoLer, aoVoltar }: ConversaAbertaProps) {
  const [itens, setItens] = useState<Mensagem[] | null>(null);
  const [proximo, setProximo] = useState<string | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [texto, setTexto] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [falhaEnvio, setFalhaEnvio] = useState<Falha | null>(null);
  const [carregandoMais, setCarregandoMais] = useState(false);
  const [reagindoA, setReagindoA] = useState<string | null>(null);
  const pedido = useRef(0);
  const vistos = useRef<Set<string> | null>(null);
  const fim = useRef<HTMLDivElement>(null);
  const campo = useRef<HTMLTextAreaElement>(null);
  const idCampo = useId();
  const somRef = useRef(somAtivo);
  somRef.current = somAtivo;
  const aoLerRef = useRef(aoLer);
  aoLerRef.current = aoLer;
  const aoEnviarRef = useRef(aoEnviar);
  aoEnviarRef.current = aoEnviar;

  const carregar = useCallback(
    async (silencioso: boolean) => {
      const meu = ++pedido.current;
      if (!silencioso) {
        setItens(null);
        setFalha(null);
      }
      const r = await cliente.mensagens(escopo);
      if (meu !== pedido.current) return;
      if (r.ok) {
        // Mensagem nova de outra pessoa numa conversa que já estava na tela: o som de aviso (nunca na primeira carga).
        const antes = vistos.current;
        if (antes !== null && somRef.current && r.dados.itens.some((m) => m.autor_id !== usuarioId && !antes.has(m.id))) tocarAviso();
        vistos.current = new Set(r.dados.itens.map((m) => m.id));
        setItens(r.dados.itens);
        setProximo(r.dados.proximo_cursor);
        setFalha(null);
        if (escopo.tipo === "direta") void cliente.marcarConversaLida(escopo.com).then(() => aoLerRef.current());
      } else if (!silencioso) {
        setFalha(r);
      }
    },
    [cliente, escopo, usuarioId],
  );

  useEffect(() => {
    void carregar(false);
    const t = window.setInterval(() => {
      if (!document.hidden) void carregar(true);
    }, INTERVALO_DA_CONVERSA_MS);
    return () => window.clearInterval(t);
  }, [carregar]);

  const cronologico = useMemo(() => [...(itens ?? [])].reverse(), [itens]);

  // Mensagem nova (ou a conversa recém-aberta): rola até o fim.
  const ultima = cronologico.at(-1)?.id;
  useEffect(() => {
    fim.current?.scrollIntoView?.({ block: "end" });
  }, [ultima]);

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
    if (somRef.current) tocarEnvio();
    setTexto("");
    vistos.current?.add(r.dados.id);
    setItens((atual) => [r.dados, ...(atual ?? [])]);
    aoEnviarRef.current();
    campo.current?.focus();
  }

  async function reagir(m: Mensagem, emoji: Emoji) {
    setReagindoA(null);
    const r = await cliente.reagir(m.id, emoji);
    if (r.ok) setItens((atual) => (atual ?? []).map((x) => (x.id === m.id ? { ...x, reacoes: r.dados.reacoes } : x)));
    else setFalha(r);
  }

  function aoTeclar(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter envia; Shift+Enter quebra a linha (e a composição de teclado, como acentos e IME, não dispara o envio).
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void enviar();
    }
  }

  const excedeu = texto.length > LIMITE_TEXTO_MENSAGEM;
  const mostrarAutor = escopo.tipo !== "direta";

  return (
    <section
      aria-label={`Conversa: ${titulo}`}
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-cartao", aoVoltar === undefined && "rounded-painel border border-borda-cartao shadow-cartao")}
    >
      <header className="flex items-center gap-2 border-b border-borda px-3 py-2.5">
        {aoVoltar && (
          <button
            type="button"
            aria-label="Voltar para as conversas"
            onClick={aoVoltar}
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-transparent bg-transparent text-texto-fraco transicao hover:text-texto focus-visible:outline-2 focus-visible:outline-foco"
          >
            <ArrowLeft aria-hidden="true" focusable="false" size={18} />
          </button>
        )}
        {pessoa ? (
          <Avatar nome={pessoa.nome} usuarioId={pessoa.id} versao={pessoa.avatar_versao} tamanho="medio" decorativo />
        ) : (
          <span aria-hidden="true" className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-trilho text-texto-fraco">
            {escopo.tipo === "mural" ? <Megaphone focusable="false" size={15} /> : <Users focusable="false" size={15} />}
          </span>
        )}
        <div className="min-w-0">
          <h2 className="m-0 truncate font-display text-sm font-bold tracking-tight text-texto">{titulo}</h2>
          <p className="m-0 truncate text-xs text-texto-fraco">
            {escopo.tipo === "direta"
              ? "Só você e a outra pessoa veem esta conversa"
              : escopo.tipo === "area"
                ? "Visível para a área, a chefia e o deputado"
                : "Toda a equipe ativa. Use @handle para avisar alguém"}
          </p>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-3 py-3" aria-live="polite">
        {falha !== null && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
        {itens === null && falha === null && (
          <Carregando>
            <Esqueleto className="mb-3 h-10 w-3/4" />
            <Esqueleto className="ml-auto h-10 w-2/3" />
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
        {cronologico.map((m, i) => {
          const dia = chaveDoDia(m.criado_em);
          const novoDia = i === 0 || chaveDoDia(cronologico[i - 1]!.criado_em) !== dia;
          const mesmoAutor = i > 0 && !novoDia && cronologico[i - 1]!.autor_id === m.autor_id;
          return (
            <Fragment key={m.id}>
              {novoDia && (
                <p className="m-0 self-center rounded-pilula bg-trilho px-2.5 py-0.5 text-[0.6875rem] font-medium text-texto-fraco">
                  {rotuloDoDia(m.criado_em)}
                </p>
              )}
              <Bolha
                mensagem={m}
                minha={m.autor_id === usuarioId}
                mostrarAutor={mostrarAutor && !mesmoAutor}
                emConjunto={mesmoAutor}
                barraAberta={reagindoA === m.id}
                aoAlternarBarra={() => setReagindoA((a) => (a === m.id ? null : m.id))}
                aoReagir={(e) => void reagir(m, e)}
              />
            </Fragment>
          );
        })}
        <div ref={fim} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void enviar();
        }}
        className="border-t border-borda p-2.5"
      >
        <label htmlFor={`${idCampo}-texto`} className="sr-only">
          Escreva uma mensagem
        </label>
        <div className="flex items-end gap-2">
          <textarea
            ref={campo}
            id={`${idCampo}-texto`}
            value={texto}
            rows={1}
            maxLength={LIMITE_TEXTO_MENSAGEM + 200}
            placeholder="Escreva uma mensagem"
            aria-invalid={excedeu || undefined}
            aria-describedby={`${idCampo}-dica`}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={aoTeclar}
            className="max-h-28 min-h-9 w-full flex-1 resize-none rounded-campo border border-borda-campo bg-superficie px-3 py-2 text-sm text-texto transicao placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
          />
          <Button
            type="submit"
            variante="primaria"
            tamanho="compacto"
            aria-label="Enviar mensagem"
            disabled={enviando || texto.trim() === "" || excedeu}
          >
            <Send aria-hidden="true" focusable="false" size={15} />
          </Button>
        </div>
        <p id={`${idCampo}-dica`} className={cn("m-0 mt-1 text-[0.6875rem] tabular-nums", excedeu ? "text-perigo" : "text-texto-fraco")}>
          {excedeu || texto.length > LIMITE_TEXTO_MENSAGEM * 0.8
            ? `${texto.length}/${LIMITE_TEXTO_MENSAGEM}`
            : "Enter envia · Shift+Enter quebra a linha"}
        </p>
        {falhaEnvio !== null && (
          <p role="alert" className="m-0 mt-1 text-sm text-perigo">
            {falhaEnvio.codigo === "muitas_mensagens"
              ? "Muitas mensagens em pouco tempo. Espere um minuto."
              : falhaEnvio.status === 403
                ? "Você não pode enviar neste canal."
                : mensagemDeErro(falhaEnvio)}
          </p>
        )}
      </form>
    </section>
  );
}

interface BolhaProps {
  mensagem: Mensagem;
  minha: boolean;
  mostrarAutor: boolean;
  emConjunto: boolean;
  barraAberta: boolean;
  aoAlternarBarra: () => void;
  aoReagir: (e: Emoji) => void;
}

/** Uma mensagem: bolha à direita (minha) ou à esquerda, hora discreta e reações compactas; reagir só no hover ou foco. */
function Bolha({ mensagem, minha, mostrarAutor, emConjunto, barraAberta, aoAlternarBarra, aoReagir }: BolhaProps) {
  const comReacao = mensagem.reacoes.filter((r) => r.total > 0);
  return (
    <article data-mensagem={mensagem.id} className={cn("group flex max-w-[88%] flex-col", minha ? "items-end self-end" : "items-start self-start", !emConjunto && "mt-1.5")}>
      {mostrarAutor && !minha && <span className="mb-0.5 px-1 text-[0.6875rem] font-semibold text-texto-fraco">{mensagem.autor_nome}</span>}
      <div className={cn("flex items-center gap-1", minha && "flex-row-reverse")}>
        <div
          className={cn(
            "min-w-0 rounded-painel border px-3 py-1.5",
            minha ? "rounded-br-campo border-borda-cartao bg-selecao" : "rounded-bl-campo border-borda-cartao bg-superficie",
          )}
        >
          {mensagem.referencia && <CartaoEncaminhado referencia={mensagem.referencia} />}
          {mensagem.texto !== "" && <p className="m-0 text-sm break-words whitespace-pre-wrap text-texto">{mensagem.texto}</p>}
          <time dateTime={mensagem.criado_em} className="mt-0.5 block text-right text-[0.625rem] leading-none text-texto-fraco tabular-nums">
            {horaCurta(mensagem.criado_em)}
          </time>
        </div>
        <button
          type="button"
          aria-label="Reagir a esta mensagem"
          aria-expanded={barraAberta}
          onClick={aoAlternarBarra}
          className={cn(
            "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full border border-transparent bg-transparent text-texto-fraco transicao hover:text-texto focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-foco",
            barraAberta ? "opacity-100" : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 max-md:opacity-60",
          )}
        >
          <SmilePlus aria-hidden="true" focusable="false" size={15} />
        </button>
      </div>
      {barraAberta && (
        <ul
          aria-label="Escolha uma reação"
          className="m-0 mt-1 flex list-none gap-0.5 rounded-pilula border border-borda-cartao bg-superficie p-0.5 shadow-cartao"
        >
          {EMOJIS.map((e) => {
            const Icone = ICONE_DA_REACAO[e];
            const minhaReacao = mensagem.reacoes.some((r) => r.emoji === e && r.minha);
            return (
              <li key={e}>
                <button
                  type="button"
                  aria-label={ROTULO_EMOJI[e]}
                  aria-pressed={minhaReacao}
                  onClick={() => aoReagir(e)}
                  className={cn(
                    "inline-flex size-7 cursor-pointer items-center justify-center rounded-full border border-transparent bg-transparent text-texto-fraco transicao active:scale-90 motion-reduce:active:scale-100 [@media(any-hover:hover)]:hover:bg-selecao [@media(any-hover:hover)]:hover:text-texto focus-visible:outline-2 focus-visible:outline-foco",
                    minhaReacao && "border-foco bg-selecao text-texto",
                  )}
                >
                  <Icone aria-hidden="true" focusable="false" size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {comReacao.length > 0 && (
        <ul aria-label="Reações" className="m-0 mt-0.5 flex list-none flex-wrap gap-1 p-0">
          {comReacao.map((r) => {
            const Icone = ICONE_DA_REACAO[r.emoji];
            return (
              <li key={r.emoji}>
                <button
                  type="button"
                  aria-pressed={r.minha}
                  aria-label={`${ROTULO_EMOJI[r.emoji]}: ${r.total} ${r.total === 1 ? "reação" : "reações"}`}
                  onClick={() => aoReagir(r.emoji)}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 rounded-pilula border px-1.5 py-px text-[0.6875rem] tabular-nums transicao active:scale-95 motion-reduce:active:scale-100",
                    r.minha ? "border-foco bg-selecao text-texto" : "border-borda-campo bg-superficie text-texto-fraco [@media(any-hover:hover)]:hover:bg-selecao",
                  )}
                >
                  <Icone aria-hidden="true" focusable="false" size={11} />
                  {r.total}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </article>
  );
}
