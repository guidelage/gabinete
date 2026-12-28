// PR #64: as regras puras da tela de APIs Públicas (o que cada fonte mostra) e o texto de "Copiar resumo".
import { describe, expect, it } from "vitest";

import type { ResultadoApi } from "./api";
import { AREA_PADRAO_DA_FONTE, entradasDoResultado, mensagemDaApiPublica, recorteDoPncp, resumoParaCopiar } from "./resultado";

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

describe("recorteDoPncp", () => {
  const recorte = { modalidade: 6, modalidade_nome: "Pregão eletrônico", uf: "RJ", de: "2026-11-27", ate: "2026-12-27", pagina: 1 };
  const pncp = (dados: Record<string, unknown>) => recorteDoPncp(r("pncp", { recorte, itens: [], ...dados }));

  it("diz a modalidade, a UF, o período e quanto foi lido (sem deslocar o dia em nenhum fuso)", () => {
    expect(pncp({ analisados: 50, total_no_periodo: 1234, correspondencias: 0 })?.linha).toBe(
      "Recorte consultado: pregão eletrônico (RJ), publicações de 27/11/2026 a 27/12/2026. Analisados 50 de 1.234 registros do período (página 1).",
    );
  });

  it("sem resultado numa leitura parcial, nunca afirma que não existe contratação", () => {
    const vazio = pncp({ analisados: 50, total_no_periodo: 1234, correspondencias: 0 })?.vazio;
    expect(vazio).toContain("Nada encontrado nos 50 registros analisados");
    expect(vazio).toContain("Isso não quer dizer que não existam contratações");
    expect(vazio).toContain("1.184 registros do período não foram lidos");
    expect(vazio).toContain("outras modalidades ficam fora");
  });

  it("leitura completa do período, período sem registro e total não informado", () => {
    expect(pncp({ analisados: 12, total_no_periodo: 12 })?.vazio).toBe(
      "Nenhum dos 12 registros de pregão eletrônico do período cita o termo. Outras modalidades ficam fora desta busca.",
    );
    expect(pncp({ analisados: 0, total_no_periodo: 0 })?.vazio).toBe(
      "Nenhum registro de pregão eletrônico publicado nesse período. Outras modalidades ficam fora desta busca.",
    );
    const semTotal = pncp({ analisados: 50, total_no_periodo: null });
    expect(semTotal?.linha).toContain("Analisados 50 registros (página 1); a fonte não informou o total do período.");
    expect(semTotal?.vazio).toContain("pode haver outros registros no período");
  });

  it("avisa quando há mais correspondências do que as mostradas; sem recorte, não inventa um", () => {
    const itens = Array.from({ length: 20 }, () => ({}));
    expect(pncp({ itens, analisados: 50, total_no_periodo: 60, correspondencias: 27 })?.linha).toContain("Mostrando 20 de 27 correspondências.");
    expect(recorteDoPncp(r("pncp", { itens: [] }))).toBeNull();
    expect(recorteDoPncp(r("camara", { recorte, itens: [] }))).toBeNull();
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
