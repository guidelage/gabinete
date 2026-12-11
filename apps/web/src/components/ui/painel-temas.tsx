import { Check, Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { useId } from "react";

import { cn } from "../../lib/cn";
import { PALETAS, type Escolha, type Paleta } from "../../tema";
import { Dialog } from "./dialog";

const MODOS: { valor: Escolha; rotulo: string; Icone: LucideIcon }[] = [
  { valor: "claro", rotulo: "Claro", Icone: Sun },
  { valor: "escuro", rotulo: "Escuro", Icone: Moon },
  { valor: "sistema", rotulo: "Sistema", Icone: Monitor },
];

/** Nome, descrição e as duas cores de amostra (tokens fixos: a amostra não muda com a paleta em uso). */
export const DADOS_PALETA: Record<Paleta, { nome: string; descricao: string; base: string; acento: string; superficie: string }> = {
  marinho: { nome: "Costenaro Marinho", descricao: "Identidade oficial: azul-marinho com acento ouro.", base: "bg-marca-azul", acento: "bg-marca-ouro", superficie: "bg-marca-sup-marinho" },
  floresta: { nome: "Costenaro Floresta", descricao: "Variação verde oficial da marca, com acento ouro.", base: "bg-marca-verde", acento: "bg-marca-ouro", superficie: "bg-marca-sup-floresta" },
  grafite: { nome: "Grafite", descricao: "Neutro contemporâneo, com acento índigo sóbrio.", base: "bg-marca-grafite", acento: "bg-marca-indigo", superficie: "bg-marca-sup-grafite" },
  novo: { nome: "NOVO", descricao: "Laranja sobre azul-profundo e branco. O laranja destaca e preenche; status segue em verde, âmbar e vermelho.", base: "bg-marca-novo-azul", acento: "bg-marca-novo-laranja", superficie: "bg-marca-sup-novo" },
};

interface PainelTemasProps {
  escolha: Escolha;
  paleta: Paleta;
  aoMudarEscolha: (e: Escolha) => void;
  aoMudarPaleta: (p: Paleta) => void;
  aoFechar: () => void;
}

interface SeletoresProps {
  escolha: Escolha;
  paleta: Paleta;
  aoMudarEscolha: (e: Escolha) => void;
  aoMudarPaleta: (p: Paleta) => void;
}

/** Os dois grupos de rádio (modo e paleta). Usado pelo painel de Temas e pela gaveta do Meu Perfil. */
export function SeletoresDeAparencia({ escolha, paleta, aoMudarEscolha, aoMudarPaleta }: SeletoresProps) {
  const base = useId();
  return (
    <>
      <fieldset className="m-0 mb-5 border-0 p-0">
        <legend className="etiqueta mb-2 p-0 text-texto-fraco">Modo</legend>
        <div className="grid grid-cols-3 gap-2">
          {MODOS.map(({ valor, rotulo, Icone }) => (
            <label
              key={valor}
              className={cn(
                "flex cursor-pointer items-center justify-center gap-2 rounded-campo border px-3 py-2 text-sm font-semibold transicao active:scale-[0.98] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-foco",
                escolha === valor
                  ? "border-primaria bg-selecao text-texto shadow-cartao"
                  : "border-borda-campo/70 bg-superficie text-texto-fraco hover:border-texto-fraco hover:bg-trilho/60 hover:text-texto",
              )}
            >
              <input
                type="radio"
                name={`${base}-modo`}
                value={valor}
                checked={escolha === valor}
                onChange={() => aoMudarEscolha(valor)}
                className="sr-only"
              />
              <Icone aria-hidden="true" focusable="false" size={16} />
              {rotulo}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="m-0 border-0 p-0">
        <legend className="etiqueta mb-2 p-0 text-texto-fraco">Paleta do Flow30</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {PALETAS.map((p) => {
            const d = DADOS_PALETA[p];
            const marcada = paleta === p;
            return (
              <label
                key={p}
                className={cn(
                  "relative flex cursor-pointer items-start gap-3 rounded-painel border p-3 transicao active:scale-[0.985] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-foco",
                  marcada
                    ? "border-primaria bg-selecao/70 shadow-cartao ring-1 ring-primaria/30"
                    : "border-borda-cartao bg-superficie [@media(hover:hover)]:hover:-translate-y-px hover:border-borda-campo hover:bg-trilho/50 hover:shadow-cartao",
                )}
              >
                <input
                  type="radio"
                  name={`${base}-paleta`}
                  value={p}
                  checked={marcada}
                  onChange={() => aoMudarPaleta(p)}
                  className="sr-only"
                />
                <span aria-hidden="true" className="mt-0.5 flex shrink-0 overflow-hidden rounded-campo border border-borda-cartao">
                  <span className={cn("block h-9 w-4", d.base)} />
                  <span className={cn("block h-9 w-4", d.acento)} />
                  <span className={cn("block h-9 w-4", d.superficie)} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-display text-sm font-bold">{d.nome}</span>
                  <span className="block text-xs text-texto-fraco">{d.descricao}</span>
                </span>
                {marcada && (
                  <Check aria-hidden="true" focusable="false" size={16} className="tema-check-entra shrink-0 text-sucesso" />
                )}
              </label>
            );
          })}
        </div>
      </fieldset>
    </>
  );
}

/**
 * Temas do Flow30: o modo (claro, escuro ou sistema) e a paleta de cor (4). Cada grupo é um conjunto de botões de rádio
 * nativos (setas movem e escolhem, Tab entra e sai do grupo). A mudança vale na hora, sem botão "Salvar".
 */
export function PainelTemas({ escolha, paleta, aoMudarEscolha, aoMudarPaleta, aoFechar }: PainelTemasProps) {
  return (
    <Dialog aberto aoFechar={aoFechar} sobretitulo="Aparência" titulo="Temas">
      <SeletoresDeAparencia escolha={escolha} paleta={paleta} aoMudarEscolha={aoMudarEscolha} aoMudarPaleta={aoMudarPaleta} />
      <p className="mt-4 mb-0 text-xs text-texto-fraco">
        A escolha fica só neste navegador e vale também depois de recarregar. Ao sair da conta, volta ao padrão.
      </p>
    </Dialog>
  );
}
