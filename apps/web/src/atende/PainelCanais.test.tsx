// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { clicar, esperar, montar, ok } from "../mesa/teste-apoio";
import { hashDoProtocolo } from "../rota";
import type { ClienteAtende, PainelCanaisDados } from "./api";
import { PainelCanais } from "./PainelCanais";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const DEMANDA_ID = "00000000-0000-4000-8000-00000000a001";

const PAINEL: PainelCanaisDados = {
  ambiente_dev: true,
  canais: [
    { canal: "formulario", ativo: true, aguardando: 3, em_andamento: 2, concluidas_hoje: 1, ultima_entrada_em: new Date(Date.now() - 5 * 60_000).toISOString() },
    { canal: "email", ativo: false, aguardando: 0, em_andamento: 0, concluidas_hoje: 0, ultima_entrada_em: null },
    { canal: "whatsapp_business", ativo: false, aguardando: 0, em_andamento: 0, concluidas_hoje: 0, ultima_entrada_em: null },
  ],
  ultimas: [{ demanda_id: DEMANDA_ID, protocolo: "2026-000123", canal: "formulario", recebida_em: new Date(Date.now() - 5 * 60_000).toISOString() }],
};

function cliente(painel: PainelCanaisDados = PAINEL, extra: Partial<Record<"simularEntrada", unknown>> = {}) {
  return {
    canais: vi.fn(async () => ok(painel)),
    simularEntrada: vi.fn(async () => ok({ demanda_id: DEMANDA_ID, protocolo: "2026-000124", card_id: "c" })),
    ...extra,
  } as unknown as ClienteAtende & { canais: ReturnType<typeof vi.fn>; simularEntrada: ReturnType<typeof vi.fn> };
}

const cartao = (canal: string) => document.querySelector(`li[data-canal="${canal}"]`) as HTMLElement;

describe("PainelCanais", () => {
  it("mostra os 3 cartões na ordem, com selo Ativo / Aguardando configuração e contadores", async () => {
    tela = montar();
    await tela.render(<PainelCanais cliente={cliente()} />);
    const ordem = [...document.querySelectorAll("li[data-canal]")].map((l) => l.getAttribute("data-canal"));
    expect(ordem).toEqual(["formulario", "email", "whatsapp_business"]);
    expect(cartao("formulario").textContent).toContain("Formulário Web");
    expect(cartao("email").textContent).toContain("E-mail");
    expect(cartao("whatsapp_business").textContent).toContain("WhatsApp Oficial");
    expect(cartao("formulario").textContent).toContain("Ativo");
    expect(cartao("formulario").textContent).not.toContain("Aguardando configuração");
    expect(cartao("email").textContent).toContain("Aguardando configuração");
    expect(cartao("whatsapp_business").textContent).toContain("Aguardando configuração");

    const dds = [...cartao("formulario").querySelectorAll("dd")].map((d) => d.textContent);
    expect(dds).toEqual(["3", "2", "1"]);
    const dts = [...cartao("formulario").querySelectorAll("dt")].map((d) => d.textContent);
    expect(dts).toEqual(["Aguardando", "Em andamento", "Concluídas hoje"]);
  });

  it("última entrada em data relativa e protocolo clicável das últimas entradas", async () => {
    tela = montar();
    await tela.render(<PainelCanais cliente={cliente()} />);
    expect(cartao("formulario").textContent).toContain("há 5 min");
    expect(cartao("email").textContent).toContain("nenhuma ainda");
    const link = cartao("formulario").querySelector("a");
    expect(link?.textContent).toBe("2026-000123");
    expect(link?.getAttribute("href")).toBe(hashDoProtocolo(DEMANDA_ID));
    expect(cartao("email").textContent).toContain("Nenhuma entrada automática neste canal");
  });

  it("o botão Testar entrada só aparece em ambiente de desenvolvimento", async () => {
    tela = montar();
    await tela.render(<PainelCanais cliente={cliente()} />);
    expect(document.querySelectorAll('button[aria-label^="Testar entrada"]')).toHaveLength(3);
    tela.desmontar();

    tela = montar();
    await tela.render(<PainelCanais cliente={cliente({ ...PAINEL, ambiente_dev: false })} />);
    expect(document.querySelectorAll('button[aria-label^="Testar entrada"]')).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Testar entrada");
  });

  it("simular chama o endpoint do canal, recarrega os canais e avisa a fila", async () => {
    const c = cliente();
    const aoSimular = vi.fn();
    tela = montar();
    await tela.render(<PainelCanais cliente={c} aoSimular={aoSimular} />);
    expect(c.canais).toHaveBeenCalledTimes(1);
    await clicar(document.querySelector('button[aria-label="Testar entrada E-mail"]'));
    expect(c.simularEntrada).toHaveBeenCalledWith("email");
    expect(c.canais).toHaveBeenCalledTimes(2);
    expect(aoSimular).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("protocolo 2026-000124");
  });

  it.each([
    [404, "ambiente de desenvolvimento"],
    [403, "permissão"],
    [429, "Aguarde"],
    [503, "indisponível"],
  ])("simulação com %i mostra mensagem curta, sem recarregar", async (status, trecho) => {
    const c = cliente(PAINEL, { simularEntrada: vi.fn(async () => ({ ok: false, status, codigo: `http_${status}` })) });
    const aoSimular = vi.fn();
    tela = montar();
    await tela.render(<PainelCanais cliente={c} aoSimular={aoSimular} />);
    await clicar(document.querySelector('button[aria-label="Testar entrada Formulário Web"]'));
    const alerta = document.querySelector('[role="alert"]');
    expect(alerta?.textContent).toContain(trecho);
    expect(c.canais).toHaveBeenCalledTimes(1);
    expect(aoSimular).not.toHaveBeenCalled();
  });

  it("erro ao carregar mostra aviso e permite tentar de novo; estado de carregamento anuncia", async () => {
    const canais = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503, codigo: "http_503" })
      .mockResolvedValue(ok(PAINEL));
    tela = montar();
    await tela.render(<PainelCanais cliente={{ canais } as never} />);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("indisponível");
    await clicar([...document.querySelectorAll("button")].find((b) => b.textContent === "Tentar de novo"));
    await esperar();
    expect(document.querySelectorAll("li[data-canal]")).toHaveLength(3);

    tela.desmontar();
    tela = montar();
    await tela.render(<PainelCanais cliente={{ canais: vi.fn(() => new Promise(() => {})) } as never} />);
    expect(document.querySelector('[role="status"][aria-busy="true"]')).not.toBeNull();
  });
});
