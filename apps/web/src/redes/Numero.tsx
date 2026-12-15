import { Tooltip } from "../components/ui/Tooltip";
import { compacto, exato } from "./formato";

/** Número compacto em `tabular-nums`; o valor exato aparece no Tooltip (e no nome acessível), nunca em `title=` nativo. */
export function Numero({ valor, rotulo }: { valor: number | null | undefined; rotulo?: string }) {
  if (valor === null || valor === undefined) return <span className="tabular-nums">—</span>;
  return (
    <Tooltip content={rotulo ? `${exato(valor)} ${rotulo}` : exato(valor)}>
      <span className="tabular-nums" aria-label={rotulo ? `${exato(valor)} ${rotulo}` : undefined}>
        {compacto(valor)}
      </span>
    </Tooltip>
  );
}
