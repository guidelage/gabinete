import { ClipboardCopy, Landmark, Send, Sparkles, Trash2, Workflow } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";

import { Abas, PainelDeAba } from "../components/ui/abas";
import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/campos";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Tooltip } from "../components/ui/Tooltip";
import { useAvisos } from "../components/ui/toast";
import { ModalEncaminhar } from "../equipe/ModalEncaminhar";
import { cn } from "../lib/cn";
import type { Falha, Resultado } from "../mesa/api";
import { dataHora, mensagemDeErro } from "../mesa/regras";
import { NOME_AREA } from "../rotulos";
import { ESCOPOS, ROTULO_ESCOPO, type ClienteConsulta, type DemandaCriada, type Escopo, type ItemHistorico, type RespostaConsulta } from "./api";
import { CartaoApiPublica } from "./CartaoApiPublica";
import { DialogoDemanda, type DadosDaDemanda } from "./DialogoDemanda";
import { resumoParaCopiar, SUGESTOES } from "./resultado";

const BASE = "consulta";
const AREAS_DO_CARD = ["legislativo", "fiscalizacao", "comunicacao", "atendimento", "articulacao", "administrativo", "chefia"].map((codigo) => ({
  codigo,
  nome: NOME_AREA[codigo] ?? codigo,
}));

/** Pedido de "Virar demanda" ou "Encaminhar" que espera a escolha de título e área no diálogo. */
export interface PedidoDeDemanda {
  titulo: string;
  areaInicial: string;
  tituloInicial: string;
  encaminhar: boolean;
  criar: (d: DadosDaDemanda) => Promise<Resultado<DemandaCriada>>;
  areas?: readonly { codigo: string; nome: string }[];
}

/**
 * Consulta30: a IA unificada do gabinete. Duas abas: "Perguntar ao Gabinete" (cruza Flow30, Disk30, CRM30, Agenda, Escala,
 * Mural, Redes e Radar sob o MESMO acesso de quem pergunta; cada resposta cita registros reais com link interno) e "APIs
 * Públicas" (BrasilAPI, PNCP, Câmara, Senado e DataJud, dado oficial e público). Nada é inventado: sem registro, a resposta diz
 * que não achou. Sem chave de IA o servidor responde em "Modo local analítico".
 */
export function ConsultaTela({ cliente }: { cliente: ClienteConsulta }) {
  const { avisar } = useAvisos();
  const [aba, setAba] = useState("perguntar");
  const [pedido, setPedido] = useState<PedidoDeDemanda | null>(null);
  const [encaminhando, setEncaminhando] = useState<{ cardId: string; rotulo: string } | null>(null);

  const confirmar = useCallback(
    async (dados: DadosDaDemanda) => {
      if (pedido === null) return;
      const r = await pedido.criar(dados);
      if (!r.ok) {
        avisar(r.status === 403 ? "Você não pode criar cards nesta área." : mensagemDeErro(r), "erro");
        return;
      }
      const encaminhar = pedido.encaminhar;
      setPedido(null);
      if (encaminhar) {
        setEncaminhando({ cardId: r.dados.card_id, rotulo: dados.titulo });
        return;
      }
      avisar("Demanda criada no Flow30");
    },
    [avisar, pedido],
  );

  return (
    <div className="grid gap-4">
      <header>
        <h2 className="m-0 flex items-center gap-2 font-display text-lg font-bold">
          <Sparkles aria-hidden="true" focusable="false" size={20} />
          Consulta30
        </h2>
        <p className="m-0 mt-1 text-sm text-texto-fraco">
          Pergunte em linguagem natural. A resposta usa só o que você já pode ver no Base30 e cita cada registro.
        </p>
      </header>
      <Abas
        rotulo="Consulta30"
        base={BASE}
        atual={aba}
        aoMudar={setAba}
        abas={[
          { id: "perguntar", rotulo: "Perguntar ao Gabinete" },
          { id: "apis", rotulo: "APIs Públicas" },
        ]}
      />
      <PainelDeAba base={BASE} id="perguntar" atual={aba}>
        <PerguntarAoGabinete cliente={cliente} aoPedirDemanda={setPedido} />
      </PainelDeAba>
      <PainelDeAba base={BASE} id="apis" atual={aba}>
        <ApisPublicas cliente={cliente} aoPedirDemanda={setPedido} />
      </PainelDeAba>
      {pedido !== null && (
        <DialogoDemanda
          key={pedido.tituloInicial + String(pedido.encaminhar)}
          aberto
          aoFechar={() => setPedido(null)}
          titulo={pedido.titulo}
          areas={pedido.areas ?? AREAS_DO_CARD}
          areaInicial={pedido.areaInicial}
          tituloInicial={pedido.tituloInicial}
          rotuloDoBotao={pedido.encaminhar ? "Criar e encaminhar" : "Criar demanda"}
          aoConfirmar={confirmar}
        />
      )}
      {encaminhando !== null && (
        <ModalEncaminhar aberto aoFechar={() => setEncaminhando(null)} tipo="card" itemId={encaminhando.cardId} rotulo={encaminhando.rotulo} />
      )}
    </div>
  );
}

