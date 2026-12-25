// @vitest-environment happy-dom
// PR #109: criar e aprovar sem burocracia (criação rápida, atalhos, revisão e devolução), o fuso do cartão, o formulário
// aninhado do Drive e o HTML das dicas.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DatePicker } from "../components/ui/date-picker";
import { SeletorDrive } from "../drive/SeletorDrive";
import type { ClienteDrive } from "../drive/api-drive";
import type { Area, Card, Status, TipoCard } from "./api";
import { ehArea } from "./api";
import { Cronograma } from "./Cronograma";
import { DetalheCard } from "./DetalheCard";
import { NovoCard } from "./NovoCard";
import { Quadro } from "./Quadro";
import { estadoDoPrazo, prazoRelativo } from "./regras";
import { Tabela } from "./Tabela";
import {
  AREA_ATEND,
  EU,
  arrastarCardParaColuna,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  escolherNoCombobox,
  digitar,
  esperar,
  etiqueta,
  falha,
  montar,
  ok,
  opcoesDe,
  opcoesDoCombobox,
  pagina,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => {
  tela?.desmontar();
  vi.unstubAllEnvs();
});

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });
const TIPO: TipoCard = {
  id: "70000000-0000-4000-8000-000000000001",
  nome: "Minuta",
  exige_revisao: true,
  primeira_acao_du: null,
  conclusao_du: null,
  sla_observacao: null,
};

async function teclar(el: Element | null | undefined, key: string): Promise<KeyboardEvent> {
  if (!el) throw new Error("elemento não existe");
  const evento = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await act(async () => {
    el.dispatchEvent(evento);
  });
  await esperar();
  return evento;
}

async function abrirDetalhe(parcial: Partial<Card>, sobrescrever: Record<string, unknown> = {}, a = ATEND) {
  const c = card(parcial);
  const cliente = clienteFalso({ card: async () => ok(c), mover: async () => ok({ ...c }), ...sobrescrever });
  tela = montar();
  await tela.render(
    <DetalheCard cliente={cliente} cardId={c.id} areas={[a]} usuarioId={EU} aoFechar={() => undefined} aoMudar={() => undefined} />,
  );
  return { c, cliente };
}

const principal = () => document.querySelector("section[aria-labelledby='t-status'] > button.w-full");
const motivo = () => document.getElementById("motivo-devolucao");

describe("revisão e devolução no detalhe", () => {
  it("tipo que exige revisão, em andamento: o botão principal envia para revisão e não há Concluir", async () => {
    const { c, cliente } = await abrirDetalhe({ status: "em_andamento", exige_revisao: true });
    expect(principal()?.textContent).toBe("Enviar para revisão");
    expect(botao(document.body, "Concluir")).toBeUndefined();
    await clicar(principal());
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "em_revisao", versao: 1 });
  });

  it("tipo sem revisão continua oferecendo Concluir", async () => {
    await abrirDetalhe({ status: "em_andamento", exige_revisao: false });
    expect(principal()?.textContent).toBe("Concluir");
  });

  it("em revisão: Aprovar e concluir (verde da marca) e Devolver para ajustes, sem 'Iniciar'", async () => {
    const { c, cliente } = await abrirDetalhe({ status: "em_revisao", exige_revisao: true });
    const aprovar = botao(document.body, "Aprovar e concluir");
    expect(aprovar?.className).toContain("bg-marca-verde");
    expect(botao(document.body, "Devolver para ajustes")).toBeDefined();
    expect(botao(document.body, "Iniciar (em andamento)")).toBeUndefined();
    await clicar(aprovar);
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "concluido", versao: 1 });
  });

  it("devolver exige motivo, que vai junto do movimento", async () => {
    const { c, cliente } = await abrirDetalhe({ status: "em_revisao" });
    await clicar(botao(document.body, "Devolver para ajustes"));
    expect(botao(document.body, "Confirmar devolução")?.disabled).toBe(true);
    await digitar(motivo(), "   ");
    expect(botao(document.body, "Confirmar devolução")?.disabled).toBe(true);
    expect(cliente.mover).not.toHaveBeenCalled();
    await digitar(motivo(), "Falta a fonte do dado");
    await clicar(botao(document.body, "Confirmar devolução"));
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "em_andamento", versao: 1, motivo: "Falta a fonte do dado" });
  });

  it("voltar da revisão para o backlog também passa pelo motivo", async () => {
    const { cliente } = await abrirDetalhe({ status: "em_revisao" });
    await clicar(botao(document.body, "Voltar ao backlog"));
    expect(cliente.mover).not.toHaveBeenCalled();
    expect(motivo()).not.toBeNull();
  });

  it("quem não conclui só devolve", async () => {
    await abrirDetalhe({ status: "em_revisao" }, {}, { ...ATEND, pode_concluir: false, coordena: false });
    expect(botao(document.body, "Aprovar e concluir")).toBeUndefined();
    expect(botao(document.body, "Devolver para ajustes")).toBeDefined();
  });
});

