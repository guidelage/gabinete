import { Copy, Eraser, FlaskConical, Pencil, Plus, Save, Trash2, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Select } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { Interruptor } from "../components/ui/interruptor";
import { Tooltip } from "../components/ui/Tooltip";
import { useAvisos } from "../components/ui/toast";
import type { ClienteEquipe } from "../equipe/api";
import { cn } from "../lib/cn";
import type { Area, ClienteMesa, Falha } from "../mesa/api";
import { dataHora, mensagemDeErro } from "../mesa/regras";
import type { Catalogo, ClienteAutomacoes, Fluxo, Gatilho, Grafo, Modelo, Simulacao } from "./api";
import {
  adicionarNo,
  desfazer,
  desligar,
  empurrar,
  historicoVazio,
  ligar,
  mudarConfig,
  moverNo,
  podeLigar,
  problemaDoNo,
  removerNo,
  type Historico,
  type MotivoDeRecusa,
  type PessoaMarcavel,
} from "./fluxo";
import { Inspetor } from "./Inspetor";
import { PalcoDoFluxo, TEXTO_DA_RECUSA, type DestaqueDoTeste } from "./PalcoDoFluxo";

interface Rascunho {
  /** Nulo = fluxo novo, ainda não salvo. */
  id: string | null;
  nome: string;
  descricao: string | null;
  gatilho: Gatilho;
  grafo: Grafo;
  ativo: boolean;
  sujo: boolean;
}

const MENSAGEM_DE_SALVAR: Record<string, string> = {
  grafo_invalido: "O desenho do fluxo é inválido.",
  um_gatilho_por_fluxo: "O fluxo precisa de exatamente um gatilho.",
  condicao_invalida: "Há uma condição incompleta ou inválida.",
  acao_invalida: "Há uma ação incompleta ou inválida.",
  aresta_invalida: "Há uma ligação inválida.",
  ciclo: "O fluxo não pode ter ciclo.",
  fluxo_sem_acao: "Para ativar, o fluxo precisa de ao menos uma ação.",
  limite_de_fluxos: "O gabinete chegou ao limite de fluxos.",
};

const grafoEmBranco = (): Grafo => ({ nos: [{ id: "g", tipo: "gatilho", x: 40, y: 120, config: {} }], arestas: [] });
const copia = <T,>(v: T): T => structuredClone(v);

/**
 * Automações (fluxograma visual): chefia e deputado desenham fluxos de "quando acontecer X, se Y, então Z" com blocos de uma
 * lista fechada (gatilho, condição, ação). Não há expressão livre nem código; o servidor valida o grafo, audita cada execução e
 * limita o ritmo (anti-laço). "Testar fluxo" é uma simulação seca: mostra o caminho e NÃO cria nem avisa nada. Editar pausa o
 * fluxo até a pessoa ativar de novo. Quem não gere vê só os fluxos ativos, em leitura.
 */
