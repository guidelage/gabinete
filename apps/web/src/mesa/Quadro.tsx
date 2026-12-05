import { CalendarRange, Columns3, Plus, Search, Table2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { useRegistrarComandos, useTrecho, type Comando } from "../components/ui/comandos";
import { Combobox } from "../components/ui/combobox";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import { comTransicao } from "../lib/transicao";
import type { Area, CardLista, ClienteMesa, Etiqueta, Falha, FiltrosQuadro, Membro, Resumo, Status } from "./api";
import { STATUS, contarFiltros } from "./api";
import { DetalheCard } from "./DetalheCard";
import { FiltrosMesa } from "./FiltrosMesa";
import { GerirEtiquetas } from "./GerirEtiquetas";
import { ItemCard } from "./ItemCard";
import { NovoCard } from "./NovoCard";
import { Cronograma } from "./Cronograma";
import { Tabela } from "./Tabela";
import { COLUNAS, ROTULO_STATUS, TRANSICOES, mensagemDeErro, type Coluna } from "./regras";

const POR_PAGINA = 20;
/** Espera depois da última tecla na busca antes de perguntar ao servidor. */
export const ESPERA_BUSCA_MS = 300;

interface EstadoStatus {
  itens: CardLista[];
  cursor: string | null;
  carregando: boolean;
  falha: Falha | null;
}

function vazio(): Record<Status, EstadoStatus> {
  const inicial = (): EstadoStatus => ({ itens: [], cursor: null, carregando: true, falha: null });
  return {
    backlog: inicial(),
    a_fazer: inicial(),
    em_andamento: inicial(),
    aguardando_terceiro: inicial(),
    em_revisao: inicial(),
    concluido: inicial(),
    cancelado: inicial(),
  };
}

export type Modo = "quadro" | "tabela" | "cronograma";
const MODOS: { valor: Modo; rotulo: string; Icone: typeof Columns3 }[] = [
  { valor: "quadro", rotulo: "Quadro", Icone: Columns3 },
  { valor: "tabela", rotulo: "Tabela", Icone: Table2 },
  { valor: "cronograma", rotulo: "Cronograma", Icone: CalendarRange },
];
/** Os filtros do painel "Filtrar" (a busca fica na barra). Só em memória: nunca na URL nem no navegador. */
const SEM_FILTROS: FiltrosQuadro = { prioridades: [], responsavel: null, etiquetas: [], prazos: [] };

/** Card novo só nasce em Backlog ou A fazer: o "+ Adicionar card" aparece só nessas colunas. */
const NASCE_EM: Partial<Record<string, "backlog" | "a_fazer">> = { backlog: "backlog", a_fazer: "a_fazer" };

interface QuadroProps {
  cliente: ClienteMesa;
  usuarioId: string;
  /** Visão atual quando quem monta a tela a controla (o menu lateral e a paleta também trocam). Sem isso, a tela guarda a sua. */
  modo?: Modo;
  aoMudarModo?: (modo: Modo) => void;
  /**
   * Áreas e área atual quando quem monta a tela as controla (o menu lateral lista as áreas e troca de área). Sem isso,
   * a tela carrega as áreas e guarda a escolha, e o seletor de área aparece na barra (nos testes e fora do shell).
   */
  areas?: Area[];
  areaId?: string;
  aoMudarArea?: (id: string) => void;
  /** Gestão de etiquetas aberta de fora (item do menu lateral). Sem isso, abre pelo painel "Filtrar". */
  gerindo?: boolean;
  aoMudarGerindo?: (aberto: boolean) => void;
  /** O nome de quem está logado: o destaque das @menções também o reconhece (a lista de @ não traz a própria pessoa). */
  usuarioNome?: string | undefined;
  /**
   * Um card pedido pelo endereço (`#/mesa/card/<id>`, das notificações): abre por cima do quadro, em qualquer área, com
   * qualquer filtro e em qualquer página, também encerrado. Se a pessoa não o vê (ou ele não existe), um aviso único.
   */
  cardDoLink?: string | null | undefined;
  /** O card do endereço foi fechado (ou não abriu): quem controla o endereço volta para `#/mesa`. */
  aoFecharCardDoLink?: (() => void) | undefined;
}

interface Abertura {
  id: string;
  /** Veio de soltar o card numa coluna: o detalhe abre já seguindo esse movimento (motivo, WIP, cancelar). */
  intencao?: Status;
}

/**
 * Visão "Por área": barra compacta (área, busca, "Filtrar", alternador Quadro | Tabela, novo card). No quadro, 6
 * colunas com o total real (resumo da área, sob a RLS, com os mesmos filtros) e "Carregar mais" pelo cursor; os cartões
 * movem por arrastar e soltar nativo (HTML5, só classes) quando a pessoa pode movê-los, e o teclado continua com os
 * botões do detalhe. Na tabela, a mesma área e os mesmos filtros. Os filtros ficam só em memória, compartilhados entre
 * as duas visões: nunca na URL (a busca pode ter nome de cidadão, ASVS 14.2.1) nem no armazenamento do navegador.
 */
export function Quadro({
  cliente,
  usuarioId,
  modo: modoDeFora,
  aoMudarModo,
  areas: areasDeFora,
  areaId: areaIdDeFora,
  aoMudarArea,
  gerindo: gerindoDeFora,
  aoMudarGerindo,
  usuarioNome,
  cardDoLink,
  aoFecharCardDoLink,
}: QuadroProps) {
  const { avisar } = useAvisos();
  const [areasInternas, setAreas] = useState<Area[] | null>(null);
  const [falhaAreas, setFalhaAreas] = useState<Falha | null>(null);
  const [areaIdInterno, setAreaId] = useState<string>("");
  const areas = areasDeFora ?? areasInternas;
  const areaId = areaIdDeFora ?? areaIdInterno;
  const menuControla = areasDeFora !== undefined;
  const [membros, setMembros] = useState<Membro[]>([]);
  const [porStatus, setPorStatus] = useState<Record<Status, EstadoStatus>>(vazio);
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [aberto, setAberto] = useState<Abertura | null>(null);
  const [criando, setCriando] = useState<"backlog" | "a_fazer" | null>(null);
  const [busca, setBusca] = useState("");
  const [buscaAplicada, setBuscaAplicada] = useState("");
  const [painel, setPainel] = useState<FiltrosQuadro>(SEM_FILTROS);
  const [modoInterno, setModoInterno] = useState<Modo>("quadro");
  const modo = modoDeFora ?? modoInterno;
  const [etiquetas, setEtiquetas] = useState<Etiqueta[]>([]);
  const [versaoEtiquetas, setVersaoEtiquetas] = useState(0);
  const [gerindoInterno, setGerindoInterno] = useState(false);
  const gerindo = gerindoDeFora ?? gerindoInterno;
  const setGerindo = aoMudarGerindo ?? setGerindoInterno;
  const [recarga, setRecarga] = useState(0);
  const [arrastando, setArrastando] = useState<CardLista | null>(null);
  const [alvo, setAlvo] = useState<string | null>(null);
  const [encerrar, setEncerrar] = useState<CardLista | null>(null);
  const [anuncio, setAnuncio] = useState("");
  const movendo = useRef(false);
  const doLink = useRef({ areaId, areas, fecharLink: aoFecharCardDoLink });
  doLink.current = { areaId, areas, fecharLink: aoFecharCardDoLink };

  // O card do endereço: pede o card direto (não depende de filtro, página nem área carregada), vai para a área dele se a
  // pessoa a vê e abre o detalhe. Inexistente e sem acesso respondem igual, e a tela também (um aviso, sem dizer qual).
  useEffect(() => {
    if (!cardDoLink) return;
    let vivo = true;
    void cliente.card(cardDoLink).then((r) => {
      if (!vivo) return;
      if (!r.ok) {
        avisar(mensagemDeErro(r), "erro");
        doLink.current.fecharLink?.();
        return;
      }
      const { areaId: atual, areas: lista } = doLink.current;
      if (r.dados.area_id !== atual && (lista ?? []).some((a) => a.id === r.dados.area_id && a.ve_cards)) {
        (aoMudarArea ?? setAreaId)(r.dados.area_id);
      }
      setAberto({ id: r.dados.id });
    });
    return () => {
      vivo = false;
    };
    // O link é o único gatilho: área e lista de áreas entram pelo ref (trocar de área não pode reabrir o card).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardDoLink, cliente]);

  useEffect(() => {
    if (areasDeFora) return; // o menu lateral já carregou as áreas
    void cliente.areas().then((r) => {
      if (!r.ok) {
        setFalhaAreas(r);
        return;
      }
      setAreas(r.dados);
      // Abre na área da pessoa; sem área (ex.: deputado), na primeira que ela vê.
      const primeira = r.dados.find((a) => a.ve_cards && a.membro) ?? r.dados.find((a) => a.ve_cards);
      if (primeira) setAreaId(primeira.id);
    });
  }, [cliente, areasDeFora]);

  // A busca só vai ao servidor depois que a pessoa para de digitar.
  useEffect(() => {
    const t = window.setTimeout(() => setBuscaAplicada(busca), ESPERA_BUSCA_MS);
    return () => window.clearTimeout(t);
  }, [busca]);

  const filtros = useMemo<FiltrosQuadro>(() => ({ ...painel, busca: buscaAplicada }), [painel, buscaAplicada]);
  const filtrando = Boolean(buscaAplicada.trim()) || contarFiltros(painel) > 0;

  /** Troca de área (aqui, ou no menu lateral): etiqueta e pessoa da área anterior não valem na nova (o resto dos filtros continua). */
  const [areaDosFiltros, setAreaDosFiltros] = useState(areaId);
  if (areaDosFiltros !== areaId) {
    // Ajuste durante o desenho (padrão do React para estado derivado): evita um pedido com a etiqueta da área antiga.
    setAreaDosFiltros(areaId);
    setPainel((f) => ({
      ...f,
      etiquetas: [],
      responsavel: f.responsavel === "meus" || f.responsavel === "sem_responsavel" ? f.responsavel : null,
    }));
  }
  function trocarArea(id: string) {
    (aoMudarArea ?? setAreaId)(id);
  }

  function limparTudo() {
    setBusca("");
    setBuscaAplicada("");
    setPainel(SEM_FILTROS);
  }

  /** Alterna Quadro | Tabela | Cronograma com a View Transition (quando há) e sem perder os filtros (ficam aqui, na memória). */
  function mudarModo(novo: Modo) {
    if (novo === modo) return;
    comTransicao(() => (aoMudarModo ?? setModoInterno)(novo));
  }

  const visiveis = (areas ?? []).filter((a) => a.ve_cards);
  const area = visiveis.find((a) => a.id === areaId);
  useTrecho(area?.nome);
  // Os comandos da paleta chamam sempre a versão mais recente destas funções (sem refazer a lista a cada desenho).
  const limparTudoRef = useRef(limparTudo);
  limparTudoRef.current = limparTudo;
  const trocarAreaRef = useRef(trocarArea);
  trocarAreaRef.current = trocarArea;

  const carregarStatus = useCallback(
    async (status: Status, cursor: string | null) => {
      if (!areaId) return;
      setPorStatus((atual) => ({ ...atual, [status]: { ...atual[status], carregando: true, falha: null } }));
      const r = await cliente.cards({ areaId, status, limite: POR_PAGINA, cursor, filtros });
      setPorStatus((atual) => {
        const antes = atual[status];
        if (!r.ok) return { ...atual, [status]: { ...antes, carregando: false, falha: r } };
        return {
          ...atual,
          [status]: {
            itens: cursor ? [...antes.itens, ...r.dados.itens] : r.dados.itens,
            cursor: r.dados.proximo_cursor,
            carregando: false,
            falha: null,
          },
        };
      });
    },
    [cliente, areaId, filtros],
  );

  /** Pede a visão atual: na tabela, as colunas do quadro não vêm; o resumo (total da barra) vale para as duas. */
  const carregarVisao = useCallback(() => {
    if (!areaId) return;
    if (modo === "quadro") for (const s of STATUS) void carregarStatus(s, null);
    void cliente.resumo(areaId, filtros).then((r) => setResumo(r.ok ? r.dados : null));
  }, [carregarStatus, cliente, areaId, filtros, modo]);

  /** Algo foi salvo (detalhe, novo card, arrasto, etiqueta): relê o quadro e avisa a tabela. */
  const recarregar = useCallback(() => {
    carregarVisao();
    setRecarga((n) => n + 1);
  }, [carregarVisao]);

  // Área, filtros ou visão mudaram: a tabela relê sozinha (as mesmas dependências); aqui, o quadro e o resumo.
  useEffect(() => {
    if (!areaId) return;
    setPorStatus(vazio());
    setResumo(null);
    carregarVisao();
  }, [areaId, carregarVisao]);

  // Catálogo de etiquetas da área (ativas e desativadas: o filtro também acha card antigo com a desativada).
  useEffect(() => {
    if (!areaId) return;
    let vivo = true;
    void cliente.etiquetas(areaId, true).then((r) => {
      if (vivo) setEtiquetas(r.ok ? r.dados : []);
    });
    return () => {
      vivo = false;
    };
  }, [areaId, cliente, versaoEtiquetas]);

  useEffect(() => {
    if (!areaId) return;
    let vivo = true;
    void cliente.membros(areaId).then((r) => {
      if (vivo) setMembros(r.ok ? r.dados : []);
    });
    return () => {
      vivo = false;
    };
  }, [areaId, cliente]);

  // --- arrastar e soltar -------------------------------------------------------------------------------------------
  const podeMover = (card: CardLista) => Boolean(area?.pode_escrever) && TRANSICOES[card.status].length > 0;

  /** Para onde o card pode ir, nesta coluna (a mesma regra dos botões do detalhe; o banco confere de novo). */
  const destinos = (card: CardLista, col: Coluna): Status[] =>
    col.status.filter(
      (s) => TRANSICOES[card.status].includes(s) && (s !== "concluido" || Boolean(area?.pode_concluir)),
    );

  function aoComecarArrastar(card: CardLista, e: DragEvent<HTMLButtonElement>) {
    // Alguns navegadores só começam a arrastar com algum dado; vai só o id (nada de conteúdo do card).
    e.dataTransfer?.setData("text/plain", card.id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    setArrastando(card);
  }

  function aoTerminarArrastar() {
    setArrastando(null);
    setAlvo(null);
  }

  async function aoSoltar(col: Coluna, e: DragEvent<HTMLElement>) {
    e.preventDefault();
    const card = arrastando;
    aoTerminarArrastar();
    if (!card || movendo.current) return;
    const opcoes = destinos(card, col);
    if (opcoes.length === 0) return;
    if (col.id === "encerrado") {
      // Concluir ou cancelar? Cancelar pede o motivo, no detalhe.
      setEncerrar(card);
      return;
    }
    const para = opcoes[0];
    if (!para) return;
    movendo.current = true;
    const r = await cliente.mover(card.id, { para, versao: card.versao });
    movendo.current = false;
    if (r.ok) {
      setAnuncio(`"${card.titulo}" movido para ${ROTULO_STATUS[para]}.`);
      avisar(`Card movido para ${ROTULO_STATUS[para]}`);
      recarregar();
      return;
    }
    // Limite de WIP, versão desatualizada ou outra regra: o detalhe abre e segue o movimento com a saída certa
    // (exceção com motivo para quem coordena, recarregar a versão, mensagem clara).
    setAberto({ id: card.id, intencao: para });
  }

  async function concluirDireto(card: CardLista) {
    setEncerrar(null);
    const r = await cliente.mover(card.id, { para: "concluido", versao: card.versao });
    if (r.ok) {
      setAnuncio(`"${card.titulo}" concluído.`);
      avisar("Card concluído");
      recarregar();
    } else {
      setAberto({ id: card.id, intencao: "concluido" });
    }
  }

  // Comandos da paleta (Ctrl+K) que só esta tela sabe: pular de área, trocar a visão, novo card, limpar filtros e abrir
  // um card já carregado. Ids e títulos vêm da própria tela (nada novo é pedido ao servidor).
  const podeCriar = Boolean(area?.pode_escrever);
  const cardsCarregados = useMemo(
    () => (modo === "quadro" ? STATUS.flatMap((st) => porStatus[st].itens) : []),
    [modo, porStatus],
  );
  const comandos = useMemo<Comando[]>(() => {
    const lista: Comando[] = [
      { id: "modo-quadro", rotulo: "Mostrar como Quadro", grupo: "Visão", palavras: "kanban colunas", executar: () => mudarModo("quadro") },
      { id: "modo-tabela", rotulo: "Mostrar como Tabela", grupo: "Visão", palavras: "lista linhas", executar: () => mudarModo("tabela") },
      { id: "modo-cronograma", rotulo: "Mostrar como Cronograma", grupo: "Visão", palavras: "calendário prazos mês semana agenda", executar: () => mudarModo("cronograma") },
      { id: "limpar", rotulo: "Limpar busca e filtros", grupo: "Visão", executar: () => limparTudoRef.current() },
    ];
    if (podeCriar) lista.push({ id: "novo-card", rotulo: "Novo card", grupo: "Ações", palavras: "criar adicionar demanda", executar: () => setCriando("backlog") });
    for (const a of visiveis) {
      lista.push({ id: `area-${a.id}`, rotulo: `Área: ${a.nome}`, grupo: "Áreas", palavras: "mesa flow", executar: () => trocarAreaRef.current(a.id) });
    }
    for (const c of cardsCarregados) {
      lista.push({ id: `card-${c.id}`, rotulo: c.titulo, grupo: "Cards", palavras: ROTULO_STATUS[c.status], executar: () => setAberto({ id: c.id }) });
    }
    return lista;
    // mudarModo muda a cada desenho, mas só lê `modo` e as props de controle: a lista refaz quando elas mudam.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modo, podeCriar, visiveis.map((a) => a.id).join(","), cardsCarregados]);
  useRegistrarComandos("quadro", comandos);

  if (falhaAreas) return <Alert variante="perigo">{mensagemDeErro(falhaAreas)}</Alert>;
  if (areas === null) {
    return (
      <Carregando>
        <div className="mb-3 flex gap-3">
          <Esqueleto className="h-9 w-44" />
          <Esqueleto className="h-9 w-64" />
          <Esqueleto className="h-9 w-24" />
        </div>
        <div className="grid grid-cols-[repeat(6,minmax(12.5rem,1fr))] gap-2 overflow-hidden rounded-painel bg-canvas p-2">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="flex flex-col gap-2 rounded-painel border border-borda bg-trilho p-2">
              <Esqueleto className="h-4 w-1/2" />
              <Esqueleto className="h-20 w-full" />
              <Esqueleto className="h-16 w-full" />
            </div>
          ))}
        </div>
      </Carregando>
    );
  }
  if (visiveis.length === 0) {
    return (
      <Alert>
        Você não faz parte de nenhuma área da Mesa. Os cards em que você for responsável aparecem em Minha fila.
      </Alert>
    );
  }

  const umaArea = visiveis.length === 1;

  return (
    <section aria-labelledby="t-quadro" className="flex min-w-0 flex-col">
      <p className="sr-only" aria-live="polite">
        {anuncio}
      </p>

      {/* Barra única: área, busca, filtros, visão e ação principal na mesma faixa (quebra em telas estreitas). */}
      <div role="search" aria-label="Quadro e filtros" className="mb-3 flex flex-wrap items-end gap-x-3 gap-y-2">
        {menuControla && (
          <h1 id="t-quadro" className="sr-only">
            Flow30: {area?.nome}
          </h1>
        )}
        <div className={cn("mr-2 min-w-0", menuControla && "lg:hidden")}>
          <p className="etiqueta m-0 mb-1 text-texto-fraco">Flow30 · área</p>
          {/* Mesma altura (h-9) e corpo de texto dos outros controles da barra; o peso semibold marca a área. */}
          {umaArea ? (
            menuControla ? (
              <p className="m-0 flex h-9 items-center text-base font-semibold">{area?.nome}</p>
            ) : (
              <h1 id="t-quadro" className="m-0 flex h-9 items-center text-base font-semibold">
                {area?.nome}
              </h1>
            )
          ) : (
            // Com mais de uma área, o seletor É o título: sem repetir o nome da área duas vezes.
            <>
              {!menuControla && (
                <h1 id="t-quadro" className="sr-only">
                  Flow30: {area?.nome}
                </h1>
              )}
              <Label htmlFor="area" className="sr-only">
                Área
              </Label>
              <Combobox
                id="area"
                valor={areaId}
                opcoes={visiveis.map((a) => ({ valor: a.id, rotulo: a.nome }))}
                aoMudar={trocarArea}
                buscaPlaceholder="Buscar área…"
                className="min-w-48 font-semibold"
              />
            </>
          )}
        </div>

        <div className="w-full sm:w-64">
          <Label htmlFor="busca" className="sr-only">
            Buscar no título
          </Label>
          <div className="relative">
            <Search
              aria-hidden="true"
              focusable="false"
              size={16}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-texto-fraco"
            />
            <Input
              id="busca"
              type="search"
              value={busca}
              maxLength={80}
              placeholder="Buscar no título"
              className="h-9 pl-9 text-sm"
              onChange={(e) => setBusca(e.target.value)}
            />
          </div>
        </div>
        <FiltrosMesa
          filtros={painel}
          aoMudar={(f) => setPainel(f)}
          membros={membros}
          etiquetas={etiquetas}
          aoGerirEtiquetas={
            !aoMudarGerindo && (area?.gere_etiquetas || area?.gere_etiquetas_gabinete) ? () => setGerindo(true) : undefined
          }
        />
        {filtrando && (
          <Button variante="fantasma" tamanho="compacto" className="h-9" onClick={limparTudo}>
            Limpar
          </Button>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {resumo && (
            <p className="m-0 text-sm text-texto-fraco tabular-nums" aria-live="polite">
              {resumo.total} {resumo.total === 1 ? "card" : "cards"}
              {filtrando ? " com estes filtros" : " na área"}
            </p>
          )}
          {!aoMudarModo && (
            <div
              role="group"
              aria-label="Visão"
              className="inline-flex h-9 items-center rounded-campo border border-borda-campo bg-superficie p-0.5"
            >
              {MODOS.map(({ valor, rotulo, Icone }) => (
                <button
                  key={valor}
                  type="button"
                  aria-pressed={modo === valor}
                  onClick={() => mudarModo(valor)}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-campo border px-2.5 text-sm font-medium transicao",
                    modo === valor
                      ? "border-primaria bg-primaria text-sobre-primaria"
                      : "border-transparent bg-transparent text-texto-fraco hover:text-texto",
                  )}
                >
                  <Icone aria-hidden="true" focusable="false" size={14} />
                  {rotulo}
                </button>
              ))}
            </div>
          )}
          {area?.pode_escrever && (
            <Button variante="primaria" tamanho="compacto" className="h-9" onClick={() => setCriando("backlog")}>
              <Plus aria-hidden="true" focusable="false" size={16} />
              Novo card
            </Button>
          )}
        </div>
      </div>

      {modo === "cronograma" && (
        <Cronograma
          cliente={cliente}
          areaId={areaId}
          filtros={filtros}
          aoAbrir={(id: string) => setAberto({ id })}
          recarga={recarga}
        />
      )}

      {modo === "tabela" && (
        <Tabela
          cliente={cliente}
          areaId={areaId}
          filtros={filtros}
          aoAbrir={(id) => setAberto({ id })}
          recarga={recarga}
        />
      )}

      {/* Canvas do quadro. Rolagem horizontal só aqui dentro, e só em tela estreita: na página, nunca. */}
      {modo === "quadro" && (
      <div className="min-w-0 overflow-x-auto rounded-painel bg-canvas p-2">
        <div className="grid h-[calc(100dvh-13.5rem)] min-h-96 grid-cols-[repeat(6,minmax(12.5rem,1fr))] gap-2">
          {COLUNAS.map((col) => {
            const estados = col.status.map((s) => porStatus[s]);
            const itens = estados
              .flatMap((e) => e.itens)
              .sort((a, b) =>
                a.criado_em === b.criado_em ? (a.id < b.id ? 1 : -1) : a.criado_em < b.criado_em ? 1 : -1,
              );
            const haMais = estados.some((e) => e.cursor !== null);
            const carregando = estados.some((e) => e.carregando);
            const falha = estados.find((e) => e.falha)?.falha;
            const total = resumo ? col.status.reduce((soma, s) => soma + resumo.por_status[s], 0) : null;
            const idTitulo = `col-${col.id}`;
            const aceita = arrastando !== null && destinos(arrastando, col).length > 0;
            const nasce = NASCE_EM[col.id];
            return (
              <section
                key={col.id}
                aria-labelledby={idTitulo}
                aria-busy={carregando}
                onDragOver={(e) => {
                  if (!aceita) return;
                  e.preventDefault(); // aceitar o drop
                  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                  if (alvo !== col.id) setAlvo(col.id);
                }}
                onDragLeave={(e) => {
                  if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setAlvo(null);
                }}
                onDrop={(e) => void aoSoltar(col, e)}
                className={cn(
                  "relative flex min-h-0 flex-col rounded-painel border border-t-2 border-borda bg-trilho transicao",
                  col.estagio,
                  aceita && "border-dashed border-borda-campo",
                  alvo === col.id && "border-solid border-foco bg-cartao",
                )}
              >
                <h2 id={idTitulo} className="m-0 flex items-center gap-2 px-3 pt-2.5 pb-2 text-sm font-semibold">
                  <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", col.pontoEstagio)} />
                  <span className="min-w-0 flex-1 truncate">{col.titulo}</span>
                  <span className="etiqueta rounded-full border border-borda-cartao bg-cartao px-2 py-0.5 tabular-nums text-texto-fraco">
                    {total ?? `${itens.length}${haMais ? "+" : ""}`}
                    <span className="sr-only">
                      {" "}
                      {(total ?? itens.length) === 1 ? "card" : "cards"}
                      {total !== null && itens.length < total ? `, ${itens.length} carregados` : ""}
                    </span>
                  </span>
                </h2>
                <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
                  {falha && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {itens.map((c) => (
                      <li key={c.id}>
                        <ItemCard
                          card={c}
                          mostrarStatus={col.status.length > 1}
                          aoAbrir={(card) => setAberto({ id: card.id })}
                          arrastavel={podeMover(c)}
                          arrastando={arrastando?.id === c.id}
                          aoComecarArrastar={aoComecarArrastar}
                          aoTerminarArrastar={aoTerminarArrastar}
                        />
                      </li>
                    ))}
                  </ul>
                  {carregando && itens.length === 0 && (
                    <div aria-hidden="true" className="flex flex-col gap-2">
                      <Esqueleto className="h-20 w-full" />
                      <Esqueleto className="h-14 w-full" />
                    </div>
                  )}
                  {!carregando && itens.length === 0 && !falha && (
                    <p className="m-0 py-6 text-center text-xs text-texto-fraco">
                      {aceita ? "Solte aqui" : "Nenhum card"}
                    </p>
                  )}
                  {haMais && (
                    <Button
                      variante="fantasma"
                      tamanho="compacto"
                      className="mt-2 w-full"
                      disabled={carregando}
                      onClick={() => {
                        for (const s of col.status) {
                          const cursor = porStatus[s].cursor;
                          if (cursor) void carregarStatus(s, cursor);
                        }
                      }}
                    >
                      Carregar mais
                    </Button>
                  )}
                </div>
                {nasce && area?.pode_escrever && (
                  <div className="px-2 pb-2">
                    <Button
                      variante="fantasma"
                      tamanho="compacto"
                      className="w-full justify-start text-texto-fraco hover:text-texto"
                      onClick={() => setCriando(nasce)}
                    >
                      <Plus aria-hidden="true" focusable="false" size={16} />
                      Adicionar card<span className="sr-only"> em {col.titulo}</span>
                    </Button>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
      )}

      {gerindo && area && (
        <GerirEtiquetas
          cliente={cliente}
          area={area}
          aoFechar={() => setGerindo(false)}
          aoMudar={() => {
            setVersaoEtiquetas((n) => n + 1);
            recarregar();
          }}
        />
      )}

      {encerrar && (
        <Dialog aberto aoFechar={() => setEncerrar(null)} sobretitulo="Encerrar card" titulo={encerrar.titulo}>
          <p className="mt-0">Como encerrar este card?</p>
          <div className="flex flex-wrap gap-2">
            {destinos(encerrar, COLUNAS[COLUNAS.length - 1] as Coluna).includes("concluido") && (
              <Button variante="primaria" onClick={() => void concluirDireto(encerrar)}>
                Concluir
              </Button>
            )}
            <Button
              variante="perigo"
              onClick={() => {
                setAberto({ id: encerrar.id, intencao: "cancelado" });
                setEncerrar(null);
              }}
            >
              Cancelar card (pede o motivo)
            </Button>
            <Button onClick={() => setEncerrar(null)}>Voltar</Button>
          </div>
        </Dialog>
      )}

      {aberto !== null && (
        <DetalheCard
          cliente={cliente}
          cardId={aberto.id}
          areas={areas}
          usuarioId={usuarioId}
          usuarioNome={usuarioNome}
          {...(aberto.intencao ? { intencao: aberto.intencao } : {})}
          aoFechar={() => {
            setAberto(null);
            aoFecharCardDoLink?.();
          }}
          aoMudar={recarregar}
        />
      )}
      {criando && area && (
        <NovoCard
          cliente={cliente}
          area={area}
          membros={membros}
          statusInicial={criando}
          aoFechar={() => setCriando(null)}
          aoCriar={(card) => {
            setCriando(null);
            avisar("Card criado");
            recarregar();
            setAberto({ id: card.id });
          }}
        />
      )}
    </section>
  );
}
