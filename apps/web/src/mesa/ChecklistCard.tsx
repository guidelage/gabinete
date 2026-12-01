import { Plus, X } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";

import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { cn } from "../lib/cn";
import type { ItemChecklist } from "./api";

export const MAX_ITENS = 50;
export const MAX_TEXTO = 200;

interface ChecklistCardProps {
  itens: ItemChecklist[];
  /** Sem permissão de escrita: só leitura (caixas desligadas, sem adicionar nem remover). */
  somenteLeitura: boolean;
  ocupado: boolean;
  /** Grava a lista inteira nova (PATCH com a versão). Devolve true se gravou. */
  aoSalvar: (itens: ItemChecklist[]) => Promise<boolean>;
}

/**
 * Checklist livre do card (migration 0009). Cada ação (marcar, adicionar, remover) grava na hora; o texto dos itens
 * nunca vai para log nem para a auditoria (só o nome do campo).
 */
export function ChecklistCard({ itens, somenteLeitura, ocupado, aoSalvar }: ChecklistCardProps) {
  const base = useId();
  const [novo, setNovo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [ocultarFeitos, setOcultarFeitos] = useState(false);
  const feitos = itens.filter((i) => i.feito).length;
  const percentual = itens.length ? Math.round((feitos / itens.length) * 100) : 0;
  const completo = itens.length > 0 && feitos === itens.length;

  async function adicionar() {
    const texto = novo.trim();
    if (!texto) {
      setErro("Escreva o item antes de adicionar.");
      return;
    }
    if (itens.length >= MAX_ITENS) {
      setErro(`O checklist tem no máximo ${MAX_ITENS} itens.`);
      return;
    }
    setErro(null);
    if (await aoSalvar([...itens, { texto, feito: false }])) setNovo("");
  }

  function aoTeclar(e: KeyboardEvent<HTMLInputElement>) {
    // O campo fica dentro do formulário do card: Enter adiciona o item, e não envia o formulário.
    if (e.key === "Enter") {
      e.preventDefault();
      void adicionar();
    }
  }

  return (
    <section aria-labelledby={`${base}-t`}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 id={`${base}-t`} className="etiqueta m-0 flex items-center gap-2 text-texto-fraco">
          Checklist
          {itens.length > 0 && (
            <span className="tabular-nums">
              {feitos} de {itens.length}
            </span>
          )}
        </h3>
        {feitos > 0 && (
          <Button
            variante="fantasma"
            tamanho="compacto"
            aria-pressed={ocultarFeitos}
            onClick={() => setOcultarFeitos((v) => !v)}
          >
            {ocultarFeitos ? "Mostrar itens marcados" : "Ocultar itens marcados"}
          </Button>
        )}
      </div>
      {itens.length > 0 && (
        // <progress> nativo: o leitor de tela já anuncia o valor; a barra é estilizada só pelo CSS (utilitário progresso).
        <div className="mb-2 flex items-center gap-3">
          <span className={cn("w-10 text-xs font-semibold tabular-nums", completo ? "text-sucesso" : "text-texto-fraco")}>
            {percentual}%
          </span>
          <progress
            className={cn("progresso flex-1", completo && "completo")}
            value={feitos}
            max={itens.length}
            aria-label={`Checklist: ${feitos} de ${itens.length} itens feitos`}
          />
        </div>
      )}
      {itens.length === 0 && <p className="m-0 mb-2 text-sm text-texto-fraco">Nenhum item.</p>}
      {ocultarFeitos && completo && <p className="m-0 mb-2 text-sm text-texto-fraco">Todos os itens estão marcados.</p>}
      <ul className="m-0 mb-3 list-none p-0">
        {itens.map((item, i) => {
          const id = `${base}-i${i}`;
          // O índice continua o da lista inteira: marcar ou remover com itens ocultos mexe no item certo.
          if (ocultarFeitos && item.feito) return null;
          return (
            <li key={`${i}-${item.texto}`} className="flex items-start gap-2 border-b border-borda py-1.5 last:border-b-0">
              <input
                id={id}
                type="checkbox"
                checked={item.feito}
                disabled={somenteLeitura || ocupado}
                onChange={() => void aoSalvar(itens.map((x, j) => (j === i ? { ...x, feito: !x.feito } : x)))}
                className="mt-1 size-4 shrink-0 cursor-pointer accent-primaria"
              />
              <label
                htmlFor={id}
                className={cn("flex-1 text-sm", item.feito && "line-through opacity-60")}
              >
                {item.texto}
              </label>
              {!somenteLeitura && (
                <button
                  type="button"
                  aria-label={`Remover item: ${item.texto}`}
                  title="Remover item"
                  disabled={ocupado}
                  onClick={() => void aoSalvar(itens.filter((_, j) => j !== i))}
                  className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-transparent text-texto-fraco transicao hover:border-borda-campo hover:text-perigo"
                >
                  <X aria-hidden="true" focusable="false" size={14} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {!somenteLeitura && (
        <div className="flex items-start gap-2">
          <div className="flex-1">
            <label htmlFor={`${base}-novo`} className="sr-only">
              Novo item do checklist
            </label>
            <Input
              id={`${base}-novo`}
              value={novo}
              maxLength={MAX_TEXTO}
              placeholder="Novo item"
              aria-invalid={erro !== null}
              aria-describedby={erro ? `${base}-erro` : undefined}
              onChange={(e) => setNovo(e.target.value)}
              onKeyDown={aoTeclar}
            />
            {erro && (
              <p id={`${base}-erro`} className="mt-1 mb-0 text-sm text-perigo">
                {erro}
              </p>
            )}
          </div>
          <Button tamanho="normal" onClick={() => void adicionar()} disabled={ocupado}>
            <Plus aria-hidden="true" focusable="false" size={16} />
            Adicionar
          </Button>
        </div>
      )}
    </section>
  );
}
