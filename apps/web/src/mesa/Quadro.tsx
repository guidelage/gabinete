import { Plus, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Select } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { cn } from "../lib/cn";
import type { Area, CardLista, ClienteMesa, Falha, FiltrosQuadro, Membro, Prioridade, Resumo, Status } from "./api";
import { STATUS } from "./api";
import { DetalheCard } from "./DetalheCard";
import { ItemCard } from "./ItemCard";
import { NovoCard } from "./NovoCard";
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

type FiltroResponsavel = "todos" | "meus" | "sem_responsavel";
const OPCOES_RESPONSAVEL: { valor: FiltroResponsavel; rotulo: string }[] = [
  { valor: "todos", rotulo: "Todos" },
  { valor: "meus", rotulo: "Meus cards" },
  { valor: "sem_responsavel", rotulo: "Sem responsável" },
];

/** Card novo só nasce em Backlog ou A fazer: o "+ Adicionar card" aparece só nessas colunas. */
const NASCE_EM: Partial<Record<string, "backlog" | "a_fazer">> = { backlog: "backlog", a_fazer: "a_fazer" };

interface QuadroProps {
  cliente: ClienteMesa;
  usuarioId: string;
}

interface Abertura {
  id: string;
  /** Veio de soltar o card numa coluna: o detalhe abre já seguindo esse movimento (motivo, WIP, cancelar). */
  intencao?: Status;
}

/**
 * Visão "Por área": barra compacta (área, busca, prioridade, responsável, novo card), 6 colunas com o total real
 * (resumo da área, sob a RLS) e "Carregar mais" pelo cursor. Os cartões movem por arrastar e soltar nativo (HTML5,
 * só classes) quando a pessoa pode movê-los; o teclado continua com os botões do detalhe.
 */
