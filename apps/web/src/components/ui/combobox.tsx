import { Check, ChevronsUpDown } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { useAbrirParaCima } from "../../lib/abrir-para-cima";
import { cn } from "../../lib/cn";
import { Avatar } from "./avatar";
import { normalizar } from "./paleta-comandos";

export interface OpcaoCombobox {
  valor: string;
  rotulo: string;
  /** Presente: mostra o avatar com as iniciais deste nome (null = o ícone neutro de "sem responsável"). */
  avatar?: string | null;
  /** A foto da pessoa, quando ela tem: id e versão (sem isso, só as iniciais). */
  avatarId?: string | undefined;
  avatarVersao?: number | null | undefined;
  /** Texto de apoio só para a busca (sinônimos). */
  palavras?: string;
}

interface ComboboxProps {
  /** Id do botão: o `<Label htmlFor>` da tela aponta para ele. */
  id: string;
  valor: string;
  opcoes: OpcaoCombobox[];
  aoMudar: (valor: string) => void;
  /** Quando nenhuma opção tem o `valor` atual. */
  placeholder?: string;
  buscaPlaceholder?: string;
  vazio?: string;
  desabilitado?: boolean;
  /** Nome acessível quando não há <Label>. */
  ariaLabel?: string;
  /** O painel entra no fluxo da página (empurra o que vem abaixo) em vez de flutuar: para dentro de painéis que rolam. */
  emLinha?: boolean;
  className?: string;
}

/**
 * Seletor pesquisável (padrão do shadcn/ui, sem biblioteca e sem style=): um botão `role="combobox"` abre um painel com
 * o campo de busca e a lista (`role="listbox"`). Teclado: Enter, Espaço ou seta para baixo abrem; setas movem; Enter
 * escolhe; Esc fecha e devolve o foco ao botão. Clique fora fecha. O avatar com iniciais acompanha cada pessoa.
 */
