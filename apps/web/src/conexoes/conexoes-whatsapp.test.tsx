// @vitest-environment happy-dom
// Conexões do Disk30 Conversas (PR #63): o cartão "WhatsApp (Disk30)" nos modos Oficial, Gateway QR e Simulador, o
// QR Code como endereço da API (zero blob:) e o cartão "IA & Áudio" (modo local e BYOK).
import { afterEach, describe, expect, it, vi } from "vitest";

import { clienteFalso } from "../agenda/teste-apoio";
import type { ClienteConversas, StatusWhatsapp } from "../atende/api-conversas";
import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, esperar, montar, ok } from "../mesa/teste-apoio";
import { ConexoesTela } from "./ConexoesTela";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const BASE: StatusWhatsapp = {
  modo: "gateway_qr",
  rotulo: "Gateway QR",
  conectado: false,
  detalhe: "Sessão do gateway aguardando o QR Code.",
  simulador_disponivel: false,
  pode_conectar_qr: true,
  pode_gerenciar: true,
  webhook_caminho: "/integracoes/whatsapp/gateway-webhook",
  variaveis_por_modo: {
    oficial: ["GABINETE_WHATSAPP_APP_SECRET", "GABINETE_WHATSAPP_VERIFY_TOKEN"],
    gateway_qr: ["GABINETE_WHATSAPP_GATEWAY_URL", "GABINETE_WHATSAPP_GATEWAY_TOKEN"],
  },
  ia: { leitura: { modo: "local", rotulo: "MODO LOCAL" }, transcricao: { conectada: false, fonte: null }, audio_ia: { conectada: false } },
};

function conversas(status: Partial<StatusWhatsapp> | "negado", extra: Record<string, unknown> = {}) {
  return {
    statusWhatsapp: vi.fn(async () => (status === "negado" ? { ok: false as const, status: 404, codigo: "http_404" } : ok({ ...BASE, ...status }))),
    desconectarWhatsapp: vi.fn(async () => ok(null)),
    ...extra,
  } as unknown as ClienteConversas & { desconectarWhatsapp: ReturnType<typeof vi.fn> };
}

async function abrir(c: ClienteConversas) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <ConexoesTela
        cliente={clienteFalso({ googleStatus: vi.fn(async () => ok({ disponivel: false, conectado: false, email_google: null, conectado_em: null })) })}
        clienteConversas={c}
      />
    </ProvedorAvisos>,
  );
  await esperar();
}

const cartao = (titulo: string) => [...document.querySelectorAll("li")].find((l) => l.querySelector("h3")?.textContent === titulo);

describe("Conexões: WhatsApp (Disk30) e IA & Áudio", () => {
  it("gateway QR desconectado: mostra o modo, 'Aguardando QR' e o botão Conectar via QR Code", async () => {
    await abrir(conversas({}));
    const c = cartao("WhatsApp (Disk30)")!;
    expect(c.textContent).toContain("Gateway QR (estilo ZapFlow)");
    expect(c.textContent).toContain("Aguardando QR");
    expect(botao(c, "Conectar via QR Code")).toBeDefined();
    expect(c.textContent).toContain("GABINETE_WHATSAPP_GATEWAY_URL");
    expect(c.textContent).not.toMatch(/segredo-|token-de/);
  });

  it("o QR Code abre num Dialog e é um <img> do endpoint autenticado (nunca blob: nem data:)", async () => {
    await abrir(conversas({}));
    await clicar(botao(cartao("WhatsApp (Disk30)")!, "Conectar via QR Code"));
    const img = document.querySelector("dialog[open] img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("/integracoes/whatsapp/qr?t=1");
    expect(document.body.innerHTML).not.toMatch(/blob:|data:image/);
    await clicar(botao(document.querySelector("dialog[open]")!, "Atualizar QR"));
    expect((document.querySelector("dialog[open] img") as HTMLImageElement).getAttribute("src")).toBe("/integracoes/whatsapp/qr?t=2");
    img.dispatchEvent(new Event("error"));
  });

  it("conectado: Desconectar só depois de confirmar; sem o botão de QR", async () => {
    const c = conversas({ conectado: true, detalhe: "Sessão conectada." });
    await abrir(c);
    const card = cartao("WhatsApp (Disk30)")!;
    expect(card.textContent).toContain("Conectado");
    expect(botao(card, "Conectar via QR Code")).toBeUndefined();
    await clicar(botao(card, "Desconectar"));
    expect(c.desconectarWhatsapp).not.toHaveBeenCalled();
    await clicar(botao(card, "Sim, desconectar"));
    expect(c.desconectarWhatsapp).toHaveBeenCalledTimes(1);
  });

  it("quem não gerencia (coordenação) não vê QR nem variáveis", async () => {
    await abrir(conversas({ pode_conectar_qr: false, pode_gerenciar: false }));
    const card = cartao("WhatsApp (Disk30)")!;
    expect(botao(card, "Conectar via QR Code")).toBeUndefined();
    expect(card.textContent).not.toContain("GABINETE_WHATSAPP");
  });

  it("modo Oficial e modo Simulador local aparecem com o rótulo certo", async () => {
    await abrir(conversas({ modo: "oficial", conectado: true, pode_conectar_qr: false }));
    expect(cartao("WhatsApp (Disk30)")!.textContent).toContain("WhatsApp Oficial");
    tela?.desmontar();
    document.body.innerHTML = "";
    await abrir(conversas({ modo: "simulador", conectado: null, pode_conectar_qr: false, simulador_disponivel: true }));
    expect(cartao("WhatsApp (Disk30)")!.textContent).toContain("Simulador local");
  });

  it("IA & Áudio: Modo Local (custo zero) sem chaves; BYOK e provedores quando conectados", async () => {
    await abrir(conversas({}));
    let ia = cartao("IA & Áudio")!;
    expect(ia.textContent).toContain("Modo Local (custo zero)");
    expect(ia.textContent).toContain("Manual (sem provedor)");
    expect(ia.textContent).toContain("Não configurado");
    expect(ia.textContent).toContain("nunca responde ao cidadão sozinha");
    tela?.desmontar();
    document.body.innerHTML = "";
    await abrir(
      conversas({
        ia: { leitura: { modo: "byok", rotulo: "BYOK" }, transcricao: { conectada: true, fonte: "whisper_local" }, audio_ia: { conectada: true } },
      }),
    );
    ia = cartao("IA & Áudio")!;
    expect(ia.textContent).toContain("BYOK conectado");
    expect(ia.textContent).toContain("Whisper Local (open-source no servidor)");
    expect(ia.textContent).toContain("Conectado");
  });

  it("quem não é do Disk30 (404) não vê os cartões, e o resto das Conexões segue igual", async () => {
    await abrir(conversas("negado"));
    expect(cartao("WhatsApp (Disk30)")).toBeUndefined();
    expect(cartao("IA & Áudio")).toBeUndefined();
    expect(document.body.textContent).toContain("Google Calendar & Meet");
  });
});
