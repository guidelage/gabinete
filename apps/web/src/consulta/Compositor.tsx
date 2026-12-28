import { ArrowUp, FolderOpen, Paperclip } from "lucide-react";
import { useId, useRef } from "react";

import { Dica } from "../components/ui/Dica";
import { cn } from "../lib/cn";
import type { AnexoDaMensagem, FontesDaPesquisa } from "./api";
import { ChipDeAnexo } from "./Mensagens";
import { PopoverFontes } from "./PopoverFontes";

interface Props {
  /** O rascunho vive na tela: ela o esvazia no envio e o devolve se o envio falhar. */
  texto: string;
  aoMudarTexto: (texto: string) => void;
  enviando: boolean;
  /** Há anexo subindo (arquivo ou Drive): a mensagem não sai antes dele. */
  anexando: boolean;
  anexos: AnexoDaMensagem[];
  aoAnexar: (arquivo: File) => Promise<unknown>;
  aoRemoverAnexo: (id: string) => void;
  /** Abre o seletor da Pasta Raiz do Drive (PR #66). Sem a prop, o botão não aparece. */
  aoAnexarDoDrive?: (() => void) | undefined;
  aoEnviar: (texto: string) => void;
  fontes: FontesDaPesquisa;
  aoMudarFontes: (f: FontesDaPesquisa) => void;
  /** O servidor respondeu só com o gabinete por falta de IA conectada (aviso `ia_nao_configurada`). */
  semIa: boolean;
}

const ACEITA = ".pdf,.txt,.csv,.docx,image/png,image/jpeg,image/webp";
/** O teto do servidor. O campo não corta o texto (sem `maxLength`): a tela diz quanto passa e segura o envio. */
const LIMITE = 4000;

/**
 * Compositor flutuante: textarea que cresce com o texto (`field-sizing`, sem JS nem estilo inline), Enter envia e
 * Shift+Enter quebra a linha, anexo com chip removível e um único botão "Fontes" (popover de caixas) para onde procurar.
 */
export function Compositor({ texto, aoMudarTexto, enviando, anexando, anexos, aoAnexar, aoRemoverAnexo, aoAnexarDoDrive, aoEnviar, fontes, aoMudarFontes, semIa }: Props) {
  const id = useId();
  const entrada = useRef<HTMLInputElement>(null);
  const tamanho = texto.trim().length;
  const excesso = tamanho - LIMITE;
  const pode = tamanho >= 2 && excesso <= 0 && !enviando && !anexando;

  function enviar() {
    if (pode) aoEnviar(texto.trim());
  }

  return (
    <form
      aria-label="Enviar mensagem"
      onSubmit={(e) => {
        e.preventDefault();
        enviar();
      }}
      className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-2 rounded-painel border border-borda-cartao bg-cartao p-3 shadow-cartao"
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
        aria-invalid={excesso > 0}
        aria-describedby={excesso > 0 ? `${id}-excesso` : undefined}
        placeholder="Pergunte algo ao Base30…"
        onChange={(e) => aoMudarTexto(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            enviar();
          }
        }}
        className="field-sizing-content max-h-48 min-h-10 w-full resize-none rounded-campo border-0 bg-transparent px-1 py-2 text-base text-texto placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
      />
      {excesso > 0 && (
        <p id={`${id}-excesso`} data-excesso role="status" className="m-0 px-1 text-sm text-perigo tabular-nums">
          {tamanho} de {LIMITE} caracteres: apague {excesso} para enviar. Nada foi cortado.
        </p>
      )}
      {/* `relative`: no celular o popover de Fontes se ancora nesta linha e sobe por cima do texto, sem sair da tela. */}
      <div className="relative flex items-center justify-between gap-2">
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
              if (arquivo !== undefined) void aoAnexar(arquivo);
            }}
          />
          <Dica content="Anexar arquivo (PDF, imagem, TXT, CSV ou DOCX)">
            <button
              type="button"
              aria-label="Anexar arquivo"
              disabled={anexando || anexos.length >= 5}
              onClick={() => entrada.current?.click()}
              className="inline-flex size-9 cursor-pointer items-center justify-center rounded-campo border border-borda-campo bg-superficie text-texto-fraco transicao active:scale-90 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:text-texto"
            >
              <Paperclip aria-hidden="true" focusable="false" size={16} />
            </button>
          </Dica>
          {aoAnexarDoDrive !== undefined && (
            <Dica content="Anexar documento da Pasta Raiz do Drive">
              <button
                type="button"
                aria-label="Anexar do Drive"
                disabled={anexando || anexos.length >= 5}
                onClick={aoAnexarDoDrive}
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-campo border border-borda-campo bg-superficie px-2.5 text-xs text-texto-fraco transicao active:scale-90 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:text-texto"
              >
                <FolderOpen aria-hidden="true" focusable="false" size={15} />
                Do Drive
              </button>
            </Dica>
          )}
          <PopoverFontes fontes={fontes} aoMudar={aoMudarFontes} semIa={semIa} />
          {anexando && (
            <span role="status" className="truncate text-xs text-texto-fraco">
              Anexando…
            </span>
          )}
        </div>
        <Dica content="Enviar (Enter)">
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
        </Dica>
      </div>
    </form>
  );
}
