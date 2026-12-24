// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";

import { MinhaFila } from "./MinhaFila";
import {
  AREA_ATEND,
  EU,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  digitar,
  montar,
  ok,
  pagina,
  opcoesDe,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => {
  tela?.desmontar();
  document.body.innerHTML = "";
});

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true });

const atrasado = card({ titulo: "Ofício atrasado", status: "a_fazer", prazo_interno: "2020-01-01", situacao_prazo: "atrasado" });
const comPrazo = card({ titulo: "Relatório futuro", status: "a_fazer", prazo_interno: "2099-01-01", situacao_prazo: "em_dia" });
const semPrazo = card({ titulo: "Sem data", status: "em_andamento", prioridade: "media" });

describe("Minha fila (S4)", () => {
  it("o H1 é sempre 'Minha fila', com as 4 abas (a ativa marcada) e sem faixa de KPIs de área", async () => {
    const cliente = clienteFalso({ areas: async () => ok([ATEND]), minhaFila: async () => pagina([atrasado]) });
    tela = montar();
    await tela.render(<MinhaFila cliente={cliente} usuarioId={EU} />);
    expect(tela.caixa.querySelector("h1")?.textContent).toContain("Minha fila");
    const abas = [...tela.caixa.querySelectorAll("nav[aria-label='Visões'] a")];
    expect(abas.map((a) => a.textContent)).toEqual(["Quadro", "Tabela", "Cronograma", "Minha fila"]);
    expect(abas.find((a) => a.getAttribute("aria-current") === "page")?.textContent).toBe("Minha fila");
    expect(tela.caixa.querySelector("[aria-label='Indicadores da área']")).toBeNull();
    expect(cliente.resumo).not.toHaveBeenCalled();
  });

  it("agrupa em Atrasados, Com prazo e Sem prazo, na ordem, com a contagem; grupo vazio não aparece", async () => {
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      minhaFila: async () => pagina([semPrazo, comPrazo, atrasado]),
    });
    tela = montar();
    await tela.render(<MinhaFila cliente={cliente} usuarioId={EU} />);
    const grupos = [...tela.caixa.querySelectorAll("section h2")].map((h) => h.textContent);
    expect(grupos).toEqual(["Atrasados1", "Com prazo1", "Sem prazo1"]);
    const doAtrasados = tela.caixa.querySelector("section[aria-labelledby='fila-atrasados']");
    expect(doAtrasados?.textContent).toContain("Ofício atrasado");
    expect(tela.caixa.querySelector("section[aria-labelledby='fila-atencao']")).toBeNull();
    // Linha alinhada: colunas fixas no md (a mesma classe em todas as linhas).
    const classes = new Set([...tela.caixa.querySelectorAll("li button")].map((b) => b.className.match(/md:grid-cols-\[[^\]]+\]/)?.[0]));
    expect(classes.size).toBe(1);
    // Sem prazo: célula vazia, só o leitor de tela ouve.
    const semData = [...tela.caixa.querySelectorAll("li button")].find((b) => b.textContent?.includes("Sem data"));
    expect(semData?.textContent).toContain("Sem prazo");
    expect(semData?.textContent).not.toContain("—");
  });

  it("Pulso: atrasados, WIP x/3 e parados há 7 dias; clicar em Parados liga o filtro de atividade", async () => {
    const parado = card({ titulo: "Parado", status: "em_andamento", ultima_atividade_em: "2020-01-01T00:00:00+00:00" });
    const pedidos: (string | null | undefined)[] = [];
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      minhaFila: async (_c?: string | null, a?: string | null) => {
        pedidos.push(a);
        return pagina(a === "parado_7d" ? [parado] : [parado, atrasado, semPrazo]);
      },
    });
    tela = montar();
    await tela.render(<MinhaFila cliente={cliente} usuarioId={EU} />);
    const pulso = tela.caixa.querySelector("aside[aria-label='Pulso da fila']");
    expect(pulso?.textContent).toContain("2/3"); // dois em andamento
    expect(pulso?.querySelector("progress")?.getAttribute("max")).toBe("3");
    const botaoParados = botao(pulso as ParentNode, "") ?? [...(pulso?.querySelectorAll("button") ?? [])][0];
    expect(botaoParados?.getAttribute("aria-pressed")).toBe("false");
    await clicar(botaoParados);
    expect(pedidos.at(-1)).toBe("parado_7d");
    expect(tela.caixa.querySelector("aside button")?.getAttribute("aria-pressed")).toBe("true");
    expect((tela.caixa.querySelector("[data-seletor]") as HTMLButtonElement).value).toBe("parado_7d");
    await clicar(tela.caixa.querySelector("aside button")); // desliga
    expect(pedidos.at(-1)).toBeNull();
  });

  it("o filtro Atividade tem 6 opções, recarrega do começo e o vazio oferece 'Limpar filtro'", async () => {
    const pedidos: { cursor: string | null | undefined; atividade: string | null | undefined }[] = [];
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      minhaFila: async (cursor?: string | null, atividade?: string | null) => {
        pedidos.push({ cursor, atividade });
        return atividade ? pagina([]) : pagina([semPrazo], "C2");
      },
    });
    tela = montar();
    await tela.render(<MinhaFila cliente={cliente} usuarioId={EU} />);
    const seletor = tela.caixa.querySelector("[data-seletor]");
    expect((await opcoesDe(seletor)).map((o) => o.texto)).toEqual([
      "Qualquer",
      "Com atividade nas últimas 24 horas",
      "Com atividade nos últimos 7 dias",
      "Parados há mais de 7 dias",
      "Parados há mais de 14 dias",
      "Parados há mais de 30 dias",
    ]);
    expect(tela.caixa.querySelector("label[for]")?.textContent).toBe("Atividade");
    await digitar(seletor, "parado_14d");
    expect(pedidos.at(-1)).toEqual({ cursor: null, atividade: "parado_14d" }); // sem cursor: do começo
    expect(tela.caixa.textContent).toContain("Nenhum card parado há mais de 14 dias.");
    await clicar(botao(tela.caixa, "Limpar filtro"));
    expect(pedidos.at(-1)?.atividade).toBeNull();
    expect(tela.caixa.textContent).toContain("Sem data");
  });

  it("com cursor, o Pulso avisa que os números contam só o que chegou; sem style=", async () => {
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      minhaFila: async () => pagina([semPrazo], "C2"),
    });
    tela = montar();
    await tela.render(<MinhaFila cliente={cliente} usuarioId={EU} />);
    expect(tela.caixa.querySelector("aside")?.textContent).toContain("há mais");
    expect(document.querySelectorAll("style")).toHaveLength(0);
  });
});
