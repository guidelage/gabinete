import { Building2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { cn } from "../lib/cn";
import type { LinhaPainel } from "./eleitoral-api";
import { comSinal, numero } from "./graficos-eleitorais";
import type { FiltroBairro } from "./LocaisVotacao";
import { escolasDoBairro } from "./pinos";

const TOPO = 5;

/** `null` = a busca falhou (a tela diz e deixa tentar de novo): nunca "sem escolas" por erro. */
export type BuscarEscolas = (cidade: string, sinal: AbortSignal) => Promise<readonly LinhaPainel[] | null>;

/** As escolas mais votadas do bairro escolhido; cada uma leva ao pino dela no mapa. */
export function DossieEscolas({ buscar, cidade, filtro, aoEscolher }: { buscar: BuscarEscolas; cidade: string; filtro: FiltroBairro; aoEscolher: (chave: string) => void }) {
  const [resposta, setResposta] = useState<{ buscar: BuscarEscolas; cidade: string; linhas: readonly LinhaPainel[] | null } | null>(null);
  const [tentativa, setTentativa] = useState(0);
  useEffect(() => {
    const controle = new AbortController();
    void buscar(cidade, controle.signal).then((linhas) => {
      if (!controle.signal.aborted) setResposta({ buscar, cidade, linhas });
    });
    return () => controle.abort();
  }, [buscar, cidade, tentativa]);

  const atual = resposta?.buscar === buscar && resposta.cidade === cidade ? resposta : null;
  const escolas = atual?.linhas ? escolasDoBairro(atual.linhas, filtro).sort((a, b) => b.votos - a.votos) : [];

  return (
    <div data-dossie-escolas className="mt-3 border-t border-borda pt-2">
      <h4 className="m-0 mb-1 text-xs font-semibold text-texto-fraco">Principais escolas do bairro</h4>
      {atual === null ? (
        <Carregando>
          <Esqueleto className="h-16 w-full" />
        </Carregando>
      ) : atual.linhas === null ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-perigo">
          Não foi possível carregar as escolas.
          <Button
            variante="secundaria"
            tamanho="compacto"
            onClick={() => {
              setResposta(null);
              setTentativa((n) => n + 1);
            }}
          >
            Tentar de novo
          </Button>
        </div>
      ) : escolas.length === 0 ? (
        <p className="m-0 text-sm text-texto-fraco">Nenhuma escola deste bairro na base de locais.</p>
      ) : (
        <ol className="m-0 grid list-none gap-0.5 p-0">
          {escolas.slice(0, TOPO).map((l) => (
            <li key={l.chave}>
              <button
                type="button"
                data-dossie-escola={l.chave}
                onClick={() => aoEscolher(l.chave)}
                className="flex w-full cursor-pointer items-baseline justify-between gap-3 rounded-campo px-1.5 py-1 text-left text-sm text-texto transicao focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:bg-selecao"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Building2 aria-hidden="true" focusable="false" size={13} className="shrink-0 text-texto-fraco" />
                  <span className="truncate">{l.nm_local_votacao || l.nome}</span>
                </span>
                <span className="shrink-0 tabular-nums">
                  {l.votos_comparacao !== null && <span className="text-texto-fraco">{numero(l.votos_comparacao)} → </span>}
                  <span className="font-semibold">{numero(l.votos)}</span>
                  {l.delta_votos !== null && <span className={cn("ml-1.5 text-xs font-semibold", l.delta_votos > 0 && "text-sucesso", l.delta_votos < 0 && "text-perigo")}>{comSinal(l.delta_votos)}</span>}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
