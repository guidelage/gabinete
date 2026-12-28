import { Check, Search, Send } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { cn } from "../lib/cn";
import type { Resultado } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { tocarEnvio } from "../notificacoes/som";
import { NOME_DO_NIVEL, versaoDoAvatar } from "./Organograma";
import { criarClienteEquipe, type ClienteEquipe, type DestinatarioEncaminhar, type TipoDeReferencia } from "./api";
import { abrirChatCom } from "./ChatFlutuante";
import { MODULO_DA_REFERENCIA } from "./CartaoEncaminhado";

export const LIMITE_RECADO_ENCAMINHAR = 500;
const clientePadrao = criarClienteEquipe();

const MENSAGEM_FALHA: Record<string, string> = {
  destinatario_sem_acesso: "Essa pessoa não tem acesso a este item. Escolha outra.",
  canal_sem_acesso: "Há quem veja este canal sem acesso ao item.",
  http_404: "Você não tem mais acesso a este item.",
};

/**
 * Um card que só nasce quando o destinatário é confirmado (Consulta30): quem cria é o servidor, num pedido só, junto
 * com o encaminhamento. Cancelar não deixa nada para trás. O objeto precisa ser o mesmo entre renders.
 */
export interface CardAindaNaoCriado {
  destinatarios: () => Promise<Resultado<{ itens: DestinatarioEncaminhar[] }>>;
  encaminhar: (destinatarioId: string, recado: string | undefined) => Promise<Resultado<{ href: string }>>;
}

/** Ou o item já existe (`itemId`), ou é um card ainda por criar (`novo`). */
type Alvo =
  | {
      tipo: TipoDeReferencia;
      /** O id do item (card, protocolo, cidadão ou pauta). Só o id vai à API; a prévia o destinatário resolve com o acesso dele. */
      itemId: string;
      novo?: undefined;
    }
  | { tipo: "card"; itemId?: undefined; novo: CardAindaNaoCriado };

type Props = Alvo & {
  aberto: boolean;
  aoFechar: () => void;
  /** Nome do item para o cabeçalho (quem encaminha já o vê na tela). Opcional. */
  rotulo?: string;
  /** Troca o cliente HTTP (testes). */
  cliente?: ClienteEquipe;
  somAtivo?: boolean;
};

/** A recusa em frase de tela. No card ainda por criar, 403 sem código próprio é falta de escrita na área. */
function textoDaFalha(r: { ok: false; status: number; codigo: string }, cardNovo: boolean): string {
  const fixa = MENSAGEM_FALHA[r.codigo];
  if (fixa !== undefined) return fixa;
  return cardNovo && r.status === 403 ? "Você não pode criar cards nesta área." : mensagemDeErro(r);
}

/**
 * "Encaminhar" um item interno a um colega (PR #61). Montado no `document.body` (createPortal), como as outras camadas
 * da tela. A lista traz SÓ colegas ativos que realmente têm acesso ao item (`/equipe/encaminhar/destinatarios`); a recusa
 * real continua no banco. O recado é opcional (até 500 caracteres) e `Enter` envia. Depois de enviar, oferece abrir a conversa.
 */
