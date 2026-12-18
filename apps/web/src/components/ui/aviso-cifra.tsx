import { KeyRound } from "lucide-react";

import { cn } from "../../lib/cn";
import { Badge } from "./badge";

/**
 * Aviso discreto de uma linha cujos dados as chaves de cifra do servidor não abrem (`cifra_invalida`, PR #87). É só um
 * rótulo: o texto diz o que houve e a cor reforça. A lista inteira continua funcionando; quem administra o ambiente
 * confere as chaves configuradas.
 */
export function AvisoCifra({ className }: { className?: string }) {
  return (
    <Badge variante="perigo" data-cifra-invalida="" className={cn("gap-1 whitespace-nowrap", className)}>
      <KeyRound aria-hidden="true" focusable="false" size={12} />
      Chave de cifra incompatível
    </Badge>
  );
}
