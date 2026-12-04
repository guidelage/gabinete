import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useAbrirParaCima } from "../../lib/abrir-para-cima";
import { cn } from "../../lib/cn";

const MESES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];
const DIAS_CURTOS = ["D", "S", "T", "Q", "Q", "S", "S"];
const DIAS_LONGOS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

export interface Dia {
  a: number;
  m: number; // 0 a 11
  d: number;
}

/** "2027-03-09" -> {a, m, d}; qualquer outra coisa -> null. */
export function lerData(iso: string): Dia | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
  return { a: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
}

export function paraIso(dia: Dia): string {
  return `${String(dia.a).padStart(4, "0")}-${String(dia.m + 1).padStart(2, "0")}-${String(dia.d).padStart(2, "0")}`;
}

function somar(dia: Dia, dias: number): Dia {
  const d = new Date(dia.a, dia.m, dia.d + dias);
  return { a: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
}

function somarMeses(dia: Dia, meses: number): Dia {
  const alvo = new Date(dia.a, dia.m + meses, 1);
  const ultimo = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate();
  return { a: alvo.getFullYear(), m: alvo.getMonth(), d: Math.min(dia.d, ultimo) };
}

const igual = (x: Dia | null, y: Dia | null) => x !== null && y !== null && x.a === y.a && x.m === y.m && x.d === y.d;

function dataBr(dia: Dia): string {
  return `${String(dia.d).padStart(2, "0")}/${String(dia.m + 1).padStart(2, "0")}/${dia.a}`;
}

function hojeLocal(): Dia {
  const h = new Date();
  return { a: h.getFullYear(), m: h.getMonth(), d: h.getDate() };
}

interface DatePickerProps {
  /** Id do botão: o `<Label htmlFor>` da tela aponta para ele. */
  id: string;
  /** "AAAA-MM-DD" ou "" (sem data). */
  valor: string;
  aoMudar: (valor: string) => void;
  placeholder?: string;
  desabilitado?: boolean;
  ariaLabel?: string;
  /** Troca o "hoje" (testes). */
  hoje?: () => Dia;
  className?: string;
}

/**
 * Seletor de data em popover, em português: calendário mensal com a semana começando no domingo, o dia de hoje
 * marcado, "Hoje" e "Limpar". Teclado: setas movem o dia (±1 e ±7), PageUp e PageDown trocam o mês, Home e End vão ao
 * começo e ao fim da semana, Enter escolhe, Esc fecha. O valor é a mesma string "AAAA-MM-DD" do <input type="date">.
 */
export function DatePicker({
  id,
  valor,
  aoMudar,
  placeholder = "Sem data",
  desabilitado = false,
  ariaLabel,
  hoje = hojeLocal,
  className,
}: DatePickerProps) {
  const [aberto, setAberto] = useState(false);
  const [foco, setFoco] = useState<Dia>(() => lerData(valor) ?? hoje());
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const grade = useRef<HTMLDivElement>(null);
  const painel = useRef<HTMLDivElement>(null);
  const acima = useAbrirParaCima(aberto, botao, painel);
  const base = useId();
  const escolhido = lerData(valor);
  const hojeDia = hoje();

  function abrir() {
    if (desabilitado) return;
    setFoco(lerData(valor) ?? hoje());
    setAberto(true);
  }

  function fechar(devolverFoco: boolean) {
    setAberto(false);
    if (devolverFoco) botao.current?.focus();
  }

  function escolher(dia: Dia | null) {
    fechar(true);
    aoMudar(dia ? paraIso(dia) : "");
  }

  useEffect(() => {
    if (!aberto) return;
    const aoClicar = (e: MouseEvent) => {
      if (caixa.current && e.target instanceof Node && !caixa.current.contains(e.target)) setAberto(false);
    };
    document.addEventListener("mousedown", aoClicar);
    return () => document.removeEventListener("mousedown", aoClicar);
  }, [aberto]);

  // Foco no dia da vez ao abrir e a cada movimento do teclado.
  useEffect(() => {
    if (!aberto) return;
    grade.current?.querySelector<HTMLButtonElement>("button[tabindex='0']")?.focus();
  }, [aberto, foco]);

  function aoTeclar(e: React.KeyboardEvent<HTMLDivElement>) {
    const mover = (novo: Dia) => {
      e.preventDefault();
      setFoco(novo);
    };
    switch (e.key) {
      case "ArrowLeft":
        return mover(somar(foco, -1));
      case "ArrowRight":
        return mover(somar(foco, 1));
      case "ArrowUp":
        return mover(somar(foco, -7));
      case "ArrowDown":
        return mover(somar(foco, 7));
      case "PageUp":
        return mover(somarMeses(foco, -1));
      case "PageDown":
        return mover(somarMeses(foco, 1));
      case "Home":
        return mover(somar(foco, -new Date(foco.a, foco.m, foco.d).getDay()));
      case "End":
        return mover(somar(foco, 6 - new Date(foco.a, foco.m, foco.d).getDay()));
      case "Escape":
        e.preventDefault();
        e.stopPropagation(); // dentro de um <dialog>, o Esc fecha só o calendário
        return fechar(true);
    }
  }

  // 6 semanas, começando no domingo da semana do dia 1.
  const primeiro = new Date(foco.a, foco.m, 1);
  const inicio = somar({ a: foco.a, m: foco.m, d: 1 }, -primeiro.getDay());
  const semanas = Array.from({ length: 6 }, (_, s) => Array.from({ length: 7 }, (_, d) => somar(inicio, s * 7 + d)));

  return (
    <div ref={caixa} className={cn("relative", className)}>
      <button
        ref={botao}
        id={id}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={aberto}
        aria-controls={`${base}-painel`}
        aria-label={ariaLabel}
        disabled={desabilitado}
        onClick={() => (aberto ? fechar(false) : abrir())}
        className="flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-input border border-borda-campo bg-superficie px-3 text-left text-sm text-texto tabular-nums transicao disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span className={cn(!escolhido && "text-texto-fraco")}>{escolhido ? dataBr(escolhido) : placeholder}</span>
        <CalendarDays aria-hidden="true" focusable="false" size={14} className="shrink-0 text-texto-fraco" />
      </button>
      {aberto && (
        <div
          ref={painel}
          id={`${base}-painel`}
          role="dialog"
          aria-label="Escolher a data"
          onKeyDown={aoTeclar}
          className={cn(
            "surge-popover absolute left-0 z-30 w-72 rounded-painel border border-borda-cartao bg-superficie p-3 text-texto shadow-cartao-alta",
            acima ? "bottom-full mb-1 origin-bottom" : "top-full mt-1 origin-top",
          )}
        >
          <div className="mb-2 flex items-center justify-between">
            <button
              type="button"
              aria-label="Mês anterior"
              onClick={() => setFoco(somarMeses(foco, -1))}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-campo border border-transparent text-texto-fraco transicao hover:border-borda-campo hover:text-texto"
            >
              <ChevronLeft aria-hidden="true" focusable="false" size={16} />
            </button>
            <p aria-live="polite" className="m-0 font-display text-sm font-bold first-letter:uppercase">
              {MESES[foco.m]} de {foco.a}
            </p>
            <button
              type="button"
              aria-label="Próximo mês"
              onClick={() => setFoco(somarMeses(foco, 1))}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-campo border border-transparent text-texto-fraco transicao hover:border-borda-campo hover:text-texto"
            >
              <ChevronRight aria-hidden="true" focusable="false" size={16} />
            </button>
          </div>
          <div ref={grade} role="grid" aria-label={`${MESES[foco.m]} de ${foco.a}`}>
            <div role="row" className="grid grid-cols-7">
              {DIAS_CURTOS.map((d, i) => (
                <span
                  key={i}
                  role="columnheader"
                  title={DIAS_LONGOS[i]}
                  className="etiqueta py-1 text-center text-texto-fraco"
                >
                  <span aria-hidden="true">{d}</span>
                  <span className="sr-only">{DIAS_LONGOS[i]}</span>
                </span>
              ))}
            </div>
            {semanas.map((semana, s) => (
              <div key={s} role="row" className="grid grid-cols-7">
                {semana.map((dia) => {
                  const doMes = dia.m === foco.m;
                  const ehFoco = igual(dia, foco);
                  const ehEscolhido = igual(dia, escolhido);
                  const ehHoje = igual(dia, hojeDia);
                  return (
                    <span key={paraIso(dia)} role="gridcell" aria-selected={ehEscolhido}>
                      <button
                        type="button"
                        tabIndex={ehFoco ? 0 : -1}
                        aria-label={`${dia.d} de ${MESES[dia.m]} de ${dia.a}${ehHoje ? ", hoje" : ""}`}
                        aria-current={ehHoje ? "date" : undefined}
                        onClick={() => escolher(dia)}
                        className={cn(
                          "mx-auto flex size-9 cursor-pointer items-center justify-center rounded-campo border text-sm tabular-nums transicao",
                          ehEscolhido
                            ? "border-primaria bg-primaria font-bold text-sobre-primaria"
                            : "border-transparent hover:border-borda-campo",
                          !ehEscolhido && !doMes && "text-texto-fraco",
                          !ehEscolhido && ehHoje && "border-borda-campo font-bold",
                        )}
                      >
                        {dia.d}
                      </button>
                    </span>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="mt-2 flex items-center justify-between border-t border-borda pt-2">
            <button
              type="button"
              onClick={() => escolher(null)}
              className="h-8 cursor-pointer rounded-campo border border-transparent bg-transparent px-2 text-sm font-semibold text-texto-fraco transicao hover:border-borda-campo hover:text-texto"
            >
              Limpar
            </button>
            <button
              type="button"
              onClick={() => escolher(hoje())}
              className="h-8 cursor-pointer rounded-campo border border-borda-campo bg-superficie px-3 text-sm font-semibold text-texto transicao hover:border-texto"
            >
              Hoje
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
