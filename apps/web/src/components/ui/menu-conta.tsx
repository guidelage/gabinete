import { LogOut, Monitor, Moon, Palette, Sun, UserPen } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";

import { cn } from "../../lib/cn";
import type { Escolha } from "../../tema";
import { Avatar } from "./avatar";
import { Badge } from "./badge";
import { Button } from "./button";
import { Tooltip } from "./Tooltip";

interface MenuContaProps {
  /** O nome que aparece em todo lugar (o de exibição, ou o institucional). */
  nome: string;
  /** O @handle da pessoa, sob o nome. Sem isso, não aparece. */
  handle?: string | undefined;
  /** Para a foto: o id da pessoa e a versão da foto (nulo = sem foto). */
  usuarioId?: string;
  avatarVersao?: number | null;
  areas: string[];
  papeis: string[];
  aoSair: () => void;
  saindo: boolean;
  /** Abre o painel Temas (modo e paleta). Sem isso, o item não aparece. */
  aoAbrirTemas?: () => void;
  /** Abre a gaveta de Perfil (a conta: foto, nome, @handle, áreas e papéis; senha e passkey). Sem isso, o item não aparece. */
  aoAbrirPerfil?: () => void;
  /** Seletor segmentado de modo (Sistema | Claro | Escuro) direto no menu da conta. */
  escolhaTema?: Escolha;
  aoMudarEscolhaTema?: (escolha: Escolha) => void;
}

const OPCOES_TEMA: readonly { valor: Escolha; rotulo: string; Icone: typeof Monitor }[] = [
  { valor: "sistema", rotulo: "Sistema", Icone: Monitor },
  { valor: "claro", rotulo: "Claro", Icone: Sun },
  { valor: "escuro", rotulo: "Escuro", Icone: Moon },
];

const MOLA_SEGMENTO = { type: "spring" as const, stiffness: 480, damping: 34, mass: 0.65 };

/**
 * Botão de avatar no cabeçalho que abre um painel com a conta (padrão "disclosure": botão com aria-expanded e
 * aria-controls). Esc ou clique fora fecham e devolvem o foco ao botão. Dentro: nome, @handle, seletor segmentado
 * Sistema | Claro | Escuro, áreas, papéis, os atalhos Perfil e Temas e o único "Sair" da tela.
 */