export function Combobox({
  id,
  valor,
  opcoes,
  aoMudar,
  placeholder = "Selecione",
  buscaPlaceholder = "Buscar…",
  vazio = "Nada encontrado.",
  desabilitado = false,
  ariaLabel,
  emLinha = false,
  className,
}: ComboboxProps) {
  const [aberto, setAberto] = useState(false);
  const [consulta, setConsulta] = useState("");
  const [ativo, setAtivo] = useState(0);
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const entrada = useRef<HTMLInputElement>(null);
  const painel = useRef<HTMLDivElement>(null);
  const acima = useAbrirParaCima(aberto && !emLinha, botao, painel);
  const base = useId();

  const atual = opcoes.find((o) => o.valor === valor);
  const achadas = useMemo(() => {
    const termos = normalizar(consulta).split(/\s+/).filter(Boolean);
    if (termos.length === 0) return opcoes;
    return opcoes.filter((o) => {
      const alvo = normalizar(`${o.rotulo} ${o.palavras ?? ""}`);
      return termos.every((t) => alvo.includes(t));
    });
  }, [opcoes, consulta]);

  function abrir() {
    if (desabilitado) return;
    setConsulta("");
    setAtivo(Math.max(0, opcoes.findIndex((o) => o.valor === valor)));
    setAberto(true);
  }

  function fechar(devolverFoco: boolean) {
    setAberto(false);
    if (devolverFoco) botao.current?.focus();
  }

  function escolher(o: OpcaoCombobox | undefined) {
    if (!o) return;
    fechar(true);
    if (o.valor !== valor) aoMudar(o.valor);
  }

  useEffect(() => {
    if (aberto) entrada.current?.focus();
  }, [aberto]);

  useEffect(() => {
    if (!aberto) return;
    const aoClicar = (e: MouseEvent) => {
      if (caixa.current && e.target instanceof Node && !caixa.current.contains(e.target)) setAberto(false);
    };
    document.addEventListener("mousedown", aoClicar);
    return () => document.removeEventListener("mousedown", aoClicar);
  }, [aberto]);

  useEffect(() => {
    if (aberto) document.getElementById(`${base}-${ativo}`)?.scrollIntoView?.({ block: "nearest" });
  }, [aberto, ativo, base]);

  function aoTeclarBotao(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      abrir();
    }
  }

  function aoTeclarBusca(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setAtivo((i) => Math.min(i + 1, achadas.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setAtivo((i) => Math.max(i - 1, 0));
    } else if (e.key === "Home") {
      e.preventDefault();
      setAtivo(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setAtivo(Math.max(achadas.length - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      escolher(achadas[ativo]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // dentro de um <dialog>, o Esc fecha só o painel, não a tela
      fechar(true);
    } else if (e.key === "Tab") {
      setAberto(false);
    }
  }

  return (
    <div ref={caixa} className={cn("relative", className)}>
      <button
        ref={botao}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={aberto}
        aria-controls={`${base}-lista`}
        aria-label={ariaLabel}
        disabled={desabilitado}
        onClick={() => (aberto ? fechar(false) : abrir())}
        onKeyDown={aoTeclarBotao}
        className="flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-input border border-borda-campo bg-superficie px-3 text-left text-sm text-texto transicao disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span className="flex min-w-0 items-center gap-2">
          {atual?.avatar !== undefined && (
            <Avatar nome={atual.avatar} usuarioId={atual.avatarId} versao={atual.avatarVersao} decorativo />
          )}
          <span className={cn("truncate", !atual && "text-texto-fraco")}>{atual ? atual.rotulo : placeholder}</span>
        </span>
        <ChevronsUpDown aria-hidden="true" focusable="false" size={14} className="shrink-0 text-texto-fraco" />
      </button>
      {aberto && (
        <div
          ref={painel}
          className={cn(
            "surge-popover w-full rounded-painel border border-borda-cartao bg-superficie text-texto shadow-cartao-alta",
            emLinha ? "mt-1" : acima ? "absolute bottom-full left-0 z-30 mb-1 min-w-56 origin-bottom" : "absolute top-full left-0 z-30 mt-1 min-w-56 origin-top",
          )}
        >
          <input
            ref={entrada}
            type="text"
            role="searchbox"
            aria-label={buscaPlaceholder}
            aria-controls={`${base}-lista`}
            aria-activedescendant={achadas.length > 0 ? `${base}-${ativo}` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder={buscaPlaceholder}
            value={consulta}
            onChange={(e) => {
              setConsulta(e.target.value);
              setAtivo(0);
            }}
            onKeyDown={aoTeclarBusca}
            className="h-9 w-full rounded-t-painel border-0 border-b border-borda bg-transparent px-3 text-sm text-texto outline-none placeholder:text-texto-fraco"
          />
          <ul id={`${base}-lista`} role="listbox" aria-label={ariaLabel ?? buscaPlaceholder} className="m-0 max-h-60 list-none overflow-y-auto p-1">
            {achadas.length === 0 && <li className="px-3 py-3 text-center text-sm text-texto-fraco">{vazio}</li>}
            {achadas.map((o, i) => (
              <li
                key={o.valor}
                id={`${base}-${i}`}
                role="option"
                aria-selected={o.valor === valor}
                onMouseMove={() => setAtivo(i)}
                // mousedown não tira o foco do campo antes do clique chegar
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => escolher(o)}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-campo border border-transparent px-2 py-1.5 text-sm",
                  i === ativo && "border-borda-campo bg-trilho",
                )}
              >
                {o.avatar !== undefined && (
                  <Avatar nome={o.avatar} usuarioId={o.avatarId} versao={o.avatarVersao} decorativo />
                )}
                <span className="min-w-0 flex-1 truncate">{o.rotulo}</span>
                {o.valor === valor && <Check aria-hidden="true" focusable="false" size={14} className="shrink-0 text-sucesso" />}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
