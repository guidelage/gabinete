// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import type { Resultado } from "../mesa/api";
import { botao, clicar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import {
  criarClienteNotificacoes,
  ehNotificacao,
  type ClienteDoSininho,
  type ClienteNotificacoes,
  type Notificacao,
  type PaginaNotificacoes,
} from "./api";
import { Sininho } from "./Sininho";
import { tocarAviso } from "./som";
import { contadorCurto, rotuloDoSininho, textoDaNotificacao } from "./texto";
import {
  INTERVALO_MS,
  TETO_ESPERA_MS,
  esperaAte,
  useContagemDeNotificacoes,
  type ContagemDeNotificacoes,
} from "./useContagem";

vi.mock("./som", () => ({ tocarAviso: vi.fn(() => true) }));

let tela: ReturnType<typeof montar>;
afterEach(() => {
  tela?.desmontar();
  vi.useRealTimers();
  definirVisibilidade("visible");
});

const CARD_A = "c0000000-0000-4000-8000-00000000000a";
const CARD_B = "c0000000-0000-4000-8000-00000000000b";
let seq = 0;
function notificacao(parcial: Partial<Notificacao> = {}): Notificacao {
  seq += 1;
  return {
    id: `d0000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    tipo: "comentario",
    contagem: 1,
    tarefa_id: CARD_A,
    mensagem_id: null,
    autor_id: "00000000-0000-4000-8000-000000000003",
    autor_nome: "Coordenadora Atend.",
    autor_avatar_versao: null,
    comentario_id: null,
    relogio: null,
    criada_em: "2026-12-04T10:00:00+00:00",
    atualizada_em: "2026-12-04T10:05:00+00:00",
    lida: false,
    tarefa_titulo: "Responder o ofício",
    ...parcial,
  };
}

function clienteNotif(sobrescrever: Partial<Record<keyof ClienteNotificacoes, unknown>> = {}) {
  const base = {
    contagem: vi.fn(async (): Promise<Resultado<{ nao_lidas: number }>> => ok({ nao_lidas: 0 })),
    listar: vi.fn(
      async (_o: { estado: string; cursor?: string | null; limite?: number }): Promise<Resultado<PaginaNotificacoes>> =>
        ok({ itens: [], proximo_cursor: null }),
    ),
    marcarLida: vi.fn(async (_id: string): Promise<Resultado<null>> => ok(null)),
    marcarTodasComoLidas: vi.fn(async (): Promise<Resultado<{ marcadas: number }>> => ok({ marcadas: 0 })),
  };
  return Object.assign(
    base,
    Object.fromEntries(Object.entries(sobrescrever).map(([k, f]) => [k, vi.fn(f as (...a: unknown[]) => unknown)])),
  ) as typeof base & ClienteDoSininho;
}

/** `document.visibilityState` que o teste controla (o happy-dom não tem aba de verdade). */
function definirVisibilidade(estado: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => estado });
}
async function mudarVisibilidade(estado: "visible" | "hidden"): Promise<void> {
  definirVisibilidade(estado);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await esperar();
}
async function avancar(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("cliente: formato e erros", () => {
  function buscarFalso(status: number, corpo: unknown, pedidos: { url: string; metodo: string }[] = []): typeof fetch {
    return (async (url: string | URL | Request, init?: RequestInit) => {
      pedidos.push({ url: String(url), metodo: init?.method ?? "GET" });
      return new Response(corpo === null ? null : JSON.stringify(corpo), { status });
    }) as typeof fetch;
  }

  it("monta as URLs e os métodos de cada chamada", async () => {
    const pedidos: { url: string; metodo: string }[] = [];
    const c = criarClienteNotificacoes(buscarFalso(200, { nao_lidas: 3 }, pedidos));
    expect(await c.contagem()).toEqual({ ok: true, dados: { nao_lidas: 3 } });
    await c.listar({ estado: "todas", cursor: "abc", limite: 5 });
    await c.marcarTodasComoLidas();
    expect(pedidos.map((p) => `${p.metodo} ${p.url}`)).toEqual([
      "GET /mesa/notificacoes/contagem",
      "GET /mesa/notificacoes?estado=todas&limite=5&cursor=abc",
      "POST /mesa/notificacoes/lidas",
    ]);
  });

  it("marcar como lida aceita o 204 sem corpo e escapa o id na URL", async () => {
    const pedidos: { url: string; metodo: string }[] = [];
    const c = criarClienteNotificacoes(buscarFalso(204, null, pedidos));
    expect(await c.marcarLida("a/b c")).toEqual({ ok: true, dados: null });
    expect(pedidos[0]).toEqual({ url: "/mesa/notificacoes/a%2Fb%20c/lida", metodo: "POST" });
  });

  it("recusa resposta fora do formato e mantém o código fixo do servidor", async () => {
    const torta = criarClienteNotificacoes(buscarFalso(200, { itens: [{ id: "x" }], proximo_cursor: null }));
    expect(await torta.listar({ estado: "nao_lidas" })).toMatchObject({ ok: false, codigo: "resposta_invalida" });
    const negativa = criarClienteNotificacoes(buscarFalso(200, { nao_lidas: -1 }));
    expect(await negativa.contagem()).toMatchObject({ ok: false, codigo: "resposta_invalida" });
    const sessao = criarClienteNotificacoes(buscarFalso(401, { detail: "não autenticado" }));
    expect(await sessao.contagem()).toMatchObject({ ok: false, status: 401, codigo: "http_401" });
  });

  it("a validação da notificação confere tipo, contagem e os campos de quem fez", () => {
    expect(ehNotificacao(notificacao())).toBe(true);
    expect(ehNotificacao({ ...notificacao(), tipo: "outro" })).toBe(false);
    expect(ehNotificacao({ ...notificacao(), contagem: 0 })).toBe(false);
    expect(ehNotificacao({ ...notificacao(), autor_nome: 7 })).toBe(false);
    expect(ehNotificacao({ ...notificacao(), autor_id: null, autor_nome: null })).toBe(true);
  });

  it("o alerta de SLA tem relógio e nenhum outro tipo tem: a resposta que quebra isso é recusada", () => {
    const sla = { ...notificacao(), tipo: "sla_estourado", autor_id: null, autor_nome: null, relogio: "conclusao" };
    expect(ehNotificacao(sla)).toBe(true);
    expect(ehNotificacao({ ...sla, tipo: "sla_atencao", relogio: "primeira_acao" })).toBe(true);
    expect(ehNotificacao({ ...sla, relogio: null })).toBe(false); // SLA sem relógio
    expect(ehNotificacao({ ...sla, relogio: "outro" })).toBe(false);
    expect(ehNotificacao({ ...sla, tipo: "comentario" })).toBe(false); // relógio num tipo que não é de SLA
    expect(ehNotificacao({ ...notificacao(), relogio: undefined })).toBe(false);
  });
});

describe("textos", () => {
  it("dizem quem fez e quantas vezes, sem o conteúdo do comentário", () => {
    expect(textoDaNotificacao({ tipo: "atribuicao", contagem: 1, autor_nome: "Ana" })).toBe("Ana atribuiu um card a você");
    expect(textoDaNotificacao({ tipo: "mencao", contagem: 1, autor_nome: "Ana" })).toBe("Ana mencionou você em um comentário");
    expect(textoDaNotificacao({ tipo: "comentario", contagem: 1, autor_nome: "Ana" })).toBe("Ana comentou");
    expect(textoDaNotificacao({ tipo: "comentario", contagem: 4, autor_nome: "Ana" })).toBe("4 novos comentários (o último de Ana)");
    expect(textoDaNotificacao({ tipo: "status", contagem: 1, autor_nome: "Ana" })).toBe("Ana mudou o status");
    expect(textoDaNotificacao({ tipo: "status", contagem: 2, autor_nome: null })).toBe(
      "2 mudanças de status (a última de Alguém da equipe)",
    );
  });

  it("o alerta de SLA diz qual prazo e em que ponto está, sem autor e sem o título do card", () => {
    const base = { contagem: 1, autor_nome: null } as const;
    expect(textoDaNotificacao({ ...base, tipo: "sla_atencao", relogio: "conclusao" })).toBe("Prazo de conclusão em atenção");
    expect(textoDaNotificacao({ ...base, tipo: "sla_estourado", relogio: "conclusao" })).toBe("Prazo de conclusão estourado");
    expect(textoDaNotificacao({ ...base, tipo: "sla_atencao", relogio: "primeira_acao" })).toBe("Prazo da primeira ação em atenção");
    expect(textoDaNotificacao({ ...base, tipo: "sla_estourado", relogio: "primeira_acao" })).toBe("Prazo da primeira ação estourado");
  });

  it("o contador não estoura o selo e o botão leva a contagem no nome", () => {
    expect(contadorCurto(9)).toBe("9");
    expect(contadorCurto(99)).toBe("99");
    expect(contadorCurto(100)).toBe("99+");
    expect(rotuloDoSininho(null)).toBe("Notificações");
    expect(rotuloDoSininho(0)).toBe("Notificações");
    expect(rotuloDoSininho(1)).toBe("Notificações, 1 não lida");
    expect(rotuloDoSininho(7)).toBe("Notificações, 7 não lidas");
  });
});

describe("consulta automática da contagem (timers falsos)", () => {
  let ultimo: ContagemDeNotificacoes;
  function Sonda({ cliente, aleatorio }: { cliente: Pick<ClienteNotificacoes, "contagem">; aleatorio?: () => number }) {
    ultimo = useContagemDeNotificacoes(cliente, aleatorio);
    return <p data-n>{ultimo.naoLidas ?? "-"}</p>;
  }
  const MEIO = () => 0.5; // sorteio no meio: nenhuma variação, a espera é exatamente 60 s

  beforeEach(() => vi.useFakeTimers());

  async function montarSonda(cliente: Pick<ClienteNotificacoes, "contagem">) {
    tela = montar();
    await tela.render(<Sonda cliente={cliente} aleatorio={MEIO} />);
  }

  it("a variação fica entre 54 s e 66 s e a espera dobra a cada falha, até 5 minutos", () => {
    expect(esperaAte(0, () => 0.5)).toBe(INTERVALO_MS);
    expect(esperaAte(0, () => 0)).toBe(54_000);
    expect(esperaAte(0, () => 1)).toBe(66_000);
    expect(esperaAte(1, () => 0.5)).toBe(120_000);
    expect(esperaAte(2, () => 0.5)).toBe(240_000);
    expect(esperaAte(3, () => 0.5)).toBe(TETO_ESPERA_MS);
    expect(esperaAte(9, () => 1)).toBe(Math.round(TETO_ESPERA_MS * 1.1));
  });

  it("consulta ao abrir e depois a cada 60 s, uma de cada vez", async () => {
    const cliente = clienteNotif({ contagem: async () => ok({ nao_lidas: 4 }) });
    await montarSonda(cliente);
    expect(cliente.contagem).toHaveBeenCalledTimes(1);
    expect(ultimo.naoLidas).toBe(4);
    await avancar(59_999);
    expect(cliente.contagem).toHaveBeenCalledTimes(1);
    await avancar(1);
    expect(cliente.contagem).toHaveBeenCalledTimes(2);
    await avancar(60_000 * 3);
    expect(cliente.contagem).toHaveBeenCalledTimes(5);
  });

  it("enquanto uma consulta não responde, não dispara outra por cima", async () => {
    const cliente = clienteNotif({ contagem: () => new Promise(() => undefined) });
    await montarSonda(cliente);
    await avancar(10 * 60_000);
    expect(cliente.contagem).toHaveBeenCalledTimes(1);
  });

  it("com a aba escondida não consulta; ao voltar, consulta na hora e retoma o ritmo", async () => {
    const cliente = clienteNotif();
    await montarSonda(cliente);
    await mudarVisibilidade("hidden");
    await avancar(5 * 60_000);
    expect(cliente.contagem).toHaveBeenCalledTimes(1);
    await mudarVisibilidade("visible");
    expect(cliente.contagem).toHaveBeenCalledTimes(2);
    await avancar(60_000);
    expect(cliente.contagem).toHaveBeenCalledTimes(3);
  });

  it("uma resposta que chega com a aba escondida não agenda a próxima", async () => {
    let responder: (r: Resultado<{ nao_lidas: number }>) => void = () => undefined;
    const cliente = clienteNotif({ contagem: () => new Promise((r) => (responder = r)) });
    await montarSonda(cliente);
    await mudarVisibilidade("hidden");
    await act(async () => responder(ok({ nao_lidas: 2 })));
    await avancar(5 * 60_000);
    expect(cliente.contagem).toHaveBeenCalledTimes(1);
    expect(ultimo.naoLidas).toBe(2);
  });

  it("falha dobra a espera (2, 4 e 5 min) e o primeiro sucesso volta aos 60 s", async () => {
    const respostas: Resultado<{ nao_lidas: number }>[] = [falha(500, "http_500"), falha(500, "http_500"), falha(0, "sem_conexao")];
    const cliente = clienteNotif({ contagem: async () => respostas.shift() ?? ok({ nao_lidas: 1 }) });
    await montarSonda(cliente);
    expect(cliente.contagem).toHaveBeenCalledTimes(1);
    await avancar(119_999);
    expect(cliente.contagem).toHaveBeenCalledTimes(1);
    await avancar(1); // 2 min depois da 1ª falha
    expect(cliente.contagem).toHaveBeenCalledTimes(2);
    await avancar(239_999);
    expect(cliente.contagem).toHaveBeenCalledTimes(2);
    await avancar(1); // 4 min depois da 2ª
    expect(cliente.contagem).toHaveBeenCalledTimes(3);
    await avancar(299_999);
    expect(cliente.contagem).toHaveBeenCalledTimes(3);
    await avancar(1); // teto de 5 min depois da 3ª; esta dá certo
    expect(cliente.contagem).toHaveBeenCalledTimes(4);
    expect(ultimo.naoLidas).toBe(1);
    await avancar(60_000); // voltou ao ritmo normal
    expect(cliente.contagem).toHaveBeenCalledTimes(5);
  });

  it("sessão encerrada (401): para de vez, sem aviso e sem insistir", async () => {
    const cliente = clienteNotif({ contagem: async () => falha(401, "http_401") });
    await montarSonda(cliente);
    expect(ultimo.parado).toBe(true);
    await avancar(30 * 60_000);
    expect(cliente.contagem).toHaveBeenCalledTimes(1);
    await mudarVisibilidade("hidden");
    await mudarVisibilidade("visible"); // nem ao voltar para a aba
    expect(cliente.contagem).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[role='alert']")).toBeNull();
    expect(document.body.textContent).not.toMatch(/sess/i);
  });

  it("ao desmontar, para tudo (timer e escuta da aba)", async () => {
    const cliente = clienteNotif();
    await montarSonda(cliente);
    tela.desmontar();
    await avancar(10 * 60_000);
    await mudarVisibilidade("hidden");
    await mudarVisibilidade("visible");
    expect(cliente.contagem).toHaveBeenCalledTimes(1);
    tela = montar(); // o afterEach desmonta um painel válido
  });

  it("`ajustar` muda o número já, nunca abaixo de zero, e a próxima resposta do servidor é a que vale", async () => {
    const respostas = [3, 7];
    const cliente = clienteNotif({ contagem: async () => ok({ nao_lidas: respostas.shift() ?? 0 }) });
    await montarSonda(cliente);
    act(() => ultimo.ajustar(-1));
    expect(ultimo.naoLidas).toBe(2);
    act(() => ultimo.ajustar(-9));
    expect(ultimo.naoLidas).toBe(0);
    await avancar(60_000);
    expect(ultimo.naoLidas).toBe(7);
  });

  it("`atualizar` consulta já e recomeça a espera dali", async () => {
    const cliente = clienteNotif();
    await montarSonda(cliente);
    await avancar(40_000);
    await act(async () => ultimo.atualizar());
    expect(cliente.contagem).toHaveBeenCalledTimes(2);
    await avancar(59_999);
    expect(cliente.contagem).toHaveBeenCalledTimes(2);
    await avancar(1);
    expect(cliente.contagem).toHaveBeenCalledTimes(3);
  });
});

describe("Sininho", () => {
  const sino = () => document.querySelector<HTMLButtonElement>("button[aria-controls]")!;
  const itensDaLista = () => [...document.querySelectorAll("[role='tabpanel'] a")];

  async function abrir(cliente: ClienteDoSininho) {
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <Sininho cliente={cliente} />
      </ProvedorAvisos>,
    );
    await clicar(sino());
  }

  it("mostra o contador (99+ a partir de 100) e leva a contagem no nome do botão", async () => {
    tela = montar();
    await tela.render(<Sininho cliente={clienteNotif({ contagem: async () => ok({ nao_lidas: 120 }) })} />);
    expect(sino().getAttribute("aria-label")).toBe("Notificações, 120 não lidas");
    expect(sino().querySelector("[data-contador]")?.textContent).toBe("99+");
    expect(sino().querySelector("[data-contador]")?.className).toContain("tabular-nums");
  });

  it("sem não lidas não mostra selo, e antes da primeira resposta também não", async () => {
    tela = montar();
    await tela.render(<Sininho cliente={clienteNotif()} />);
    expect(sino().querySelector("[data-contador]")).toBeNull();
    expect(sino().getAttribute("aria-label")).toBe("Notificações");
  });

  it("abre com aria-expanded, lista só o que a API devolve e cada item é o link do card", async () => {
    const a = notificacao({ tipo: "mencao", tarefa_id: CARD_A });
    const b = notificacao({ tipo: "comentario", contagem: 3, tarefa_id: CARD_B, tarefa_titulo: "Outro card", lida: true });
    const cliente = clienteNotif({ contagem: async () => ok({ nao_lidas: 1 }), listar: async () => ok({ itens: [a, b], proximo_cursor: null }) });
    await abrir(cliente);
    expect(sino().getAttribute("aria-expanded")).toBe("true");
    expect(cliente.listar).toHaveBeenCalledWith({ estado: "nao_lidas", limite: 20 });
    const links = itensDaLista();
    expect(links.map((l) => l.getAttribute("href"))).toEqual([`#/mesa/card/${CARD_A}`, `#/mesa/card/${CARD_B}`]);
    expect(links[0]?.textContent).toContain("Coordenadora Atend. mencionou você em um comentário");
    expect(links[0]?.textContent).toContain("Responder o ofício");
    expect(links[0]?.textContent).toContain("Não lida.");
    expect(links[1]?.textContent).toContain("3 novos comentários (o último de Coordenadora Atend.)");
    expect(links[1]?.textContent).not.toContain("Não lida.");
    expect(links[1]?.querySelector("time")?.getAttribute("datetime")).toBe("2026-12-04T10:05:00+00:00");
  });

  it("o alerta de SLA aparece com texto, ícone de cor do selo (sem foto) e abre o card", async () => {
    const sem_autor = { autor_id: null, autor_nome: null, autor_avatar_versao: null };
    const atencao = notificacao({ ...sem_autor, tipo: "sla_atencao", relogio: "primeira_acao", tarefa_id: CARD_A });
    const estourado = notificacao({ ...sem_autor, tipo: "sla_estourado", relogio: "conclusao", tarefa_id: CARD_B });
    const cliente = clienteNotif({
      contagem: async () => ok({ nao_lidas: 2 }),
      listar: async () => ok({ itens: [estourado, atencao], proximo_cursor: null }),
    });
    await abrir(cliente);
    const links = itensDaLista();
    expect(links.map((l) => l.getAttribute("href"))).toEqual([`#/mesa/card/${CARD_B}`, `#/mesa/card/${CARD_A}`]);
    expect(links[0]?.textContent).toContain("Prazo de conclusão estourado");
    expect(links[1]?.textContent).toContain("Prazo da primeira ação em atenção");
    expect(links[0]?.textContent).toContain("Responder o ofício"); // o título vem do card, ao vivo
    // O ícone é decorativo (o texto diz tudo) e leva as cores do selo; nada de foto de ninguém.
    const iconeEstourado = links[0]?.querySelector("span[aria-hidden='true']");
    const iconeAtencao = links[1]?.querySelector("span[aria-hidden='true']");
    expect(iconeEstourado?.className).toContain("text-perigo");
    expect(iconeAtencao?.className).toContain("bg-destaque");
    expect(links[0]?.querySelector("img")).toBeNull();
    expect(links[0]?.querySelector("[style]")).toBeNull(); // CSP estrita: nenhum style= inline
  });

  it("clicar numa não lida marca como lida, desconta do contador e fecha o painel", async () => {
    const a = notificacao();
    const cliente = clienteNotif({ contagem: async () => ok({ nao_lidas: 2 }), listar: async () => ok({ itens: [a], proximo_cursor: null }) });
    await abrir(cliente);
    const antes = sino().querySelector("[data-contador]")?.textContent;
    expect(antes).toBe("2");
    await clicar(itensDaLista()[0]);
    expect(cliente.marcarLida).toHaveBeenCalledWith(a.id);
    expect(sino().getAttribute("aria-expanded")).toBe("false");
    expect(sino().querySelector("[data-contador]")?.textContent).toBe("1");
  });

  it("abrir, trocar de aba, fechar e reabrir o painel nunca marca nada como lida; só o clique no item marca", async () => {
    const a = notificacao();
    const cliente = clienteNotif({ contagem: async () => ok({ nao_lidas: 1 }), listar: async () => ok({ itens: [a], proximo_cursor: null }) });
    await abrir(cliente);
    expect(cliente.marcarLida).not.toHaveBeenCalled();
    expect(cliente.marcarTodasComoLidas).not.toHaveBeenCalled();
    await clicar(document.querySelectorAll<HTMLButtonElement>("[role='tab']")[1]!); // Todas
    await clicar(document.querySelectorAll<HTMLButtonElement>("[role='tab']")[0]!); // Não lidas
    await clicar(sino()); // fecha
    await clicar(sino()); // reabre
    expect(sino().getAttribute("aria-expanded")).toBe("true");
    expect(itensDaLista()).toHaveLength(1);
    expect(cliente.marcarLida).not.toHaveBeenCalled();
    expect(cliente.marcarTodasComoLidas).not.toHaveBeenCalled();
    expect(sino().querySelector("[data-contador]")?.textContent).toBe("1");
  });

  it("clicar numa já lida não chama a API", async () => {
    const a = notificacao({ lida: true });
    const cliente = clienteNotif({ listar: async () => ok({ itens: [a], proximo_cursor: null }) });
    await abrir(cliente);
    await clicar(itensDaLista()[0]);
    expect(cliente.marcarLida).not.toHaveBeenCalled();
  });

  it("se o servidor recusar marcar como lida, a contagem volta ao que ele diz", async () => {
    const a = notificacao();
    const respostas = [2, 2];
    const cliente = clienteNotif({
      contagem: async () => ok({ nao_lidas: respostas.shift() ?? 2 }),
      listar: async () => ok({ itens: [a], proximo_cursor: null }),
      marcarLida: async () => falha(500, "http_500"),
    });
    await abrir(cliente);
    await clicar(itensDaLista()[0]);
    await esperar();
    expect(sino().querySelector("[data-contador]")?.textContent).toBe("2");
  });

  it("abas: setas, Home e End movem e a lista é pedida de novo com o filtro certo", async () => {
    const cliente = clienteNotif();
    await abrir(cliente);
    const abas = [...document.querySelectorAll("[role='tab']")] as HTMLButtonElement[];
    expect(abas.map((a) => a.textContent)).toEqual(["Não lidas", "Todas"]);
    expect(abas.map((a) => a.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(abas.map((a) => a.tabIndex)).toEqual([0, -1]);
    await act(async () => {
      abas[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    await esperar();
    expect(cliente.listar).toHaveBeenLastCalledWith({ estado: "todas", limite: 20 });
    expect(abas.map((a) => a.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    expect(document.activeElement).toBe(abas[1]);
    await act(async () => {
      abas[1]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    });
    await esperar();
    expect(cliente.listar).toHaveBeenLastCalledWith({ estado: "nao_lidas", limite: 20 });
    expect(document.activeElement).toBe(abas[0]);
  });

  it("estados vazios, de erro e de sessão vencida têm texto próprio", async () => {
    const vazio = clienteNotif();
    await abrir(vazio);
    expect(document.body.textContent).toContain("Nenhuma notificação não lida.");
    tela.desmontar();
    const ruim = clienteNotif({ listar: async () => falha(500, "http_500") });
    await abrir(ruim);
    expect(document.querySelector("[role='alert']")?.textContent).toBeTruthy();
    tela.desmontar();
    const vencida = clienteNotif({ listar: async () => falha(401, "http_401") });
    await abrir(vencida);
    expect(document.body.textContent).toContain("Sua sessão terminou.");
  });

  it("Carregar mais usa o cursor, não repete item e some quando acaba", async () => {
    const [a, b, c] = [notificacao(), notificacao(), notificacao()];
    const paginas: Record<string, PaginaNotificacoes> = {
      "": { itens: [a, b], proximo_cursor: "p2" },
      p2: { itens: [b, c], proximo_cursor: null },
    };
    const cliente = clienteNotif({ listar: async (o: { cursor?: string | null }) => ok(paginas[o.cursor ?? ""]) });
    await abrir(cliente);
    expect(itensDaLista()).toHaveLength(2);
    await clicar(botao(document.body, "Carregar mais"));
    expect(cliente.listar).toHaveBeenLastCalledWith({ estado: "nao_lidas", cursor: "p2", limite: 20 });
    expect(itensDaLista()).toHaveLength(3);
    expect(botao(document.body, "Carregar mais")).toBeUndefined();
  });

  it("Marcar todas como lidas chama a API, recarrega a lista e fica desligado sem não lidas", async () => {
    const respostas = [3, 3, 0]; // ao montar, ao abrir o painel e depois de marcar
    const cliente = clienteNotif({ contagem: async () => ok({ nao_lidas: respostas.shift() ?? 0 }) });
    await abrir(cliente);
    const marcar = botao(document.body, "Marcar todas como lidas");
    expect(marcar?.disabled).toBe(false);
    await clicar(marcar);
    expect(cliente.marcarTodasComoLidas).toHaveBeenCalledTimes(1);
    expect(cliente.listar).toHaveBeenCalledTimes(2); // abriu e recarregou depois de marcar
    expect(document.body.textContent).toContain("Notificações marcadas como lidas");
    expect(botao(document.body, "Marcar todas como lidas")?.disabled).toBe(true);
  });

  it("Esc fecha e devolve o foco ao botão; clicar fora também fecha", async () => {
    await abrir(clienteNotif());
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await esperar();
    expect(sino().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(sino());
    await clicar(sino());
    expect(sino().getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    await esperar();
    expect(sino().getAttribute("aria-expanded")).toBe("false");
  });

  it("a região ao vivo anuncia a contagem e nenhum texto de comentário aparece no painel", async () => {
    const a = notificacao({ tipo: "comentario" });
    const cliente = clienteNotif({ contagem: async () => ok({ nao_lidas: 2 }), listar: async () => ok({ itens: [a], proximo_cursor: null }) });
    await abrir(cliente);
    expect(document.querySelector("[role='status']")?.textContent).toBe("Notificações, 2 não lidas");
    expect(Object.keys(a)).not.toContain("texto");
    expect(document.querySelector("[role='dialog'][aria-label='Notificações']")).not.toBeNull();
  });
});


describe("Som de aviso do Sininho (preferência no banco, Web Audio)", () => {
  beforeEach(() => vi.mocked(tocarAviso).mockClear());
  const sino = () => document.querySelector<HTMLButtonElement>("button[aria-controls]")!;

  function clienteComSom(som: boolean, contagens: number[]) {
    const fila = [...contagens];
    return {
      ...clienteNotif({ contagem: async () => ok({ nao_lidas: fila.length > 1 ? (fila.shift() as number) : (fila[0] as number) }) }),
      somNotificacao: vi.fn(async () => ok({ som_notificacao: som })),
      salvarSom: vi.fn(async (ativo: boolean) => ok({ som_notificacao: ativo })),
    };
  }

  async function montarSino(cliente: ReturnType<typeof clienteComSom>) {
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <Sininho cliente={cliente} />
      </ProvedorAvisos>,
    );
    await esperar();
  }

  it("toca quando a contagem sobe com o som ligado; a primeira resposta não toca", async () => {
    const cliente = clienteComSom(true, [1, 3]);
    await montarSino(cliente);
    expect(tocarAviso).not.toHaveBeenCalled(); // 1ª resposta: sem som
    await clicar(sino()); // abrir atualiza a contagem: 1 -> 3
    await esperar();
    expect(tocarAviso).toHaveBeenCalledTimes(1);
  });

  it("com o som desligado no banco, a contagem sobe em silêncio", async () => {
    const cliente = clienteComSom(false, [1, 3]);
    await montarSino(cliente);
    await clicar(sino());
    await esperar();
    expect(tocarAviso).not.toHaveBeenCalled();
  });

  it("o botão alterna o som, grava no banco (PATCH) e volta atrás se a gravação falhar", async () => {
    const cliente = clienteComSom(true, [0]);
    await montarSino(cliente);
    await clicar(sino());
    const botaoSom = () => document.querySelector<HTMLButtonElement>("button[aria-label='Som de aviso']")!;
    expect(botaoSom().getAttribute("aria-pressed")).toBe("true");
    await clicar(botaoSom());
    expect(cliente.salvarSom).toHaveBeenCalledWith(false);
    expect(botaoSom().getAttribute("aria-pressed")).toBe("false");
    cliente.salvarSom.mockImplementationOnce(async () => falha(500, "erro_interno") as never);
    await clicar(botaoSom());
    await esperar();
    expect(botaoSom().getAttribute("aria-pressed")).toBe("false"); // a gravação falhou: voltou ao que era
  });

  it("sem cliente de som não há botão", async () => {
    tela = montar();
    await tela.render(<Sininho cliente={clienteNotif()} />);
    await clicar(sino());
    expect(document.querySelector("button[aria-label='Som de aviso']")).toBeNull();
  });
});
