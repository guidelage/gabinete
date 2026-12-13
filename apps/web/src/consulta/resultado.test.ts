// PR #64: as regras puras da tela de APIs Públicas (o que cada fonte mostra) e o texto de "Copiar resumo".
import { describe, expect, it } from "vitest";

import type { ResultadoApi } from "./api";
import { AREA_PADRAO_DA_FONTE, entradasDoResultado, mensagemDaApiPublica, resumoParaCopiar } from "./resultado";

const r = (fonte: ResultadoApi["fonte"], dados: Record<string, unknown>): ResultadoApi => ({ fonte, rotulo: fonte, dados });

describe("entradasDoResultado", () => {
  it("CNPJ vira um cartão com razão social, situação e sócios", () => {
    const [e] = entradasDoResultado(r("brasilapi", { cnpj: "11222333000181", razao_social: "EMPRESA TESTE LTDA", situacao: "ATIVA", municipio: "NITEROI", uf: "RJ", socios: ["ANA", "BIA"] }));
    expect(e?.titulo).toBe("EMPRESA TESTE LTDA");
    expect(e?.resumo).toContain("ATIVA");
    expect(e?.resumo).toContain("Sócios: ANA, BIA");
    expect(e?.url).toBeNull();
  });

  it("CEP, PNCP, Câmara, Senado e DataJud", () => {
    expect(entradasDoResultado(r("brasilapi", { cep: "20010000", logradouro: "Rua A", bairro: "Centro", municipio: "Rio", uf: "RJ" }))[0]?.titulo).toBe("Rua A");
    const pncp = entradasDoResultado(r("pncp", { itens: [{ titulo: "Pregão 1", orgao: "SES", valor: "100", url: "https://pncp.gov.br/app/x/1" }] }))[0];
    expect(pncp?.resumo).toContain("R$ 100");
    expect(pncp?.url).toBe("https://pncp.gov.br/app/x/1");
    expect(entradasDoResultado(r("camara", { itens: [{ id: 7, sigla: "PL", numero: "12", ano: "2026", ementa: "Dispõe sobre X", url: "https://www.camara.leg.br/p" }] }))[0]?.titulo).toBe("PL · 12/2026");
    expect(entradasDoResultado(r("senado", { itens: [{ id: 9, sigla: "PLS", numero: "3", ano: "2025", ementa: "Y", url: "u" }] }))[0]?.resumo).toBe("Y");
    const dj = entradasDoResultado(r("datajud", { itens: [{ numero: "0000001", tribunal: "TJRJ", ultimos_movimentos: [{ nome: "Distribuição" }, { nome: "Sentença" }] }] }))[0];
    expect(dj?.titulo).toBe("Processo 0000001");
    expect(dj?.resumo).toContain("Distribuição; Sentença");
  });

  it("sem itens, devolve lista vazia (nada é inventado)", () => {
    expect(entradasDoResultado(r("pncp", { itens: [] }))).toEqual([]);
    expect(entradasDoResultado(r("camara", {}))).toEqual([]);
  });
});

describe("mensagens e áreas", () => {
  it("traduz os códigos da API e não vaza código desconhecido de fonte", () => {
    expect(mensagemDaApiPublica("cnpj_invalido", "x")).toContain("CNPJ inválido");
    expect(mensagemDaApiPublica("fonte_algo_novo", "x")).toBe("Não foi possível consultar a fonte oficial agora.");
    expect(mensagemDaApiPublica("outro", "padrão")).toBe("padrão");
  });
  it("área padrão do card: proposição vai ao Legislativo; o resto, à Fiscalização", () => {
    expect(AREA_PADRAO_DA_FONTE.camara).toBe("legislativo");
    expect(AREA_PADRAO_DA_FONTE.senado).toBe("legislativo");
    expect(AREA_PADRAO_DA_FONTE.pncp).toBe("fiscalizacao");
  });
  it("copiar resumo traz a pergunta, a resposta e as fontes", () => {
    const t = resumoParaCopiar("Quais demandas?", "Há 2.", [{ rotulo: "Card A", href: "#/mesa/card/1" }]);
    expect(t).toContain("Consulta30 — Quais demandas?");
    expect(t).toContain("- Card A (#/mesa/card/1)");
    expect(resumoParaCopiar("p", "r", [])).not.toContain("Fontes");
  });
});
