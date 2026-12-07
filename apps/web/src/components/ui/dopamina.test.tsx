// @vitest-environment happy-dom
import { act, useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BarraSegmentada } from "./barra-segmentada";
import { ProvedorShell, useRegistrarComandos, type Comando } from "./comandos";
import { CommandButton } from "./command-button";
import { MenuConta } from "./menu-conta";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let raiz: Root | null = null;
let container: HTMLDivElement | null = null;

function montar(el: React.ReactNode) {
  container = document.createElement("div");
  document.body.appendChild(container);
  raiz = createRoot(container);
  act(() => {
    raiz?.render(el);
  });
  return container;
}

afterEach(() => {
  act(() => {
    raiz?.unmount();
  });
  container?.remove();
  raiz = null;
  container = null;
});

function TelaComComandos({ aoExecutar }: { aoExecutar: (id: string) => void }) {
  const lista = useMemo<Comando[]>(
    () => [
      { id: "novo", rotulo: "Novo card", grupo: "Ações", executar: () => aoExecutar("novo") },
      { id: "fila", rotulo: "Ir para Minha fila", grupo: "Ir para", executar: () => aoExecutar("fila") },
    ],
    [aoExecutar],
  );
  useRegistrarComandos("teste", lista);
  return <CommandButton />;
}

describe("CommandButton (PR #46)", () => {
  it("expande ao clicar, filtra comandos reais do Flow30, executa no Enter e fecha no Esc", async () => {
    const executou = vi.fn();
    const box = montar(
      <ProvedorShell>
        <TelaComComandos aoExecutar={executou} />
      </ProvedorShell>,
    );

    const gatilho = box.querySelector<HTMLButtonElement>("[aria-label='Abrir busca rápida de comandos']");
    expect(gatilho).not.toBeNull();
    expect(box.textContent).toContain("Ctrl");
    expect(box.textContent).toContain("K");

    await act(async () => {
      gatilho?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    const input = box.querySelector<HTMLInputElement>("input[role='combobox']");
    expect(input).not.toBeNull();
    expect(box.querySelectorAll("[role='option']").length).toBe(2);

    // Filtra para "fila" e aperta Enter
    await act(async () => {
      if (!input) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "fila");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(box.querySelectorAll("[role='option']").length).toBe(1);

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(executou).toHaveBeenCalledWith("fila");
    expect(box.querySelector("input[role='combobox']")).toBeNull();
  });

  it("dobra de volta ao pressionar Esc sem injetar <style>", async () => {
    const box = montar(
      <ProvedorShell>
        <TelaComComandos aoExecutar={() => undefined} />
      </ProvedorShell>,
    );
    const gatilho = box.querySelector<HTMLButtonElement>("[aria-label='Abrir busca rápida de comandos']");
    await act(async () => {
      gatilho?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    const input = box.querySelector<HTMLInputElement>("input[role='combobox']");
    expect(input).not.toBeNull();

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(box.querySelector("input[role='combobox']")).toBeNull();
    expect(document.querySelectorAll("style")).toHaveLength(0);
  });
});

describe("MenuConta — seletor segmentado Sistema | Claro | Escuro (PR #46)", () => {
  it("renderiza o radiogroup de tema e dispara a escolha ao clicar", () => {
    const aoMudar = vi.fn();
    const box = montar(
      <MenuConta
        nome="Ana Teste"
        handle="ana.teste"
        areas={["Chefia"]}
        papeis={["Chefia"]}
        aoSair={() => undefined}
        saindo={false}
        escolhaTema="sistema"
        aoMudarEscolhaTema={aoMudar}
      />,
    );

    const avatarBtn = box.querySelector<HTMLButtonElement>("[aria-label='Conta de Ana Teste']");
    act(() => {
      avatarBtn?.click();
    });

    const radios = box.querySelectorAll<HTMLButtonElement>("[role='radio']");
    expect(radios).toHaveLength(3);
    expect(radios[0]?.getAttribute("aria-label")).toBe("Sistema");
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");

    act(() => {
      radios[2]?.click();
    });
    expect(aoMudar).toHaveBeenCalledWith("escuro");
  });
});

describe("BarraSegmentada (PR #46)", () => {
  it("renderiza a quantidade certa de segmentos e expõe progressbar quando rotulada", () => {
    const box = montar(<BarraSegmentada valor={2} max={3} segmentos={3} rotulo="Progresso WIP" />);
    const bar = box.querySelector("[role='progressbar']");
    expect(bar).not.toBeNull();
    expect(bar?.getAttribute("aria-valuenow")).toBe("2");
    expect(bar?.getAttribute("aria-valuemax")).toBe("3");
    expect(bar?.children).toHaveLength(3);
  });
});
