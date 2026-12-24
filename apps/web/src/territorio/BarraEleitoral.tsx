import { MUNICIPIOS_RJ } from "../atende/municipios-rj";
import { SegmentedControl } from "../components/ui/segmented-control";
import { Seletor } from "../components/ui/seletor";
import type { NivelPainel } from "./eleitoral-api";

/** O que os seletores mostram: as opções da última resposta e o que a pessoa escolheu. */
export interface Seletores {
  anos_disponiveis: number[];
  candidatos: string[];
  ano?: number | undefined;
  ano_comparacao?: number | null | undefined;
  candidato?: string | undefined;
}

export interface BarraEleitoralProps {
  seletores: Seletores | null;
  nivel: NivelPainel;
  /** Código IBGE do município em foco; vazio = todo o estado (só no nível Local). */
  cidade: string;
  aoNavegar: (nivel: NivelPainel, cidade: string) => void;
  aoMudarAno: (ano: number) => void;
  aoMudarComparacao: (ano: number | null) => void;
  aoMudarCandidato: (nome: string) => void;
  cidadePadrao: string;
}

/**
 * A única barra de filtros do Eleitoral: nível, eleição e comparação; a cidade só existe em Bairro e Local e o candidato só
 * quando há mais de um carregado.
 */
export function BarraEleitoral({ seletores, nivel, cidade, aoNavegar, aoMudarAno, aoMudarComparacao, aoMudarCandidato, cidadePadrao }: BarraEleitoralProps) {
  const anos = seletores?.anos_disponiveis ?? [];
  return (
    <div role="group" aria-label="Filtros da votação" className="flex flex-wrap items-center gap-2">
      <SegmentedControl<NivelPainel>
        rotulo="Nível do mapa"
        valor={nivel}
        aoMudar={(n) => aoNavegar(n, n === "bairro" ? cidade || cidadePadrao : cidade)}
        opcoes={[
          { valor: "municipio", rotulo: "Município" },
          { valor: "bairro", rotulo: "Bairro" },
          { valor: "local", rotulo: "Local" },
        ]}
      />
      {anos.length > 0 && (
        <>
          <div className="w-28">
            <Seletor id="eleitoral-ano" aria-label="Eleição" value={seletores?.ano ?? ""} aoMudar={(escolha) => aoMudarAno(Number(escolha))}>
              {anos.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Seletor>
          </div>
          <div className="w-48">
            <Seletor
              id="eleitoral-comparacao"
              aria-label="Comparar com"
              value={seletores?.ano_comparacao ?? ""}
              aoMudar={(escolha) => aoMudarComparacao(escolha === "" ? null : Number(escolha))}
            >
              <option value="">Sem comparação</option>
              {anos
                .filter((a) => a !== seletores?.ano)
                .map((a) => (
                  <option key={a} value={a}>
                    vs. {a}
                  </option>
                ))}
            </Seletor>
          </div>
        </>
      )}
      {nivel !== "municipio" && (
        <div className="min-w-56 flex-1 sm:max-w-72">
          <Seletor id="eleitoral-cidade" aria-label="Cidade" buscavel buscaPlaceholder="Buscar município…" value={cidade} aoMudar={(escolha) => aoNavegar(nivel, escolha)}>
            {nivel === "local" && <option value="">Todo o estado</option>}
            {MUNICIPIOS_RJ.map((m) => (
              <option key={m.codigo} value={m.codigo}>
                {m.nome}
              </option>
            ))}
          </Seletor>
        </div>
      )}
      {(seletores?.candidatos.length ?? 0) > 1 && (
        <div className="min-w-56 flex-1 sm:max-w-80">
          <Seletor id="eleitoral-candidato" aria-label="Candidato" buscavel buscaPlaceholder="Buscar candidato…" value={seletores?.candidato ?? ""} aoMudar={aoMudarCandidato}>
            {seletores?.candidatos.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Seletor>
        </div>
      )}
    </div>
  );
}
