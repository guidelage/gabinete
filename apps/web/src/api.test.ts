import { describe, expect, it } from "vitest";

import { buscarUsuario } from "./api";

function resposta(status: number, corpo?: unknown): typeof fetch {
  return (async () =>
    new Response(corpo === undefined ? null : JSON.stringify(corpo), {
      status,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
}

describe("buscarUsuario", () => {
  it("200 do /me vira estado autenticado com os dados do banco", async () => {
    const usuario = { id: "u1", nome: "Estagiária Atend.", areas: ["atendimento"], papeis: [] };
    expect(await buscarUsuario(resposta(200, usuario))).toEqual({ tipo: "autenticado", usuario });
  });

  it("401 do /me vira 'sem sessão'", async () => {
    expect(await buscarUsuario(resposta(401, { detail: "não autenticado" }))).toEqual({ tipo: "sem_sessao" });
  });

  it("chama /me na mesma origem, com cookie e sem cache", async () => {
    let chamada: { url: string; init: RequestInit | undefined } | undefined;
    const espiao = (async (url: string, init?: RequestInit) => {
      chamada = { url, init };
      return new Response(null, { status: 401 });
    }) as typeof fetch;
    await buscarUsuario(espiao);
    expect(chamada?.url).toBe("/me");
    expect(chamada?.init?.credentials).toBe("same-origin");
    expect(chamada?.init?.cache).toBe("no-store");
  });

  it.each([
    ["500", resposta(500)],
    ["corpo em formato inesperado", resposta(200, { id: 1 })],
    [
      "rede fora",
      (async () => {
        throw new TypeError("rede");
      }) as typeof fetch,
    ],
  ])("%s vira erro, sem quebrar a tela", async (_, buscar) => {
    expect(await buscarUsuario(buscar)).toEqual({ tipo: "erro" });
  });
});