const cartao = (titulo: string) =>
  [...tela.caixa.querySelectorAll<HTMLButtonElement>("li button")].find((b) => b.textContent?.includes(titulo));

async function abrirQuadro(cards: Card[] = [], sobrescrever: Record<string, unknown> = {}) {
  const cliente = clienteFalso({
    areas: async () => ok([ATEND]),
    cards: async ({ status }: { status: Status }) => pagina(cards.filter((c) => c.status === status)),
    card: async (id: string) => ok(cards.find((c) => c.id === id) ?? card()),
    ...sobrescrever,
  });
  tela = montar();
  await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
  return cliente;
}

describe("revisão e devolução no quadro", () => {
  it("arrastar da revisão para Em andamento pede o motivo antes de chamar a API", async () => {
    const cliente = await abrirQuadro([card({ titulo: "Voltar", status: "em_revisao" })]);
    await arrastarCardParaColuna(tela.caixa, cartao("Voltar"), "em_andamento");
    expect(cliente.mover).not.toHaveBeenCalled();
    expect(motivo()).not.toBeNull();
  });

  it("tipo que exige revisão: Encerrados não oferece Concluir antes da revisão", async () => {
    await abrirQuadro([card({ titulo: "Direto", status: "em_andamento", exige_revisao: true })]);
    await arrastarCardParaColuna(tela.caixa, cartao("Direto"), "encerrado");
    expect(botao(document.body, "Concluir")).toBeUndefined();
    expect(document.body.textContent).toContain("passa por revisão antes de concluir");
  });
});

describe("atalhos N e /", () => {
  const busca = () => tela.caixa.querySelector<HTMLInputElement>("#busca");
  const novo = () => document.querySelector("form[aria-label='Novo card']");

  it("/ foca a busca e N abre o card novo", async () => {
    await abrirQuadro();
    const barra = await teclar(document.body, "/");
    expect(barra.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(busca());
    busca()?.blur();
    await teclar(document.body, "n");
    expect(novo()).not.toBeNull();
  });

  it("digitando num campo, N e / são só letras", async () => {
    await abrirQuadro();
    const campo = busca();
    campo?.focus();
    expect((await teclar(campo, "n")).defaultPrevented).toBe(false);
    expect((await teclar(campo, "/")).defaultPrevented).toBe(false);
    expect(novo()).toBeNull();
    for (const marca of ["textarea", "select", "div"]) {
      const el = document.createElement(marca);
      if (marca === "div") el.setAttribute("contenteditable", "true");
      document.body.append(el);
      await teclar(el, "n");
      el.remove();
    }
    expect(novo()).toBeNull();
  });
});

describe("criação rápida", () => {
  async function abrirNovo(tipos: TipoCard[] = []) {
    const cliente = clienteFalso({ tipos: async () => ok(tipos), etiquetas: async () => ok([]) });
    tela = montar();
    await tela.render(
      <NovoCard cliente={cliente} area={ATEND} membros={[]} aoFechar={() => undefined} aoCriar={() => undefined} />,
    );
    return cliente;
  }
  const titulo = () => document.getElementById("nc-titulo");
  const maisOpcoes = () => [...document.querySelectorAll("details")].find((d) => d.querySelector("summary")?.textContent === "Mais opções");

  it("à vista só o essencial; o resto fica em 'Mais opções', recolhido", async () => {
    await abrirNovo();
    expect(maisOpcoes()?.hasAttribute("open")).toBe(false);
    for (const id of ["nc-titulo", "nc-tipo", "nc-responsavel", "nc-prazo"]) {
      expect(maisOpcoes()?.querySelector(`#${id}`), id).toBeNull();
      expect(document.getElementById(id), id).not.toBeNull();
    }
    for (const id of ["nc-descricao", "nc-origem", "nc-rotina", "nc-prioridade", "nc-status", "nc-confidencialidade"]) {
      expect(maisOpcoes()?.querySelector(`#${id}`), id).not.toBeNull();
    }
  });

  it("só com o título o card sai, e a rotina vira 'Demanda avulsa'", async () => {
    const cliente = await abrirNovo();
    await digitar(titulo(), "Ligar para o gabinete vizinho");
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.criar).toHaveBeenCalledWith(expect.objectContaining({ origem: "rotina", rotina_descricao: "Demanda avulsa" }));
  });

  it("com tipo escolhido e sem rotina, a rotina é o nome do tipo", async () => {
    const cliente = await abrirNovo([TIPO]);
    await digitar(titulo(), "Minuta do requerimento");
    await digitar(document.getElementById("nc-tipo"), TIPO.id);
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.criar).toHaveBeenCalledWith(expect.objectContaining({ rotina_descricao: "Minuta", tipo_demanda_id: TIPO.id }));
  });

  it("as etiquetas marcadas são aplicadas ao card criado", async () => {
    const e = etiqueta({ nome: "Orçamento" });
    const criado = card();
    const cliente = clienteFalso({
      etiquetas: async () => ok([e]),
      criar: async () => ok(criado),
      aplicarEtiqueta: vi.fn(async () => falha(500, "http_500")),
    });
    tela = montar();
    await tela.render(
      <NovoCard cliente={cliente} area={ATEND} membros={[]} aoFechar={() => undefined} aoCriar={() => undefined} />,
    );
    await digitar(titulo(), "Com etiqueta");
    await clicar(maisOpcoes()?.querySelector("input[type='checkbox']"));
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.aplicarEtiqueta).toHaveBeenCalledWith(criado.id, e.id);
  });
});

