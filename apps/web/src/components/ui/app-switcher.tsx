import { Grip } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { cn } from "../../lib/cn";
import { ICONE_DO_MODULO, type IconeDeModulo } from "./icones-modulo";
import { Tooltip } from "./Tooltip";

interface ModuloBase30 {
  base: string;
  descricao: string;
  icone: IconeDeModulo;
  href?: string;
  /** Flow30, Disk30, CRM30, Fiscal30 e o Cockpit (só gestores) estão ativos; os demais ficam desativados com "Em breve". */
  ativo: boolean;
  /** Só aparece quando o seletor recebe `exibirCockpit` (Chefia e Deputado). */
  soGestor?: boolean;
  /** false: o nome não leva o "30" (Cockpit). */
  sufixo?: boolean;
}

/** O ecossistema Base30. Quem ainda não existe não vira rota: fica desativado, com "Em breve". */
export const MODULOS_BASE30: ModuloBase30[] = [
  { base: "Flow", descricao: "Gestão de demandas", icone: ICONE_DO_MODULO.Flow, href: "#/mesa", ativo: true },
  { base: "Disk", descricao: "Atendimento ao cidadão", icone: ICONE_DO_MODULO.Disk, href: "#/disk", ativo: true },
  { base: "CRM", descricao: "Base de cidadãos", icone: ICONE_DO_MODULO.CRM, href: "#/crm", ativo: true },
  { base: "Fiscal", descricao: "Fiscalização", icone: ICONE_DO_MODULO.Fiscal, href: "#/fiscal", ativo: true },
  { base: "Cockpit", descricao: "Visão executiva do mandato", icone: ICONE_DO_MODULO.Cockpit, href: "#/cockpit", ativo: true, soGestor: true, sufixo: false },
  { base: "Radar", descricao: "Legislativo", icone: ICONE_DO_MODULO.Radar, ativo: false },
  { base: "Eixo", descricao: "Iniciativas", icone: ICONE_DO_MODULO.Eixo, ativo: false },
];

interface AppSwitcherProps {
  className?: string;
  /** Posição e largura do painel (padrão: embaixo do botão, 16rem). No menu lateral, que corta o que passa da borda, vai de ponta a ponta do cabeçalho. */
  painelClassName?: string;
  /** Roda ao escolher o módulo ativo (ex.: fechar a gaveta do menu no celular). */
  aoEscolher?: () => void;
  /** Chefia e Deputado: o Cockpit entra na lista. Para as demais pessoas ele nem aparece. */
  exibirCockpit?: boolean;
}

/**
 * Seletor de módulos do Base30: um botão de grade 3×3 ao lado do logotipo que abre um painel curto com o Flow30 (em uso)
 * e os módulos planejados. Padrão *disclosure*: aria-expanded e aria-controls; Esc fecha e devolve o foco; clique fora
 * fecha. Posição só por classes (nada de style=).
 */
export function AppSwitcher({ className, painelClassName = "left-0 w-64", aoEscolher, exibirCockpit = false }: AppSwitcherProps) {
  const [aberto, setAberto] = useState(false);
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!aberto) return;
    const aoClicar = (e: MouseEvent) => {
      if (caixa.current && e.target instanceof Node && !caixa.current.contains(e.target)) setAberto(false);
    };
    document.addEventListener("mousedown", aoClicar);
    return () => document.removeEventListener("mousedown", aoClicar);
  }, [aberto]);

  return (
    <div
      ref={caixa}
      className={cn("relative", className)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && aberto) {
          e.preventDefault();
          e.stopPropagation();
          setAberto(false);
          botao.current?.focus();
        }
      }}
    >
      <Tooltip content="Módulos do Base30" side="bottom">
        <button
          ref={botao}
          type="button"
          aria-label="Módulos do Base30"
          aria-expanded={aberto}
          aria-controls={id}
          onClick={() => setAberto((v) => !v)}
          className="inline-flex size-9 cursor-pointer items-center justify-center rounded-campo border border-transparent bg-transparent text-sobre-menu-fraco transicao hover:bg-menu-ativo/60 hover:text-sobre-menu focus-visible:outline-acento aria-expanded:bg-menu-ativo aria-expanded:text-sobre-menu"
        >
          <Grip aria-hidden="true" focusable="false" size={18} />
        </button>
      </Tooltip>
      {aberto && (
        <div
          id={id}
          role="group"
          aria-label="Módulos do Base30"
          className={cn("surge-popover absolute top-full z-40 mt-1 rounded-painel border border-borda-cartao bg-superficie p-1 text-texto shadow-cartao-alta", painelClassName)}
        >
          <p className="etiqueta m-0 px-3 pt-2 pb-1 text-texto-fraco">Base30</p>
          <ul className="m-0 list-none p-0">
            {MODULOS_BASE30.filter((m) => !m.soGestor || exibirCockpit).map((m) => {
              const Icone = m.icone;
              const conteudo = (
                <>
                  <Icone aria-hidden="true" focusable="false" size={18} className="shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-display text-sm font-bold">
                      {m.base}
                      {m.sufixo !== false && <span className="font-mono text-texto-fraco tabular-nums">30</span>}
                    </span>
                    <span className="block truncate text-xs text-texto-fraco">{m.descricao}</span>
                  </span>
                  {!m.ativo && (
                    <span
                      aria-hidden="true"
                      className="etiqueta shrink-0 rounded-campo border border-borda-cartao px-1.5 py-px text-[0.625rem] text-texto-fraco"
                    >
                      Em breve
                    </span>
                  )}
                </>
              );
              return (
                <li key={m.base}>
                  {m.ativo && m.href ? (
                    <a
                      href={m.href}
                      onClick={() => {
                        setAberto(false);
                        aoEscolher?.();
                      }}
                      className="flex items-center gap-3 rounded-campo border-l-4 border-acento bg-trilho px-3 py-2 text-texto no-underline transicao [@media(any-hover:hover)]:hover:bg-selecao"
                    >
                      {conteudo}
                    </a>
                  ) : (
                    // Sem link e sem foco de propósito: o módulo ainda não existe, então não há rota para quebrar.
                    <span
                      aria-disabled="true"
                      className="flex cursor-default items-center gap-3 border-l-4 border-transparent px-3 py-2 text-texto-fraco opacity-80"
                    >
                      {conteudo}
                      <span className="sr-only">(em breve)</span>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
