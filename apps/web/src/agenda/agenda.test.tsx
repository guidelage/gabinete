// @vitest-environment happy-dom
// Agenda (PR #62): cliente, grade semanal, "Horários disponíveis", modal (criar, responder, cancelar), faixa do Google e
// o retorno do consentimento no endereço. Só o que a API devolve; nada de style=.
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import { retornoGoogleDoHash, rotaDoHash } from "../rota";
import { criarClienteAgenda, ehCompromisso, type ClienteAgenda } from "./api";
import { AgendaTela } from "./AgendaTela";
import { CONECTADO, EU, LOCAL, OUTRA, clienteFalso, compromisso, semana } from "./teste-apoio";
import { horaLocal, hojeBrasilia, isoDeBrasilia, somarDias } from "./regras";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

async function abrir(cliente: ClienteAgenda): Promise<void> {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <AgendaTela cliente={cliente} usuarioId={EU} />
    </ProvedorAvisos>,
  );
  await esperar();
}

describe("cliente da agenda", () => {
  type Pedido = { url: string; init?: RequestInit };
  const buscarFalso = (corpo: unknown, pedidos: Pedido[], status = 200): typeof fetch =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      pedidos.push({ url: String(url), ...(init ? { init } : {}) });
      return new Response(status === 204 ? null : JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;

  it("lê a semana com GET, cria com POST e responde pela rota do convite", async () => {
    const pedidos: Pedido[] = [];
    const c = criarClienteAgenda(buscarFalso(semana(), pedidos));
    expect((await c.semana("2026-12-14", "2026-12-15")).ok).toBe(true);
    expect(pedidos[0]?.url).toBe("/agenda/semana?inicio=2026-12-14&dia=2026-12-15");
    await c.criar({ titulo: "x", categoria: "reuniao", escopo: "equipe", inicio_em: "a", fim_em: "b", dia_inteiro: false, participantes: [], gerar_meet: false });
    await c.responder("abc", "recusado");
    expect(pedidos.map((p) => [p.url, p.init?.method])).toEqual([
      ["/agenda/semana?inicio=2026-12-14&dia=2026-12-15", "GET"],
      ["/agenda/compromissos", "POST"],
      ["/agenda/compromissos/abc/responder", "POST"],
    ]);
  });

  it("resposta fora do formato é recusada", () => {
    expect(ehCompromisso({})).toBe(false);
    expect(ehCompromisso({ ...compromisso(), categoria: "festa" })).toBe(false);
    expect(ehCompromisso(compromisso())).toBe(true);
  });

  it("cancelar usa DELETE e traduz 403 em código fixo", async () => {
    const pedidos: Pedido[] = [];
    const c = criarClienteAgenda(buscarFalso({ detail: "acesso negado" }, pedidos, 403));
    const r = await c.cancelar("abc");
    expect(pedidos[0]?.init?.method).toBe("DELETE");
    expect(r).toMatchObject({ ok: false, status: 403 });
  });
});

describe("regras de tempo", () => {
  it("mostra em horário de Brasília e monta o ISO com o fuso", () => {
    expect(horaLocal("2026-12-14T12:00:00+00:00")).toBe("09:00");
    expect(isoDeBrasilia("2026-12-14", "09:30")).toBe("2026-12-14T09:30:00-03:00");
    expect(somarDias("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("hoje é o dia de Brasília: às 23h30 BRT (02h30 UTC do dia seguinte) ainda é o mesmo dia", () => {
    expect(hojeBrasilia(new Date("2026-12-20T02:30:00Z"))).toBe("2026-12-19");
    expect(hojeBrasilia(new Date("2026-12-19T03:00:00Z"))).toBe("2026-12-19");
    expect(hojeBrasilia(new Date("2026-12-19T02:59:00Z"))).toBe("2026-12-18");
  });

  it("o retorno do Google vem no hash e a query não muda a rota", () => {
    expect(rotaDoHash("#/agenda?google=conectado")).toBe("agenda");
    expect(retornoGoogleDoHash("#/agenda?google=conectado")).toBe("conectado");
    expect(retornoGoogleDoHash("#/agenda?google=cancelado")).toBe("cancelado");
    expect(retornoGoogleDoHash("#/agenda?google=outra-coisa")).toBeNull();
    expect(retornoGoogleDoHash("#/agenda")).toBeNull();
    expect(rotaDoHash("#/mural")).toBe("mural");
    expect(rotaDoHash("#/conexoes")).toBe("conexoes");
  });
});

describe("AgendaTela", () => {
  it("modo local: faixa com o convite e o botão; sem 'Gerar link' no modal", async () => {
    await abrir(clienteFalso());
    expect(document.body.textContent).toContain("Agenda em modo local — conecte o Google Calendar para gerar links oficiais do Google Meet");
    const conectar = [...document.querySelectorAll("a")].find((a) => a.textContent === "Conectar Google Calendar");
    expect(conectar?.getAttribute("href")).toBe("/integracoes/google/autorizar");
    await clicar(botao(document.body, "Nova reunião"));
    expect(document.body.textContent).not.toContain("Gerar link oficial do Google Meet");
  });

  it("sem credenciais no servidor: explica o modo local e o atalho leva às Conexões", async () => {
    await abrir(clienteFalso({ googleStatus: vi.fn(async () => ok({ ...LOCAL, disponivel: false })) }));
    expect(document.body.textContent).toContain("não está ativada neste ambiente");
    const atalho = [...document.querySelectorAll("a")].find((a) => a.textContent === "Conectar Google Calendar");
    expect(atalho?.getAttribute("href")).toBe("#/conexoes");
  });

  it("conectado: selo verde com a conta e a opção de gerar o Meet", async () => {
    await abrir(clienteFalso({ googleStatus: vi.fn(async () => ok(CONECTADO)) }));
    expect(document.querySelector("[data-faixa-google='conectado']")?.textContent).toContain("Conectado · ana@gmail.example");
    await clicar(botao(document.body, "Nova reunião"));
    expect(document.body.textContent).toContain("Gerar link oficial do Google Meet");
  });

  it("grade: 7 colunas, dia atual destacado, 22 faixas e o compromisso na faixa em que começa", async () => {
    await abrir(clienteFalso());
    expect(document.querySelectorAll("[data-dia-atual='true']")).toHaveLength(1);
    expect(document.querySelectorAll("button[aria-label^='Criar compromisso em']")).toHaveLength(22 * 7);
    expect(document.querySelector("button[aria-label='Criar compromisso em seg 14/12 às 08:00']")).not.toBeNull();
    expect(document.querySelector("button[aria-label='Criar compromisso em seg 14/12 às 18:30']")).not.toBeNull();
    expect(document.querySelector("button[aria-label='Reunião de pauta, 09:00 às 10:00']")).not.toBeNull();
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
  });

  it("pílula de horário disponível abre o modal já naquele dia e hora; criar manda o ISO de Brasília", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    expect(document.body.textContent).toContain("Horários disponíveis (14/12)");
    expect(document.body.textContent).toContain("Dia 14/12");
    await clicar(botao(document.body, "09:30"));
    const campos = [...document.querySelectorAll<HTMLInputElement>("dialog[open] input")];
    expect(campos.find((c) => c.type === "date")?.value).toBe("2026-12-14");
    expect(campos.filter((c) => c.type === "time").map((c) => c.value)).toEqual(["09:30", "10:30"]);
    await digitar(document.querySelector("dialog[open] input[type='text']"), "Alinhamento");
    await clicar(botao(document.body, "Criar compromisso"));
    expect(cliente.criar).toHaveBeenCalledTimes(1);
    expect(cliente.criar.mock.calls[0]?.[0]).toMatchObject({
      titulo: "Alinhamento",
      categoria: "reuniao",
      escopo: "equipe",
      inicio_em: "2026-12-14T09:30:00-03:00",
      fim_em: "2026-12-14T10:30:00-03:00",
      participantes: [],
      gerar_meet: false,
    });
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(cliente.semana.mock.calls.length).toBeGreaterThanOrEqual(2); // recarregou a semana
  });

  it("título vazio não vai à API", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(botao(document.body, "Nova reunião"));
    await clicar(botao(document.body, "Criar compromisso"));
    expect(cliente.criar).not.toHaveBeenCalled();
    expect(document.querySelector("dialog[open]")?.textContent).toContain("Dê um título");
  });

  it("convite recebido: Confirmar presença e Recusar; só quem pode editar vê Editar e Cancelar", async () => {
    const convite = compromisso({ minha_resposta: "pendente", meu: true, participantes: [{ id: EU, nome: "Eu Mesmo", resposta: "pendente" }] });
    const cliente = clienteFalso({ semana: vi.fn(async () => ok(semana([convite]))) });
    await abrir(cliente);
    await clicar(document.querySelector("button[aria-label='Reunião de pauta, 09:00 às 10:00']"));
    const dialogo = document.querySelector("dialog[open]") as HTMLElement;
    expect(botao(dialogo, "Editar")).toBeUndefined();
    expect(botao(dialogo, "Cancelar compromisso")).toBeUndefined();
    await clicar(botao(dialogo, "Confirmar presença"));
    expect(cliente.responder).toHaveBeenCalledWith(convite.id, "confirmado");
  });

  it("quem pode editar cancela com confirmação", async () => {
    const meu = compromisso({ criado_por: EU, criado_por_nome: "Eu Mesmo", pode_editar: true, meu: true });
    const cliente = clienteFalso({ semana: vi.fn(async () => ok(semana([meu]))) });
    await abrir(cliente);
    await clicar(document.querySelector("button[aria-label='Reunião de pauta, 09:00 às 10:00']"));
    const dialogo = () => document.querySelector("dialog[open]") as HTMLElement;
    await clicar(botao(dialogo(), "Cancelar compromisso"));
    expect(cliente.cancelar).not.toHaveBeenCalled();
    await clicar(botao(dialogo(), "Sim, cancelar"));
    expect(cliente.cancelar).toHaveBeenCalledWith(meu.id);
  });

  it("falha mostra o erro em português com 'Tentar novamente'", async () => {
    const cliente = clienteFalso({ semana: vi.fn(async () => falha(500, "http_500")) });
    await abrir(cliente);
    expect(document.querySelector("[role='alert']")?.textContent).toContain("Não foi possível concluir");
    expect(botao(document.body, "Tentar novamente")).toBeDefined();
  });

  it("semana seguinte pede o início 7 dias depois", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(botao(document.body, "Próxima semana"));
    expect(cliente.semana).toHaveBeenLastCalledWith("2026-12-21", "2026-12-21");
  });

  it("participantes: busca por @handle ou nome (seletor com chips) e quem foi marcado vai na criação", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(botao(document.body, "Nova reunião"));
    await digitar(document.querySelector("dialog[open] input[type='text']"), "Alinhamento");
    await clicar([...document.querySelectorAll("dialog[open] button[role='combobox']")].find((b) => b.textContent?.includes("Marcar pessoa")));
    const busca = document.querySelector<HTMLInputElement>("input[role='searchbox']") as HTMLInputElement;
    await digitar(busca, "@ana");
    const achadas = [...document.querySelectorAll("[role='option']")].map((o) => o.textContent);
    expect(achadas).toHaveLength(1);
    expect(achadas[0]).toContain("Ana Souza");
    expect(achadas[0]).toContain("@ana.souza");
    await clicar(document.querySelector("[role='option']"));
    expect(document.querySelector("ul[aria-label='Pessoas marcadas']")?.textContent).toContain("Ana Souza");
    expect(document.querySelector("dialog[open]")?.textContent).not.toContain("Eu Mesmo"); // quem cria não se convida
    await clicar(botao(document.body, "Criar compromisso"));
    expect(cliente.criar.mock.calls[0]?.[0]).toMatchObject({ participantes: [OUTRA] });
  });

  it("@ na descrição marca a pessoa nos participantes", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(botao(document.body, "Nova reunião"));
    await digitar(document.querySelector("dialog[open] input[type='text']"), "Pauta");
    const desc = document.querySelector<HTMLTextAreaElement>("dialog[open] textarea") as HTMLTextAreaElement;
    await digitar(desc, "chamar @ana");
    await clicar(document.querySelector("[role='option']"));
    expect(document.querySelector("ul[aria-label='Pessoas marcadas']")?.textContent).toContain("Ana Souza");
  });

  it("compromisso aberto tem Encaminhar (pelo chat da equipe), do tipo compromisso", async () => {
    await abrir(clienteFalso());
    await clicar(document.querySelector("button[aria-label='Reunião de pauta, 09:00 às 10:00']"));
    expect(document.querySelector("dialog[open] button[data-encaminhar='compromisso']")).not.toBeNull();
  });

  it("mini-calendário acompanha a paleta: usa os tokens primaria e sobre-primaria, sem cor fixa", async () => {
    await abrir(clienteFalso());
    const cartao = document.querySelector("section[aria-label='Calendário do mês']") as HTMLElement;
    expect(cartao.className).toContain("bg-primaria");
    expect(cartao.className).toContain("text-sobre-primaria");
    expect(cartao.className).not.toMatch(/palco|#[0-9a-f]{3,6}/i);
    const escolhido = cartao.querySelector("button[aria-pressed='true']") as HTMLElement;
    expect(escolhido.className).toContain("bg-sobre-primaria");
    expect(escolhido.className).toContain("text-primaria");
  });
});

