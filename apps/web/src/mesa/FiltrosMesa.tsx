import { Clock, ListFilter, Plus, Tags, UserCheck, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Button } from "../components/ui/button";
import { Combobox } from "../components/ui/combobox";
import { cn } from "../lib/cn";
import {
  FAIXAS_DE_ATIVIDADE,
  contarFiltros,
  type Etiqueta,
  type FiltroPrazo,
  type FiltrosQuadro,
  type Membro,
  type Prioridade,
} from "./api";
import { EtiquetaPilula } from "./EtiquetaPilula";
import { ROTULO_ATIVIDADE, ROTULO_PRIORIDADE, ROTULO_SITUACAO_PRAZO } from "./regras";

const PRIORIDADES: Prioridade[] = ["urgente", "alta", "media", "baixa"];
const PRAZOS: FiltroPrazo[] = ["atrasado", "atencao", "sem_prazo"];
const MOLA_CHIP = { type: "spring" as const, stiffness: 500, damping: 34, mass: 0.55 };

interface FiltrosMesaProps {
  filtros: FiltrosQuadro;
  aoMudar: (filtros: FiltrosQuadro) => void;
  membros: Membro[];
  /** Catálogo da área (ativas e desativadas: um card antigo pode ter a desativada). */
  etiquetas: Etiqueta[];
  /** Abre "Gerenciar etiquetas"; só vem quando a pessoa gere alguma etiqueta. */
  aoGerirEtiquetas?: (() => void) | undefined;
  /** Ações que no celular saem do topo e moram no pé da gaveta (ex.: exportar). Acima de 640px não aparecem. */
  rodapeNoCelular?: ReactNode | undefined;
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

/** Uma opção só (a faixa de atividade): botão de rádio nativo, o mesmo acento da cor da etiqueta. */
function Opcao({ nome, marcada, aoMudar, children }: { nome: string; marcada: boolean; aoMudar: () => void; children: ReactNode }) {
  return (
    <label className="flex min-w-0 cursor-pointer items-center gap-2 py-0.5 text-sm">
      <input type="radio" name={nome} checked={marcada} onChange={aoMudar} className="shrink-0 cursor-pointer accent-primaria" />
      {children}
    </label>
  );
}

function Caixa({ marcada, aoMudar, children }: { marcada: boolean; aoMudar: () => void; children: ReactNode }) {
  return (
    <label className="flex min-w-0 cursor-pointer items-center gap-2 py-0.5 text-sm">
      <input type="checkbox" checked={marcada} onChange={aoMudar} className="caixa-marca shrink-0 cursor-pointer" />
      {children}
    </label>
  );
}

interface ChipAtivo {
  chave: string;
  rotulo: string;
  remover: () => void;
}

/**
 * Barra compacta de filtros estilo Linear/Attio (PR #46):
 * - Botão compacto "+ Filtrar" (disclosure acessível com Esc e clique fora) + até 2 atalhos rápidos ("Comigo", "Atrasadas").
 * - Filtros aplicados aparecem inline como chips compactos removíveis (× discreto) com transição em mola (sem popLayout).
 * - Zero overflow horizontal em Desktop e 375px; 100% tokens Base30 com contraste WCAG AA+.
 */
export function FiltrosMesa({ filtros, aoMudar, membros, etiquetas, aoGerirEtiquetas, rodapeNoCelular }: FiltrosMesaProps) {
  const [aberto, setAberto] = useState(false);
  const id = useId();
  const reduzido = Boolean(useReducedMotion());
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

  const comigoAtivo = filtros.responsavel === "meus";
  const atrasadasAtivo = filtros.prazos?.includes("atrasado") ?? false;

  // Chips compactos removíveis para os filtros ativos que não são apenas os 2 atalhos rápidos já marcados.
  const chips: ChipAtivo[] = [];
  if (filtros.responsavel && filtros.responsavel !== "meus") {
    const nomeResp =
      filtros.responsavel === "sem_responsavel"
        ? "Sem responsável"
        : (membros.find((m) => m.id === filtros.responsavel)?.nome ?? "Responsável");
    chips.push({
      chave: `resp-${filtros.responsavel}`,
      rotulo: nomeResp,
      remover: () => aoMudar({ ...filtros, responsavel: null }),
    });
  }
  for (const p of filtros.prioridades ?? []) {
    chips.push({
      chave: `prio-${p}`,
      rotulo: ROTULO_PRIORIDADE[p],
      remover: () => aoMudar({ ...filtros, prioridades: (filtros.prioridades ?? []).filter((x) => x !== p) }),
    });
  }
  for (const eId of filtros.etiquetas ?? []) {
    const etq = etiquetas.find((e) => e.id === eId);
    chips.push({
      chave: `etq-${eId}`,
      rotulo: etq?.nome ?? "Etiqueta",
      remover: () => aoMudar({ ...filtros, etiquetas: (filtros.etiquetas ?? []).filter((x) => x !== eId) }),
    });
  }
  for (const p of filtros.prazos ?? []) {
    if (p === "atrasado") continue; // já refletido no atalho rápido "Atrasadas"
    chips.push({
      chave: `prazo-${p}`,
      rotulo: ROTULO_SITUACAO_PRAZO[p],
      remover: () => aoMudar({ ...filtros, prazos: (filtros.prazos ?? []).filter((x) => x !== p) }),
    });
  }
  if (filtros.atividade) {
    chips.push({
      chave: `ativ-${filtros.atividade}`,
      rotulo: ROTULO_ATIVIDADE[filtros.atividade],
      remover: () => aoMudar({ ...filtros, atividade: null }),
    });
  }

  return (
    <div ref={caixa} className="relative flex min-w-0 flex-wrap items-center gap-1.5">
      <button
        ref={botao}
        type="button"
        aria-expanded={aberto}
        aria-controls={`${id}-painel`}
        onClick={() => setAberto((v) => !v)}
        className={cn(
          "inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-campo border bg-superficie px-2.5 text-xs font-semibold transicao active:scale-[0.97] motion-reduce:active:scale-100",
          total > 0
            ? "border-primaria bg-selecao/40 text-texto"
            : "border-borda-campo/80 text-texto [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:bg-trilho/60",
        )}
      >
        {total > 0 ? (
          <ListFilter aria-hidden="true" focusable="false" size={14} />
        ) : (
          <Plus aria-hidden="true" focusable="false" size={14} />
        )}
        Filtrar
        {total > 0 && (
          <span className="rounded-campo bg-primaria px-1.5 text-[0.6875rem] leading-4 font-semibold text-sobre-primaria tabular-nums">
            {total}
            <span className="sr-only"> {total === 1 ? "filtro ativo" : "filtros ativos"}</span>
          </span>
        )}
      </button>

      {/* No máximo 2 atalhos rápidos compactos em pílula */}
      <button
        type="button"
        aria-pressed={comigoAtivo}
        onClick={() => aoMudar({ ...filtros, responsavel: comigoAtivo ? null : "meus" })}
        className={cn(
          "inline-flex h-9 cursor-pointer items-center gap-1 rounded-campo border px-2 text-xs font-medium transicao active:scale-[0.97] max-sm:hidden",
          comigoAtivo
            ? "border-primaria bg-selecao text-texto"
            : "border-borda bg-superficie text-texto-fraco [@media(any-hover:hover)]:hover:border-borda-campo [@media(any-hover:hover)]:hover:text-texto",
        )}
      >
        <UserCheck aria-hidden="true" focusable="false" size={13} />
        Comigo
      </button>

      <button
        type="button"
        aria-pressed={atrasadasAtivo}
        onClick={() => aoMudar({ ...filtros, prazos: alternar(filtros.prazos, "atrasado") })}
        className={cn(
          "inline-flex h-9 cursor-pointer items-center gap-1 rounded-campo border px-2 text-xs font-medium transicao active:scale-[0.97] max-sm:hidden",
          atrasadasAtivo
            ? "border-perigo bg-perigo-suave text-perigo"
            : "border-borda bg-superficie text-texto-fraco [@media(any-hover:hover)]:hover:border-borda-campo [@media(any-hover:hover)]:hover:text-texto",
        )}
      >
        <Clock aria-hidden="true" focusable="false" size={13} />
        Atrasadas
      </button>

      {/* Chips compactos removíveis para os demais filtros ativos */}
      <AnimatePresence initial={false}>
        {chips.map((chip) => (
          <motion.span
            key={chip.chave}
            initial={reduzido ? false : { opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={reduzido ? { opacity: 0 } : { opacity: 0, scale: 0.92 }}
            transition={reduzido ? { duration: 0.01 } : MOLA_CHIP}
            className="inline-flex h-9 max-w-[11rem] items-center gap-1 rounded-campo border border-borda-cartao bg-trilho px-2 text-xs font-medium text-texto max-sm:hidden"
          >
            <span className="truncate">{chip.rotulo}</span>
            <button
              type="button"
              aria-label={`Remover filtro: ${chip.rotulo}`}
              onClick={chip.remover}
              className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent text-texto-fraco transicao [@media(any-hover:hover)]:hover:text-texto"
            >
              <X aria-hidden="true" focusable="false" size={11} />
            </button>
          </motion.span>
        ))}
      </AnimatePresence>

      {aberto && (
        <div
          id={`${id}-painel`}
          role="group"
          aria-label="Filtros da Mesa"
          className="surge-popover absolute top-full left-0 z-20 mt-2 max-h-[calc(100dvh-10rem)] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto rounded-painel border border-borda-cartao bg-superficie p-4 text-texto shadow-cartao-alta max-sm:fixed max-sm:inset-x-3 max-sm:top-auto max-sm:bottom-3 max-sm:z-40 max-sm:mt-0 max-sm:max-h-[70dvh] max-sm:w-auto"
        >
          <div className="mb-3">
            <label htmlFor={`${id}-resp`} className="etiqueta mb-1.5 block text-texto-fraco">
              Responsável
            </label>
            <Combobox
              id={`${id}-resp`}
              valor={filtros.responsavel ?? ""}
              buscaPlaceholder="Buscar pessoa…"
              opcoes={[
                { valor: "", rotulo: "Todos" },
                { valor: "meus", rotulo: "Meus cards" },
                { valor: "sem_responsavel", rotulo: "Sem responsável", avatar: null },
                ...membros.map((m) => ({ valor: m.id, rotulo: m.nome, avatar: m.nome, avatarId: m.id, avatarVersao: m.avatar_versao })),
              ]}
              aoMudar={(v) => aoMudar({ ...filtros, responsavel: v || null })}
            />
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

          <Grupo titulo="Situação do prazo">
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

          <Grupo titulo="Atividade">
            <Opcao nome={`${id}-atividade`} marcada={!filtros.atividade} aoMudar={() => aoMudar({ ...filtros, atividade: null })}>
              Qualquer
            </Opcao>
            {FAIXAS_DE_ATIVIDADE.map((f) => (
              <Opcao
                key={f}
                nome={`${id}-atividade`}
                marcada={filtros.atividade === f}
                aoMudar={() => aoMudar({ ...filtros, atividade: f })}
              >
                {ROTULO_ATIVIDADE[f]}
              </Opcao>
            ))}
            <p className="m-0 mt-1 text-xs text-texto-fraco">
              Atividade é qualquer mudança no card ou no que está nele. Card encerrado não conta como parado.
            </p>
          </Grupo>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-borda pt-3">
            <Button
              variante="fantasma"
              tamanho="compacto"
              disabled={total === 0}
              onClick={() => aoMudar({ ...filtros, prioridades: [], etiquetas: [], prazos: [], responsavel: null, atividade: null })}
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
            {rodapeNoCelular && <span className="sm:hidden">{rodapeNoCelular}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
