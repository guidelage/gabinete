import { describe, expect, it } from "vitest";

import { cardDoHash, hashDoCard, rotaDoHash } from "../rota";
import type { Mencionavel } from "./api";
import {
  MAX_MENCOES,
  MAX_SUGESTOES,
  alvoDaMencao,
  contemMencao,
  filtrarMencionaveis,
  gatilhoDeMencao,
  idsMencionados,
  inserirMencao,
  partirPorMencoes,
  totalMencionado,
} from "./mencoes";

const pessoa = (id: string, nome: string, handle: string | null = null): Mencionavel => ({
  id,
  nome,
  avatar_versao: null,
  handle,
});
const ANA = pessoa("a1", "Ana");
const ANA_PAULA = pessoa("a2", "Ana Paula Souza");
const JOAO = pessoa("j1", "João da Silva");
const RENATA = pessoa("r1", "Renata Ávila");

describe("gatilho do @", () => {
  it("abre no começo, depois de espaço, de parêntese e de aspas, e guarda o que foi digitado", () => {
    expect(gatilhoDeMencao("@", 1)).toEqual({ inicio: 0, consulta: "" });
    expect(gatilhoDeMencao("oi @ma", 6)).toEqual({ inicio: 3, consulta: "ma" });
    expect(gatilhoDeMencao("(@jo", 4)).toEqual({ inicio: 1, consulta: "jo" });
    expect(gatilhoDeMencao('"@jo', 4)).toEqual({ inicio: 1, consulta: "jo" });
  });

  it("aceita espaço na busca: o nome tem sobrenome", () => {
    expect(gatilhoDeMencao("fale com @Ana Pau", 17)).toEqual({ inicio: 9, consulta: "Ana Pau" });
  });

  it("não abre em e-mail, na linha de baixo, com a busca longa demais ou sem @ antes do cursor", () => {
    expect(gatilhoDeMencao("ana@exemplo.org", 15)).toBeNull();
    expect(gatilhoDeMencao("@ana\nfulano", 11)).toBeNull();
    expect(gatilhoDeMencao(`@${"a".repeat(41)}`, 42)).toBeNull();
    expect(gatilhoDeMencao(`@${"a".repeat(40)}`, 41)).not.toBeNull();
    expect(gatilhoDeMencao("sem arroba", 10)).toBeNull();
    expect(gatilhoDeMencao("@ana depois", 0)).toBeNull(); // o cursor está antes do @
  });

  it("olha só até o cursor, no meio do texto", () => {
    expect(gatilhoDeMencao("oi @ma e mais coisa", 6)).toEqual({ inicio: 3, consulta: "ma" });
  });
});

describe("lista filtrada", () => {
  const todos = [ANA_PAULA, JOAO, RENATA, ANA];

  it("sem acento nem maiúscula, com todas as palavras digitadas", () => {
    expect(filtrarMencionaveis(todos, "avila").map((p) => p.id)).toEqual(["r1"]);
    expect(filtrarMencionaveis(todos, "JOAO SIL").map((p) => p.id)).toEqual(["j1"]);
    expect(filtrarMencionaveis(todos, "zzz")).toEqual([]);
  });

  it("quem começa pelo que foi digitado vem antes; empate, em ordem alfabética", () => {
    expect(filtrarMencionaveis(todos, "ana").map((p) => p.id)).toEqual(["a1", "a2"]);
    expect(filtrarMencionaveis([pessoa("x", "Maria Ana"), ANA], "ana").map((p) => p.id)).toEqual(["a1", "x"]);
  });

  it("com a busca vazia mostra todos (até o teto) e nunca a própria pessoa", () => {
    expect(filtrarMencionaveis(todos, "").length).toBe(4);
    expect(filtrarMencionaveis(todos, "", "j1").map((p) => p.id)).not.toContain("j1");
    const muitos = Array.from({ length: 30 }, (_, i) => pessoa(`p${i}`, `Pessoa ${String(i).padStart(2, "0")}`));
    expect(filtrarMencionaveis(muitos, "")).toHaveLength(MAX_SUGESTOES);
  });
});

