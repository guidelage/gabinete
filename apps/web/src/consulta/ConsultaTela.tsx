import { PanelLeftClose, PanelLeftOpen, Send, Sparkles, Workflow } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Badge } from "../components/ui/badge";
import { Dialog } from "../components/ui/dialog";
import { MenuAcoes } from "../components/ui/menu-acoes";
import { Dica } from "../components/ui/Dica";
import { cn } from "../lib/cn";
import { useAvisos } from "../components/ui/toast";
import { criarClienteDrive, type ClienteDrive, type ItemDrive } from "../drive/api-drive";
import { SeletorDrive } from "../drive/SeletorDrive";
import { ModalEncaminhar } from "../equipe/ModalEncaminhar";
import type { Resultado } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { NOME_AREA } from "../rotulos";
import {
  FONTES_PADRAO,
  pedidoDasFontes,
  type AnexoDaMensagem,
  type ClienteConsulta,
  type ConversaResumo,
  type DemandaCriada,
  type FontesDaPesquisa,
  type MensagemConsulta,
  type PreviaDaDemanda,
  type Projeto,
} from "./api";
import { ApisPublicasDialogo } from "./ApisPublicasDialogo";
import { BarraLateral, DialogoDeConversa, DialogoDeProjeto, type AcaoDeConversa, type AcaoDeProjeto } from "./BarraLateral";
import { Compositor } from "./Compositor";
import { CARTOES_INICIAIS, consumirPerguntaDaCentral, PONTO_DO_PROJETO } from "./conversas-util";
import { DialogoDemanda, type DadosDaDemanda } from "./DialogoDemanda";
import { Mensagens } from "./Mensagens";
import { resumoParaCopiar } from "./resultado";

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
  /** Só nos pedidos que vêm de uma conversa: o que o card não leva na área escolhida. */
  previa?: (area: string) => Promise<Resultado<PreviaDaDemanda>>;
  areas?: readonly { codigo: string; nome: string }[];
}

/**
 * Consulta30: a IA do gabinete em conversa. Coluna esquerda com projetos e conversas (privados de quem as vê, RLS por
 * usuário no banco), fio de mensagens no centro e compositor flutuante. Cada resposta cruza só o que a pessoa já pode
 * ver no Base30 e cita os registros; sem chave de IA o servidor responde em "Modo local analítico". As fontes públicas
 * (BrasilAPI, PNCP, Câmara, Senado, DataJud) abrem num diálogo, não mais numa aba.
 */
