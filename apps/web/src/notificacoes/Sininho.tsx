import { Bell, CalendarClock, CheckCheck, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import type { Falha } from "../mesa/api";
import { CLASSE_SITUACAO_SLA, dataHora, mensagemDeErro } from "../mesa/regras";
import { hashDoCard } from "../rota";
import { ehTipoDeSla, type ClienteNotificacoes, type EstadoLista, type Notificacao } from "./api";
import { contadorCurto, rotuloDoSininho, textoDaNotificacao } from "./texto";
import { useContagemDeNotificacoes } from "./useContagem";

const ABAS: { estado: EstadoLista; rotulo: string }[] = [
  { estado: "nao_lidas", rotulo: "Não lidas" },
  { estado: "todas", rotulo: "Todas" },
];
const POR_PAGINA = 20;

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
  cliente: ClienteNotificacoes;
  /** Só para os testes: o sorteio da variação da espera (padrão: Math.random). */
  aleatorio?: () => number;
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
export function Sininho({ cliente, aleatorio }: SininhoProps) {
  const { avisar } = useAvisos();
  const { naoLidas, atualizar, ajustar } = useContagemDeNotificacoes(cliente, aleatorio);
  const [aberto, setAberto] = useState(false);
  const [aba, setAba] = useState<EstadoLista>("nao_lidas");
  const [itens, setItens] = useState<Notificacao[] | null>(null);
  const [proximo, setProximo] = useState<string | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [carregandoMais, setCarregandoMais] = useState(false);
  const [marcando, setMarcando] = useState(false);
  const base = useId();
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const abas = useRef<(HTMLButtonElement | null)[]>([]);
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

  // Abas: setas, Home e End movem e levam o foco junto (padrão "tabs" do ARIA, com tabindex móvel).
  function aoTeclarAba(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const ultimo = ABAS.length - 1;
    const destino =
      e.key === "ArrowRight" ? (i === ultimo ? 0 : i + 1) : e.key === "ArrowLeft" ? (i === 0 ? ultimo : i - 1) : e.key === "Home" ? 0 : e.key === "End" ? ultimo : null;
    if (destino === null) return;
    e.preventDefault();
    const alvo = ABAS[destino];
    if (alvo) setAba(alvo.estado);
    abas.current[destino]?.focus();
  }

  const painel = `${base}-painel`;

  return (
    <div ref={caixa} className="relative">
      <button
        ref={botao}
        type="button"
        aria-expanded={aberto}
        aria-controls={painel}
        aria-label={rotuloDoSininho(naoLidas)}
        title="Notificações"
        onClick={alternar}
        className="relative inline-flex size-9 cursor-pointer items-center justify-center rounded-campo border border-borda-campo bg-superficie text-texto transicao hover:border-texto"
      >
        <Bell aria-hidden="true" focusable="false" size={18} />
        {naoLidas !== null && naoLidas > 0 && (
          <span
            aria-hidden="true"
            data-contador
            className="absolute -top-1.5 -right-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primaria px-1 text-[0.625rem] leading-none font-bold text-sobre-primaria tabular-nums"
          >
            {contadorCurto(naoLidas)}
          </span>
        )}
      </button>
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
          <div role="tablist" aria-label="Quais notificações mostrar" className="flex gap-1 border-b border-borda px-3 pt-2">
            {ABAS.map((a, i) => (
              <button
                key={a.estado}
                ref={(el) => {
                  abas.current[i] = el;
                }}
                id={`${base}-aba-${a.estado}`}
                type="button"
                role="tab"
                aria-selected={a.estado === aba}
                aria-controls={`${base}-lista`}
                tabIndex={a.estado === aba ? 0 : -1}
                onClick={() => setAba(a.estado)}
                onKeyDown={(e) => aoTeclarAba(e, i)}
                className={cn(
                  "-mb-px cursor-pointer border-0 border-b-2 bg-transparent px-2 py-1.5 text-sm font-semibold transicao",
                  a.estado === aba ? "border-b-primaria text-texto" : "border-b-transparent text-texto-fraco hover:text-texto",
                )}
              >
                {a.rotulo}
              </button>
            ))}
          </div>
          <div
            id={`${base}-lista`}
            role="tabpanel"
            aria-labelledby={`${base}-aba-${aba}`}
            className="max-h-[min(26rem,70vh)] overflow-y-auto"
          >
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
            {itens !== null && itens.length > 0 && (
              <ul className="m-0 list-none p-0">
                {itens.map((n) => (
                  <li key={n.id}>
                    <a
                      href={hashDoCard(n.tarefa_id)}
                      onClick={() => aoAbrirItem(n)}
                      className={cn(
                        "flex items-start gap-3 border-b border-borda px-3 py-2.5 text-texto no-underline transicao hover:bg-trilho",
                        !n.lida && "bg-fundo",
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
                        <span className="block truncate text-sm text-texto-fraco">{n.tarefa_titulo}</span>
                        <time dateTime={n.atualizada_em} className="block text-xs text-texto-fraco tabular-nums">
                          {dataHora(n.atualizada_em)}
                        </time>
                      </span>
                      {!n.lida && <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-primaria" />}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {proximo !== null && (
              <div className="p-2 text-center">
                <Button variante="fantasma" tamanho="compacto" onClick={() => void carregarMais()} disabled={carregandoMais}>
                  {carregandoMais ? "Carregando…" : "Carregar mais"}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
