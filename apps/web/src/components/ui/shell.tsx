import { Menu, PanelLeftClose, PanelLeftOpen, X, type LucideIcon } from "lucide-react";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/cn";
import type { TemaEfetivo } from "../../tema";
import { useRegistrarComandos, useShell, type Comando } from "./comandos";
import { AppSwitcher } from "./app-switcher";
import { CommandButton } from "./command-button";
import { MarcaBase30 } from "./marca-base30";
import { ThemeToggle } from "./theme-toggle";

/** Item do menu que faz algo em vez de navegar (abrir Etiquetas ou Temas, ir a um módulo): um botão. */
export interface ItemAcao {
  rotulo: string;
  icone?: LucideIcon;
  /** Logo do módulo (ícone compacto): no lugar do ícone genérico. */
  marca?: ReactNode;
  aoClicar: () => void;
  /** O item em uso (aria-current). */
  atual?: boolean;
  /** Contador discreto alinhado à direita em tabular-nums. */
  contador?: number;
}

/** Item da navbar em pílulas da Central: um link de verdade. */
export interface ItemNavegacao {
  rotulo: string;
  href: string;
  atual?: boolean;
  marca?: ReactNode;
  icone?: LucideIcon;
}

interface NomeModuloProps {
  base: string;
  /** "menu": sobre o azul-marinho do menu. "texto": sobre o fundo da página. */
  tom?: "menu" | "texto";
  /** O "30" só ganha destaque (ouro) no item ativo; nos outros fica discreto, em mono e cor secundária. */
  ativo?: boolean;
  className?: string;
}