export function MenuConta({
  nome,
  handle,
  usuarioId,
  avatarVersao,
  areas,
  papeis,
  aoSair,
  saindo,
  aoAbrirTemas,
  aoAbrirPerfil,
  escolhaTema,
  aoMudarEscolhaTema,
}: MenuContaProps) {
  const [aberto, setAberto] = useState(false);
  const id = useId();
  const reduzido = Boolean(useReducedMotion());
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!aberto) return;
    const fechar = (devolverFoco: boolean) => {
      setAberto(false);
      if (devolverFoco) botao.current?.focus();
    };
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === "Escape") fechar(true);
    };
    const aoClicar = (e: MouseEvent) => {
      if (caixa.current && e.target instanceof Node && !caixa.current.contains(e.target)) fechar(false);
    };
    document.addEventListener("keydown", aoTeclar);
    document.addEventListener("mousedown", aoClicar);
    return () => {
      document.removeEventListener("keydown", aoTeclar);
      document.removeEventListener("mousedown", aoClicar);
    };
  }, [aberto]);

  return (
    <div ref={caixa} className="relative">
      <Tooltip content={nome} side="bottom">
        <button
          ref={botao}
          type="button"
          aria-expanded={aberto}
          aria-controls={`${id}-painel`}
          aria-label={`Conta de ${nome}`}
          onClick={() => setAberto((v) => !v)}
          className="inline-flex size-9 cursor-pointer items-center justify-center rounded-full border border-transparent transicao active:scale-[0.97] [@media(any-hover:hover)]:hover:border-borda-campo"
        >
          <Avatar nome={nome} tamanho="medio" usuarioId={usuarioId} versao={avatarVersao} decorativo />
        </button>
      </Tooltip>
      {aberto && (
        <div
          id={`${id}-painel`}
          className="surge-popover absolute top-full right-0 z-20 mt-2 w-72 origin-top-right rounded-painel border border-borda-cartao bg-superficie p-4 text-texto shadow-cartao-alta"
        >
          <div className="mb-3 flex items-center gap-3">
            <Avatar nome={nome} tamanho="medio" usuarioId={usuarioId} versao={avatarVersao} decorativo />
            <div className="min-w-0">
              <p className="m-0 font-semibold leading-tight">{nome}</p>
              {handle !== undefined && <p className="m-0 font-mono text-xs text-texto-fraco">@{handle}</p>}
            </div>
          </div>

          {escolhaTema !== undefined && aoMudarEscolhaTema && (
            <div className="mb-3 flex items-center justify-between gap-2 border-y border-borda py-2.5">
              <span id={`${id}-tema-rotulo`} className="text-sm font-medium text-texto">
                Tema
              </span>
              <div
                role="radiogroup"
                aria-labelledby={`${id}-tema-rotulo`}
                className="inline-flex items-center gap-0.5 rounded-input border border-borda bg-trilho p-0.5"
              >
                {OPCOES_TEMA.map(({ valor, rotulo, Icone }) => {
                  const selecionado = escolhaTema === valor;
                  return (
                    <Tooltip key={valor} content={rotulo} side="bottom">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={selecionado}
                        aria-label={rotulo}
                        onClick={() => aoMudarEscolhaTema(valor)}
                        className={cn(
                          "relative inline-flex h-7 w-8 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent text-texto-fraco transicao active:scale-[0.97]",
                          selecionado ? "text-texto" : "[@media(any-hover:hover)]:hover:text-texto",
                        )}
                      >
                        {selecionado && (
                          <motion.span
                            layoutId={`${id}-tema-ativo`}
                            transition={reduzido ? { duration: 0.01 } : MOLA_SEGMENTO}
                            aria-hidden="true"
                            className="absolute inset-0 rounded-campo border border-borda-cartao bg-superficie shadow-cartao"
                          />
                        )}
                        <Icone aria-hidden="true" focusable="false" size={14} className="relative z-10" />
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
            </div>
          )}

          <p className="etiqueta m-0 mb-1 text-texto-fraco">Áreas</p>
          <p className="m-0 mb-3 flex flex-wrap gap-1.5">
            {areas.length ? areas.map((a) => <Badge key={a}>{a}</Badge>) : <span className="text-sm text-texto-fraco">Nenhuma</span>}
          </p>
          <p className="etiqueta m-0 mb-1 text-texto-fraco">Papéis</p>
          <p className="m-0 mb-4 flex flex-wrap gap-1.5">
            {papeis.length ? papeis.map((p) => <Badge key={p}>{p}</Badge>) : <span className="text-sm text-texto-fraco">Nenhum</span>}
          </p>
          <div className="flex items-center justify-between gap-2 border-t border-borda pt-3">
            <span className="flex flex-col gap-1">
              {aoAbrirPerfil && (
                <button
                  type="button"
                  onClick={() => {
                    setAberto(false);
                    aoAbrirPerfil();
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left text-sm text-link underline underline-offset-2"
                >
                  <UserPen aria-hidden="true" focusable="false" size={14} />
                  Perfil
                </button>
              )}
              {aoAbrirTemas && (
                <button
                  type="button"
                  onClick={() => {
                    setAberto(false);
                    aoAbrirTemas();
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left text-sm text-link underline underline-offset-2"
                >
                  <Palette aria-hidden="true" focusable="false" size={14} />
                  Temas
                </button>
              )}
            </span>
            {/* POST /auth/logout na mesma origem (guarda de CSRF); o BFF revoga a sessão e limpa o navegador. */}
            <Button variante="secundaria" tamanho="compacto" onClick={aoSair} disabled={saindo}>
              <LogOut aria-hidden="true" focusable="false" size={16} />
              {saindo ? "Saindo…" : "Sair"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
