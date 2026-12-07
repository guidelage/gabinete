import { ChevronDown, Menu, PanelLeftClose, PanelLeftOpen, X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/cn";
import type { TemaEfetivo } from "../../tema";
import { useRegistrarComandos, useShell, type Comando } from "./comandos";
import { AppSwitcher } from "./app-switcher";
import { CommandButton } from "./command-button";
import { MarcaBase30 } from "./marca-base30";
import { ThemeToggle } from "./theme-toggle";

/** Item do menu que faz algo em vez de navegar (trocar de área, abrir Etiquetas ou Temas): um botão. */
export interface ItemAcao {
  rotulo: string;
  icone?: LucideIcon;
  aoClicar: () => void;
  /** A área em uso (aria-current). */
  atual?: boolean;
  /** Contador discreto alinhado à direita em tabular-nums (inspiração árvore lateral limpa). */
  contador?: number;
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
  /** Com sessão: mostra o menu lateral (início, áreas e configurações). As visões (Quadro, Tabela, Cronograma, Minha fila) moram nas abas do cabeçalho de cada tela. */
  comMenu?: boolean;
  /** Item principal de entrada do Base30 no topo da sidebar (Início -> #/inicio). */
  inicio?: ItemAcao;
  /** Módulo Atende30 na sidebar (visível apenas para quem tem acesso: atendimento, chefia ou deputado). */
  atende?: ItemAcao;
  /** Áreas (quadros) que a pessoa vê: trocar de área é um clique. */
  areas?: ItemAcao[];
  /** Configurações do quadro: Etiquetas (quem pode) e Temas. */
  configuracoes?: ItemAcao[];
  /** Trilha da página, do módulo para dentro: ["Flow30"]. O trecho que a tela define (a área) entra no fim. */
  trilha?: string[];
  /** Ações à direita da barra, depois do tema (o menu da conta). */
  acoes?: ReactNode;
  /** "larga" para o Flow30 (até 1600px, página do tamanho da janela e só o miolo rola); o resto fica na largura de leitura. */
  largura?: "padrao" | "larga";
  children: ReactNode;
}

const ITEM_BASE =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-campo border-0 border-l-4 bg-transparent px-3 text-left text-sm font-medium no-underline transicao outline-offset-[-2px] focus-visible:outline-acento active:scale-[0.98]";

/** Dica do item com o menu recolhido (CSS puro: o texto vem de data-rotulo, sem title nem JavaScript). */
const DICA = "dica-menu";

const ATIVO = "border-acento bg-menu-ativo font-semibold text-sobre-menu";
const INATIVO = "border-transparent text-sobre-menu-fraco [@media(any-hover:hover)]:hover:bg-menu-ativo/55 [@media(any-hover:hover)]:hover:text-sobre-menu";

function iniciais(nome: string): string {
  const p = nome.trim().split(/\s+/).filter(Boolean);
  return ((p[0]?.[0] ?? "") + (p.length > 1 ? (p[p.length - 1]?.[0] ?? "") : (p[0]?.[1] ?? ""))).toUpperCase();
}

function ItemBotao({ item, recolhido, aoNavegar }: { item: ItemAcao; recolhido: boolean; aoNavegar?: () => void }) {
  const Icone = item.icone;
  return (
    <li className={recolhido ? "px-1.5" : "px-2"}>
      <button
        type="button"
        aria-current={item.atual ? "true" : undefined}
        data-rotulo={recolhido ? item.rotulo : undefined}
        onClick={() => {
          item.aoClicar();
          aoNavegar?.();
        }}
        className={cn(ITEM_BASE, DICA, recolhido && "justify-center px-0", item.atual ? ATIVO : INATIVO)}
      >
        {Icone ? (
          <Icone aria-hidden="true" focusable="false" size={17} className="shrink-0" />
        ) : (
          <span
            aria-hidden="true"
            className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-campo border border-current/55 text-[0.5625rem] leading-none font-bold"
          >
            {iniciais(item.rotulo)}
          </span>
        )}
        <span className={recolhido ? "sr-only" : "min-w-0 flex-1 truncate"}>{item.rotulo}</span>
        {!recolhido && item.contador !== undefined && (
          <span aria-hidden="true" className="shrink-0 text-xs font-normal text-sobre-menu-fraco/85 tabular-nums">
            {item.contador}
          </span>
        )}
      </button>
    </li>
  );
}

function ConteudoMenu({
  inicio,
  atende,
  areas,
  configuracoes,
  recolhido,
  areasAbertas,
  aoAlternarAreas,
  aoNavegar,
}: {
  inicio?: ItemAcao | undefined;
  atende?: ItemAcao | undefined;
  areas: ItemAcao[];
  configuracoes: ItemAcao[];
  recolhido: boolean;
  areasAbertas: boolean;
  aoAlternarAreas: () => void;
  aoNavegar?: () => void;
}) {
  const base = useId();
  const nav = aoNavegar ? { aoNavegar } : {};
  const areaAtiva = areas.find((a) => a.atual);
  const listaExpandida = recolhido || areasAbertas;

  return (
    <>
      {(inicio || atende) && (
        <div className="pt-2">
          <ul aria-label="Base30" className="m-0 flex list-none flex-col gap-0.5 p-0">
            {inicio && <ItemBotao item={inicio} recolhido={recolhido} {...nav} />}
            {atende && <ItemBotao item={atende} recolhido={recolhido} {...nav} />}
          </ul>
        </div>
      )}
      {areas.length > 0 && (
        <div className="pt-2">
          {recolhido ? (
            <p id={`${base}-areas`} className="sr-only">
              Áreas
            </p>
          ) : (
            <button
              type="button"
              aria-expanded={areasAbertas}
              aria-controls={`${base}-areas-lista`}
              onClick={aoAlternarAreas}
              className="flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-2 text-left text-sobre-menu-fraco transicao hover:text-sobre-menu focus-visible:outline-acento"
            >
              <span id={`${base}-areas`} className="etiqueta m-0">
                Áreas
              </span>
              <span className="flex min-w-0 items-center gap-1.5">
                {!areasAbertas && areaAtiva && (
                  <span className="max-w-[7.5rem] truncate rounded-campo border border-acento/50 bg-menu-ativo px-1.5 py-0.5 text-[0.6875rem] font-semibold text-sobre-menu">
                    {areaAtiva.rotulo}
                  </span>
                )}
                <ChevronDown
                  aria-hidden="true"
                  focusable="false"
                  size={14}
                  className={cn("shrink-0 transition-transform duration-150", !areasAbertas && "-rotate-90")}
                />
              </span>
            </button>
          )}
          <div
            id={`${base}-areas-lista`}
            data-aberto={listaExpandida ? "true" : "false"}
            aria-hidden={!listaExpandida}
            inert={!listaExpandida}
            className="acordeao-grade"
          >
            <div className="acordeao-miolo">
              <ul aria-labelledby={`${base}-areas`} className="m-0 flex list-none flex-col gap-0.5 p-0">
                {areas.map((a) => (
                  <ItemBotao key={a.rotulo} item={a} recolhido={recolhido} {...nav} />
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}
      {configuracoes.length > 0 && (
        <div className="mt-auto border-t border-sobre-menu-fraco/20 py-2">
          {!recolhido && (
            <p aria-hidden="true" className="etiqueta m-0 px-4 pt-1 pb-1.5 text-sobre-menu-fraco">
              Configurações
            </p>
          )}
          <ul aria-label="Configurações do quadro" className="m-0 flex list-none flex-col gap-0.5 p-0">
            {configuracoes.map((c) => (
              <ItemBotao key={c.rotulo} item={c} recolhido={recolhido} {...nav} />
            ))}
          </ul>
        </div>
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
  comMenu = false,
  inicio,
  atende,
  areas = [],
  configuracoes = [],
  trilha = [],
  acoes,
  largura = "padrao",
  children,
}: ShellProps) {
  const limite = largura === "larga" ? "max-w-[1600px]" : "max-w-7xl";
  const ocupa = largura === "larga";
  const { trecho } = useShell();
  const [recolhido, setRecolhido] = useState(false);
  const [areasAbertas, setAreasAbertas] = useState(true);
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
            "sticky top-0 hidden h-screen shrink-0 flex-col overflow-hidden border-r border-sobre-menu-fraco/20 bg-menu text-sobre-menu lg:flex",
            recolhido ? "largura-menu-curto" : "largura-menu",
          )}
        >
          <div className={cn("relative flex h-[52px] shrink-0 items-center border-b border-sobre-menu-fraco/20", recolhido ? "justify-center" : "justify-between pr-2 pl-4")}>
            <a
              href="#/inicio"
              aria-label="Ir para Início (Base30)"
              className="inline-flex items-center rounded-campo no-underline transicao focus-visible:outline-acento"
            >
              <MarcaBase30 variante={recolhido ? "compacta" : "completa"} sobreMarca />
            </a>
            {!recolhido && <AppSwitcher className="static" painelClassName="inset-x-2" />}
          </div>
          <nav id={idMenu} aria-label="Principal" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <ConteudoMenu
              inicio={inicio}
              atende={atende}
              areas={areas}
              configuracoes={configuracoes}
              recolhido={recolhido}
              areasAbertas={areasAbertas}
              aoAlternarAreas={() => setAreasAbertas((v) => !v)}
            />
          </nav>
          {/* O botão de recolher mora no rodapé: some a linha extra sob o logotipo. */}
          <div className={cn("shrink-0 border-t border-sobre-menu-fraco/20 py-1", recolhido ? "flex justify-center" : "px-2")}>
            <BotaoRecolher recolhido={recolhido} aoAlternar={() => setRecolhido((v) => !v)} controla={idMenu} />
          </div>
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
            <a
              href="#/inicio"
              aria-label="Ir para Início (Base30)"
              onClick={() => setGaveta(false)}
              className="inline-flex items-center rounded-campo no-underline transicao focus-visible:outline-acento"
            >
              <MarcaBase30 sobreMarca />
            </a>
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
                inicio={inicio}
                atende={atende}
                areas={areas}
                configuracoes={configuracoes}
                recolhido={false}
                areasAbertas={areasAbertas}
                aoAlternarAreas={() => setAreasAbertas((v) => !v)}
                aoNavegar={() => setGaveta(false)}
              />
            )}
          </nav>
        </dialog>
      )}

      <div className={cn("flex min-w-0 flex-1 flex-col overflow-x-clip", ocupa ? "h-dvh" : "min-h-screen")}>
        <header className="sticky top-0 z-10 flex h-[52px] shrink-0 items-center gap-3 border-b border-borda bg-superficie px-3 lg:px-6">
          {comMenu && (
            <button
              ref={botaoGaveta}
              type="button"
              aria-label="Abrir o menu"
              onClick={() => setGaveta(true)}
              className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-borda-campo bg-transparent text-texto-fraco transicao hover:border-texto hover:text-texto max-lg:size-10 lg:hidden"
            >
              <Menu aria-hidden="true" focusable="false" size={18} />
            </button>
          )}
          {!comMenu && <MarcaBase30 />}
          {migalhas.length > 0 && (
            <nav aria-label="Trilha" className="min-w-0">
              <ol className="m-0 flex list-none items-center gap-1.5 p-0 text-sm text-texto-fraco">
                {migalhas.map((m, i) => (
                  <li
                    key={`${m}-${i}`}
                    className={cn("flex min-w-0 items-center gap-1.5", i < migalhas.length - 1 && "max-sm:hidden")}
                  >
                    {i > 0 && (
                      <span aria-hidden="true" className="text-texto-fraco max-sm:hidden">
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
            {comMenu && <CommandButton />}
            <ThemeToggle efetivo={temaEfetivo} aoAlternar={aoAlternarTema} />
            {acoes}
          </div>
        </header>
        <main
          id="conteudo"
          tabIndex={-1}
          className={cn(
            "visao-transicao mx-auto w-full min-w-0 flex-1 px-4 py-6 outline-none lg:px-6",
            ocupa && "flex min-h-0 flex-col overflow-y-auto py-4 lg:py-5",
            limite,
          )}
        >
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
      aria-expanded={!recolhido}
      aria-controls={controla}
      onClick={aoAlternar}
      data-rotulo={recolhido ? "Expandir o menu" : undefined}
      className={cn(
        "inline-flex h-9 cursor-pointer items-center gap-3 rounded-campo border border-transparent bg-transparent text-sm font-semibold text-sobre-menu-fraco transicao hover:bg-menu-ativo/60 hover:text-sobre-menu focus-visible:outline-acento",
        DICA,
        recolhido ? "w-10 justify-center" : "w-full px-2",
      )}
    >
      <Icone aria-hidden="true" focusable="false" size={18} />
      {!recolhido && (
        <>
          <span aria-hidden="true" className="min-w-0 flex-1 truncate text-left">
            Recolher
          </span>
          <kbd aria-hidden="true" className="rounded-campo border border-sobre-menu-fraco/25 px-1.5 py-px font-mono text-[0.6875rem] text-sobre-menu-fraco">
            Ctrl B
          </kbd>
        </>
      )}
    </button>
  );
}
