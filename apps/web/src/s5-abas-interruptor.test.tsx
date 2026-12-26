// @vitest-environment happy-dom
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Usuario } from "./api";
import { Abas, PainelDeAba } from "./components/ui/abas";
import { Interruptor } from "./components/ui/interruptor";
import { ProvedorAvisos } from "./components/ui/toast";
import { botao, clicar, esperar, montar, ok } from "./mesa/teste-apoio";
import { Sininho, grupoDaData } from "./notificacoes/Sininho";
import type { ClienteNotificacoes, Notificacao } from "./notificacoes/api";
import type { ClientePerfil, Preferencias } from "./perfil/api";
import { PainelPerfil } from "./perfil/PainelPerfil";

let tela: ReturnType<typeof montar>;
afterEach(() => {
  tela?.desmontar();
  document.body.innerHTML = "";
});

async function teclar(alvo: EventTarget, key: string): Promise<void> {
  await act(async () => {
    alvo.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await esperar();
}

const ABAS = [
  { id: "a", rotulo: "Primeira" },
  { id: "b", rotulo: "Segunda" },
  { id: "c", rotulo: "Terceira" },
];

function Exemplo() {
  const [atual, setAtual] = useState("a");
  return (
    <>
      <Abas rotulo="Exemplo" base="x" abas={ABAS} atual={atual} aoMudar={setAtual} />
      {ABAS.map((a) => (
        <PainelDeAba key={a.id} base="x" id={a.id} atual={atual}>
          <input aria-label={`campo ${a.id}`} defaultValue="" />
        </PainelDeAba>
      ))}
    </>
  );
}

describe("Abas", () => {
  it("é um tablist com tabindex móvel; setas, Home e End movem a seleção e o foco, dando a volta nas pontas", async () => {
    tela = montar();
    await tela.render(<Exemplo />);
    const abas = () => [...tela.caixa.querySelectorAll<HTMLElement>("[role='tab']")];
    expect(tela.caixa.querySelector("[role='tablist']")?.getAttribute("aria-label")).toBe("Exemplo");
    expect(abas().map((a) => a.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    await teclar(abas()[0] as HTMLElement, "ArrowRight");
    expect(abas()[1]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(abas()[1]);
    await teclar(abas()[1] as HTMLElement, "End");
    expect(document.activeElement).toBe(abas()[2]);
    await teclar(abas()[2] as HTMLElement, "ArrowRight"); // dá a volta para a primeira
    expect(document.activeElement).toBe(abas()[0]);
    await teclar(abas()[0] as HTMLElement, "ArrowLeft"); // e para trás, para a última
    expect(document.activeElement).toBe(abas()[2]);
    await teclar(abas()[2] as HTMLElement, "Home");
    expect(document.activeElement).toBe(abas()[0]);
    expect(abas()[0]?.getAttribute("aria-selected")).toBe("true");
  });

  it("os painéis ficam montados com hidden: o que se digitou numa aba sobrevive à troca; aria-controls aponta para um painel real", async () => {
    tela = montar();
    await tela.render(<Exemplo />);
    const campo = tela.caixa.querySelector<HTMLInputElement>("input[aria-label='campo a']");
    if (!campo) throw new Error("campo a não existe");
    campo.value = "rascunho";
    await clicar(botao(tela.caixa, "Segunda"));
    expect(tela.caixa.querySelectorAll("[role='tabpanel']")).toHaveLength(3); // todos montados
    expect([...tela.caixa.querySelectorAll("[role='tabpanel']")].map((p) => (p as HTMLElement).hidden)).toEqual([true, false, true]);
    await clicar(botao(tela.caixa, "Primeira"));
    expect(tela.caixa.querySelector<HTMLInputElement>("input[aria-label='campo a']")?.value).toBe("rascunho");
    for (const aba of tela.caixa.querySelectorAll("[role='tab']")) {
      const painel = document.getElementById(aba.getAttribute("aria-controls") ?? "");
      expect(painel?.getAttribute("aria-labelledby")).toBe(aba.id);
    }
  });

  it("o ponto de 'não salvo' tem texto para o leitor de tela", async () => {
    tela = montar();
    await tela.render(
      <Abas rotulo="X" base="y" abas={[{ id: "a", rotulo: "Conta", naoSalvo: true }, { id: "b", rotulo: "Outra" }]} atual="a" aoMudar={() => undefined} />,
    );
    expect(tela.caixa.querySelector("[role='tab']")?.textContent).toContain("alterações não salvas");
    expect(tela.caixa.querySelectorAll("[role='tab']")[1]?.textContent).toBe("Outra");
  });
});

describe("Interruptor", () => {
  it("é um checkbox nativo com role=switch dentro do rótulo; clicar no texto também liga", async () => {
    const aoMudar = vi.fn();
    tela = montar();
    await tela.render(
      <Interruptor checked={false} onChange={(e) => aoMudar(e.target.checked)}>
        Mostrar encerrados
      </Interruptor>,
    );
    const campo = tela.caixa.querySelector("input") as HTMLInputElement;
    expect(campo.type).toBe("checkbox");
    expect(campo.getAttribute("role")).toBe("switch");
    expect(campo.className).toContain("interruptor");
    expect(campo.closest("label")?.textContent).toBe("Mostrar encerrados");
    await clicar(tela.caixa.querySelector("label"));
    expect(aoMudar).toHaveBeenCalledWith(true);
  });
});

// --- Perfil em abas ---------------------------------------------------------------------------------------------------------
const USUARIO: Usuario = {
  id: "00000000-0000-4000-8000-000000000003",
  nome: "Ana Maria Souza",
  nome_institucional: "Ana Maria Souza",
  nome_exibicao: null,
  handle: "ana.souza",
  avatar_versao: null,
  areas: ["atendimento"],
  papeis: [],
  url_conta: "https://conta.exemplo.invalid/ui/",
};

const PREFERENCIAS: Preferencias = {
  preferencias: [
    { tipo: "mencao", canal: "sininho", ativo: true },
    { tipo: "mencao", canal: "email", ativo: false },
  ],
  silencio: { inicio: "20:00", fim: "07:00", furar_se_urgente: false, resumo_hora: "07:30", resumo_so_dias_uteis: true },
};

function perfilFalso() {
  return {
    alterarNome: vi.fn(async () => ({ ok: false, status: 500, codigo: "http_500" })),
    enviarFoto: vi.fn(),
    removerFoto: vi.fn(),
    fotosDaEquipe: vi.fn(async () => ok([])),
    moderarFoto: vi.fn(),
    preferencias: vi.fn(async () => ok(PREFERENCIAS)),
    salvarPreferencias: vi.fn(async (p: Preferencias) => ok(p)),
  } as unknown as ClientePerfil & { salvarPreferencias: ReturnType<typeof vi.fn> };
}

async function abrirPerfil(usuario: Usuario, cliente: ClientePerfil) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <PainelPerfil usuario={usuario} cliente={cliente} aoMudar={() => undefined} aoFechar={() => undefined} />
    </ProvedorAvisos>,
  );
  await esperar();
}

const abasDoPerfil = () => [...document.querySelectorAll("[role='tab']")].map((a) => a.textContent?.replace(" (alterações não salvas)", ""));

describe("Perfil em abas (D8)", () => {
  it("Conta e Notificações para todos; Equipe só para a chefia", async () => {
    await abrirPerfil(USUARIO, perfilFalso());
    expect(abasDoPerfil()).toEqual(["Conta", "Notificações"]);
    expect(document.body.textContent).not.toContain("Fotos da equipe");
    tela.desmontar();
    await abrirPerfil({ ...USUARIO, papeis: ["chefia"] }, perfilFalso());
    expect(abasDoPerfil()).toEqual(["Conta", "Notificações", "Equipe"]);
  });

  it("a Conta reúne foto, nome e acesso; a aba Notificações mostra os interruptores e o 'Salvar' vai para o rodapé", async () => {
    const cliente = perfilFalso();
    await abrirPerfil(USUARIO, cliente);
    const painel = (id: string) => document.querySelector<HTMLElement>(`[role='tabpanel'][id$='-painel-${id}']`);
    expect(painel("conta")?.hidden).toBe(false);
    expect(painel("conta")?.textContent).toContain("Foto");
    expect(painel("conta")?.textContent).toContain("Nome de exibição");
    expect(painel("conta")?.textContent).toContain("Alterar senha ou passkey");
    expect(painel("notificacoes")?.hidden).toBe(true);
    expect(botao(document.body, "Salvar notificações")).toBeUndefined(); // o rodapé só existe na aba Notificações

    await clicar(botao(document.body, "Notificações"));
    expect(painel("notificacoes")?.hidden).toBe(false);
    const interruptores = painel("notificacoes")?.querySelectorAll("input[role='switch']") ?? [];
    expect(interruptores.length).toBeGreaterThanOrEqual(4); // matriz + furar o silêncio + dias úteis
    const salvar = botao(document.querySelector("dialog footer") as HTMLElement, "Salvar notificações");
    expect(salvar).toBeDefined();
    expect(salvar?.disabled).toBe(true);
    expect(salvar?.getAttribute("form")).toBe(painel("notificacoes")?.querySelector("form")?.id);

    // Mexe num interruptor: a aba ganha o ponto de "não salvo" e o botão do rodapé liga e envia o formulário.
    await clicar(document.querySelector("input[aria-label='Você é mencionado, E-mail']"));
    expect(abasDoPerfil()).toEqual(["Conta", "Notificações"]);
    expect(document.querySelector("[role='tab'][aria-selected='true']")?.textContent).toContain("alterações não salvas");
    expect(salvar?.disabled).toBe(false);
    await act(async () => {
      painel("notificacoes")?.querySelector("form")?.requestSubmit();
    });
    await esperar();
    expect(cliente.salvarPreferencias).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[role='tab'][aria-selected='true']")?.textContent).not.toContain("não salvas");
  });

  it("o rascunho do nome sobrevive à troca de aba (painéis montados com hidden)", async () => {
    await abrirPerfil(USUARIO, perfilFalso());
    const campo = () => document.querySelector<HTMLInputElement>("input[autocomplete='nickname']");
    const proto = Object.getPrototypeOf(campo()) as object;
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(campo(), "Aninha");
      campo()?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(abasDoPerfil()[0]).toBe("Conta");
    expect(document.querySelector("[role='tab']")?.textContent).toContain("alterações não salvas");
    await clicar(botao(document.body, "Notificações"));
    await clicar(document.querySelector("[role='tab']"));
    expect(campo()?.value).toBe("Aninha");
  });
});

// --- Sininho: Hoje, Ontem e Anteriores -----------------------------------------------------------------------------------------
function notif(id: string, atualizada: string, lida = false): Notificacao {
  return {
    id,
    tipo: "comentario",
    contagem: 1,
    tarefa_id: "c0000000-0000-4000-8000-00000000000a",
    mensagem_id: null,
    autor_id: null,
    autor_nome: "Alguém",
    autor_avatar_versao: null,
    comentario_id: null,
    relogio: null,
    criada_em: atualizada,
    atualizada_em: atualizada,
    lida,
    tarefa_titulo: `Card ${id}`,
  };
}

describe("Sininho agrupado (SN-01)", () => {
  it("grupoDaData: hoje, ontem e anteriores pelo dia do calendário", () => {
    const agora = new Date("2026-12-04T09:00:00-03:00");
    expect(grupoDaData(new Date("2026-12-04T00:05:00-03:00").toISOString(), agora)).toBe("hoje");
    expect(grupoDaData(new Date("2026-12-03T23:59:00-03:00").toISOString(), agora)).toBe("ontem");
    expect(grupoDaData(new Date("2026-12-02T12:00:00-03:00").toISOString(), agora)).toBe("anteriores");
  });

  it("separa por dia, marca a não lida com filete e ponto de acento e nunca mostra texto de comentário", async () => {
    const agora = new Date();
    const ontem = new Date(agora.getTime() - 86_400_000); // sem horário de verão: é a véspera em Brasília
    const antes = new Date(agora.getTime() - 5 * 86_400_000);
    const itens = [notif("n1", agora.toISOString()), notif("n2", ontem.toISOString(), true), notif("n3", antes.toISOString(), true)];
    const cliente = {
      contagem: vi.fn(async () => ok({ nao_lidas: 1 })),
      listar: vi.fn(async () => ok({ itens, proximo_cursor: null })),
      marcarLida: vi.fn(async () => ok(null)),
      marcarTodasComoLidas: vi.fn(async () => ok({ marcadas: 0 })),
    } as unknown as ClienteNotificacoes;
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <Sininho cliente={cliente} />
      </ProvedorAvisos>,
    );
    await clicar(tela.caixa.querySelector("button[aria-expanded]"));
    const grupos = [...document.querySelectorAll("[role='dialog'] h3")].map((h) => h.textContent);
    expect(grupos).toEqual(["Hoje", "Ontem", "Anteriores"]);
    const links = [...document.querySelectorAll("[role='dialog'] li a")];
    expect(links[0]?.className).toContain("border-l-acento");
    expect(links[0]?.querySelector(".bg-acento")).not.toBeNull();
    expect(links[1]?.className).toContain("border-l-transparent");
    expect(document.querySelectorAll("[role='tab']")).toHaveLength(2);
    expect(document.querySelectorAll("[role='dialog'] [style]")).toHaveLength(0);
  });
});
