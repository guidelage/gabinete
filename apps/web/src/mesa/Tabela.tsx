import { ListChecks, Lock } from "lucide-react";
import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { useRegistrarComandos, type Comando } from "../components/ui/comandos";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Interruptor } from "../components/ui/interruptor";
import { cn } from "../lib/cn";
import { STATUS, type CardLista, type ClienteMesa, type Falha, type FiltrosQuadro, type Status } from "./api";
import {
  CLASSE_PRIORIDADE,
  PONTO_DO_STATUS,
  ROTULO_PRIORIDADE,
  ROTULO_STATUS,
  dataCurta,
  dataHora,
  prazoRelativo,
  sinalDePrazo,
  tempoRelativo,
} from "./regras";
import { RotulosDeArea } from "./rotulo-area";

export const POR_PAGINA_TABELA = 50;
/** Sem os encerrados: a tabela abre no trabalho em curso. */
export const STATUS_ABERTOS: readonly Status[] = STATUS.filter((s) => s !== "concluido" && s !== "cancelado");
/** Etiquetas sob o título: só os nomes, em cinza, até 3 e "+N" (a cor delas mora no detalhe e no cartão). */
const ETIQUETAS_VISIVEIS = 3;
const CABECALHO = "etiqueta sticky top-0 z-10 border-b border-borda-cartao bg-trilho px-3 py-2 text-left font-semibold text-texto-fraco";
const CELULA = "border-b border-borda px-3 py-2 align-top";

interface TabelaProps {
  cliente: ClienteMesa;
  areaId: string;
  filtros: FiltrosQuadro;
  aoAbrir: (id: string) => void;
  /** Muda quando algo foi salvo (detalhe, novo card): a tabela pede a primeira página de novo. */
  recarga: number;
}

/**
 * Visão em tabela da área (alternador "Quadro | Tabela"). Usa GET /mesa/cards com os MESMOS filtros do quadro, sob a
 * RLS, na ordem do servidor (mais novos primeiro; sem ordenação por coluna nesta versão) e "Carregar mais" pelo cursor.
 * Título fluido em até 2 linhas com as etiquetas em cinza logo abaixo; célula vazia é vazia (só o leitor de tela ouve
 * "Sem prazo"); prazo e atividade em palavras, com a data exata no title; cabeçalho preso ao rolar. Encerrados ficam
 * fora até ligar o interruptor. A linha inteira abre o detalhe; para o teclado, o título é um botão. Só o contêiner rola.
 */
