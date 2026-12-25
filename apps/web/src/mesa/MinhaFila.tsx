import { ChevronRight, ListChecks, Lock } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { BarraSegmentada } from "../components/ui/barra-segmentada";
import { Button } from "../components/ui/button";
import { Seletor } from "../components/ui/seletor";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Label } from "../components/ui/label";
import { cn } from "../lib/cn";
import { FAIXAS_DE_ATIVIDADE, type Area, type CardLista, type ClienteMesa, type Falha, type FaixaDeAtividade } from "./api";
import { CabecalhoFlow } from "./CabecalhoFlow";
import { DetalheCard } from "./DetalheCard";
import {
  CLASSE_PRIORIDADE,
  PONTO_PRIORIDADE,
  ROTULO_ATIVIDADE,
  ROTULO_PRIORIDADE,
  ROTULO_STATUS,
  mensagemDeErro,
  sinalDePrazo,
} from "./regras";
import { Dica } from "../components/ui/Dica";

interface MinhaFilaProps {
  cliente: ClienteMesa;
  usuarioId: string;
  usuarioNome?: string | undefined;
  usuarioHandle?: string | undefined;
}

/** O limite de domínio da Mesa: no máximo 3 cards em andamento por pessoa (o banco confere; aqui só se mostra). */
const LIMITE_WIP = 3;
const SETE_DIAS_MS = 7 * 24 * 60 * 60 * 1000;

/** Colunas fixas da linha: todas as linhas e todos os grupos caem nos mesmos x (MF-01). */
const COLUNAS_DA_LINHA = "md:grid-cols-[minmax(0,1fr)_7.5rem_4.5rem_5rem_1rem]";

const VAZIO_DA_ATIVIDADE: Record<FaixaDeAtividade, string> = {
  ativos_24h: "Nenhum card com atividade nas últimas 24 horas.",
  ativos_7d: "Nenhum card com atividade nos últimos 7 dias.",
  parado_7d: "Nenhum card parado há mais de 7 dias.",
  parado_14d: "Nenhum card parado há mais de 14 dias.",
  parado_30d: "Nenhum card parado há mais de 30 dias.",
};

/** Um número do Pulso: chip com filete de 3px à esquerda (abaixo de 1280px) ou linha do painel (a partir de 1280px). */
const CHIP =
  "m-0 flex flex-col gap-0.5 rounded-campo border border-l-[3px] border-borda-cartao bg-cartao px-3 py-1.5 text-texto xl:flex-row xl:items-baseline xl:gap-2 xl:border-y-0 xl:border-r-0 xl:bg-transparent xl:px-2.5 xl:py-1";

type IdGrupo = "atrasados" | "atencao" | "com_prazo" | "sem_prazo";

const GRUPOS: readonly { id: IdGrupo; titulo: string; filete: string }[] = [
  { id: "atrasados", titulo: "Atrasados", filete: "border-l-perigo" },
  { id: "atencao", titulo: "Atenção", filete: "border-l-destaque" },
  { id: "com_prazo", titulo: "Com prazo", filete: "border-l-borda-campo" },
  { id: "sem_prazo", titulo: "Sem prazo", filete: "border-l-borda-campo" },
];

/** Em qual grupo o card cai: prazo e SLA fundidos (a mesma régua do cartão do quadro). */
function grupoDe(c: CardLista): IdGrupo {
  const sinal = sinalDePrazo(c);
  if (sinal?.nivel === "perigo") return "atrasados";
  if (sinal?.nivel === "atencao") return "atencao";
  return c.prazo_interno || c.prazo_externo ? "com_prazo" : "sem_prazo";
}

/**
 * Os cards abertos em que a pessoa é responsável (GET /mesa/minha-fila): transversal às áreas, então o H1 é sempre
 * "Minha fila" e a faixa de KPIs da área não existe aqui; o painel Pulso faz esse papel com o que está carregado.
 * Lista em grupos (Atrasados, Atenção, Com prazo, Sem prazo) com colunas fixas; o filtro "Atividade" vai ao servidor.
 */