describe("fuso do cartão: America/Sao_Paulo, qualquer que seja o do navegador", () => {
  // 25/12 às 02:00 UTC ainda é 24/12 às 23:00 em São Paulo.
  const AGORA = new Date("2026-12-25T02:00:00Z");

  it.each(["UTC", "Asia/Tokyo", "America/Sao_Paulo"])("no navegador em %s, o prazo de 24/12 é hoje", (fuso) => {
    vi.stubEnv("TZ", fuso);
    expect(prazoRelativo("2026-12-24", AGORA)).toBe("hoje");
    expect(estadoDoPrazo({ prazo_interno: "2026-12-24", status: "a_fazer" }, AGORA)).toBe("proximo");
  });
});

describe("Drive dentro do card", () => {
  it("buscar no Drive não envia o formulário de fora nem cria um formulário aninhado", async () => {
    const aoEnviar = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    const buscar = vi.fn(async () => ok({ pasta_id: "p", raiz: true, itens: [] }));
    const cliente = { listar: async () => ok({ pasta_id: "p", raiz: true, itens: [] }), buscar } as unknown as ClienteDrive;
    tela = montar();
    await tela.render(
      <form onSubmit={aoEnviar}>
        <SeletorDrive aberto aoFechar={() => undefined} cliente={cliente} titulo="Drive" rotuloDaAcao="Vincular" aoEscolher={async () => true} />
      </form>,
    );
    expect(tela.caixa.querySelector("form form")).toBeNull();
    const campo = document.querySelector<HTMLInputElement>("[role='search'] input");
    await digitar(campo, "ofício");
    expect((await teclar(campo, "Enter")).defaultPrevented).toBe(true);
    await clicar(botao(document.body, "Buscar"));
    expect(buscar).toHaveBeenCalledTimes(2);
    expect(aoEnviar).not.toHaveBeenCalled();
  });
});

