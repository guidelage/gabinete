import { CircleAlert, CircleCheck, Info } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/cn";

export type TipoAviso = "sucesso" | "erro" | "info";

/** Ação opcional do aviso (por exemplo "Desfazer"): o aviso fica mais tempo na tela e o botão é alcançável pelo teclado. */
export interface AcaoDoAviso {
  rotulo: string;
  aoClicar: () => void;
}

export interface OpcoesDoAviso {
  acao?: AcaoDoAviso;
}

interface Aviso {
  id: number;
  texto: string;
  tipo: TipoAviso;
  estado: "visivel" | "saindo";
  acao?: AcaoDoAviso;
}

interface Contexto {
  /** Mostra um aviso curto no canto inferior direito. O texto nunca leva dado de cidadão. */
  avisar: (texto: string, tipo?: TipoAviso, opcoes?: OpcoesDoAviso) => void;
}

const SEM_PROVEDOR: Contexto = { avisar: () => undefined };
const ContextoAvisos = createContext<Contexto>(SEM_PROVEDOR);

/** Sem o provedor (testes de telas isoladas), avisar não faz nada em vez de quebrar. */
export function useAvisos(): Contexto {
  return useContext(ContextoAvisos);
}

export const DURACAO_AVISO_MS = 4000;
/** Aviso com ação ("Desfazer") dá tempo de ler e de alcançar o botão. */
export const DURACAO_AVISO_COM_ACAO_MS = 7000;
const DURACAO_SAIDA_MS = 200;
const MAXIMO = 4;

const ICONE: Record<TipoAviso, typeof Info> = { sucesso: CircleCheck, erro: CircleAlert, info: Info };
const FILETE: Record<TipoAviso, string> = {
  sucesso: "border-l-sucesso",
  erro: "border-l-perigo",
  info: "border-l-primaria",
};
const COR_ICONE: Record<TipoAviso, string> = { sucesso: "text-sucesso", erro: "text-perigo", info: "text-link" };

/**
 * Avisos temporários (toasts). O que o leitor de tela ouve vem de uma região `aria-live="polite"` sempre presente
 * (um aviso novo é lido sem tirar o foco de onde a pessoa está); a parte visual é um popover manual, que fica na
 * camada de cima do navegador e por isso aparece até sobre a gaveta do card. Nada de style= inline.
 */
export function ProvedorAvisos({ children }: { children: ReactNode }) {
  const [avisos, setAvisos] = useState<Aviso[]>([]);
  const [anunciado, setAnunciado] = useState("");
  const proximo = useRef(1);
  const temporizadores = useRef(new Set<ReturnType<typeof setTimeout>>());
  const camada = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = temporizadores.current;
    return () => {
      for (const x of t) clearTimeout(x);
      t.clear();
    };
  }, []);

  // A camada de cima só existe com aviso na tela; reabrir a cada aviso garante que fica acima de um diálogo aberto depois.
  useEffect(() => {
    const el = camada.current;
    if (!el || typeof el.showPopover !== "function") return;
    if (avisos.length === 0) {
      if (el.matches(":popover-open")) el.hidePopover();
      return;
    }
    if (el.matches(":popover-open")) el.hidePopover();
    el.showPopover();
  }, [avisos.length]);

  const avisar = useCallback((texto: string, tipo: TipoAviso = "sucesso", opcoes?: OpcoesDoAviso) => {
    const id = proximo.current++;
    const duracao = opcoes?.acao ? DURACAO_AVISO_COM_ACAO_MS : DURACAO_AVISO_MS;
    setAnunciado("");
    // Texto igual em seguida não seria relido: limpa e põe no próximo quadro.
    const anunciar = setTimeout(() => {
      temporizadores.current.delete(anunciar);
      setAnunciado(texto);
    }, 30);
    setAvisos((atual) => [...atual.slice(-(MAXIMO - 1)), { id, texto, tipo, estado: "visivel", ...(opcoes?.acao ? { acao: opcoes.acao } : {}) }]);
    const sair = setTimeout(() => {
      temporizadores.current.delete(sair);
      setAvisos((a) => a.map((x) => (x.id === id ? { ...x, estado: "saindo" } : x)));
    }, duracao);
    const remover = setTimeout(() => {
      temporizadores.current.delete(remover);
      setAvisos((a) => a.filter((x) => x.id !== id));
    }, duracao + DURACAO_SAIDA_MS);
    temporizadores.current.add(anunciar);
    temporizadores.current.add(sair);
    temporizadores.current.add(remover);
  }, []);

  const valor = useMemo(() => ({ avisar }), [avisar]);

  return (
    <ContextoAvisos.Provider value={valor}>
      {children}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {anunciado}
      </div>
      <div
        ref={camada}
        popover="manual"
        className="pointer-events-none fixed inset-auto right-4 bottom-4 m-0 flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 overflow-visible border-0 bg-transparent p-0"
      >
        {avisos.map((a) => {
          const Icone = ICONE[a.tipo];
          return (
            <div
              key={a.id}
              data-estado={a.estado}
              data-aviso={a.tipo}
              // O texto já é lido pela região viva; só o aviso com botão fica exposto, para o botão ser alcançável.
              aria-hidden={a.acao ? undefined : "true"}
              className={cn(
                "aviso-animado pointer-events-auto flex items-start gap-2.5 rounded-painel border border-l-4 border-borda-cartao bg-superficie px-3 py-2.5 text-sm text-texto shadow-cartao-alta",
                FILETE[a.tipo],
              )}
            >
              <Icone aria-hidden="true" focusable="false" size={18} className={cn("mt-px shrink-0", COR_ICONE[a.tipo])} />
              <p className="m-0 min-w-0 flex-1 font-medium">{a.texto}</p>
              {a.acao && (
                <button
                  type="button"
                  data-aviso-acao=""
                  onClick={() => {
                    const acao = a.acao;
                    setAvisos((x) => x.filter((y) => y.id !== a.id));
                    acao?.aoClicar();
                  }}
                  className="-my-1 -mr-1 inline-flex min-h-8 shrink-0 cursor-pointer items-center rounded-campo border-0 bg-transparent px-2.5 text-sm font-semibold text-link underline-offset-2 transicao [@media(any-hover:hover)]:hover:bg-selecao [@media(any-hover:hover)]:hover:underline focus-visible:outline-2 focus-visible:outline-foco"
                >
                  {a.acao.rotulo}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </ContextoAvisos.Provider>
  );
}
