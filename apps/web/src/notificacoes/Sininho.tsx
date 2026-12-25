import { Bell, CalendarClock, CheckCheck, TriangleAlert, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Abas, PainelDeAba } from "../components/ui/abas";
import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { useAvisos } from "../components/ui/toast";
import { Dica } from "../components/ui/Dica";
import { cn } from "../lib/cn";
import type { Falha } from "../mesa/api";
import { CLASSE_SITUACAO_SLA, dataHora, mensagemDeErro } from "../mesa/regras";
import { hashDaConversa, hashDaConversaDisk, hashDoCard, hashDoMural } from "../rota";
import { ehTipoDeMensagem, ehTipoDeSla, type ClienteDoSininho, type EstadoLista, type Notificacao } from "./api";
import { tocarAviso } from "./som";
import { contadorCurto, rotuloDoSininho, textoDaNotificacao } from "./texto";
import { useContagemDeNotificacoes } from "./useContagem";

const ABAS: { estado: EstadoLista; rotulo: string }[] = [
  { estado: "nao_lidas", rotulo: "Não lidas" },
  { estado: "todas", rotulo: "Todas" },
];
const POR_PAGINA = 20;

/** Para onde a notificação leva: o card (Flow30) ou a Equipe (conversa direta, mural). */
function hrefDaNotificacao(n: Notificacao): string {
  if (n.tipo === "convite_agenda") return "#/agenda";
  if (n.tipo === "escala_atualizada") return "#/mural?escala=1";
  if (n.tipo === "automacao") return n.tarefa_id !== null ? hashDoCard(n.tarefa_id) : "#/automacoes";
  if ((n.tipo === "mencao_conversa" || n.tipo === "conversa_atribuida") && n.conversa_id) return hashDaConversaDisk(n.conversa_id);
  if (n.tipo === "mensagem" && n.autor_id !== null) return hashDaConversa(n.autor_id);
  if (ehTipoDeMensagem(n.tipo) || n.tarefa_id === null) return hashDoMural();
  return hashDoCard(n.tarefa_id);
}

type Grupo = "hoje" | "ontem" | "anteriores";
const GRUPOS: { id: Grupo; titulo: string }[] = [
  { id: "hoje", titulo: "Hoje" },
  { id: "ontem", titulo: "Ontem" },
  { id: "anteriores", titulo: "Anteriores" },
];

/** Hoje, ontem ou antes: pelo dia do calendário no fuso do navegador (a ordem do servidor já é a mais nova primeiro). */
export function grupoDaData(iso: string, agora = new Date()): Grupo {
  const d = new Date(iso);
  const dia = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
  const diferenca = Math.round((dia(agora) - dia(d)) / 86_400_000);
  return diferenca <= 0 ? "hoje" : diferenca === 1 ? "ontem" : "anteriores";
}

/**
 * O ícone à esquerda de um alerta de SLA (sem autor, sem foto): o mesmo par de cores do selo do card, atenção ou
 * estourado. É decorativo: quem diz o que aconteceu é o texto do item, que não depende de cor nem de ícone.
 */
function IconeDoAlertaDeSla({ estourado }: { estourado: boolean }) {
  const Icone = estourado ? TriangleAlert : CalendarClock;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-full border",
        CLASSE_SITUACAO_SLA[estourado ? "estourado" : "atencao"],
      )}
    >
      <Icone focusable="false" size={15} />
    </span>
  );
}

interface SininhoProps {
  cliente: ClienteDoSininho;
  /** Só para os testes: o sorteio da variação da espera (padrão: Math.random). */
  aleatorio?: () => number;
  /** Incrementar para abrir o painel externamente (ex.: clique no KPI de avisos do Hub Base30). */
  sinalAbrir?: number;
}

