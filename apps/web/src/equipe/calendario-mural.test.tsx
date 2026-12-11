// @vitest-environment happy-dom
// Calendário & Mural (PR #62): KPIs, Semana|Escala, Toda a equipe|Só os meus, legenda, "+ Marcar", e o Mural com
// confirmação de leitura. Só o que a API devolve.
import { afterEach, describe, expect, it, vi } from "vitest";

import { REGRA, clienteFalso as agendaFalsa, compromisso, escalaDaSemana, semana } from "../agenda/teste-apoio";
import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import { CalendarioMuralTela } from "./CalendarioMuralTela";
import { criarClienteMural, ehAviso, type AvisoDoMural, type ClienteMural, type MuralDaEquipe } from "./mural-api";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const EU = "00000000-0000-4000-8000-000000000003";
const OUTRA = "00000000-0000-4000-8000-000000000004";

function aviso(parcial: Partial<AvisoDoMural> = {}): AvisoDoMural {
  return {
    id: "d0000000-0000-4000-8000-000000000001",
    titulo: "Recesso de fim de ano",
    conteudo: "O gabinete fecha de 24 a 26.",
    categoria: "comunicado",
    fixado: false,
    area_id: null,
    area_codigo: null,
    area_nome: null,
    criado_por: "u1",
    criado_por_nome: "Chefia Teste",
    criado_em: "2026-12-10T12:00:00+00:00",
    arquivado_em: null,
    pode_gerir: false,
    confirmaram: [],
    total_confirmaram: 0,
    lido_por_mim: false,
    ...parcial,
  };
}

function muralFalso(avisos: AvisoDoMural[] = [aviso()], extra: Partial<MuralDaEquipe> = {}, sobrescrever: Record<string, unknown> = {}) {
  return {
    listar: vi.fn(async () => ok<MuralDaEquipe>({ avisos, pode_publicar_geral: false, areas_publicaveis: [], ...extra })),
    publicar: vi.fn(async () => ok(aviso())),
    alterar: vi.fn(async () => ok(aviso())),
    confirmarLeitura: vi.fn(async () => ok({ aviso_id: "x", total: 1, lido_por_mim: true, confirmaram: [] })),
    ...sobrescrever,
  } as unknown as ClienteMural & { [K in keyof ClienteMural]: ReturnType<typeof vi.fn> };
}

async function abrir(agenda = agendaFalsa(), mural: ClienteMural = muralFalso(), aba?: "calendario" | "mural") {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <CalendarioMuralTela clienteAgenda={agenda} clienteMural={mural} usuarioId={EU} {...(aba ? { abaInicial: aba } : {})} />
    </ProvedorAvisos>,
  );
  await esperar();
  return { agenda, mural };
}

const aba = (rotulo: string) => [...document.querySelectorAll("[role='tab']")].find((t) => t.textContent?.includes(rotulo)) as HTMLElement | undefined;

