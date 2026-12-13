// @vitest-environment happy-dom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { act } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { montar } from "../../mesa/teste-apoio";
import { Dialog } from "./dialog";
import { Tooltip } from "./Tooltip";

let tela: ReturnType<typeof montar> | undefined;

afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const dica = () => document.querySelector<HTMLElement>("[role='tooltip']");

async function avancar(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

async function evento(alvo: Element | Window, evento: Event) {
  await act(async () => {
    alvo.dispatchEvent(evento);
  });
}

function retangulo(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

describe("Tooltip", () => {
  it("não cria portal durante renderToString", () => {
    const html = renderToString(
      <Tooltip content="Explicação">
        <button type="button">Abrir</button>
      </Tooltip>,
    );
    expect(html).toContain("Abrir");
    expect(html).not.toContain('role="tooltip"');
  });

  it("abre no foco depois de 200ms, liga aria-describedby, posiciona por motion e fecha com Esc", async () => {
    vi.useFakeTimers();
    tela = montar();
    await tela.render(
      <Tooltip content="Buscar comandos" shortcut="Ctrl K">
        <button type="button" aria-label="Buscar" aria-describedby="ajuda-existente">
          Buscar
        </button>
      </Tooltip>,
    );
    const botao = tela.caixa.querySelector("button") as HTMLButtonElement;
    vi.spyOn(botao, "getBoundingClientRect").mockReturnValue(retangulo(100, 40, 80, 20));

    await act(async () => botao.focus());
    await avancar(199);
    expect(dica()).toBeNull();
    await avancar(1);

    const aberta = dica();
    expect(aberta).not.toBeNull();
    expect(aberta?.textContent).toContain("Buscar comandos");
    expect(aberta?.querySelector("kbd")?.textContent).toBe("Ctrl K");
    expect(aberta?.querySelector("kbd")?.getAttribute("aria-hidden")).toBe("true");
    expect(aberta?.className).toContain("bg-texto");
    expect(aberta?.className).toContain("text-fundo");
    expect(botao.getAttribute("aria-describedby")?.split(" ")).toEqual(["ajuda-existente", aberta?.id]);
    expect(tela.caixa.contains(aberta)).toBe(false); // portal fora do invólucro do gatilho
    expect(document.body.contains(aberta)).toBe(true);

    // top: x = centro do gatilho (140); y = topo - 8px (32). Nada de top/left inline numa div comum.
    const camada = aberta?.parentElement as HTMLElement;
    expect(camada.tagName).toBe("DIV");
    expect(camada.style.transform).toContain("translateX(140px)");
    expect(camada.style.transform).toContain("translateY(32px)");
    expect(camada.style.transformOrigin).toBe("bottom center");
    expect(camada.style.top).toBe("");
    expect(camada.style.left).toBe("");
    expect(camada.parentElement?.className).toContain("pointer-events-none");
    expect(camada.parentElement?.className).toContain("fixed");

    await evento(window, new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(dica()).toBeNull();
    expect(botao.getAttribute("aria-describedby")).toBe("ajuda-existente");
  });

  it("abre no hover e deixa o ponteiro atravessar a folga e permanecer sobre a dica", async () => {
    vi.useFakeTimers();
    tela = montar();
    await tela.render(
      <Tooltip content="Explicação" delay={50}>
        <button type="button">Abrir</button>
      </Tooltip>,
    );
    const botao = tela.caixa.querySelector("button") as HTMLButtonElement;
    await evento(botao, new MouseEvent("mouseover", { bubbles: true }));
    await avancar(50);
    expect(dica()).not.toBeNull();

    await evento(botao, new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    await avancar(40);
    expect(dica()).not.toBeNull(); // folga de 80ms para chegar à dica
    await evento(dica() as HTMLElement, new MouseEvent("mouseover", { bubbles: true }));
    await avancar(100);
    expect(dica()).not.toBeNull();

    await evento(dica() as HTMLElement, new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    expect(dica()).toBeNull();
  });

  it("quando o gatilho está num dialog, o portal fica na mesma top layer", async () => {
    vi.useFakeTimers();
    tela = montar();
    await tela.render(
      <Dialog aberto aoFechar={() => undefined} titulo="Exemplo">
        conteúdo
      </Dialog>,
    );
    const dialogo = document.querySelector("dialog") as HTMLDialogElement;
    const fechar = dialogo.querySelector("button[aria-label='Fechar']") as HTMLButtonElement;
    await act(async () => fechar.focus());
    await avancar(200);
    expect(dica()).not.toBeNull();
    expect(dica()?.closest("dialog")).toBe(dialogo);
  });
});

describe("fechamento seguro pelo backdrop", () => {
  it.each(["centro", "gaveta"] as const)("%s: não fecha ao arrastar seleção e mantém Esc", async (variante) => {
    const aoFechar = vi.fn();
    tela = montar();
    await tela.render(
      <Dialog aberto aoFechar={aoFechar} titulo="Editar texto" variante={variante}>
        <p>Texto selecionável</p>
      </Dialog>,
    );
    const dialogo = document.querySelector("dialog") as HTMLDialogElement;
    const conteudo = dialogo.querySelector("p") as HTMLParagraphElement;

    // Começou no conteúdo e terminou no backdrop: seleção de texto, não clique fora.
    await evento(conteudo, new PointerEvent("pointerdown", { bubbles: true }));
    await evento(dialogo, new MouseEvent("click", { bubbles: true }));
    expect(aoFechar).not.toHaveBeenCalled();

    // Começou no backdrop e terminou no conteúdo também não fecha.
    await evento(dialogo, new PointerEvent("pointerdown", { bubbles: true }));
    await evento(conteudo, new MouseEvent("click", { bubbles: true }));
    expect(aoFechar).not.toHaveBeenCalled();

    await evento(dialogo, new PointerEvent("pointerdown", { bubbles: true }));
    await evento(dialogo, new MouseEvent("click", { bubbles: true }));
    expect(aoFechar).toHaveBeenCalledTimes(1);

    await evento(dialogo, new Event("cancel", { cancelable: true }));
    expect(aoFechar).toHaveBeenCalledTimes(2);
  });
});

describe("Tooltip e CSP (ADR 0014)", () => {
  const ler = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");
  const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

  it("usa portal e motion para posição, sem injeção, cor fixa, popLayout nem estilo em div comum", () => {
    const fonte = semComentarios(ler("./Tooltip.tsx"));
    expect(fonte).toContain("createPortal(");
    expect(fonte).toContain("useReducedMotion");
    expect(fonte).toContain("style={{ x: coords.x, y: coords.y, transformOrigin: ORIGEM[side] }}");
    expect(fonte).toContain("initial={reduzido ? { opacity: 0 } : { opacity: 0, scale: 0.95 }}");
    expect(fonte).toContain("duration: reduzido ? 0 : 0.15");
    expect(fonte).not.toMatch(/<style[\s>]|<script[\s>]|dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(|popLayout/);
    expect(fonte).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\(/);
    const comEstilo = [...fonte.matchAll(/<(motion\.)?\w+[^>]*\sstyle=\{\{/g)];
    expect(comEstilo).toHaveLength(1);
    expect(comEstilo[0]?.[1]).toBe("motion.");
  });

  it("substitui title nativo nos pontos da Sidebar, Topbar, Organograma e Agenda", () => {
    const alvos = [
      "./shell.tsx",
      "./command-button.tsx",
      "./app-switcher.tsx",
      "./menu-conta.tsx",
      "./theme-toggle.tsx",
      "../../notificacoes/Sininho.tsx",
      "../../equipe/ChatFlutuante.tsx",
      "../../equipe/OrganogramaPalco.tsx",
      "../../equipe/OrganogramaCartao.tsx",
      "../../agenda/AgendaTela.tsx",
      "../../equipe/EscalaSemana.tsx",
      "../../equipe/CalendarioMuralTela.tsx",
    ];
    for (const alvo of alvos) expect(semComentarios(ler(alvo)), alvo).not.toMatch(/\stitle\s*=/);
  });
});
