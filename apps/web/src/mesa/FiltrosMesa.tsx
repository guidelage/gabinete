import { ListFilter, Tags } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Button } from "../components/ui/button";
import { Select } from "../components/ui/campos";
import { cn } from "../lib/cn";
import { contarFiltros, type Etiqueta, type FiltroPrazo, type FiltrosQuadro, type Membro, type Prioridade } from "./api";
import { EtiquetaPilula } from "./EtiquetaPilula";
import { ROTULO_PRIORIDADE, ROTULO_SITUACAO_PRAZO } from "./regras";

const PRIORIDADES: Prioridade[] = ["urgente", "alta", "media", "baixa"];
const PRAZOS: FiltroPrazo[] = ["atrasado", "atencao", "sem_prazo"];

interface FiltrosMesaProps {
  filtros: FiltrosQuadro;
  aoMudar: (filtros: FiltrosQuadro) => void;
  membros: Membro[];
  /** Catálogo da área (ativas e desativadas: um card antigo pode ter a desativada). */
  etiquetas: Etiqueta[];
  /** Abre "Gerenciar etiquetas"; só vem quando a pessoa gere alguma etiqueta. */
  aoGerirEtiquetas?: (() => void) | undefined;
}

function alternar<T>(lista: readonly T[] | undefined, valor: T): T[] {
  const atual = lista ?? [];
  return atual.includes(valor) ? atual.filter((v) => v !== valor) : [...atual, valor];
}

function Grupo({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <fieldset className="m-0 mb-3 border-0 p-0">
      <legend className="etiqueta mb-1.5 p-0 text-texto-fraco">{titulo}</legend>
      {children}
    </fieldset>
  );
}

function Caixa({ marcada, aoMudar, children }: { marcada: boolean; aoMudar: () => void; children: ReactNode }) {
  return (
    <label className="flex min-w-0 cursor-pointer items-center gap-2 py-0.5 text-sm">
      <input type="checkbox" checked={marcada} onChange={aoMudar} className="size-4 shrink-0 accent-primaria" />
      {children}
    </label>
  );
}

/**
 * Botão "Filtrar" com o número de filtros ligados e o painel dos filtros avançados. Padrão *disclosure*, igual ao
 * MenuConta: `aria-expanded` e `aria-controls`; Esc fecha e devolve o foco ao botão; clique fora fecha. O painel é
 * posicionado por classes (nada de style=). Cada mudança vale na hora, no quadro e na tabela. Dentro de prioridade,
 * etiqueta e prazo vale OU; entre os grupos, E (o servidor aplica, e o resumo da área usa a mesma regra).
 */
