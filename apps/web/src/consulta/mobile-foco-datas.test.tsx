// @vitest-environment happy-dom
// Consulta30 em 375px, foco por teclado e datas em America/Sao_Paulo. O happy-dom não mede layout: aqui ficam o contrato
// de classes e o agrupamento; a medida real em 375px está em e2e/tests/consulta-375.spec.ts.
import { afterEach, describe, expect, it, vi } from "vitest";

import { clicar, montar, ok } from "../mesa/teste-apoio";
import type { ConversaResumo } from "./api";
import { BarraLateral } from "./BarraLateral";
import { Compositor } from "./Compositor";
import { agruparConversas, faixaDe } from "./conversas-util";
import { Mensagens } from "./Mensagens";
import { PopoverFontes } from "./PopoverFontes";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const conversa = (id: string, extra: Partial<ConversaResumo> = {}): ConversaResumo => ({ id, titulo: id, projeto_id: null, fixada: false, atualizado_em: "2026-12-28T12:00:00+00:00", ...extra });
const nada = () => {};

describe.each(["America/Sao_Paulo", "UTC", "Asia/Tokyo"])("U5 · faixas pelo dia de Brasília (navegador em %s)", (fuso) => {
  // 28/12 às 12:00 em São Paulo
  const agora = new Date("2026-12-28T15:00:00Z");
  const faixa = (ultima_atividade_em: string) => {
    vi.stubEnv("TZ", fuso);
    return faixaDe(conversa("x", { ultima_atividade_em }), agora);
  };

  it("vira o dia à meia-noite de São Paulo, não do navegador", () => {
    expect(faixa("2026-12-29T02:30:00Z")).toBe("Hoje"); // 28/12 23:30 em SP (relógio do servidor adiantado conta como hoje)
    expect(faixa("2026-12-28T03:00:00Z")).toBe("Hoje"); // 28/12 00:00
    expect(faixa("2026-12-28T02:59:00Z")).toBe("Ontem"); // 27/12 23:59
    expect(faixa("2026-12-27T03:00:00Z")).toBe("Ontem"); // 27/12 00:00
    expect(faixa("2026-12-27T02:59:00Z")).toBe("Últimos 7 dias"); // 26/12 23:59
    expect(faixa("2026-12-22T03:00:00Z")).toBe("Últimos 7 dias"); // 22/12 00:00 (6 dias)
    expect(faixa("2026-12-22T02:59:00Z")).toBe("Anteriores"); // 21/12 23:59
  });

  it("23:30 de São Paulo (02:30 UTC do dia seguinte) continua no dia certo", () => {
    vi.stubEnv("TZ", fuso);
    const c = conversa("x", { ultima_atividade_em: "2026-12-28T02:30:00Z" }); // 27/12 23:30 em SP
    expect(faixaDe(c, new Date("2026-12-28T02:45:00Z"))).toBe("Hoje"); // ainda 27/12 em SP
    expect(faixaDe(c, new Date("2026-12-28T03:15:00Z"))).toBe("Ontem"); // já 28/12 em SP
  });
});

describe("U5 · fixar e renomear não movem a conversa de dia", () => {
  const agora = new Date("2026-12-28T15:00:00Z");
  // o PATCH grava atualizado_em = now(); a última mensagem continua velha
  const tocada = conversa("velha", { atualizado_em: "2026-12-28T14:59:00Z", ultima_atividade_em: "2026-11-02T12:00:00Z" });

  it("agrupa pela última atividade, não por atualizado_em", () => {
    expect(faixaDe(tocada, agora)).toBe("Anteriores");
    expect(faixaDe({ ...tocada, fixada: true }, agora)).toBe("Fixadas");
  });

  it("ordem das faixas e conversa sem o campo (resposta antiga) caindo em atualizado_em", () => {
    const itens = [conversa("h"), conversa("o", { ultima_atividade_em: "2026-12-27T12:00:00Z" }), tocada, conversa("f", { fixada: true })];
    expect(agruparConversas(itens, agora).map((g) => [g.faixa, g.itens.map((i) => i.id)])).toEqual([
      ["Fixadas", ["f"]],
      ["Hoje", ["h"]],
      ["Ontem", ["o"]],
      ["Anteriores", ["velha"]],
    ]);
  });
});