describe("Calendário da equipe", () => {
  it("pílulas Calendário da equipe e Mural; 5 indicadores; legenda; 7 colunas altas e um só '+ Marcar'", async () => {
    await abrir();
    expect(aba("Calendário da equipe")?.getAttribute("aria-selected")).toBe("true");
    expect(aba("Mural")).toBeDefined();
    const kpis = [...document.querySelectorAll("ul[aria-label='Indicadores da semana'] > li")].map((li) => li.textContent);
    expect(kpis).toHaveLength(5);
    expect(kpis[1]).toContain("1h");
    expect(kpis[1]).toContain("Horas de reunião");
    expect(kpis[1]).not.toContain("somando pessoas)");
    expect(kpis.join("|")).toMatch(/Compromissos.*Horas de reunião.*Treinamentos.*Folgas e férias.*Aguardando resposta/);
    const legenda = [...document.querySelectorAll("ul[aria-label='Legenda das categorias'] li")].map((l) => l.textContent);
    expect(legenda).toEqual(["Reunião", "Treinamento", "Plantão", "Folga", "Outro"]);
    expect(document.querySelectorAll("section[data-dia-atual], section[aria-label*='/']")).toHaveLength(7);
    expect(document.querySelectorAll("button[aria-label^='Marcar em']")).toHaveLength(0);
    expect([...document.querySelectorAll("button")].filter((b) => b.textContent === "Marcar")).toHaveLength(1);
    expect(document.querySelector("button[aria-label='Reunião de pauta, 09:00 às 10:00']")).not.toBeNull();
    expect(document.querySelectorAll("style, script")).toHaveLength(0);
  });

  it("'Só os meus' esconde o que não é meu e troca os indicadores", async () => {
    await abrir();
    expect(document.querySelector("button[aria-label='Reunião de pauta, 09:00 às 10:00']")).not.toBeNull();
    await clicar(aba("Só os meus"));
    expect(document.querySelector("button[aria-label='Reunião de pauta, 09:00 às 10:00']")).toBeNull();
    expect(document.querySelector("ul[aria-label='Indicadores da semana'] li")?.textContent).toContain("0");
  });

  it("Escala: 6 tipos na legenda (a legenda de compromissos some), a equipe toda e a vigência ao lado do nome", async () => {
    await abrir();
    expect(document.querySelector("ul[aria-label='Legenda das categorias']")).not.toBeNull();
    await clicar(aba("Escala"));
    expect(document.querySelector("ul[aria-label='Legenda das categorias']")).toBeNull();
    const legenda = [...document.querySelectorAll("ul[aria-label='Legenda da escala'] li")].map((l) => l.textContent);
    expect(legenda).toEqual(["Gabinete", "Home office", "Plantão", "Evento", "Férias", "Folga"]);
    const nomes = [...document.querySelectorAll("tbody th[scope='row']")].map((t) => t.textContent);
    expect(nomes[0]).toContain("Ana Souza");
    expect(nomes[1]).toContain("Eu Mesmo");
    const vigencia = document.querySelector("button[aria-label^='Renovar a escala de Ana Souza']") as HTMLElement;
    expect(vigencia.textContent).toContain("até 24/12 · 10d");
    expect(vigencia.className).toContain("bg-destaque"); // faltam <= 14 dias: destaque de atenção
    expect(document.querySelector("tbody")?.textContent).toContain("Gabinete");
    expect(document.querySelector("tbody")?.textContent).toContain("Férias");
    expect(document.querySelectorAll("style, script")).toHaveLength(0);
  });

  it("Escala: quem a pessoa não pode gerir não tem botões; sem permissão não há Configurar escala", async () => {
    await abrir();
    await clicar(aba("Escala"));
    expect(document.querySelector("button[aria-label^='Escalar Eu Mesmo']")).toBeNull();
    expect(botao(document.body, "Configurar escala")).toBeDefined();
    tela.desmontar();
    const agenda = agendaFalsa({ escala: vi.fn(async () => ok(escalaDaSemana({ pode_gerir: false }))) });
    await abrir(agenda);
    await clicar(aba("Escala"));
    expect(botao(document.body, "Configurar escala")).toBeUndefined();
  });

  it("Escala: clicar na célula lança uma EXCEÇÃO só daquele dia (recorrente: false)", async () => {
    const agenda = agendaFalsa();
    await abrir(agenda);
    await clicar(aba("Escala"));
    await clicar(document.querySelector("button[aria-label='Escalar Ana Souza em seg 14/12']"));
    const dialogo = document.querySelector("dialog[open]") as HTMLElement;
    expect(dialogo.textContent).toContain("Exceção na escala");
    expect(dialogo.textContent).toContain("Editar escala recorrente");
    await clicar(botao(dialogo, "Lançar exceção"));
    expect(agenda.escalaCriar).toHaveBeenCalledWith(OUTRA, [{ tipo: "folga", recorrente: false, data_inicio: "2026-12-14", data_fim: "2026-12-14", observacao: null }]);
    expect(agenda.semana.mock.calls.length).toBeGreaterThanOrEqual(2); // recarregou os indicadores (Folgas e férias)
  });

  it("Escala: exceção existente pode ser removida", async () => {
    const agenda = agendaFalsa();
    await abrir(agenda);
    await clicar(aba("Escala"));
    await clicar(document.querySelector("button[aria-label*='Férias em qui 17/12']"));
    await clicar(botao(document.querySelector("dialog[open]") as HTMLElement, "Remover esta exceção (o período inteiro)"));
    expect(agenda.escalaEncerrar).toHaveBeenCalledWith("e0000000-0000-4000-8000-000000000002");
  });

  it("Configurar escala: pessoa por nome/@, regimes por dia da semana e prazo de 90 dias; um lançamento só", async () => {
    const agenda = agendaFalsa();
    await abrir(agenda);
    await clicar(aba("Escala"));
    await clicar(botao(document.body, "Configurar escala"));
    const dialogo = () => document.querySelector("dialog[open]") as HTMLElement;
    await clicar(dialogo().querySelector("button[role='combobox']"));
    await digitar(document.querySelector("input[role='searchbox']"), "@ana");
    await clicar(document.querySelector("[role='option']"));
    for (const d of ["terça", "quarta", "sexta"]) await clicar(dialogo().querySelector(`[aria-label='Dias do regime Gabinete'] button[aria-label='${d}']`));
    await clicar(botao(dialogo(), "Adicionar regime"));
    for (const d of ["segunda", "quinta"]) await clicar(dialogo().querySelector(`[aria-label='Dias do regime Home office'] button[aria-label='${d}']`));
    await clicar(botao(dialogo(), "90 dias"));
    await clicar(botao(dialogo(), "Lançar escala"));
    expect(agenda.escalaCriar).toHaveBeenCalledTimes(1);
    expect(agenda.escalaCriar).toHaveBeenCalledWith(OUTRA, [
      { tipo: "gabinete", recorrente: true, dias_semana: [2, 3, 5], data_inicio: "2026-12-14", data_fim: "2027-03-14", observacao: null },
      { tipo: "home_office", recorrente: true, dias_semana: [1, 4], data_inicio: "2026-12-14", data_fim: "2027-03-14", observacao: null },
    ]);
  });

  it("Configurar escala: sem dia marcado não vai à API; um dia pertence a um regime só", async () => {
    const agenda = agendaFalsa();
    await abrir(agenda);
    await clicar(aba("Escala"));
    await clicar(botao(document.body, "Configurar escala"));
    const dialogo = () => document.querySelector("dialog[open]") as HTMLElement;
    await clicar(dialogo().querySelector("button[role='combobox']"));
    await clicar(document.querySelector("[role='option']"));
    await clicar(botao(dialogo(), "Lançar escala"));
    expect(agenda.escalaCriar).not.toHaveBeenCalled();
    expect(dialogo().textContent).toContain("Marque os dias da semana");
    await clicar(dialogo().querySelector("[aria-label='Dias do regime Gabinete'] button[aria-label='sexta']"));
    await clicar(botao(dialogo(), "Adicionar regime"));
    await clicar(dialogo().querySelector("[aria-label='Dias do regime Home office'] button[aria-label='sexta']"));
    expect(dialogo().querySelector("[aria-label='Dias do regime Gabinete'] button[aria-label='sexta']")?.getAttribute("aria-pressed")).toBe("false");
  });

  it("selo de vigência abre a pessoa já escolhida; +30 dias renova a partir do fim atual; Encaminhar tipo escala", async () => {
    const agenda = agendaFalsa();
    await abrir(agenda);
    await clicar(aba("Escala"));
    await clicar(document.querySelector("button[aria-label^='Renovar a escala de Ana Souza']"));
    const dialogo = () => document.querySelector("dialog[open]") as HTMLElement;
    expect(dialogo().textContent).toContain("Escala vigente");
    expect(dialogo().querySelector("button[data-encaminhar='escala']")).not.toBeNull();
    await clicar(botao(dialogo(), "+30 dias"));
    expect(agenda.escalaEditar).toHaveBeenCalledWith(REGRA.id, { data_fim: "2027-01-23" });
    await clicar(botao(dialogo(), "Editar"));
    await clicar(botao(dialogo(), "Salvar alterações"));
    expect(agenda.escalaEditar).toHaveBeenLastCalledWith(REGRA.id, { tipo: "gabinete", dias_semana: [2, 3, 5] });
  });

  it("falha de permissão aparece em português", async () => {
    const agenda = agendaFalsa({ escalaCriar: vi.fn(async () => falha(403, "escala_sem_permissao")) });
    await abrir(agenda);
    await clicar(aba("Escala"));
    await clicar(document.querySelector("button[aria-label='Escalar Ana Souza em seg 14/12']"));
    await clicar(botao(document.querySelector("dialog[open]") as HTMLElement, "Lançar exceção"));
    expect(document.querySelector("dialog[open]")?.textContent).toContain("Só a chefia, o deputado e a coordenação");
  });

  it("clicar na coluna do dia abre o modal naquele dia; o '+ Marcar' da barra abre no dia de hoje", async () => {
    await abrir();
    await clicar(document.querySelector("section[aria-label='qua 16/12']"));
    expect((document.querySelector("dialog[open] input[type='date']") as HTMLInputElement).value).toBe("2026-12-16");
  });
});

