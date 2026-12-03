import { Menu, PanelLeftClose, PanelLeftOpen, Search, X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/cn";
import type { TemaEfetivo } from "../../tema";
import { useRegistrarComandos, useShell, type Comando } from "./comandos";
import { AppSwitcher } from "./app-switcher";
import { MarcaBase30 } from "./marca-base30";
import { ThemeToggle } from "./theme-toggle";

export interface ItemNavegacao {
  rotulo: string;
  href: string;
  atual: boolean;
  icone: LucideIcon;
  /** Roda antes da navegação por hash (ex.: escolher Quadro ou Tabela). */
  aoClicar?: () => void;
}

/** Item do menu que faz algo em vez de navegar (trocar de área, abrir Etiquetas ou Temas): um botão. */
export interface ItemAcao {
  rotulo: string;
  icone?: LucideIcon;
  aoClicar: () => void;
  /** A área em uso (aria-current). */
  atual?: boolean;
}

interface NomeModuloProps {
  base: string;
  /** "menu": sobre o azul-marinho do menu. "texto": sobre o fundo da página. */
  tom?: "menu" | "texto";
  /** O "30" só ganha destaque (ouro) no item ativo; nos outros fica discreto, em mono e cor secundária. */
  ativo?: boolean;
  className?: string;
}

/** Nome de módulo com o "30" mais discreto (Inter + JetBrains Mono em cor secundária): "Flow30", "Atende30". */
export function NomeModulo({ base, tom = "menu", ativo = false, className }: NomeModuloProps) {
  const cor =
    tom === "menu" ? (ativo ? "text-acento" : "text-sobre-menu-fraco") : ativo ? "text-texto" : "text-texto-fraco";
  return (
    <span className={className}>
      {base}
      <span className={cn("font-mono tabular-nums", cor)}>30</span>
    </span>
  );
}

interface ShellProps {
  temaEfetivo: TemaEfetivo;
  aoAlternarTema: () => void;
  /** Visões do Flow30 (Quadro, Tabela, Minha fila). Sem sessão, o menu nem aparece. */
  itensFlow?: ItemNavegacao[];
  /** Áreas (quadros) que a pessoa vê: trocar de área é um clique. */
  areas?: ItemAcao[];
  /** Configurações do quadro: Etiquetas (quem pode) e Temas. */
  configuracoes?: ItemAcao[];
  /** Trilha da página, do módulo para dentro: ["Flow30"]. O trecho que a tela define (a área) entra no fim. */
  trilha?: string[];
  /** Ações à direita da barra, depois do tema (o menu da conta). */
  acoes?: ReactNode;
  /** "larga" para o quadro da Mesa (até 1600px); o resto fica na largura de leitura. */
  largura?: "padrao" | "larga";
  children: ReactNode;
}

const ITEM_BASE =
  "flex h-10 w-full cursor-pointer items-center gap-3 border-0 border-l-4 bg-transparent px-4 text-left text-sm font-semibold no-underline transicao outline-offset-[-2px] focus-visible:outline-acento";

const ATIVO = "border-acento bg-menu-ativo text-sobre-menu";
const INATIVO = "border-transparent text-sobre-menu-fraco hover:bg-menu-ativo/60 hover:text-sobre-menu";

function iniciais(nome: string): string {
  const p = nome.trim().split(/\s+/).filter(Boolean);
  return ((p[0]?.[0] ?? "") + (p.length > 1 ? (p[p.length - 1]?.[0] ?? "") : (p[0]?.[1] ?? ""))).toUpperCase();
}

function ItemBotao({ item, recolhido, aoNavegar }: { item: ItemAcao; recolhido: boolean; aoNavegar?: () => void }) {
  const Icone = item.icone;
  return (
    <li>
      <button
        type="button"
        aria-current={item.atual ? "true" : undefined}
        title={recolhido ? item.rotulo : undefined}
        onClick={() => {
          item.aoClicar();
          aoNavegar?.();
        }}
        className={cn(ITEM_BASE, item.atual ? ATIVO : INATIVO)}
      >
        {Icone ? (
          <Icone aria-hidden="true" focusable="false" size={18} className="shrink-0" />
        ) : (
          <span
            aria-hidden="true"
            className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-campo border border-current text-[0.5625rem] leading-none font-bold"
          >
            {iniciais(item.rotulo)}
          </span>
        )}
        <span className={recolhido ? "sr-only" : "truncate"}>{item.rotulo}</span>
      </button>
    </li>
  );
}

function ItemMenu({
  item,
  recolhido,
  aninhado = false,
  aoNavegar,
}: {
  item: ItemNavegacao;
  recolhido: boolean;
  aninhado?: boolean;
  aoNavegar?: () => void;
}) {
  const Icone = item.icone;
  return (
    <li>
      <a
        href={item.href}
        aria-current={item.atual ? "page" : undefined}
        title={recolhido ? item.rotulo : undefined}
        onClick={() => {
          item.aoClicar?.();
          aoNavegar?.();
        }}
        className={cn(
          ITEM_BASE,
          item.atual ? ATIVO : INATIVO,
          aninhado && !recolhido && "pl-6",
        )}
      >
        <Icone aria-hidden="true" focusable="false" size={18} className="shrink-0" />
        <span className={recolhido ? "sr-only" : "truncate"}>{item.rotulo}</span>
      </a>
    </li>
  );
}

function Secao({ id, titulo, recolhido, children }: { id: string; titulo: string; recolhido: boolean; children: React.ReactNode }) {
  return (
    <>
      <p id={id} className={cn("etiqueta m-0 px-4 pt-4 pb-1.5 text-sobre-menu-fraco", recolhido && "sr-only")}>
        {titulo}
      </p>
      <ul aria-labelledby={id} className="m-0 list-none p-0">
        {children}
      </ul>
    </>
  );
}

function ConteudoMenu({
  itensFlow,
  areas,
  configuracoes,
  recolhido,
  aoNavegar,
}: {
  itensFlow: ItemNavegacao[];
  areas: ItemAcao[];
  configuracoes: ItemAcao[];
  recolhido: boolean;
  aoNavegar?: () => void;
}) {
  const base = useId();
  const nav = aoNavegar ? { aoNavegar } : {};
  return (
    <>
      <Secao id={`${base}-visoes`} titulo="Visões" recolhido={recolhido}>
        {itensFlow.map((i) => (
          <ItemMenu key={i.href + i.rotulo} item={i} recolhido={recolhido} {...nav} />
        ))}
      </Secao>
      {areas.length > 0 && (
        <Secao id={`${base}-areas`} titulo="Áreas" recolhido={recolhido}>
          {areas.map((a) => (
            <ItemBotao key={a.rotulo} item={a} recolhido={recolhido} {...nav} />
          ))}
        </Secao>
      )}
      {configuracoes.length > 0 && (
        <ul aria-label="Configurações do quadro" className="m-0 mt-auto list-none border-t border-sobre-menu-fraco/20 p-0 py-2">
          {configuracoes.map((c) => (
            <ItemBotao key={c.rotulo} item={c} recolhido={recolhido} {...nav} />
          ))}
        </ul>
      )}
    </>
  );
}

/** Fora de campo de texto: atalhos de uma tecla só valem quando a pessoa não está digitando. */
function digitando(alvo: EventTarget | null): boolean {
  return alvo instanceof HTMLElement && (alvo.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(alvo.tagName));
}

/**
 * Casca do app (Base30): menu lateral de 232px, recolhível para 64px (botão ou Ctrl+B), com o Flow30, os módulos que
 * vêm depois ("Em breve") e os utilitários; barra superior de 52px com a trilha, o gatilho da busca rápida (Ctrl+K), o
 * tema e a conta. Abaixo de 1024px o menu vira uma gaveta que abre pelo botão da barra. "Pular para o conteúdo" é o
 * primeiro foco. O estado recolhido não vai ao navegador (só o tema vai).
 */
export function Shell({
  temaEfetivo,
  aoAlternarTema,
  itensFlow = [],
  areas = [],
  configuracoes = [],
  trilha = [],
  acoes,
  largura = "padrao",
  children,
}: ShellProps) {
  const limite = largura === "larga" ? "max-w-[1600px]" : "max-w-7xl";
  const comMenu = itensFlow.length > 0;
  const { abrirPaleta, trecho } = useShell();
  const [recolhido, setRecolhido] = useState(false);
  const [gaveta, setGaveta] = useState(false);
  const idMenu = useId();
  const gavetaRef = useRef<HTMLDialogElement>(null);
  const botaoGaveta = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const el = gavetaRef.current;
    if (!el) return;
    if (!gaveta) {
      if (el.open) el.close();
      return;
    }
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
      botaoGaveta.current?.focus();
    };
  }, [gaveta]);

  // Ctrl+B recolhe e expande o menu (fora de campo de texto).
  useEffect(() => {
    if (!comMenu) return;
    const aoTeclar = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b" && !digitando(e.target)) {
        e.preventDefault();
        setRecolhido((v) => !v);
      }
    };
    document.addEventListener("keydown", aoTeclar);
    return () => document.removeEventListener("keydown", aoTeclar);
  }, [comMenu]);

  const comandos = useMemo<Comando[]>(
    () =>
      comMenu
        ? [
            {
              id: "shell-menu",
              rotulo: recolhido ? "Expandir o menu lateral" : "Recolher o menu lateral",
              grupo: "Tela",
              atalho: "Ctrl B",
              palavras: "sidebar barra lateral",
              executar: () => setRecolhido((v) => !v),
            },
          ]
        : [],
    [comMenu, recolhido],
  );
  useRegistrarComandos("shell", comandos);

  const migalhas = [...trilha, ...(trecho ? [trecho] : [])];

  return (
    <div className="min-h-screen bg-fundo text-texto lg:flex">
      <a
        href="#conteudo"
        className="sr-only rounded-campo bg-superficie px-3 py-2 text-texto focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50"
      >
        Pular para o conteúdo
      </a>

      {comMenu && (
        <aside
          className={cn(
            "sticky top-0 hidden h-screen shrink-0 flex-col overflow-hidden bg-menu text-sobre-menu lg:flex",
            recolhido ? "largura-menu-curto" : "largura-menu",
          )}
        >
          <div className={cn("relative flex h-[52px] shrink-0 items-center border-b border-sobre-menu-fraco/20", recolhido ? "justify-center" : "justify-between pr-2 pl-4")}>
            <MarcaBase30 variante={recolhido ? "compacta" : "completa"} sobreMarca />
            {!recolhido && (
              <span className="flex items-center">
                <AppSwitcher className="static" painelClassName="inset-x-2" />
                <BotaoRecolher recolhido={recolhido} aoAlternar={() => setRecolhido(true)} controla={idMenu} />
              </span>
            )}
          </div>
          {recolhido && (
            <div className="flex justify-center border-b border-sobre-menu-fraco/20 py-1">
              <BotaoRecolher recolhido={recolhido} aoAlternar={() => setRecolhido(false)} controla={idMenu} />
            </div>
          )}
          <nav id={idMenu} aria-label="Principal" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <ConteudoMenu itensFlow={itensFlow} areas={areas} configuracoes={configuracoes} recolhido={recolhido} />
          </nav>
        </aside>
      )}

      {comMenu && (
        // Celular: o mesmo menu numa gaveta que vem da esquerda (dialog nativo: foco preso, Esc fecha).
        <dialog
          ref={gavetaRef}
          aria-label="Menu principal"
          onCancel={(e) => {
            e.preventDefault();
            setGaveta(false);
          }}
          onClick={(e) => {
            if (e.target === gavetaRef.current) setGaveta(false);
          }}
          className="gaveta-esquerda m-0 mr-auto h-dvh max-h-dvh w-[min(18rem,85vw)] flex-col overflow-hidden rounded-none border-0 bg-menu p-0 text-sobre-menu open:flex lg:hidden"
        >
          <div className="relative flex h-[52px] shrink-0 items-center justify-between border-b border-sobre-menu-fraco/20 pr-2 pl-4">
            <MarcaBase30 sobreMarca />
            <span className="flex items-center">
              <AppSwitcher className="static" painelClassName="inset-x-2" aoEscolher={() => setGaveta(false)} />
            <button
              type="button"
              aria-label="Fechar o menu"
              onClick={() => setGaveta(false)}
              className="inline-flex size-9 cursor-pointer items-center justify-center rounded-campo border border-transparent bg-transparent text-sobre-menu-fraco transicao hover:text-sobre-menu focus-visible:outline-acento"
            >
              <X aria-hidden="true" focusable="false" size={18} />
            </button>
            </span>
          </div>
          <nav aria-label="Principal (celular)" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {gaveta && (
              <ConteudoMenu
                itensFlow={itensFlow}
                areas={areas}
                configuracoes={configuracoes}
                recolhido={false}
                aoNavegar={() => setGaveta(false)}
              />
            )}
          </nav>
        </dialog>
      )}

      <div className="flex min-h-screen min-w-0 flex-1 flex-col overflow-x-clip">
        <header className="sticky top-0 z-10 flex h-[52px] shrink-0 items-center gap-3 border-b border-borda bg-superficie px-3 lg:px-6">
          {comMenu && (
            <button
              ref={botaoGaveta}
              type="button"
              aria-label="Abrir o menu"
              onClick={() => setGaveta(true)}
              className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-borda-campo bg-transparent text-texto-fraco transicao hover:border-texto hover:text-texto lg:hidden"
            >
              <Menu aria-hidden="true" focusable="false" size={18} />
            </button>
          )}
          {!comMenu && <MarcaBase30 />}
          {migalhas.length > 0 && (
            <nav aria-label="Trilha" className="min-w-0">
              <ol className="m-0 flex list-none items-center gap-1.5 p-0 text-sm text-texto-fraco">
                {migalhas.map((m, i) => (
                  <li key={`${m}-${i}`} className="flex min-w-0 items-center gap-1.5">
                    {i > 0 && (
                      <span aria-hidden="true" className="text-borda-campo">
                        /
                      </span>
                    )}
                    <span
                      aria-current={i === migalhas.length - 1 ? "page" : undefined}
                      className={cn("truncate", i === migalhas.length - 1 && "font-semibold text-texto")}
                    >
                      {/^(Flow|Atende|Fiscal|Radar|Eixo)30$/.test(m) ? <NomeModulo base={m.slice(0, -2)} tom="texto" ativo /> : m}
                    </span>
                  </li>
                ))}
              </ol>
            </nav>
          )}
          <div className="ml-auto flex items-center gap-2">
            {comMenu && (
              <button
                type="button"
                onClick={abrirPaleta}
                aria-label="Busca rápida (Ctrl K)"
                title="Busca rápida (Ctrl K)"
                className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-input border border-borda-campo bg-superficie px-2.5 text-sm text-texto-fraco transicao hover:border-texto hover:text-texto"
              >
                <Search aria-hidden="true" focusable="false" size={16} />
                <span className="hidden sm:inline">Buscar</span>
                <kbd className="hidden rounded-campo border border-borda px-1.5 py-px font-mono text-[0.6875rem] sm:inline">Ctrl K</kbd>
              </button>
            )}
            <ThemeToggle efetivo={temaEfetivo} aoAlternar={aoAlternarTema} />
            {acoes}
          </div>
        </header>
        <main id="conteudo" tabIndex={-1} className={cn("mx-auto w-full min-w-0 flex-1 px-4 py-6 outline-none lg:px-6", limite)}>
          {children}
        </main>
      </div>
    </div>
  );
}

function BotaoRecolher({ recolhido, aoAlternar, controla }: { recolhido: boolean; aoAlternar: () => void; controla: string }) {
  const Icone = recolhido ? PanelLeftOpen : PanelLeftClose;
  const texto = recolhido ? "Expandir o menu (Ctrl B)" : "Recolher o menu (Ctrl B)";
  return (
    <button
      type="button"
      aria-label={texto}
      title={texto}
      aria-expanded={!recolhido}
      aria-controls={controla}
      onClick={aoAlternar}
      className="inline-flex size-9 cursor-pointer items-center justify-center rounded-campo border border-transparent bg-transparent text-sobre-menu-fraco transicao hover:bg-menu-ativo/60 hover:text-sobre-menu focus-visible:outline-acento"
    >
      <Icone aria-hidden="true" focusable="false" size={18} />
    </button>
  );
}
