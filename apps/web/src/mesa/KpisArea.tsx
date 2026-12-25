import { useEffect, useState } from "react";

import { Esqueleto } from "../components/ui/esqueleto";
import { cn } from "../lib/cn";
import type { ClienteMesa, FiltrosQuadro } from "./api";
import { Dica } from "../components/ui/Dica";

export type KpiId = "aberto" | "atrasados" | "atencao" | "sem_responsavel";

interface Definicao {
  id: KpiId;
  rotulo: string;
  /** O filtro que o KPI conta: a área toda, sem a busca e sem os outros filtros (o KPI ativo não zera a si mesmo). */
  filtro: FiltrosQuadro;
  /** Filete de 3px no topo. */
  filete: string;
  /** Texto para o leitor de tela: o que o número conta. */
  dica: string;
}

export const KPIS: readonly Definicao[] = [
  { id: "aberto", rotulo: "Em aberto", filtro: {}, filete: "border-t-texto", dica: "cards que não estão concluídos nem cancelados" },
  { id: "atrasados", rotulo: "Atrasados", filtro: { prazos: ["atrasado"] }, filete: "border-t-perigo", dica: "cards com prazo atrasado" },
  { id: "atencao", rotulo: "Atenção", filtro: { prazos: ["atencao"] }, filete: "border-t-destaque", dica: "cards que vencem em até 2 dias ou em atenção" },
  { id: "sem_responsavel", rotulo: "Sem responsável", filtro: { responsavel: "sem_responsavel" }, filete: "border-t-borda-campo", dica: "cards abertos sem responsável" },
] as const;

type Valor = { ok: true; n: number } | { ok: false };
type Valores = Partial<Record<KpiId, Valor>>;

interface KpisAreaProps {
  cliente: ClienteMesa;
  areaId: string;
  /** Muda quando algo foi criado, editado ou movido: os números são pedidos de novo. */
  recarga: number;
  /** A tela já pediu e recebeu o que desenha as colunas: só então os KPIs saem (nunca bloqueiam o primeiro desenho). */
  liberado: boolean;
  /** Quais KPIs estão ligados (o filtro correspondente está no painel). */
  ligados: ReadonlySet<KpiId>;
  aoAlternar: (id: KpiId) => void;
}

const FALHA = "Não foi possível carregar este número";

/**
 * Faixa de 4 KPIs da área (S2 do #40): botões `aria-pressed` que ligam e desligam o filtro correspondente do painel. Os
 * números vêm de `cliente.resumo(area, filtro)` em paralelo, DEPOIS do pedido que desenha as colunas (este efeito é
 * declarado depois e nada espera por ele). Cada troca de área ou recarga cancela os pedidos anteriores
 * (AbortController) e descarta o que chegar atrasado: a resposta de uma área antiga nunca sobrescreve a nova. Um KPI
 * que falha mostra "—" e não derruba as colunas.
 */
export function KpisArea({ cliente, areaId, recarga, liberado, ligados, aoAlternar }: KpisAreaProps) {
  const [estado, setEstado] = useState<{ areaId: string; valores: Valores }>({ areaId, valores: {} });
  // Ajuste durante o desenho: área nova começa do zero (esqueleto), sem mostrar o número da área anterior.
  if (estado.areaId !== areaId) setEstado({ areaId, valores: {} });
  const valores = estado.areaId === areaId ? estado.valores : {};

  useEffect(() => {
    if (!areaId || !liberado) return;
    const controle = new AbortController();
    let vivo = true;
    for (const k of KPIS) {
      void cliente.resumo(areaId, k.filtro, controle.signal).then((r) => {
        if (!vivo) return;
        if (!r.ok && r.codigo === "cancelado") return;
        const valor: Valor = r.ok
          ? { ok: true, n: k.id === "aberto" ? r.dados.total - r.dados.por_status.concluido - r.dados.por_status.cancelado : r.dados.total }
          : { ok: false };
        setEstado((atual) => (atual.areaId === areaId ? { areaId, valores: { ...atual.valores, [k.id]: valor } } : atual));
      });
    }
    return () => {
      vivo = false;
      controle.abort();
    };
  }, [cliente, areaId, recarga, liberado]);

  // No celular a faixa é uma linha deslizável (número e rótulo lado a lado), para o primeiro card aparecer logo.
  return (
    <div
      role="group"
      aria-label="Indicadores da área"
      className="relative flex gap-2 overflow-x-auto sm:grid sm:grid-cols-4 sm:overflow-visible"
    >
      {KPIS.map((k) => {
        const v = valores[k.id];
        const ligado = ligados.has(k.id);
        const falhou = v !== undefined && !v.ok;
        return (
          <Dica key={k.id} content={falhou ? FALHA : undefined} className="flex shrink-0">
            <button
              type="button"
              aria-pressed={ligado}
              onClick={() => aoAlternar(k.id)}
              className={cn(
                "flex w-full min-h-12 cursor-pointer flex-col items-start justify-center gap-0.5 rounded-painel border border-t-[3px] border-borda-cartao bg-cartao px-3 py-1.5 text-left text-texto transicao hover:border-texto-fraco hover:shadow-cartao active:scale-[0.985] motion-reduce:active:scale-100 max-lg:min-h-14 max-sm:min-h-10 max-sm:flex-row max-sm:items-center max-sm:justify-start max-sm:gap-2 max-sm:whitespace-nowrap",
                k.filete,
                ligado && "border-texto-fraco bg-selecao",
              )}
            >
              <span className="font-display text-2xl leading-none font-bold tracking-[-0.02em] tabular-nums max-sm:text-lg">
                {v === undefined ? (
                  <Esqueleto className="h-6 w-8" />
                ) : v.ok ? (
                  v.n
                ) : (
                  "—"
                )}
              </span>
              <span className="etiqueta text-texto-fraco">
                {k.rotulo}
                <span className="sr-only"> ({k.dica})</span>
                {falhou && <span className="sr-only">. {FALHA}</span>}
              </span>
            </button>
          </Dica>
        );
      })}
    </div>
  );
}