export function FiltrosMesa({ filtros, aoMudar, membros, etiquetas, aoGerirEtiquetas }: FiltrosMesaProps) {
  const [aberto, setAberto] = useState(false);
  const id = useId();
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const total = contarFiltros(filtros);

  useEffect(() => {
    if (!aberto) return;
    const fechar = (devolverFoco: boolean) => {
      setAberto(false);
      if (devolverFoco) botao.current?.focus();
    };
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === "Escape") fechar(true);
    };
    const aoClicar = (e: MouseEvent) => {
      if (caixa.current && e.target instanceof Node && !caixa.current.contains(e.target)) fechar(false);
    };
    document.addEventListener("keydown", aoTeclar);
    document.addEventListener("mousedown", aoClicar);
    return () => {
      document.removeEventListener("keydown", aoTeclar);
      document.removeEventListener("mousedown", aoClicar);
    };
  }, [aberto]);

  const ativas = etiquetas.filter((e) => e.ativa);
  const desativadas = etiquetas.filter((e) => !e.ativa);

  return (
    <div ref={caixa} className="relative">
      <button
        ref={botao}
        type="button"
        aria-expanded={aberto}
        aria-controls={`${id}-painel`}
        onClick={() => setAberto((v) => !v)}
        className={cn(
          "inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-campo border bg-superficie px-3 text-sm font-medium transicao",
          total > 0 ? "border-primaria text-texto" : "border-borda-campo text-texto hover:border-texto-fraco",
        )}
      >
        <ListFilter aria-hidden="true" focusable="false" size={16} />
        Filtrar
        {total > 0 && (
          <span className="rounded-full bg-primaria px-1.5 text-xs leading-5 font-semibold text-sobre-primaria tabular-nums">
            {total}
            <span className="sr-only"> {total === 1 ? "filtro ativo" : "filtros ativos"}</span>
          </span>
        )}
      </button>
      {aberto && (
        <div
          id={`${id}-painel`}
          role="group"
          aria-label="Filtros da Mesa"
          className="absolute top-full left-0 z-20 mt-2 max-h-[calc(100dvh-10rem)] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto rounded-painel border border-borda-cartao bg-superficie p-4 text-texto shadow-cartao-alta"
        >
          <div className="mb-3">
            <label htmlFor={`${id}-resp`} className="etiqueta mb-1.5 block text-texto-fraco">
              Responsável
            </label>
            <Select
              id={`${id}-resp`}
              value={filtros.responsavel ?? ""}
              className="h-9 text-sm"
              onChange={(e) => aoMudar({ ...filtros, responsavel: e.target.value || null })}
            >
              <option value="">Todos</option>
              <option value="meus">Meus cards</option>
              <option value="sem_responsavel">Sem responsável</option>
              {membros.length > 0 && (
                <optgroup label="Pessoa da área">
                  {membros.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.nome}
                    </option>
                  ))}
                </optgroup>
              )}
            </Select>
          </div>

          <Grupo titulo="Prioridade">
            <div className="grid grid-cols-2 gap-x-3">
              {PRIORIDADES.map((p) => (
                <Caixa
                  key={p}
                  marcada={filtros.prioridades?.includes(p) ?? false}
                  aoMudar={() => aoMudar({ ...filtros, prioridades: alternar(filtros.prioridades, p) })}
                >
                  {ROTULO_PRIORIDADE[p]}
                </Caixa>
              ))}
            </div>
          </Grupo>

          <Grupo titulo="Etiquetas (qualquer uma)">
            {etiquetas.length === 0 ? (
              <p className="m-0 text-sm text-texto-fraco">Nenhuma etiqueta nesta área.</p>
            ) : (
              <div className="max-h-44 overflow-y-auto pr-1">
                {[...ativas, ...desativadas].map((e) => (
                  <Caixa
                    key={e.id}
                    marcada={filtros.etiquetas?.includes(e.id) ?? false}
                    aoMudar={() => aoMudar({ ...filtros, etiquetas: alternar(filtros.etiquetas, e.id) })}
                  >
                    <EtiquetaPilula etiqueta={e} />
                    {!e.ativa && <span className="text-xs text-texto-fraco">desativada</span>}
                  </Caixa>
                ))}
              </div>
            )}
          </Grupo>

          <Grupo titulo="Prazo e SLA">
            {PRAZOS.map((p) => (
              <Caixa
                key={p}
                marcada={filtros.prazos?.includes(p) ?? false}
                aoMudar={() => aoMudar({ ...filtros, prazos: alternar(filtros.prazos, p) })}
              >
                {ROTULO_SITUACAO_PRAZO[p]}
              </Caixa>
            ))}
          </Grupo>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-borda pt-3">
            <Button
              variante="fantasma"
              tamanho="compacto"
              disabled={total === 0}
              onClick={() => aoMudar({ ...filtros, prioridades: [], etiquetas: [], prazos: [], responsavel: null })}
            >
              Limpar estes filtros
            </Button>
            {aoGerirEtiquetas && (
              <Button
                variante="fantasma"
                tamanho="compacto"
                onClick={() => {
                  setAberto(false);
                  aoGerirEtiquetas();
                }}
              >
                <Tags aria-hidden="true" focusable="false" size={16} />
                Gerenciar etiquetas
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
