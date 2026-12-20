import { describe, expect, it } from "vitest";

import { criarClienteEleitoral, ehResumoArquivo } from "./eleitoral-api";

const COMPLETO = {
  formato: "csv",
  linhas_lidas: 10,
  inseridos: 8,
  atualizados: 1,
  locais_inseridos: 0,
  locais_atualizados: 0,
  rejeitadas_total: 1,
  rejeitadas: [{ linha: 3, motivo: "linha_invalida" }],
  anos: [2026],
  candidatos: ["Mandato"],
  municipios: 2,
  bairros: 5,
  locais: 7,
};

describe("ehResumoArquivo", () => {
  it("aceita o resumo completo", () => {
    expect(ehResumoArquivo(COMPLETO)).toBe(true);
  });

  it("rejeita, sem lançar, payload sem candidatos ou sem os campos numéricos", () => {
    const { candidatos: _c, ...semCandidatos } = COMPLETO;
    const { municipios: _m, ...semMunicipios } = COMPLETO;
    for (const ruim of [semCandidatos, semMunicipios, { ...COMPLETO, bairros: "5" }, { ...COMPLETO, locais: Number.NaN }, { ...COMPLETO, rejeitadas_total: undefined }, { ...COMPLETO, candidatos: [1] }, { ...COMPLETO, anos: ["2026"] }, null, [], "x"]) {
      expect(() => ehResumoArquivo(ruim)).not.toThrow();
      expect(ehResumoArquivo(ruim)).toBe(false);
    }
  });

  it("o cliente devolve falha (não dados) quando o resumo vem incompleto", async () => {
    const { candidatos: _c, ...legado } = COMPLETO;
    const buscar = (async () => new Response(JSON.stringify(legado), { status: 200 })) as unknown as typeof fetch;
    const r = await criarClienteEleitoral(buscar).importarArquivo({ arquivo: new File(["x"], "a.csv") });
    expect(r.ok).toBe(false);
  });
});
