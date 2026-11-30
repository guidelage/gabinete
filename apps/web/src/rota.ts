import { useEffect, useState } from "react";

// Rotas da tela por hash (#/mesa, #/fila, #/eu): o BFF só serve "/", e o hash nunca vai ao servidor. Sem biblioteca.
export const ROTAS = ["mesa", "fila", "eu"] as const;
export type Rota = (typeof ROTAS)[number];
export const ROTA_PADRAO: Rota = "mesa";

/** "#/fila" -> "fila". Outro hash (ex.: "#conteudo", do link de pular) não é rota: devolve null. */
export function rotaDoHash(hash: string): Rota | null {
  const nome = hash.startsWith("#/") ? hash.slice(2) : null;
  return nome !== null && (ROTAS as readonly string[]).includes(nome) ? (nome as Rota) : null;
}

export function useRota(): Rota {
  const [rota, setRota] = useState<Rota>(() => rotaDoHash(window.location.hash) ?? ROTA_PADRAO);
  useEffect(() => {
    const mudou = () => {
      const nova = rotaDoHash(window.location.hash);
      if (nova !== null) setRota(nova); // "#conteudo" (pular para o conteúdo) mantém a rota atual
    };
    window.addEventListener("hashchange", mudou);
    return () => window.removeEventListener("hashchange", mudou);
  }, []);
  return rota;
}
