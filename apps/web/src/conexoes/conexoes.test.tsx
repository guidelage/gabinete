// @vitest-environment happy-dom
// Conexões (PR #62): o cartão do Google Calendar & Meet nos três estados (modo local, não conectado, conectado) e os
// próximos conectores como "Planejado", sem botão.
import { afterEach, describe, expect, it, vi } from "vitest";

import { clienteFalso } from "../agenda/teste-apoio";
import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, esperar, montar, ok } from "../mesa/teste-apoio";
import { ConexoesTela } from "./ConexoesTela";
import type { ClienteAgenda } from "../agenda/api";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

async function abrir(cliente: ClienteAgenda) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <ConexoesTela cliente={cliente} />
    </ProvedorAvisos>,
  );
  await esperar();
}

describe("ConexoesTela", () => {
  it("sem credenciais: 'Modo local', sem botão de conectar, e os outros conectores como Planejado", async () => {
    await abrir(clienteFalso({ googleStatus: vi.fn(async () => ok({ disponivel: false, conectado: false, email_google: null, conectado_em: null })) }));
    expect(document.body.textContent).toContain("Google Calendar & Meet");
    expect(document.body.textContent).toContain("Modo local");
    expect([...document.querySelectorAll("a")].some((a) => a.textContent === "Conectar Google Calendar")).toBe(false);
    expect(document.body.textContent?.match(/Planejado/g)).toHaveLength(2);
  });

  it("disponível e não conectado: o botão é um link de navegação para a autorização", async () => {
    await abrir(clienteFalso({ googleStatus: vi.fn(async () => ok({ disponivel: true, conectado: false, email_google: null, conectado_em: null })) }));
    const link = [...document.querySelectorAll("a")].find((a) => a.textContent === "Conectar Google Calendar");
    expect(link?.getAttribute("href")).toBe("/integracoes/google/autorizar");
  });

  it("conectado: mostra a conta e desconecta só depois de confirmar", async () => {
    const cliente = clienteFalso({
      googleStatus: vi.fn(async () => ok({ disponivel: true, conectado: true, email_google: "ana@gmail.example", conectado_em: "2026-12-10T10:00:00+00:00" })),
    });
    await abrir(cliente);
    expect(document.body.textContent).toContain("ana@gmail.example");
    expect(document.body.textContent).toContain("10/12/2026");
    await clicar(botao(document.body, "Desconectar"));
    expect(cliente.googleDesconectar).not.toHaveBeenCalled();
    await clicar(botao(document.body, "Sim, desconectar"));
    expect(cliente.googleDesconectar).toHaveBeenCalledTimes(1);
  });
});
