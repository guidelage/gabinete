import { describe, expect, it } from "vitest";

import { rotaDoHash } from "../rota";
import { criarCliente } from "./api";
import { mensagemDeErro } from "./regras";

interface Pedido {
  url: string;
  init: RequestInit | undefined;
}

function buscarFalso(status: number, corpo: unknown, pedidos: Pedido[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    pedidos.push({ url: String(url), init });
    return new Response(corpo === undefined ? "x" : JSON.stringify(corpo), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

const CARD = {
  id: "c1",
  titulo: "t",
  descricao: "",
  area_id: "a1",
  area_codigo: "atendimento",
  responsavel_id: null,
  responsavel_nome: null,
  responsavel_avatar_versao: null,
  status: "a_fazer",
  versao: 1,
  checklists: [],
  checklist_total: 0,
  checklist_feitos: 0,
  checklists_total: 0,
  ultima_atividade_em: "2026-11-29T10:00:00+00:00",
  tem_descricao: false,
  comentarios_total: 0,
  links_total: 0,
  anexos_total: 0,
  situacao_prazo: null,
  exige_revisao: false,
  etiquetas: [],
};

describe("cliente da Mesa", () => {
  it("lista cards com área, status, limite e cursor na query; mesma origem, sem cache", async () => {
    const pedidos: Pedido[] = [];
    const c = criarCliente(buscarFalso(200, { itens: [CARD], proximo_cursor: "CUR" }, pedidos));
    const r = await c.cards({ areaId: "a1", status: "backlog", limite: 20, cursor: "X/Y" });
    expect(r).toEqual({ ok: true, dados: { itens: [CARD], proximo_cursor: "CUR" } });
    expect(pedidos[0]?.url).toBe("/mesa/cards?area_id=a1&status=backlog&limite=20&cursor=X%2FY");
    expect(pedidos[0]?.init).toMatchObject({ method: "GET", credentials: "same-origin", cache: "no-store" });
  });

  it("PATCH e mover mandam JSON; o id vai codificado no caminho", async () => {
    const pedidos: Pedido[] = [];
    const c = criarCliente(buscarFalso(200, CARD, pedidos));
    await c.editar("a/b", { titulo: "x", versao: 2 });
    await c.mover("c1", { para: "em_andamento", versao: 2, excecao_wip: true });
    expect(pedidos[0]).toMatchObject({ url: "/mesa/cards/a%2Fb", init: { method: "PATCH", body: '{"titulo":"x","versao":2}' } });
    expect(pedidos[1]).toMatchObject({
      url: "/mesa/cards/c1/mover",
      init: { method: "POST", body: '{"para":"em_andamento","versao":2,"excecao_wip":true}' },
    });
    expect((pedidos[0]?.init?.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("erro vira o código fixo do BFF; texto livre ou lista de validação viram genéricos", async () => {
    expect(await criarCliente(buscarFalso(409, { detail: "limite_wip" })).card("x")).toEqual({
      ok: false,
      status: 409,
      codigo: "limite_wip",
    });
    expect(await criarCliente(buscarFalso(404, { detail: "não encontrado" })).card("x")).toMatchObject({ codigo: "http_404" });
    expect(await criarCliente(buscarFalso(422, { detail: [{ loc: ["body", "x"], input: "eco" }] })).card("x")).toMatchObject({
      codigo: "dados_invalidos",
    });
    expect(await criarCliente(buscarFalso(200, { sem: "formato" })).card("x")).toMatchObject({ codigo: "resposta_invalida" });
    const semRede = criarCliente((async () => {
      throw new TypeError("rede");
    }) as typeof fetch);
    expect(await semRede.areas()).toEqual({ ok: false, status: 0, codigo: "sem_conexao" });
  });

  it("toda falha tem mensagem em português, e código desconhecido não vaza", () => {
    for (const codigo of ["versao_desatualizada", "limite_wip", "dados_invalidos", "sem_conexao", "http_403"]) {
      expect(mensagemDeErro({ status: 409, codigo })).not.toMatch(/[a-z]+_[a-z]+/);
    }
    expect(mensagemDeErro({ status: 500, codigo: "erro_interno_qualquer" })).toBe(
      "Não foi possível concluir. Tente de novo.",
    );
  });
});

describe("rotas por hash", () => {
  it("só #/mesa, #/tabela, #/cronograma e #/fila são rota; #/eu (link salvo) abre o Perfil e não é rota; o link de pular não muda a tela", () => {
    expect(rotaDoHash("#/mesa")).toBe("mesa");
    expect(rotaDoHash("#/fila")).toBe("fila");
    expect(rotaDoHash("#/eu")).toBeNull();
    expect(rotaDoHash("#conteudo")).toBeNull();
    expect(rotaDoHash("#/admin")).toBeNull();
    expect(rotaDoHash("")).toBeNull();
  });
});