/**
 * O sininho da barra: o contador de não lidas (de minuto em minuto, sem renovar a sessão) e o painel com as notificações.
 *
 * - Botão com `aria-expanded`/`aria-controls`; o painel é "disclosure" como o menu da conta: Esc ou clique fora fecham e
 *   devolvem o foco ao botão. No celular o painel ocupa a largura da tela, sem estourar para fora dela.
 * - Abas "Não lidas" e "Todas" (setas, Home e End movem); "Marcar todas como lidas"; "Carregar mais" por cursor.
 * - Cada item é um link `#/mesa/card/<id>`: abre o card em cima do quadro, em qualquer área, filtro ou página, e marca a
 *   notificação como lida. O texto diz quem fez e quantas vezes; nunca o conteúdo do comentário. O alerta de SLA (sem
 *   autor, gerado pelo worker) diz qual prazo e em que ponto está, com um ícone decorativo nas cores do selo do card.
 * - Perdeu o acesso ao card: a notificação some da lista e da contagem (a API só devolve o que a pessoa ainda vê).
 */
export function Sininho({ cliente, aleatorio, sinalAbrir = 0 }: SininhoProps) {
  const { avisar } = useAvisos();
  const { naoLidas, atualizar, ajustar } = useContagemDeNotificacoes(cliente, aleatorio);
  const [aberto, setAberto] = useState(false);
  const [aba, setAba] = useState<EstadoLista>("nao_lidas");
  const [itens, setItens] = useState<Notificacao[] | null>(null);
  const [proximo, setProximo] = useState<string | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [carregandoMais, setCarregandoMais] = useState(false);
  const [marcando, setMarcando] = useState(false);
  const [som, setSom] = useState<boolean | null>(null); // nulo até o banco responder (ou sem cliente de som)
  const anterior = useRef<number | null>(null);
  const base = useId();
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const pedido = useRef(0); // a resposta de uma aba que já não está na tela não sobrescreve a da aba atual

  const carregar = useCallback(
    async (estado: EstadoLista) => {
      const meu = ++pedido.current;
      setItens(null);
      setProximo(null);
      setFalha(null);
      const r = await cliente.listar({ estado, limite: POR_PAGINA });
      if (meu !== pedido.current) return;
      if (!r.ok) {
        setFalha(r);
        setItens([]);
        return;
      }
      setItens(r.dados.itens);
      setProximo(r.dados.proximo_cursor);
    },
    [cliente],
  );

  // A preferência de som mora no banco: lida uma vez ao montar.
  useEffect(() => {
    let vivo = true;
    void cliente.somNotificacao?.().then((r) => {
      if (vivo && r.ok) setSom(r.dados.som_notificacao);
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  // Toca quando a contagem SOBE (nunca na primeira resposta, nem ao marcar como lida) e o som está ligado.
  useEffect(() => {
    if (naoLidas === null) return;
    if (anterior.current !== null && naoLidas > anterior.current && som === true) tocarAviso();
    anterior.current = naoLidas;
  }, [naoLidas, som]);

  async function alternarSom() {
    if (som === null || cliente.salvarSom === undefined) return;
    const novo = !som;
    setSom(novo);
    if (novo) tocarAviso(); // a pessoa acabou de clicar: o navegador libera o som e ela ouve como será
    const r = await cliente.salvarSom(novo);
    if (!r.ok) {
      setSom(!novo);
      avisar(mensagemDeErro(r), "erro");
    }
  }

  // Só abre quando o sinal MUDA depois de montar: um sinal antigo (o painel já foi aberto pelo atalho da Central) não
  // reabre o painel quando o sininho remonta ao trocar de tela.
  const sinalVisto = useRef(sinalAbrir);
  useEffect(() => {
    if (sinalAbrir !== sinalVisto.current) {
      sinalVisto.current = sinalAbrir;
      if (sinalAbrir > 0) setAberto(true);
    }
  }, [sinalAbrir]);

  useEffect(() => {
    if (aberto) void carregar(aba);
  }, [aberto, aba, carregar]);

  useEffect(() => {
    if (!aberto) return;
    const fechar = (devolverFoco: boolean) => {
      setAberto(false);
      if (devolverFoco) botao.current?.focus();
    };
    const aoTeclar = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") fechar(true);
    };
    const aoClicar = (e: MouseEvent) => {
      if (caixa.current && e.target instanceof Node && !caixa.current.contains(e.target)) fechar(false);
    };
    document.addEventListener("keydown", aoTeclar);
    document.addEventListener("mousedown", aoClicar);
    return () => {
      document.removeEventListener("keydown", aoTeclar);
      document.removeEventListener("mousedown", aoClicar);
    };
  }, [aberto]);

  function alternar() {
    if (!aberto) void atualizar(); // abrir o painel é ação da pessoa: a contagem também se atualiza
    setAberto((v) => !v);
  }

  function aoAbrirItem(n: Notificacao) {
    setAberto(false); // o link navega; o painel não fica aberto por cima do card
    if (n.lida) return;
    setItens((atual) => atual?.map((i) => (i.id === n.id ? { ...i, lida: true } : i)) ?? null);
    ajustar(-1);
    // Se o servidor não confirmar, a contagem volta ao que ele diz (e a notificação reaparece como não lida).
    void cliente.marcarLida(n.id).then((r) => {
      if (!r.ok && r.status !== 401) void atualizar();
    });
  }

  async function marcarTodas() {
    if (marcando) return;
    setMarcando(true);
    const r = await cliente.marcarTodasComoLidas();
    setMarcando(false);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    avisar("Notificações marcadas como lidas");
    void atualizar();
    void carregar(aba);
  }

  async function carregarMais() {
    if (proximo === null || carregandoMais) return;
    const meu = pedido.current;
    setCarregandoMais(true);
    const r = await cliente.listar({ estado: aba, cursor: proximo, limite: POR_PAGINA });
    setCarregandoMais(false);
    if (meu !== pedido.current) return;
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    setItens((atual) => {
      const vistos = new Set((atual ?? []).map((i) => i.id));
      return [...(atual ?? []), ...r.dados.itens.filter((i) => !vistos.has(i.id))];
    });
    setProximo(r.dados.proximo_cursor);
  }

  const painel = `${base}-painel`;

  return (
    <div ref={caixa} className="relative">
      <Dica content="Notificações" side="bottom">
        <button
          ref={botao}
          type="button"
          aria-expanded={aberto}
          aria-controls={painel}
          aria-label={rotuloDoSininho(naoLidas)}
          onClick={alternar}
          className="relative inline-flex size-9 cursor-pointer items-center justify-center rounded-campo border border-borda-campo bg-superficie text-texto transicao hover:border-texto"
        >
          <Bell aria-hidden="true" focusable="false" size={18} />
          {naoLidas !== null && naoLidas > 0 && (
            <span
              aria-hidden="true"
              data-contador
              className="absolute -top-1 -right-1 inline-flex h-4 min-w-4 items-center justify-center rounded-campo bg-primaria px-1 text-[0.625rem] leading-none font-bold text-sobre-primaria tabular-nums"
            >
              {contadorCurto(naoLidas)}
            </span>
          )}
        </button>
      </Dica>
      {/* O leitor de tela ouve a mudança da contagem sem tirar o foco de onde a pessoa está. */}
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {naoLidas === null ? "" : naoLidas === 0 ? "Nenhuma notificação não lida" : rotuloDoSininho(naoLidas)}
      </span>
      {aberto && (
        <div
          id={painel}
          role="dialog"
          aria-label="Notificações"
          className="surge-popover absolute top-full right-0 z-20 mt-2 w-96 origin-top-right rounded-painel border border-borda-cartao bg-superficie text-texto shadow-cartao-alta max-sm:fixed max-sm:top-14 max-sm:right-3 max-sm:left-3 max-sm:mt-0 max-sm:w-auto"
        >
          <div className="flex items-center justify-between gap-2 border-b border-borda px-3 py-2">
            <h2 className="etiqueta m-0 text-texto-fraco">Notificações</h2>
            {som !== null && (
              <Dica content={som ? "Som ligado: clique para silenciar" : "Som desligado: clique para ligar"} className="ml-auto">
                <button
                  type="button"
                  aria-pressed={som}
                  aria-label="Som de aviso"
                  onClick={() => void alternarSom()}
                  className="ml-auto inline-flex size-8 cursor-pointer items-center justify-center rounded-campo border border-transparent bg-transparent text-texto-fraco transicao hover:text-texto focus-visible:outline-acento"
                >
                  {som ? (
                    <Volume2 aria-hidden="true" focusable="false" size={16} />
                  ) : (
                    <VolumeX aria-hidden="true" focusable="false" size={16} />
                  )}
                </button>
              </Dica>
            )}
            <Button
              variante="fantasma"
              tamanho="compacto"
              onClick={() => void marcarTodas()}
              disabled={marcando || !naoLidas}
            >
              <CheckCheck aria-hidden="true" focusable="false" size={16} />
              Marcar todas como lidas
            </Button>
          </div>
          <Abas
            rotulo="Quais notificações mostrar"
            base={base}
            abas={ABAS.map((x) => ({ id: x.estado, rotulo: x.rotulo }))}
            atual={aba}
            aoMudar={(id) => setAba(id as EstadoLista)}
            className="px-3 pt-1"
          />
          {ABAS.map((a) => (
            <PainelDeAba key={a.estado} base={base} id={a.estado} atual={aba} className="max-h-[min(26rem,70vh)] overflow-y-auto">
              {a.estado === aba && (
                <>
            {itens === null && (
              <Carregando className="p-3">
                <Esqueleto className="mb-3 h-10 w-full" />
                <Esqueleto className="mb-3 h-10 w-full" />
                <Esqueleto className="h-10 w-full" />
              </Carregando>
            )}
            {falha !== null && (
              <div className="p-3">
                <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>
              </div>
            )}
            {itens !== null && falha === null && itens.length === 0 && (
              <p className="m-0 px-3 py-6 text-center text-sm text-texto-fraco">
                {aba === "nao_lidas" ? "Nenhuma notificação não lida." : "Nenhuma notificação."}
              </p>
            )}
            {itens !== null &&
              GRUPOS.map((g) => {
                const doGrupo = itens.filter((n) => grupoDaData(n.atualizada_em) === g.id);
                if (doGrupo.length === 0) return null;
                return (
                  <section key={g.id} aria-labelledby={`${base}-g-${g.id}`}>
                    <h3 id={`${base}-g-${g.id}`} className="etiqueta m-0 border-b border-borda bg-trilho px-3 py-1 text-texto-fraco">
                      {g.titulo}
                    </h3>
                    <ul className="m-0 list-none p-0">
                      {doGrupo.map((n) => (
                        <li key={n.id}>
                          <a
                            href={hrefDaNotificacao(n)}
                            onClick={() => aoAbrirItem(n)}
                            className={cn(
                              "flex items-start gap-3 border-b border-l-2 border-borda px-3 py-2.5 text-texto no-underline transicao hover:bg-selecao",
                              n.lida ? "border-l-transparent" : "border-l-acento bg-cartao",
                            )}
                          >
                            {ehTipoDeSla(n.tipo) ? (
                              <IconeDoAlertaDeSla estourado={n.tipo === "sla_estourado"} />
                            ) : n.autor_nome !== null ? (
                              <Avatar nome={n.autor_nome} usuarioId={n.autor_id} versao={n.autor_avatar_versao} decorativo />
                            ) : (
                              <span
                                aria-hidden="true"
                                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-borda-cartao text-texto-fraco"
                              >
                                <Bell focusable="false" size={14} />
                              </span>
                            )}
                            <span className="min-w-0 flex-1">
                              <span className={cn("block text-sm", !n.lida && "font-semibold")}>
                                {!n.lida && <span className="sr-only">Não lida. </span>}
                                {textoDaNotificacao(n)}
                              </span>
                              <span className="block truncate text-sm text-texto-fraco">
                                {n.tarefa_titulo ?? (n.tipo === "mensagem" ? "Mensagem direta" : n.tipo === "convite_agenda" ? "Agenda da equipe" : n.tipo === "escala_atualizada" ? "Escala da equipe" : n.tipo === "automacao" ? "Automações" : n.tipo === "mencao_conversa" || n.tipo === "conversa_atribuida" ? "Conversa do Disk30" : "Mural da equipe")}
                              </span>
                              {n.motivo && <span className="line-clamp-2 block text-sm">Motivo: {n.motivo}</span>}
                              <time dateTime={n.atualizada_em} className="block text-xs text-texto-fraco tabular-nums">
                                {dataHora(n.atualizada_em)}
                              </time>
                            </span>
                            {!n.lida && <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-acento" />}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            {proximo !== null && (
              <div className="p-2 text-center">
                <Button variante="fantasma" tamanho="compacto" onClick={() => void carregarMais()} disabled={carregandoMais}>
                  {carregandoMais ? "Carregando…" : "Carregar mais"}
                </Button>
              </div>
            )}
                </>
              )}
            </PainelDeAba>
          ))}
        </div>
      )}
    </div>
  );
}
