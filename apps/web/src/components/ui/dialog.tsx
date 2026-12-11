import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

import { cn } from "../../lib/cn";

interface DialogProps {
  aberto: boolean;
  aoFechar: () => void;
  titulo: ReactNode;
  /** Linha curta acima do título (caixa alta). */
  sobretitulo?: ReactNode;
  children: ReactNode;
  /** "largo" para conteúdo em duas colunas (detalhe do card). */
  tamanho?: "normal" | "largo";
  /** "gaveta": painel que desliza da direita e ocupa a altura toda (detalhe do card). "centro": o modal de sempre. */
  variante?: "centro" | "gaveta";
  /** Só na gaveta: "media" (50rem, ~800px) para conteúdo que não precisa da tela toda (o perfil da pessoa). */
  larguraDaGaveta?: "padrao" | "media";
  /**
   * Rodapé fixo (ex.: "Salvar alterações"). Fica FORA da área que rola: nunca cobre o fim do conteúdo (a dica de
   * confidencialidade, por exemplo). Um botão de envio aqui aponta para o formulário pelo atributo `form`.
   */
  rodape?: ReactNode;
  /** false: o título continua nomeando o diálogo, mas só para o leitor de tela (a tela já tem um cabeçalho visível,
   *  como o título editável do card). */
  tituloVisivel?: boolean;
  className?: string;
}

/**
 * <dialog> nativo em modo modal (showModal): o navegador prende o foco dentro, Esc fecha e o resto da página fica
 * inerte. Sem biblioteca e sem estilo inline: posição, tamanho e o fundo (::backdrop) saem de classes.
 */
export function Dialog({
  aberto,
  aoFechar,
  titulo,
  sobretitulo,
  children,
  tamanho = "normal",
  variante = "centro",
  larguraDaGaveta = "padrao",
  rodape,
  tituloVisivel = true,
  className,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const idTitulo = useId();

  // Quem abriu o diálogo recebe o foco de volta ao fechar, inclusive quando o diálogo some da árvore (desmontado).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!aberto) {
      if (el.open) el.close();
      return;
    }
    const origem = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
      if (origem?.isConnected) origem.focus();
    };
  }, [aberto]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={idTitulo}
      // Esc: quem fecha é o estado (aoFechar), para o React continuar dono do "aberto". Sem onClose de propósito: o
      // close() da limpeza do efeito (inclusive a dupla do StrictMode em dev) não pode fechar o diálogo de novo.
      // O `cancel` nativo não borbulha no DOM, mas o onCancel do React borbulha pela árvore de componentes: um diálogo
      // dentro de outro (o visualizador de imagem dentro do detalhe do card) fecharia os dois com um Esc só. Só reage
      // quem é o alvo do evento.
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        aoFechar();
      }}
      onClick={
        // Gaveta: clicar no véu (o próprio <dialog>, fora do painel) fecha, como todo Sheet.
        variante === "gaveta"
          ? (e) => {
              if (e.target === ref.current) aoFechar();
            }
          : undefined
      }
      className={cn(
        // Coluna flexível: cabeçalho e rodapé parados, só o miolo rola. abre-suave: surge em 150 ms (nada com
        // movimento reduzido), por @keyframes no CSS, sem biblioteca nem style= inline.
        "flex-col overflow-hidden border border-borda bg-superficie p-0 text-texto open:flex",
        variante === "gaveta"
          ? // Gaveta: encostada na direita, altura toda, desliza com @starting-style (utilitário "gaveta").
            [
              "gaveta m-0 ml-auto h-dvh max-h-dvh rounded-none border-y-0 border-r-0 shadow-cartao-alta",
              larguraDaGaveta === "media" ? "w-[min(50rem,100vw)]" : "w-[min(64rem,100vw)]",
            ]
          : [
              "abre-suave m-auto max-h-[90vh] rounded-painel",
              tamanho === "largo" ? "w-[min(72rem,calc(100vw-2rem))]" : "w-[min(42rem,calc(100vw-2rem))]",
            ],
        className,
      )}
    >
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-borda bg-superficie px-5 py-4">
        <div>
          {sobretitulo !== undefined && <p className="etiqueta m-0 text-texto-fraco">{sobretitulo}</p>}
          <h2 id={idTitulo} className={tituloVisivel ? "m-0 text-lg font-semibold" : "sr-only"}>
            {titulo}
          </h2>
        </div>
        <button
          type="button"
          onClick={aoFechar}
          aria-label="Fechar"
          title="Fechar"
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-campo border border-transparent text-texto-fraco transicao cursor-pointer hover:border-borda-campo hover:text-texto"
        >
          <X aria-hidden="true" focusable="false" size={18} />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
      {rodape !== undefined && (
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-borda bg-superficie px-5 py-3">
          {rodape}
        </footer>
      )}
    </dialog>
  );
}
