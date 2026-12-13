import { MessageSquare } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { cn } from "../lib/cn";
import type { criarClientePerfil } from "../perfil/api";
import { type ClienteAtende, type PessoaEncaminhamento } from "./api";
import {
  mensagemErroConversa,
  type AbaConversas,
  type ClienteConversas,
  type Contadores,
  type ConversaResumo,
  type DetalheConversa,
  type StatusConversa,
  type StatusWhatsapp,
} from "./api-conversas";
import { ConversaChat } from "./ConversaChat";
import { ConversaInspetor } from "./ConversaInspetor";
import { ConversasLista } from "./ConversasLista";
import { ModalSimular } from "./ModalSimular";

const ATUALIZAR_A_CADA_MS = 20_000;

export interface ConversasTelaProps {
  /** Para a lista de colegas (`@` das notas e seletor de responsável). */
  clienteAtende: ClienteAtende;
  cliente: ClienteConversas;
  clientePerfil: Pick<ReturnType<typeof criarClientePerfil>, "perfilCompleto">;
  usuarioId: string;
  /** "#/disk/conversa/<id>": abre esta conversa ao entrar. */
  conversaDoLink: string | null;
  podeAbrirDossie: boolean;
  /** Avisa o Disk30 quantas não lidas há (o selo da aba). */
  aoContadores?: (c: Contadores) => void;
}

/**
 * Disk30 > Conversas: três colunas (lista, chat com notas internas, Inspetor). Tudo em memória: a busca vai por POST
 * e nenhum nome, telefone ou texto vai para a URL, o armazenamento do navegador ou o log. A lista e a conversa aberta
 * se atualizam a cada 20 s (sem WebSocket na Onda 0).
 */
