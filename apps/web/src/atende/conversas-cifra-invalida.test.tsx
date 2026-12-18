// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { clicar, montar } from "../mesa/teste-apoio";
import { criarClienteConversas, ehResumo, type Contadores, type ConversaResumo } from "./api-conversas";
import { ConversasLista } from "./ConversasLista";

// PR #87: a conversa cujo contato as chaves de cifra do servidor não abrem chega com `cifra_invalida: true`, sem nome
// nem telefone. A lista inteira segue válida; a linha afetada vem com o rótulo e não abre.
let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const conversa = (id: string, extra: Partial<ConversaResumo> = {}): ConversaResumo => ({
  id,
  canal: "simulador",
  status: "aberta",
  nome: "Maria da Silva",
  telefone: "+5521987654321",
  mascarado: false,
  pessoa_id: null,
  demanda_id: null,
  responsavel_id: null,
  nao_lidas: 1,
  ultima_mensagem_em: "2026-12-18T12:00:00Z",
  ...extra,
});
const BOA = conversa("c0000000-0000-4000-8000-000000000001");
const RUIM = conversa("c0000000-0000-4000-8000-0000000000bb", { nome: null, telefone: null, cifra_invalida: true });
const CONTADORES: Contadores = { minhas: 0, fila: 2, todas: 2, nao_lidas: 2 };

describe("conversas — chave de cifra incompatível em uma linha (PR #87)", () => {
  it("o validador aceita a linha ilegível e recusa aviso que não é booleano", () => {
    expect(ehResumo(RUIM)).toBe(true);
    expect(ehResumo(BOA)).toBe(true);
    expect(ehResumo({ ...RUIM, cifra_invalida: "sim" })).toBe(false);
  });

  it("o cliente valida a lista mista inteira (sem 'resposta_invalida')", async () => {
    const f = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ itens: [BOA, RUIM], total: 2, contadores: CONTADORES }), { status: 200 }),
    );
    const r = await criarClienteConversas(f as unknown as typeof fetch).listar({ aba: "todas" });
    expect(r.ok).toBe(true);
  });

  it("a lista mostra a válida e o rótulo na ilegível, e a ilegível não abre", async () => {
    const aoSelecionar = vi.fn();
    tela = montar();
    await tela.render(
      <ConversasLista
        itens={[BOA, RUIM]}
        contadores={CONTADORES}
        aba="todas"
        aoMudarAba={vi.fn()}
        status=""
        aoMudarStatus={vi.fn()}
        aoBuscar={vi.fn()}
        buscaAplicada=""
        erro={null}
        selecionada={null}
        aoSelecionar={aoSelecionar}
        simuladorDisponivel={false}
        aoSimular={vi.fn()}
      />,
    );
    const lista = document.querySelector("ul[aria-label='Conversas']")!;
    expect(lista.textContent).toContain("Maria da Silva");
    expect(lista.querySelectorAll("[data-cifra-invalida]")).toHaveLength(1);
    const botoes = [...lista.querySelectorAll("button")] as HTMLButtonElement[];
    expect(botoes.map((b) => b.disabled)).toEqual([false, true]);
    await clicar(botoes[1]);
    expect(aoSelecionar).not.toHaveBeenCalled();
    await clicar(botoes[0]);
    expect(aoSelecionar).toHaveBeenCalledWith(BOA.id);
  });
});
