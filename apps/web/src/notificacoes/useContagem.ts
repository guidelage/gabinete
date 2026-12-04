import { useCallback, useEffect, useRef, useState } from "react";

import type { ClienteNotificacoes } from "./api";

/** De quanto em quanto tempo a tela pergunta quantas notificações não lidas existem. */
export const INTERVALO_MS = 60_000;
/** A variação sorteada em cada espera (±10%): as telas abertas ao mesmo tempo não batem na API juntas. */
export const VARIACAO = 0.1;
/** Depois de falhas seguidas, a espera dobra até este teto. */
export const TETO_ESPERA_MS = 300_000;

/** A espera até a próxima consulta: o intervalo (dobrado a cada falha seguida, até o teto) com a variação sorteada. */
export function esperaAte(falhasSeguidas: number, aleatorio: () => number = Math.random): number {
  const base = Math.min(INTERVALO_MS * 2 ** falhasSeguidas, TETO_ESPERA_MS);
  return Math.round(base * (1 + (aleatorio() * 2 - 1) * VARIACAO));
}

export interface ContagemDeNotificacoes {
  /** Nulo até a primeira resposta (o contador não aparece com um zero que ainda não é de verdade). */
  naoLidas: number | null;
  /** A sessão terminou (401): a consulta automática parou, em silêncio. O resto da tela mostra o que for preciso. */
  parado: boolean;
  /** Pergunta já (depois de uma ação da pessoa, ao abrir o sininho) e recomeça a contagem da espera. */
  atualizar: () => Promise<void>;
  /** Ajuste local imediato (marcou uma como lida): a próxima resposta do servidor é a que vale. */
  ajustar: (delta: number) => void;
}

/**
 * A contagem de não lidas do sininho, de minuto em minuto. Só consulta (a API não renova a sessão por esta chamada: uma
 * consulta automática não é atividade da pessoa).
 * - pausa com a aba escondida e consulta de novo na hora em que ela volta;
 * - falha de rede ou do servidor: a espera dobra até 5 minutos, e volta ao normal no primeiro sucesso;
 * - 401 (sessão acabou): para de vez e sem aviso. Nada de insistir nem de abrir mensagem a cada minuto.
 */
export function useContagemDeNotificacoes(
  cliente: Pick<ClienteNotificacoes, "contagem">,
  aleatorio: () => number = Math.random,
): ContagemDeNotificacoes {
  const [naoLidas, setNaoLidas] = useState<number | null>(null);
  const [parado, setParado] = useState(false);
  const consultarAgora = useRef<() => Promise<void>>(() => Promise.resolve());

  useEffect(() => {
    let vivo = true;
    let emVoo = false;
    let encerrado = false;
    let falhas = 0;
    let temporizador: ReturnType<typeof setTimeout> | null = null;

    const limpar = () => {
      if (temporizador !== null) clearTimeout(temporizador);
      temporizador = null;
    };
    const agendar = () => {
      limpar();
      if (!vivo || encerrado || document.visibilityState === "hidden") return;
      temporizador = setTimeout(() => void consultar(), esperaAte(falhas, aleatorio));
    };
    async function consultar(): Promise<void> {
      if (emVoo || encerrado || !vivo) return;
      emVoo = true;
      limpar();
      const r = await cliente.contagem();
      emVoo = false;
      if (!vivo) return;
      if (r.ok) {
        falhas = 0;
        setNaoLidas(r.dados.nao_lidas);
      } else if (r.status === 401) {
        encerrado = true;
        setParado(true);
        return;
      } else {
        falhas += 1;
      }
      agendar();
    }
    consultarAgora.current = consultar;

    const aoMudarVisibilidade = () => {
      if (document.visibilityState === "hidden") limpar();
      else void consultar(); // voltou à aba: atualiza já (e a espera recomeça dali)
    };
    document.addEventListener("visibilitychange", aoMudarVisibilidade);
    void consultar();

    return () => {
      vivo = false;
      limpar();
      document.removeEventListener("visibilitychange", aoMudarVisibilidade);
    };
  }, [cliente, aleatorio]);

  const atualizar = useCallback(() => consultarAgora.current(), []);
  const ajustar = useCallback((delta: number) => setNaoLidas((n) => (n === null ? n : Math.max(0, n + delta))), []);
  return { naoLidas, parado, atualizar, ajustar };
}
