import type { ReactNode } from "react";

import { cn } from "../../lib/cn";
import type { TemaEfetivo } from "../../tema";
import { ThemeToggle } from "./theme-toggle";

export interface ItemNavegacao {
  rotulo: string;
  href: string;
  atual: boolean;
}

interface ShellProps {
  temaEfetivo: TemaEfetivo;
  aoAlternarTema: () => void;
  /** Links entre as telas (só com sessão). A página atual leva aria-current="page". */
  navegacao?: ItemNavegacao[];
  /** Ações à direita do cabeçalho, depois do tema (ex.: "Sair"). */
  acoes?: ReactNode;
  /** "larga" para o quadro da Mesa (até 1600px); o resto fica na largura de leitura. */
  largura?: "padrao" | "larga";
  children: ReactNode;
}

/** Casca do app: "pular para o conteúdo" como primeiro foco, cabeçalho institucional enxuto e o <main>. */
export function Shell({ temaEfetivo, aoAlternarTema, navegacao, acoes, largura = "padrao", children }: ShellProps) {
  const limite = largura === "larga" ? "max-w-[1600px]" : "max-w-7xl";
  return (
    <div className="min-h-screen overflow-x-clip bg-fundo text-texto">
      <a
        href="#conteudo"
        className="sr-only rounded-campo bg-superficie px-3 py-2 text-texto focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
      >
        Pular para o conteúdo
      </a>
      <header className="border-b border-borda bg-superficie">
        <div className={cn("mx-auto flex flex-wrap items-center justify-between gap-3 px-4 py-3 lg:px-6", limite)}>
          <div className="flex items-center gap-3">
            {/* Faixa da marca: amarelo com azul-marinho, nunca amarelo sobre claro. */}
            <span aria-hidden="true" className="h-6 w-1.5 rounded-campo bg-destaque" />
            <div>
              <p className="etiqueta m-0 text-texto-fraco">Gabinete</p>
              <p className="m-0 text-base font-bold leading-tight">Mandato OS</p>
            </div>
          </div>
          {navegacao !== undefined && navegacao.length > 0 && (
            <nav aria-label="Principal" className="order-last w-full sm:order-none sm:w-auto">
              <ul className="m-0 flex list-none gap-1 p-0">
                {navegacao.map((item) => (
                  <li key={item.href}>
                    <a
                      href={item.href}
                      aria-current={item.atual ? "page" : undefined}
                      className={cn(
                        "inline-flex h-9 items-center rounded-campo border px-3 text-sm font-semibold no-underline transicao",
                        item.atual
                          ? "border-borda-campo bg-fundo text-texto"
                          : "border-transparent text-texto-fraco hover:text-texto",
                      )}
                    >
                      {item.rotulo}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          )}
          <div className="flex items-center gap-2">
            <ThemeToggle efetivo={temaEfetivo} aoAlternar={aoAlternarTema} />
            {acoes}
          </div>
        </div>
      </header>
      <main id="conteudo" tabIndex={-1} className={cn("mx-auto px-4 py-6 outline-none lg:px-6", limite)}>
        {children}
      </main>
    </div>
  );
}
