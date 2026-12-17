import { ChevronLeft, ChevronRight, Menu, Plus, X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { useFecharFora } from "../../hooks/use-fechar-fora";
import { cn } from "../../lib/cn";
import type { TemaEfetivo } from "../../tema";
import { useRegistrarComandos, type Comando } from "./comandos";
import { CommandButton } from "./command-button";
import { MarcaBase30 } from "./marca-base30";
import { SeletorTema } from "./theme-toggle";
import { Tooltip } from "./Tooltip";

/** Item da sidebar: um link de verdade (`href`) ou um botão que faz algo (`aoClicar`: abrir Etiquetas, Temas, o chat). */
export interface ItemMenu {
  rotulo: string;
  icone: LucideIcon;
  href?: string;
  aoClicar?: () => void;
  /** O item em uso (aria-current). */
  atual?: boolean;
  /** Contador discreto alinhado à direita (ex.: protocolos pendentes), em tabular-nums. */
  contador?: number;
}

/** Seção da sidebar (Comando, Operação, Inteligência, Equipe & configurações). */
export interface GrupoMenu {
  titulo: string;
  itens: ItemMenu[];
}

/** Atalho do rodapé da sidebar (+ Demanda, + Protocolo), lado a lado numa linha só. */
export interface AtalhoMenu {
  /** O texto curto do botão (ex.: "+ Demanda"). */
  rotulo: string;
  /** O nome completo, dito pelo leitor de tela e pela dica (ex.: "Nova demanda"). Sem ele, vale o `rotulo`. */
  descricao?: string;
  aoClicar: () => void;
}

interface NomeModuloProps {
  base: string;
  /** "menu": sobre o azul-marinho do menu. "texto": sobre o fundo da página. */
  tom?: "menu" | "texto";
  /** O "30" só ganha destaque (ouro) no item ativo; nos outros fica discreto, em mono e cor secundária. */
  ativo?: boolean;
  /** false: sem o "30" (o Cockpit é "Cockpit", não "Cockpit30"). */
  sufixo?: boolean;
  className?: string;
}

/** Nome de módulo com o "30" mais discreto (Inter + JetBrains Mono em cor secundária): "Flow30", "Disk30". */
export function NomeModulo({ base, tom = "menu", ativo = false, sufixo = true, className }: NomeModuloProps) {
  const cor =
    tom === "menu" ? (ativo ? "text-acento" : "text-sobre-menu-fraco") : ativo ? "text-texto" : "text-texto-fraco";
  return (
    <span className={className}>
      {base}
      {sufixo && <span className={cn("font-mono tabular-nums", cor)}>30</span>}
    </span>
  );
}

interface ShellProps {
  temaEfetivo: TemaEfetivo;
  aoAlternarTema: () => void;
  /** Com sessão: sidebar única + topbar completa. Sem sessão: só a topbar enxuta (marca, tema). */
  comMenu?: boolean;
  /** Seções da sidebar, na ordem de exibição. */
  grupos?: GrupoMenu[];
  /** Atalhos rápidos do rodapé da sidebar (viram só ícones quando recolhida). */
  atalhos?: AtalhoMenu[];
  /** Título (ou breadcrumb) da página atual, à esquerda da topbar. */
  titulo?: string;
  /** Botão do chat (com o contador de não lidas), antes do sininho. */
  chat?: ReactNode;
  /** O sininho de notificações. */
  sininho?: ReactNode;
  /** O menu da conta (avatar): o único lugar do perfil, com Perfil, Temas e Sair. No fim da barra. */
  conta?: ReactNode;
  /** "larga" para o Flow30 (até 1600px, página do tamanho da janela e só o miolo rola); o resto fica na largura de leitura. */
  largura?: "padrao" | "larga" | "cheia";
  /** Recolhe a sidebar (só ícones) enquanto for true e restaura o estado anterior ao voltar a false. O botão da seta segue valendo. */
  recolherAuto?: boolean;
  children: ReactNode;
}

const ITEM_BASE =
  "relative flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-campo border-0 bg-transparent px-3 text-left text-sm font-medium no-underline transicao outline-offset-[-2px] focus-visible:outline-acento active:scale-[0.98]";

const ATIVO = "bg-menu-ativo font-semibold text-sobre-menu";
const INATIVO = "text-sobre-menu-fraco [@media(any-hover:hover)]:hover:bg-menu-ativo/55 [@media(any-hover:hover)]:hover:text-sobre-menu";

function ItemDoMenu({ item, recolhido, aoNavegar }: { item: ItemMenu; recolhido: boolean; aoNavegar?: () => void }) {
  const Icone = item.icone;
  const classe = cn(ITEM_BASE, recolhido && "justify-center px-0", item.atual ? ATIVO : INATIVO);
  const conteudo = (
    <>
      {item.atual && (
        // Filete do item ativo: barra reta e fina, solta do canto arredondado do botão (um `border-l` acompanharia o raio e viraria "(").
        <span
          aria-hidden="true"
          data-filete
          className="pointer-events-none absolute top-1/2 left-1 h-4 w-[3px] -translate-y-1/2 rounded-full bg-acento"
        />
      )}
      <Icone aria-hidden="true" focusable="false" size={17} className="shrink-0" />
      <span className={recolhido ? "sr-only" : "min-w-0 flex-1 truncate"}>{item.rotulo}</span>
      {item.contador !== undefined && item.contador > 0 && (
        <span
          data-contador
          aria-label={`${item.contador} pendentes`}
          className={cn(
            "shrink-0 rounded-campo bg-primaria px-1.5 text-[0.6875rem] leading-4 font-bold text-sobre-primaria tabular-nums",
            recolhido && "absolute top-0.5 right-1 px-1 text-[0.5625rem] leading-3",
          )}
        >
          {item.contador > 99 ? "99+" : item.contador}
        </span>
      )}
    </>
  );

  const el =
    item.href !== undefined ? (
      <a href={item.href} aria-current={item.atual ? "page" : undefined} onClick={() => aoNavegar?.()} className={classe}>
        {conteudo}
      </a>
    ) : (
      <button
        type="button"
        aria-current={item.atual ? "true" : undefined}
        onClick={() => {
          item.aoClicar?.();
          aoNavegar?.();
        }}
        className={classe}
      >
        {conteudo}
      </button>
    );

  return (
    <li className={cn("relative", recolhido ? "px-1.5" : "px-2")}>
      {recolhido ? (
        <Tooltip content={item.rotulo} side="right" className="w-full">
          {el}
        </Tooltip>
      ) : (
        el
      )}
    </li>
  );
}

function ConteudoMenu({
  grupos,
  atalhos,
  recolhido,
  aoNavegar,
}: {
  grupos: GrupoMenu[];
  atalhos: AtalhoMenu[];
  recolhido: boolean;
  aoNavegar?: () => void;
}) {
  const nav = aoNavegar ? { aoNavegar } : {};
  return (
    <>
      <nav aria-label="Menu principal" className="flex min-h-0 flex-1 flex-col overflow-y-auto py-1">
        {grupos.map((g) => (
          <div key={g.titulo} className="py-0.5">
            {recolhido ? (
              <hr aria-hidden="true" className="mx-3 mt-1 mb-1.5 border-0 border-t border-sobre-menu-fraco/20" />
            ) : (
              <p aria-hidden="true" className="etiqueta m-0 px-5 pt-1 pb-0.5 text-sobre-menu-fraco">
                {g.titulo}
              </p>
            )}
            <ul aria-label={g.titulo} className="m-0 flex list-none flex-col gap-0.5 p-0">
              {g.itens.map((item) => (
                <ItemDoMenu key={item.rotulo} item={item} recolhido={recolhido} {...nav} />
              ))}
            </ul>
          </div>
        ))}
      </nav>
      {atalhos.length > 0 && (
        <div className="shrink-0 border-t border-sobre-menu-fraco/20 py-2">
          {/* Ações rápidas numa linha só (lado a lado); recolhida, não cabem dois lado a lado e empilham como ícones. */}
          <ul
            aria-label="Atalhos rápidos"
            className={cn("m-0 flex list-none gap-1.5 p-0", recolhido ? "flex-col px-1.5" : "px-2")}
          >
            {atalhos.map((a) => {
              const nome = a.descricao ?? a.rotulo;
              return (
                <li key={a.rotulo} className="min-w-0 flex-1">
                  <Tooltip content={nome} side={recolhido ? "right" : "top"} className="w-full">
                    <button
                      type="button"
                      aria-label={nome}
                      onClick={() => {
                        a.aoClicar();
                        aoNavegar?.();
                      }}
                      className={cn(
                        "flex h-8 w-full cursor-pointer items-center rounded-campo border border-sobre-menu-fraco/30 bg-transparent text-[0.8125rem] font-semibold text-sobre-menu transicao focus-visible:outline-acento active:scale-[0.98] [@media(any-hover:hover)]:hover:bg-menu-ativo/70",
                        recolhido ? "justify-center px-0" : "gap-1.5 px-2",
                      )}
                    >
                      <Plus aria-hidden="true" focusable="false" size={15} className="shrink-0 text-acento" />
                      {!recolhido && <span className="min-w-0 flex-1 truncate text-left">{a.rotulo.replace(/^\+\s*/, "")}</span>}
                    </button>
                  </Tooltip>
                </li>
              );
            })}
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
 * Casca do app (Base30). UMA sidebar única, fixa e recolhível (232px; 64px recolhida por Ctrl+B ou pelo botão `‹ / ›` na
 * borda) em todas as telas com sessão: no topo só a marca Base30 (recolhida, só o ícone "B" centrado), depois as seções
 * (Comando, Operação, Inteligência, Equipe & configurações), e no rodapé os atalhos rápidos (+ Demanda e + Protocolo, lado
 * a lado). O perfil mora só na conta da topbar. A topbar é limpa: título da página à esquerda; no centro o
 * seletor de tema Claro | Escuro; à direita Buscar (Ctrl+K), Chat, Sininho e conta. Abaixo de 1024px a sidebar vira
 * uma gaveta. A árvore é a mesma em todas as rotas, então o sininho e o chat nunca remontam ao trocar de tela.
 * "Pular para o conteúdo" é o primeiro foco. O estado recolhido não vai ao navegador.
 */
export function Shell({
  temaEfetivo,
  aoAlternarTema,
  comMenu = false,
  grupos = [],
  atalhos = [],
  titulo,
  chat,
  sininho,
  conta,
  largura = "padrao",
  recolherAuto = false,
  children,
}: ShellProps) {
  const cheia = largura === "cheia";
  const limite = cheia ? "" : largura === "larga" ? "max-w-[1600px]" : "max-w-7xl";
  const ocupa = largura === "larga" || cheia;
  const [recolhido, setRecolhido] = useState(false);
  const antesDoAuto = useRef<boolean | null>(null);
  useEffect(() => {
    if (recolherAuto) {
      setRecolhido((atual) => {
        antesDoAuto.current ??= atual;
        return true;
      });
    } else if (antesDoAuto.current !== null) {
      setRecolhido(antesDoAuto.current);
      antesDoAuto.current = null;
    }
  }, [recolherAuto]);
  const [gaveta, setGaveta] = useState(false);
  const idMenu = useId();
  const gavetaRef = useRef<HTMLDialogElement>(null);
  const botaoGaveta = useRef<HTMLButtonElement>(null);
  const fecharForaDaGaveta = useFecharFora(() => setGaveta(false), gavetaRef);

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

  // Ctrl+B recolhe e expande a sidebar (fora de campo de texto).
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
              palavras: "sidebar barra lateral menu",
              executar: () => setRecolhido((v) => !v),
            },
          ]
        : [],
    [comMenu, recolhido],
  );
  useRegistrarComandos("shell", comandos);

  const pular = (
    <a
      href="#conteudo"
      className="sr-only rounded-campo bg-superficie px-3 py-2 text-texto focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50"
    >
      Pular para o conteúdo
    </a>
  );
  const TextoBotao = recolhido ? ChevronRight : ChevronLeft;

  return (
    <div className="min-h-screen bg-fundo text-texto lg:flex">
      {pular}

      {comMenu ? (
        <div className="hidden shrink-0 lg:block">
          {/* A seta mora num contêiner `sticky` da altura da tela, junto da sidebar: não sobe quando a página rola. */}
          <div data-seta-fixa className="sticky top-0 z-30 h-screen">
          <aside
            id={idMenu}
            className={cn(
              "flex h-screen flex-col overflow-hidden border-r border-borda bg-menu text-sobre-menu",
              recolhido ? "largura-menu-curto" : "largura-menu",
            )}
          >
            <div className={cn("flex h-13 shrink-0 items-center border-b border-sobre-menu-fraco/20", recolhido ? "justify-center" : "px-4")}>
              <a
                href="#/inicio"
                aria-label="Ir para a Central (Base30)"
                className="inline-flex shrink-0 items-center rounded-campo no-underline focus-visible:outline-acento"
              >
                <MarcaBase30 sobreMarca variante={recolhido ? "compacta" : "completa"} />
              </a>
            </div>
            <ConteudoMenu grupos={grupos} atalhos={atalhos} recolhido={recolhido} />
          </aside>
          <button
            type="button"
            aria-label={recolhido ? "Expandir o menu (Ctrl B)" : "Recolher o menu (Ctrl B)"}
            aria-expanded={!recolhido}
            aria-controls={idMenu}
            onClick={() => setRecolhido((v) => !v)}
            className="absolute top-[3.25rem] -right-3 z-30 inline-flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-borda-cartao bg-superficie text-texto-fraco shadow-cartao transicao focus-visible:outline-foco active:scale-[0.94] [@media(any-hover:hover)]:hover:text-texto"
          >
            <TextoBotao aria-hidden="true" focusable="false" size={14} />
          </button>
          </div>
        </div>
      ) : null}

      {comMenu ? (
        // Celular: a mesma sidebar numa gaveta que vem da esquerda (dialog nativo: foco preso, Esc fecha).
        <dialog
          ref={gavetaRef}
          aria-label="Menu principal (celular)"
          onCancel={(e) => {
            e.preventDefault();
            setGaveta(false);
          }}
          {...fecharForaDaGaveta}
          className="gaveta-esquerda m-0 mr-auto h-dvh max-h-dvh w-[min(18rem,85vw)] flex-col overflow-hidden rounded-none border-0 bg-menu p-0 text-sobre-menu open:flex lg:hidden"
        >
          <div className="relative flex h-13 shrink-0 items-center justify-between border-b border-sobre-menu-fraco/20 pr-2 pl-4">
            <MarcaBase30 sobreMarca />
            <button
              type="button"
              aria-label="Fechar o menu"
              onClick={() => setGaveta(false)}
              className="inline-flex size-9 cursor-pointer items-center justify-center rounded-campo border border-transparent bg-transparent text-sobre-menu-fraco transicao hover:text-sobre-menu focus-visible:outline-acento"
            >
              <X aria-hidden="true" focusable="false" size={18} />
            </button>
          </div>
          {gaveta && (
            <ConteudoMenu grupos={grupos} atalhos={atalhos} recolhido={false} aoNavegar={() => setGaveta(false)} />
          )}
        </dialog>
      ) : null}

      <div className={cn("flex min-w-0 flex-1 flex-col overflow-x-clip", ocupa ? "h-dvh" : "min-h-screen")}>
        <header className="sticky top-0 z-20 grid h-13 shrink-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 border-b border-borda bg-superficie/95 px-3 backdrop-blur-sm sm:gap-x-3 lg:grid-cols-[1fr_auto_1fr] lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
            {comMenu ? (
              <button
                ref={botaoGaveta}
                type="button"
                aria-label="Abrir o menu"
                onClick={() => setGaveta(true)}
                className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-borda-campo bg-transparent text-texto-fraco transicao hover:border-texto hover:text-texto lg:hidden"
              >
                <Menu aria-hidden="true" focusable="false" size={18} />
              </button>
            ) : (
              <a href="#/inicio" aria-label="Ir para a Central (Base30)" className="inline-flex w-fit shrink-0 items-center rounded-campo no-underline transicao">
                <MarcaBase30 />
              </a>
            )}
            {comMenu && titulo && (
              <p data-titulo-pagina className="m-0 hidden min-w-0 truncate font-display text-base font-bold tracking-tight text-texto sm:block">
                {titulo}
              </p>
            )}
          </div>
          <div data-zona="centro" className="flex items-center justify-center">
            <SeletorTema efetivo={temaEfetivo} aoAlternar={aoAlternarTema} />
          </div>
          <div data-zona="direita" className="flex min-w-0 items-center justify-end gap-1.5 sm:gap-2">
            {comMenu && <CommandButton />}
            {chat}
            {sininho}
            {conta}
          </div>
        </header>
        <main
          id="conteudo"
          tabIndex={-1}
          className={cn(
            "visao-transicao mx-auto w-full min-w-0 flex-1 outline-none",
            cheia ? "flex min-h-0 flex-col overflow-hidden p-0" : "px-4 py-6 lg:px-6",
            ocupa && !cheia && "flex min-h-0 flex-col overflow-y-auto py-4 lg:py-5",
            limite,
          )}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
