// @vitest-environment happy-dom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { act, StrictMode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clicar, digitar, montar } from "../../mesa/teste-apoio";
import { Dialog } from "./dialog";
import { Seletor } from "./seletor";

let tela: ReturnType<typeof montar> | undefined;

afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const gatilho = () => document.getElementById("cor") as HTMLButtonElement;
const opcoes = () => [...document.querySelectorAll<HTMLElement>("[role='option']")];
const ativa = () => {
  const alvo = document.activeElement?.getAttribute("aria-activedescendant");
  return alvo ? document.getElementById(alvo)?.textContent : null;
};

async function tecla(key: string, alvo: Element | null = document.activeElement) {
  await act(async () => {
    alvo?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function Exemplo({ aoMudar, buscavel = false }: { aoMudar?: (v: string) => void; buscavel?: boolean }) {
  const [cor, setCor] = useState("am");
  return (
    <>
      <label htmlFor="cor">Cor</label>
      <Seletor
        id="cor"
        value={cor}
        buscavel={buscavel}
        aoMudar={(v) => {
          setCor(v);
          aoMudar?.(v);
        }}
      >
        <option value="am">Amarelo</option>
        <option value="az">Azul</option>
        <option value="ci" disabled>
          Cinza
        </option>
        <option value="vd">Verde {2027}</option>
        <option value="vm">Vermelho</option>
      </Seletor>
      <p id="fora">fora</p>
    </>
  );
}

async function abrir(props: Parameters<typeof Exemplo>[0] = {}) {
  tela = montar();
  await tela.render(<Exemplo {...props} />);
  await clicar(gatilho());
}

describe("Seletor", () => {
  it("fechado mostra a escolha; o ARIA liga o gatilho à lista e marca a opção atual", async () => {
    tela = montar();
    await tela.render(<Exemplo />);
    expect(gatilho().getAttribute("role")).toBe("combobox");
    expect(gatilho().getAttribute("aria-haspopup")).toBe("listbox");
    expect(gatilho().getAttribute("aria-expanded")).toBe("false");
    expect(gatilho().textContent).toBe("Amarelo");
    expect(gatilho().value).toBe("am");
    expect(document.querySelector("select")).toBeNull();
    expect(opcoes()).toHaveLength(0);

    await clicar(gatilho());
    expect(gatilho().getAttribute("aria-expanded")).toBe("true");
    const lista = document.querySelector("[role='listbox']");
    expect(gatilho().getAttribute("aria-controls")).toBe(lista?.id);
    expect(opcoes().map((o) => o.textContent)).toEqual(["Amarelo", "Azul", "Cinza", "Verde 2027", "Vermelho"]);
    expect(opcoes().map((o) => o.getAttribute("aria-selected"))).toEqual(["true", "false", "false", "false", "false"]);
    expect(opcoes()[2]?.getAttribute("aria-disabled")).toBe("true");
    expect(ativa()).toBe("Amarelo");
    expect(document.querySelector("[popover='manual']")).not.toBeNull();
  });

  it("setas, Home e End movem pulando a desabilitada; Enter escolhe e o foco volta ao gatilho", async () => {
    const mudou: string[] = [];
    tela = montar();
    await tela.render(<Exemplo aoMudar={(v) => mudou.push(v)} />);
    gatilho().focus();
    await tecla("ArrowDown");
    expect(gatilho().getAttribute("aria-expanded")).toBe("true");
    await tecla("ArrowDown");
    expect(ativa()).toBe("Azul");
    await tecla("ArrowDown");
    expect(ativa()).toBe("Verde 2027");
    await tecla("ArrowUp");
    expect(ativa()).toBe("Azul");
    await tecla("End");
    expect(ativa()).toBe("Vermelho");
    await tecla("ArrowDown");
    expect(ativa()).toBe("Vermelho");
    await tecla("Home");
    expect(ativa()).toBe("Amarelo");
    await tecla("ArrowDown");
    await tecla("Enter");
    expect(mudou).toEqual(["az"]);
    expect(gatilho().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(gatilho());
    expect(gatilho().textContent).toBe("Azul");
  });

  it("Espaço escolhe; escolher a mesma opção ou a desabilitada não dispara mudança", async () => {
    const mudou: string[] = [];
    await abrir({ aoMudar: (v) => mudou.push(v) });
    await clicar(opcoes()[2]);
    expect(gatilho().getAttribute("aria-expanded")).toBe("true");
    await tecla(" ");
    expect(gatilho().getAttribute("aria-expanded")).toBe("false");
    expect(mudou).toEqual([]);
  });

  it("typeahead: salta pelo começo do rótulo, sem acento; a mesma letra roda; 500 ms zeram o que foi digitado", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await abrir();
    await tecla("v");
    expect(ativa()).toBe("Verde 2027");
    await tecla("v");
    expect(ativa()).toBe("Vermelho");
    vi.setSystemTime(Date.now() + 600);
    await tecla("a");
    await tecla("z");
    expect(ativa()).toBe("Azul");
  });

  it("digitar com o painel fechado abre já na opção", async () => {
    tela = montar();
    await tela.render(<Exemplo />);
    gatilho().focus();
    await tecla("v");
    expect(gatilho().getAttribute("aria-expanded")).toBe("true");
    expect(ativa()).toBe("Verde 2027");
  });

  it("Esc fecha sem mudar; clicar fora fecha; Tab fecha", async () => {
    const mudou: string[] = [];
    await abrir({ aoMudar: (v) => mudou.push(v) });
    await tecla("ArrowDown");
    await tecla("Escape");
    expect(gatilho().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(gatilho());
    await clicar(gatilho());
    await act(async () => {
      document.getElementById("fora")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(gatilho().getAttribute("aria-expanded")).toBe("false");
    await clicar(gatilho());
    await tecla("Tab");
    expect(gatilho().getAttribute("aria-expanded")).toBe("false");
    expect(mudou).toEqual([]);
  });

  it("buscável: o foco vai para a busca, que filtra, move com as setas e escolhe com Enter", async () => {
    const mudou: string[] = [];
    await abrir({ buscavel: true, aoMudar: (v) => mudou.push(v) });
    const busca = document.querySelector("input[role='searchbox']") as HTMLInputElement;
    expect(document.activeElement).toBe(busca);
    await digitar(busca, "ver");
    expect(opcoes().map((o) => o.textContent)).toEqual(["Verde 2027", "Vermelho"]);
    await tecla("ArrowDown", busca);
    expect(ativa()).toBe("Vermelho");
    await tecla("Enter", busca);
    expect(mudou).toEqual(["vm"]);
    expect(document.activeElement).toBe(gatilho());
  });

  it("dentro de um <dialog>, o Esc fecha só o painel", async () => {
    const aoFechar = vi.fn();
    tela = montar();
    await tela.render(
      <Dialog aberto aoFechar={aoFechar} titulo="Exemplo">
        <Exemplo />
      </Dialog>,
    );
    await clicar(gatilho());
    const evento = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => {
      gatilho().dispatchEvent(evento);
    });
    expect(evento.defaultPrevented).toBe(true);
    expect(gatilho().getAttribute("aria-expanded")).toBe("false");
    expect(aoFechar).not.toHaveBeenCalled();
  });

  it("dentro de um <label>, escolher uma opção não reabre o painel", async () => {
    tela = montar();
    await tela.render(
      <label>
        Ano
        <Seletor id="cor" value="1" aoMudar={() => undefined}>
          <option value="1">2026</option>
          <option value="2">2027</option>
        </Seletor>
      </label>,
    );
    await clicar(gatilho());
    await clicar(opcoes()[1]);
    expect(gatilho().getAttribute("aria-expanded")).toBe("false");
  });

  it("desabilitado não abre", async () => {
    tela = montar();
    await tela.render(
      <Seletor id="cor" value="1" disabled aoMudar={() => undefined}>
        <option value="1">Um</option>
      </Seletor>,
    );
    await clicar(gatilho());
    expect(gatilho().getAttribute("aria-expanded")).toBe("false");
  });
});

describe("Seletor: achados do /code-review do PR #104", () => {
  it("em StrictMode, duas letras diferentes formam 'az' (o buffer não dobra para 'aazz')", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    tela = montar();
    await tela.render(
      <StrictMode>
        <Seletor id="cor" value="b" aoMudar={() => undefined}>
          <option value="b">Bege</option>
          <option value="c">Abacate</option>
          <option value="a">Azul</option>
        </Seletor>
      </StrictMode>,
    );
    await clicar(gatilho());
    await tecla("a");
    await tecla("z");
    expect(ativa()).toBe("Azul");
  });

  it("rolar a própria lista não reposiciona o painel; rolar a página reposiciona", async () => {
    await abrir();
    const painel = document.querySelector("[data-painel-seletor]") as HTMLElement;
    painel.style.maxHeight = "77px";
    await act(async () => {
      document.querySelector("[role='listbox']")?.dispatchEvent(new Event("scroll"));
    });
    expect(painel.style.maxHeight).toBe("77px");
    await act(async () => {
      document.body.dispatchEvent(new Event("scroll"));
    });
    expect(painel.style.maxHeight).not.toBe("77px");
  });
});

describe("Seletor e Dica: CSP (ADR 0014)", () => {
  const ler = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");

  it("sem <select> nativo, style=, title= nativo nem cor fixa", () => {
    for (const alvo of ["./seletor.tsx", "./combobox.tsx", "./Dica.tsx"]) {
      const fonte = ler(alvo).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
      expect(fonte, alvo).not.toMatch(/<select\b|\stitle=|#[0-9a-fA-F]{3,8}\b|dangerouslySetInnerHTML/);
      expect(fonte, alvo).not.toMatch(/\sstyle=/);
    }
  });
});
