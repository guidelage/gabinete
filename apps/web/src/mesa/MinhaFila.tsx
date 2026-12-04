import { AlignLeft, CalendarClock, ChevronRight, ListChecks, Lock } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { cn } from "../lib/cn";
import type { Area, CardLista, ClienteMesa, Falha } from "./api";
import { SeloSla } from "./SeloSla";
import { DetalheCard } from "./DetalheCard";
import {
  CLASSE_PRAZO,
  CLASSE_PRIORIDADE,
  ROTULO_PRAZO,
  ROTULO_PRIORIDADE,
  ROTULO_STATUS,
  dataCurta,
  estadoDoPrazo,
  mensagemDeErro,
} from "./regras";

interface MinhaFilaProps {
  cliente: ClienteMesa;
  usuarioId: string;
  usuarioNome?: string | undefined;
}

const PILULA = "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums";

/**
 * Os cards abertos em que a pessoa é responsável (GET /mesa/minha-fila), como lista operacional: uma linha por card
 * com título, área, status, prioridade em cor, alerta de prazo e checklist. A linha inteira é um botão que abre o
 * detalhe (o mesmo do quadro).
 */
export function MinhaFila({ cliente, usuarioId, usuarioNome }: MinhaFilaProps) {
  const [itens, setItens] = useState<CardLista[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [areas, setAreas] = useState<Area[]>([]);
  const [aberto, setAberto] = useState<string | null>(null);

  const carregar = useCallback(
    async (continuar: string | null) => {
      setCarregando(true);
      const r = await cliente.minhaFila(continuar);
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
    void carregar(null);
    void cliente.areas().then((r) => {
      if (r.ok) setAreas(r.dados);
    });
  }, [carregar, cliente]);

  const nomeArea = (c: CardLista) => areas.find((a) => a.id === c.area_id)?.nome ?? c.area_codigo;

  return (
    <section aria-labelledby="t-fila" aria-busy={carregando}>
      <p className="etiqueta m-0 text-texto-fraco">Flow30</p>
      <h1 id="t-fila" className="m-0 mb-4 flex items-baseline gap-3 text-2xl font-bold">
        Minha fila
        {itens !== null && (
          <span className="etiqueta rounded-full border border-borda-cartao bg-cartao px-2 py-0.5 tabular-nums text-texto-fraco">
            {itens.length}
            {cursor ? "+" : ""}
            <span className="sr-only"> {itens.length === 1 ? "card" : "cards"}</span>
          </span>
        )}
      </h1>
      {falha && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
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
      {itens !== null && itens.length === 0 && !falha && <Alert>Nenhum card aberto com você como responsável.</Alert>}
      {itens !== null && itens.length > 0 && (
        <ul className="m-0 list-none overflow-hidden rounded-painel border border-borda-cartao bg-cartao p-0 shadow-cartao">
          {itens.map((c) => {
            const prazo = estadoDoPrazo(c);
            const completo = c.checklist_total > 0 && c.checklist_feitos === c.checklist_total;
            return (
              <li key={c.id} className="border-b border-borda last:border-b-0">
                <button
                  type="button"
                  onClick={() => setAberto(c.id)}
                  className="group grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 bg-transparent px-4 py-3 text-left text-texto transicao hover:bg-trilho md:grid-cols-[minmax(0,1fr)_9rem_6.5rem_auto]"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold">{c.titulo}</span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-texto-fraco">
                      <span>{nomeArea(c)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{ROTULO_STATUS[c.status]}</span>
                      {c.confidencialidade === "restrito" && (
                        <span className="inline-flex items-center gap-1">
                          <Lock aria-hidden="true" focusable="false" size={11} />
                          Restrito
                        </span>
                      )}
                      {c.tem_descricao && (
                        <span className="inline-flex items-center" title="Tem descrição">
                          <AlignLeft aria-hidden="true" focusable="false" size={12} />
                          <span className="sr-only">Tem descrição</span>
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="hidden md:block">
                    {prazo !== null ? (
                      <span className={cn(PILULA, CLASSE_PRAZO[prazo])}>
                        <CalendarClock aria-hidden="true" focusable="false" size={12} />
                        {dataCurta(c.prazo_interno)}
                        {ROTULO_PRAZO[prazo] && <span className="sr-only"> ({ROTULO_PRAZO[prazo]})</span>}
                      </span>
                    ) : (
                      <span className="text-xs text-texto-fraco">Sem prazo</span>
                    )}
                  </span>
                  <span className="hidden md:block">
                    {c.checklist_total > 0 && (
                      <span
                        className={cn(
                          PILULA,
                          completo ? "border-sucesso bg-sucesso-suave text-sucesso" : "border-borda-cartao text-texto-fraco",
                        )}
                      >
                        <ListChecks aria-hidden="true" focusable="false" size={12} />
                        {c.checklist_feitos}/{c.checklist_total}
                        <span className="sr-only"> itens do checklist feitos</span>
                      </span>
                    )}
                  </span>
                  <span className="flex items-center gap-2">
                    <SeloSla {...c} />
                    <span className={cn(PILULA, "etiqueta py-0", CLASSE_PRIORIDADE[c.prioridade])}>
                      {ROTULO_PRIORIDADE[c.prioridade]}
                    </span>
                    <ChevronRight
                      aria-hidden="true"
                      focusable="false"
                      size={16}
                      className="text-texto-fraco transicao group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
                    />
                  </span>
                  {/* No celular, prazo e checklist descem para uma segunda linha. */}
                  {(prazo !== null || c.checklist_total > 0) && (
                    <span className="col-span-2 flex flex-wrap gap-1.5 md:hidden">
                      {prazo !== null && (
                        <span className={cn(PILULA, CLASSE_PRAZO[prazo])}>
                          <CalendarClock aria-hidden="true" focusable="false" size={12} />
                          {dataCurta(c.prazo_interno)}
                          {ROTULO_PRAZO[prazo] && <span className="sr-only"> ({ROTULO_PRAZO[prazo]})</span>}
                        </span>
                      )}
                      {c.checklist_total > 0 && (
                        <span className={cn(PILULA, "border-borda-cartao text-texto-fraco")}>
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
      )}
      {cursor && (
        <Button className="mt-4" variante="fantasma" disabled={carregando} onClick={() => void carregar(cursor)}>
          Carregar mais
        </Button>
      )}
      {aberto !== null && (
        <DetalheCard
          cliente={cliente}
          cardId={aberto}
          areas={areas}
          usuarioId={usuarioId}
          usuarioNome={usuarioNome}
          aoFechar={() => setAberto(null)}
          aoMudar={() => void carregar(null)}
        />
      )}
    </section>
  );
}
