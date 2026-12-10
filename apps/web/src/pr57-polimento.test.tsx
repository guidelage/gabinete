// @vitest-environment happy-dom
import { Columns3, Home } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorShell } from "./components/ui/comandos";
import { Shell } from "./components/ui/shell";
import { ProvedorAvisos } from "./components/ui/toast";
import { BotaoChat, BotaoChatFlutuante, ChatFlutuante, EVENTO_ABA_EQUIPE } from "./equipe/ChatFlutuante";
import type { ClienteEquipe, Conversa } from "./equipe/api";
import { clicar, digitar, esperar, montar, ok } from "./mesa/teste-apoio";
import { Sininho } from "./notificacoes/Sininho";
import { act } from "react";

vi.mock("./notificacoes/som", () => ({ tocarAviso: vi.fn(() => true), tocarEnvio: vi.fn(() => true) }));

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  window.location.hash = "";
});

const EU = "00000000-0000-4000-8000-000000000003";
const ANA = "00000000-0000-4000-8000-000000000004";
const conversas: Conversa[] = [{ id: ANA, nome: "Ana Assessora", avatar_versao: null, handle: "ana", ultima_em: "2026-12-08T11:00:00Z", nao_lidas: 3 }];

function clienteEquipe(): ClienteEquipe {
  return {
    resumo: vi.fn(async () => ok({ membros: [], online: 0, ativos_hoje: 0, heatmap: { dias: 28, celulas: [], maximo: 0, total: 0 } })),
    conversas: vi.fn(async () => ok(conversas)),
    mensagens: vi.fn(async () => ok({ itens: [], proximo_cursor: null })),
    enviar: vi.fn(),
    reagir: vi.fn(),
    marcarConversaLida: vi.fn(async () => ok({ marcadas: 0 })),
  } as never;
}