describe("inserir a escolha", () => {
  it("troca o @ e o que foi digitado por @Nome e um espaço, com o cursor depois dele", () => {
    const texto = "oi @ana pau";
    const g = gatilhoDeMencao(texto, texto.length);
    expect(g).not.toBeNull();
    const r = inserirMencao(texto, g!, texto.length, "Ana Paula Souza");
    expect(r.texto).toBe("oi @Ana Paula Souza ");
    expect(r.cursor).toBe(r.texto.length);
  });

  it("no meio do texto, não põe segundo espaço se já houver um", () => {
    const texto = "oi @an e depois";
    const g = gatilhoDeMencao(texto, 6)!;
    const r = inserirMencao(texto, g, 6, "Ana");
    expect(r.texto).toBe("oi @Ana e depois");
    expect(r.texto.slice(r.cursor)).toBe("e depois");
  });
});

describe("quem é avisado", () => {
  it("só vai o id de quem foi escolhido E ainda está escrito como @Nome", () => {
    const escolhidos = [ANA, JOAO];
    expect(idsMencionados("@Ana e @João da Silva, vejam", escolhidos)).toEqual(["a1", "j1"]);
    expect(idsMencionados("apaguei o resto: @Ana", escolhidos)).toEqual(["a1"]);
    expect(idsMencionados("nada de arroba", escolhidos)).toEqual([]);
  });

  it("o nome é exato: sem @ não vale, colado em letra não vale, com pontuação depois vale", () => {
    expect(contemMencao("Ana", "Ana")).toBe(false);
    expect(contemMencao("@Ana,", "Ana")).toBe(true);
    expect(contemMencao("@Anabela", "Ana")).toBe(false);
    expect(contemMencao("x@Ana", "Ana")).toBe(false);
    expect(contemMencao("@ana", "Ana")).toBe(false); // maiúscula conta: é o nome que a lista mostrou
  });

  it("nome com caractere especial de expressão regular não quebra a busca", () => {
    expect(contemMencao("oi @Dr. (Zé) [A+]", "Dr. (Zé) [A+]")).toBe(true);
    expect(contemMencao("oi @Drx (Zé) [A+]", "Dr. (Zé) [A+]")).toBe(false);
  });

  it("nunca passa de 10 pessoas e não repete id", () => {
    const muitos = Array.from({ length: 15 }, (_, i) => pessoa(`p${i}`, `Pessoa${i}x`));
    const texto = muitos.map((p) => `@${p.nome}`).join(" ");
    expect(idsMencionados(texto, muitos)).toHaveLength(MAX_MENCOES);
    expect(idsMencionados("@Ana", [ANA, ANA])).toEqual(["a1"]);
    expect(totalMencionado(texto, muitos)).toBe(15);
  });
});

describe("destaque no comentário", () => {
  it("o nome mais longo ganha do mais curto que é prefixo dele", () => {
    const t = partirPorMencoes("@Ana Paula Souza e @Ana vão ver", ["Ana", "Ana Paula Souza"]);
    expect(t.filter((x) => x.mencao).map((x) => x.texto)).toEqual(["@Ana Paula Souza", "@Ana"]);
    expect(t.map((x) => x.texto).join("")).toBe("@Ana Paula Souza e @Ana vão ver");
  });

  it("sem nome conhecido ou sem menção, o texto fica inteiro e sem destaque", () => {
    expect(partirPorMencoes("oi @Fulano", [])).toEqual([{ texto: "oi @Fulano", mencao: false }]);
    expect(partirPorMencoes("oi @Fulano", ["Ana"])).toEqual([{ texto: "oi @Fulano", mencao: false }]);
    expect(partirPorMencoes("", ["Ana"])).toEqual([{ texto: "", mencao: false }]);
  });

  it("repetidos e vazios nos nomes não atrapalham; o texto original se reconstrói sempre", () => {
    const original = "@Ana, @Ana! e (@Ana)\nlinha 2 @Ana";
    const t = partirPorMencoes(original, ["Ana", "Ana", ""]);
    expect(t.filter((x) => x.mencao)).toHaveLength(4);
    expect(t.map((x) => x.texto).join("")).toBe(original);
  });
});

