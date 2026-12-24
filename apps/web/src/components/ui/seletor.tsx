import { Check, ChevronDown } from "lucide-react";
import {
  Children,
  Fragment,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { cn } from "../../lib/cn";
import { posicionarPainel } from "../../lib/posicionar-flutuante";
import { Avatar } from "./avatar";
import { normalizar } from "./paleta-comandos";

export interface OpcaoSeletor {
  valor: string;
  rotulo: string;
  desabilitada?: boolean;
  /** Presente: mostra o avatar com as iniciais deste nome (null = o ícone neutro de "sem responsável"). */
  avatar?: string | null;
  /** A foto da pessoa, quando ela tem: id e versão (sem isso, só as iniciais). */
  avatarId?: string | undefined;
  avatarVersao?: number | null | undefined;
  /** Texto de apoio só para a busca (sinônimos). */
  palavras?: string;
}

export interface SeletorProps {
  /** Id do gatilho: o `<Label htmlFor>` da tela aponta para ele. */
  id?: string | undefined;
  value: string | number;
  aoMudar: (valor: string) => void;
  /** As opções, escritas como `<option value>`; a alternativa é a lista pronta em `opcoes`. */
  children?: ReactNode;
  opcoes?: OpcaoSeletor[];
  /** Campo de busca no painel: para listas longas (municípios, zonas, pessoas, órgãos, candidatos). */
  buscavel?: boolean;
  buscaPlaceholder?: string;
  vazio?: string;
  /** Quando nenhuma opção tem o valor atual e a lista veio por `opcoes`. */
  placeholder?: string;
  disabled?: boolean | undefined;
  required?: boolean | undefined;
  "aria-label"?: string | undefined;
  "aria-describedby"?: string | undefined;
  "aria-invalid"?: boolean | undefined;
  className?: string | undefined;
}

/** O texto de um filho de `<option>` (string, número ou a lista deles que o JSX monta em `{a} · {b}`). */
function textoDe(no: ReactNode): string {
  if (typeof no === "string" || typeof no === "number") return String(no);
  if (Array.isArray(no)) return no.map(textoDe).join("");
  return "";
}

function opcoesDosFilhos(filhos: ReactNode): OpcaoSeletor[] {
  return Children.toArray(filhos).flatMap((filho) => {
    if (!isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>(filho)) return [];
    if (filho.type === Fragment) return opcoesDosFilhos(filho.props.children);
    const rotulo = textoDe(filho.props.children);
    return [{ valor: String(filho.props.value ?? rotulo), rotulo, desabilitada: filho.props.disabled === true }];
  });
}

const GATILHO =
  "flex h-10 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-input border border-borda-campo bg-superficie px-3 text-left text-base text-texto transicao " +
  "focus-visible:border-foco focus-visible:ring-2 focus-visible:ring-foco/25 focus-visible:outline-none aria-expanded:border-foco " +
  "aria-invalid:border-perigo disabled:cursor-not-allowed disabled:opacity-60 [@media(any-hover:hover)]:hover:border-texto-fraco";

/**
 * Lista suspensa do design system, no lugar do `<select>` nativo (nenhum popup do sistema operacional). Gatilho
 * `role="combobox"`, painel `role="listbox"` na top layer (Popover API: não é cortado por diálogo nem tabela).
 * Teclado: Enter, Espaço, setas, Home e End abrem; setas/Home/End movem; Enter ou Espaço escolhem; Esc fecha só o
 * painel; digitar salta para a opção (typeahead). Com `buscavel`, o foco vai para a busca, sem acento nem maiúscula.
 */
export function Seletor({
  id,
  value,
  aoMudar,
  children,
  opcoes: opcoesProntas,
  buscavel = false,
  buscaPlaceholder = "Buscar…",
  vazio = "Nada encontrado.",
  placeholder,
  disabled = false,
  required,
  className,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
}: SeletorProps) {
  const [aberto, setAberto] = useState(false);
  const [consulta, setConsulta] = useState("");
  const [ativo, setAtivo] = useState(-1);
  const gatilho = useRef<HTMLButtonElement>(null);
  const painel = useRef<HTMLDivElement>(null);
  const entrada = useRef<HTMLInputElement>(null);
  const digitado = useRef({ texto: "", ate: 0 });
  const base = useId();

  const opcoes = opcoesProntas ?? opcoesDosFilhos(children);
  const valor = String(value);
  // Como o <select> controlado do React: sem opção com o valor, vale a primeira (a menos que haja placeholder).
  const atual = opcoes.find((o) => o.valor === valor) ?? (placeholder === undefined ? opcoes[0] : undefined);
  const achadas = useMemo(() => {
    const termos = normalizar(consulta).split(/\s+/).filter(Boolean);
    if (termos.length === 0) return opcoes;
    return opcoes.filter((o) => {
      const alvo = normalizar(`${o.rotulo} ${o.palavras ?? ""}`);
      return termos.every((t) => alvo.includes(t));
    });
  }, [opcoes, consulta]);

  const idOpcao = (i: number) => `${base}-${i}`;
  const ativoId = aberto && achadas[ativo] ? idOpcao(ativo) : undefined;

  /** A próxima opção habilitada a partir de `de` (inclusive), andando no sentido dado; sem volta ao começo. */
  function habilitada(de: number, passo: 1 | -1): number {
    for (let i = de; i >= 0 && i < achadas.length; i += passo) if (!achadas[i]?.desabilitada) return i;
    return ativo;
  }

  function abrir(destino?: number) {
    if (disabled) return;
    setConsulta("");
    setAtivo(destino ?? Math.max(0, opcoes.findIndex((o) => o.valor === atual?.valor)));
    setAberto(true);
  }

  function fechar() {
    setAberto(false);
    digitado.current = { texto: "", ate: 0 };
  }

  function escolher(o: OpcaoSeletor | undefined) {
    if (!o || o.desabilitada) return;
    fechar();
    gatilho.current?.focus();
    if (o.valor !== valor) aoMudar(o.valor);
  }

  /** Typeahead: as letras digitadas em menos de 500 ms formam o começo do rótulo; a mesma letra repetida roda entre as iguais. */
  function saltar(tecla: string, de: number): number {
    const agora = Date.now();
    const texto = (agora < digitado.current.ate ? digitado.current.texto : "") + normalizar(tecla);
    digitado.current = { texto, ate: agora + 500 };
    const repetida = [...texto].every((c) => c === texto[0]);
    const prefixo = repetida ? texto.slice(0, 1) : texto;
    const inicio = repetida ? de + 1 : Math.max(de, 0);
    for (let n = 0; n < opcoes.length; n += 1) {
      const i = (inicio + n) % opcoes.length;
      const o = opcoes[i];
      if (o && !o.desabilitada && normalizar(o.rotulo).startsWith(prefixo)) return i;
    }
    return de;
  }

  function aoTeclar(e: KeyboardEvent) {
    if (disabled) return;
    const digitando = Date.now() < digitado.current.ate;
    const letra = !buscavel && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key !== " " || digitando);
    if (!aberto) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
        e.preventDefault();
        abrir(e.key === "Home" ? 0 : e.key === "End" ? opcoes.length - 1 : undefined);
      } else if (letra) {
        e.preventDefault();
        abrir(saltar(e.key, opcoes.findIndex((o) => o.valor === atual?.valor)));
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setAtivo((i) => habilitada(i + 1, 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setAtivo((i) => habilitada(i - 1, -1));
    } else if (e.key === "Home") {
      e.preventDefault();
      setAtivo(habilitada(0, 1));
    } else if (e.key === "End") {
      e.preventDefault();
      setAtivo(habilitada(achadas.length - 1, -1));
    } else if (letra) {
      e.preventDefault();
      // Fora do updater: o StrictMode o chama duas vezes, e `saltar` acumula o que foi digitado.
      setAtivo(saltar(e.key, ativo));
    } else if (e.key === "Enter" || (e.key === " " && !buscavel)) {
      e.preventDefault(); // também impede o clique que o navegador sintetizaria no botão
      escolher(achadas[ativo]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // dentro de um <dialog>, o Esc fecha só o painel, não a tela
      fechar();
      gatilho.current?.focus();
    } else if (e.key === "Tab") {
      fechar();
    }
  }

  const posicionar = useCallback(() => {
    if (painel.current && gatilho.current) posicionarPainel(painel.current, gatilho.current);
  }, []);

  useLayoutEffect(() => {
    if (!aberto) return;
    const p = painel.current;
    if (p && typeof p.showPopover === "function" && !p.matches(":popover-open")) p.showPopover();
    posicionar();
  }, [aberto, achadas.length, posicionar]);

  useEffect(() => {
    if (!aberto) return;
    if (buscavel) entrada.current?.focus();
    else gatilho.current?.focus(); // o Safari não foca botão no clique, e o teclado depende do foco
  }, [aberto, buscavel]);

  useEffect(() => {
    if (!aberto) return;
    const aoClicarFora = (e: MouseEvent) => {
      if (!(e.target instanceof Node)) return;
      if (!gatilho.current?.contains(e.target) && !painel.current?.contains(e.target)) fechar();
    };
    // Rolar a própria lista não move o gatilho: reposicionar ali zeraria a altura e faria a rolagem pular.
    const aoRolar = (e: Event) => {
      if (e.target instanceof Node && painel.current?.contains(e.target)) return;
      posicionar();
    };
    document.addEventListener("mousedown", aoClicarFora);
    window.addEventListener("scroll", aoRolar, true);
    window.addEventListener("resize", posicionar);
    return () => {
      document.removeEventListener("mousedown", aoClicarFora);
      window.removeEventListener("scroll", aoRolar, true);
      window.removeEventListener("resize", posicionar);
    };
  }, [aberto, posicionar]);

  useEffect(() => {
    if (ativoId) document.getElementById(ativoId)?.scrollIntoView?.({ block: "nearest" });
  }, [ativoId]);

  return (
    <>
      <button
        ref={gatilho}
        id={id}
        type="button"
        role="combobox"
        data-seletor=""
        value={atual?.valor ?? ""}
        aria-haspopup="listbox"
        aria-expanded={aberto}
        aria-controls={`${base}-lista`}
        aria-activedescendant={buscavel ? undefined : ativoId}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-required={required}
        disabled={disabled}
        onClick={() => (aberto ? fechar() : abrir())}
        onKeyDown={aoTeclar}
        className={cn(GATILHO, className)}
      >
        <span className="flex min-w-0 items-center gap-2">
          {atual?.avatar !== undefined && (
            <Avatar nome={atual.avatar} usuarioId={atual.avatarId} versao={atual.avatarVersao} decorativo />
          )}
          <span className={cn("truncate tabular-nums", !atual && "text-texto-fraco")}>{atual?.rotulo ?? placeholder ?? ""}</span>
        </span>
        <ChevronDown
          aria-hidden="true"
          focusable="false"
          size={14}
          strokeWidth={1.75}
          className={cn("shrink-0 text-texto-fraco transition-transform duration-150 motion-reduce:transition-none", aberto && "rotate-180")}
        />
      </button>
      {aberto && (
        <div
          ref={painel}
          popover="manual"
          data-painel-seletor=""
          // Dentro de um <label>, o clique numa opção ativaria o gatilho e reabriria o painel.
          onClick={(e) => e.preventDefault()}
          className="surge-popover fixed inset-auto z-50 m-0 flex w-max max-w-[min(24rem,calc(100vw-1rem))] origin-top flex-col overflow-hidden rounded-input border border-borda-cartao bg-superficie p-0 text-sm font-normal tracking-normal text-texto normal-case shadow-cartao-alta data-[lado=cima]:origin-bottom"
        >
          {buscavel && (
            <input
              ref={entrada}
              type="text"
              role="searchbox"
              aria-label={buscaPlaceholder}
              aria-controls={`${base}-lista`}
              aria-activedescendant={ativoId}
              autoComplete="off"
              spellCheck={false}
              placeholder={buscaPlaceholder}
              value={consulta}
              onChange={(e) => {
                setConsulta(e.target.value);
                setAtivo(0);
              }}
              onKeyDown={aoTeclar}
              className="h-9 w-full shrink-0 border-0 border-b border-borda bg-transparent px-3 text-sm text-texto outline-none placeholder:text-texto-fraco"
            />
          )}
          <ul
            id={`${base}-lista`}
            role="listbox"
            aria-label={ariaLabel ?? (buscavel ? buscaPlaceholder : "Opções")}
            className="m-0 max-h-64 min-h-0 list-none overflow-y-auto overscroll-contain p-1"
          >
            {achadas.length === 0 && <li className="px-3 py-3 text-center text-texto-fraco">{vazio}</li>}
            {achadas.map((o, i) => (
              <li
                key={o.valor}
                id={idOpcao(i)}
                role="option"
                data-valor={o.valor}
                aria-selected={o.valor === atual?.valor}
                aria-disabled={o.desabilitada || undefined}
                onMouseMove={() => !o.desabilitada && setAtivo(i)}
                // mousedown não tira o foco do gatilho (ou da busca) antes do clique chegar
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => escolher(o)}
                className={cn(
                  "flex min-h-8 cursor-pointer items-center gap-2 rounded-selo px-2.5 py-1.5 tabular-nums",
                  i === ativo && "bg-selecao",
                  o.valor === atual?.valor && "font-semibold",
                  o.desabilitada && "cursor-not-allowed opacity-50",
                )}
              >
                {o.avatar !== undefined && (
                  <Avatar nome={o.avatar} usuarioId={o.avatarId} versao={o.avatarVersao} decorativo />
                )}
                <span className="min-w-0 flex-1 truncate">{o.rotulo}</span>
                <Check
                  aria-hidden="true"
                  focusable="false"
                  size={14}
                  className={cn("shrink-0 text-sucesso", o.valor !== atual?.valor && "invisible")}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
