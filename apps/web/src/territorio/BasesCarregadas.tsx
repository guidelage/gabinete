import { FileUp, Trash2 } from "lucide-react";
import { useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Esqueleto } from "../components/ui/esqueleto";
import type { Base } from "./eleitoral-api";
import { numero } from "./graficos-eleitorais";
import { completudeDaBase } from "./importacao-regras";

const chaveDe = (b: Pick<Base, "ano" | "candidato" | "cargo">) => `${b.ano}|${b.candidato}|${b.cargo}`;
const rotuloCargo = (c: string) => c.replace(/_/g, " ");
const dataBr = (iso: string | null) => (iso === null ? "—" : new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }));

export interface BasesCarregadasProps {
  bases: readonly Base[] | null;
  carregando: boolean;
  erro: string | null;
  /** Devolve a mensagem de falha (ou null se apagou). */
  aoApagar: (base: Base) => Promise<string | null>;
  aoImportar: () => void;
  aoTentarDeNovo: () => void;
}

/**
 * Inventário transparente do que está no banco: uma linha por ano, candidato e cargo, com a completude de cada base (só
 * bairros, escolas sem coordenadas, completa) e a remoção de UMA base por vez (com confirmação). Apagar uma linha nunca
 * leva o outro candidato do mesmo ano nem o outro cargo do mesmo nome.
 */
export function BasesCarregadas({ bases, carregando, erro, aoApagar, aoImportar, aoTentarDeNovo }: BasesCarregadasProps) {
  const [armada, setArmada] = useState<string | null>(null);
  const [apagando, setApagando] = useState<string | null>(null);
  const [falha, setFalha] = useState<string | null>(null);

  async function confirmar(b: Base) {
    setApagando(chaveDe(b));
    setFalha(null);
    const f = await aoApagar(b);
    setApagando(null);
    setArmada(null);
    if (f !== null) setFalha(f);
  }

  return (
    <section aria-label="Bases carregadas" aria-busy={carregando} className="grid gap-3 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="m-0 font-display text-base font-extrabold text-texto">Bases carregadas</h3>
          <p className="m-0 mt-1 text-sm text-texto-fraco">Cada linha é uma eleição de um candidato. Apagar uma base não mexe nas outras (só chefia e deputado).</p>
        </div>
        <Button variante="secundaria" tamanho="compacto" onClick={aoImportar}>
          <FileUp aria-hidden="true" focusable="false" size={15} />
          Importar nova base
        </Button>
      </header>

      {erro !== null && (
        <Alert
          variante="perigo"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={aoTentarDeNovo}>
              Tentar de novo
            </Button>
          }
        >
          {erro}
        </Alert>
      )}
      {falha !== null && <Alert variante="perigo">{falha}</Alert>}

      {bases === null && erro === null ? (
        <Esqueleto className="h-32 w-full" />
      ) : bases !== null && bases.length === 0 ? (
        <p className="m-0 py-3 text-sm text-texto-fraco">Nenhuma base carregada ainda. Use <strong>Importar nova base</strong> para começar.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[52rem] border-collapse text-sm">
            <caption className="sr-only">Bases de votação carregadas, uma por eleição e candidato</caption>
            <thead>
              <tr className="border-b border-borda text-left text-xs text-texto-fraco">
                <th scope="col" className="py-2 pr-3 font-semibold">Ano</th>
                <th scope="col" className="px-3 py-2 font-semibold">Candidato</th>
                <th scope="col" className="px-3 py-2 font-semibold">Cargo</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Votos</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Municípios / Bairros / Escolas</th>
                <th scope="col" className="px-3 py-2 font-semibold">Completude</th>
                <th scope="col" className="py-2 pl-3 text-right font-semibold">Ação</th>
              </tr>
            </thead>
            <tbody>
              {(bases ?? []).map((b) => {
                const chave = chaveDe(b);
                const c = completudeDaBase(b);
                const pergunta = armada === chave;
                return (
                  <tr key={chave} data-base={chave} className="border-b border-borda align-top last:border-b-0">
                    <th scope="row" className="py-2 pr-3 text-left font-semibold text-texto tabular-nums">{b.ano}</th>
                    <td className="px-3 py-2 font-medium text-texto">
                      {b.candidato}
                      <span className="block text-xs font-normal text-texto-fraco">Atualizada em {dataBr(b.ultima_importacao_em)} · {b.fonte}</span>
                    </td>
                    <td className="px-3 py-2 text-texto capitalize">{rotuloCargo(b.cargo)}</td>
                    <td className="px-3 py-2 text-right font-semibold text-texto tabular-nums">{numero(b.total_votos)}</td>
                    <td className="px-3 py-2 text-right text-texto tabular-nums">
                      {numero(b.municipios)} / {numero(b.bairros)} / {numero(b.locais)}
                      {b.locais > 0 && <span className="block text-xs text-texto-fraco">{numero(b.locais_com_coordenada)} com coordenada</span>}
                    </td>
                    <td className="px-3 py-2">
                      <Badge variante={c.variante}>{c.rotulo}</Badge>
                    </td>
                    <td className="py-2 pl-3 text-right">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <Button
                          variante="perigo"
                          tamanho="compacto"
                          disabled={apagando !== null}
                          aria-label={pergunta ? `Confirmar: apagar a base de ${b.candidato} em ${b.ano}, ${rotuloCargo(b.cargo)}` : `Apagar esta base: ${b.candidato}, ${b.ano}, ${rotuloCargo(b.cargo)}`}
                          onClick={() => (pergunta ? void confirmar(b) : setArmada(chave))}
                        >
                          <Trash2 aria-hidden="true" focusable="false" size={14} />
                          {pergunta ? (apagando === chave ? "Apagando…" : "Confirmar apagar") : "Apagar esta base"}
                        </Button>
                        {pergunta && apagando === null && (
                          <Button variante="fantasma" tamanho="compacto" onClick={() => setArmada(null)}>
                            Cancelar
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