// --- Perguntar ao Gabinete ---------------------------------------------------------------------------------------------
function PerguntarAoGabinete({ cliente, aoPedirDemanda }: { cliente: ClienteConsulta; aoPedirDemanda: (p: PedidoDeDemanda) => void }) {
  const { avisar } = useAvisos();
  const id = useId();
  const [pergunta, setPergunta] = useState("");
  const [escopos, setEscopos] = useState<Escopo[]>(["tudo"]);
  const [enviando, setEnviando] = useState(false);
  const [resposta, setResposta] = useState<(RespostaConsulta & { pergunta: string }) | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [historico, setHistorico] = useState<ItemHistorico[] | null>(null);

  const carregar = useCallback(async () => {
    const r = await cliente.historico();
    setHistorico(r.ok ? r.dados.itens : []);
  }, [cliente]);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  function alternar(e: Escopo) {
    setEscopos((atual) => {
      if (e === "tudo") return ["tudo"];
      const sem = atual.filter((x) => x !== "tudo");
      const novo = sem.includes(e) ? sem.filter((x) => x !== e) : [...sem, e];
      return novo.length === 0 ? ["tudo"] : novo;
    });
  }

  async function perguntar(texto: string = pergunta) {
    const p = texto.trim();
    if (p.length < 3 || enviando) return;
    setEnviando(true);
    setFalha(null);
    const r = await cliente.perguntar({ pergunta: p, escopos: escopos.includes("tudo") ? [] : escopos });
    setEnviando(false);
    if (!r.ok) {
      setFalha(r);
      return;
    }
    setResposta({ ...r.dados, pergunta: p });
    void carregar();
  }

  function abrirDoHistorico(item: ItemHistorico) {
    setPergunta(item.pergunta);
    setResposta({
      id: item.id,
      modo: item.modo,
      aviso: null,
      resposta: item.resposta,
      escopos: [],
      fontes: item.fontes,
      pergunta: item.pergunta,
    });
    setFalha(null);
  }

  async function apagar(item: ItemHistorico) {
    const r = await cliente.apagarHistorico(item.id);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    if (resposta?.id === item.id) setResposta(null);
    void carregar();
  }

  async function copiar() {
    if (resposta === null) return;
    try {
      await navigator.clipboard.writeText(resumoParaCopiar(resposta.pergunta, resposta.resposta, resposta.fontes));
      avisar("Resumo copiado");
    } catch {
      avisar("Não foi possível copiar. Selecione o texto e copie à mão.", "erro");
    }
  }

  const pedidoDaResposta = (encaminhar: boolean): PedidoDeDemanda | null =>
    resposta === null
      ? null
      : {
          titulo: encaminhar ? "Encaminhar a resposta" : "Virar demanda no Flow30",
          areaInicial: "legislativo",
          tituloInicial: `Consulta30: ${resposta.pergunta}`.slice(0, 160),
          encaminhar,
          criar: (d) => cliente.virarDemanda(resposta.id, { area: d.area, titulo: d.titulo, prioridade: d.prioridade }),
        };

  return (
    <div className="grid gap-4 md:grid-cols-[16rem_1fr]">
      <aside aria-label="Histórico de perguntas" className="grid content-start gap-2">
        <h3 className="m-0 font-display text-sm font-bold">Suas perguntas</h3>
        {historico === null ? (
          <Carregando>
            <Esqueleto className="h-24 w-full" />
          </Carregando>
        ) : historico.length === 0 ? (
          <p className="m-0 text-sm text-texto-fraco">Nada por aqui ainda. O histórico é só seu.</p>
        ) : (
          <ul className="m-0 grid list-none gap-1 p-0">
            {historico.map((h) => (
              <li key={h.id} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => abrirDoHistorico(h)}
                  className={cn(
                    "min-w-0 flex-1 cursor-pointer rounded-campo border border-transparent bg-transparent px-2 py-1.5 text-left text-sm text-texto transicao active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-foco",
                    "[@media(any-hover:hover)]:hover:bg-trilho/70",
                    resposta?.id === h.id && "border-borda-campo bg-selecao",
                  )}
                >
                  <span className="block truncate font-semibold">{h.pergunta}</span>
                  <span className="block text-xs text-texto-fraco tabular-nums">{dataHora(h.criado_em)}</span>
                </button>
                <Tooltip content="Apagar do histórico">
                  <button
                    type="button"
                    aria-label={`Apagar do histórico: ${h.pergunta}`}
                    onClick={() => void apagar(h)}
                    className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-transparent bg-transparent text-texto-fraco transicao active:scale-90 [@media(any-hover:hover)]:hover:bg-perigo-suave [@media(any-hover:hover)]:hover:text-perigo focus-visible:outline-2 focus-visible:outline-foco"
                  >
                    <Trash2 aria-hidden="true" focusable="false" size={15} />
                  </button>
                </Tooltip>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <section aria-label="Pergunta e resposta" className="grid min-w-0 content-start gap-3">
        <form
          className="grid gap-2 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao"
          onSubmit={(e) => {
            e.preventDefault();
            void perguntar();
          }}
        >
          <label htmlFor={`${id}-pergunta`} className="text-sm font-semibold">
            Pergunte ao Gabinete
          </label>
          <Textarea
            id={`${id}-pergunta`}
            value={pergunta}
            rows={3}
            maxLength={500}
            placeholder="Ex.: quais demandas de saneamento estão paradas?"
            onChange={(e) => setPergunta(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void perguntar();
              }
            }}
          />
          <div role="group" aria-label="Onde procurar" className="flex flex-wrap gap-1.5">
            {ESCOPOS.map((e) => (
              <button
                key={e}
                type="button"
                aria-pressed={escopos.includes(e)}
                onClick={() => alternar(e)}
                className={cn(
                  "h-8 cursor-pointer rounded-pilula border px-3 text-sm font-semibold transicao active:scale-95 motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-foco",
                  escopos.includes(e)
                    ? "border-primaria bg-primaria text-sobre-primaria"
                    : "border-borda-campo bg-superficie text-texto [@media(any-hover:hover)]:hover:bg-trilho/60",
                )}
              >
                {ROTULO_ESCOPO[e]}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5" aria-label="Sugestões">
              {SUGESTOES.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setPergunta(s);
                    void perguntar(s);
                  }}
                  className="cursor-pointer rounded-pilula border border-borda bg-transparent px-2.5 py-1 text-xs text-texto-fraco transicao active:scale-95 [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:text-texto focus-visible:outline-2 focus-visible:outline-foco"
                >
                  {s}
                </button>
              ))}
            </div>
            <Button type="submit" variante="primaria" disabled={enviando || pergunta.trim().length < 3}>
              {enviando ? "Consultando…" : "Perguntar"}
            </Button>
          </div>
        </form>

        {enviando && (
          <Carregando texto="Consultando o gabinete…">
            <Esqueleto className="h-28 w-full" />
          </Carregando>
        )}
        {falha !== null && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
        {resposta !== null && !enviando && (
          <article aria-label="Resposta" className="grid gap-3 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variante={resposta.modo === "byok" ? "destaque" : "neutro"}>{resposta.modo === "byok" ? "BYOK" : "Modo local"}</Badge>
              {resposta.escopos
                .filter((e) => !e.acesso)
                .map((e) => (
                  <Badge key={e.escopo}>Sem acesso: {e.rotulo}</Badge>
                ))}
            </div>
            {resposta.aviso === "llm_indisponivel" && (
              <Alert variante="atencao" className="mb-0">
                A IA configurada não respondeu. Esta é a resposta do modo local, montada só com os seus registros.
              </Alert>
            )}
            <p className="m-0 text-sm break-words whitespace-pre-wrap">{resposta.resposta}</p>
            {resposta.fontes.length > 0 && (
              <div>
                <h3 className="m-0 mb-1.5 font-display text-sm font-bold">Fontes</h3>
                <ul className="m-0 grid list-none gap-1.5 p-0 sm:grid-cols-2">
                  {resposta.fontes.map((f) => (
                    <li key={f.href + f.rotulo}>
                      <a
                        href={f.href}
                        className="flex items-center justify-between gap-2 rounded-campo border border-borda-campo bg-superficie px-3 py-2 text-sm text-texto no-underline transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:border-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
                      >
                        <span className="min-w-0 truncate">{f.rotulo}</span>
                        <span className="shrink-0 text-xs text-texto-fraco">{ROTULO_ESCOPO[f.escopo as Escopo] ?? f.escopo}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variante="secundaria"
                tamanho="compacto"
                onClick={() => {
                  const p = pedidoDaResposta(false);
                  if (p) aoPedirDemanda(p);
                }}
              >
                <Workflow aria-hidden="true" focusable="false" size={15} />
                Virar demanda no Flow30
              </Button>
              <Button
                variante="secundaria"
                tamanho="compacto"
                onClick={() => {
                  const p = pedidoDaResposta(true);
                  if (p) aoPedirDemanda(p);
                }}
              >
                <Send aria-hidden="true" focusable="false" size={15} />
                Encaminhar
              </Button>
              <Button variante="fantasma" tamanho="compacto" onClick={() => void copiar()}>
                <ClipboardCopy aria-hidden="true" focusable="false" size={15} />
                Copiar resumo
              </Button>
            </div>
          </article>
        )}
      </section>
    </div>
  );
}

// --- APIs Públicas -------------------------------------------------------------------------------------------------------
function ApisPublicas({ cliente, aoPedirDemanda }: { cliente: ClienteConsulta; aoPedirDemanda: (p: PedidoDeDemanda) => void }) {
  const [datajudPronto, setDatajudPronto] = useState<boolean | null>(null);
  useEffect(() => {
    let vivo = true;
    void cliente.catalogo().then((r) => {
      if (vivo && r.ok) setDatajudPronto(r.dados.itens.find((i) => i.fonte === "datajud")?.estado === "pronto");
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);
  const cartoes = useMemo(
    () => [
      { fonte: "brasilapi" as const, chave: "cnpj", titulo: "CNPJ (BrasilAPI)", campo: "CNPJ", dica: "14 dígitos, com ou sem pontuação", consultar: (v: string) => cliente.cnpj(v.replace(/[.\-/\s]/g, "")) },
      { fonte: "brasilapi" as const, chave: "cep", titulo: "CEP (BrasilAPI)", campo: "CEP", dica: "8 dígitos", consultar: (v: string) => cliente.cep(v.replace(/\D/g, "")) },
      { fonte: "pncp" as const, chave: "pncp", titulo: "Contratações (PNCP)", campo: "Objeto da contratação", dica: "Ex.: ambulância, merenda; filtra o RJ", consultar: (v: string) => cliente.pncp(v) },
      { fonte: "camara" as const, chave: "camara", titulo: "Proposições (Câmara dos Deputados)", campo: "Palavra-chave", dica: "Ementa da proposição", consultar: (v: string) => cliente.camara(v) },
      { fonte: "senado" as const, chave: "senado", titulo: "Matérias (Senado Federal)", campo: "Palavra-chave", dica: "Ementa da matéria", consultar: (v: string) => cliente.senado(v) },
      {
        fonte: "datajud" as const,
        chave: "datajud",
        titulo: "Processo (DataJud / TJRJ)",
        campo: "Número do processo",
        dica: "Número único do CNJ, 20 dígitos",
        consultar: (v: string, tribunal?: string) => cliente.datajud(v, tribunal ?? "TJRJ"),
      },
    ],
    [cliente],
  );
  return (
    <div className="grid gap-4">
      <p className="m-0 flex items-center gap-2 text-sm text-texto-fraco">
        <Landmark aria-hidden="true" focusable="false" size={16} />
        Dados públicos e oficiais. Cada consulta passa pelo servidor do gabinete; nenhum dado de cidadão sai daqui.
      </p>
      <ul aria-label="Fontes públicas" className="m-0 grid list-none gap-4 p-0 lg:grid-cols-2">
        {cartoes.map((c) => (
          <CartaoApiPublica
            key={c.chave}
            fonte={c.fonte}
            titulo={c.titulo}
            campo={c.campo}
            dica={c.dica}
            consultar={c.consultar}
            comTribunal={c.chave === "datajud"}
            indisponivel={c.chave === "datajud" && datajudPronto === false}
            cliente={cliente}
            aoPedirDemanda={aoPedirDemanda}
          />
        ))}
      </ul>
    </div>
  );
}
