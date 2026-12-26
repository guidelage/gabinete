// @vitest-environment happy-dom
// A aba Conversas no cabeçalho do Disk30 (PR #63): "Conversas | Fila de protocolos | Canais", com o selo de não lidas.
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, esperar, montar, ok } from "../mesa/teste-apoio";
import type { ClienteAtende } from "./api";
import type { ClienteConversas } from "./api-conversas";
import { AtendeTela } from "./AtendeTela";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const lista = { itens: [], proximo_cursor: null, por_status: {}, pode_escrever: true, areas_destino: [] };
const atende = {
  listar: vi.fn(async () => ok(lista)),
  pessoas: vi.fn(async () => ok([])),
  orgaos: vi.fn(async () => ok([])),
} as unknown as ClienteAtende;
const conversas = {
  listar: vi.fn(async () => ok({ itens: [], total: 0, contadores: { minhas: 0, fila: 0, todas: 0, nao_lidas: 7 } })),
  abrir: vi.fn(async () => ({ ok: false as const, status: 404, codigo: "http_404" })),
  statusWhatsapp: vi.fn(async () => ok({ simulador_disponivel: false, ia: { audio_ia: { conectada: false } } })),
} as unknown as ClienteConversas;
const perfil = { perfilCompleto: vi.fn(async () => ok({ assinatura_mensagem: null })) } as never;

async function abrir(extra: Record<string, unknown>) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <AtendeTela cliente={atende} protocoloDoLink={null} aoFecharProtocoloDoLink={() => undefined} {...extra} />
    </ProvedorAvisos>,
  );
  await esperar();
}

const abas = () => [...document.querySelectorAll("[role=tablist][aria-label='Visão do Disk30'] [role=tab]")].map((t) => t.textContent?.replace(/\s+/g, " ").trim());

describe("Disk30: abas", () => {
  it("sem o cliente de conversas, o cabeçalho é o de antes (Fila | Canais)", async () => {
    await abrir({});
    expect(abas()).toEqual(["Fila", "Canais"]);
  });

  it("com o cliente: Conversas (badge de não lidas em tabular-nums) | Fila de protocolos | Canais", async () => {
    await abrir({ clienteConversas: conversas, clientePerfil: perfil, usuarioId: "u" });
    expect(abas()).toEqual(["Conversas7", "Fila de protocolos", "Canais"]);
    const aba = [...document.querySelectorAll("[role=tab]")].find((t) => t.textContent?.includes("Conversas"));
    expect(aba?.innerHTML).toContain("tabular-nums");
  });

  it("a aba Conversas mostra as três colunas; o link de uma conversa abre direto nela", async () => {
    await abrir({ clienteConversas: conversas, clientePerfil: perfil, usuarioId: "u", conversaDoLink: "c0000000-0000-4000-8000-000000000001" });
    expect(document.querySelector("section[aria-label='Lista de conversas']")).not.toBeNull();
    await clicar([...document.querySelectorAll("[role=tab]")].find((t) => t.textContent?.includes("Fila de protocolos")));
    expect(document.querySelector("section[aria-label='Lista de conversas']")).toBeNull();
  });
});