export function ConversasTela({ clienteAtende, cliente, clientePerfil, usuarioId, conversaDoLink, podeAbrirDossie, aoContadores }: ConversasTelaProps) {
  const [aba, setAba] = useState<AbaConversas>("fila");
  const [status, setStatus] = useState<StatusConversa | "">("");
  const [busca, setBusca] = useState("");
  const [itens, setItens] = useState<ConversaResumo[] | null>(null);
  const [contadores, setContadores] = useState<Contadores | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [selecionada, setSelecionada] = useState<string | null>(conversaDoLink);
  const [detalhe, setDetalhe] = useState<DetalheConversa | null>(null);
  const [erroDetalhe, setErroDetalhe] = useState<string | null>(null);
  const [pessoas, setPessoas] = useState<PessoaEncaminhamento[]>([]);
  const [assinatura, setAssinatura] = useState<string | null>(null);
  const [statusWpp, setStatusWpp] = useState<StatusWhatsapp | null>(null);
  const [simulando, setSimulando] = useState(false);
  const pedidoLista = useRef(0);
  const pedidoDetalhe = useRef(0);
  const avisarContadores = useRef(aoContadores);
  avisarContadores.current = aoContadores;

  const carregarLista = useCallback(async () => {
    const meu = ++pedidoLista.current;
    const r = await cliente.listar({ aba, status: status === "" ? null : status, q: busca });
    if (meu !== pedidoLista.current) return;
    if (!r.ok) {
      setErro(mensagemErroConversa(r));
      return;
    }
    setErro(null);
    setItens(r.dados.itens);
    setContadores(r.dados.contadores);
    avisarContadores.current?.(r.dados.contadores);
  }, [cliente, aba, status, busca]);

  const carregarDetalhe = useCallback(
    async (id: string) => {
      const meu = ++pedidoDetalhe.current;
      const r = await cliente.abrir(id);
      if (meu !== pedidoDetalhe.current) return;
      if (!r.ok) {
        setErroDetalhe(mensagemErroConversa(r));
        setDetalhe(null);
        return;
      }
      setErroDetalhe(null);
      setDetalhe(r.dados);
    },
    [cliente],
  );

  const recarregar = useCallback(() => {
    void carregarLista();
    if (selecionada !== null) void carregarDetalhe(selecionada);
  }, [carregarLista, carregarDetalhe, selecionada]);

  useEffect(() => {
    void carregarLista();
  }, [carregarLista]);

  useEffect(() => {
    if (selecionada === null) {
      setDetalhe(null);
      return;
    }
    void carregarDetalhe(selecionada);
  }, [selecionada, carregarDetalhe]);

  useEffect(() => {
    if (conversaDoLink !== null) setSelecionada(conversaDoLink);
  }, [conversaDoLink]);

  // Atualização periódica (só com a aba visível): a lista e a conversa aberta.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") recarregar();
    }, ATUALIZAR_A_CADA_MS);
    return () => window.clearInterval(id);
  }, [recarregar]);

  // Dados que não mudam a cada conversa: colegas (`@` e responsável), assinatura do perfil e o estado do WhatsApp.
  useEffect(() => {
    let vivo = true;
    void clienteAtende.pessoas(null).then((r) => {
      if (vivo && r.ok) setPessoas(r.dados);
    });
    void clientePerfil.perfilCompleto().then((r) => {
      if (vivo && r.ok) setAssinatura(r.dados.assinatura_mensagem);
    });
    void cliente.statusWhatsapp().then((r) => {
      if (vivo && r.ok) setStatusWpp(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [clienteAtende, clientePerfil, cliente]);

  async function carregarAnteriores() {
    if (detalhe === null) return;
    const primeira = detalhe.mensagens[0];
    if (primeira === undefined) return;
    const r = await cliente.abrir(detalhe.conversa.id, primeira.criado_em);
    if (!r.ok) {
      setErroDetalhe(mensagemErroConversa(r));
      return;
    }
    const novas = r.dados.mensagens.filter((m) => !detalhe.mensagens.some((x) => x.id === m.id));
    setDetalhe({ ...detalhe, mensagens: [...novas, ...detalhe.mensagens], tem_mais: r.dados.tem_mais });
  }

  return (
    <div className="grid gap-4 lg:h-[calc(100dvh-17rem)] lg:min-h-[34rem] lg:grid-cols-[19rem_minmax(0,1fr)_20rem]">
      <ConversasLista
        className={cn(selecionada !== null && "hidden lg:flex")}
        itens={itens}
        contadores={contadores}
        aba={aba}
        aoMudarAba={(a) => {
          setAba(a);
          setItens(null);
        }}
        status={status}
        aoMudarStatus={(s) => {
          setStatus(s);
          setItens(null);
        }}
        aoBuscar={(t) => {
          setBusca(t ?? "");
          setItens(null);
        }}
        buscaAplicada={busca}
        erro={erro}
        selecionada={selecionada}
        aoSelecionar={setSelecionada}
        simuladorDisponivel={statusWpp?.simulador_disponivel === true}
        aoSimular={() => setSimulando(true)}
      />

      {detalhe !== null ? (
        <>
          <ConversaChat
            detalhe={detalhe}
            cliente={cliente}
            pessoas={pessoas}
            usuarioId={usuarioId}
            assinatura={assinatura}
            audioIaConectado={statusWpp === null ? null : statusWpp.ia.audio_ia.conectada === true}
            aoMudou={recarregar}
            aoCarregarAnteriores={() => void carregarAnteriores()}
            aoVoltar={() => setSelecionada(null)}
          />
          <ConversaInspetor detalhe={detalhe} cliente={cliente} podeAbrirDossie={podeAbrirDossie} aoMudou={recarregar} />
        </>
      ) : (
        <div className={cn("flex min-h-[18rem] flex-col items-center justify-center gap-2 rounded-painel border border-dashed border-borda-campo p-8 text-center lg:col-span-2", selecionada === null ? "hidden lg:flex" : "flex")}>
          {erroDetalhe !== null ? (
            <Alert variante="perigo">{erroDetalhe}</Alert>
          ) : selecionada !== null ? (
            <p className="m-0 text-sm text-texto-fraco">Abrindo a conversa…</p>
          ) : (
            <>
              <MessageSquare aria-hidden="true" focusable="false" size={28} className="text-texto-fraco" />
              <p className="m-0 text-sm font-semibold text-texto">Escolha uma conversa</p>
              <p className="m-0 max-w-sm text-xs text-texto-fraco">O texto, o telefone e os anexos só aparecem depois de abrir a conversa, e cada abertura fica registrada na auditoria.</p>
            </>
          )}
        </div>
      )}

      {simulando && (
        <ModalSimular
          aberto
          aoFechar={() => setSimulando(false)}
          cliente={cliente}
          aoSimulado={(id) => {
            setSelecionada(id);
            void carregarLista();
          }}
        />
      )}
    </div>
  );
}
