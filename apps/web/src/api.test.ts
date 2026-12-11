import { describe, expect, it } from "vitest";

import { avisoDoLogin, buscarUsuario, modoDeMovimento, sair } from "./api";

function resposta(status: number, corpo?: unknown): typeof fetch {
  return (async () =>
    new Response(corpo === undefined ? null : JSON.stringify(corpo), {
      status,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
}

describe("buscarUsuario", () => {
  it("200 do /me vira estado autenticado com os dados do banco", async () => {
    const usuario = {
      id: "u1",
      nome: "Estagiária Atend.",
      nome_institucional: "Estagiária Atend.",
      nome_exibicao: null,
      handle: "estagiaria.atend",
      avatar_versao: null,
      areas: ["atendimento"],
      papeis: [],
      url_conta: null,
    };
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

describe("sair", () => {
  it("faz POST em /auth/logout na mesma origem, com cookie e sem cache", async () => {
    let chamada: { url: string; init: RequestInit | undefined } | undefined;
    const espiao = (async (url: string, init?: RequestInit) => {
      chamada = { url, init };
      return new Response(JSON.stringify({ redirecionar: "/" }), { status: 200 });
    }) as typeof fetch;
    expect(await sair(espiao)).toEqual({ tipo: "ok", destino: "/" });
    expect(chamada?.url).toBe("/auth/logout");
    expect(chamada?.init?.method).toBe("POST");
    expect(chamada?.init?.credentials).toBe("same-origin");
    expect(chamada?.init?.cache).toBe("no-store");
  });

  it("segue o end_session_endpoint do IdP quando o BFF devolve um", async () => {
    const fim = "https://idp.exemplo.invalid/logout?client_id=gabinete-bff";
    expect(await sair(resposta(200, { redirecionar: fim }))).toEqual({ tipo: "ok", destino: fim });
  });

  it.each([
    ["javascript:", { redirecionar: "javascript:alert(1)" }],
    ["data:", { redirecionar: "data:text/html,oi" }],
    ["caminho relativo", { redirecionar: "//outro.exemplo.invalid" }],
    ["sem campo", {}],
  ])("destino %s é recusado", async (_, corpo) => {
    expect(await sair(resposta(200, corpo))).toEqual({ tipo: "erro" });
  });

  it("403 da guarda de CSRF ou rede fora vira erro", async () => {
    expect(await sair(resposta(403, { detail: "origem não permitida" }))).toEqual({ tipo: "erro" });
    const fora = (async () => {
      throw new TypeError("rede");
    }) as typeof fetch;
    expect(await sair(fora)).toEqual({ tipo: "erro" });
  });
});

describe("avisoDoLogin", () => {
  it("só reconhece os dois avisos do BFF", () => {
    expect(avisoDoLogin("?login=falhou")).toBe("falhou");
    expect(avisoDoLogin("?login=indisponivel")).toBe("indisponivel");
    expect(avisoDoLogin("?login=<script>")).toBeNull();
    expect(avisoDoLogin("")).toBeNull();
  });
});

describe("animações do Meu Perfil", () => {
  it("desligadas no banco = movimento sempre reduzido; ligadas (ou sem o campo) seguem o sistema", () => {
    expect(modoDeMovimento({ animacoes_ativas: false })).toBe("always");
    expect(modoDeMovimento({ animacoes_ativas: true })).toBe("user");
    expect(modoDeMovimento({})).toBe("user");
  });

  it("o /me aceita animacoes_ativas boolean e recusa outro tipo", async () => {
    const base = {
      id: "u1", nome: "A", nome_institucional: "A", nome_exibicao: null, handle: "a.b", avatar_versao: null,
      areas: [], papeis: [], url_conta: null,
    };
    expect((await buscarUsuario(resposta(200, { ...base, animacoes_ativas: false }))).tipo).toBe("autenticado");
    expect((await buscarUsuario(resposta(200, { ...base, animacoes_ativas: "nao" }))).tipo).toBe("erro");
  });
});
