// @vitest-environment happy-dom
// Visão "Todas as áreas" (PR #42): só chefia e deputado a veem. Aqui: o cliente fala com as rotas certas, o seletor
// oferece a opção só a quem pode, o Quadro, a Tabela e a gaveta do Cronograma rotulam a área de cada card, e o
// "Novo card" nesse modo exige escolher a área antes de salvar.
import { afterEach, describe, expect, it } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { TODAS_AS_AREAS, criarCliente, type Card, type Status } from "./api";
import { descricaoDoChip } from "./Cronograma";
import { Quadro } from "./Quadro";
import {
  AREA_ATEND,
  AREA_FISC,
  EU,
  area,
  botao,
  card,
  clienteFalso,
  clicar,
  digitar,
  escolherNoCombobox,
  esperar,
  montar,
  ok,
  opcoesDoCombobox,
  pagina,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true });
const FISC = area({ id: AREA_FISC, codigo: "fiscalizacao", nome: "Fiscalização", pode_escrever: true });
const SO_LEITURA = area({ id: "a0000000-0000-4000-8000-000000000003", codigo: "chefia", nome: "Chefia", pode_escrever: false });

const DOIS = [
  card({ titulo: "Do atendimento", area_id: AREA_ATEND, area_codigo: "atendimento" }),
  card({ titulo: "Da fiscalização", area_id: AREA_FISC, area_codigo: "fiscalizacao" }),
];

function respostaDeCards(cards: Card[]) {
  return async ({ status }: { status: Status | readonly Status[] }) => {
    const aceitos: readonly Status[] = typeof status === "string" ? [status] : status;
    return pagina(cards.filter((c) => aceitos.includes(c.status)));
  };
}

