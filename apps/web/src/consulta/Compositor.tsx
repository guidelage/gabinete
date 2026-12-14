import { ArrowUp, FolderOpen, Paperclip } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Select } from "../components/ui/campos";
import { Tooltip } from "../components/ui/Tooltip";
import { cn } from "../lib/cn";
import { ESCOPOS, ROTULO_ESCOPO, type AnexoDaMensagem, type Escopo } from "./api";
import { ChipDeAnexo } from "./Mensagens";

interface Props {
  enviando: boolean;
  escopo: Escopo;
  aoMudarEscopo: (e: Escopo) => void;
  anexos: AnexoDaMensagem[];
  aoAnexar: (arquivo: File) => Promise<void>;
  aoRemoverAnexo: (id: string) => void;
  /** Abre o seletor da Pasta Raiz do Drive (PR #66). Sem a prop, o botão não aparece. */
  aoAnexarDoDrive?: (() => void) | undefined;
  aoEnviar: (texto: string) => Promise<boolean>;
}

const ACEITA = ".pdf,.txt,.csv,.docx,image/png,image/jpeg,image/webp";

/**
 * Compositor flutuante: textarea que cresce com o texto (`field-sizing`, sem JS nem estilo inline), Enter envia e
 * Shift+Enter quebra a linha, anexo com chip removível e escolha de onde procurar.
 */
export function Compositor({ enviando, escopo, aoMudarEscopo, anexos, aoAnexar, aoRemoverAnexo, aoAnexarDoDrive, aoEnviar }: Props) {
  const id = useId();
  const [texto, setTexto] = useState("");
  const [anexando, setAnexando] = useState(false);
  const entrada = useRef<HTMLInputElement>(null);
  const pode = texto.trim().length >= 2 && !enviando;

  async function enviar() {
    if (!pode) return;
    if (await aoEnviar(texto.trim())) setTexto("");
  }

  return (
    <form
      aria-label="Enviar mensagem"
      onSubmit={(e) => {
        e.preventDefault();
        void enviar();
      }}
      className="mx-auto grid w-full max-w-3xl gap-2 rounded-painel border border-borda-cartao bg-cartao p-3 shadow-cartao"
    >
      {anexos.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label="Anexos desta mensagem">
          {anexos.map((a) => (
            <ChipDeAnexo key={a.id} anexo={a} aoRemover={() => aoRemoverAnexo(a.id)} />
          ))}
        </div>
      )}
      <label htmlFor={`${id}-texto`} className="sr-only">
        Pergunte algo ao Base30
      </label>
      <textarea
        id={`${id}-texto`}
        value={texto}
        rows={1}
        maxLength={4000}
        placeholder="Pergunte algo ao Base30…"
        onChange={(e) => setTexto(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void enviar();
          }
        }}
        className="field-sizing-content max-h-48 min-h-10 w-full resize-none border-0 bg-transparent px-1 py-2 text-base text-texto placeholder:text-texto-fraco focus-visible:outline-none"
      />
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <input
            ref={entrada}
            type="file"
            accept={ACEITA}
            className="sr-only"
            tabIndex={-1}
            aria-label="Escolher arquivo para anexar"
            onChange={(e) => {
              const arquivo = e.target.files?.[0];
              e.target.value = "";
              if (arquivo === undefined) return;
              setAnexando(true);
              void aoAnexar(arquivo).finally(() => setAnexando(false));
            }}
          />
          <Tooltip content="Anexar arquivo (PDF, imagem, TXT, CSV ou DOCX)">
            <button
              type="button"
              aria-label="Anexar arquivo"
              disabled={anexando || anexos.length >= 5}
              onClick={() => entrada.current?.click()}
              className="inline-flex size-9 cursor-pointer items-center justify-center rounded-campo border border-borda-campo bg-superficie text-texto-fraco transicao active:scale-90 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:text-texto"
            >
              <Paperclip aria-hidden="true" focusable="false" size={16} />
            </button>
          </Tooltip>
          {aoAnexarDoDrive !== undefined && (
            <Tooltip content="Anexar documento da Pasta Raiz do Drive">
              <button
                type="button"
                aria-label="Anexar do Drive"
                disabled={anexos.length >= 5}
                onClick={aoAnexarDoDrive}
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-campo border border-borda-campo bg-superficie px-2.5 text-xs text-texto-fraco transicao active:scale-90 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:text-texto"
              >
                <FolderOpen aria-hidden="true" focusable="false" size={15} />
                Do Drive
              </button>
            </Tooltip>
          )}
          <label className="flex min-w-0 items-center gap-2 text-xs text-texto-fraco">
            <span className="shrink-0">Procurar em</span>
            <Select value={escopo} onChange={(e) => aoMudarEscopo(e.target.value as Escopo)} className="h-9 min-w-0 py-0 text-sm">
              {ESCOPOS.map((e) => (
                <option key={e} value={e}>
                  {ROTULO_ESCOPO[e]}
                </option>
              ))}
            </Select>
          </label>
        </div>
        <Tooltip content="Enviar (Enter)">
          <button
            type="submit"
            aria-label="Enviar"
            disabled={!pode}
            className={cn(
              "inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-primaria bg-primaria text-sobre-primaria transicao active:scale-90 focus-visible:outline-2 focus-visible:outline-foco",
              "disabled:cursor-not-allowed disabled:opacity-50",
            )}
          >
            <ArrowUp aria-hidden="true" focusable="false" size={17} />
          </button>
        </Tooltip>
      </div>
    </form>
  );
}
