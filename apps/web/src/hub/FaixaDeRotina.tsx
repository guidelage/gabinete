import { cn } from "../lib/cn";
import { DIAS_ABREVIADOS } from "../lib/datas";

export interface FaixaDeRotinaProps {
  hoje: Date;
  /** Cards com prazo hoje (ou atrasados) na fila da pessoa; nulo enquanto carrega. */
  prazosHoje: number | null;
  emAndamento: number | null;
  avisos: number | null;
  /** Prazos nos próximos 7 dias (índice 0 = hoje), só com o que já está na fila. */
  semana: readonly number[];
}

const PILULA = "inline-flex items-baseline gap-1 rounded-pilula px-2.5 py-0.5 text-sm font-semibold tabular-nums";
const SEM_ADICAO = 3;

const plural = (n: number, um: string, varios: string) => (n === 1 ? um : varios);
const diaDaSemana = (d: Date) => (d.getDay() + 6) % 7; // 0 = segunda

/**
 * Faixa de rotina da Central: os dias ao redor de hoje (3 antes e 3 depois) e uma frase-resumo com pílulas coloridas.
 * A cor só reforça: cada pílula diz o número e o que ele conta. Os pontos sob os dias de hoje em diante são os prazos
 * da fila (só do que já foi carregado); dias passados não mostram contagem (não há dado, nada é inventado).
 */
export function FaixaDeRotina({ hoje, prazosHoje, emAndamento, avisos, semana }: FaixaDeRotinaProps) {
  const dias = Array.from({ length: SEM_ADICAO * 2 + 1 }, (_, i) => {
    const d = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + i - SEM_ADICAO);
    return { d, delta: i - SEM_ADICAO };
  });
  return (
    <section
      aria-label="Rotina de hoje"
      data-faixa="rotina"
      className="flex flex-col gap-3 rounded-painel border border-borda-cartao bg-cartao px-4 py-3 shadow-cartao lg:flex-row lg:items-center lg:justify-between"
    >
      <ol aria-label="Dias ao redor de hoje" className="m-0 flex list-none items-center gap-1.5 p-0">
        {dias.map(({ d, delta }) => {
          const ehHoje = delta === 0;
          const prazos = delta >= 0 ? (semana[delta] ?? 0) : 0;
          return (
            <li
              key={delta}
              aria-current={ehHoje ? "date" : undefined}
              className={cn(
                "flex w-11 flex-col items-center gap-0.5 rounded-campo border px-1 py-1.5 text-center",
                ehHoje ? "border-foco bg-selecao" : "border-transparent",
              )}
            >
              <span className="text-[0.6875rem] text-texto-fraco uppercase">{DIAS_ABREVIADOS[diaDaSemana(d)]}</span>
              <span className={cn("font-display text-base leading-none tabular-nums", ehHoje ? "font-extrabold" : "font-semibold")}>
                {d.getDate()}
              </span>
              <span className="sr-only">
                {delta >= 0 ? `${prazos} ${plural(prazos, "prazo", "prazos")}` : ""}
              </span>
              <span aria-hidden="true" className={cn("h-1 w-1 rounded-full", prazos > 0 ? "bg-acento" : "bg-transparent")} />
            </li>
          );
        })}
      </ol>
      <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-texto">
        Você tem
        <span data-pilula="prazos" className={cn(PILULA, "bg-etiqueta-vermelho text-sobre-etiqueta-vermelho")}>
          {prazosHoje ?? "—"} {plural(prazosHoje ?? 0, "prazo hoje", "prazos hoje")}
        </span>
        <span data-pilula="andamento" className={cn(PILULA, "bg-etiqueta-azul text-sobre-etiqueta-azul")}>
          {emAndamento ?? "—"} em andamento
        </span>
        e
        <span data-pilula="avisos" className={cn(PILULA, "bg-etiqueta-amarelo text-sobre-etiqueta-amarelo")}>
          {avisos ?? "—"} {plural(avisos ?? 0, "aviso", "avisos")}
        </span>
      </p>
    </section>
  );
}
