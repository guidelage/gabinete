import { useCallback, useEffect, useLayoutEffect, useState } from "react";

import {
  alternar,
  aplicarPaleta,
  aplicarTema,
  gravarCookieDev,
  gravarEscolha,
  gravarPaleta,
  lerEscolha,
  lerPaleta,
  resolverTema,
  type Escolha,
  type Paleta,
  type TemaEfetivo,
} from "./tema";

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

export interface UsoTema {
  efetivo: TemaEfetivo;
  escolha: Escolha;
  paleta: Paleta;
  /** O botão Sol/Lua: grava o oposto do que está na tela. */
  alternarTema: () => void;
  definirEscolha: (escolha: Escolha) => void;
  definirPaleta: (paleta: Paleta) => void;
}

/**
 * Tema e paleta da tela. Começa do que /assets/tema-inicial.js já aplicou: sem escolha salva, o tema segue o sistema
 * (e acompanha a mudança dele) e a paleta é a marinho. Só as duas chaves de src/tema.ts vão ao navegador.
 */
export function useTema(): UsoTema {
  const [escolha, setEscolha] = useState(() => lerEscolha(armazenamento()));
  const [paleta, setPaleta] = useState(() => lerPaleta(armazenamento()));
  const [escuroNoSistema, setEscuroNoSistema] = useState(sistemaPrefereEscuro);
  const efetivo = resolverTema(escolha, escuroNoSistema);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const consulta = window.matchMedia(CONSULTA_ESCURO);
    const mudou = () => setEscuroNoSistema(consulta.matches);
    consulta.addEventListener("change", mudou);
    return () => consulta.removeEventListener("change", mudou);
  }, []);

  // Layout effect: dentro de uma View Transition, o atributo tem que estar no <html> antes do "depois" ser desenhado.
  useLayoutEffect(() => {
    aplicarTema(document.documentElement, escolha, efetivo);
  }, [escolha, efetivo]);

  useLayoutEffect(() => {
    aplicarPaleta(document.documentElement, paleta);
  }, [paleta]);

  // Só em localhost/127.0.0.1: o Dex de dev lê este cookie para acompanhar a paleta e o modo (src/tema.ts).
  useEffect(() => {
    gravarCookieDev(document, window.location.hostname, paleta, escolha);
  }, [paleta, escolha]);

  const definirEscolha = useCallback((nova: Escolha) => {
    gravarEscolha(armazenamento(), nova);
    setEscolha(nova);
  }, []);

  const definirPaleta = useCallback((nova: Paleta) => {
    gravarPaleta(armazenamento(), nova);
    setPaleta(nova);
  }, []);

  const alternarTema = useCallback(() => definirEscolha(alternar(efetivo)), [definirEscolha, efetivo]);

  return { efetivo, escolha, paleta, alternarTema, definirEscolha, definirPaleta };
}