describe("HTML válido dentro das dicas", () => {
  const INVALIDO = "span p, span div, button p, button div";

  it("tabela: as etiquetas não põem parágrafo dentro de span", async () => {
    const c = card({ etiquetas: [{ ...etiqueta(), pode_gerir: undefined } as never] });
    const cliente = clienteFalso({ cards: async () => pagina([c]) });
    tela = montar();
    await tela.render(<Tabela cliente={cliente} areaId={AREA_ATEND} filtros={{}} aoAbrir={() => undefined} recarga={0} />);
    expect(tela.caixa.textContent).toContain("Etiquetas:");
    expect(tela.caixa.querySelectorAll(INVALIDO)).toHaveLength(0);
  });

  it("cronograma: o feriado não põe parágrafo dentro de span", async () => {
    window.matchMedia = ((consulta: string) => ({
      matches: !consulta.includes("1280px"),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
    const cliente = clienteFalso({
      calendario: async () =>
        ok({
          hoje: "2026-12-04",
          itens: [],
          truncado: false,
          feriados: [
            {
              data: "2026-12-25",
              natureza: "feriado" as const,
              abrangencia: "nacional" as const,
              descricao: "Natal",
              fonte: "Lei 662/1949, art. 1º",
              fonte_url: "https://www.planalto.gov.br/ccivil_03/leis/l0662.htm",
            },
          ],
          calendario_confirmado: true,
          sem_prazo_total: 0,
        }),
    });
    tela = montar();
    await tela.render(
      <Cronograma cliente={cliente} areaId={AREA_ATEND} filtros={{}} aoAbrir={() => undefined} recarga={0} hoje={() => ({ a: 2026, m: 11, d: 4 })} />,
    );
    expect(tela.caixa.textContent).toContain("Natal");
    expect(tela.caixa.querySelectorAll(INVALIDO)).toHaveLength(0);
  });
});

// --- achados do /code-review 109 -------------------------------------------------------------------------------------

const ANTIGA = area({ id: "a0000000-0000-4000-8000-000000000009", codigo: "mobilizacao", nome: "Mobilização antiga", ativa: false, membro: true, coordena: true });

describe("achado 1: área inativa não trava o card antigo nem volta aos seletores", () => {
  const velho = card({ titulo: "Card antigo", status: "a_fazer", area_id: ANTIGA.id, area_codigo: "mobilizacao" });

  it("o contrato exige o campo ativa", () => {
    expect(ehArea(ATEND)).toBe(true);
    expect(ehArea({ ...ATEND, ativa: undefined })).toBe(false);
  });

  it("o detalhe mostra o nome da área e deixa editar e mover", async () => {
    const { c, cliente } = await abrirDetalhe({ status: "em_andamento", area_id: ANTIGA.id, area_codigo: "mobilizacao" }, {}, ANTIGA);
    expect(document.body.textContent).toContain("Mobilização antiga");
    expect(document.getElementById("ed-titulo")).not.toBeNull();
    await clicar(principal());
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "concluido", versao: 1 });
  });

  const mover = vi.fn(async () => ok(velho));
  async function quadroDeTodas() {
    const cliente = clienteFalso({
      areas: async () => ok([ATEND, ANTIGA]),
      cards: async ({ status }: { status: Status | readonly Status[] }) =>
        pagina([velho].filter((c) => (typeof status === "string" ? status === c.status : status.includes(c.status)))),
      card: async () => ok(velho),
      mover,
    });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={EU} podeVerTodas />);
  }

  it("some do seletor de área, mas o card continua com o nome e movível em 'Todas as áreas'", async () => {
    await quadroDeTodas();
    expect(await opcoesDoCombobox("area")).toEqual(["Todas as áreas", "Atendimento"]);
    await escolherNoCombobox("area", "Todas as áreas");
    await esperar();
    expect(tela.caixa.querySelector("[data-area-do-card]")?.textContent).toContain("Mobilização antiga");
    await arrastarCardParaColuna(tela.caixa, cartao("Card antigo"), "em_andamento");
    expect(mover).toHaveBeenCalledWith(velho.id, expect.objectContaining({ para: "em_andamento" }));
    await clicar(botao(document.body, "Novo card"));
    const areas = await opcoesDe(document.getElementById("nc-area") as Element);
    expect(areas.map((o) => o.texto)).toContain("Atendimento");
    expect(areas.map((o) => o.texto)).not.toContain("Mobilização antiga");
  });
});

