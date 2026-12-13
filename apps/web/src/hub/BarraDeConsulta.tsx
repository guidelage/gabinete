import { ArrowUp, Sparkles } from "lucide-react";
import { useId, useState } from "react";

import { Tooltip } from "../components/ui/Tooltip";
import { guardarPerguntaDaCentral } from "../consulta/conversas-util";

export const CHIPS_DA_CENTRAL = [
  "Quais demandas estão paradas?",
  "Resuma os atendimentos de hoje",
  "O que está na agenda desta semana?",
] as const;

/**
 * Pergunta rápida da Central: leva o texto para a Consulta30 (conversa nova, enviada ao abrir). O texto só passa pela
 * memória da página; nada vai para a URL, para o localStorage nem para o sessionStorage.
 */
export function BarraDeConsulta() {
  const id = useId();
  const [texto, setTexto] = useState("");

  function ir(pergunta: string) {
    const p = pergunta.trim();
    if (p.length < 2) return;
    guardarPerguntaDaCentral(p);
    window.location.hash = "#/consulta";
  }

  return (
    <section aria-label="Pergunte ao Base30" className="grid gap-2">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          ir(texto);
        }}
        className="flex items-center gap-2 rounded-painel border border-borda-cartao bg-cartao py-1.5 pr-1.5 pl-4 shadow-cartao transicao focus-within:border-texto-fraco"
      >
        <Sparkles aria-hidden="true" focusable="false" size={17} className="shrink-0 text-texto-fraco" />
        <label htmlFor={`${id}-pergunta`} className="sr-only">
          Pergunte algo ao Base30
        </label>
        <input
          id={`${id}-pergunta`}
          type="text"
          value={texto}
          maxLength={500}
          placeholder="Pergunte algo ao Base30..."
          autoComplete="off"
          onChange={(e) => setTexto(e.target.value)}
          className="h-10 min-w-0 flex-1 border-0 bg-transparent text-base text-texto placeholder:text-texto-fraco focus-visible:outline-none"
        />
        <Tooltip content="Perguntar na Consulta30">
          <button
            type="submit"
            aria-label="Perguntar"
            disabled={texto.trim().length < 2}
            className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-primaria bg-primaria text-sobre-primaria transicao active:scale-90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-foco"
          >
            <ArrowUp aria-hidden="true" focusable="false" size={17} />
          </button>
        </Tooltip>
      </form>
      <ul aria-label="Perguntas sugeridas" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
        {CHIPS_DA_CENTRAL.map((c) => (
          <li key={c}>
            <button
              type="button"
              onClick={() => ir(c)}
              className="cursor-pointer rounded-pilula border border-borda bg-transparent px-3 py-1 text-xs text-texto-fraco transicao active:scale-95 focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:text-texto"
            >
              {c}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
