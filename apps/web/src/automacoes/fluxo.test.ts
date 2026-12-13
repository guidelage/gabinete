// PR #64: regras puras do editor de fluxos: ligação (as mesmas do servidor), ímã, desfazer, geometria e marcação por @.
import { describe, expect, it } from "vitest";

import type { Catalogo, Grafo } from "./api";
import {
  adicionarNo,
  alvoDoIma,
  caminhoDaLigacao,
  configPadrao,
  desfazer,
  desligar,
  empurrar,
  entradaDe,
  historicoVazio,
  ligar,
  marca,
  MAX_NOS,
  podeLigar,
  problemaDoNo,
  removerNo,
  resumoDoNo,
  saidaDe,
} from "./fluxo";

const grafo = (): Grafo => ({
  nos: [
    { id: "g", tipo: "gatilho", x: 0, y: 0, config: {} },
    { id: "c1", tipo: "condicao", x: 300, y: 0, config: { campo: "prioridade", op: "igual", valor: "alta" } },
    { id: "a1", tipo: "acao", x: 600, y: 0, config: { acao: "notificar", usuarios: [], area: "chefia" } },
    { id: "a2", tipo: "acao", x: 900, y: 0, config: { acao: "notificar", usuarios: [], area: "chefia" } },
  ],
  arestas: [{ de: "g", para: "c1" }, { de: "c1", para: "a1" }],
});

const CATALOGO = {
  pode_gerir: true,
  acoes: ["notificar", "criar_card", "aplicar_etiqueta", "atribuir_responsavel"],
  areas: ["chefia"],
  prioridades: ["media"],
  modelos: [],
  gatilhos: [{ tipo: "novo_protocolo_urgente", rotulo: "Novo protocolo urgente", evento_exemplo: {}, campos: [{ campo: "prioridade", tipo: "enum", valores: ["alta", "urgente"], operadores: ["igual", "diferente"] }] }],
} as unknown as Catalogo;

describe("podeLigar / ligar", () => {
  it("aceita o que o servidor aceita e recusa o que ele recusa", () => {
    const g = grafo();
    expect(podeLigar(g, "a1", "a2")).toBeNull();
    expect(podeLigar(g, "g", "c1")).toBe("repetida");
    expect(podeLigar(g, "a1", "a1")).toBe("mesmo_no");
    expect(podeLigar(g, "a1", "g")).toBe("entrada_do_gatilho");
    expect(podeLigar(g, "a1", "c1")).toBe("acao_so_leva_a_acao");
    expect(podeLigar(g, "zzz", "a1")).toBe("no_inexistente");
  });
  it("recusa ciclo (condição que volta a uma condição anterior)", () => {
    const g: Grafo = { ...grafo(), nos: [...grafo().nos, { id: "c2", tipo: "condicao", x: 0, y: 0, config: {} }], arestas: [{ de: "c1", para: "c2" }] };
    expect(podeLigar(g, "c2", "c1")).toBe("ciclo");
  });
  it("ligar e desligar são imutáveis e respeitam a regra", () => {
    const g = grafo();
    const novo = ligar(g, "a1", "a2");
    expect(novo.arestas).toHaveLength(3);
    expect(g.arestas).toHaveLength(2);
    expect(ligar(g, "a1", "g")).toBe(g);
    expect(desligar(novo, "a1", "a2").arestas).toHaveLength(2);
  });
});

describe("blocos", () => {
  it("o gatilho nunca é removido; remover um bloco leva as ligações dele", () => {
    const g = grafo();
    expect(removerNo(g, "g")).toBe(g);
    const sem = removerNo(g, "c1");
    expect(sem.nos.map((n) => n.id)).toEqual(["g", "a1", "a2"]);
    expect(sem.arestas).toEqual([]);
  });
  it("adicionar usa id livre e respeita o limite de 30 blocos", () => {
    const r = adicionarNo(grafo(), "condicao", { x: 10.4, y: 20.6 }, "novo_protocolo_urgente", CATALOGO);
    expect(r?.id).toBe("c2");
    expect(r?.grafo.nos.at(-1)).toMatchObject({ x: 10, y: 21, config: { campo: "prioridade", op: "igual", valor: "alta" } });
    const cheio: Grafo = { nos: Array.from({ length: MAX_NOS }, (_, i) => ({ id: `n${i}`, tipo: "acao", x: 0, y: 0, config: {} })), arestas: [] };
    expect(adicionarNo(cheio, "acao", { x: 0, y: 0 }, "novo_protocolo_urgente", CATALOGO)).toBeNull();
  });
  it("config padrão por ação e problema de bloco incompleto", () => {
    expect(configPadrao("acao", "novo_protocolo_urgente", CATALOGO, "criar_card")).toMatchObject({ acao: "criar_card", area: "legislativo" });
    expect(problemaDoNo({ id: "a", tipo: "acao", x: 0, y: 0, config: { acao: "notificar", usuarios: [], area: null } })).toBe("Escolha quem será avisado.");
    expect(problemaDoNo({ id: "a", tipo: "acao", x: 0, y: 0, config: { acao: "notificar", usuarios: [], area: "chefia" } })).toBeNull();
    expect(problemaDoNo({ id: "a", tipo: "acao", x: 0, y: 0, config: { acao: "atribuir_responsavel", usuario_id: "" } })).toBe("Escolha a pessoa.");
  });
});

describe("ímã, geometria e desfazer", () => {
  it("o ímã encaixa na entrada mais próxima que aceita a ligação, e não encaixa longe", () => {
    const g = grafo();
    const e = entradaDe(g.nos[3]!);
    expect(alvoDoIma(g, "a1", { x: e.x - 10, y: e.y + 6 })).toBe("a2");
    expect(alvoDoIma(g, "a1", { x: e.x - 200, y: e.y + 200 })).toBeNull();
    expect(alvoDoIma(g, "a1", { x: g.nos[0]!.x + 5, y: g.nos[0]!.y + 5 })).toBeNull(); // sobre o gatilho: não aceita
  });
  it("a curva sai da direita de um bloco e entra na esquerda do outro", () => {
    const d = caminhoDaLigacao(saidaDe({ x: 0, y: 0 }), entradaDe({ x: 400, y: 100 }));
    expect(d.startsWith("M 224 38 C")).toBe(true);
    expect(d.endsWith("400 138")).toBe(true);
  });
  it("desfazer devolve o grafo anterior e esvazia a pilha", () => {
    const a = grafo();
    const h = empurrar(historicoVazio, a);
    const r = desfazer(h);
    expect(r.grafo).toBe(a);
    expect(desfazer(r.historico).grafo).toBeNull();
  });
});

describe("marcação por @ ou nome", () => {
  const pessoas = [{ id: "u1", nome: "Ana Souza", handle: "ana" }, { id: "u2", nome: "Beto", handle: null }];
  it("a marca é @handle, ou o nome sem handle", () => {
    expect(marca(pessoas[0]!)).toBe("@ana");
    expect(marca(pessoas[1]!)).toBe("Beto");
  });
  it("o bloco mostra a marca de quem será avisado, nunca o id", () => {
    const r = resumoDoNo({ id: "a", tipo: "acao", x: 0, y: 0, config: { acao: "notificar", usuarios: ["u1", "u2"], area: null } }, CATALOGO, "novo_protocolo_urgente", pessoas);
    expect(r.detalhe).toBe("@ana, Beto");
    expect(r.detalhe).not.toContain("u1");
  });
});
