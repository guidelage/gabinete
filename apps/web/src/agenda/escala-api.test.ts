import { describe, expect, it, vi } from "vitest";

import { criarClienteAgenda, ehRegraEscala } from "./api";
import { REGRA, escalaDaSemana } from "./teste-apoio";
import { dataDepoisDe, diaIso, intervaloDaSemana, textoDaVigencia } from "./regras";

const resposta = (corpo: unknown, status = 200) => ({ ok: status < 400, status, json: async () => corpo }) as unknown as Response;

describe("cliente da escala", () => {
  it("lê a matriz resolvida e recusa resposta fora do formato", async () => {
    const buscar = vi.fn(async (_u: string) => resposta(escalaDaSemana()));
    const c = criarClienteAgenda(buscar as unknown as typeof fetch);
    const r = await c.escala("2026-12-14");
    expect(r.ok).toBe(true);
    expect(buscar.mock.calls[0]?.[0]).toBe("/agenda/escala?inicio=2026-12-14");

    const torta = escalaDaSemana();
    const quebrada = { ...torta, pessoas: [{ ...torta.pessoas[0], dias: [] }] };
    const ruim = criarClienteAgenda((async () => resposta(quebrada)) as unknown as typeof fetch);
    expect((await ruim.escala()).ok).toBe(false);
  });

  it("cria em lote (POST com usuario_id e regras), edita (PATCH) e encerra (DELETE)", async () => {
    const buscar = vi.fn(async (_u: string, init?: RequestInit) => (init?.method === "DELETE" ? resposta(null, 204) : resposta(init?.method === "POST" ? { regras: [REGRA] } : REGRA)));
    const c = criarClienteAgenda(buscar as unknown as typeof fetch);
    const nova = { tipo: "gabinete" as const, recorrente: true, dias_semana: [2], data_inicio: "2026-12-14", data_fim: "2027-03-14" };
    expect((await c.escalaCriar("u1", [nova])).ok).toBe(true);
    expect(JSON.parse(String(buscar.mock.calls[0]?.[1]?.body))).toEqual({ usuario_id: "u1", regras: [nova] });
    expect((await c.escalaEditar(REGRA.id, { data_fim: "2027-01-23" })).ok).toBe(true);
    expect(buscar.mock.calls[1]?.[1]?.method).toBe("PATCH");
    expect((await c.escalaEncerrar(REGRA.id)).ok).toBe(true);
    expect(buscar.mock.calls[2]?.[1]?.method).toBe("DELETE");
  });

  it("valida a regra: tipo fora dos 6 ou dia da semana fora de 1 a 7 é recusado", () => {
    expect(ehRegraEscala(REGRA)).toBe(true);
    expect(ehRegraEscala({ ...REGRA, tipo: "reuniao" })).toBe(false);
    expect(ehRegraEscala({ ...REGRA, dias_semana: [0, 8] })).toBe(false);
  });
});

describe("regras de data da escala", () => {
  it("dia ISO, vigência e prazo", () => {
    expect(diaIso("2026-12-14")).toBe(1); // segunda
    expect(diaIso("2026-12-20")).toBe(7); // domingo
    expect(textoDaVigencia("2027-03-11", 90)).toBe("até 11/03 · 90d");
    expect(dataDepoisDe("2026-12-14", 90)).toBe("2027-03-14");
    expect(intervaloDaSemana("2026-12-14", "2026-12-20")).toBe("14–20 dezembro de 2026");
  });
});
