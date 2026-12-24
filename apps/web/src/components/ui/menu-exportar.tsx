import { ChevronDown, Download, FileSpreadsheet, FileText, Presentation } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { cn } from "../../lib/cn";
import type { FormatoExportacao } from "../../lib/exportar";
import { variantesBotao } from "./button";

const ITENS: readonly { formato: FormatoExportacao; rotulo: string; Icone: typeof Download }[] = [
  { formato: "csv", rotulo: "CSV", Icone: FileSpreadsheet },
  { formato: "pdf", rotulo: "Relatório PDF", Icone: FileText },
  { formato: "pptx", rotulo: "Apresentação PPTX", Icone: Presentation },
];

interface OpcaoDeExportacao<F extends string> {
  formato: F;
  rotulo: string;
}

interface MenuExportarProps<F extends string> {
  /** O endereço de cada formato (na mesma origem). Formato ausente não aparece. */
  urls?: Partial<Record<FormatoExportacao, string>>;
  /** No lugar de `urls`: a escolha vira ação (quem chama confere antes de baixar). */
  opcoes?: readonly OpcaoDeExportacao<F>[];
  aoEscolher?: (formato: F) => void;
  /** Preparando o arquivo: o botão avisa e não abre. */
  ocupado?: boolean;
  desabilitado?: boolean;
  className?: string;
}

/**
 * Menu "Exportar" (disclosure: botão com aria-expanded e aria-controls). Cada item é um link `download` do BFF
 * (`Content-Disposition: attachment`). Esc e clique fora fecham e devolvem o foco ao botão.
 */
export function MenuExportar<F extends string = never>({ urls, opcoes, aoEscolher, ocupado = false, desabilitado = false, className }: MenuExportarProps<F>) {
  const [aberto, setAberto] = useState(false);
  const id = useId();
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!aberto) return;
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAberto(false);
        botao.current?.focus();
      }
    };
    const aoClicar = (e: MouseEvent) => {
      if (caixa.current && e.target instanceof Node && !caixa.current.contains(e.target)) setAberto(false);
    };
    document.addEventListener("keydown", aoTeclar);
    document.addEventListener("mousedown", aoClicar);
    return () => {
      document.removeEventListener("keydown", aoTeclar);
      document.removeEventListener("mousedown", aoClicar);
    };
  }, [aberto]);

  return (
    <div ref={caixa} className={cn("relative", className)}>
      <button
        ref={botao}
        type="button"
        aria-expanded={aberto}
        aria-controls={id}
        onClick={() => setAberto((v) => !v)}
        disabled={ocupado || desabilitado}
        aria-busy={ocupado}
        className={variantesBotao({ variante: "secundaria" })}
      >
        <Download aria-hidden="true" focusable="false" size={16} />
        {ocupado ? "Preparando…" : "Exportar"}
        <ChevronDown aria-hidden="true" focusable="false" size={14} />
      </button>
      {aberto && (
        <ul
          id={id}
          aria-label="Formatos de exportação"
          className="absolute right-0 z-30 m-0 mt-1.5 min-w-52 list-none space-y-0.5 rounded-campo border border-borda-cartao bg-superficie p-1 shadow-cartao"
        >
          {(opcoes ?? []).map((o) => (
            <li key={o.formato}>
              <button
                type="button"
                onClick={() => {
                  setAberto(false);
                  botao.current?.focus();
                  aoEscolher?.(o.formato);
                }}
                className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-campo px-2.5 text-left text-sm font-medium text-texto transicao [@media(any-hover:hover)]:hover:bg-trilho/70"
              >
                <FileSpreadsheet aria-hidden="true" focusable="false" size={15} className="text-texto-fraco" />
                {o.rotulo}
              </button>
            </li>
          ))}
          {ITENS.filter((i) => urls?.[i.formato] !== undefined).map(({ formato, rotulo, Icone }) => (
            <li key={formato}>
              <a
                href={urls?.[formato]}
                download
                onClick={() => setAberto(false)}
                className="flex h-9 items-center gap-2 rounded-campo px-2.5 text-sm font-medium text-texto no-underline transicao [@media(any-hover:hover)]:hover:bg-trilho/70"
              >
                <Icone aria-hidden="true" focusable="false" size={15} className="text-texto-fraco" />
                {rotulo}
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
