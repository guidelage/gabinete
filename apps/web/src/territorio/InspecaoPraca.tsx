import { X } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../components/ui/button";
import { cn } from "../lib/cn";
import { comSinal, numero, percentual } from "./graficos-eleitorais";

export interface Praca {
  nome: string;
  /** Endereço, bairro, cidade: o que situa a praça. */
  local?: string;
  /** `null` = desconhecido (sem disputa ou sem abertura no ano): vira "—", nunca 0. */
  votos: number | null;
  /** `null` = não há comparação para mostrar (o motivo vai em `semComparacao`). */
  votosComparacao: number | null;
  delta: number | null;
  deltaPct: number | null;
  semComparacao?: string | null;
  percentualLocal?: number | null | undefined;
  colocacao?: number | null | undefined;
  /** Contagens do CRM30 e do Disk30: só existem por município. */
  presenca?: { leads: number; demandas: number } | undefined;
  extras?: readonly (readonly [rotulo: string, valor: string])[];
}

function Dado({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-texto-fraco">{rotulo}</dt>
      <dd className="m-0 text-sm font-semibold text-texto tabular-nums">{children}</dd>
    </div>
  );
}

/** O resumo da praça escolhida no mapa ou no ranking, com os atalhos para descer de nível. */
export function InspecaoPraca({
  praca,
  ano,
  anoComparacao,
  atalhos,
  aoFechar,
  dica,
}: {
  praca: Praca | null;
  ano: number | undefined;
  anoComparacao: number | null | undefined;
  atalhos?: ReactNode;
  aoFechar: () => void;
  /** O convite mostrado enquanto nada está selecionado (o espaço fica reservado para o mapa não pular). */
  dica: string;
}) {
  if (praca === null) {
    return (
      <p data-inspecao-vazia className="m-0 mb-3 flex min-h-28 items-center justify-center rounded-campo border border-borda-cartao bg-trilho px-3 text-center text-sm text-texto-fraco">
        {dica}
      </p>
    );
  }
  const comparando = anoComparacao != null && praca.votosComparacao !== null && praca.votos !== null;
  const votos = praca.votos === null ? "—" : numero(praca.votos);
  return (
    <section aria-label="Praça selecionada" data-inspecao className="mb-3 min-h-28 rounded-campo border border-marca-ouro bg-superficie p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="m-0 font-display text-base font-extrabold text-texto">{praca.nome}</h3>
          {praca.local !== undefined && praca.local !== "" && <p className="m-0 text-xs text-texto-fraco">{praca.local}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {atalhos}
          <Button variante="fantasma" tamanho="compacto" aria-label="Fechar o resumo da praça" onClick={aoFechar}>
            <X aria-hidden="true" focusable="false" size={14} />
          </Button>
        </div>
      </div>
      <dl className="m-0 mt-2 flex flex-wrap gap-x-6 gap-y-2">
        <Dado rotulo={comparando ? `Votos ${anoComparacao} → ${ano}` : `Votos ${ano ?? ""}`}>
          {comparando ? `${numero(praca.votosComparacao ?? 0)} → ${votos}` : votos}
        </Dado>
        {comparando && praca.delta !== null && (
          <Dado rotulo="Variação">
            <span className={cn(praca.delta > 0 && "text-sucesso", praca.delta < 0 && "text-perigo")}>
              {comSinal(praca.delta)}
              {praca.deltaPct !== null ? ` (${praca.deltaPct > 0 ? "+" : ""}${percentual(praca.deltaPct)})` : ""}
            </span>
          </Dado>
        )}
        {!comparando && praca.semComparacao && <Dado rotulo="Variação">{praca.semComparacao}</Dado>}
        {praca.colocacao != null && <Dado rotulo="Colocação">{praca.colocacao}º lugar</Dado>}
        {praca.percentualLocal != null && <Dado rotulo="% local">{percentual(praca.percentualLocal)}</Dado>}
        {praca.presenca && (
          <>
            <Dado rotulo="Contatos CRM30">{numero(praca.presenca.leads)}</Dado>
            <Dado rotulo="Demandas Disk30">{numero(praca.presenca.demandas)}</Dado>
          </>
        )}
        {praca.extras?.map(([rotulo, valor]) => (
          <Dado key={rotulo} rotulo={rotulo}>
            {valor}
          </Dado>
        ))}
      </dl>
    </section>
  );
}
