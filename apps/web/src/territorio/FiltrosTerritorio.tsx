import { SegmentedControl, type OpcaoSegmento } from "../components/ui/segmented-control";
import { cn } from "../lib/cn";
import {
  ROTULO_CANAL,
  ROTULO_STATUS_ATENDE,
  STATUS_PUBLICOS,
  type CanalTodos,
  type PeriodoDias,
  type StatusPublico,
} from "../atende/api";

/** Ordem dos canais nas pílulas (os quatro de abertura mais o WhatsApp oficial). */
export const CANAIS_FILTRO: readonly CanalTodos[] = ["formulario", "whatsapp_business", "email", "presencial", "telefone"];

const OPCOES_PERIODO: readonly OpcaoSegmento<PeriodoDias>[] = [
  { valor: "todos", rotulo: "Todos" },
  { valor: "7", rotulo: "7d" },
  { valor: "30", rotulo: "30d" },
  { valor: "90", rotulo: "90d" },
];

export interface FiltrosDaTela {
  dias: PeriodoDias;
  status: StatusPublico | null;
  canal: CanalTodos | null;
}

interface PilulasProps<T extends string> {
  rotulo: string;
  opcoes: readonly { valor: T; rotulo: string }[];
  valor: T | null;
  aoMudar: (novo: T | null) => void;
}

/** Grupo de pílulas "Todos + opções": botões com `aria-pressed`; clicar no marcado volta para "Todos". */
function Pilulas<T extends string>({ rotulo, opcoes, valor, aoMudar }: PilulasProps<T>) {
  const base =
    "inline-flex h-8 cursor-pointer items-center rounded-pilula border px-3 text-xs font-semibold whitespace-nowrap transicao active:scale-[0.97] motion-reduce:active:scale-100";
  return (
    <div role="group" aria-label={rotulo} className="flex flex-wrap items-center gap-1.5">
      <span aria-hidden="true" className="etiqueta mr-1 text-texto-fraco">
        {rotulo.replace("Filtrar por ", "")}
      </span>
      <button
        type="button"
        aria-pressed={valor === null}
        onClick={() => aoMudar(null)}
        className={cn(base, valor === null ? "border-texto bg-superficie text-texto shadow-cartao" : "border-borda-cartao bg-trilho text-texto-fraco [@media(any-hover:hover)]:hover:text-texto")}
      >
        Todos
      </button>
      {opcoes.map((o) => {
        const marcado = valor === o.valor;
        return (
          <button
            key={o.valor}
            type="button"
            aria-pressed={marcado}
            onClick={() => aoMudar(marcado ? null : o.valor)}
            className={cn(base, marcado ? "border-texto bg-superficie text-texto shadow-cartao" : "border-borda-cartao bg-trilho text-texto-fraco [@media(any-hover:hover)]:hover:text-texto")}
          >
            {o.rotulo}
          </button>
        );
      })}
    </div>
  );
}

export interface BarraFiltrosProps {
  filtros: FiltrosDaTela;
  aoMudar: (novos: FiltrosDaTela) => void;
}

/** Pílulas de filtro do topo: período (Todos, 7d, 30d, 90d), status e canal. Só valores de baixa cardinalidade. */
export function BarraFiltrosTerritorio({ filtros, aoMudar }: BarraFiltrosProps) {
  return (
    <div className="flex flex-col gap-2.5">
      <SegmentedControl
        rotulo="Período das demandas"
        opcoes={OPCOES_PERIODO}
        valor={filtros.dias}
        aoMudar={(dias) => aoMudar({ ...filtros, dias })}
      />
      <Pilulas
        rotulo="Filtrar por status"
        opcoes={STATUS_PUBLICOS.map((s) => ({ valor: s, rotulo: ROTULO_STATUS_ATENDE[s] }))}
        valor={filtros.status}
        aoMudar={(status) => aoMudar({ ...filtros, status })}
      />
      <Pilulas
        rotulo="Filtrar por canal"
        opcoes={CANAIS_FILTRO.map((c) => ({ valor: c, rotulo: ROTULO_CANAL[c] }))}
        valor={filtros.canal}
        aoMudar={(canal) => aoMudar({ ...filtros, canal })}
      />
    </div>
  );
}