describe("cliente", () => {
  function buscarFalso(pedidos: string[]): typeof fetch {
    return (async (url: string | URL | Request) => {
      pedidos.push(String(url));
      return new Response(JSON.stringify({ area_id: "todas", por_status: {}, total: 0, itens: [], proximo_cursor: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
  }

  it("o resumo de todas as áreas vai para /mesa/resumo e o de uma área continua em /mesa/areas/{id}/resumo", async () => {
    const pedidos: string[] = [];
    const cliente = criarCliente(buscarFalso(pedidos));
    await cliente.resumo(TODAS_AS_AREAS, { busca: "x" });
    await cliente.resumo(AREA_ATEND);
    expect(pedidos[0]).toBe("/mesa/resumo?area_id=todas&busca=x");
    expect(pedidos[1]).toBe(`/mesa/areas/${AREA_ATEND}/resumo`);
  });

  it("cards, calendário e sem prazo mandam area_id=todas", async () => {
    const pedidos: string[] = [];
    const cliente = criarCliente(buscarFalso(pedidos));
    await cliente.cards({ areaId: TODAS_AS_AREAS, status: "a_fazer" });
    await cliente.calendario({ areaId: TODAS_AS_AREAS, de: "2026-12-01", ate: "2026-12-31" });
    await cliente.semPrazo({ areaId: TODAS_AS_AREAS });
    expect(pedidos).toHaveLength(3);
    for (const p of pedidos) expect(new URL(p, "http://x").searchParams.get("area_id")).toBe("todas");
  });
});

describe("seletor de área", () => {
  async function abrir(podeVerTodas: boolean) {
    const cliente = clienteFalso({
      areas: async () => ok([ATEND, FISC]),
      cards: respostaDeCards(DOIS),
    });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <Quadro cliente={cliente} usuarioId={EU} podeVerTodas={podeVerTodas} />
      </ProvedorAvisos>,
    );
    return cliente;
  }

  it("quem não é chefia nem deputado não vê a opção", async () => {
    await abrir(false);
    expect(await opcoesDoCombobox("area")).toEqual(["Atendimento", "Fiscalização"]);
  });

  it("chefia e deputado veem 'Todas as áreas' no topo, e escolher pede os cards de todas", async () => {
    const cliente = await abrir(true);
    expect(await opcoesDoCombobox("area")).toEqual(["Todas as áreas", "Atendimento", "Fiscalização"]);
    await escolherNoCombobox("area", "Todas as áreas");
    await esperar();
    const chamadas = cliente.cards.mock.calls.map((c) => (c[0] as { areaId: string }).areaId);
    expect(chamadas).toContain(TODAS_AS_AREAS);
    expect(cliente.resumo).toHaveBeenCalledWith(TODAS_AS_AREAS, expect.anything(), expect.anything());
    // As duas áreas aparecem, cada card com o nome da sua.
    const rotulos = [...tela.caixa.querySelectorAll("[data-area-do-card]")].map((e) => e.textContent?.replace("Área: ", "").trim());
    expect(rotulos.sort()).toEqual(["Atendimento", "Fiscalização"]);
  });

  it("numa área só, o cartão não leva rótulo de área", async () => {
    await abrir(true);
    expect(tela.caixa.querySelectorAll("[data-area-do-card]")).toHaveLength(0);
  });
});

describe("Tabela e Cronograma em 'Todas as áreas'", () => {
  async function emTodas(modo: "tabela" | "cronograma", extra: Record<string, unknown> = {}) {
    const cliente = clienteFalso({
      areas: async () => ok([ATEND, FISC]),
      cards: respostaDeCards(DOIS),
      semPrazo: async () => pagina(DOIS),
      ...extra,
    });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <Quadro cliente={cliente} usuarioId={EU} podeVerTodas areas={[ATEND, FISC]} areaId={TODAS_AS_AREAS} modo={modo} />
      </ProvedorAvisos>,
    );
    await esperar();
    return cliente;
  }

  it("a Tabela ganha a coluna Área com o nome de cada uma", async () => {
    await emTodas("tabela");
    const cabecalhos = [...tela.caixa.querySelectorAll("thead th")].map((th) => th.textContent?.trim());
    expect(cabecalhos).toContain("Área");
    expect(cabecalhos).not.toContain("Esforço");
    const celulas = [...tela.caixa.querySelectorAll("tbody td[data-area-do-card]")].map((td) => td.textContent);
    expect(celulas.sort()).toEqual(["Atendimento", "Fiscalização"]);
  });

  it("o Cronograma pede todas as áreas, e o chip leva a área para o leitor de tela", async () => {
    const cliente = await emTodas("cronograma");
    expect(cliente.calendario).toHaveBeenCalled();
    expect((cliente.calendario.mock.calls[0]?.[0] as { areaId: string }).areaId).toBe(TODAS_AS_AREAS);
    const chip = { card: DOIS[1] as Card, tipo: "interno", dia: "2026-12-10" } as unknown as Parameters<typeof descricaoDoChip>[0];
    expect(descricaoDoChip(chip, "Fiscalização")).toContain("área Fiscalização");
    expect(descricaoDoChip(chip)).not.toContain("área");
  });
});

describe("Novo card em 'Todas as áreas'", () => {
  async function abrirNovo(areas = [ATEND, FISC]) {
    const criado = card({ titulo: "Novo na fiscalização", area_id: AREA_FISC, area_codigo: "fiscalizacao" });
    const cliente = clienteFalso({
      areas: async () => ok(areas),
      cards: respostaDeCards([]),
      criar: async () => ok(criado),
      card: async () => ok(criado),
    });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <Quadro cliente={cliente} usuarioId={EU} podeVerTodas areas={areas} areaId={TODAS_AS_AREAS} />
      </ProvedorAvisos>,
    );
    await esperar();
    await clicar(botao(tela.caixa, "Novo card"));
    return cliente;
  }

  it("exige a área: sem escolher, nada é criado e o erro aparece junto do campo", async () => {
    const cliente = await abrirNovo();
    await digitar(document.getElementById("nc-titulo"), "Sem área");
    await digitar(document.getElementById("nc-rotina"), "rotina");
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.criar).not.toHaveBeenCalled();
    expect(document.getElementById("nc-area-erro")?.textContent ?? document.body.textContent).toContain("Escolha a área do card.");
  });

  it("com a área escolhida, cria nela e carrega os membros e os tipos dessa área", async () => {
    const cliente = await abrirNovo();
    const seletor = document.getElementById("nc-area") as HTMLSelectElement;
    expect([...seletor.options].map((o) => o.text)).toEqual(["Escolha a área…", "Atendimento", "Fiscalização"]);
    seletor.value = AREA_FISC;
    seletor.dispatchEvent(new Event("change", { bubbles: true }));
    await esperar();
    expect(cliente.tipos).toHaveBeenCalledWith(AREA_FISC);
    expect(cliente.membros).toHaveBeenCalledWith(AREA_FISC);
    await digitar(document.getElementById("nc-titulo"), "Novo na fiscalização");
    await digitar(document.getElementById("nc-rotina"), "rotina");
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.criar).toHaveBeenCalledTimes(1);
    expect(cliente.criar.mock.calls[0]?.[0]).toMatchObject({ area_id: AREA_FISC, titulo: "Novo na fiscalização" });
    expect(cliente.criar.mock.calls[0]?.[0]).not.toHaveProperty("tamanho");
  });

  it("só oferece as áreas em que a pessoa pode escrever", async () => {
    await abrirNovo([ATEND, SO_LEITURA]);
    const seletor = document.getElementById("nc-area") as HTMLSelectElement;
    expect([...seletor.options].map((o) => o.text)).toEqual(["Escolha a área…", "Atendimento"]);
  });
});
