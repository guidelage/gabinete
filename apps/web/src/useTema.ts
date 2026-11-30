import { useCallback, useEffect, useState } from "react";

import { alternar, aplicarTema, gravarEscolha, lerEscolha, resolverTema, type TemaEfetivo } from "./tema";

const CONSULTA_ESCURO = "(prefers-color-scheme: dark)";

function armazenamento(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null; // acesso bloqueado pelo navegador
  }
}

function sistemaPrefereEscuro(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(CONSULTA_ESCURO).matches;
}

/**
 * Tema da tela. Começa do que /assets/tema-inicial.js já aplicou: sem escolha salva, segue o sistema (e acompanha a
 * mudança dele); o botão grava "claro" ou "escuro", o oposto do que está na tela.
 */
export function useTema(): { efetivo: TemaEfetivo; alternarTema: () => void } {
  const [escolha, setEscolha] = useState(() => lerEscolha(armazenamento()));
  const [escuroNoSistema, setEscuroNoSistema] = useState(sistemaPrefereEscuro);
  const efetivo = resolverTema(escolha, escuroNoSistema);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const consulta = window.matchMedia(CONSULTA_ESCURO);
    const mudou = () => setEscuroNoSistema(consulta.matches);
    consulta.addEventListener("change", mudou);
    return () => consulta.removeEventListener("change", mudou);
  }, []);

  useEffect(() => {
    aplicarTema(document.documentElement, escolha, efetivo);
  }, [escolha, efetivo]);

  const alternarTema = useCallback(() => {
    const nova = alternar(efetivo);
    gravarEscolha(armazenamento(), nova);
    setEscolha(nova);
  }, [efetivo]);

  return { efetivo, alternarTema };
}
