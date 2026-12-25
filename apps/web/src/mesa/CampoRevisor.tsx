import { Seletor } from "../components/ui/seletor";
import type { Membro } from "./api";

export const REVISAO_AUTOMATICA = "Coordenação da área (automático)";

/**
 * Quem revisa o card. Só aparece quem pode aprovar (a API marca `pode_revisar`; o banco recusa os demais). Vazio: o
 * aviso vai para a coordenação da área (ou para a chefia, se a área não tiver coordenador ativo).
 */
export function CampoRevisor({
  id,
  valor,
  membros,
  atual,
  aoMudar,
}: {
  id: string;
  valor: string;
  membros: Membro[];
  /** O revisor já gravado, para continuar na lista mesmo que tenha deixado de ser elegível. */
  atual?: { id: string; nome: string } | undefined;
  aoMudar: (revisor: string) => void;
}) {
  const elegiveis = membros.filter((m) => m.pode_revisar);
  return (
    <Seletor id={id} value={valor} aoMudar={aoMudar}>
      <option value="">{REVISAO_AUTOMATICA}</option>
      {atual && !elegiveis.some((m) => m.id === atual.id) && <option value={atual.id}>{atual.nome}</option>}
      {elegiveis.map((m) => (
        <option key={m.id} value={m.id}>
          {m.nome}
        </option>
      ))}
    </Seletor>
  );
}
