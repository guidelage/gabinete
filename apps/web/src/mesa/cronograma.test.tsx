// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CardCronograma, Feriado, FiltrosQuadro, PedidoCalendario, RespostaCalendario } from "./api";
import { criarCliente } from "./api";
import { Cronograma } from "./Cronograma";
import { Quadro } from "./Quadro";
import {
  agruparPorDia,
  chipsDoCard,
  deslocar,
  janelaDe,
  rotuloDoFeriado,
  tituloDaJanela,
} from "./agenda";
import { paraIso } from "../lib/datas";
import { rotaDoHash } from "../rota";
import {
  AREA_ATEND,
  EU,
  area,
  botao,
  clicar,
  clienteFalso,
  esperar,
  falha,
  montar,
  ok,
  pagina,
  card as cardCompleto,
  dicaDe,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => {
  tela?.desmontar();
  vi.restoreAllMocks();
});

const HOJE = { a: 2026, m: 11, d: 4 }; // sexta, 04/12/2026
let n = 0;

function cartao(parcial: Partial<CardCronograma> = {}): CardCronograma {
  n += 1;
  return {
    id: `d0000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    titulo: `Prazo ${n}`,
    area_id: AREA_ATEND,
    area_codigo: "atendimento",
    status: "a_fazer",
    prioridade: "media",
    confidencialidade: "interno",
    responsavel_id: null,
    responsavel_nome: null,
    responsavel_avatar_versao: null,
    prazo_interno: null,
    prazo_externo: null,
    situacao_prazo: "em_dia",
    sla_data: null,
    sla_situacao: null,
    ...parcial,
  };
}

function feriado(parcial: Partial<Feriado> = {}): Feriado {
  return {
    data: "2026-12-25",
    natureza: "feriado",
    abrangencia: "nacional",
    descricao: "Natal",
    fonte: "Lei 662/1949, art. 1º",
    fonte_url: "https://www.planalto.gov.br/ccivil_03/leis/l0662.htm",
    ...parcial,
  };
}

function resposta(p: Partial<RespostaCalendario> & Pick<PedidoCalendario, "de" | "ate">): RespostaCalendario {
  return {
    hoje: "2026-12-04",
    itens: [],
    truncado: false,
    feriados: [],
    calendario_confirmado: true,
    sem_prazo_total: 0,
    ...p,
  };
}

/** Largura da tela: grade de 7 colunas (true) ou agenda por dia, a de 375 px (false); `muitoLarga` é a de 1280px ou mais. */
function larguraDaTela(larga: boolean, muitoLarga = false) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((consulta: string) => ({
      matches: consulta.includes("1280px") ? muitoLarga : larga,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  );
  // O hook lê window.matchMedia, não o global solto.
  window.matchMedia = globalThis.matchMedia;
}

beforeEach(() => larguraDaTela(true));

function cliente(itens: CardCronograma[] = [], extra: Partial<RespostaCalendario> = {}) {
  return clienteFalso({
    calendario: async (p: PedidoCalendario) => ok(resposta({ de: p.de, ate: p.ate, itens, ...extra })),
  });
}

async function montarCronograma(
  c: ReturnType<typeof clienteFalso>,
  extra: { filtros?: FiltrosQuadro; aoAbrir?: (id: string) => void } = {},
) {
  tela = montar();
  await tela.render(
    <Cronograma
      cliente={c}
      areaId={AREA_ATEND}
      filtros={extra.filtros ?? {}}
      aoAbrir={extra.aoAbrir ?? (() => undefined)}
      recarga={0}
      hoje={() => HOJE}
    />,
  );
}

const ultimoPedido = (c: ReturnType<typeof clienteFalso>): PedidoCalendario =>
  c.calendario.mock.calls.at(-1)?.[0] as PedidoCalendario;
const diaBotao = (iso: string) => tela.caixa.querySelector<HTMLButtonElement>(`button[data-dia='${iso}']`);
const nomesDosChips = () =>
  [...tela.caixa.querySelectorAll("[role='gridcell'] li button")].map((b) => b.getAttribute("aria-label") ?? "");
async function tecla(alvo: Element, key: string) {
  await act(async () => {
    alvo.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await esperar();
}

describe("agenda: janela, chips e rótulos (lógica pura)", () => {
  it("o mês pede a grade visível inteira: 35 ou 42 dias, dentro do limite de 62", () => {
    const dez = janelaDe({ a: 2026, m: 11, d: 4 }, "mes");
    expect([paraIso(dez.de), paraIso(dez.ate), dez.semanas.length]).toEqual(["2026-11-30", "2027-01-03", 5]);
    // Fevereiro de 2027 cabe em 4 semanas, mas a grade tem no mínimo 35 dias.
    const fev = janelaDe({ a: 2027, m: 1, d: 10 }, "mes");
    expect([paraIso(fev.de), paraIso(fev.ate), fev.semanas.length]).toEqual(["2027-02-01", "2027-03-07", 5]);
    const mai = janelaDe({ a: 2027, m: 4, d: 10 }, "mes");
    expect([paraIso(mai.de), paraIso(mai.ate), mai.semanas.length]).toEqual(["2027-04-26", "2027-06-06", 6]);
    const sem = janelaDe({ a: 2026, m: 11, d: 31 }, "semana");
    expect([paraIso(sem.de), paraIso(sem.ate)]).toEqual(["2026-12-28", "2027-01-03"]);
    for (const j of [dez, fev, mai, sem]) expect(j.semanas.flat().length).toBeLessThanOrEqual(62);
  });

  it("anterior e próximo andam um mês ou uma semana, com o dia limitado ao fim do mês", () => {
    expect(deslocar({ a: 2028, m: 0, d: 31 }, "mes", 1)).toEqual({ a: 2028, m: 1, d: 29 });
    expect(deslocar({ a: 2026, m: 11, d: 28 }, "semana", 1)).toEqual({ a: 2027, m: 0, d: 4 });
    expect(deslocar({ a: 2027, m: 0, d: 1 }, "semana", -1)).toEqual({ a: 2026, m: 11, d: 25 });
  });

  it("o card com dois prazos no mesmo dia vira dois chips de chaves diferentes", () => {
    const c = cartao({ prazo_interno: "2026-12-10", prazo_externo: "2026-12-10", sla_data: "2026-12-10" });
    expect(chipsDoCard(c, false).map((x) => x.chave)).toEqual([`${c.id}-externo`, `${c.id}-interno`]);
    expect(chipsDoCard(c, true).map((x) => x.chave)).toEqual([`${c.id}-externo`, `${c.id}-interno`, `${c.id}-sla`]);
    const dia = agruparPorDia([c], { a: 2026, m: 11, d: 1 }, { a: 2026, m: 11, d: 31 }, true).get("2026-12-10") ?? [];
    expect(dia.map((x) => x.tipo)).toEqual(["externo", "interno", "sla"]);
  });

  it("só entram os chips da janela, e a ordem do dia é externo, interno, SLA e título", () => {
    const a = cartao({ titulo: "B", prazo_interno: "2026-12-10" });
    const b = cartao({ titulo: "A", prazo_interno: "2026-12-10" });
    const c = cartao({ titulo: "C", prazo_externo: "2026-12-10" });
    const fora = cartao({ titulo: "Fora", prazo_interno: "2027-02-01", prazo_externo: "2026-12-11" });
    const grupo = agruparPorDia([a, b, c, fora], { a: 2026, m: 11, d: 1 }, { a: 2026, m: 11, d: 31 }, false);
    expect((grupo.get("2026-12-10") ?? []).map((x) => `${x.tipo}:${x.card.titulo}`)).toEqual([
      "externo:C",
      "interno:A",
      "interno:B",
    ]);
    expect((grupo.get("2026-12-11") ?? []).map((x) => x.card.titulo)).toEqual(["Fora"]);
    expect(grupo.has("2027-02-01")).toBe(false);
  });

  it("títulos da janela e rótulos de feriado, ponto facultativo e dia útil excepcional", () => {
    expect(tituloDaJanela({ a: 2026, m: 11, d: 4 }, "mes")).toBe("dezembro de 2026");
    expect(tituloDaJanela({ a: 2026, m: 11, d: 4 }, "semana")).toBe("30 de novembro a 6 de dezembro de 2026");
    expect(tituloDaJanela({ a: 2026, m: 11, d: 9 }, "semana")).toBe("7 a 13 de dezembro de 2026");
    expect(tituloDaJanela({ a: 2026, m: 11, d: 30 }, "semana")).toBe("28 de dezembro de 2026 a 3 de janeiro de 2027");
    expect(rotuloDoFeriado(feriado())).toBe("Natal");
    expect(rotuloDoFeriado(feriado({ natureza: "ponto_facultativo", descricao: "Quarta de Cinzas" }))).toBe(
      "Ponto facultativo: Quarta de Cinzas",
    );
    expect(rotuloDoFeriado(feriado({ natureza: "dia_util_excepcional", descricao: "Compensação" }))).toBe(
      "Dia útil excepcional: Compensação",
    );
  });
});

describe("Cronograma (grade larga)", () => {
  it("pede a grade inteira do mês, com os filtros do quadro, e desenha os dias na semana de segunda a domingo", async () => {
    const c = cliente();
    await montarCronograma(c, { filtros: { prioridades: ["alta"] } });
    expect(ultimoPedido(c)).toMatchObject({
      areaId: AREA_ATEND,
      de: "2026-11-30",
      ate: "2027-01-03",
      incluirSla: false,
      encerrados: false,
      filtros: { prioridades: ["alta"] },
    });
    const cabecalho = [...tela.caixa.querySelectorAll("[role='columnheader'] .sr-only")].map((x) => x.textContent);
    expect(cabecalho).toEqual(["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"]);
    expect(tela.caixa.querySelectorAll("button[data-dia]")).toHaveLength(35);
    expect(tela.caixa.querySelector("[role='grid']")?.getAttribute("aria-label")).toBe("Prazos de dezembro de 2026");
  });

  it("mostra cada prazo no seu dia, com tipo escrito e sem colisão de chaves", async () => {
    const mesmo = cartao({ titulo: "Dois prazos", prazo_interno: "2026-12-10", prazo_externo: "2026-12-10" });
    const c = cliente([mesmo, cartao({ titulo: "Só interno", prazo_interno: "2026-12-30" })]);
    const erros = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await montarCronograma(c);
    expect(nomesDosChips()).toEqual([
      expect.stringContaining("Prazo externo (órgão ou comissão, com base legal): Dois prazos, 10/12/2026"),
      expect.stringContaining("Prazo interno do gabinete: Dois prazos, 10/12/2026"),
      expect.stringContaining("Prazo interno do gabinete: Só interno, 30/12/2026"),
    ]);
    const celula = diaBotao("2026-12-10")?.closest("[role='gridcell']");
    expect(celula?.textContent).toContain("Externo");
    expect(celula?.textContent).toContain("Interno");
    // Chave repetida avisaria no console do React: não pode haver aviso nenhum.
    expect(erros).not.toHaveBeenCalled();
  });

  it("desenha os feriados e os pontos facultativos do calendário oficial na célula do dia", async () => {
    const c = cliente([], {
      feriados: [feriado(), feriado({ data: "2027-01-01", descricao: "Confraternização Universal" })],
    });
    await montarCronograma(c);
    expect(diaBotao("2026-12-25")?.closest("[role='gridcell']")?.textContent).toContain("Natal");
    expect(diaBotao("2026-12-25")?.getAttribute("aria-label")).toContain("Natal");
    expect(diaBotao("2027-01-01")?.closest("[role='gridcell']")?.textContent).toContain("Confraternização Universal");
  });

  it("o hoje é o do servidor (São Paulo), e o foco inicial o acompanha se a pessoa ainda não navegou", async () => {
    const c = clienteFalso({
      calendario: async (p: PedidoCalendario) => ok(resposta({ de: p.de, ate: p.ate, hoje: "2026-12-05" })),
    });
    await montarCronograma(c);
    expect(tela.caixa.querySelector("[aria-current='date']")?.getAttribute("data-dia")).toBe("2026-12-05");
    expect(tela.caixa.querySelector("button[tabindex='0']")?.getAttribute("data-dia")).toBe("2026-12-05");
  });

  it("alterna Mês e Semana e navega com Anterior, Hoje e Próximo", async () => {
    const c = cliente();
    await montarCronograma(c);
    await clicar(botao(tela.caixa, "Semana"));
    expect(ultimoPedido(c)).toMatchObject({ de: "2026-11-30", ate: "2026-12-06" });
    expect(tela.caixa.querySelectorAll("button[data-dia]")).toHaveLength(7);
    await clicar(botao(tela.caixa, "Próxima semana"));
    expect(ultimoPedido(c)).toMatchObject({ de: "2026-12-07", ate: "2026-12-13" });
    await clicar(botao(tela.caixa, "Mês"));
    expect(ultimoPedido(c)).toMatchObject({ de: "2026-11-30", ate: "2027-01-03" });
    await clicar(botao(tela.caixa, "Próximo mês"));
    expect(ultimoPedido(c)).toMatchObject({ de: "2026-12-28", ate: "2027-01-31" }); // janeiro de 2027: virada de ano
    expect(tela.caixa.querySelector("p[aria-live]")?.textContent).toBe("janeiro de 2027");
    await clicar(botao(tela.caixa, "Mês anterior"));
    await clicar(botao(tela.caixa, "Mês anterior"));
    expect(ultimoPedido(c)).toMatchObject({ de: "2026-10-26", ate: "2026-12-06" });
    await clicar(botao(tela.caixa, "Hoje"));
    expect(ultimoPedido(c)).toMatchObject({ de: "2026-11-30", ate: "2027-01-03" });
  });

  it("Mostrar metas de prazo e Mostrar encerrados vão ao servidor; a meta tem rótulo e borda tracejada", async () => {
    const comSla = cartao({ titulo: "Com SLA", sla_data: "2026-12-15", sla_situacao: "atencao" });
    const c = clienteFalso({
      calendario: async (p: PedidoCalendario) =>
        ok(resposta({ de: p.de, ate: p.ate, itens: p.incluirSla ? [comSla] : [] })),
    });
    await montarCronograma(c);
    expect(nomesDosChips()).toEqual([]);
    const caixas = [...tela.caixa.querySelectorAll<HTMLInputElement>("input[type='checkbox']")];
    await clicar(caixas[0]);
    expect(ultimoPedido(c)).toMatchObject({ incluirSla: true, encerrados: false });
    const chip = tela.caixa.querySelector("[role='gridcell'] li button");
    expect(chip?.getAttribute("aria-label")).toContain("Meta de prazo do tipo: Com SLA");
    expect(chip?.className).toContain("border-dashed");
    expect(chip?.textContent).toContain("Meta");
    await clicar(caixas[1]);
    expect(ultimoPedido(c)).toMatchObject({ incluirSla: true, encerrados: true });
  });

  it("avisa quando o resultado foi truncado e quando o calendário oficial não cobre o período", async () => {
    const c = cliente([], { truncado: true, calendario_confirmado: false });
    await montarCronograma(c);
    const avisos = [...tela.caixa.querySelectorAll("[role='alert'], [role='status']")].map((a) => a.textContent ?? "");
    expect(avisos.some((a) => a.includes("mais prazos do que cabem") && a.includes("Semana"))).toBe(true);
    expect(avisos.some((a) => a.includes("calendário oficial ainda não foi carregado"))).toBe(true);
    expect(tela.caixa.innerHTML).not.toContain("style=");
  });

  it("falha do servidor vira mensagem, sem derrubar a tela", async () => {
    const c = clienteFalso({ calendario: async () => falha(500, "http_500") });
    await montarCronograma(c);
    expect(tela.caixa.querySelector("[role='alert']")?.textContent).toBeTruthy();
  });

  it("clicar no chip abre o card em memória", async () => {
    const aoAbrir = vi.fn();
    const alvo = cartao({ titulo: "Abrir este", prazo_interno: "2026-12-10" });
    await montarCronograma(cliente([alvo]), { aoAbrir });
    await clicar(tela.caixa.querySelector("[role='gridcell'] li button"));
    expect(aoAbrir).toHaveBeenCalledWith(alvo.id);
  });

  it("mais de 3 prazos no dia viram '+N mais', e o painel do dia lista todos", async () => {
    const itens = [1, 2, 3, 4, 5].map((i) => cartao({ titulo: `Cinco ${i}`, prazo_interno: "2026-12-10" }));
    await montarCronograma(cliente(itens));
    expect(nomesDosChips()).toHaveLength(3);
    const mais = botao(tela.caixa, "Ver os 5 prazos de 10 de dezembro de 2026");
    expect(mais?.textContent).toBe("+2 mais");
    await clicar(mais);
    const painel = tela.caixa.querySelector("section[aria-labelledby$='-titulo'][id]") as HTMLElement;
    expect(painel.querySelectorAll("li button")).toHaveLength(5);
    expect(painel.querySelector("h3")?.textContent).toBe("quinta, 10 de dezembro de 2026");
  });

  it("o painel do dia mostra o feriado com a fonte (link só se for https) e Esc devolve o foco ao dia", async () => {
    const c = cliente([cartao({ titulo: "No Natal", prazo_interno: "2026-12-25" })], {
      feriados: [feriado(), feriado({ data: "2026-12-24", descricao: "Véspera", fonte_url: "javascript:alert(1)" })],
    });
    await montarCronograma(c);
    await clicar(diaBotao("2026-12-25"));
    const painel = tela.caixa.querySelector("section[id][tabindex='-1']") as HTMLElement;
    expect(painel.textContent).toContain("Natal");
    const link = painel.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://www.planalto.gov.br/ccivil_03/leis/l0662.htm");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(diaBotao("2026-12-25")?.getAttribute("aria-expanded")).toBe("true");
    await tecla(painel, "Escape");
    expect(tela.caixa.querySelector("section[id][tabindex='-1']")).toBeNull();
    expect(document.activeElement).toBe(diaBotao("2026-12-25"));
    // Fonte com esquema perigoso nunca vira link.
    await clicar(diaBotao("2026-12-24"));
    expect(tela.caixa.querySelector("section[id][tabindex='-1'] a")).toBeNull();
    expect(tela.caixa.innerHTML).not.toContain("javascript:");
  });

  it("teclado: tabindex móvel no dia, setas, Home, End, PageUp e PageDown", async () => {
    const c = cliente();
    await montarCronograma(c);
    const foco = () => tela.caixa.querySelector("button[tabindex='0']")?.getAttribute("data-dia");
    expect(foco()).toBe("2026-12-04");
    expect(tela.caixa.querySelectorAll("button[data-dia][tabindex='0']")).toHaveLength(1);
    const grade = tela.caixa.querySelector("[role='grid']") as HTMLElement;
    const noDia = () => diaBotao(foco() ?? "") as HTMLElement;
    await tecla(noDia(), "ArrowRight");
    expect(foco()).toBe("2026-12-05");
    await tecla(noDia(), "ArrowDown");
    expect(foco()).toBe("2026-12-12");
    await tecla(noDia(), "ArrowLeft");
    expect(foco()).toBe("2026-12-11");
    await tecla(noDia(), "ArrowUp");
    expect(foco()).toBe("2026-12-04");
    await tecla(noDia(), "Home");
    expect(foco()).toBe("2026-11-30");
    await tecla(noDia(), "End");
    expect(foco()).toBe("2026-12-06");
    expect(document.activeElement).toBe(diaBotao("2026-12-06"));
    await tecla(noDia(), "PageDown");
    expect(foco()).toBe("2027-01-06");
    expect(ultimoPedido(c).de).toBe("2026-12-28");
    await tecla(noDia(), "PageUp");
    expect(foco()).toBe("2026-12-06");
    await tecla(grade, "ArrowRight"); // tecla fora de um dia (no próprio grid) não anda
    expect(foco()).toBe("2026-12-06");
  });

  it("na escala Semana, PageDown anda uma semana e o dia de hoje, o do foco e o aria-current batem", async () => {
    await montarCronograma(cliente());
    await clicar(botao(tela.caixa, "Semana"));
    const noDia = () => tela.caixa.querySelector("button[tabindex='0']") as HTMLElement;
    await tecla(noDia(), "PageDown");
    expect(noDia().getAttribute("data-dia")).toBe("2026-12-11");
    expect(tela.caixa.querySelector("[aria-current='date']")).toBeNull(); // a semana de hoje ficou para trás
    expect(tela.caixa.querySelector("[role='grid']")?.getAttribute("aria-label")).toContain("7 a 13 de dezembro de 2026");
  });

  it("zero style= no DOM, nenhum estilo inline", async () => {
    await montarCronograma(cliente([cartao({ prazo_interno: "2026-12-10", confidencialidade: "restrito" })], { feriados: [feriado()] }));
    await clicar(diaBotao("2026-12-10"));
    expect(tela.caixa.querySelectorAll("[style]")).toHaveLength(0);
    expect(tela.caixa.innerHTML).not.toContain("style=");
  });

  it("card restrito leva o cadeado escrito no nome acessível", async () => {
    await montarCronograma(cliente([cartao({ titulo: "Sigiloso", prazo_interno: "2026-12-10", confidencialidade: "restrito" })]));
    expect(nomesDosChips()[0]).toContain("restrito");
  });
});

describe("Cronograma: gaveta Sem prazo", () => {
  it("mostra o total, só busca ao abrir e segue o cursor em Carregar mais", async () => {
    const semPrazo = vi.fn(
      async (p: { cursor?: string | null }) =>
        p.cursor
          ? pagina([cardCompleto({ titulo: "Terceiro" })])
          : pagina([cardCompleto({ titulo: "Primeiro" }), cardCompleto({ titulo: "Segundo", confidencialidade: "restrito" })], "cur-2"),
    );
    const c = clienteFalso({
      calendario: async (p: PedidoCalendario) => ok(resposta({ de: p.de, ate: p.ate, sem_prazo_total: 3 })),
      semPrazo,
    });
    await montarCronograma(c, { filtros: { prioridades: ["alta"] } });
    const gatilho = botao(tela.caixa, "Sem prazo (3)") ?? [...tela.caixa.querySelectorAll("h3 button")][0];
    expect(gatilho?.textContent).toContain("Sem prazo");
    expect(gatilho?.textContent).toContain("(3)");
    expect(semPrazo).not.toHaveBeenCalled();
    expect(gatilho?.getAttribute("aria-expanded")).toBe("false");
    await clicar(gatilho);
    expect(semPrazo).toHaveBeenCalledTimes(1);
    expect(semPrazo.mock.calls[0]?.[0]).toMatchObject({ areaId: AREA_ATEND, filtros: { prioridades: ["alta"] } });
    expect(gatilho?.getAttribute("aria-expanded")).toBe("true");
    const lista = () => [...tela.caixa.querySelectorAll("[id$='-lista'] li button")].map((b) => b.getAttribute("aria-label"));
    expect(lista()).toEqual([
      expect.stringContaining("Primeiro"),
      expect.stringContaining("Segundo"),
    ]);
    expect(lista()[1]).toContain("restrito");
    await clicar(botao(tela.caixa, "Carregar mais"));
    expect(semPrazo.mock.calls[1]?.[0]).toMatchObject({ cursor: "cur-2" });
    expect(lista()).toHaveLength(3);
    expect(botao(tela.caixa, "Carregar mais")).toBeUndefined();
  });

  it("clicar num card da gaveta abre o card; vazia diz que não há nenhum", async () => {
    const aoAbrir = vi.fn();
    const sem = cardCompleto({ titulo: "Solto" });
    const c = clienteFalso({
      calendario: async (p: PedidoCalendario) => ok(resposta({ de: p.de, ate: p.ate, sem_prazo_total: 1 })),
      semPrazo: async () => pagina([sem]),
    });
    await montarCronograma(c, { aoAbrir });
    await clicar([...tela.caixa.querySelectorAll("h3 button")][0]);
    await clicar(tela.caixa.querySelector("[id$='-lista'] li button"));
    expect(aoAbrir).toHaveBeenCalledWith(sem.id);
  });
});

describe("Cronograma em 375 px (agenda por dia)", () => {
  beforeEach(() => larguraDaTela(false));

  it("sem grade de 7 colunas: só os dias com prazo, feriado ou hoje, e os chips ficam no Tab", async () => {
    const c = cliente([cartao({ titulo: "Mobile", prazo_interno: "2026-12-10" })], { feriados: [feriado()] });
    await montarCronograma(c);
    expect(tela.caixa.querySelector("[role='columnheader']")).toBeNull();
    const dias = [...tela.caixa.querySelectorAll("button[data-dia]")].map((b) => b.getAttribute("data-dia"));
    expect(dias).toEqual(["2026-12-04", "2026-12-10", "2026-12-25"]); // hoje, o prazo e o feriado
    const chip = tela.caixa.querySelector("[role='gridcell'] li button");
    expect(chip?.hasAttribute("tabindex")).toBe(false);
    // Em tela estreita nenhum painel do dia: a agenda já mostra tudo.
    await clicar(diaBotao("2026-12-10"));
    expect(tela.caixa.querySelector("section[id][tabindex='-1']")).toBeNull();
    // O dia traz o dia da semana por escrito, não só o número.
    expect(diaBotao("2026-12-10")?.closest("[role='gridcell']")?.textContent).toContain("qui");
    expect(tela.caixa.querySelectorAll("[style]")).toHaveLength(0);
  });

  it("todos os prazos do dia aparecem (sem '+N mais') e janela sem nada diz isso", async () => {
    const itens = [1, 2, 3, 4, 5].map((i) => cartao({ titulo: `M ${i}`, prazo_interno: "2026-12-10" }));
    await montarCronograma(cliente(itens));
    expect(nomesDosChips()).toHaveLength(5);
    expect(tela.caixa.textContent).not.toContain("+2 mais");
    tela.desmontar();
    await montarCronograma(cliente());
    expect(tela.caixa.textContent).toContain("Nenhum prazo nesta janela.");
  });
});

describe("Cronograma dentro do Quadro e do cliente HTTP", () => {
  it("o terceiro modo do Quadro mostra o Cronograma, com a mesma área e sem as colunas", async () => {
    const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true });
    const alvo = cartao({ titulo: "No quadro", prazo_interno: "2026-12-10" });
    const c = clienteFalso({
      areas: async () => ok([ATEND]),
      calendario: async (p: PedidoCalendario) => ok(resposta({ de: p.de, ate: p.ate, itens: [alvo] })),
      card: async () => ok(cardCompleto({ id: alvo.id, titulo: "No quadro" })),
    });
    tela = montar();
    await tela.render(<Quadro cliente={c} usuarioId={EU} modo="cronograma" aoMudarModo={() => undefined} />);
    expect(tela.caixa.querySelectorAll("section[aria-labelledby^='col-']")).toHaveLength(0);
    expect(tela.caixa.querySelector("[role='grid']")).not.toBeNull();
    expect(c.cards).not.toHaveBeenCalled(); // o quadro não pede colunas nesta visão
    expect(ultimoPedido(c).areaId).toBe(AREA_ATEND);
    await clicar(tela.caixa.querySelector("[role='gridcell'] li button"));
    expect(c.card).toHaveBeenCalledWith(alvo.id); // o clique abre o detalhe do card, sem mudar de rota
  });

  it("a rota #/cronograma existe, e o link de card continua sendo a Mesa", () => {
    expect(rotaDoHash("#/cronograma")).toBe("cronograma");
    expect(rotaDoHash("#/mesa/card/00000000-0000-4000-8000-000000000001")).toBe("mesa");
  });

  it("o cliente HTTP monta a consulta com a janela, o SLA e os filtros, e confere o formato da resposta", async () => {
    const urls: string[] = [];
    const corpo = resposta({ de: "2026-11-30", ate: "2027-01-03", itens: [cartao({ prazo_interno: "2026-12-10" })] });
    const buscar = vi.fn(async (url: RequestInfo | URL) => {
      urls.push(String(url));
      return new Response(JSON.stringify(corpo), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const real = criarCliente(buscar as unknown as typeof fetch);
    const r = await real.calendario({
      areaId: AREA_ATEND,
      de: "2026-11-30",
      ate: "2027-01-03",
      incluirSla: true,
      encerrados: true,
      filtros: { prioridades: ["alta"], busca: " parecer " },
    });
    expect(r.ok).toBe(true);
    const q = new URL(urls[0] ?? "", "https://x").searchParams;
    expect(urls[0]).toMatch(/^\/mesa\/calendario\?/);
    expect(Object.fromEntries(q)).toMatchObject({
      area_id: AREA_ATEND,
      de: "2026-11-30",
      ate: "2027-01-03",
      incluir_sla: "true",
      encerrados: "true",
      prioridade: "alta",
      busca: "parecer",
    });
    // Sem as chaves ligadas, nada de incluir_sla nem encerrados na URL.
    await real.calendario({ areaId: AREA_ATEND, de: "2026-11-30", ate: "2027-01-03" });
    expect(urls[1]).not.toContain("incluir_sla");
    expect(urls[1]).not.toContain("encerrados");
    // Resposta fora do formato (falta `hoje`) é recusada.
    const ruim = criarCliente((async () =>
      new Response(JSON.stringify({ ...corpo, hoje: 3 }), { status: 200 })) as unknown as typeof fetch);
    const recusada = await ruim.calendario({ areaId: AREA_ATEND, de: "2026-11-30", ate: "2027-01-03" });
    expect(recusada).toMatchObject({ ok: false, codigo: "resposta_invalida" });
    // A gaveta usa a rota própria e o cursor.
    await real.semPrazo({ areaId: AREA_ATEND, limite: 20, cursor: "abc" });
    expect(urls[2]).toMatch(/^\/mesa\/calendario\/sem-prazo\?/);
    expect(new URL(urls[2] ?? "", "https://x").searchParams.get("cursor")).toBe("abc");
  });
});

describe("Cronograma (#40): barra única, chips, calendário e painel lateral", () => {
  it("CR-01: uma barra só, com Opções para o celular; o contador some da vista e a legenda fica num <details>", async () => {
    await montarCronograma(cliente());
    const opcoes = botao(tela.caixa, "Opções");
    expect(opcoes?.getAttribute("aria-expanded")).toBe("false");
    const painel = document.getElementById(opcoes?.getAttribute("aria-controls") ?? "");
    expect(painel?.querySelector("[role='group'][aria-label='Escala']")).not.toBeNull();
    expect(painel?.querySelectorAll("input[role='switch']")).toHaveLength(2);
    expect(painel?.className).toContain("md:contents"); // no desktop as opções entram na própria barra
    expect(painel?.className).toContain("hidden"); // no celular começam fechadas
    await clicar(opcoes);
    expect(opcoes?.getAttribute("aria-expanded")).toBe("true");
    expect(painel?.className).toContain("flex");
    expect(tela.caixa.querySelector("details summary")?.textContent).toBe("Legenda");
    const contador = [...tela.caixa.querySelectorAll("p[aria-live]")].find((p) => p.textContent?.includes("prazos na janela"));
    expect(contador?.className).toContain("sr-only");
  });

  it("CR-02: o chip diz o tipo pelo ícone e pelo filete; o rótulo escrito é só do leitor de tela; título em até 2 linhas", async () => {
    const c = cliente([cartao({ titulo: "Um título bem comprido para quebrar em duas linhas", prazo_externo: "2026-12-10" })]);
    await montarCronograma(c);
    const chip = tela.caixa.querySelector("[role='gridcell'] li button") as HTMLElement;
    expect(chip.querySelector("svg")).not.toBeNull();
    const visivel = [...chip.querySelectorAll("span:not(.sr-only)")].map((x) => x.textContent).join("");
    expect(visivel).not.toContain("Externo");
    expect(chip.querySelector(".sr-only")?.textContent).toContain("Externo");
    expect(chip.className).toContain("border-l-marca-azul");
    expect(chip.querySelector(".line-clamp-2")).not.toBeNull();
    expect(await dicaDe(chip)).toContain("Um título bem comprido");
  });

  it("CR-03: sábado e domingo no trilho, o número de hoje em quadrado de acento e sem o selo 'Hoje'", async () => {
    await montarCronograma(cliente());
    const celula = (iso: string) => diaBotao(iso)?.closest("[role='gridcell']") as HTMLElement;
    expect(celula("2026-12-05").className).toContain("bg-trilho"); // sábado
    expect(celula("2026-12-06").className).toContain("bg-trilho"); // domingo
    expect(celula("2026-12-07").className).not.toContain("bg-trilho"); // segunda
    const hoje = diaBotao("2026-12-04");
    expect(hoje?.querySelector(".bg-acento.text-sobre-acento")?.textContent).toBe("4");
    expect(hoje?.textContent).not.toContain("Hoje");
    expect(hoje?.getAttribute("aria-current")).toBe("date");
  });

  it("CR-04: com 1280px ou mais o painel Sem prazo já nasce aberto; abaixo disso fica fechado", async () => {
    larguraDaTela(true, true);
    const semPrazo = vi.fn(async () => pagina([cardCompleto({ titulo: "Solto", status: "em_andamento" })]));
    const c = clienteFalso({
      calendario: async (p: PedidoCalendario) => ok(resposta({ de: p.de, ate: p.ate, sem_prazo_total: 1 })),
      semPrazo,
    });
    await montarCronograma(c);
    expect(semPrazo).toHaveBeenCalledTimes(1);
    const gatilho = [...tela.caixa.querySelectorAll("h3 button")][0];
    expect(gatilho?.getAttribute("aria-expanded")).toBe("true");
    const item = tela.caixa.querySelector("[id$='-lista'] li button");
    expect(item?.querySelector(".bg-estagio-andamento")).not.toBeNull(); // ponto de estágio
    await clicar(gatilho); // a pessoa ainda pode recolher
    expect(gatilho?.getAttribute("aria-expanded")).toBe("false");
  });
});
