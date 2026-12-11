import { CircleHelp } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { cn } from "../lib/cn";

interface Gesto {
  quando: string;
  oQue: string;
}

const GESTOS_DE_NAVEGACAO: readonly Gesto[] = [
  { quando: "Arrastar o fundo", oQue: "move o quadro" },
  { quando: "Ctrl (ou Cmd) + roda", oQue: "aproxima e afasta; a roda sozinha rola a página" },
  { quando: "Dois dedos", oQue: "pinça para dar zoom" },
  { quando: "Setas, + , − e 0", oQue: "movem, dão zoom e enquadram (com o quadro em foco)" },
  { quando: "Clicar num cartão", oQue: "abre o perfil" },
];

const GESTOS_DE_EDICAO: readonly Gesto[] = [
  { quando: "Arrastar um cartão", oQue: "ele fica onde você soltar" },
  { quando: "Setas num cartão em foco", oQue: "movem o cartão (Shift = passo grande)" },
  { quando: "Puxar o ponto \"Ligar\"", oQue: "liga a quem passa a reportar a esta pessoa" },
  { quando: "Passar o mouse numa linha", oQue: "mostra o × para desconectar" },
  { quando: "Botão direito, ⋮ ou tecla Menu", oQue: "abre o menu do cartão ou do quadro" },
  { quando: "Ctrl (ou Cmd) + Z", oQue: "desfaz a última posição ou o auto-organizar" },
];

/**
 * Ajuda do quadro: um botão discreto que abre um painel curto com os gestos e os atalhos (no lugar do parágrafo fixo).
 * Fecha com Esc, com clique fora ou ao sair do painel pelo Tab. Sem armazenamento no navegador: a lista fica a um clique.
 */
export function AjudaDoOrganograma({ podeEditar }: { podeEditar: boolean }) {
  const [aberta, setAberta] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const idPainel = useId();

  useEffect(() => {
    if (!aberta) return;
    const fora = (e: PointerEvent) => {
      if (!raiz.current?.contains(e.target as Node)) setAberta(false);
    };
    const tecla = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setAberta(false);
      botao.current?.focus();
    };
    document.addEventListener("pointerdown", fora, true);
    document.addEventListener("keydown", tecla);
    return () => {
      document.removeEventListener("pointerdown", fora, true);
      document.removeEventListener("keydown", tecla);
    };
  }, [aberta]);

  const lista = (gestos: readonly Gesto[]) => (
    <dl className="m-0 space-y-1.5">
      {gestos.map((g) => (
        <div key={g.quando} className="flex flex-col gap-0 sm:flex-row sm:gap-2">
          <dt className="shrink-0 text-xs font-semibold text-texto sm:w-44">{g.quando}</dt>
          <dd className="m-0 text-xs text-texto-fraco">{g.oQue}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <div ref={raiz} className="relative">
      <button
        ref={botao}
        type="button"
        data-acao-ajuda=""
        aria-expanded={aberta}
        aria-controls={idPainel}
        onClick={() => setAberta((v) => !v)}
        className={cn(
          "inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-pilula border border-borda-campo bg-superficie px-3 text-sm font-medium text-texto transicao",
          "active:scale-95 motion-reduce:active:scale-100 [@media(any-hover:hover)]:hover:bg-selecao focus-visible:outline-2 focus-visible:outline-foco",
          aberta && "bg-selecao",
        )}
      >
        <CircleHelp aria-hidden="true" focusable="false" size={15} />
        {podeEditar ? "Como editar" : "Como navegar"}
      </button>
      {aberta && (
        <div
          id={idPainel}
          role="region"
          aria-label={podeEditar ? "Como editar o organograma" : "Como navegar no organograma"}
          data-ajuda-organograma=""
          className="absolute top-full right-0 z-30 mt-2 w-[min(32rem,calc(100vw-2rem))] space-y-3 rounded-painel border border-borda-cartao bg-superficie p-4 shadow-cartao-alta"
        >
          <div>
            <h3 className="etiqueta m-0 mb-1.5 text-texto-fraco">Navegar</h3>
            {lista(GESTOS_DE_NAVEGACAO)}
          </div>
          {podeEditar && (
            <div>
              <h3 className="etiqueta m-0 mb-1.5 text-texto-fraco">Editar</h3>
              {lista(GESTOS_DE_EDICAO)}
              <p className="m-0 mt-2 text-xs text-texto-fraco">Só entram pessoas que já têm conta ativa; ninguém é criado aqui.</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
