import { AlarmClock, Pause } from "lucide-react";

import { cn } from "../lib/cn";
import type { CardLista } from "./api";
import { CLASSE_SITUACAO_SLA, ROTULO_RELOGIO_SLA, ROTULO_SITUACAO_SLA, SITUACOES_COM_SELO, fraseDoSla } from "./regras";
import { Dica } from "../components/ui/Dica";

const PILULA = "inline-flex items-center gap-1 rounded-pilula border px-2 py-0.5 text-xs font-medium tabular-nums";

type SeloSlaProps = Pick<CardLista, "sla_situacao" | "sla_relogio" | "sla_vence_em" | "sla_primeira_acao_vence_em">;

/**
 * Selo de prazo automático no cartão e na Minha fila. Só aparece quando pede atenção (atenção, atrasado ou pausado):
 * "no prazo" não desenha nada. A situação vem pronta do banco; aqui só rótulo e cor. Enquanto a primeira ação não
 * acontece, o selo é dela; depois, da conclusão. A frase completa vai no title e para o leitor de tela.
 */
export function SeloSla(props: SeloSlaProps) {
  const { sla_situacao, sla_relogio } = props;
  if (!sla_situacao || !sla_relogio || !(SITUACOES_COM_SELO as readonly string[]).includes(sla_situacao)) return null;
  const frase = fraseDoSla(props) ?? "";
  const Icone = sla_situacao === "pausado" ? Pause : AlarmClock;
  return (
    <Dica content={frase}>
      <span className={cn(PILULA, CLASSE_SITUACAO_SLA[sla_situacao])}>
        <Icone aria-hidden="true" focusable="false" size={12} />
        <span aria-hidden="true">
          {sla_relogio === "primeira_acao" ? ROTULO_RELOGIO_SLA.primeira_acao : "Prazo"} ·{" "}
          {ROTULO_SITUACAO_SLA[sla_situacao]}
        </span>
        <span className="sr-only">{frase}</span>
      </span>
    </Dica>
  );
}
