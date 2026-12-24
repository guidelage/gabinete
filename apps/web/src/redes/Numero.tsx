import { Dica } from "../components/ui/Dica";
import { compacto, exato } from "./formato";

/** Número compacto em `tabular-nums`; o valor exato aparece no Dica (e no nome acessível), nunca em `title=` nativo. */
export function Numero({ valor, rotulo }: { valor: number | null | undefined; rotulo?: string }) {
  if (valor === null || valor === undefined) return <span className="tabular-nums">—</span>;
  return (
    <Dica content={rotulo ? `${exato(valor)} ${rotulo}` : exato(valor)}>
      <span className="tabular-nums" aria-label={rotulo ? `${exato(valor)} ${rotulo}` : undefined}>
        {compacto(valor)}
      </span>
    </Dica>
  );
}
