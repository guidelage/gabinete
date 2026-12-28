import { Building2, Globe, Layers, Sparkles, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Dica } from "../components/ui/Dica";
import { useFecharFora } from "../hooks/use-fechar-fora";
import { cn } from "../lib/cn";
import { alternarEscopo, ESCOPOS, ROTULO_ESCOPO, totalDeFontes, type FontesDaPesquisa } from "./api";

interface Props {
  fontes: FontesDaPesquisa;
  aoMudar: (f: FontesDaPesquisa) => void;
  /** O servidor avisou que não há IA conectada (`ia_nao_configurada`). */
  semIa: boolean;
}

interface Opcao {
  chave: "gabinete" | "geral" | "web";
  rotulo: string;
  dica: string;
  Icone: LucideIcon;
}

const OPCOES: readonly Opcao[] = [
  { chave: "gabinete", rotulo: "Base do gabinete", dica: "O que você já pode ver no Base30.", Icone: Building2 },
  { chave: "geral", rotulo: "Conhecimento geral", dica: "Resposta aberta da IA conectada.", Icone: Sparkles },
  { chave: "web", rotulo: "Pesquisa na web", dica: "Busca atual na internet, com as fontes citadas.", Icone: Globe },
];

/** Texto curto do que está ligado (dica do botão e leitor de tela). */
export function resumoDasFontes(f: FontesDaPesquisa): string {
  const partes = [f.gabinete && "base do gabinete", (f.geral || f.web) && "conhecimento geral", f.web && "web"].filter(Boolean);
  return partes.length > 0 ? partes.join(", ") : "nenhuma";
}

/**
 * Botão "Fontes" do compositor e o popover de caixas de seleção (substitui os três botões de modo e o "Procurar em").
 * Marcar a web liga também o conhecimento geral; sempre fica ao menos uma fonte marcada. Esc e clique fora fecham
 * (`useFecharFora` no fundo transparente) e o foco volta ao botão. Só tokens; nenhum estilo inline.
 */
export function PopoverFontes({ fontes, aoMudar, semIa }: Props) {
  const [aberto, setAberto] = useState(false);
  const id = useId();
  const botao = useRef<HTMLButtonElement>(null);
  const painel = useRef<HTMLDivElement>(null);
  const fundo = useRef<HTMLDivElement>(null);
  const fechar = () => {
    setAberto(false);
    botao.current?.focus();
  };
  const fora = useFecharFora(fechar, fundo);

  useEffect(() => {
    if (!aberto) return;
    painel.current?.querySelector<HTMLInputElement>("input")?.focus();
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setAberto(false);
        botao.current?.focus();
      }
    };
    document.addEventListener("keydown", aoTeclar);
    return () => document.removeEventListener("keydown", aoTeclar);
  }, [aberto]);

  const marcar = (chave: Opcao["chave"], valor: boolean) => {
    const proximo = { ...fontes, [chave]: valor };
    if (chave === "web" && valor) proximo.geral = true; // a web precisa da IA para virar resposta
    if (chave === "geral" && !valor) proximo.web = false;
    if (!proximo.gabinete && !proximo.geral && !proximo.web) return; // nunca fica sem fonte
    aoMudar(proximo);
  };
  const marcada = (chave: Opcao["chave"]) => (chave === "geral" ? fontes.geral || fontes.web : fontes[chave]);
  const total = totalDeFontes(fontes);
  const usaIa = fontes.geral || fontes.web;

  return (
    // No celular o painel se ancora no compositor (o `relative` é do form), não no botão, que fica longe da borda.
    <div className="sm:relative">
      <Dica content={`Onde a Consulta30 procura: ${resumoDasFontes(fontes)}`}>
        <button
          ref={botao}
          type="button"
          aria-label={`Fontes (${String(total)} ativas)`}
          aria-expanded={aberto}
          aria-controls={aberto ? id : undefined}
          data-botao-fontes
          onClick={() => setAberto((v) => !v)}
          className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-borda-campo bg-superficie px-3 text-xs font-medium text-texto-fraco transicao active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:text-texto"
        >
          <Layers aria-hidden="true" focusable="false" size={14} />
          Fontes
          <span aria-hidden="true" className="flex items-center gap-0.5 text-texto-fraco">
            {OPCOES.filter((o) => marcada(o.chave)).map(({ chave, Icone }) => (
              <Icone key={chave} focusable="false" size={12} />
            ))}
          </span>
          <span aria-hidden="true" className="rounded-full bg-trilho px-1.5 text-[11px] text-texto tabular-nums">
            {total}
          </span>
        </button>
      </Dica>
      {aberto && (
        <>
          <div ref={fundo} aria-hidden="true" data-fundo-fontes className="fixed inset-0 z-30" {...fora} />
          <div
            ref={painel}
            id={id}
            role="group"
            aria-label="Fontes da pesquisa"
            className="surge-popover absolute bottom-full left-0 z-40 mb-2 grid w-80 overflow-y-auto max-w-[calc(100vw-3rem)] origin-bottom-left gap-1 rounded-painel border border-borda-cartao bg-superficie p-2 shadow-cartao max-sm:right-3 max-sm:left-3 max-sm:max-h-[60dvh] max-sm:w-auto max-sm:max-w-none"
          >
            {OPCOES.map(({ chave, rotulo, dica, Icone }) => (
              <div key={chave} className="grid gap-1.5">
                <label className="flex cursor-pointer items-start gap-2.5 rounded-campo px-2 py-1.5 transicao [@media(any-hover:hover)]:hover:bg-trilho/70">
                  <input
                    type="checkbox"
                    checked={marcada(chave)}
                    data-fonte={chave}
                    onChange={(e) => marcar(chave, e.target.checked)}
                    className="caixa-marca mt-0.5 shrink-0 cursor-pointer"
                  />
                  <span className="grid gap-0.5">
                    <span className="flex items-center gap-1.5 text-sm font-medium text-texto">
                      <Icone aria-hidden="true" focusable="false" size={14} className="text-texto-fraco" />
                      {rotulo}
                    </span>
                    <span className="text-xs text-texto-fraco">{dica}</span>
                  </span>
                </label>
                {chave === "gabinete" && fontes.gabinete && (
                  <div role="group" aria-label="Módulos do gabinete" className="consulta-abre flex flex-wrap gap-1 pb-1 pl-8">
                    {ESCOPOS.map((e) => {
                      const ativo = fontes.escopos.includes(e);
                      return (
                        <button
                          key={e}
                          type="button"
                          aria-pressed={ativo}
                          data-escopo={e}
                          onClick={() => aoMudar({ ...fontes, escopos: alternarEscopo(fontes.escopos, e) })}
                          className={cn(
                            "h-7 cursor-pointer rounded-full border px-2.5 text-xs font-medium transicao active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-foco",
                            ativo
                              ? "border-primaria bg-selecao text-texto"
                              : "border-borda-campo bg-superficie text-texto-fraco [@media(any-hover:hover)]:hover:text-texto",
                          )}
                        >
                          {ROTULO_ESCOPO[e]}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
            {usaIa && semIa && (
              <p role="note" data-aviso-sem-ia className="m-0 border-t border-borda px-2 pt-2 text-xs text-texto-fraco">
                Nenhuma IA conectada ainda: a resposta sai só com a base do gabinete. Conecte uma IA no Cofre de Chaves.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