describe("Chat flutuante", () => {
  it("o botão da topbar mostra o contador de não lidas e anuncia o estado", async () => {
    tela = montar();
    const aoAlternar = vi.fn();
    await tela.render(<BotaoChat aberto={false} naoLidas={3} aoAlternar={aoAlternar} idDaJanela="chat" />);
    const botao = tela.caixa.querySelector("button") as HTMLButtonElement;
    expect(botao.getAttribute("aria-label")).toBe("Chat interno, 3 mensagens não lidas");
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(botao.querySelector("[data-contador]")?.textContent).toBe("3");
    await clicar(botao);
    expect(aoAlternar).toHaveBeenCalledTimes(1);
  });

  it("abre como janela não modal com a lista de conversas e a busca focada; Esc fecha", async () => {
    tela = montar();
    const fechar = vi.fn();
    const naoLidas = vi.fn();
    await tela.render(
      <ChatFlutuante id="chat" cliente={clienteEquipe()} usuarioId={EU} areas={[{ id: "a1", nome: "Atendimento" }]} somAtivo aoFechar={fechar} aoMudarNaoLidas={naoLidas} />,
    );
    const janela = document.getElementById("chat") as HTMLElement;
    expect(janela.getAttribute("role")).toBe("dialog");
    expect(janela.getAttribute("aria-modal")).toBeNull(); // não bloqueia o resto da tela
    expect(janela.className).toContain("fixed");
    expect(janela.textContent).toContain("Mural do gabinete");
    expect(janela.textContent).toContain("Ana Assessora");
    expect(janela.textContent).toContain("Atendimento");
    expect(document.activeElement?.getAttribute("type")).toBe("search");
    expect(naoLidas).toHaveBeenLastCalledWith(3);
    await act(async () => {
      janela.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(fechar).toHaveBeenCalledTimes(1);
  });

  it("abrir uma conversa mostra o campo de envio e o botão Voltar leva à lista", async () => {
    tela = montar();
    await tela.render(<ChatFlutuante id="chat" cliente={clienteEquipe()} usuarioId={EU} areas={[]} somAtivo={false} aoFechar={vi.fn()} aoMudarNaoLidas={vi.fn()} />);
    await clicar([...document.querySelectorAll("section[aria-label=\x27Conversas\x27] button")].find((b) => b.textContent?.includes("Ana Assessora")));
    expect(document.querySelector("textarea")).not.toBeNull();
    expect(document.querySelector("section[aria-label=\x27Conversas\x27]")).toBeNull(); // empilhado: uma tela por vez
    await clicar(document.querySelector("button[aria-label=\x27Voltar para as conversas\x27]"));
    expect(document.querySelector("section[aria-label=\x27Conversas\x27]")).not.toBeNull();
    await digitar(document.querySelector("input[type=\x27search\x27]"), "ana");
    expect(document.querySelectorAll("section[aria-label=\x27Conversas\x27] li")).toHaveLength(1);
  });
});

describe("Topbar única e logo", () => {
  it("o Sininho NÃO reabre sozinho quando remonta com um sinal antigo (clicar na logo nunca o deixa ativo)", async () => {
    tela = montar();
    const cliente = {
      contagem: vi.fn(async () => ok({ nao_lidas: 2 })),
      listar: vi.fn(async () => ok({ itens: [], proximo_cursor: null })),
      marcarLida: vi.fn(async () => ok(null)),
      marcarTodasComoLidas: vi.fn(async () => ok({ marcadas: 0 })),
    };
    await tela.render(
      <ProvedorAvisos>
        <Sininho cliente={cliente} sinalAbrir={2} />
      </ProvedorAvisos>,
    );
    await esperar();
    const botao = tela.caixa.querySelector("button[aria-expanded]") as HTMLButtonElement;
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(tela.caixa.querySelector("[role=\x27dialog\x27]")).toBeNull();
  });

  it("a marca da sidebar leva à Central, e o sininho não remonta ao trocar de tela", async () => {
    tela = montar();
    const sino = <button type="button" data-sino="">Sino</button>;
    const raiz = (atual: string) => (
      <ProvedorShell>
        <Shell
          temaEfetivo="claro"
          aoAlternarTema={() => undefined}
          comMenu
          titulo={atual}
          grupos={[
            {
              titulo: "Operação",
              itens: [
                { rotulo: "Central", href: "#/inicio", icone: Home, atual: atual === "Central" },
                { rotulo: "Flow30", href: "#/mesa", icone: Columns3, atual: atual === "Flow30" },
              ],
            },
          ]}
          sininho={sino}
        >
          x
        </Shell>
      </ProvedorShell>
    );
    await tela.render(raiz("Central"));
    const logo = document.querySelector("aside a[href='#/inicio'][aria-label^='Ir para a Central']") as HTMLAnchorElement;
    expect(logo.getAttribute("aria-label")).toBe("Ir para a Central (Base30)");
    expect(document.querySelectorAll("aside")).toHaveLength(1);
    const antes = document.querySelector("[data-sino]");
    await tela.render(raiz("Flow30"));
    expect(document.querySelector("aside a[href='#/mesa']")?.getAttribute("aria-current")).toBe("page");
    expect(document.querySelector("[data-sino]")).toBe(antes); // mesmo nó do DOM: não remontou
  });
});

describe("Botão flutuante do chat", () => {
  it("abre o chat, mostra o contador e some com o chat aberto e na aba Mensagens", async () => {
    window.location.hash = "#/inicio";
    tela = montar();
    const abrir = vi.fn();
    await tela.render(<BotaoChatFlutuante naoLidas={3} aoAbrir={abrir} aberto={false} />);
    const fab = document.querySelector("[data-chat-flutuante]") as HTMLButtonElement;
    expect(fab.getAttribute("aria-label")).toBe("Abrir o chat, 3 mensagens não lidas");
    expect(fab.className).toMatch(/fixed.*bottom-4.*right-4|right-4.*bottom-4/);
    expect(fab.querySelector("[data-contador]")?.textContent).toBe("3");
    await clicar(fab);
    expect(abrir).toHaveBeenCalledTimes(1);
    // Sem não lidas: sem contador.
    await tela.render(<BotaoChatFlutuante naoLidas={0} aoAbrir={abrir} aberto={false} />);
    expect(document.querySelector("[data-chat-flutuante] [data-contador]")).toBeNull();
    // Chat aberto: o botão permanece, vira "fechar" (toggle) e esconde o contador.
    await tela.render(<BotaoChatFlutuante naoLidas={4} aoAbrir={abrir} aberto />);
    const aberto = document.querySelector("[data-chat-flutuante]") as HTMLButtonElement;
    expect(aberto.getAttribute("aria-label")).toBe("Fechar o chat");
    expect(aberto.getAttribute("aria-expanded")).toBe("true");
    expect(aberto.querySelector("[data-contador]")).toBeNull();
    await clicar(aberto);
    expect(abrir).toHaveBeenCalledTimes(2);
    // Aba Mensagens (a troca de aba só avisa por evento): some; volta ao sair.
    await tela.render(<BotaoChatFlutuante naoLidas={0} aoAbrir={abrir} aberto={false} />);
    expect(document.querySelector("[data-chat-flutuante]")).not.toBeNull();
    await act(async () => {
      window.history.replaceState(null, "", "#/equipe/mensagens");
      window.dispatchEvent(new Event(EVENTO_ABA_EQUIPE));
    });
    expect(document.querySelector("[data-chat-flutuante]")).toBeNull();
    await act(async () => {
      window.history.replaceState(null, "", "#/equipe");
      window.dispatchEvent(new Event(EVENTO_ABA_EQUIPE));
    });
    expect(document.querySelector("[data-chat-flutuante]")).not.toBeNull();
  });
});

describe("Atalhos de criação sem View Transition", () => {
  it("irSemTransicao troca a rota na hora, sem startViewTransition (que cobriria a janela aberta em seguida)", async () => {
    const { irSemTransicao, useRota } = await import("./rota");
    const vt = vi.fn();
    (document as unknown as { startViewTransition: unknown }).startViewTransition = vt;
    function Rota() {
      return <output id="r">{useRota()}</output>;
    }
    window.location.hash = "#/inicio";
    tela = montar();
    await tela.render(<Rota />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30)); // deixa assentar o hashchange da preparação
    });
    vt.mockClear();
    await act(async () => {
      irSemTransicao("#/disk");
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(document.getElementById("r")?.textContent).toBe("disk");
    expect(vt).not.toHaveBeenCalled();
    // A navegação comum continua passando pela View Transition.
    await act(async () => {
      window.location.hash = "#/mesa";
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(vt).toHaveBeenCalledTimes(1);
    delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
  });
});