export function AutomacoesTela({
  cliente,
  clienteEquipe,
  clienteMesa,
  areas,
}: {
  cliente: ClienteAutomacoes;
  clienteEquipe: Pick<ClienteEquipe, "gestaoListar">;
  clienteMesa: Pick<ClienteMesa, "etiquetas">;
  areas: readonly Area[];
}) {
  const { avisar } = useAvisos();
  const [catalogo, setCatalogo] = useState<Catalogo | null>(null);
  const [fluxos, setFluxos] = useState<Fluxo[] | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [rascunho, setRascunho] = useState<Rascunho | null>(null);
  const [historico, setHistorico] = useState<Historico>(historicoVazio);
  const [noAtual, setNoAtual] = useState<string | null>(null);
  const [pessoas, setPessoas] = useState<PessoaMarcavel[]>([]);
  const [simulacao, setSimulacao] = useState<Simulacao | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [novoAberto, setNovoAberto] = useState(false);
  const [confirmandoApagar, setConfirmandoApagar] = useState(false);
  const [acaoDoFluxo, setAcaoDoFluxo] = useState<{ tipo: "renomear" | "apagar"; fluxo: Fluxo } | null>(null);
  const [trocaPendente, setTrocaPendente] = useState<Fluxo | null>(null);
  const [blocosAbertos, setBlocosAbertos] = useState(false);
  const [confirmandoLimpar, setConfirmandoLimpar] = useState(false);
  const [confirmandoDescartar, setConfirmandoDescartar] = useState(false);
  const [versao, setVersao] = useState(0);
  const podeGerir = catalogo?.pode_gerir === true;

  useEffect(() => {
    let vivo = true;
    void Promise.all([cliente.catalogo(), cliente.listar()]).then(([c, l]) => {
      if (!vivo) return;
      if (!c.ok) return setFalha(c);
      if (!l.ok) return setFalha(l);
      setFalha(null);
      setCatalogo(c.dados);
      setFluxos(l.dados.itens);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, versao]);

  // Quem gere pode marcar pessoas (@ ou nome) nos blocos: só nome, @handle e id, dos membros ativos.
  useEffect(() => {
    if (!podeGerir) return;
    let vivo = true;
    void clienteEquipe.gestaoListar().then((r) => {
      if (vivo && r.ok) setPessoas(r.dados.filter((m) => m.ativo).map((m) => ({ id: m.id, nome: m.nome, handle: m.handle })));
    });
    return () => {
      vivo = false;
    };
  }, [clienteEquipe, podeGerir]);

  const recarregar = useCallback(() => setVersao((v) => v + 1), []);

  const abrirDireto = useCallback((f: Fluxo) => {
    setRascunho({ id: f.id, nome: f.nome, descricao: f.descricao, gatilho: f.gatilho_tipo, grafo: copia(f.grafo), ativo: f.ativo, sujo: false });
    setHistorico(historicoVazio);
    setNoAtual(null);
    setSimulacao(null);
    setAviso(null);
    setConfirmandoApagar(false);
  }, []);

  /** Trocar de fluxo com edição não salva pede confirmação (nada se perde sem a pessoa saber). */
  function abrir(f: Fluxo) {
    if (rascunho?.sujo === true && rascunho.id !== f.id) return setTrocaPendente(f);
    abrirDireto(f);
  }

  async function renomear(f: Fluxo, nome: string) {
    const r = await cliente.editar(f.id, { nome });
    if (!r.ok) return avisar(MENSAGEM_DE_SALVAR[r.codigo] ?? mensagemDeErro(r), "erro");
    setAcaoDoFluxo(null);
    setFluxos((atual) => (atual ?? []).map((x) => (x.id === f.id ? r.dados : x)));
    setRascunho((atual) => (atual !== null && atual.id === f.id ? { ...atual, nome: r.dados.nome, ativo: r.dados.ativo } : atual));
    avisar(f.ativo ? "Fluxo renomeado. Editar pausa o fluxo: ative de novo quando quiser." : "Fluxo renomeado");
  }

  async function duplicar(f: Fluxo) {
    setOcupado(true);
    const r = await cliente.criar({ nome: `${f.nome} (cópia)`.slice(0, 80), descricao: f.descricao, gatilho_tipo: f.gatilho_tipo, grafo: copia(f.grafo) });
    setOcupado(false);
    if (!r.ok) return avisar(MENSAGEM_DE_SALVAR[r.codigo] ?? mensagemDeErro(r), "erro");
    setFluxos((atual) => [...(atual ?? []), r.dados]);
    abrirDireto(r.dados);
    avisar("Fluxo duplicado. A cópia nasce pausada.");
  }

  async function apagarDaLista(f: Fluxo) {
    const r = await cliente.apagar(f.id);
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setAcaoDoFluxo(null);
    if (rascunho?.id === f.id) setRascunho(null);
    avisar("Fluxo apagado");
    recarregar();
  }

  /** Deixa só o gatilho (condições, ações e ligações saem). Entra no histórico: o Desfazer do palco volta tudo. */
  function limparFluxo() {
    if (rascunho === null) return;
    setConfirmandoLimpar(false);
    const gatilhos = rascunho.grafo.nos.filter((n) => n.tipo === "gatilho");
    editar({ nos: gatilhos, arestas: [] }, rascunho.grafo);
    setNoAtual(null);
    avisar("Fluxo limpo. Use Desfazer para voltar os blocos.");
  }

  function descartarRascunho() {
    setConfirmandoDescartar(false);
    setRascunho(null);
    setHistorico(historicoVazio);
    setNoAtual(null);
    setSimulacao(null);
  }

  function adicionarBloco(tipo: "condicao" | "acao") {
    if (rascunho === null) return;
    setBlocosAbertos(false);
    const n = rascunho.grafo.nos.length;
    const novo = adicionarNo(rascunho.grafo, tipo, { x: 40 + (n % 4) * 230, y: 40 + Math.floor(n / 4) * 120 + 150 }, rascunho.gatilho, catalogo, "notificar");
    if (novo === null) return setAviso("O fluxo chegou ao limite de blocos.");
    editar(novo.grafo, rascunho.grafo);
    setNoAtual(novo.id);
  }

  function editar(proximo: Grafo, antes: Grafo) {
    setHistorico((h) => empurrar(h, antes));
    setRascunho((r) => (r === null ? r : { ...r, grafo: proximo, sujo: true }));
    setSimulacao(null);
  }

  function aoDesfazer() {
    const { historico: h, grafo } = desfazer(historico);
    if (grafo === null) return;
    setHistorico(h);
    setRascunho((r) => (r === null ? r : { ...r, grafo, sujo: true }));
    setSimulacao(null);
  }

  function novoFluxo(modelo: Modelo | null, gatilho: Gatilho) {
    setNovoAberto(false);
    setRascunho({
      id: null,
      nome: modelo?.nome ?? "Novo fluxo",
      descricao: modelo?.descricao ?? null,
      gatilho: modelo?.gatilho_tipo ?? gatilho,
      grafo: modelo ? copia(modelo.grafo) : grafoEmBranco(),
      ativo: false,
      sujo: true,
    });
    setHistorico(historicoVazio);
    setNoAtual(null);
    setSimulacao(null);
    setAviso(null);
    setConfirmandoApagar(false);
  }

  const problemas = useMemo(() => rascunho?.grafo.nos.filter((n) => problemaDoNo(n) !== null) ?? [], [rascunho]);

  async function salvar() {
    if (rascunho === null || ocupado) return;
    setOcupado(true);
    const corpo = { nome: rascunho.nome.trim() || "Fluxo sem nome", descricao: rascunho.descricao, gatilho_tipo: rascunho.gatilho, grafo: rascunho.grafo };
    const r = rascunho.id === null ? await cliente.criar(corpo) : await cliente.editar(rascunho.id, corpo);
    setOcupado(false);
    if (!r.ok) {
      avisar(MENSAGEM_DE_SALVAR[r.codigo] ?? mensagemDeErro(r), "erro");
      return;
    }
    avisar(rascunho.id === null ? "Fluxo criado. Ele nasce pausado: teste e ative quando quiser." : "Fluxo salvo. Editar pausa o fluxo: ative de novo quando estiver pronto.");
    setFluxos((atual) => {
      const lista = atual ?? [];
      return lista.some((f) => f.id === r.dados.id) ? lista.map((f) => (f.id === r.dados.id ? r.dados : f)) : [...lista, r.dados];
    });
    setRascunho({ id: r.dados.id, nome: r.dados.nome, descricao: r.dados.descricao, gatilho: r.dados.gatilho_tipo, grafo: copia(r.dados.grafo), ativo: r.dados.ativo, sujo: false });
    setHistorico(historicoVazio);
  }

  async function alternarAtivo(ativo: boolean, id: string) {
    setOcupado(true);
    const r = await cliente.editar(id, { ativo });
    setOcupado(false);
    if (!r.ok) {
      avisar(MENSAGEM_DE_SALVAR[r.codigo] ?? mensagemDeErro(r), "erro");
      return;
    }
    setFluxos((atual) => (atual ?? []).map((f) => (f.id === id ? r.dados : f)));
    setRascunho((atual) => (atual !== null && atual.id === id ? { ...atual, ativo: r.dados.ativo } : atual));
    avisar(ativo ? "Fluxo ativo" : "Fluxo pausado");
  }

  async function testar() {
    if (rascunho?.id == null) return;
    setOcupado(true);
    const r = await cliente.simular(rascunho.id);
    setOcupado(false);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    setSimulacao(r.dados);
  }

  async function apagar() {
    if (rascunho?.id == null) return;
    const r = await cliente.apagar(rascunho.id);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    avisar("Fluxo apagado");
    setRascunho(null);
    setConfirmandoApagar(false);
    recarregar();
  }

  function recusar(m: MotivoDeRecusa) {
    setAviso(TEXTO_DA_RECUSA[m]);
  }

  const destaque = useMemo<DestaqueDoTeste | null>(
    () => (simulacao === null ? null : { caminho: new Set(simulacao.caminho), bloqueados: new Set(simulacao.bloqueados) }),
    [simulacao],
  );
  const no = rascunho?.grafo.nos.find((n) => n.id === noAtual) ?? null;
  const temCondicao = rascunho?.grafo.nos.some((n) => n.tipo === "condicao") === true;

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="m-0 font-display text-lg font-bold">Automações</h2>
          <p className="m-0 mt-1 text-sm text-texto-fraco">
            Desenhe “quando acontecer isto, se for assim, faça aquilo”. Só blocos da lista; cada execução fica registrada.
          </p>
        </div>
        {podeGerir && (
          <Button variante="primaria" onClick={() => setNovoAberto(true)}>
            <Plus aria-hidden="true" focusable="false" size={16} />
            Novo fluxo
          </Button>
        )}
      </header>
      {falha !== null && (
        <Alert variante="perigo" acoes={<Button variante="secundaria" tamanho="compacto" onClick={recarregar}>Tentar novamente</Button>}>
          {mensagemDeErro(falha)}
        </Alert>
      )}
      {fluxos === null && falha === null && (
        <Carregando>
          <Esqueleto className="h-64 w-full" />
        </Carregando>
      )}
      {fluxos !== null && catalogo !== null && (
        <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <aside aria-label="Fluxos" className="grid content-start gap-2">
            {fluxos.length === 0 ? (
              <p className="m-0 text-sm text-texto-fraco">
                {podeGerir ? "Nenhum fluxo ainda. Comece por um modelo em “Novo fluxo”." : "Nenhum fluxo ativo no momento."}
              </p>
            ) : (
              <ul className="m-0 grid list-none gap-1.5 p-0">
                {fluxos.map((f) => (
                  <li key={f.id} className={cn("rounded-campo border bg-cartao p-2.5 shadow-cartao", rascunho?.id === f.id ? "border-primaria" : "border-borda-cartao")}>
                    <button
                      type="button"
                      onClick={() => abrir(f)}
                      className="block w-full cursor-pointer rounded-campo border-0 bg-transparent p-0 text-left text-texto active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-foco"
                    >
                      <span className="block truncate text-sm font-semibold">{f.nome}</span>
                      <span className="block truncate text-xs text-texto-fraco">{f.rotulo_gatilho}</span>
                    </button>
                    <p className="m-0 mt-1 text-xs text-texto-fraco">{f.ativo ? "Rodando: avisa quando acontecer." : "Pausado: nada acontece até ativar."}</p>
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      {podeGerir ? (
                        <Interruptor checked={f.ativo} disabled={ocupado} onChange={(e) => void alternarAtivo(e.target.checked, f.id)} aria-label={`${f.ativo ? "Pausar" : "Ativar"} ${f.nome}`}>
                          {f.ativo ? "Ativo" : "Pausado"}
                        </Interruptor>
                      ) : (
                        <Badge variante="sucesso">Ativo</Badge>
                      )}
                      {f.ultima_execucao !== null && <span className="text-xs text-texto-fraco tabular-nums">Rodou {dataHora(f.ultima_execucao)}</span>}
                    </div>
                    {podeGerir && (
                      <div className="mt-1.5 flex gap-1">
                        <Tooltip content="Renomear">
                          <Button variante="fantasma" tamanho="compacto" aria-label={`Renomear ${f.nome}`} onClick={() => setAcaoDoFluxo({ tipo: "renomear", fluxo: f })}>
                            <Pencil aria-hidden="true" focusable="false" size={14} />
                          </Button>
                        </Tooltip>
                        <Tooltip content="Duplicar (a cópia nasce pausada)">
                          <Button variante="fantasma" tamanho="compacto" aria-label={`Duplicar ${f.nome}`} disabled={ocupado} onClick={() => void duplicar(f)}>
                            <Copy aria-hidden="true" focusable="false" size={14} />
                          </Button>
                        </Tooltip>
                        <Tooltip content="Apagar">
                          <Button variante="fantasma" tamanho="compacto" aria-label={`Apagar ${f.nome}`} onClick={() => setAcaoDoFluxo({ tipo: "apagar", fluxo: f })}>
                            <Trash2 aria-hidden="true" focusable="false" size={14} />
                          </Button>
                        </Tooltip>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </aside>

          <section aria-label="Editor do fluxo" className="grid min-w-0 content-start gap-3">
            {rascunho === null ? (
              <div className="rounded-painel border border-dashed border-borda-campo p-8 text-center text-sm text-texto-fraco">Escolha um fluxo à esquerda para ver o desenho.</div>
            ) : (
              <>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-48 flex-1">
                    <label htmlFor="automacao-nome" className="text-sm font-semibold">
                      Nome do fluxo
                    </label>
                    <Input
                      id="automacao-nome"
                      value={rascunho.nome}
                      maxLength={80}
                      disabled={!podeGerir}
                      onChange={(e) => setRascunho({ ...rascunho, nome: e.target.value, sujo: true })}
                    />
                  </div>
                  {podeGerir && (
                    <>
                      <div className="relative">
                        <Button variante="secundaria" aria-expanded={blocosAbertos} aria-haspopup="menu" onClick={() => setBlocosAbertos((v) => !v)}>
                          <Plus aria-hidden="true" focusable="false" size={16} />
                          Adicionar bloco
                        </Button>
                        {blocosAbertos && (
                          <div role="menu" aria-label="Tipo de bloco" className="surge-popover absolute top-full left-0 z-30 mt-1 grid w-60 gap-0.5 rounded-painel border border-borda-cartao bg-superficie p-1 shadow-cartao-alta">
                            <button type="button" role="menuitem" disabled className="cursor-not-allowed rounded-campo border-0 bg-transparent px-3 py-2 text-left text-sm text-texto-fraco">
                              Gatilho: o fluxo já tem o seu
                            </button>
                            <button type="button" role="menuitem" onClick={() => adicionarBloco("condicao")} className="cursor-pointer rounded-campo border-0 bg-transparent px-3 py-2 text-left text-sm text-texto [@media(any-hover:hover)]:hover:bg-trilho focus-visible:outline-2 focus-visible:outline-foco">
                              Condição: “se for assim”
                            </button>
                            <button type="button" role="menuitem" onClick={() => adicionarBloco("acao")} className="cursor-pointer rounded-campo border-0 bg-transparent px-3 py-2 text-left text-sm text-texto [@media(any-hover:hover)]:hover:bg-trilho focus-visible:outline-2 focus-visible:outline-foco">
                              Ação: “faça isto”
                            </button>
                          </div>
                        )}
                      </div>
                      <Button variante="primaria" disabled={ocupado || !rascunho.sujo} onClick={() => void salvar()}>
                        <Save aria-hidden="true" focusable="false" size={16} />
                        Salvar
                      </Button>
                      <Tooltip content={rascunho.id === null || rascunho.sujo ? "Salve o fluxo para testar" : "Simula o caminho sem avisar nem criar nada"}>
                        <span>
                          <Button variante="secundaria" disabled={ocupado || rascunho.id === null || rascunho.sujo} onClick={() => void testar()}>
                            <FlaskConical aria-hidden="true" focusable="false" size={16} />
                            Testar fluxo
                          </Button>
                        </span>
                      </Tooltip>
                      <Button
                        variante="secundaria"
                        disabled={rascunho.grafo.nos.length <= 1}
                        onClick={() => (rascunho.grafo.arestas.length > 0 ? setConfirmandoLimpar(true) : limparFluxo())}
                      >
                        <Eraser aria-hidden="true" focusable="false" size={16} />
                        Limpar fluxo
                      </Button>
                      {rascunho.id !== null ? (
                        <Button variante="fantasma" onClick={() => setConfirmandoApagar(true)}>
                          <Trash2 aria-hidden="true" focusable="false" size={16} />
                          Apagar fluxo
                        </Button>
                      ) : (
                        <Button variante="fantasma" onClick={() => setConfirmandoDescartar(true)}>
                          <Undo2 aria-hidden="true" focusable="false" size={16} />
                          Descartar
                        </Button>
                      )}
                    </>
                  )}
                </div>
                {aviso !== null && <Alert variante="atencao" className="mb-0">{aviso}</Alert>}
                {podeGerir && rascunho.sujo && rascunho.id !== null && (
                  <Alert variante="atencao" className="mb-0">
                    Edição não salva. Ao salvar, o fluxo fica pausado até você ativar de novo.
                  </Alert>
                )}
                {podeGerir && !temCondicao && rascunho.id === null && (
                  <div>
                    <label htmlFor="automacao-gatilho" className="text-sm font-semibold">
                      Gatilho
                    </label>
                    <Select
                      id="automacao-gatilho"
                      value={rascunho.gatilho}
                      onChange={(e) => setRascunho({ ...rascunho, gatilho: e.target.value as Gatilho, sujo: true })}
                    >
                      {catalogo.gatilhos.map((g) => (
                        <option key={g.tipo} value={g.tipo}>
                          {g.rotulo}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}
                <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_20rem]">
                  <PalcoDoFluxo
                    grafo={rascunho.grafo}
                    gatilho={rascunho.gatilho}
                    catalogo={catalogo}
                    pessoas={pessoas}
                    podeEditar={podeGerir}
                    selecionado={noAtual}
                    aoSelecionar={setNoAtual}
                    aoPosicionar={(id, x, y) => editar(moverNo(rascunho.grafo, id, x, y), rascunho.grafo)}
                    aoLigar={(de, para) => {
                      setAviso(null);
                      const m = podeLigar(rascunho.grafo, de, para);
                      if (m !== null) return recusar(m);
                      editar(ligar(rascunho.grafo, de, para), rascunho.grafo);
                    }}
                    aoDesligar={(de, para) => editar(desligar(rascunho.grafo, de, para), rascunho.grafo)}
                    aoAdicionar={(tipo, acao, onde) => {
                      const novo = adicionarNo(rascunho.grafo, tipo, onde, rascunho.gatilho, catalogo, acao);
                      if (novo === null) return setAviso("O fluxo chegou ao limite de blocos.");
                      editar(novo.grafo, rascunho.grafo);
                      setNoAtual(novo.id);
                    }}
                    aoRemover={(id) => {
                      editar(removerNo(rascunho.grafo, id), rascunho.grafo);
                      setNoAtual(null);
                    }}
                    aoDesfazer={aoDesfazer}
                    podeDesfazer={historico.passado.length > 0}
                    aoRecusar={recusar}
                    destaque={destaque}
                    chaveDeEnquadre={rascunho.id ?? "novo"}
                  />
                  <div className="grid content-start gap-3">
                    {no !== null ? (
                      <Inspetor
                        no={no}
                        gatilho={rascunho.gatilho}
                        catalogo={catalogo}
                        pessoas={pessoas}
                        areasMesa={areas}
                        clienteMesa={clienteMesa}
                        podeEditar={podeGerir}
                        aoMudar={(config) => editar(mudarConfig(rascunho.grafo, no.id, config), rascunho.grafo)}
                        aoRemover={() => {
                          editar(removerNo(rascunho.grafo, no.id), rascunho.grafo);
                          setNoAtual(null);
                        }}
                      />
                    ) : (
                      <p className="m-0 rounded-painel border border-dashed border-borda-campo p-4 text-sm text-texto-fraco">
                        {podeGerir ? "Clique num bloco para editar. Botão direito no fundo adiciona blocos; arraste da bolinha da direita para ligar." : "Clique num bloco para ver os detalhes."}
                      </p>
                    )}
                    {simulacao !== null && <ResultadoDoTeste simulacao={simulacao} nomeDoNo={(id) => rotuloDoNo(rascunho.grafo, id)} />}
                    {podeGerir && problemas.length > 0 && (
                      <p className="m-0 text-xs text-texto-fraco">
                        {problemas.length} bloco(s) incompleto(s) (borda tracejada). O servidor recusa o que estiver incompleto ao salvar.
                      </p>
                    )}
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      )}
      {confirmandoLimpar && (
        <Dialog aberto aoFechar={() => setConfirmandoLimpar(false)} titulo="Limpar fluxo">
          <p className="mt-0 text-sm">Tirar todas as condições, ações e ligações e deixar só o gatilho? Você pode voltar com Desfazer antes de salvar.</p>
          <div className="flex justify-end gap-2">
            <Button variante="fantasma" onClick={() => setConfirmandoLimpar(false)}>
              Manter
            </Button>
            <Button variante="perigo" onClick={limparFluxo}>
              Limpar fluxo
            </Button>
          </div>
        </Dialog>
      )}
      {confirmandoDescartar && (
        <Dialog aberto aoFechar={() => setConfirmandoDescartar(false)} titulo="Descartar rascunho">
          <p className="mt-0 text-sm">Descartar este fluxo que ainda não foi salvo? O desenho se perde.</p>
          <div className="flex justify-end gap-2">
            <Button variante="fantasma" onClick={() => setConfirmandoDescartar(false)}>
              Continuar editando
            </Button>
            <Button variante="perigo" onClick={descartarRascunho}>
              Descartar
            </Button>
          </div>
        </Dialog>
      )}
      {confirmandoApagar && rascunho?.id != null && (
        <Dialog aberto aoFechar={() => setConfirmandoApagar(false)} titulo="Apagar fluxo">
          <p className="mt-0 text-sm">Apagar “{rascunho.nome}” e o histórico das execuções dele? Isso não pode ser desfeito.</p>
          <div className="flex justify-end gap-2">
            <Button variante="fantasma" onClick={() => setConfirmandoApagar(false)}>
              Manter
            </Button>
            <Button variante="perigo" onClick={() => void apagar()}>
              Apagar fluxo
            </Button>
          </div>
        </Dialog>
      )}
      {acaoDoFluxo?.tipo === "apagar" && (
        <Dialog aberto aoFechar={() => setAcaoDoFluxo(null)} titulo="Apagar fluxo">
          <p className="mt-0 text-sm">Apagar “{acaoDoFluxo.fluxo.nome}” e o histórico das execuções dele? Isso não pode ser desfeito.</p>
          <div className="flex justify-end gap-2">
            <Button variante="fantasma" onClick={() => setAcaoDoFluxo(null)}>
              Manter
            </Button>
            <Button variante="perigo" onClick={() => void apagarDaLista(acaoDoFluxo.fluxo)}>
              Apagar fluxo
            </Button>
          </div>
        </Dialog>
      )}
      {acaoDoFluxo?.tipo === "renomear" && <DialogoRenomear fluxo={acaoDoFluxo.fluxo} aoFechar={() => setAcaoDoFluxo(null)} aoSalvar={(nome) => renomear(acaoDoFluxo.fluxo, nome)} />}
      {trocaPendente !== null && (
        <Dialog aberto aoFechar={() => setTrocaPendente(null)} titulo="Descartar a edição?">
          <p className="mt-0 text-sm">Há alterações não salvas neste fluxo. Se abrir outro agora, elas se perdem.</p>
          <div className="flex justify-end gap-2">
            <Button variante="fantasma" onClick={() => setTrocaPendente(null)}>
              Continuar editando
            </Button>
            <Button
              variante="perigo"
              onClick={() => {
                abrirDireto(trocaPendente);
                setTrocaPendente(null);
              }}
            >
              Descartar e abrir
            </Button>
          </div>
        </Dialog>
      )}
      {novoAberto && catalogo !== null && <DialogoNovoFluxo catalogo={catalogo} aoFechar={() => setNovoAberto(false)} aoEscolher={novoFluxo} />}
    </div>
  );
}

function DialogoRenomear({ fluxo, aoFechar, aoSalvar }: { fluxo: Fluxo; aoFechar: () => void; aoSalvar: (nome: string) => Promise<void> }) {
  const [nome, setNome] = useState(fluxo.nome);
  return (
    <Dialog aberto aoFechar={aoFechar} titulo="Renomear fluxo">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (nome.trim() !== "") void aoSalvar(nome.trim());
        }}
      >
        <label htmlFor="renomear-fluxo" className="text-sm font-semibold">
          Nome do fluxo
        </label>
        <Input id="renomear-fluxo" value={nome} maxLength={80} autoFocus onChange={(e) => setNome(e.target.value)} />
        {fluxo.ativo && <p className="mb-0 mt-2 text-xs text-texto-fraco">Renomear um fluxo ativo o pausa até você ativar de novo.</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button type="submit" variante="primaria" disabled={nome.trim() === ""}>
            Salvar nome
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function rotuloDoNo(g: Grafo, id: string): string {
  const n = g.nos.find((x) => x.id === id);
  return n ? (n.tipo === "gatilho" ? "Gatilho" : n.tipo === "condicao" ? `Condição ${id}` : `Ação ${id}`) : id;
}

function ResultadoDoTeste({ simulacao, nomeDoNo }: { simulacao: Simulacao; nomeDoNo: (id: string) => string }) {
  return (
    <section aria-label="Resultado do teste" className="grid gap-2 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <h3 className="m-0 font-display text-sm font-bold">Resultado do teste</h3>
      <p className="m-0 text-xs text-texto-fraco">Simulação com um evento de exemplo. Nada foi criado nem avisado.</p>
      <ol className="m-0 grid list-none gap-1.5 p-0">
        {simulacao.passos.map((p) => (
          <li key={p.no} className="grid gap-0.5 text-sm">
            <span className="flex items-center gap-1.5">
              <Badge variante={p.resultado === "bloqueou" || p.resultado === "erro" ? "perigo" : p.resultado === "feito" ? "sucesso" : "neutro"}>
                {{ iniciou: "Início", passou: "Passou", bloqueou: "Bloqueou", feito: "Faria", erro: "Erro" }[p.resultado]}
              </Badge>
              <span className="font-semibold">{nomeDoNo(p.no)}</span>
            </span>
            <span className="text-texto-fraco break-words">{p.detalhe}</span>
          </li>
        ))}
      </ol>
      <p className="m-0 text-sm font-semibold">{simulacao.acoes_disparadas} ação(ões) seriam disparadas.</p>
    </section>
  );
}

function DialogoNovoFluxo({ catalogo, aoFechar, aoEscolher }: { catalogo: Catalogo; aoFechar: () => void; aoEscolher: (m: Modelo | null, g: Gatilho) => void }) {
  const [gatilho, setGatilho] = useState<Gatilho>(catalogo.gatilhos[0]?.tipo ?? "nova_conversa_disk30");
  return (
    <Dialog aberto aoFechar={aoFechar} titulo="Novo fluxo" sobretitulo="Automações">
      <div className="grid gap-4">
        <section aria-label="Modelos prontos" className="grid gap-2">
          <h3 className="m-0 font-display text-sm font-bold">Começar de um modelo</h3>
          <ul className="m-0 grid list-none gap-2 p-0">
            {catalogo.modelos.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => aoEscolher(m, m.gatilho_tipo)}
                  className="grid w-full cursor-pointer gap-0.5 rounded-campo border border-borda-campo bg-superficie p-3 text-left text-texto transicao active:scale-[0.99] [@media(any-hover:hover)]:hover:border-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
                >
                  <span className="text-sm font-semibold">{m.nome}</span>
                  <span className="text-xs text-texto-fraco">{m.descricao}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section aria-label="Em branco" className="grid gap-2">
          <h3 className="m-0 font-display text-sm font-bold">Ou começar em branco</h3>
          <label htmlFor="novo-gatilho" className="text-sm font-semibold">
            Quando acontecer
          </label>
          <Select id="novo-gatilho" value={gatilho} onChange={(e) => setGatilho(e.target.value as Gatilho)}>
            {catalogo.gatilhos.map((g) => (
              <option key={g.tipo} value={g.tipo}>
                {g.rotulo}
              </option>
            ))}
          </Select>
          <Button variante="secundaria" className="w-fit" onClick={() => aoEscolher(null, gatilho)}>
            Criar fluxo em branco
          </Button>
        </section>
      </div>
    </Dialog>
  );
}