export function MinhaFila({ cliente, usuarioId, usuarioNome, usuarioHandle }: MinhaFilaProps) {
  const idAtividade = useId();
  const [itens, setItens] = useState<CardLista[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [areas, setAreas] = useState<Area[]>([]);
  const [aberto, setAberto] = useState<string | null>(null);
  const [atividade, setAtividade] = useState<FaixaDeAtividade | null>(null);
  /** A outra fila: os cards em revisão que aguardam a pessoa (revisora definida ou coordenação da área). */
  const [paraRevisar, setParaRevisar] = useState(false);
  const pedido = useRef(0); // só a última resposta vale (trocar o filtro com um pedido no ar)

  const carregar = useCallback(
    async (continuar: string | null, faixa: FaixaDeAtividade | null, revisao: boolean) => {
      const meu = ++pedido.current;
      setCarregando(true);
      const r = await cliente.minhaFila(continuar, faixa, revisao);
      if (meu !== pedido.current) return;
      setCarregando(false);
      if (!r.ok) {
        setFalha(r);
        return;
      }
      setFalha(null);
      setItens((atual) => (continuar && atual ? [...atual, ...r.dados.itens] : r.dados.itens));
      setCursor(r.dados.proximo_cursor);
    },
    [cliente],
  );

  useEffect(() => {
    void carregar(null, atividade, paraRevisar);
  }, [carregar, atividade, paraRevisar]);

  useEffect(() => {
    void cliente.areas().then((r) => {
      if (r.ok) setAreas(r.dados);
    });
  }, [cliente]);

  function mudarAtividade(nova: FaixaDeAtividade | null) {
    if (nova === atividade) return;
    setItens(null); // zera a lista e o cursor: o filtro recarrega do começo
    setCursor(null);
    setAtividade(nova);
  }

  function mudarFila(revisao: boolean) {
    if (revisao === paraRevisar) return;
    setItens(null);
    setCursor(null);
    setParaRevisar(revisao);
  }

  const nomeArea = (c: CardLista) => areas.find((a) => a.id === c.area_id)?.nome ?? c.area_codigo;

  const lista = itens ?? [];
  const porGrupo = new Map<IdGrupo, CardLista[]>(GRUPOS.map((g) => [g.id, []]));
  for (const c of lista) porGrupo.get(grupoDe(c))?.push(c);
  const agora = Date.now();
  const atrasados = porGrupo.get("atrasados")?.length ?? 0;
  const atencao = porGrupo.get("atencao")?.length ?? 0;
  const emAndamento = lista.filter((c) => c.status === "em_andamento" && !(c.convidado && c.responsavel_id !== usuarioId)).length;
  const parados = lista.filter((c) => agora - new Date(c.ultima_atividade_em).getTime() > SETE_DIAS_MS).length;
  const paradosLigado = atividade === "parado_7d";

  return (
    <section aria-labelledby="t-fila" aria-busy={carregando}>
      <CabecalhoFlow
        id="t-fila"
        visao="fila"
        titulo={
          <>
            Minha fila
            {itens !== null && (
              <span className="etiqueta ml-3 rounded-campo border border-borda-cartao bg-cartao px-2 py-0.5 align-middle tabular-nums text-texto-fraco">
                {itens.length}
                {cursor ? "+" : ""}
                <span className="sr-only"> {itens.length === 1 ? "card" : "cards"}</span>
              </span>
            )}
          </>
        }
        acoes={
          <div className="ml-auto flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
            <div role="group" aria-label="Qual fila" className="flex gap-1">
              {[
                { revisao: false, rotulo: "Meus cards" },
                { revisao: true, rotulo: "Para revisar" },
              ].map((o) => (
                <Button
                  key={o.rotulo}
                  variante={paraRevisar === o.revisao ? "secundaria" : "fantasma"}
                  tamanho="compacto"
                  aria-pressed={paraRevisar === o.revisao}
                  className={cn(paraRevisar === o.revisao && "bg-selecao")}
                  onClick={() => mudarFila(o.revisao)}
                >
                  {o.rotulo}
                </Button>
              ))}
            </div>
            <Label htmlFor={idAtividade} className="m-0 text-sm text-texto-fraco">
              Atividade
            </Label>
            <Seletor
              id={idAtividade}
              value={atividade ?? ""}
              aoMudar={(escolha) => mudarAtividade(escolha === "" ? null : (escolha as FaixaDeAtividade))}
              className="h-9 min-w-0 flex-1 text-sm sm:w-auto sm:min-w-44 sm:flex-none"
            >
              <option value="">Qualquer</option>
              {FAIXAS_DE_ATIVIDADE.map((f) => (
                <option key={f} value={f}>
                  {ROTULO_ATIVIDADE[f]}
                </option>
              ))}
            </Seletor>
          </div>
        }
      />
      {falha && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}

      <div className="flex flex-col gap-3 xl:flex-row xl:items-start xl:gap-4">
        {/* Pulso: chips acima da lista em tela estreita; painel de 17rem à direita a partir de 1280px. Só dado real. */}
        {itens !== null && itens.length > 0 && !paraRevisar && (
          <aside
            aria-label="Pulso da fila"
            className="flex flex-wrap gap-2 xl:order-2 xl:w-[17rem] xl:shrink-0 xl:flex-col xl:rounded-painel xl:border xl:border-borda-cartao xl:bg-cartao xl:p-3"
          >
            <p className="etiqueta m-0 hidden text-texto-fraco xl:block">Pulso</p>
            <p className={cn(CHIP, "border-l-perigo")}>
              <span className="font-display text-lg leading-none font-bold tabular-nums">{atrasados}</span>
              <span className="text-xs text-texto-fraco">Atrasados</span>
            </p>
            <p className={cn(CHIP, "border-l-destaque")}>
              <span className="font-display text-lg leading-none font-bold tabular-nums">{atencao}</span>
              <span className="text-xs text-texto-fraco">Atenção</span>
            </p>
            <p className={cn(CHIP, "border-l-borda-campo")}>
              <span className="font-display text-lg leading-none font-bold tabular-nums">
                {emAndamento}/{LIMITE_WIP}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-texto-fraco">
                <span>Em andamento</span>
                <progress
                  aria-hidden="true"
                  max={LIMITE_WIP}
                  value={Math.min(emAndamento, LIMITE_WIP)}
                  className="sr-only"
                />
                <BarraSegmentada
                  valor={Math.min(emAndamento, LIMITE_WIP)}
                  max={LIMITE_WIP}
                  segmentos={LIMITE_WIP}
                  tom={emAndamento >= LIMITE_WIP ? "atencao" : "estagio"}
                  compacta
                  className="w-16"
                />
              </span>
            </p>
            <button
              type="button"
              aria-pressed={paradosLigado}
              onClick={() => mudarAtividade(paradosLigado ? null : "parado_7d")}
              className={cn(CHIP, "cursor-pointer border-l-borda-campo text-left transicao hover:border-texto-fraco hover:shadow-cartao active:scale-[0.985]", paradosLigado && "bg-selecao")}
            >
              <span className="font-display text-lg leading-none font-bold tabular-nums">{parados}</span>
              <span className="text-xs text-texto-fraco">Parados há mais de 7 dias</span>
            </button>
            {cursor && (
              <p className="m-0 w-full text-xs text-texto-fraco">
                {itens.length} carregados, há mais: os números contam só o que já chegou.
              </p>
            )}
          </aside>
        )}

        <div className="min-w-0 flex-1">
          {itens === null && !falha && (
            <Carregando className="overflow-hidden rounded-painel border border-borda-cartao bg-cartao">
              {Array.from({ length: 5 }, (_, i) => (
                <div key={i} className="flex items-center gap-4 border-b border-borda px-4 py-3 last:border-b-0">
                  <div className="flex-1">
                    <Esqueleto className="mb-2 h-4 w-2/3" />
                    <Esqueleto className="h-3 w-1/3" />
                  </div>
                  <Esqueleto className="h-5 w-16" />
                </div>
              ))}
            </Carregando>
          )}
          {itens !== null && itens.length === 0 && !falha && (
            <Alert>
              {atividade
                ? VAZIO_DA_ATIVIDADE[atividade]
                : paraRevisar
                  ? "Nada aguardando a sua revisão."
                  : "Nenhum card aberto com você como responsável."}
              {atividade && (
                <>
                  {" "}
                  <Button variante="fantasma" tamanho="compacto" onClick={() => mudarAtividade(null)}>
                    Limpar filtro
                  </Button>
                </>
              )}
            </Alert>
          )}
          {GRUPOS.map((g) => {
            const doGrupo = porGrupo.get(g.id) ?? [];
            if (doGrupo.length === 0) return null;
            return (
              <section key={g.id} aria-labelledby={`fila-${g.id}`} className="mb-4 last:mb-0">
                <h2
                  id={`fila-${g.id}`}
                  className={cn("etiqueta m-0 mb-1.5 flex items-center gap-2 border-l-[3px] pl-2 text-texto-fraco", g.filete)}
                >
                  {g.titulo}
                  <span className="tabular-nums">{doGrupo.length}</span>
                </h2>
                <ul className="m-0 list-none overflow-hidden rounded-painel border border-borda-cartao bg-cartao p-0 shadow-cartao">
                  {doGrupo.map((c) => {
                    const sinal = sinalDePrazo(c);
                    const completo = c.checklist_total > 0 && c.checklist_feitos === c.checklist_total;
                    return (
                      <li key={c.id} className="border-b border-borda last:border-b-0">
                        <button
                          type="button"
                          onClick={() => setAberto(c.id)}
                          className={cn(
                            "group grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 bg-transparent px-4 py-2.5 text-left text-texto transicao hover:bg-selecao",
                            COLUNAS_DA_LINHA,
                          )}
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-semibold">
                              {c.confidencialidade === "restrito" && (
                                <Dica content="Restrito">
                                  <span className="mr-1 inline-flex align-[-1px] text-texto-fraco">
                                    <Lock aria-hidden="true" focusable="false" size={12} />
                                    <span className="sr-only">Restrito. </span>
                                  </span>
                                </Dica>
                              )}
                              {c.titulo}
                            </span>
                            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-texto-fraco">
                              {c.convidado ? (
                                <span
                                  data-convidado-area
                                  className="inline-flex items-center gap-1 rounded-campo border border-borda-cartao bg-trilho px-1.5 py-0 font-medium text-texto-fraco"
                                >
                                  Convidado · {nomeArea(c)}
                                </span>
                              ) : (
                                <span>{nomeArea(c)}</span>
                              )}
                              <span aria-hidden="true">·</span>
                              <span>{ROTULO_STATUS[c.status]}</span>
                              {paraRevisar && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>{c.responsavel_nome ? `Responsável: ${c.responsavel_nome}` : "Sem responsável"}</span>
                                </>
                              )}
                              {c.tem_descricao && <span className="sr-only">Tem descrição</span>}
                            </span>
                          </span>
                          {/* Prazo: a data, colorida só se atrasada ou em atenção. Vazio é vazio. */}
                          <span className="hidden text-sm tabular-nums md:block">
                            {sinal === null ? (
                              <span className="sr-only">Sem prazo</span>
                            ) : (
                              <Dica content={sinal.frase}>
                                <span
                                  className={cn(
                                    sinal.nivel === "perigo" && "rounded-campo border border-perigo bg-perigo-suave px-1.5 font-medium text-perigo",
                                    sinal.nivel === "atencao" && "rounded-campo border border-destaque px-1.5 font-medium text-texto",
                                    sinal.nivel === null && "text-texto-fraco",
                                  )}
                                >
                                  <span aria-hidden="true">{sinal.texto}</span>
                                  <span className="sr-only">{sinal.frase}</span>
                                </span>
                              </Dica>
                            )}
                          </span>
                          <span className="hidden text-xs md:block">
                            {c.checklist_total > 0 && (
                              <span className={cn("inline-flex items-center gap-1 tabular-nums", completo ? "text-sucesso" : "text-texto-fraco")}>
                                <ListChecks aria-hidden="true" focusable="false" size={12} />
                                {c.checklist_feitos}/{c.checklist_total}
                                <span className="sr-only"> itens do checklist feitos</span>
                              </span>
                            )}
                          </span>
                          <span className="text-xs">
                            <span className={cn("etiqueta inline-flex items-center gap-1.5 rounded-pilula border px-2.5 py-0.5 font-medium", CLASSE_PRIORIDADE[c.prioridade])}>
                              <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", PONTO_PRIORIDADE[c.prioridade])} />
                              {ROTULO_PRIORIDADE[c.prioridade]}
                            </span>
                          </span>
                          <ChevronRight
                            aria-hidden="true"
                            focusable="false"
                            size={16}
                            className="hidden text-texto-fraco transicao group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0 md:block"
                          />
                          {/* No celular, prazo e checklist descem para uma segunda linha. */}
                          {(sinal !== null || c.checklist_total > 0) && (
                            <span className="col-span-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-texto-fraco md:hidden">
                              {sinal !== null && (
                                <span className={cn("tabular-nums", sinal.nivel === "perigo" && "font-medium text-perigo")}>
                                  <span aria-hidden="true">{sinal.texto}</span>
                                  <span className="sr-only">{sinal.frase}</span>
                                </span>
                              )}
                              {c.checklist_total > 0 && (
                                <span className="inline-flex items-center gap-1 tabular-nums">
                                  <ListChecks aria-hidden="true" focusable="false" size={12} />
                                  {c.checklist_feitos}/{c.checklist_total}
                                  <span className="sr-only"> itens do checklist feitos</span>
                                </span>
                              )}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
          {cursor && (
            <Button className="mt-2" variante="fantasma" disabled={carregando} onClick={() => void carregar(cursor, atividade, paraRevisar)}>
              Carregar mais
            </Button>
          )}
        </div>
      </div>
      {aberto !== null && (
        <DetalheCard
          cliente={cliente}
          cardId={aberto}
          areas={areas}
          usuarioId={usuarioId}
          usuarioNome={usuarioNome}
          usuarioHandle={usuarioHandle}
          aoFechar={() => setAberto(null)}
          aoMudar={() => void carregar(null, atividade, paraRevisar)}
        />
      )}
    </section>
  );
}
