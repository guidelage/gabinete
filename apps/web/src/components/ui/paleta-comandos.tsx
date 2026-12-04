import { CornerDownLeft, Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { cn } from "../../lib/cn";
import { useShell, type Comando } from "./comandos";

/** Minúsculas e sem acento: "Atribuição" casa com "atribuicao". */
export function normalizar(texto: string): string {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Todas as palavras digitadas precisam aparecer no rótulo, no grupo ou nas palavras de apoio do comando. */
export function filtrarComandos(comandos: Comando[], consulta: string): Comando[] {
  const termos = normalizar(consulta).split(/\s+/).filter(Boolean);
  if (termos.length === 0) return comandos;
  return comandos.filter((c) => {
    const alvo = normalizar(`${c.rotulo} ${c.grupo} ${c.palavras ?? ""}`);
    return termos.every((t) => alvo.includes(t));
  });
}

const LIMITE = 60;

/**
 * Paleta de comandos (Ctrl+K ou Cmd+K) num <dialog> nativo: o navegador prende o foco e o Esc fecha. Setas movem, Enter
 * executa. A lista vem do que cada tela registrou (áreas, visões, novo card, tema, cards carregados).
 */
export function PaletaComandos() {
  const { comandos, paletaAberta, fecharPaleta } = useShell();
  const ref = useRef<HTMLDialogElement>(null);
  const entrada = useRef<HTMLInputElement>(null);
  const id = useId();
  const [consulta, setConsulta] = useState("");
  const [ativo, setAtivo] = useState(0);

  const achados = useMemo(() => filtrarComandos(comandos, consulta).slice(0, LIMITE), [comandos, consulta]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!paletaAberta) {
      if (el.open) el.close();
      return;
    }
    const origem = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConsulta("");
    setAtivo(0);
    if (!el.open) el.showModal();
    entrada.current?.focus();
    return () => {
      if (el.open) el.close();
      if (origem?.isConnected) origem.focus();
    };
  }, [paletaAberta]);

  useEffect(() => {
    document.getElementById(`${id}-${ativo}`)?.scrollIntoView?.({ block: "nearest" });
  }, [ativo, id]);

  function executar(c: Comando | undefined) {
    if (!c) return;
    fecharPaleta();
    c.executar();
  }

  function aoTeclar(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setAtivo((i) => Math.min(i + 1, achados.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setAtivo((i) => Math.max(i - 1, 0));
    } else if (e.key === "Home") {
      e.preventDefault();
      setAtivo(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setAtivo(Math.max(achados.length - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      executar(achados[ativo]);
    }
  }

  // Grupos na ordem em que aparecem; o índice corrido é o que as setas percorrem.
  const grupos: { nome: string; itens: { c: Comando; i: number }[] }[] = [];
  achados.forEach((c, i) => {
    let g = grupos.find((x) => x.nome === c.grupo);
    if (!g) {
      g = { nome: c.grupo, itens: [] };
      grupos.push(g);
    }
    g.itens.push({ c, i });
  });

  return (
    <dialog
      ref={ref}
      aria-label="Paleta de comandos"
      onCancel={(e) => {
        e.preventDefault();
        fecharPaleta();
      }}
      onClick={(e) => {
        if (e.target === ref.current) fecharPaleta(); // clique no véu
      }}
      className="surge-rapido m-0 mx-auto mt-[12vh] max-h-[70vh] w-[min(36rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-painel border border-borda-cartao bg-superficie p-0 text-texto shadow-cartao-alta open:flex backdrop:bg-veu/60"
    >
      <div className="flex items-center gap-2 border-b border-borda px-3">
        <Search aria-hidden="true" focusable="false" size={16} className="shrink-0 text-texto-fraco" />
        <input
          ref={entrada}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-lista`}
          aria-activedescendant={achados.length > 0 ? `${id}-${ativo}` : undefined}
          aria-label="Buscar comando, área ou card"
          autoComplete="off"
          spellCheck={false}
          placeholder="Buscar comando, área ou card…"
          value={consulta}
          onChange={(e) => {
            setConsulta(e.target.value);
            setAtivo(0);
          }}
          onKeyDown={aoTeclar}
          className="h-12 min-w-0 flex-1 border-0 bg-transparent text-base text-texto outline-none placeholder:text-texto-fraco"
        />
        <kbd className="rounded-campo border border-borda px-1.5 py-0.5 font-mono text-[0.6875rem] text-texto-fraco">Esc</kbd>
      </div>
      <ul id={`${id}-lista`} role="listbox" aria-label="Comandos" className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-2">
        {achados.length === 0 && <li className="px-3 py-6 text-center text-sm text-texto-fraco">Nada encontrado.</li>}
        {grupos.map((g) => (
          <li key={g.nome} role="presentation" className="mb-1">
            <p className="etiqueta m-0 px-3 pt-2 pb-1 text-texto-fraco">{g.nome}</p>
            <ul role="group" aria-label={g.nome} className="m-0 list-none p-0">
              {g.itens.map(({ c, i }) => (
                <li
                  key={c.id}
                  id={`${id}-${i}`}
                  role="option"
                  aria-selected={i === ativo}
                  onMouseMove={() => setAtivo(i)}
                  onClick={() => executar(c)}
                  className={cn(
                    "flex cursor-pointer items-center justify-between gap-3 rounded-campo border border-transparent px-3 py-2 text-sm",
                    i === ativo ? "border-borda-campo bg-trilho text-texto" : "text-texto",
                  )}
                >
                  <span className="min-w-0 truncate">{c.rotulo}</span>
                  {c.atalho ? (
                    <kbd className="shrink-0 rounded-campo border border-borda px-1.5 py-0.5 font-mono text-[0.6875rem] text-texto-fraco">
                      {c.atalho}
                    </kbd>
                  ) : i === ativo ? (
                    <CornerDownLeft aria-hidden="true" focusable="false" size={14} className="shrink-0 text-texto-fraco" />
                  ) : null}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <p className="m-0 flex gap-4 border-t border-borda px-3 py-2 text-xs text-texto-fraco">
        <span>
          <kbd className="font-mono">↑↓</kbd> mover
        </span>
        <span>
          <kbd className="font-mono">Enter</kbd> abrir
        </span>
      </p>
    </dialog>
  );
}