/** Nome de módulo com o "30" mais discreto (Inter + JetBrains Mono em cor secundária): "Flow30", "Disk30". */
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
  /** Com sessão: mostra o rail lateral enxuto (Central, Flow30, Disk30, visões do módulo e configurações). */
  comMenu?: boolean;
  /** Central (#/inicio): sem sidebar; topbar Fintech com a navbar em pílulas no centro. */
  central?: boolean;
  /** Os módulos da navbar em pílulas da Central. */
  navegacao?: ItemNavegacao[];
  /** Central no topo do rail. */
  inicio?: ItemAcao;
  /** Flow30 no rail (com a logo), acima do Disk30. */
  flow?: ItemAcao;
  /** Disk30 no rail (visível apenas para quem tem acesso: atendimento, chefia ou deputado). */
  atende?: ItemAcao;
  /** Visões do módulo ativo (Quadro, Tabela, Cronograma, Minha fila). */
  visoes?: ItemAcao[];
  /** Rodapé do rail: Etiquetas (quem pode) e Temas. */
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
        {item.marca ? (
          <span aria-hidden="true" className="inline-flex shrink-0">
            {item.marca}
          </span>
        ) : Icone ? (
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
  flow,
  atende,
  visoes,
  configuracoes,
  recolhido,
  aoNavegar,
}: {
  inicio?: ItemAcao | undefined;
  flow?: ItemAcao | undefined;
  atende?: ItemAcao | undefined;
  visoes: ItemAcao[];
  configuracoes: ItemAcao[];
  recolhido: boolean;
  aoNavegar?: () => void;
}) {
  const nav = aoNavegar ? { aoNavegar } : {};
  return (
    <>
      {(inicio || flow || atende) && (
        <div className="pt-2">
          <ul aria-label="Base30" className="m-0 flex list-none flex-col gap-0.5 p-0">
            {inicio && <ItemBotao item={inicio} recolhido={recolhido} {...nav} />}
            {flow && <ItemBotao item={flow} recolhido={recolhido} {...nav} />}
            {atende && <ItemBotao item={atende} recolhido={recolhido} {...nav} />}
          </ul>
        </div>
      )}
      {visoes.length > 0 && (
        <div className="pt-2">
          {!recolhido && (
            <p aria-hidden="true" className="etiqueta m-0 px-4 pt-1 pb-1.5 text-sobre-menu-fraco">
              Telas
            </p>
          )}
          <ul aria-label="Telas do módulo" className="m-0 flex list-none flex-col gap-0.5 p-0">
            {visoes.map((v) => (
              <ItemBotao key={v.rotulo} item={v} recolhido={recolhido} {...nav} />
            ))}
          </ul>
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

const MOLA_NAVBAR = { type: "spring" as const, stiffness: 420, damping: 34, mass: 0.7 };

/** Navbar horizontal em pílulas da Central: links de verdade, indicador ativo que desliza (`layoutId`) em mola. */
function NavbarPilulas({ itens }: { itens: ItemNavegacao[] }) {
  const reduzido = Boolean(useReducedMotion());
  return (
    <nav
      aria-label="Principal"
      className="max-w-full max-sm:order-last max-sm:col-span-2 max-sm:justify-self-stretch max-sm:overflow-x-auto"
    >
      <LayoutGroup id="navbar-central">
        <ul className="m-0 flex list-none items-center gap-1 rounded-pilula border border-borda-cartao bg-trilho p-1 max-sm:w-max max-sm:min-w-full max-sm:justify-center">
          {itens.map((item) => {
            const Icone = item.icone;
            return (
              <li key={item.rotulo}>
                <a
                  href={item.href}
                  aria-current={item.atual ? "page" : undefined}
                  className={cn(
                    "relative inline-flex h-9 items-center gap-2 rounded-pilula px-4 text-sm font-semibold whitespace-nowrap no-underline transicao active:scale-[0.97] motion-reduce:active:scale-100",
                    item.atual ? "text-texto" : "text-texto-fraco [@media(any-hover:hover)]:hover:text-texto",
                  )}
                >
                  {item.atual && (
                    <motion.span
                      layoutId="navbar-pilula-ativa"
                      aria-hidden="true"
                      transition={reduzido ? { duration: 0.01 } : MOLA_NAVBAR}
                      className="absolute inset-0 rounded-pilula border border-borda-cartao bg-superficie shadow-cartao"
                    />
                  )}
                  {item.marca ? (
                    <span aria-hidden="true" className="relative z-10 inline-flex">
                      {item.marca}
                    </span>
                  ) : (
                    Icone && <Icone aria-hidden="true" focusable="false" size={16} className="relative z-10" />
                  )}
                  <span className="relative z-10">{item.rotulo}</span>
                </a>
              </li>
            );
          })}
        </ul>
      </LayoutGroup>
    </nav>
  );
}

/**
 * Casca do app (Base30). Na Central (`central`): sem sidebar, topbar Fintech `1fr auto 1fr` (marca, navbar em pílulas,
 * busca rápida, tema e conta). Nos módulos: rail lateral enxuto de 232px, recolhível para 64px (botão ou Ctrl+B), com
 * Central, Flow30 (logo) acima do Disk30 (logo), as telas do módulo ativo e as configurações; abaixo de 1024px o rail
 * vira uma gaveta. "Pular para o conteúdo" é o primeiro foco. O estado recolhido não vai ao navegador.
 */
export function Shell({
  temaEfetivo,
  aoAlternarTema,
  comMenu = false,
  central = false,
  navegacao = [],
  inicio,
  flow,
  atende,
  visoes = [],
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
  const [gaveta, setGaveta] = useState(false);
  const idMenu = useId();
  const gavetaRef = useRef<HTMLDialogElement>(null);
  const botaoGaveta = useRef<HTMLButtonElement>(null);
  const comRail = comMenu && !central;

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

  // Ctrl+B recolhe e expande o rail (fora de campo de texto).
  useEffect(() => {
    if (!comRail) return;
    const aoTeclar = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b" && !digitando(e.target)) {
        e.preventDefault();
        setRecolhido((v) => !v);
      }
    };
    document.addEventListener("keydown", aoTeclar);
    return () => document.removeEventListener("keydown", aoTeclar);
  }, [comRail]);

  const comandos = useMemo<Comando[]>(
    () =>
      comRail
        ? [
            {
              id: "shell-menu",
              rotulo: recolhido ? "Expandir o menu lateral" : "Recolher o menu lateral",
              grupo: "Tela",
              atalho: "Ctrl B",
              palavras: "sidebar barra lateral rail",
              executar: () => setRecolhido((v) => !v),
            },
          ]
        : [],
    [comRail, recolhido],
  );
  useRegistrarComandos("shell", comandos);

  const migalhas = [...trilha, ...(trecho ? [trecho] : [])];

  const pular = (
    <a
      href="#conteudo"
      className="sr-only rounded-campo bg-superficie px-3 py-2 text-texto focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50"
    >
      Pular para o conteúdo
    </a>
  );

  if (central) {
    return (
      <div className="min-h-screen bg-fundo text-texto">
        {pular}
        <header className="sticky top-0 z-10 grid shrink-0 grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 border-b border-borda bg-superficie/95 px-3 py-2.5 backdrop-blur-sm sm:grid-cols-[1fr_auto_1fr] lg:px-6">
          <a
            href="#/inicio"
            aria-label="Ir para Início (Base30)"
            className="inline-flex w-fit items-center rounded-campo no-underline transicao"
          >
            <MarcaBase30 />
          </a>
          <NavbarPilulas itens={navegacao} />
          <div className="flex items-center justify-end gap-2">
            {comMenu && <CommandButton />}
            <ThemeToggle efetivo={temaEfetivo} aoAlternar={aoAlternarTema} />
            {acoes}
          </div>
        </header>
        <main
          id="conteudo"
          tabIndex={-1}
          className="visao-transicao mx-auto w-full min-w-0 max-w-7xl px-4 py-6 outline-none lg:px-6"
        >
          {children}
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-fundo text-texto lg:flex">
      {pular}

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
              flow={flow}
              atende={atende}
              visoes={visoes}
              configuracoes={configuracoes}
              recolhido={recolhido}
            />
          </nav>
          {/* O botão de recolher mora no rodapé: some a linha extra sob o logotipo. */}
          <div className={cn("shrink-0 border-t border-sobre-menu-fraco/20 py-1", recolhido ? "flex justify-center" : "px-2")}>
            <BotaoRecolher recolhido={recolhido} aoAlternar={() => setRecolhido((v) => !v)} controla={idMenu} />
          </div>
        </aside>
      )}

      {comMenu && (
        // Celular: o mesmo rail numa gaveta que vem da esquerda (dialog nativo: foco preso, Esc fecha).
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
                flow={flow}
                atende={atende}
                visoes={visoes}
                configuracoes={configuracoes}
                recolhido={false}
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
                      {/^(Flow|Disk|Fiscal|Radar|Eixo)30$/.test(m) ? <NomeModulo base={m.slice(0, -2)} tom="texto" ativo /> : m}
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
