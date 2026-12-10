import { useId, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type SyntheticEvent } from "react";

import { Textarea } from "../components/ui/campos";
import { OpcaoDePessoa } from "../components/ui/mencao";
import { cn } from "../lib/cn";
import type { Mencionavel } from "../mesa/api";
import { alvoDaMencao, filtrarMencionaveis, gatilhoDeMencao, inserirMencao } from "../mesa/mencoes";

export interface CampoMencoesProps {
  id: string;
  valor: string;
  maxLength: number;
  rows?: number;
  placeholder?: string;
  /** Quem a equipe pode marcar (membros ativos, com @handle quando já entraram). */
  pessoas: readonly Mencionavel[];
  aoMudar: (texto: string) => void;
  /** Chamado a cada pessoa escolhida na lista: quem usa a coloca nos envolvidos do card. */
  aoMarcar: (pessoa: Mencionavel) => void;
  /** Texto de ajuda sob o campo (o padrão fala dos envolvidos do protocolo). */
  dica?: string;
}

/**
 * Textarea com autocomplete de "@" (combobox ARIA 1.2: o foco fica no campo, a opção ativa vai em
 * `aria-activedescendant`). Digitar "@" abre os membros ativos filtrados por @handle ou nome; setas movem, Enter ou Tab
 * escolhem, Esc fecha só a lista (não o diálogo). A lógica pura é a mesma das menções do comentário (`mesa/mencoes.ts`).
 */
export function CampoMencoes({ id, valor, maxLength, rows = 4, placeholder, pessoas, aoMudar, aoMarcar, dica }: CampoMencoesProps) {
  const base = useId();
  const campo = useRef<HTMLTextAreaElement>(null);
  const cursorDepois = useRef<number | null>(null);
  const [cursor, setCursor] = useState(0);
  const [ativo, setAtivo] = useState(0);
  const [fechadoEm, setFechadoEm] = useState<number | null>(null);

  const gatilho = gatilhoDeMencao(valor, cursor);
  const sugestoes = gatilho !== null ? filtrarMencionaveis([...pessoas], gatilho.consulta) : [];
  const listaAberta = gatilho !== null && gatilho.inicio !== fechadoEm && sugestoes.length > 0;
  const indice = Math.min(ativo, Math.max(sugestoes.length - 1, 0));

  useLayoutEffect(() => {
    const pos = cursorDepois.current;
    const el = campo.current;
    if (pos === null || el === null) return;
    cursorDepois.current = null;
    el.setSelectionRange(pos, pos);
    setCursor(pos);
  }, [valor]);

  function lerCursor(e: SyntheticEvent<HTMLTextAreaElement>) {
    setCursor(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
  }

  function aoMudarTexto(e: ChangeEvent<HTMLTextAreaElement>) {
    const novo = e.target.value;
    const pos = e.target.selectionStart ?? novo.length;
    aoMudar(novo);
    setCursor(pos);
    setAtivo(0);
    const g = gatilhoDeMencao(novo, pos);
    if (g === null || g.consulta === "") setFechadoEm(null);
  }

  function escolher(p: Mencionavel | undefined) {
    if (!p || gatilho === null) return;
    const novo = inserirMencao(valor, gatilho, cursor, alvoDaMencao(p));
    cursorDepois.current = novo.cursor;
    aoMudar(novo.texto);
    aoMarcar(p);
    setAtivo(0);
    setFechadoEm(gatilho.inicio);
    campo.current?.focus();
  }

  function aoTeclar(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || !listaAberta) return;
    const n = sugestoes.length;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setAtivo((indice + 1) % n);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setAtivo((indice - 1 + n) % n);
    } else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
      e.preventDefault();
      escolher(sugestoes[indice]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // dentro do <dialog>, o Esc fecha só a lista
      if (gatilho !== null) setFechadoEm(gatilho.inicio);
    }
  }

  return (
    <div>
      <Textarea
        ref={campo}
        id={id}
        rows={rows}
        maxLength={maxLength}
        value={valor}
        placeholder={placeholder}
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={listaAberta}
        aria-controls={listaAberta ? `${base}-lista` : undefined}
        aria-activedescendant={listaAberta ? `${base}-op-${indice}` : undefined}
        aria-describedby={`${base}-dica`}
        onChange={aoMudarTexto}
        onKeyDown={aoTeclar}
        onKeyUp={lerCursor}
        onClick={lerCursor}
        onSelect={lerCursor}
      />
      {listaAberta && (
        <ul
          id={`${base}-lista`}
          role="listbox"
          aria-label="Pessoas da equipe"
          className="surge-popover m-0 mt-1 max-h-48 list-none overflow-y-auto rounded-painel border border-borda-cartao bg-superficie p-1 text-texto shadow-cartao-alta"
        >
          {sugestoes.map((p, i) => (
            <li
              key={p.id}
              id={`${base}-op-${i}`}
              role="option"
              aria-selected={i === indice}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => setAtivo(i)}
              onClick={() => escolher(p)}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-campo border border-transparent px-2 py-1.5 text-sm",
                i === indice && "border-borda-campo bg-trilho",
              )}
            >
              <OpcaoDePessoa pessoa={p} />
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="sr-only">
        {listaAberta ? `${sugestoes.length} ${sugestoes.length === 1 ? "pessoa" : "pessoas"}. Use as setas e Enter para escolher.` : ""}
      </p>
      <p id={`${base}-dica`} className="m-0 mt-1 text-xs text-texto-fraco">
        {dica ??
          "Digite @ e o nome ou o @handle para marcar quem acompanha o card; cada pessoa marcada entra nos envolvidos e recebe aviso no Sininho."}
      </p>
    </div>
  );
}