describe("categoria de atividade institucional (Cockpit)", () => {
  const dois = () => [
    compromisso(),
    compromisso({ id: "c0000000-0000-4000-8000-000000000002", titulo: "Entrevista na rádio", categoria_atividade: "imprensa", meu: true, inicio_em: "2026-12-14T15:00:00+00:00", fim_em: "2026-12-14T16:00:00+00:00" }),
  ];

  it("ehCompromisso exige categoria_atividade válida", () => {
    expect(ehCompromisso({ ...compromisso(), categoria_atividade: "festa" })).toBe(false);
    const { categoria_atividade: _fora, ...sem } = compromisso();
    expect(ehCompromisso(sem)).toBe(false);
    expect(ehCompromisso({ ...compromisso(), categoria_atividade: "podcast" })).toBe(true);
  });

  it("o modal tem o campo Categoria (padrão Agenda política) separado do Tipo e envia na criação", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(botao(document.body, "Nova reunião"));
    const d = document.querySelector("dialog[open]") as HTMLElement;
    const selAtividade = d.querySelector<HTMLButtonElement>("[data-seletor][id$='-atividade']");
    expect(selAtividade?.value).toBe("agenda_politica");
    expect(d.querySelector("label[for$='-atividade']")?.textContent).toBe("Categoria");
    expect(d.querySelector("label[for$='-cat']")?.textContent).toBe("Tipo");
    await digitar(selAtividade, "fiscalizacao");
    await digitar(d.querySelector("input[type='text']"), "Vistoria");
    await clicar(botao(document.body, "Criar compromisso"));
    expect(cliente.criar.mock.calls[0]?.[0]).toMatchObject({ categoria: "reuniao", categoria_atividade: "fiscalizacao" });
  });

  it("resumo da semana conta por categoria e o filtro esconde as outras", async () => {
    await abrir(clienteFalso({ semana: vi.fn(async () => ok(semana(dois()))) }));
    const resumo = document.querySelector("ul[aria-label='Atividades da semana por categoria']");
    expect(resumo?.querySelector("[data-atividade='agenda_politica']")?.textContent).toContain("1");
    expect(resumo?.querySelector("[data-atividade='imprensa']")?.textContent).toContain("1");
    expect(document.querySelector("button[aria-label='Reunião de pauta, 09:00 às 10:00']")).not.toBeNull();
    await digitar(document.getElementById("agenda-filtro-atividade"), "imprensa");
    expect(document.querySelector("button[aria-label='Reunião de pauta, 09:00 às 10:00']")).toBeNull();
    expect(document.querySelector("button[aria-label^='Entrevista na rádio']")).not.toBeNull();
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
  });
});
