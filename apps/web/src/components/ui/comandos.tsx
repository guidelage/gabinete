import type { LucideIcon } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

/** Um comando da paleta (Ctrl+K): o que aparece, o grupo, e o que faz. */
export interface Comando {
  id: string;
  rotulo: string;
  grupo: string;
  /** Texto de apoio para a busca (sinônimos), não aparece. */
  palavras?: string;
  /** Dica de atalho na lista (ex.: "Ctrl K"). Só texto: quem liga o atalho é quem registra o comando. */
  atalho?: string;
  /** Ícone de 16 px; sem ele a paleta usa o do grupo. */
  icone?: LucideIcon;
  executar: () => void;
}

interface ContextoShell {
  comandos: Comando[];
  registrar: (chave: string, lista: Comando[]) => void;
  remover: (chave: string) => void;
  paletaAberta: boolean;
  abrirPaleta: () => void;
  fecharPaleta: () => void;
  /** Último trecho da trilha de navegação (ex.: a área aberta no quadro). */
  trecho: string | null;
  definirTrecho: (texto: string | null) => void;
}

const VAZIO: ContextoShell = {
  comandos: [],
  registrar: () => undefined,
  remover: () => undefined,
  paletaAberta: false,
  abrirPaleta: () => undefined,
  fecharPaleta: () => undefined,
  trecho: null,
  definirTrecho: () => undefined,
};

const Contexto = createContext<ContextoShell>(VAZIO);

export function useShell(): ContextoShell {
  return useContext(Contexto);
}

/**
 * Registro central de comandos e da trilha. Cada tela registra o que sabe fazer (ir para uma área, alternar a visão,
 * abrir um card); a paleta só lista. Sem o provedor (testes de uma tela isolada), tudo vira no-op.
 */
export function ProvedorShell({ children }: { children: ReactNode }) {
  const [porChave, setPorChave] = useState<Record<string, Comando[]>>({});
  const [paletaAberta, setPaletaAberta] = useState(false);
  const [trecho, setTrecho] = useState<string | null>(null);

  const registrar = useCallback((chave: string, lista: Comando[]) => setPorChave((a) => ({ ...a, [chave]: lista })), []);
  const remover = useCallback(
    (chave: string) =>
      setPorChave((a) => {
        if (!(chave in a)) return a;
        const { [chave]: _fora, ...resto } = a;
        return resto;
      }),
    [],
  );
  const abrirPaleta = useCallback(() => setPaletaAberta(true), []);
  const fecharPaleta = useCallback(() => setPaletaAberta(false), []);

  const comandos = useMemo(() => Object.values(porChave).flat(), [porChave]);
  const valor = useMemo<ContextoShell>(
    () => ({ comandos, registrar, remover, paletaAberta, abrirPaleta, fecharPaleta, trecho, definirTrecho: setTrecho }),
    [comandos, registrar, remover, paletaAberta, abrirPaleta, fecharPaleta, trecho],
  );

  // Ctrl+K (ou Cmd+K) abre e fecha a paleta de qualquer lugar da tela.
  useEffect(() => {
    const aoTeclar = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletaAberta((v) => !v);
      }
    };
    document.addEventListener("keydown", aoTeclar);
    return () => document.removeEventListener("keydown", aoTeclar);
  }, []);

  return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}

/** Registra comandos enquanto a tela existe. `lista` deve vir de useMemo (senão registra a cada desenho). */
export function useRegistrarComandos(chave: string, lista: Comando[]): void {
  const { registrar, remover } = useShell();
  useEffect(() => {
    registrar(chave, lista);
    return () => remover(chave);
  }, [chave, lista, registrar, remover]);
}

/** Define o último trecho da trilha ("Flow30 / Chefia") enquanto a tela existe. */
export function useTrecho(texto: string | null | undefined): void {
  const { definirTrecho } = useShell();
  useEffect(() => {
    definirTrecho(texto ?? null);
    return () => definirTrecho(null);
  }, [texto, definirTrecho]);
}
