// A exportação é um link da própria API: a URL leva o recorte da tela e a conferência antes do download não baixa nada.
import { describe, expect, it } from "vitest";

import { criarClienteEleitoral, urlExportarEleitoral, type PainelEleitoral } from "./eleitoral-api";

const PAINEL: PainelEleitoral = { vazio: false, nivel: "municipio", anos_disponiveis: [2024, 2026], candidatos: ["Ana & Bia"], candidato: "Ana & Bia", ano: 2026, ano_comparacao: 2024 };

describe("urlExportarEleitoral", () => {
  it("município: sem município, zona nem bairro", () => {
    expect(urlExportarEleitoral("csv", "municipio", PAINEL, "3304557", { busca: "  ", zona: "1", bairros: ["Tijuca"] })).toBe(
      "/territorio/eleitoral/exportar?visao=municipio&formato=csv&ano=2026&ano_comparacao=2024&candidato=Ana+%26+Bia",
    );
  });
  it("local: município, zona, busca e as grafias do bairro", () => {
    expect(urlExportarEleitoral("xlsx", "local", PAINEL, "3304557", { busca: "escola", zona: "219", bairros: ["Tijuca", "TIJUCA"] })).toBe(
      "/territorio/eleitoral/exportar?visao=local&formato=xlsx&ano=2026&ano_comparacao=2024&candidato=Ana+%26+Bia&municipio_ibge=3304557&zona=219&busca=escola&bairro=Tijuca&bairro=TIJUCA",
    );
  });
  it("sem comparação manda comparar=false", () => {
    expect(urlExportarEleitoral("csv", "voto_presenca", { ...PAINEL, ano_comparacao: null }, "", { busca: "" })).toContain("comparar=false");
  });
});

describe("conferirExportacao", () => {
  it("pergunta com conferir=true e devolve o código do servidor quando recusa", async () => {
    const pedidos: string[] = [];
    const buscar = (async (url: string) => {
      pedidos.push(url);
      return new Response(JSON.stringify({ detail: "sem_dados_para_exportar" }), { status: 404 });
    }) as unknown as typeof fetch;
    const r = await criarClienteEleitoral(buscar).conferirExportacao("/territorio/eleitoral/exportar?visao=municipio&formato=csv");
    expect(pedidos).toEqual(["/territorio/eleitoral/exportar?visao=municipio&formato=csv&conferir=true"]);
    expect(r).toMatchObject({ ok: false, status: 404, codigo: "sem_dados_para_exportar" });
  });
});