export function ConsultaTela({ cliente, clienteDrive }: { cliente: ClienteConsulta; clienteDrive?: ClienteDrive }) {
  const { avisar } = useAvisos();
  const [seletorDrive, setSeletorDrive] = useState(false);
  const [recolhida, setRecolhida] = useState(false);
  const [projetos, setProjetos] = useState<Projeto[]>([]);
  const [conversas, setConversas] = useState<ConversaResumo[] | null>(null);
  const [projetoFiltro, setProjetoFiltro] = useState<string | null>(null);
  const [busca, setBusca] = useState("");
  const [atualId, setAtualId] = useState<string | null>(null);
  const [mensagens, setMensagens] = useState<MensagemConsulta[]>([]);
  const [anexos, setAnexos] = useState<AnexoDaMensagem[]>([]);
  const [fontes, setFontes] = useState<FontesDaPesquisa>(FONTES_PADRAO);
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [acaoConversa, setAcaoConversa] = useState<AcaoDeConversa | null>(null);
  const [acaoProjeto, setAcaoProjeto] = useState<AcaoDeProjeto | null>(null);
  const [fontesAbertas, setFontesAbertas] = useState(false);
  const [listaMovel, setListaMovel] = useState(false);
  const [pedido, setPedido] = useState<PedidoDeDemanda | null>(null);
  const [encaminhando, setEncaminhando] = useState<{ cardId: string; rotulo: string } | null>(null);
  const consumiu = useRef(false);

  const recarregarConversas = useCallback(async () => {
    const r = await cliente.conversas(busca);
    setConversas(r.ok ? projetoFiltro === null ? r.dados.itens : r.dados.itens.filter((c) => c.projeto_id === projetoFiltro) : []);
  }, [cliente, busca, projetoFiltro]);
  const recarregarProjetos = useCallback(async () => {
    const r = await cliente.projetos();
    if (r.ok) setProjetos(r.dados.itens);
  }, [cliente]);

  useEffect(() => {
    void recarregarConversas();
  }, [recarregarConversas]);
  useEffect(() => {
    void recarregarProjetos();
  }, [recarregarProjetos]);

  const nova = useCallback(() => {
    setAtualId(null);
    setMensagens([]);
    setAnexos([]);
    setAviso(null);
  }, []);

  const abrir = useCallback(
    async (id: string) => {
      const r = await cliente.conversa(id);
      if (!r.ok) {
        avisar(mensagemDeErro(r), "erro");
        return;
      }
      setAtualId(id);
      setMensagens(r.dados.mensagens);
      setAnexos(r.dados.anexos_pendentes ?? []);
      setAviso(null);
    },
    [avisar, cliente],
  );

  /** Garante uma conversa (cria na primeira mensagem ou no primeiro anexo) e devolve o id. */
  const garantirConversa = useCallback(async (): Promise<string | null> => {
    if (atualId !== null) return atualId;
    const r = await cliente.criarConversa({ projeto_id: projetoFiltro, escopos: pedidoDasFontes(fontes).escopos });
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return null;
    }
    setAtualId(r.dados.id);
    return r.dados.id;
  }, [atualId, avisar, cliente, fontes, projetoFiltro]);

  const enviar = useCallback(
    async (texto: string): Promise<boolean> => {
      const conversaId = await garantirConversa();
      if (conversaId === null) return false;
      const provisorio: MensagemConsulta = { id: `local-${String(mensagens.length)}`, papel: "usuario", conteudo: texto, anexos };
      setMensagens((atuais) => [...atuais, provisorio]);
      setEnviando(true);
      setAviso(null);
      const r = await cliente.enviarMensagem(conversaId, { conteudo: texto, anexo_ids: anexos.map((a) => a.id), ...pedidoDasFontes(fontes) });
      setEnviando(false);
      if (!r.ok) {
        setMensagens((atuais) => atuais.filter((m) => m.id !== provisorio.id));
        avisar(mensagemDeErro(r), "erro");
        return false;
      }
      setMensagens((atuais) => [...atuais.filter((m) => m.id !== provisorio.id), r.dados.mensagem_usuario, r.dados.mensagem]);
      setAnexos([]);
      setAviso(r.dados.aviso);
      void recarregarConversas();
      void recarregarProjetos();
      return true;
    },
    [anexos, avisar, cliente, fontes, garantirConversa, mensagens.length, recarregarConversas, recarregarProjetos],
  );

  /** Edita uma mensagem já enviada: o servidor apaga o que veio depois e gera a nova resposta (devolve a conversa inteira). */
  const editar = useCallback(
    async (m: MensagemConsulta, texto: string): Promise<boolean> => {
      if (atualId === null) return false;
      setEnviando(true);
      setAviso(null);
      const r = await cliente.editarMensagem(atualId, m.id, { conteudo: texto, ...pedidoDasFontes(fontes) });
      setEnviando(false);
      if (!r.ok) {
        avisar(mensagemDeErro(r), "erro");
        return false;
      }
      setMensagens(r.dados.mensagens);
      setAviso(r.dados.aviso);
      void recarregarConversas();
      return true;
    },
    [atualId, avisar, cliente, fontes, recarregarConversas],
  );

  // Pergunta que veio da barra da Central: abre uma conversa nova e envia uma única vez.
  useEffect(() => {
    if (consumiu.current) return;
    consumiu.current = true;
    const texto = consumirPerguntaDaCentral();
    if (texto !== null) void enviar(texto);
  }, [enviar]);

  async function anexar(arquivo: File) {
    const conversaId = await garantirConversa();
    if (conversaId === null) return;
    const r = await cliente.anexar(conversaId, arquivo);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    setAnexos((atuais) => [...atuais, r.dados]);
  }
  const drive = useMemo<ClienteDrive>(() => clienteDrive ?? criarClienteDrive(), [clienteDrive]);
  async function anexarDoDrive(item: ItemDrive): Promise<boolean> {
    const conversaId = await garantirConversa();
    if (conversaId === null) return false;
    const r = await drive.anexarNaConsulta(conversaId, item.id);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return false;
    }
    setAnexos((atuais) => [...atuais, r.dados]);
    return true;
  }
  async function removerAnexo(id: string) {
    const r = await cliente.removerAnexo(id);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    setAnexos((atuais) => atuais.filter((a) => a.id !== id));
  }

  // --- ações de conversa e projeto ---
  const fixar = async (c: ConversaResumo) => {
    const r = await cliente.editarConversa(c.id, { fixada: !c.fixada });
    if (!r.ok) avisar(mensagemDeErro(r), "erro");
    void recarregarConversas();
  };
  const renomear = async (id: string, titulo: string) => {
    const r = await cliente.editarConversa(id, { titulo });
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setAcaoConversa(null);
    void recarregarConversas();
  };
  const mover = async (id: string, projetoId: string | null) => {
    const r = await cliente.editarConversa(id, { projeto_id: projetoId });
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setAcaoConversa(null);
    void recarregarConversas();
    void recarregarProjetos();
  };
  const apagarConversa = async (id: string) => {
    const r = await cliente.apagarConversa(id);
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setAcaoConversa(null);
    if (atualId === id) nova();
    void recarregarConversas();
    void recarregarProjetos();
  };
  const salvarProjeto = async (id: string | null, nome: string, cor: Projeto["cor_token"]) => {
    const r = id === null ? await cliente.criarProjeto({ nome, cor_token: cor }) : await cliente.editarProjeto(id, { nome, cor_token: cor });
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setAcaoProjeto(null);
    void recarregarProjetos();
  };
  const apagarProjeto = async (id: string) => {
    const r = await cliente.apagarProjeto(id);
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setAcaoProjeto(null);
    if (projetoFiltro === id) setProjetoFiltro(null);
    void recarregarProjetos();
    void recarregarConversas();
  };

  // --- ações da resposta ---
  const perguntaAntesDe = (m: MensagemConsulta): string => {
    const i = mensagens.findIndex((x) => x.id === m.id);
    return mensagens.slice(0, Math.max(i, 0)).reverse().find((x) => x.papel === "usuario")?.conteudo ?? "Consulta30";
  };
  async function copiar(m: MensagemConsulta) {
    try {
      await navigator.clipboard.writeText(resumoParaCopiar(perguntaAntesDe(m), m.conteudo, m.fontes ?? []));
      avisar("Resumo copiado");
    } catch {
      avisar("Não foi possível copiar. Selecione o texto e copie à mão.", "erro");
    }
  }
  function pedirDemanda(m: MensagemConsulta, encaminhar: boolean) {
    if (atualId === null) return;
    const conversaId = atualId;
    setPedido({
      titulo: encaminhar ? "Encaminhar a resposta" : "Virar demanda no Flow30",
      areaInicial: "legislativo",
      tituloInicial: `Consulta30: ${perguntaAntesDe(m)}`.slice(0, 160),
      encaminhar,
      criar: (d) => cliente.virarDemandaDaMensagem(conversaId, m.id, { area: d.area, titulo: d.titulo, prioridade: d.prioridade }),
      previa: (area) => cliente.previaDaDemanda(conversaId, { area, mensagem_id: m.id }),
    });
  }
  /** A conversa inteira (título, turnos e fontes) vira um card; "Encaminhar" abre o mesmo fluxo e depois o Encaminhar do card. */
  function pedirDemandaDaConversa(encaminhar: boolean) {
    if (atualId === null) return;
    const conversaId = atualId;
    const titulo = conversas?.find((c) => c.id === conversaId)?.titulo ?? "Conversa";
    setPedido({
      titulo: encaminhar ? "Encaminhar a conversa inteira" : "Virar demanda com a conversa inteira",
      areaInicial: "legislativo",
      tituloInicial: `Consulta30: ${titulo}`.slice(0, 160),
      encaminhar,
      criar: (d) => cliente.virarDemandaDaConversa(conversaId, { area: d.area, titulo: d.titulo, prioridade: d.prioridade }),
      previa: (area) => cliente.previaDaDemanda(conversaId, { area }),
    });
  }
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

  const vazia = mensagens.length === 0 && !enviando;
  const atual = conversas?.find((c) => c.id === atualId) ?? null;
  const projetoAtual = projetos.find((x) => x.id === atual?.projeto_id) ?? null;

  const lateral = (
    <BarraLateral
      conversas={conversas}
      projetos={projetos}
      atualId={atualId}
      projetoFiltro={projetoFiltro}
      aoFiltrarProjeto={setProjetoFiltro}
      aoBuscar={setBusca}
      aoNova={() => {
        nova();
        setListaMovel(false);
      }}
      aoAbrir={(id) => {
        setListaMovel(false);
        void abrir(id);
      }}
      aoFixar={(c) => void fixar(c)}
      aoConversa={setAcaoConversa}
      aoProjeto={setAcaoProjeto}
      aoAbrirFontes={() => {
        setListaMovel(false);
        setFontesAbertas(true);
      }}
    />
  );

  return (
    <div data-consulta-cheia className="flex h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden bg-fundo">
      {!recolhida && (
        <aside aria-label="Lista de conversas" className="hidden h-full w-72 shrink-0 border-r border-borda bg-superficie md:block">
          {lateral}
        </aside>
      )}

      <section aria-label="Conversa" className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-borda px-4">
          <Dica content={recolhida ? "Mostrar conversas" : "Recolher conversas"}>
            <button
              type="button"
              aria-label={recolhida ? "Mostrar conversas" : "Recolher conversas"}
              aria-expanded={!recolhida}
              onClick={() => setRecolhida((v) => !v)}
              className="hidden size-8 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-borda-campo bg-superficie text-texto-fraco transicao active:scale-90 focus-visible:outline-2 focus-visible:outline-foco md:inline-flex [@media(any-hover:hover)]:hover:text-texto"
            >
              {recolhida ? <PanelLeftOpen aria-hidden="true" focusable="false" size={16} /> : <PanelLeftClose aria-hidden="true" focusable="false" size={16} />}
            </button>
          </Dica>
          <Dica content="Conversas e projetos">
            <button
              type="button"
              aria-label="Abrir a lista de conversas"
              onClick={() => setListaMovel(true)}
              className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-borda-campo bg-superficie text-texto-fraco transicao active:scale-90 focus-visible:outline-2 focus-visible:outline-foco md:hidden"
            >
              <PanelLeftOpen aria-hidden="true" focusable="false" size={16} />
            </button>
          </Dica>
          <Sparkles aria-hidden="true" focusable="false" size={17} className="shrink-0 text-texto-fraco" />
          {atual !== null ? (
            <TituloEditavel titulo={atual.titulo} aoSalvar={(t) => renomear(atual.id, t)} />
          ) : (
            <h2 className="m-0 min-w-0 truncate font-display text-base font-bold">Consulta30</h2>
          )}
          {projetoAtual !== null && (
            <Badge className="shrink-0">
              <span aria-hidden="true" className={cn("mr-1.5 inline-block size-2 rounded-full", PONTO_DO_PROJETO[projetoAtual.cor_token])} />
              {projetoAtual.nome}
            </Badge>
          )}
          {atualId !== null && mensagens.some((m) => m.papel === "assistente") && (
            <MenuAcoes
              rotulo="Ações da conversa"
              className="ml-auto shrink-0"
              acoes={[
                { rotulo: "Virar demanda (conversa inteira)", Icone: Workflow, aoEscolher: () => pedirDemandaDaConversa(false), desabilitada: enviando },
                { rotulo: "Encaminhar conversa inteira", Icone: Send, aoEscolher: () => pedirDemandaDaConversa(true), desabilitada: enviando },
              ]}
            />
          )}
        </header>

        <div data-consulta-mensagens className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-6 py-6">
            {vazia ? (
              <div className="grid content-center justify-items-center gap-5 py-10 text-center">
                <div>
                  <h3 className="m-0 font-display text-2xl font-bold">Como posso ajudar?</h3>
                  <p className="m-0 mt-1 text-sm text-texto-fraco">A resposta usa só o que você já pode ver no Base30 e cita cada registro.</p>
                </div>
                <ul aria-label="Sugestões" className="m-0 grid w-full list-none gap-2 p-0 sm:grid-cols-2">
                  {CARTOES_INICIAIS.map((c) => (
                    <li key={c.titulo}>
                      <button
                        type="button"
                        onClick={() => void enviar(c.pergunta)}
                        className="grid h-full w-full cursor-pointer gap-1 rounded-painel border border-borda-cartao bg-cartao p-3 text-left shadow-cartao transicao active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:border-texto-fraco"
                      >
                        <span className="font-display text-sm font-bold text-texto">{c.titulo}</span>
                        <span className="text-sm text-texto-fraco">{c.pergunta}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <Mensagens mensagens={mensagens} enviando={enviando} aviso={aviso} fontes={fontes} aoCopiar={(m) => void copiar(m)} aoVirarDemanda={pedirDemanda} aoEditar={editar} />
            )}
          </div>
        </div>

        <div data-consulta-compositor className="shrink-0 px-6 pt-2 pb-4">
          <Compositor
            enviando={enviando}
            anexos={anexos}
            aoAnexar={anexar}
            aoRemoverAnexo={(id) => void removerAnexo(id)}
            aoAnexarDoDrive={() => setSeletorDrive(true)}
            aoEnviar={enviar}
            fontes={fontes}
            aoMudarFontes={setFontes}
            semIa={aviso === "ia_nao_configurada"}
          />
        </div>
      </section>

      {listaMovel && (
        <Dialog aberto aoFechar={() => setListaMovel(false)} titulo="Conversas" variante="gaveta">
          <div className="h-[calc(100dvh-8rem)]">{lateral}</div>
        </Dialog>
      )}

      <SeletorDrive aberto={seletorDrive} aoFechar={() => setSeletorDrive(false)} cliente={drive} titulo="Anexar documento do Drive" rotuloDaAcao="Anexar" aoEscolher={anexarDoDrive} />
      <DialogoDeConversa acao={acaoConversa} projetos={projetos} aoFechar={() => setAcaoConversa(null)} aoRenomear={renomear} aoMover={mover} aoApagar={apagarConversa} />
      <DialogoDeProjeto acao={acaoProjeto} aoFechar={() => setAcaoProjeto(null)} aoSalvar={salvarProjeto} aoApagar={apagarProjeto} />
      <ApisPublicasDialogo cliente={cliente} aberto={fontesAbertas} aoFechar={() => setFontesAbertas(false)} aoPedirDemanda={(p) => { setFontesAbertas(false); setPedido(p); }} />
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
          previa={pedido.previa}
        />
      )}
      {encaminhando !== null && (
        <ModalEncaminhar aberto aoFechar={() => setEncaminhando(null)} tipo="card" itemId={encaminhando.cardId} rotulo={encaminhando.rotulo} />
      )}
    </div>
  );
}