describe("achado 2: um card só, mesmo com clique repetido", () => {
  it("o botão fica desligado enquanto as etiquetas são aplicadas", async () => {
    let soltar: () => void = () => undefined;
    const cliente = clienteFalso({
      etiquetas: async () => ok([etiqueta({ nome: "Orçamento" })]),
      criar: vi.fn(async () => ok(card())),
      aplicarEtiqueta: vi.fn(() => new Promise((r) => (soltar = () => r(ok([]))))),
    });
    tela = montar();
    await tela.render(<NovoCard cliente={cliente} area={ATEND} membros={[]} aoFechar={() => undefined} aoCriar={() => undefined} />);
    await digitar(document.getElementById("nc-titulo"), "Uma vez só");
    await clicar(document.querySelector("#nc-mais input[type='checkbox']"));
    await clicar(botao(document.body, "Criar card"));
    expect(botao(document.body, "Criar card")?.disabled).toBe(true);
    await clicar(botao(document.body, "Criar card"));
    await act(async () => soltar());
    expect(botao(document.body, "Criar card")?.disabled).toBe(true);
    expect(cliente.criar).toHaveBeenCalledTimes(1);
  });
});

describe("achado 3: devolução com exceção de WIP nunca é cortada", () => {
  it("acima de 500 caracteres avisa, não envia e deixa editar os dois textos", async () => {
    const mover = vi.fn(async () => falha(409, "limite_wip"));
    await abrirDetalhe({ status: "em_revisao" }, { mover });
    await clicar(botao(document.body, "Devolver para ajustes"));
    await digitar(motivo(), "a".repeat(400));
    await clicar(botao(document.body, "Confirmar devolução"));
    await digitar(document.getElementById("motivo-excecao"), "b".repeat(200));
    await clicar(botao(document.body, "Confirmar exceção ao limite (fica registrada)"));
    expect(mover).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("passam de 500 caracteres");
    expect(motivo()).not.toBeNull();
    await digitar(motivo(), "a".repeat(297));
    await clicar(botao(document.body, "Confirmar exceção ao limite (fica registrada)"));
    expect(mover).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ motivo: `${"a".repeat(297)} | ${"b".repeat(200)}` }));
  });
});

describe("achado 4: 'Hoje' do seletor de data é o de São Paulo", () => {
  it.each(["UTC", "Asia/Tokyo"])("no navegador em %s", async (fuso) => {
    vi.stubEnv("TZ", fuso);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-25T02:00:00Z"));
    try {
      const mudou: string[] = [];
      tela = montar();
      await tela.render(<DatePicker id="prazo" valor="" aoMudar={(v) => mudou.push(v)} />);
      await clicar(document.getElementById("prazo"));
      await clicar(botao(document.body, "Hoje"));
      expect(mudou).toEqual(["2026-12-24"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("achado 5: motivo opcional em revisão", () => {
  it("acompanha as mudanças que não são devolução", async () => {
    const { c, cliente } = await abrirDetalhe({ status: "em_revisao" });
    await clicar(botao(document.body, "Adicionar motivo"));
    await digitar(document.getElementById("motivo"), "Esperando o órgão");
    await clicar(botao(document.body, "Aguardar terceiro"));
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "aguardando_terceiro", versao: 1, motivo: "Esperando o órgão" });
  });
});

describe("achado 6: falha nas etiquetas não some calada", () => {
  it.each([
    ["resposta 500", async () => falha(500, "http_500")],
    ["rejeição", async () => Promise.reject(new Error("rede"))],
  ])("%s: avisa dentro de 'Mais opções' e tenta de novo", async (_nome, primeira) => {
    const etiquetas = vi.fn().mockImplementationOnce(primeira).mockImplementation(async () => ok([etiqueta({ nome: "Orçamento" })]));
    tela = montar();
    await tela.render(<NovoCard cliente={clienteFalso({ etiquetas })} area={ATEND} membros={[]} aoFechar={() => undefined} aoCriar={() => undefined} />);
    expect(document.querySelector("#nc-mais")?.textContent).toContain("Não foi possível carregar as etiquetas");
    await clicar(botao(document.body, "Tentar de novo"));
    expect(document.querySelector("#nc-mais")?.textContent).toContain("Orçamento");
  });
});

describe("achado 7: atalhos inertes com um diálogo aberto", () => {
  it.each([["role", "dialog"], ["aria-modal", "true"]])("[%s=%s] na tela", async (atributo, valor) => {
    await abrirQuadro();
    const popover = document.createElement("div");
    popover.setAttribute(atributo, valor);
    document.body.append(popover);
    try {
      expect((await teclar(document.body, "n")).defaultPrevented).toBe(false);
      expect((await teclar(popover, "/")).defaultPrevented).toBe(false);
      expect(document.querySelector("form[aria-label='Novo card']")).toBeNull();
    } finally {
      popover.remove();
    }
  });
});