export function ModalEncaminhar({ aberto, aoFechar, tipo, itemId, novo, rotulo, cliente = clientePadrao, somAtivo = false }: Props) {
  const [lista, setLista] = useState<DestinatarioEncaminhar[] | null>(null);
  const [erroLista, setErroLista] = useState<string | null>(null);
  const [busca, setBusca] = useState("");
  const [escolhido, setEscolhido] = useState<string | null>(null);
  const [recado, setRecado] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [enviadoPara, setEnviadoPara] = useState<DestinatarioEncaminhar | null>(null);
  const [cardCriado, setCardCriado] = useState<string | null>(null);
  const idBusca = useId();
  const idRecado = useId();
  const campoBusca = useRef<HTMLInputElement>(null);
  const modulo = MODULO_DA_REFERENCIA[tipo];

  useEffect(() => {
    if (!aberto) return;
    setLista(null);
    setErroLista(null);
    setBusca("");
    setEscolhido(null);
    setRecado("");
    setErro(null);
    setEnviadoPara(null);
    setCardCriado(null);
    let ativo = true;
    const pedido = novo !== undefined ? novo.destinatarios() : cliente.destinatariosDoEncaminhamento(tipo, itemId);
    void pedido.then((r) => {
      if (!ativo) return;
      if (r.ok) setLista(r.dados.itens);
      else setErroLista(textoDaFalha(r, novo !== undefined));
    });
    return () => {
      ativo = false;
    };
  }, [aberto, cliente, tipo, itemId, novo]);

  // O diálogo abre com o cursor na busca: já dá para digitar o nome do colega.
  useEffect(() => {
    if (!aberto) return;
    const t = window.setTimeout(() => campoBusca.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [aberto]);

  const visiveis = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    return (lista ?? []).filter((d) => termo === "" || d.nome.toLowerCase().includes(termo) || (d.handle ?? "").toLowerCase().includes(termo));
  }, [lista, busca]);

  async function enviar() {
    const alvo = lista?.find((d) => d.id === escolhido);
    if (!alvo || enviando) return;
    setEnviando(true);
    setErro(null);
    const limpo = recado.trim();
    const r =
      novo !== undefined
        ? await novo.encaminhar(alvo.id, limpo === "" ? undefined : limpo)
        : await cliente.encaminhar({
            ref_tipo: tipo,
            ref_id: itemId,
            destinatario_id: alvo.id,
            ...(limpo === "" ? {} : { comentario: limpo }),
          });
    setEnviando(false);
    if (!r.ok) {
      setErro(textoDaFalha(r, novo !== undefined));
      return;
    }
    if ("href" in r.dados) setCardCriado(r.dados.href);
    if (somAtivo) tocarEnvio();
    setEnviadoPara(alvo);
  }

  /** Setas entre os colegas (grupo de rádio): mover o foco já escolhe, e só quem está marcado fica na ordem do Tab. */
  function aoTeclarLista(e: KeyboardEvent<HTMLUListElement>) {
    const passo = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (passo === 0 || visiveis.length === 0) return;
    e.preventDefault();
    // Parte de quem está com o foco no grupo (ou, sem foco nele, de quem está marcado).
    const focado = (document.activeElement as HTMLElement | null)?.getAttribute?.("data-destinatario");
    const atual = visiveis.findIndex((d) => d.id === (focado ?? escolhido));
    const proximo = visiveis[(atual === -1 ? (passo === 1 ? 0 : visiveis.length - 1) : (atual + passo + visiveis.length) % visiveis.length)];
    if (!proximo) return;
    setEscolhido(proximo.id);
    e.currentTarget.querySelector<HTMLElement>(`[data-destinatario='${proximo.id}']`)?.focus();
  }

  function aoTeclarRecado(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void enviar();
    }
  }

  const excedeu = recado.length > LIMITE_RECADO_ENCAMINHAR;
  if (typeof document === "undefined") return null;
  return createPortal(
    <Dialog
      aberto={aberto}
      aoFechar={aoFechar}
      sobretitulo={modulo.nome}
      titulo="Encaminhar para um colega"
      // Com o card sendo criado, fechar não desfaz o pedido: o diálogo espera a resposta.
      bloqueado={novo !== undefined && enviando}
      rodape={
        enviadoPara === null ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {escolhido === null && (
              <p data-dica-encaminhar="" className="m-0 mr-auto text-xs text-texto-fraco">
                Escolha um colega para encaminhar.
              </p>
            )}
            <Button variante="secundaria" onClick={aoFechar} disabled={novo !== undefined && enviando}>
              Cancelar
            </Button>
            <Button onClick={() => void enviar()} disabled={escolhido === null || enviando || excedeu}>
              {enviando ? "Enviando…" : novo !== undefined ? "Criar card e encaminhar" : "Encaminhar"}
            </Button>
          </div>
        ) : (
          <div className="flex justify-end gap-2">
            <Button variante="secundaria" onClick={aoFechar}>
              Fechar
            </Button>
            <Button
              data-acao-conversa=""
              onClick={() => {
                // A mesma conversa que o botão "Enviar mensagem" do perfil abre: o chat flutuante (ou a aba, se já estiver nela).
                const id = enviadoPara.id;
                aoFechar();
                abrirChatCom(id);
              }}
            >
              Abrir conversa
            </Button>
          </div>
        )
      }
    >
      {enviadoPara !== null ? (
        <div className="grid gap-2">
          <p role="status" data-encaminhado className="m-0 flex items-center gap-2 text-sm text-texto">
            <Check aria-hidden="true" focusable="false" size={16} className="text-sucesso" />
            Encaminhado para {enviadoPara.nome}.
          </p>
          {cardCriado !== null && (
            <a href={cardCriado} onClick={aoFechar} className="w-fit text-sm font-semibold text-link underline">
              Abrir o card no Flow30
            </a>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {rotulo && <p className="m-0 truncate text-sm text-texto-fraco">{rotulo}</p>}
          {novo !== undefined && <p className="mx-0 mt-0 mb-2 text-xs text-texto-fraco">O card só é criado quando você confirmar.</p>}
          <div className="relative">
            <label htmlFor={idBusca} className="sr-only">
              Buscar colega
            </label>
            <Search aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-texto-fraco" />
            <input
              ref={campoBusca}
              id={idBusca}
              type="search"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar colega com acesso"
              autoComplete="off"
              className="h-9 w-full rounded-pilula border border-borda-campo bg-superficie pr-3 pl-8 text-sm text-texto transicao placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
            />
          </div>
          {erroLista !== null && (
            <p role="alert" className="m-0 text-sm text-perigo">
              {erroLista}
            </p>
          )}
          {lista === null && erroLista === null && (
            <Carregando>
              <Esqueleto className="mb-2 h-10 w-full" />
              <Esqueleto className="h-10 w-full" />
            </Carregando>
          )}
          {lista !== null && (
            <ul
              role="radiogroup"
              aria-label="Colegas com acesso a este item"
              onKeyDown={aoTeclarLista}
              className="m-0 max-h-60 list-none space-y-1 overflow-y-auto p-0"
            >
              {visiveis.map((d, i) => (
                <li key={d.id} role="presentation">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={escolhido === d.id}
                    tabIndex={(escolhido === null ? i === 0 : escolhido === d.id) ? 0 : -1}
                    data-destinatario={d.id}
                    onClick={() => setEscolhido(d.id)}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2.5 rounded-campo border bg-superficie px-2.5 py-1.5 text-left transicao",
                      "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foco",
                      escolhido === d.id ? "border-foco bg-selecao" : "border-borda-cartao [@media(any-hover:hover)]:hover:bg-selecao",
                    )}
                  >
                    <Avatar nome={d.nome} usuarioId={d.id} versao={versaoDoAvatar(d.avatar_url)} tamanho="medio" decorativo />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-texto">{d.nome}</span>
                      <span className="block truncate text-xs text-texto-fraco">
                        {d.titulo_cargo ?? NOME_DO_NIVEL[d.nivel as keyof typeof NOME_DO_NIVEL] ?? d.nivel}
                      </span>
                    </span>
                    {escolhido === d.id && <Check aria-hidden="true" focusable="false" size={16} className="shrink-0 text-sucesso" />}
                  </button>
                </li>
              ))}
              {visiveis.length === 0 && (
                <li className="px-2 py-3 text-center text-sm text-texto-fraco">
                  {lista.length === 0 ? (novo !== undefined ? "Ninguém mais veria um card desta área." : "Ninguém mais tem acesso a este item.") : "Ninguém encontrado."}
                </li>
              )}
            </ul>
          )}
          <div>
            <label htmlFor={idRecado} className="mb-1 block text-xs font-medium text-texto-fraco">
              Recado (opcional)
            </label>
            <input
              id={idRecado}
              type="text"
              value={recado}
              maxLength={LIMITE_RECADO_ENCAMINHAR + 50}
              onChange={(e) => setRecado(e.target.value)}
              onKeyDown={aoTeclarRecado}
              aria-invalid={excedeu}
              placeholder="Uma linha para quem recebe"
              className="h-10 w-full rounded-input border border-borda-campo bg-superficie px-3 text-sm text-texto transicao placeholder:text-texto-fraco aria-invalid:border-perigo focus-visible:outline-2 focus-visible:outline-foco"
            />
            {(excedeu || recado.length > LIMITE_RECADO_ENCAMINHAR * 0.8) && (
              <p className={cn("m-0 mt-1 text-[0.6875rem] tabular-nums", excedeu ? "text-perigo" : "text-texto-fraco")}>
                {recado.length}/{LIMITE_RECADO_ENCAMINHAR}
              </p>
            )}
          </div>
          {erro !== null && (
            <p role="alert" className="m-0 text-sm text-perigo">
              {erro}
            </p>
          )}
        </div>
      )}
    </Dialog>,
    document.body,
  );
}

interface BotaoProps {
  tipo: TipoDeReferencia;
  itemId: string;
  rotulo?: string;
  className?: string;
  cliente?: ClienteEquipe;
}

/** Botão discreto "Encaminhar" que abre o modal. Quem vê o item pode tentar; a lista só traz quem tem acesso e o banco recusa o resto. */
export function BotaoEncaminhar({ tipo, itemId, rotulo, className, cliente }: BotaoProps) {
  const [aberto, setAberto] = useState(false);
  return (
    <>
      <Button variante="secundaria" tamanho="compacto" className={className} onClick={() => setAberto(true)} data-encaminhar={tipo}>
        <Send aria-hidden="true" focusable="false" size={14} />
        Encaminhar
      </Button>
      {aberto && (
        <ModalEncaminhar
          aberto
          aoFechar={() => setAberto(false)}
          tipo={tipo}
          itemId={itemId}
          {...(rotulo === undefined ? {} : { rotulo })}
          {...(cliente === undefined ? {} : { cliente })}
        />
      )}
    </>
  );
}
