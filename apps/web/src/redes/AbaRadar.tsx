import { Archive, BookOpen, CircleCheck, Copy, ExternalLink, FileText, Flag, Newspaper, RotateCcw, Search, SquareKanban, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { MenuAcoes, type AcaoDoMenu } from "../components/ui/menu-acoes";
import { SegmentedControl } from "../components/ui/segmented-control";
import { useAvisos } from "../components/ui/toast";
import { Tooltip } from "../components/ui/Tooltip";
import { hashDoCard } from "../rota";
import { BotaoEncaminhar } from "../equipe/ModalEncaminhar";
import { dataBr, dataHoraBr, ehLinkSeguro, mensagemInteligencia } from "./formato";
import { criarClienteImprensa, type ClienteImprensa } from "./imprensa-api";
import { PromoverImprensa } from "./PromoverImprensa";
import {
  CATEGORIAS_PAUTA,
  NOME_CATEGORIA,
  NOME_NIVEL_PAUTA,
  nivelDaPauta,
  textoDosMotivos,
  type AcaoLotePauta,
  type CategoriaPauta,
  type ClienteInteligencia,
  type ListaPautas,
  type Pauta,
  type PautaDetalhe,
  type StatusPauta,
} from "./inteligencia";

export const TEXTO_SEM_PAUTAS = "Nenhuma pauta captada ainda. O radar enche com a coleta automática (feeds RSS públicos).";
const NOME_STATUS = { nova: "Nova", em_pauta: "Em pauta", virou_card: "Virou demanda", arquivada: "Arquivada" } as const;
const SEM_MOTIVOS = "Esta pauta foi captada antes do detalhamento da nota; a próxima captação mostra os motivos.";

/** Os quatro recortes da lista (um por status do banco). */
const RECORTES: readonly { valor: StatusPauta; rotulo: string }[] = [
  { valor: "nova", rotulo: "Novas" },
  { valor: "em_pauta", rotulo: "Em pauta" },
  { valor: "virou_card", rotulo: "Virou demanda" },
  { valor: "arquivada", rotulo: "Arquivadas" },
];

/** O resumo que a tela mostra: os tópicos do resumo da matéria ("- ..."), ou o resumo do feed quando ainda não há leitura. */
export function topicosDaPauta(p: Pick<Pauta, "resumo_ia" | "resumo">): string[] {
  const doResumo = (p.resumo_ia ?? "")
    .split("\n")
    .map((l) => l.replace(/^\s*[-•]\s*/, "").trim())
    .filter((l) => l !== "");
  if (doResumo.length > 0) return doResumo.slice(0, 3);
  return p.resumo !== null && p.resumo !== "" ? [p.resumo] : [];
}

/** Texto pronto para colar no WhatsApp (a pessoa cola e envia; o sistema não envia nada). */
export function resumoParaWhatsapp(p: Pauta): string {
  const linhas = [`*${p.titulo}*`];
  const topicos = topicosDaPauta(p);
  if (p.resumo_ia !== null && p.resumo_ia !== "") linhas.push(...topicos.map((t) => `• ${t}`));
  else if (topicos[0] !== undefined) linhas.push(topicos[0]);
  linhas.push(`Fonte: ${p.fonte_nome}`);
  if (ehLinkSeguro(p.fonte_url)) linhas.push(p.fonte_url);
  return linhas.join("\n");
}

const semAcento = (t: string): string => t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

function SeloDeRelevancia({ p }: { p: Pauta }) {
  const nivel = nivelDaPauta(p.relevancia_score);
  const motivos = p.relevancia_motivos.length > 0 ? textoDosMotivos(p.relevancia_motivos) : SEM_MOTIVOS;
  return (
    <Tooltip content={`Nota ${p.relevancia_score} de 100: ${motivos}`}>
      <Badge
        tabIndex={0}
        variante={nivel === "alta" ? "destaque" : "neutro"}
        data-relevancia={nivel}
        aria-label={`Relevância ${NOME_NIVEL_PAUTA[nivel]}, nota ${p.relevancia_score} de 100`}
        className="cursor-default gap-1.5 font-semibold"
      >
        {NOME_NIVEL_PAUTA[nivel]}
        <span className="tabular-nums">{p.relevancia_score}</span>
      </Badge>
    </Tooltip>
  );
}

function IndicadorDeLeitura({ p }: { p: Pauta }) {
  const lida = p.extracao_status === "ok" && p.tem_texto;
  const texto = lida ? "Matéria lida" : p.extracao_status === "pendente" ? "Leitura pendente" : "Só o resumo do feed";
  const dica = lida
    ? "O texto da matéria foi baixado e o resumo sai dele."
    : p.extracao_status === "pendente"
      ? "A matéria ainda não foi lida; o resumo mostrado vem do feed."
      : "Não foi possível ler o corpo da matéria; o resumo mostrado vem do feed.";
  return (
    <Tooltip content={dica}>
      <span tabIndex={0} data-leitura={lida ? "ok" : p.extracao_status} className="inline-flex items-center gap-1 text-xs text-texto-fraco">
        {lida ? <CircleCheck aria-hidden="true" focusable="false" size={13} className="text-sucesso" /> : <FileText aria-hidden="true" focusable="false" size={13} />}
        {texto}
      </span>
    </Tooltip>
  );
}

function CartaoDePauta({
  p,
  podeEscrever,
  cliente,
  selecionada,
  aoSelecionar,
  aoMudar,
  aoLer,
  aoApagar,
  imprensa,
}: {
  imprensa: ClienteImprensa;
  p: Pauta;
  podeEscrever: boolean;
  cliente: ClienteInteligencia;
  selecionada: boolean;
  aoSelecionar: (marcar: boolean) => void;
  aoMudar: () => void;
  aoLer: () => void;
  aoApagar: () => void;
}) {
  const { avisar } = useAvisos();
  const [ocupado, setOcupado] = useState(false);
  const [promovendo, setPromovendo] = useState(false);

  const status = async (novo: "nova" | "em_pauta" | "arquivada") => {
    setOcupado(true);
    const r = await cliente.statusPauta(p.id, novo);
    setOcupado(false);
    if (!r.ok) return avisar(mensagemInteligencia(r), "erro");
    aoMudar();
  };
  const virar = async () => {
    setOcupado(true);
    const r = await cliente.virarDemanda(p.id);
    setOcupado(false);
    if (!r.ok) return avisar(mensagemInteligencia(r), "erro");
    avisar("Demanda criada no Flow30 (Comunicação, backlog).", "sucesso");
    aoMudar();
  };
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(resumoParaWhatsapp(p));
      avisar("Resumo copiado. Cole no WhatsApp.", "sucesso");
    } catch {
      avisar("Não foi possível copiar.", "erro");
    }
  };

  const acoes: AcaoDoMenu[] = [];
  if (podeEscrever && p.status === "nova") acoes.push({ rotulo: "Marcar em pauta", Icone: Flag, aoEscolher: () => void status("em_pauta"), desabilitada: ocupado });
  if (podeEscrever) acoes.push({ rotulo: "Registrar na Imprensa", Icone: Newspaper, aoEscolher: () => setPromovendo(true) });
  acoes.push({ rotulo: "Copiar resumo WhatsApp", Icone: Copy, aoEscolher: () => void copiar() });
  if (podeEscrever && (p.status === "nova" || p.status === "em_pauta")) acoes.push({ rotulo: "Arquivar", Icone: Archive, aoEscolher: () => void status("arquivada"), desabilitada: ocupado });
  if (podeEscrever && p.status === "arquivada") acoes.push({ rotulo: "Reabrir", Icone: RotateCcw, aoEscolher: () => void status("nova"), desabilitada: ocupado });
  if (podeEscrever) acoes.push({ rotulo: "Apagar", Icone: Trash2, aoEscolher: aoApagar, perigo: true });

  const topicos = topicosDaPauta(p);
  return (
    <li
      className="list-none rounded-painel border border-borda bg-superficie p-4 data-[selecionada=true]:border-primaria"
      data-pauta={p.id}
      data-status={p.status}
      data-selecionada={selecionada}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs text-texto-fraco">
        {podeEscrever && (
          <input
            type="checkbox"
            checked={selecionada}
            onChange={(e) => aoSelecionar(e.target.checked)}
            aria-label={`Selecionar a pauta: ${p.titulo}`}
            className="size-4 accent-primaria"
          />
        )}
        <Badge>{NOME_CATEGORIA[p.categoria]}</Badge>
        {p.status !== "nova" && <Badge variante={p.status === "virou_card" ? "sucesso" : "neutro"}>{NOME_STATUS[p.status]}</Badge>}
        <span>{p.fonte_nome}</span>
        {p.publicado_em !== null && <span className="tabular-nums">· {dataBr(p.publicado_em)}</span>}
        <span className="ml-auto">
          <SeloDeRelevancia p={p} />
        </span>
      </div>
      <h3 className="m-0 mt-2 text-base font-semibold text-texto">{p.titulo}</h3>
      {topicos.length === 1 && <p className="m-0 mt-1 text-sm text-texto-fraco">{topicos[0]}</p>}
      {topicos.length > 1 && (
        <ul className="m-0 mt-1 space-y-0.5 pl-4 text-sm text-texto-fraco" aria-label="Resumo da matéria">
          {topicos.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
      <div className="mt-1.5">
        <IndicadorDeLeitura p={p} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {ehLinkSeguro(p.fonte_url) && (
          <a href={p.fonte_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-link underline">
            Ler matéria <ExternalLink aria-hidden="true" focusable="false" size={14} />
          </a>
        )}
        <Button variante="secundaria" tamanho="compacto" onClick={aoLer}>
          <BookOpen aria-hidden="true" focusable="false" size={14} />
          Leitura rápida
        </Button>
        {podeEscrever && p.status !== "virou_card" && (
          <Button variante="primaria" tamanho="compacto" disabled={ocupado} onClick={() => void virar()}>
            <SquareKanban aria-hidden="true" focusable="false" size={14} />
            Virar demanda no Flow30
          </Button>
        )}
        {p.status === "virou_card" && p.tarefa_id !== null && (
          <a href={hashDoCard(p.tarefa_id)} className="text-sm text-link underline">
            Abrir a demanda
          </a>
        )}
        <BotaoEncaminhar tipo="pauta" itemId={p.id} rotulo={p.titulo} />
        <MenuAcoes rotulo="Mais ações da pauta" acoes={acoes} className="ml-auto" />
      </div>
      {promovendo && <PromoverImprensa aberto aoFechar={() => setPromovendo(false)} cliente={imprensa} pauta={p} aoPromover={aoMudar} />}
    </li>
  );
}

/** Leitura rápida: o resumo e o texto limpo da matéria (texto puro, nunca HTML) sem sair do Radar. */
function LeituraRapida({ id, podeEscrever, cliente, aoFechar, aoMudar }: { id: string | null; podeEscrever: boolean; cliente: ClienteInteligencia; aoFechar: () => void; aoMudar: () => void }) {
  const { avisar } = useAvisos();
  const [pauta, setPauta] = useState<PautaDetalhe | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [lendo, setLendo] = useState(false);

  useEffect(() => {
    setPauta(null);
    setFalha(null);
    if (id === null) return;
    let cancelado = false;
    void cliente.abrirPauta(id).then((r) => {
      if (cancelado) return;
      if (r.ok) setPauta(r.dados);
      else setFalha(mensagemInteligencia(r));
    });
    return () => {
      cancelado = true;
    };
  }, [cliente, id]);

  const ler = async () => {
    if (id === null) return;
    setLendo(true);
    const r = await cliente.enriquecerPauta(id);
    setLendo(false);
    if (!r.ok) return avisar(mensagemInteligencia(r), "erro");
    setPauta(r.dados);
    aoMudar();
  };

  const topicos = pauta === null ? [] : topicosDaPauta(pauta);
  return (
    <Dialog aberto={id !== null} aoFechar={aoFechar} titulo={pauta?.titulo ?? "Leitura rápida"} sobretitulo="Leitura rápida" tamanho="largo">
      {falha !== null && <Alert variante="perigo">{falha}</Alert>}
      {id !== null && pauta === null && falha === null && <Esqueleto className="h-32 w-full" />}
      {pauta !== null && (
        <div className="space-y-4" data-leitura-rapida={pauta.id}>
          <div className="flex flex-wrap items-center gap-2 text-xs text-texto-fraco">
            <Badge>{NOME_CATEGORIA[pauta.categoria]}</Badge>
            <span>{pauta.fonte_nome}</span>
            {pauta.publicado_em !== null && <span className="tabular-nums">· {dataBr(pauta.publicado_em)}</span>}
            <span className="ml-auto">
              <SeloDeRelevancia p={pauta} />
            </span>
          </div>
          {topicos.length > 0 && (
            <ul className="m-0 space-y-1 pl-4 text-sm text-texto" aria-label="Resumo da matéria">
              {topicos.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          )}
          <IndicadorDeLeitura p={pauta} />
          {pauta.texto_extraido !== null && pauta.texto_extraido !== "" ? (
            <div data-texto-extraido className="max-h-[50vh] overflow-y-auto whitespace-pre-line rounded-campo border border-borda bg-trilho/40 p-3 text-sm leading-relaxed text-texto">
              {pauta.texto_extraido}
            </div>
          ) : (
            <p className="m-0 text-sm text-texto-fraco">O texto da matéria ainda não foi lido. Use “Ler a matéria agora” ou abra o link da fonte.</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {ehLinkSeguro(pauta.fonte_url) && (
              <a href={pauta.fonte_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-link underline">
                Abrir a matéria na fonte <ExternalLink aria-hidden="true" focusable="false" size={14} />
              </a>
            )}
            {podeEscrever && (
              <Button variante="secundaria" tamanho="compacto" disabled={lendo} onClick={() => void ler()}>
                <BookOpen aria-hidden="true" focusable="false" size={14} />
                {lendo ? "Lendo…" : "Ler a matéria agora"}
              </Button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

export function AbaRadar({ cliente, imprensa }: { cliente: ClienteInteligencia; imprensa?: ClienteImprensa }) {
  const clienteImprensa = useMemo(() => imprensa ?? criarClienteImprensa(), [imprensa]);
  const { avisar } = useAvisos();
  const [categoria, setCategoria] = useState<CategoriaPauta | "todas">("todas");
  const [recorte, setRecorte] = useState<StatusPauta>("nova");
  const [busca, setBusca] = useState("");
  const [lista, setLista] = useState<ListaPautas | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [selecao, setSelecao] = useState<ReadonlySet<string>>(new Set());
  const [lendo, setLendo] = useState<string | null>(null);
  const [apagando, setApagando] = useState<readonly string[] | null>(null);
  const [aplicando, setAplicando] = useState(false);
  const sequencia = useRef(0);
  const marcaTodas = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controle = new AbortController();
    const minha = ++sequencia.current;
    void cliente.pautas(categoria, controle.signal).then((r) => {
      if (controle.signal.aborted || minha !== sequencia.current) return;
      if (!r.ok) return setFalha(mensagemInteligencia(r));
      setFalha(null);
      setLista(r.dados);
    });
    return () => controle.abort();
  }, [cliente, categoria, tentativa]);

  const recarregar = useCallback(() => setTentativa((n) => n + 1), []);

  const contagem = useMemo(() => {
    const c: Record<StatusPauta, number> = { nova: 0, em_pauta: 0, virou_card: 0, arquivada: 0 };
    for (const p of lista?.itens ?? []) c[p.status] += 1;
    return c;
  }, [lista]);

  const visiveis = useMemo(() => {
    const termo = semAcento(busca.trim());
    return (lista?.itens ?? []).filter(
      (p) => p.status === recorte && (termo === "" || semAcento(`${p.titulo} ${p.resumo ?? ""} ${p.resumo_ia ?? ""} ${p.fonte_nome}`).includes(termo)),
    );
  }, [lista, recorte, busca]);

  // A seleção só guarda o que ainda está na tela (trocou o recorte, a busca ou a lista: o que sumiu sai da seleção).
  useEffect(() => {
    setSelecao((atual) => {
      const ids = new Set(visiveis.map((p) => p.id));
      const filtrada = [...atual].filter((id) => ids.has(id));
      return filtrada.length === atual.size ? atual : new Set(filtrada);
    });
  }, [visiveis]);

  const podeEscrever = lista?.pode_escrever ?? false;
  const todasMarcadas = visiveis.length > 0 && selecao.size === visiveis.length;
  useEffect(() => {
    if (marcaTodas.current) marcaTodas.current.indeterminate = selecao.size > 0 && !todasMarcadas;
  }, [selecao, todasMarcadas]);

  const alternar = (id: string, marcar: boolean) =>
    setSelecao((atual) => {
      const novo = new Set(atual);
      if (marcar) novo.add(id);
      else novo.delete(id);
      return novo;
    });

  const aplicar = async (acao: AcaoLotePauta, ids: readonly string[]) => {
    setAplicando(true);
    const r = await cliente.loteAcao(acao, ids);
    setAplicando(false);
    setApagando(null);
    if (!r.ok) return avisar(mensagemInteligencia(r), "erro");
    const verbo = acao === "apagar" ? "apagada(s)" : acao === "arquivar" ? "arquivada(s)" : "marcada(s) em pauta";
    avisar(`${r.dados.afetadas} de ${r.dados.pedidas} pauta(s) ${verbo}.`, r.dados.afetadas > 0 ? "sucesso" : "erro");
    setSelecao(new Set());
    recarregar();
  };

  return (
    <div className="space-y-4" data-aba="radar">
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div>
          <h2 className="m-0 font-display text-xl font-bold text-texto">Radar de pautas</h2>
          <p className="m-0 mt-1 text-sm text-texto-fraco">
            {lista?.ultima_coleta ? `Última captação: ${dataHoraBr(lista.ultima_coleta)} · últimos 7 dias` : "Pautas captadas de feeds RSS públicos (G1 Rio, Agência Brasil, Google Notícias, Google Trends)."}
          </p>
        </div>
        <div className="relative w-full sm:w-72">
          <Search aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-texto-fraco" />
          <Input type="search" aria-label="Buscar nas pautas" placeholder="Buscar nas pautas" value={busca} onChange={(e) => setBusca(e.target.value)} className="h-9 pl-9" />
        </div>
      </header>

      <div role="group" aria-label="Filtrar por categoria" className="flex flex-wrap gap-2">
        {(["todas", ...CATEGORIAS_PAUTA] as const).map((c) => {
          const ativo = c === categoria;
          return (
            <button
              key={c}
              type="button"
              aria-pressed={ativo}
              onClick={() => setCategoria(c)}
              className={`etiqueta rounded-pilula border px-3 py-1 transicao ${ativo ? "border-primaria bg-primaria text-sobre-primaria" : "border-borda-campo bg-superficie text-texto"}`}
            >
              {c === "todas" ? "Todas" : NOME_CATEGORIA[c]}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          rotulo="Situação das pautas"
          opcoes={RECORTES.map((r) => ({ valor: r.valor, rotulo: r.rotulo, contador: contagem[r.valor] }))}
          valor={recorte}
          aoMudar={setRecorte}
        />
        {podeEscrever && visiveis.length > 0 && (
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-texto">
            <input
              ref={marcaTodas}
              type="checkbox"
              checked={todasMarcadas}
              onChange={(e) => setSelecao(e.target.checked ? new Set(visiveis.map((p) => p.id)) : new Set())}
              className="size-4 accent-primaria"
            />
            Selecionar todas
            <span className="tabular-nums text-texto-fraco" data-contagem-selecao>
              ({selecao.size}/{visiveis.length})
            </span>
          </label>
        )}
      </div>

      {podeEscrever && selecao.size > 0 && (
        <div
          role="toolbar"
          aria-label="Ações em lote"
          data-barra-lote
          className="flex flex-wrap items-center gap-2 rounded-painel border border-borda bg-trilho/50 px-3 py-2"
        >
          <span className="text-sm font-medium tabular-nums text-texto">
            {selecao.size} {selecao.size === 1 ? "selecionada" : "selecionadas"}
          </span>
          <Button variante="secundaria" tamanho="compacto" disabled={aplicando} onClick={() => void aplicar("em_pauta", [...selecao])}>
            <Flag aria-hidden="true" focusable="false" size={14} />
            Marcar em pauta
          </Button>
          <Button variante="secundaria" tamanho="compacto" disabled={aplicando} onClick={() => void aplicar("arquivar", [...selecao])}>
            <Archive aria-hidden="true" focusable="false" size={14} />
            Arquivar
          </Button>
          <Button variante="perigo" tamanho="compacto" disabled={aplicando} onClick={() => setApagando([...selecao])}>
            <Trash2 aria-hidden="true" focusable="false" size={14} />
            Apagar selecionadas
          </Button>
          <Button variante="fantasma" tamanho="compacto" className="ml-auto" onClick={() => setSelecao(new Set())}>
            Limpar seleção
          </Button>
        </div>
      )}

      {falha !== null && (
        <Alert variante="perigo" acoes={<Button variante="secundaria" tamanho="compacto" onClick={recarregar}>Tentar de novo</Button>}>
          {falha}
        </Alert>
      )}
      {lista === null && falha === null && <Esqueleto className="h-40 w-full" />}
      {lista !== null &&
        (lista.itens.length === 0 ? (
          <Alert variante="neutro">
            <span data-vazio-radar>{categoria === "todas" ? TEXTO_SEM_PAUTAS : "Nenhuma pauta nesta categoria."}</span>
          </Alert>
        ) : visiveis.length === 0 ? (
          <Alert variante="neutro">
            <span data-vazio-recorte>{busca.trim() !== "" ? "Nenhuma pauta combina com a busca." : "Nenhuma pauta neste recorte."}</span>
          </Alert>
        ) : (
          <ul className="m-0 space-y-3 p-0">
            {visiveis.map((p) => (
              <CartaoDePauta
                imprensa={clienteImprensa}
                key={p.id}
                p={p}
                podeEscrever={podeEscrever}
                cliente={cliente}
                selecionada={selecao.has(p.id)}
                aoSelecionar={(marcar) => alternar(p.id, marcar)}
                aoMudar={recarregar}
                aoLer={() => setLendo(p.id)}
                aoApagar={() => setApagando([p.id])}
              />
            ))}
          </ul>
        ))}

      <LeituraRapida id={lendo} podeEscrever={podeEscrever} cliente={cliente} aoFechar={() => setLendo(null)} aoMudar={recarregar} />

      <Dialog
        aberto={apagando !== null}
        aoFechar={() => setApagando(null)}
        titulo={apagando !== null && apagando.length === 1 ? "Apagar esta pauta?" : `Apagar ${apagando?.length ?? 0} pautas?`}
        rodape={
          <>
            <Button variante="fantasma" onClick={() => setApagando(null)}>
              Cancelar
            </Button>
            <Button variante="perigo" disabled={aplicando} onClick={() => apagando !== null && void aplicar("apagar", apagando)}>
              <Trash2 aria-hidden="true" focusable="false" size={16} />
              Apagar de vez
            </Button>
          </>
        }
      >
        <p className="m-0 text-sm text-texto">
          Isto remove {apagando !== null && apagando.length === 1 ? "a pauta" : "as pautas"} do Radar de forma permanente. Demanda já criada no Flow30 não é afetada.
          Só chefia, deputado e a coordenação da Comunicação podem apagar.
        </p>
      </Dialog>
    </div>
  );
}
