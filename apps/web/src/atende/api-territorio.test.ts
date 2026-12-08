import { describe, expect, it, vi } from "vitest";

import { criarClienteAtende, mensagemErroCanais, queryTerritorio } from "./api";

const TERRITORIO = {
  total: 3,
  georreferenciadas: 2,
  sem_municipio: 1,
  municipios_atingidos: 1,
  por_municipio: [{ municipio_ibge: "3304557", nome: "Rio de Janeiro", regiao: "metropolitana", total: 2 }],
  por_regiao: [{ regiao: "metropolitana", nome: "Metropolitana", total: 2 }],
  por_orgao: [{ orgao_id: "00000000-0000-4000-8000-0000000000e1", sigla: "SES-RJ", nome: "Secretaria de Saúde", total: 2 }],
  por_status: [{ status: "recebida", total: 3 }],
  por_canal: [{ canal: "formulario", total: 3 }],
};

function fetchFalso(corpo: unknown, status = 200) {
  return vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(corpo), { status }));
}

describe("queryTerritorio", () => {
  it("sem filtro (ou dias=todos) não gera query", () => {
    expect(queryTerritorio()).toBe("");
    expect(queryTerritorio({ dias: "todos", status: null, canal: null, orgao_rj_id: null })).toBe("");
  });

  it("monta só parâmetros de baixa cardinalidade", () => {
    const q = queryTerritorio({ status: "em_analise", canal: "whatsapp_business", orgao_rj_id: "00000000-0000-4000-8000-0000000000e1", dias: "30" });
    const p = new URLSearchParams(q);
    expect([...p.keys()].sort()).toEqual(["canal", "dias", "orgao_rj_id", "status"]);
    expect(p.get("status")).toBe("em_analise");
    expect(p.get("canal")).toBe("whatsapp_business");
    expect(p.get("dias")).toBe("30");
  });
});

describe("cliente do território e dos canais", () => {
  it("GET /atendimento/territorio com os filtros, sem cache, e valida o formato", async () => {
    const f = fetchFalso(TERRITORIO);
    const r = await criarClienteAtende(f as unknown as typeof fetch).territorio({ status: "recebida", dias: "7" });
    expect(r.ok).toBe(true);
    const [url, init] = f.mock.calls[0] ?? [];
    expect(url).toBe("/atendimento/territorio?status=recebida&dias=7");
    expect(init?.method).toBe("GET");
    expect(init?.cache).toBe("no-store");
    expect(init?.credentials).toBe("same-origin");
  });

  it("recusa resposta fora do contrato", async () => {
    const f = fetchFalso({ ...TERRITORIO, por_municipio: [{ municipio_ibge: "x" }] });
    const r = await criarClienteAtende(f as unknown as typeof fetch).territorio();
    expect(r).toMatchObject({ ok: false, codigo: "resposta_invalida" });
  });

  it("a lista de demandas leva os filtros de território como parâmetros", async () => {
    const f = fetchFalso({ itens: [], proximo_cursor: null, por_status: {}, pode_escrever: false });
    await criarClienteAtende(f as unknown as typeof fetch).listar({
      municipio_ibge: "3304557",
      regiao: "metropolitana",
      orgao_rj_id: "00000000-0000-4000-8000-0000000000e1",
      dias: "90",
      status_publico: "recebida",
      canal: "email",
    });
    const url = String(f.mock.calls[0]?.[0]);
    const p = new URL(url, "http://x").searchParams;
    expect(p.get("municipio_ibge")).toBe("3304557");
    expect(p.get("regiao")).toBe("metropolitana");
    expect(p.get("orgao_rj_id")).toBe("00000000-0000-4000-8000-0000000000e1");
    expect(p.get("dias")).toBe("90");
    expect(p.get("status_publico")).toBe("recebida");
    expect(p.get("canal")).toBe("email");
  });

  it("canais: GET; simular: POST com {canal} e aceita 201", async () => {
    const painel = { ambiente_dev: true, canais: [], ultimas: [] };
    const g = fetchFalso(painel);
    expect((await criarClienteAtende(g as unknown as typeof fetch).canais()).ok).toBe(true);
    expect(g.mock.calls[0]?.[0]).toBe("/atendimento/canais");

    const p = fetchFalso({ demanda_id: "d", protocolo: "2026-000001", card_id: "c" }, 201);
    const r = await criarClienteAtende(p as unknown as typeof fetch).simularEntrada("email");
    expect(r.ok).toBe(true);
    const [url, init] = p.mock.calls[0] ?? [];
    expect(url).toBe("/atendimento/canais/simular");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify({ canal: "email" }));
  });

  it("mensagens curtas por status, sem ecoar corpo", () => {
    for (const s of [401, 403, 404, 429, 503, 500]) {
      const m = mensagemErroCanais(s);
      expect(m.length).toBeGreaterThan(10);
      expect(m.length).toBeLessThan(100);
    }
    expect(mensagemErroCanais(404)).toContain("desenvolvimento");
    expect(mensagemErroCanais(429)).toContain("Aguarde");
  });
});