/** Título da conversa no cabeçalho: clique para renomear no próprio lugar (Enter salva, Esc cancela). */
function TituloEditavel({ titulo, aoSalvar }: { titulo: string; aoSalvar: (t: string) => Promise<void> }) {
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState(titulo);
  if (editando) {
    const concluir = (salvar: boolean) => {
      setEditando(false);
      if (salvar && texto.trim() !== "" && texto.trim() !== titulo) void aoSalvar(texto.trim());
    };
    return (
      <input
        aria-label="Título da conversa"
        value={texto}
        maxLength={120}
        autoFocus
        onChange={(e) => setTexto(e.target.value)}
        onBlur={() => concluir(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter") concluir(true);
          if (e.key === "Escape") {
            e.stopPropagation();
            concluir(false);
          }
        }}
        className="h-8 min-w-0 flex-1 rounded-campo border border-borda-campo bg-superficie px-2 font-display text-base font-bold text-texto"
      />
    );
  }
  return (
    <Dica content="Clique para renomear" className="min-w-0">
      <button
        type="button"
        aria-label={`Renomear a conversa: ${titulo}`}
        onClick={() => {
          setTexto(titulo);
          setEditando(true);
        }}
        className="min-w-0 cursor-pointer truncate rounded-campo border-0 bg-transparent px-1 text-left font-display text-base font-bold text-texto focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:bg-trilho/70"
      >
        {titulo}
      </button>
    </Dica>
  );
}