describe("endereço do card", () => {
  const ID = "c0000000-0000-4000-8000-000000000001";

  it("só um UUID vale; maiúsculas viram minúsculas", () => {
    expect(cardDoHash(`#/mesa/card/${ID}`)).toBe(ID);
    expect(cardDoHash(`#/mesa/card/${ID.toUpperCase()}`)).toBe(ID);
    expect(cardDoHash("#/mesa/card/nao-e-uuid")).toBeNull();
    expect(cardDoHash(`#/mesa/card/${ID}/extra`)).toBeNull();
    expect(cardDoHash(`#/mesa/card/${ID}?x=1`)).toBeNull();
    expect(cardDoHash("#/mesa")).toBeNull();
    expect(cardDoHash("")).toBeNull();
  });

  it("é uma rota da Mesa, e hashDoCard faz o caminho inverso", () => {
    expect(rotaDoHash(`#/mesa/card/${ID}`)).toBe("mesa");
    expect(rotaDoHash("#/mesa/card/lixo")).toBeNull();
    expect(cardDoHash(hashDoCard(ID))).toBe(ID);
  });
});

describe("@handle (PR #43)", () => {
  const ANA_H = pessoa("h1", "Ana Maria Souza", "ana.souza");
  const ANA_P = pessoa("h2", "Ana Paula Lima", "ana.paula");
  const SEM = pessoa("h3", "Pessoa Nova", null);

  it("o que entra no texto é o handle; sem handle, o nome", () => {
    expect(alvoDaMencao(ANA_H)).toBe("ana.souza");
    expect(alvoDaMencao(SEM)).toBe("Pessoa Nova");
    const g = gatilhoDeMencao("oi @an", 6);
    expect(g).not.toBeNull();
    if (g) expect(inserirMencao("oi @an", g, 6, alvoDaMencao(ANA_H))).toEqual({ texto: "oi @ana.souza ", cursor: 14 });
  });

  it("a busca acha por handle e por nome (sem caixa nem acento), e quem começa pelo digitado vem primeiro", () => {
    const todos = [SEM, ANA_P, ANA_H];
    expect(filtrarMencionaveis(todos, "ana.p").map((p) => p.id)).toEqual(["h2"]);
    expect(filtrarMencionaveis(todos, "SOUZA").map((p) => p.id)).toEqual(["h1"]);
    expect(filtrarMencionaveis(todos, "ana.").map((p) => p.id)).toEqual(["h1", "h2"]); // empate: ordem alfabética do nome
    expect(filtrarMencionaveis(todos, "nova").map((p) => p.id)).toEqual(["h3"]);
    expect(filtrarMencionaveis(todos, "zzz")).toEqual([]);
  });

  it("@ana não vale dentro de @ana.souza nem de @ana-maria, mas vale com ponto final de frase", () => {
    expect(contemMencao("oi @ana.souza", "ana")).toBe(false);
    expect(contemMencao("oi @ana-maria", "ana")).toBe(false);
    expect(contemMencao("oi @ana.", "ana")).toBe(true);
    expect(contemMencao("oi @ana, tudo bem", "ana")).toBe(true);
    expect(contemMencao("oi @ana.souza.", "ana.souza")).toBe(true);
    expect(contemMencao("mail ana.souza@x.org", "ana.souza")).toBe(false);
  });

  it("os ids enviados vêm de quem foi escolhido E ainda está no texto, por handle ou pelo @Nome antigo", () => {
    expect(idsMencionados("oi @ana.souza e @Pessoa Nova", [ANA_H, ANA_P, SEM])).toEqual(["h1", "h3"]);
    expect(idsMencionados("oi @ana.paula", [ANA_H, ANA_P])).toEqual(["h2"]);
    expect(idsMencionados("oi @ana.sou", [ANA_H])).toEqual([]);
    expect(totalMencionado("@ana.souza @ana.paula", [ANA_H, ANA_P])).toBe(2);
  });

  it("o destaque reconhece handle (novo) e @Nome exato (comentário antigo), pelo mais longo", () => {
    const alvos = ["Ana Maria Souza", "ana.souza", "ana", "Ana Paula Lima", "ana.paula"];
    const trechos = partirPorMencoes("@ana.souza viu; @Ana Paula Lima também; @ana.paula e @ana.", alvos);
    expect(trechos.filter((t) => t.mencao).map((t) => t.texto)).toEqual([
      "@ana.souza",
      "@Ana Paula Lima",
      "@ana.paula",
      "@ana",
    ]);
  });
});