export function Quadro({ cliente, usuarioId }: QuadroProps) {
  const [areas, setAreas] = useState<Area[] | null>(null);
  const [falhaAreas, setFalhaAreas] = useState<Falha | null>(null);
  const [areaId, setAreaId] = useState<string>("");
  const [membros, setMembros] = useState<Membro[]>([]);
  const [porStatus, setPorStatus] = useState<Record<Status, EstadoStatus>>(vazio);
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [aberto, setAberto] = useState<Abertura | null>(null);
  const [criando, setCriando] = useState<"backlog" | "a_fazer" | null>(null);
  const [busca, setBusca] = useState("");
  const [buscaAplicada, setBuscaAplicada] = useState("");
  const [prioridade, setPrioridade] = useState<Prioridade | "">("");
  const [responsavel, setResponsavel] = useState<FiltroResponsavel>("todos");
  const [arrastando, setArrastando] = useState<CardLista | null>(null);
  const [alvo, setAlvo] = useState<string | null>(null);
  const [encerrar, setEncerrar] = useState<CardLista | null>(null);
  const [anuncio, setAnuncio] = useState("");
  const movendo = useRef(false);

  useEffect(() => {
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
  }, [cliente]);

  // A busca só vai ao servidor depois que a pessoa para de digitar.
  useEffect(() => {
    const t = window.setTimeout(() => setBuscaAplicada(busca), ESPERA_BUSCA_MS);
    return () => window.clearTimeout(t);
  }, [busca]);

  const filtros = useMemo<FiltrosQuadro>(
    () => ({
      busca: buscaAplicada,
      prioridade: prioridade || null,
      responsavel: responsavel === "todos" ? null : responsavel,
    }),
    [buscaAplicada, prioridade, responsavel],
  );
  const filtrando = Boolean(buscaAplicada.trim() || prioridade || responsavel !== "todos");

  const visiveis = (areas ?? []).filter((a) => a.ve_cards);
  const area = visiveis.find((a) => a.id === areaId);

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

  const recarregar = useCallback(() => {
    if (!areaId) return;
    for (const s of STATUS) void carregarStatus(s, null);
    void cliente.resumo(areaId, filtros).then((r) => setResumo(r.ok ? r.dados : null));
  }, [carregarStatus, cliente, areaId, filtros]);

  useEffect(() => {
    if (!areaId) return;
    setPorStatus(vazio());
    setResumo(null);
    recarregar();
  }, [areaId, recarregar]);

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

  // O avatar mostra as iniciais do nome de verdade (também as da própria pessoa); "Você" só se o nome não veio.
  const nomeDe = (id: string | null) =>
    id === null ? undefined : (membros.find((m) => m.id === id)?.nome ?? (id === usuarioId ? "Você" : undefined));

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
      recarregar();
    } else {
      setAberto({ id: card.id, intencao: "concluido" });
    }
  }

  if (falhaAreas) return <Alert variante="perigo">{mensagemDeErro(falhaAreas)}</Alert>;
  if (areas === null) {
    return (
      <p aria-busy="true" className="m-0 text-texto-fraco">
        Carregando…
      </p>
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

      {/* Barra única: área, filtros e ação principal na mesma faixa (quebra em telas estreitas). */}
      <div role="search" aria-label="Quadro e filtros" className="mb-3 flex flex-wrap items-end gap-x-3 gap-y-2">
        <div className="mr-2 min-w-0">
          <p className="etiqueta m-0 mb-1 text-texto-fraco">Mesa · área</p>
          {/* Mesma altura (h-9) e corpo de texto dos outros controles da barra; o peso semibold marca a área. */}
          {umaArea ? (
            <h1 id="t-quadro" className="m-0 flex h-9 items-center text-base font-semibold">
              {area?.nome}
            </h1>
          ) : (
            // Com mais de uma área, o seletor É o título: sem repetir o nome da área duas vezes.
            <>
              <h1 id="t-quadro" className="sr-only">
                Mesa: {area?.nome}
              </h1>
              <Label htmlFor="area" className="sr-only">
                Área
              </Label>
              <Select
                id="area"
                value={areaId}
                onChange={(e) => setAreaId(e.target.value)}
                className="h-9 w-auto min-w-44 text-sm font-semibold"
              >
                {visiveis.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.nome}
                  </option>
                ))}
              </Select>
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
        <div>
          <Label htmlFor="filtro-prioridade" className="sr-only">
            Prioridade
          </Label>
          <Select
            id="filtro-prioridade"
            value={prioridade}
            className="h-9 w-40 text-sm"
            onChange={(e) => setPrioridade(e.target.value as Prioridade | "")}
          >
            <option value="">Toda prioridade</option>
            <option value="urgente">Urgente</option>
            <option value="alta">Alta</option>
            <option value="media">Média</option>
            <option value="baixa">Baixa</option>
          </Select>
        </div>
        <fieldset className="m-0 border-0 p-0">
          <legend className="sr-only">Responsável</legend>
          <div className="inline-flex h-9 items-center rounded-campo border border-borda-campo bg-superficie p-0.5">
            {OPCOES_RESPONSAVEL.map((o) => (
              <button
                key={o.valor}
                type="button"
                aria-pressed={responsavel === o.valor}
                onClick={() => setResponsavel(o.valor)}
                className={cn(
                  "h-7 cursor-pointer rounded-campo border px-2.5 text-sm font-medium transicao",
                  responsavel === o.valor
                    ? "border-primaria bg-primaria text-sobre-primaria"
                    : "border-transparent bg-transparent text-texto-fraco hover:text-texto",
                )}
              >
                {o.rotulo}
              </button>
            ))}
          </div>
        </fieldset>
        {filtrando && (
          <Button
            variante="fantasma"
            tamanho="compacto"
            onClick={() => {
              setBusca("");
              setBuscaAplicada("");
              setPrioridade("");
              setResponsavel("todos");
            }}
          >
            Limpar filtros
          </Button>
        )}
        <div className="ml-auto flex items-center gap-3">
          {resumo && (
            <p className="m-0 text-sm text-texto-fraco tabular-nums" aria-live="polite">
              {resumo.total} {resumo.total === 1 ? "card" : "cards"}
              {filtrando ? " com estes filtros" : " na área"}
            </p>
          )}
          {area?.pode_escrever && (
            <Button variante="primaria" tamanho="compacto" className="h-9" onClick={() => setCriando("backlog")}>
              <Plus aria-hidden="true" focusable="false" size={16} />
              Novo card
            </Button>
          )}
        </div>
      </div>

      {/* Canvas do quadro. Rolagem horizontal só aqui dentro, e só em tela estreita: na página, nunca. */}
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
                          nomeResponsavel={nomeDe(c.responsavel_id)}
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
          {...(aberto.intencao ? { intencao: aberto.intencao } : {})}
          aoFechar={() => setAberto(null)}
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
            recarregar();
            setAberto({ id: card.id });
          }}
        />
      )}
    </section>
  );
}
