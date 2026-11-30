import type { ReactNode } from "react";

import type { TemaEfetivo } from "../../tema";
import { ThemeToggle } from "./theme-toggle";

interface ShellProps {
  temaEfetivo: TemaEfetivo;
  aoAlternarTema: () => void;
  /** Área à direita do cabeçalho (ex.: nome da pessoa e "Sair"). */
  acoes?: ReactNode;
  children: ReactNode;
}

/** Casca do app: "pular para o conteúdo" como primeiro foco, cabeçalho institucional enxuto e o <main>. */
export function Shell({ temaEfetivo, aoAlternarTema, acoes, children }: ShellProps) {
  return (
    <div className="min-h-screen bg-fundo text-texto">
      <a
        href="#conteudo"
        className="sr-only rounded-campo bg-superficie px-3 py-2 text-texto focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
      >
        Pular para o conteúdo
      </a>
      <header className="border-b border-borda bg-superficie">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            {/* Faixa da marca: amarelo com azul-marinho, nunca amarelo sobre claro. */}
            <span aria-hidden="true" className="h-6 w-1.5 rounded-campo bg-destaque" />
            <div>
              <p className="etiqueta m-0 text-texto-fraco">Gabinete</p>
              <p className="m-0 text-base font-bold leading-tight">Mandato OS</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <ThemeToggle efetivo={temaEfetivo} aoAlternar={aoAlternarTema} />
            {acoes}
          </div>
        </div>
      </header>
      <main id="conteudo" tabIndex={-1} className="mx-auto max-w-5xl px-4 py-8 outline-none">
        {children}
      </main>
    </div>
  );
}