export function Tabela({ cliente, areaId, filtros, aoAbrir, recarga }: TabelaProps) {
  const id = useId();
  const [itens, setItens] = useState<CardLista[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [encerrados, setEncerrados] = useState(false);
  const rotulosDeArea = useContext(RotulosDeArea); // só no modo "Todas as áreas"

  const status = encerrados ? STATUS : STATUS_ABERTOS;

  // Paleta (Ctrl+K): abrir qualquer card que a tabela já carregou. `aoAbrir` muda a cada desenho de quem monta a tela:
  // fica num ref para a lista só refazer quando os cards mudam (senão registraria de novo a cada desenho).
  const abrirRef = useRef(aoAbrir);
  abrirRef.current = aoAbrir;
  const comandos = useMemo<Comando[]>(
    () =>
      itens.map((c) => ({
        id: `card-${c.id}`,
        rotulo: c.titulo,
        grupo: "Cards",
        palavras: ROTULO_STATUS[c.status],
        executar: () => abrirRef.current(c.id),
      })),
    [itens],
  );
  useRegistrarComandos("tabela", comandos);

  useEffect(() => {
    let vivo = true;
    setCarregando(true);
    setFalha(null);
    const lista = encerrados ? STATUS : STATUS_ABERTOS;
    void cliente.cards({ areaId, status: lista, limite: POR_PAGINA_TABELA, cursor: null, filtros }).then((r) => {
      if (!vivo) return;
      setCarregando(false);
      if (!r.ok) {
        setFalha(r);
        setItens([]);
        setCursor(null);
        return;
      }
      setItens(r.dados.itens);
      setCursor(r.dados.proximo_cursor);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, areaId, filtros, encerrados, recarga]); // recarga: algo foi salvo, relê a primeira página

  async function carregarMais() {
    if (!cursor) return;
    setCarregando(true);
    const r = await cliente.cards({ areaId, status, limite: POR_PAGINA_TABELA, cursor, filtros });
    setCarregando(false);
    if (!r.ok) {
      setFalha(r);
      return;
    }
    setItens((atual) => [...atual, ...r.dados.itens]);
    setCursor(r.dados.proximo_cursor);
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {/* Barra de ações: um contador só, à esquerda; o interruptor à direita. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 text-sm text-texto-fraco tabular-nums" aria-live="polite">
          {carregando && itens.length === 0
            ? "Carregando…"
            : `${itens.length} ${itens.length === 1 ? "card" : "cards"}${cursor ? " carregados (há mais)" : ""}`}
        </p>
        <Interruptor checked={encerrados} onChange={(e) => setEncerrados(e.target.checked)}>
          Mostrar encerrados
        </Interruptor>
      </div>

      {falha && <Alert variante="perigo">Não foi possível carregar a tabela. Tente de novo.</Alert>}

      {/* Só este contêiner rola (na horizontal em tela estreita; na vertical, com o cabeçalho preso), nunca a página. */}
      <div className="relative max-h-[calc(100dvh-15rem)] min-h-40 min-w-0 overflow-x-auto overflow-y-auto rounded-painel border border-borda-cartao bg-cartao">
        <table aria-describedby={`${id}-desc`} className="w-full min-w-[56rem] border-separate border-spacing-0 text-left text-sm">
          <caption id={`${id}-desc`} className="sr-only">
            {rotulosDeArea ? "Cards de todas as áreas" : "Cards da área"} em tabela, dos mais novos para os mais antigos. Ative a linha ou o título para abrir o card.
          </caption>
          <thead>
            <tr>
              <th scope="col" className={cn(CABECALHO, "min-w-[22rem]")}>
                Título
              </th>
              {rotulosDeArea && (
                <th scope="col" className={CABECALHO}>
                  Área
                </th>
              )}
              <th scope="col" className={CABECALHO}>
                Status
              </th>
              <th scope="col" className={CABECALHO}>
                Prioridade
              </th>
              <th scope="col" className={CABECALHO}>
                Responsável
              </th>
              <th scope="col" className={CABECALHO}>
                Prazo
              </th>
              <th scope="col" className={CABECALHO}>
                Checklist
              </th>
              <th scope="col" className={CABECALHO}>
                Atividade
              </th>
            </tr>
          </thead>
          <tbody>
            {itens.map((c) => {
              const nome = c.responsavel_id === null ? null : (c.responsavel_nome ?? "Responsável definido");
              const sobra = c.etiquetas.length - ETIQUETAS_VISIVEIS;
              const encerrado = c.status === "concluido" || c.status === "cancelado";
              const sinal = sinalDePrazo(c);
              const relativo = encerrado ? "" : prazoRelativo(c.prazo_interno);
              const forte = c.prioridade === "urgente" || c.prioridade === "alta";
              const completo = c.checklist_total > 0 && c.checklist_feitos === c.checklist_total;
              return (
                <tr
                  key={c.id}
                  onClick={() => aoAbrir(c.id)}
                  className="cursor-pointer transicao hover:bg-selecao [&:last-child>td]:border-b-0"
                >
                  <td className={cn(CELULA, "min-w-[22rem] max-w-[34rem]")}>
                    <button
                      type="button"
                      className="line-clamp-2 cursor-pointer border-0 bg-transparent p-0 text-left font-semibold text-texto hover:underline"
                    >
                      {c.confidencialidade === "restrito" && (
                        <span className="mr-1 inline-flex align-[-1px] text-texto-fraco" title="Restrito">
                          <Lock aria-hidden="true" focusable="false" size={12} />
                          <span className="sr-only">Restrito. </span>
                        </span>
                      )}
                      {c.titulo}
                    </button>
                    {c.etiquetas.length > 0 && (
                      <p className="m-0 mt-0.5 truncate text-xs text-texto-fraco" title={c.etiquetas.map((e) => e.nome).join(", ")}>
                        <span className="sr-only">Etiquetas: </span>
                        {c.etiquetas
                          .slice(0, ETIQUETAS_VISIVEIS)
                          .map((e) => e.nome)
                          .join(" · ")}
                        {sobra > 0 && (
                          <span className="tabular-nums">
                            {" "}
                            +{sobra}
                            <span className="sr-only"> {sobra === 1 ? "etiqueta" : "etiquetas"}</span>
                          </span>
                        )}
                      </p>
                    )}
                  </td>
                  {rotulosDeArea && (
                    <td className={cn(CELULA, "whitespace-nowrap text-texto-fraco")} data-area-do-card="">
                      {rotulosDeArea.get(c.area_id) ?? "Outra área"}
                    </td>
                  )}
                  <td className={cn(CELULA, "whitespace-nowrap")}>
                    <span className="inline-flex items-center gap-2">
                      <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", PONTO_DO_STATUS[c.status])} />
                      {ROTULO_STATUS[c.status]}
                    </span>
                  </td>
                  <td className={cn(CELULA, "whitespace-nowrap")}>
                    {forte ? (
                      <span className={cn("etiqueta inline-flex rounded-campo border px-2 text-xs font-medium", CLASSE_PRIORIDADE[c.prioridade])}>
                        {ROTULO_PRIORIDADE[c.prioridade]}
                      </span>
                    ) : (
                      <span className="text-texto-fraco">{ROTULO_PRIORIDADE[c.prioridade]}</span>
                    )}
                  </td>
                  <td className={CELULA}>
                    <span className="flex items-center gap-1.5">
                      <Avatar
                        nome={nome}
                        usuarioId={c.responsavel_id}
                        versao={c.responsavel_avatar_versao}
                        decorativo={nome !== null}
                      />
                      <span className={cn("truncate", nome === null && "text-texto-fraco")}>
                        {nome ?? "Sem responsável"}
                      </span>
                    </span>
                  </td>
                  <td className={cn(CELULA, "whitespace-nowrap tabular-nums")}>
                    {/* Célula vazia é vazia: sem prazo nem SLA só o leitor de tela ouve. */}
                    {sinal === null ? (
                      <span className="sr-only">Sem prazo</span>
                    ) : (
                      <span title={sinal.frase} className="inline-flex items-baseline gap-1.5">
                        <span
                          className={cn(
                            sinal.nivel === "perigo" && "rounded-campo border border-perigo bg-perigo-suave px-1.5 font-medium text-perigo",
                            sinal.nivel === "atencao" && "rounded-campo border border-destaque px-1.5 font-medium text-texto",
                          )}
                        >
                          <span aria-hidden="true">{c.prazo_interno ? dataCurta(c.prazo_interno) : sinal.texto}</span>
                        </span>
                        {relativo && (
                          <span aria-hidden="true" className="text-xs text-texto-fraco">
                            {relativo}
                          </span>
                        )}
                        <span className="sr-only">{sinal.frase}</span>
                      </span>
                    )}
                  </td>
                  <td className={cn(CELULA, "whitespace-nowrap")}>
                    {c.checklist_total > 0 ? (
                      <span className={cn("inline-flex items-center gap-1 tabular-nums", completo ? "text-sucesso" : "text-texto-fraco")}>
                        <ListChecks aria-hidden="true" focusable="false" size={12} />
                        {c.checklist_feitos}/{c.checklist_total}
                        <span className="sr-only"> itens do checklist feitos</span>
                      </span>
                    ) : (
                      <span className="sr-only">Sem checklist</span>
                    )}
                  </td>
                  <td className={cn(CELULA, "whitespace-nowrap text-texto-fraco tabular-nums")}>
                    <time dateTime={c.ultima_atividade_em} title={dataHora(c.ultima_atividade_em)}>
                      {tempoRelativo(c.ultima_atividade_em)}
                    </time>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {carregando && itens.length === 0 && !falha && (
          <Carregando className="flex flex-col gap-2 p-3">
            {Array.from({ length: 6 }, (_, i) => (
              <Esqueleto key={i} className="h-8 w-full" />
            ))}
          </Carregando>
        )}
        {!carregando && itens.length === 0 && !falha && (
          <p className="m-0 px-3 py-6 text-center text-sm text-texto-fraco">Nenhum card com estes filtros.</p>
        )}
      </div>

      {cursor && (
        <Button variante="secundaria" tamanho="compacto" className="self-center" disabled={carregando} onClick={() => void carregarMais()}>
          Carregar mais
        </Button>
      )}
    </div>
  );
}