describe("cliente do mural", () => {
  it("resposta fora do formato é recusada e a categoria Plenário é ASCII", () => {
    expect(ehAviso({})).toBe(false);
    expect(ehAviso(aviso({ categoria: "plenario" }))).toBe(true);
    expect(ehAviso({ ...aviso(), categoria: "plenário" })).toBe(false);
  });

  it("confirmar leitura é POST na rota do aviso", async () => {
    const pedidos: [string, string | undefined][] = [];
    const c = criarClienteMural((async (url: string | URL | Request, init?: RequestInit) => {
      pedidos.push([String(url), init?.method]);
      return new Response(JSON.stringify({ aviso_id: "a", total: 1, lido_por_mim: true, confirmaram: [] }), { status: 200 });
    }) as typeof fetch);
    await c.confirmarLeitura("a");
    expect(pedidos).toEqual([["/equipe/mural/a/confirmar-leitura", "POST"]]);
  });
});

describe("Mural", () => {
  it("avisos com selo, autor, data e contador no singular e no plural", async () => {
    const mural = muralFalso([
      aviso({ id: "a1", fixado: true, categoria: "urgente", titulo: "Fixado", total_confirmaram: 1, confirmaram: [{ id: "u", nome: "Ana", lido_em: "2026-12-11T10:00:00+00:00" }] }),
      aviso({ id: "a2", titulo: "Outro", categoria: "plenario", total_confirmaram: 3 }),
    ]);
    await abrir(undefined, mural, "mural");
    expect(document.body.textContent).toContain("Fixado");
    expect(document.body.textContent).toContain("Urgente");
    expect(document.body.textContent).toContain("Plenário");
    expect(document.body.textContent).toContain("1 pessoa confirmou leitura");
    expect(document.body.textContent).toContain("3 pessoas confirmaram leitura");
    expect(document.body.textContent).toContain("Chefia Teste");
  });

  it("Confirmar leitura chama a API e recarrega; já confirmado mostra o estado", async () => {
    const mural = muralFalso([aviso({ id: "a1" }), aviso({ id: "a2", lido_por_mim: true })]);
    await abrir(undefined, mural, "mural");
    expect(document.body.textContent).toContain("Leitura confirmada");
    await clicar(botao(document.body, "Confirmar leitura"));
    expect(mural.confirmarLeitura).toHaveBeenCalledWith("a1");
    expect(mural.listar.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("cada aviso do mural tem Encaminhar (chat da equipe), do tipo mural", async () => {
    await abrir(undefined, muralFalso([aviso({ id: "a1" })]), "mural");
    expect(document.querySelector("button[data-encaminhar='mural']")).not.toBeNull();
  });

  it("'+ Escrever no mural' só aparece para quem pode publicar", async () => {
    await abrir(undefined, muralFalso(), "mural");
    expect(botao(document.body, "Escrever no mural")).toBeUndefined();
    tela.desmontar();
    await abrir(undefined, muralFalso([], { pode_publicar_geral: true }), "mural");
    expect(botao(document.body, "Escrever no mural")).toBeDefined();
    tela.desmontar();
    await abrir(undefined, muralFalso([], { areas_publicaveis: [{ id: "ar1", codigo: "atendimento", nome: "Mobilização" }] }), "mural");
    expect(botao(document.body, "Escrever no mural")).toBeDefined();
  });

  it("publicar manda título, texto, categoria e destino", async () => {
    const mural = muralFalso([], { pode_publicar_geral: true, areas_publicaveis: [{ id: "ar1", codigo: "atendimento", nome: "Mobilização" }] });
    await abrir(undefined, mural, "mural");
    await clicar(botao(document.body, "Escrever no mural"));
    const dialogo = document.querySelector("dialog[open]") as HTMLElement;
    await digitar(dialogo.querySelector("input[type='text']"), "Plenário amanhã");
    await digitar(dialogo.querySelector("textarea"), "Concentração às 9h.");
    await clicar(botao(dialogo, "Publicar"));
    expect(mural.publicar).toHaveBeenCalledWith({ titulo: "Plenário amanhã", conteudo: "Concentração às 9h.", categoria: "comunicado", fixado: false, area_id: null });
  });

  it("quem gerencia fixa e arquiva; quem não gerencia não vê esses botões", async () => {
    const mural = muralFalso([aviso({ id: "a1", pode_gerir: true }), aviso({ id: "a2", pode_gerir: false })]);
    await abrir(undefined, mural, "mural");
    expect(document.querySelectorAll("[data-aviso='a1'] button").length).toBeGreaterThan(document.querySelectorAll("[data-aviso='a2'] button").length);
    await clicar(botao(document.querySelector("[data-aviso='a1']") as HTMLElement, "Fixar"));
    expect(mural.alterar).toHaveBeenCalledWith("a1", { fixado: true });
    await clicar(botao(document.querySelector("[data-aviso='a1']") as HTMLElement, "Arquivar"));
    expect(mural.alterar).toHaveBeenCalledWith("a1", { arquivado: true });
  });

  it("erro do mural aparece em português com 'Tentar novamente'", async () => {
    const mural = muralFalso([], {}, { listar: vi.fn(async () => falha(500, "http_500")) });
    await abrir(undefined, mural, "mural");
    expect(document.querySelector("[role='alert']")?.textContent).toContain("Não foi possível concluir");
    expect(botao(document.body, "Tentar novamente")).toBeDefined();
  });
});
