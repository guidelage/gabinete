import { useEffect, useState } from "react";

import type { Resultado } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";

export type Carga<T> = { fase: "carregando" } | { fase: "erro"; mensagem: string } | { fase: "ok"; dados: T };

/**
 * Carrega um recurso do Cockpit e refaz quando `buscar` muda (a tela memoiza a função por ano e recorte). Um pedido que
 * chega atrasado, depois de a tela trocar de ano, é descartado: o número de um período nunca aparece sob o rótulo de outro.
 */
export function useCarga<T>(buscar: () => Promise<Resultado<T>>): Carga<T> {
  const [estado, setEstado] = useState<{ fonte: () => Promise<Resultado<T>>; carga: Carga<T> } | null>(null);
  useEffect(() => {
    let vivo = true;
    void buscar().then((r) => {
      if (!vivo) return;
      setEstado({ fonte: buscar, carga: r.ok ? { fase: "ok", dados: r.dados } : { fase: "erro", mensagem: mensagemDeErro(r) } });
    });
    return () => {
      vivo = false;
    };
  }, [buscar]);
  return estado !== null && estado.fonte === buscar ? estado.carga : { fase: "carregando" };
}
