import { CalendarClock, ListChecks, Lock } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { useRegistrarComandos, type Comando } from "../components/ui/comandos";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { cn } from "../lib/cn";
import { STATUS, type CardLista, type ClienteMesa, type Falha, type FiltrosQuadro, type Status } from "./api";
import { EtiquetaPilula } from "./EtiquetaPilula";
import {
  CLASSE_PRIORIDADE,
  CLASSE_SITUACAO_PRAZO,
  ROTULO_ESFORCO,
  ROTULO_PRIORIDADE,
  ROTULO_SITUACAO_PRAZO,
  ROTULO_STATUS,
  dataCurta,
  dataHora,
} from "./regras";

export const POR_PAGINA_TABELA = 50;
/** Sem os encerrados: a tabela abre no trabalho em curso. */
export const STATUS_ABERTOS: readonly Status[] = STATUS.filter((s) => s !== "concluido" && s !== "cancelado");
const ETIQUETAS_VISIVEIS = 3;

const PILULA = "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums";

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
 * Encerrados ficam fora até a pessoa marcar "Mostrar encerrados". A linha inteira abre o detalhe; para o teclado, o
 * título é um botão. Em tela estreita só o contêiner da tabela rola na horizontal, nunca a página.
 */
export function Tabela({ cliente, areaId, filtros, aoAbrir, recarga }: TabelaProps) {
  const id = useId();
  const [itens, setItens] = useState<CardLista[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [encerrados, setEncerrados] = useState(false);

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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={encerrados}
            onChange={(e) => setEncerrados(e.target.checked)}
            className="caixa-marca cursor-pointer"
          />
          Mostrar encerrados
        </label>
        <p className="m-0 text-xs text-texto-fraco tabular-nums" aria-live="polite">
          {carregando && itens.length === 0
            ? "Carregando…"
            : `${itens.length} ${itens.length === 1 ? "card" : "cards"}${cursor ? " carregados (há mais)" : ""}`}
        </p>
      </div>

      {falha && <Alert variante="perigo">Não foi possível carregar a tabela. Tente de novo.</Alert>}

      {/* Só este contêiner rola na horizontal, e só em tela estreita. */}
      <div className="relative min-w-0 overflow-x-auto rounded-painel border border-borda-cartao bg-cartao">
        <table aria-describedby={`${id}-desc`} className="w-full min-w-[64rem] border-collapse text-left text-sm">
          <caption id={`${id}-desc`} className="sr-only">
            Cards da área em tabela, dos mais novos para os mais antigos. Ative a linha ou o título para abrir o card.
          </caption>
          <thead>
            <tr className="border-b border-borda-cartao bg-trilho text-texto-fraco">
              <th scope="col" className="etiqueta px-3 py-2 font-semibold">
                Título
              </th>
              <th scope="col" className="etiqueta px-3 py-2 font-semibold">
                Status
              </th>
              <th scope="col" className="etiqueta px-3 py-2 font-semibold">
                Prioridade
              </th>
              <th scope="col" className="etiqueta px-3 py-2 font-semibold">
                Responsável
              </th>
              <th scope="col" className="etiqueta px-3 py-2 font-semibold">
                Prazo e SLA
              </th>
              <th scope="col" className="etiqueta px-3 py-2 font-semibold">
                Etiquetas
              </th>
              <th scope="col" className="etiqueta px-3 py-2 font-semibold">
                Checklist
              </th>
              <th scope="col" className="etiqueta px-3 py-2 font-semibold">
                Última atividade
              </th>
              <th scope="col" className="etiqueta hidden px-3 py-2 font-semibold xl:table-cell">
                Esforço
              </th>
            </tr>
          </thead>
          <tbody>
            {itens.map((c) => {
              const nome = c.responsavel_id === null ? null : (c.responsavel_nome ?? "Responsável definido");
              const sobra = c.etiquetas.length - ETIQUETAS_VISIVEIS;
              return (
                <tr
                  key={c.id}
                  onClick={() => aoAbrir(c.id)}
                  className="cursor-pointer border-b border-borda align-top transicao last:border-b-0 hover:bg-trilho"
                >
                  <td className="max-w-80 px-3 py-2">
                    <button
                      type="button"
                      className="cursor-pointer border-0 bg-transparent p-0 text-left font-semibold text-texto hover:underline"
                    >
                      {c.titulo}
                    </button>
                    {c.confidencialidade === "restrito" && (
                      <span className="ml-1.5 inline-flex items-center text-texto-fraco" title="Restrito">
                        <Lock aria-hidden="true" focusable="false" size={12} />
                        <span className="sr-only">Restrito</span>
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{ROTULO_STATUS[c.status]}</td>
                  <td className="px-3 py-2">
                    <span className={cn(PILULA, "etiqueta py-0", CLASSE_PRIORIDADE[c.prioridade])}>
                      {ROTULO_PRIORIDADE[c.prioridade]}
                    </span>
                  </td>
                  <td className="px-3 py-2">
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
                  <td className="px-3 py-2">
                    <span className="flex flex-wrap items-center gap-1.5">
                      {c.prazo_interno && (
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <CalendarClock aria-hidden="true" focusable="false" size={12} className="text-texto-fraco" />
                          {dataCurta(c.prazo_interno)}
                        </span>
                      )}
                      {c.situacao_prazo && c.situacao_prazo !== "em_dia" && (
                        <span className={cn(PILULA, CLASSE_SITUACAO_PRAZO[c.situacao_prazo])}>
                          {ROTULO_SITUACAO_PRAZO[c.situacao_prazo]}
                        </span>
                      )}
                      {c.situacao_prazo === "em_dia" && !c.prazo_interno && (
                        <span className="text-xs text-texto-fraco">Em dia</span>
                      )}
                      {c.situacao_prazo === null && <span className="text-xs text-texto-fraco">Encerrado</span>}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex max-w-56 flex-wrap gap-1">
                      {c.etiquetas.slice(0, ETIQUETAS_VISIVEIS).map((e) => (
                        <EtiquetaPilula key={e.id} etiqueta={e} compacta />
                      ))}
                      {sobra > 0 && (
                        <span className="text-xs text-texto-fraco tabular-nums" title={c.etiquetas.map((e) => e.nome).join(", ")}>
                          +{sobra}
                          <span className="sr-only"> {sobra === 1 ? "etiqueta" : "etiquetas"}</span>
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {c.checklist_total > 0 ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 tabular-nums",
                          c.checklist_feitos === c.checklist_total ? "text-sucesso" : "text-texto-fraco",
                        )}
                      >
                        <ListChecks aria-hidden="true" focusable="false" size={12} />
                        {c.checklist_feitos}/{c.checklist_total}
                        <span className="sr-only"> itens do checklist feitos</span>
                      </span>
                    ) : (
                      <span className="text-texto-fraco">—</span>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-texto-fraco tabular-nums">
                    {dataHora(c.ultima_atividade_em)}
                  </td>
                  <td className="hidden px-3 py-2 whitespace-nowrap text-texto-fraco xl:table-cell">
                    {ROTULO_ESFORCO[c.tamanho]}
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