describe("U1 · o fio não alarga com texto longo", () => {
  it("toda grade do fio tem coluna que encolhe (minmax(0,1fr))", async () => {
    tela = montar();
    await tela.render(
      <Mensagens
        mensagens={[
          { id: "u1", papel: "usuario", conteudo: "pergunta", anexos: [{ id: "an1", nome: `${"a".repeat(120)}.pdf`, mime_type: "application/pdf" }] },
          { id: "a1", papel: "assistente", conteudo: `resposta\n- ${"y".repeat(160)}`, fontes: [{ rotulo: "x".repeat(160), href: "#/mesa/card/1", escopo: "flow30" }] },
        ]}
        enviando={false}
        aviso={null}
        fontes={{ gabinete: true, geral: false, web: false, escopos: ["tudo"] }}
        aoCopiar={nada}
        aoVirarDemanda={nada}
        aoEditar={async () => true}
      />,
    );
    const fio = tela.caixa.querySelector("ol[aria-label='Mensagens']") as HTMLElement;
    expect(fio.classList).toContain("grid-cols-1");
    expect(tela.caixa.querySelector("article")?.classList).toContain("grid-cols-1");
    const itens = tela.caixa.querySelector("[data-bloco-resposta] ul") as HTMLElement;
    expect(itens.classList).toContain("grid-cols-1");
    expect(itens.classList).toContain("min-w-0");
    const bolha = tela.caixa.querySelector("[data-mensagem-usuario] > div:last-child") as HTMLElement;
    expect(bolha.classList).toContain("grid-cols-1");
    expect(bolha.classList).toContain("min-w-0");
    await clicar(tela.caixa.querySelector("[data-pilula-fontes='gabinete']"));
    const painel = tela.caixa.querySelector("[data-fontes-abertas]") as HTMLElement;
    expect(painel.classList).toContain("min-w-0");
    expect(painel.querySelector("ul")?.classList).toContain("grid-cols-1");
  });
});

describe("U2 e U3 · popover de Fontes e foco do compositor", () => {
  async function compositor() {
    tela = montar();
    await tela.render(
      <Compositor texto="" aoMudarTexto={nada} enviando={false} anexando={false} anexos={[]} aoAnexar={async () => ok(null)} aoRemoverAnexo={nada} aoEnviar={nada} fontes={{ gabinete: true, geral: false, web: false, escopos: ["tudo"] }} aoMudarFontes={nada} semIa={false} />,
    );
    return tela.caixa;
  }

  it("U2: no celular o popover se ancora no compositor, de borda a borda, com rolagem própria", async () => {
    const caixa = await compositor();
    // a âncora é a linha dos botões: o painel cobre o texto e os anexos em vez de começar acima deles
    expect(caixa.querySelector("form")?.classList).not.toContain("relative");
    expect(caixa.querySelector("[data-botao-fontes]")?.closest("form > div")?.classList).toContain("relative");
    const ancora = caixa.querySelector("[data-botao-fontes]")?.closest("form > div > div > div") as HTMLElement;
    expect(ancora.classList).toContain("sm:relative");
    expect(ancora.classList).not.toContain("relative");
    await clicar(caixa.querySelector("[data-botao-fontes]"));
    const painel = caixa.querySelector("[aria-label='Fontes da pesquisa']") as HTMLElement;
    for (const c of ["max-sm:right-0", "max-sm:left-0", "max-sm:w-auto", "max-sm:max-h-[60dvh]", "overflow-y-auto"]) expect(painel.classList, c).toContain(c);
  });

  it("U3: o campo principal mantém o anel de foco do teclado", async () => {
    const campo = (await compositor()).querySelector("textarea") as HTMLTextAreaElement;
    expect(campo.classList).not.toContain("focus-visible:outline-none");
    expect(campo.classList).toContain("focus-visible:outline-2");
    expect(campo.classList).toContain("focus-visible:outline-foco");
  });
});

describe("U4 · ações da conversa não cobrem o título no toque e no celular", () => {
  it("abaixo de 768px e sem hover as ações ganham linha própria", async () => {
    tela = montar();
    await tela.render(
      <BarraLateral conversas={[conversa("Título grande da conversa")]} projetos={[]} falhaConversas={null} falhaProjetos={null} aoTentarConversas={nada} aoTentarProjetos={nada} atualId={null} projetoFiltro={null} aoFiltrarProjeto={nada} aoBuscar={nada} aoNova={nada} aoAbrir={nada} aoFixar={nada} aoConversa={nada} aoProjeto={nada} aoAbrirFontes={nada} />,
    );
    const acoes = tela.caixa.querySelector("button[aria-label='Fixar']")?.closest("li > span") as HTMLElement;
    const item = acoes.parentElement as HTMLElement;
    for (const prefixo of ["max-md:", "[@media(hover:none)]:"]) {
      for (const c of ["static", "translate-y-0", "shadow-none", "opacity-100"]) expect(acoes.classList, prefixo + c).toContain(prefixo + c);
      expect(item.classList, `${prefixo}flex-col`).toContain(`${prefixo}flex-col`);
    }
  });
});
