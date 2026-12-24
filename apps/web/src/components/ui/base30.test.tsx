// @vitest-environment happy-dom
import { Columns3, Headset, Home, MessagesSquare, Palette } from "lucide-react";
import { act, useMemo, useState, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AREA_ATEND, AREA_FISC, area, botao, clicar, clienteFalso, esperar, montar, ok, pagina } from "../../mesa/teste-apoio";
import { Quadro } from "../../mesa/Quadro";
import { PainelTemas } from "./painel-temas";
import { Combobox } from "./combobox";
import { ProvedorShell, useRegistrarComandos, useShell, useTrecho, type Comando } from "./comandos";
import { lerData, paraIso } from "../../lib/datas";
import { DatePicker } from "./date-picker";
import { Dialog } from "./dialog";
import { Carregando, Esqueleto } from "./esqueleto";
import { AppSwitcher } from "./app-switcher";
import { MarcaBase30 } from "./marca-base30";
import { filtrarComandos, normalizar, PaletaComandos, prepararComandos } from "./paleta-comandos";
import { Shell, type AtalhoMenu, type GrupoMenu } from "./shell";
import { DURACAO_AVISO_MS, ProvedorAvisos, useAvisos } from "./toast";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

function tecla(alvo: Element | Document, key: string, extra: KeyboardEventInit = {}) {
  return act(async () => {
    alvo.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }));
  });
}

async function digitarTexto(el: HTMLInputElement, valor: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(el, valor);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await esperar();
}

describe("MarcaBase30", () => {
  it("é um SVG geométrico, com os tokens fixos da marca, sem style= nem cor direta", () => {
    const completa = renderToString(<MarcaBase30 />);
    expect(completa).toContain("<svg");
    expect(completa).toContain("fill-marca-azul");
    expect(completa).toContain("stroke-marca-ouro"); // a haste do B
    expect(completa).toContain("stroke-sobre-menu"); // os bojos do B
    expect(completa).toContain(">30<");
    expect(completa).not.toContain("style=");
    expect(completa).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    // Compacta: só o ícone, com nome acessível.
    const compacta = renderToString(<MarcaBase30 variante="compacta" />);
    expect(compacta).toContain('role="img"');
    expect(compacta).toContain('aria-label="Base30"');
    expect(compacta).not.toContain(">30<");
  });

  it("o 30 é ouro puro sobre o fundo escuro do menu e um selo ouro (texto azul-marinho) sobre a página", () => {
    expect(renderToString(<MarcaBase30 sobreMarca />)).toContain("text-marca-ouro");
    const pagina = renderToString(<MarcaBase30 />);
    expect(pagina).toContain("selo-30");
    expect(pagina).not.toContain("text-sucesso");
    expect(pagina).not.toContain("text-marca-ouro");
  });
});

describe("Esqueleto", () => {
  it("pulsa por classe, é invisível ao leitor de tela e o envelope diz Carregando", () => {
    const html = renderToString(
      <Carregando>
        <Esqueleto className="h-4" />
      </Carregando>,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Carregando…");
    expect(html).toMatch(/<div aria-hidden="true" class="esqueleto h-4"/);
  });
});

describe("Combobox", () => {
  const OPCOES = [
    { valor: "a", rotulo: "Ana Beatriz", avatar: "Ana Beatriz" },
    { valor: "j", rotulo: "João Álvaro", avatar: "João Álvaro" },
    { valor: "", rotulo: "Sem responsável", avatar: null },
  ];

  function Exemplo({ aoMudar }: { aoMudar?: (v: string) => void }) {
    const [valor, setValor] = useState("a");
    return (
      <>
        <label htmlFor="resp">Responsável</label>
        <Combobox
          id="resp"
          valor={valor}
          opcoes={OPCOES}
          aoMudar={(v) => {
            setValor(v);
            aoMudar?.(v);
          }}
        />
        <button id="depois">depois</button>
      </>
    );
  }

  it("mostra a escolha com o avatar, abre com a seta e filtra sem acento nem maiúscula", async () => {
    tela = montar();
    await tela.render(<Exemplo />);
    const gatilho = document.getElementById("resp") as HTMLButtonElement;
    expect(gatilho.getAttribute("role")).toBe("combobox");
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
    expect(gatilho.textContent).toContain("Ana Beatriz");
    expect(gatilho.textContent).toContain("AB"); // iniciais do avatar
    expect(document.querySelector("label[for='resp']")?.textContent).toBe("Responsável");

    await tecla(gatilho, "ArrowDown");
    expect(gatilho.getAttribute("aria-expanded")).toBe("true");
    const busca = document.querySelector<HTMLInputElement>("input[role='searchbox']");
    expect(busca).not.toBeNull();
    expect(document.activeElement).toBe(busca); // o foco vai para a busca
    expect(document.querySelectorAll("[role='option']")).toHaveLength(3);

    await digitarTexto(busca as HTMLInputElement, "joao alv"); // sem acento
    const achadas = [...document.querySelectorAll("[role='option']")].map((o) => o.textContent?.trim());
    expect(achadas).toHaveLength(1);
    expect(achadas[0]).toContain("João Álvaro");
  });

  it("setas e Enter escolhem; Esc fecha e devolve o foco ao botão; clicar fora fecha", async () => {
    const mudou: string[] = [];
    tela = montar();
    await tela.render(<Exemplo aoMudar={(v) => mudou.push(v)} />);
    const gatilho = document.getElementById("resp") as HTMLButtonElement;
    await clicar(gatilho);
    const busca = document.querySelector("input[role='searchbox']") as HTMLInputElement;
    expect(busca.getAttribute("aria-activedescendant")).toBeTruthy();
    await tecla(busca, "ArrowDown");
    await tecla(busca, "ArrowDown");
    await tecla(busca, "Enter"); // terceira: Sem responsável
    expect(mudou).toEqual([""]);
    expect(gatilho.textContent).toContain("Sem responsável");
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(gatilho);

    await clicar(gatilho);
    await tecla(document.querySelector("input[role='searchbox']") as HTMLInputElement, "Escape");
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(gatilho);
    expect(mudou).toEqual([""]); // Esc não escolhe

    await clicar(gatilho);
    expect(gatilho.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      document.getElementById("depois")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
  });

  it("sem resultado diz 'Nada encontrado.' e nenhum estilo inline", async () => {
    tela = montar();
    await tela.render(<Exemplo />);
    await clicar(document.getElementById("resp"));
    await digitarTexto(document.querySelector("input[role='searchbox']") as HTMLInputElement, "zzz");
    expect(document.body.textContent).toContain("Nada encontrado.");
    // O painel é posicionado pelo CSSOM (a CSP permite); nada além dele ganha estilo.
    expect(document.querySelectorAll("[style]:not([data-painel-seletor])")).toHaveLength(0);
  });
});

describe("DatePicker", () => {
  const HOJE = { a: 2027, m: 2, d: 10 }; // 10/03/2027 (os meses vão de 0 a 11)

  function Exemplo({ inicial = "", aoMudar }: { inicial?: string; aoMudar?: (v: string) => void }) {
    const [valor, setValor] = useState(inicial);
    return (
      <DatePicker
        id="prazo"
        valor={valor}
        hoje={() => HOJE}
        aoMudar={(v) => {
          setValor(v);
          aoMudar?.(v);
        }}
      />
    );
  }

  it("lê e escreve AAAA-MM-DD e recusa data inexistente", () => {
    expect(lerData("2027-03-09")).toEqual({ a: 2027, m: 2, d: 9 });
    expect(lerData("2027-02-30")).toBeNull();
    expect(lerData("09/03/2027")).toBeNull();
    expect(paraIso({ a: 2027, m: 0, d: 5 })).toBe("2027-01-05");
  });

  it("abre no mês do valor, em português, marca hoje e escolhe um dia", async () => {
    const mudou: string[] = [];
    tela = montar();
    await tela.render(<Exemplo inicial="2027-03-20" aoMudar={(v) => mudou.push(v)} />);
    const gatilho = document.getElementById("prazo") as HTMLButtonElement;
    expect(gatilho.textContent).toContain("20/03/2027");
    await clicar(gatilho);
    expect(document.querySelector("[role='dialog']")?.textContent).toContain("março de 2027");
    expect(document.querySelector("[aria-current='date']")?.getAttribute("aria-label")).toBe("10 de março de 2027, hoje");
    expect(document.querySelector("[aria-selected='true'] button")?.getAttribute("aria-label")).toBe("20 de março de 2027");
    const dia = [...document.querySelectorAll("[role='gridcell'] button")].find(
      (b) => b.getAttribute("aria-label") === "15 de março de 2027",
    );
    await clicar(dia);
    expect(mudou).toEqual(["2027-03-15"]);
    expect(gatilho.textContent).toContain("15/03/2027");
    expect(document.querySelector("[role='dialog']")).toBeNull();
    expect(document.activeElement).toBe(gatilho);
  });

  it("a semana começa na segunda-feira: cabeçalho, primeira célula, Home e End", async () => {
    tela = montar();
    await tela.render(<Exemplo inicial="2027-04-15" />); // quinta-feira; 1º de abril de 2027 é quinta
    await clicar(document.getElementById("prazo"));
    const cabecalho = [...document.querySelectorAll("[role='columnheader'] .sr-only")].map((c) => c.textContent);
    expect(cabecalho).toEqual(["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"]);
    const celulas = [...document.querySelectorAll("[role='gridcell'] button")];
    expect(celulas).toHaveLength(42);
    expect(celulas[0]?.getAttribute("aria-label")).toBe("29 de março de 2027"); // a segunda que abre a semana do dia 1º
    const painel = document.querySelector("[role='dialog']") as HTMLElement;
    await tecla(painel, "Home");
    expect(document.querySelector("button[tabindex='0']")?.getAttribute("aria-label")).toBe("12 de abril de 2027");
    await tecla(painel, "End");
    expect(document.querySelector("button[tabindex='0']")?.getAttribute("aria-label")).toBe("18 de abril de 2027");
    await tecla(painel, "End"); // já é domingo: fica
    expect(document.querySelector("button[tabindex='0']")?.getAttribute("aria-label")).toBe("18 de abril de 2027");
  });

  it("navega o mês pelos botões e pelo teclado; Hoje e Limpar funcionam", async () => {
    const mudou: string[] = [];
    tela = montar();
    await tela.render(<Exemplo inicial="2027-03-20" aoMudar={(v) => mudou.push(v)} />);
    await clicar(document.getElementById("prazo"));
    await clicar(document.querySelector("[aria-label='Próximo mês']"));
    expect(document.querySelector("[role='dialog']")?.textContent).toContain("abril de 2027");
    await clicar(document.querySelector("[aria-label='Mês anterior']"));
    await clicar(document.querySelector("[aria-label='Mês anterior']"));
    expect(document.querySelector("[role='dialog']")?.textContent).toContain("fevereiro de 2027");
    // Teclado: PageDown avança um mês a partir do dia em foco.
    const painel = document.querySelector("[role='dialog']") as HTMLElement;
    await tecla(painel, "PageDown");
    expect(painel.textContent).toContain("março de 2027");
    await tecla(painel, "ArrowRight");
    expect(document.querySelector("button[tabindex='0']")?.getAttribute("aria-label")).toBe("21 de março de 2027");

    const botoes = [...document.querySelectorAll("[role='dialog'] button")];
    await clicar(botoes.find((b) => b.textContent === "Hoje"));
    expect(mudou.at(-1)).toBe("2027-03-10");

    await clicar(document.getElementById("prazo"));
    await clicar([...document.querySelectorAll("[role='dialog'] button")].find((b) => b.textContent === "Limpar"));
    expect(mudou.at(-1)).toBe("");
    expect(document.getElementById("prazo")?.textContent).toContain("Sem data");
  });

  it("sem lugar embaixo (fim da área rolável), o calendário abre para cima; com lugar, abre embaixo", async () => {
    const altura = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, value: 300 });
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    const retangulo = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
    try {
      tela = montar();
      await tela.render(<Exemplo />);
      const gatilho = document.getElementById("prazo") as HTMLButtonElement;
      rect.mockReturnValue(retangulo(540, 570)); // a janela tem 768px de altura no happy-dom: sobram ~200 embaixo
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });
      await clicar(gatilho);
      expect(document.querySelector("[role='dialog']")?.className).toContain("bottom-full");
      await clicar(gatilho); // fecha
      rect.mockReturnValue(retangulo(20, 50));
      await clicar(gatilho);
      expect(document.querySelector("[role='dialog']")?.className).toContain("top-full");
      expect(document.querySelector("[role='dialog'] p")?.className).toContain("first-letter:uppercase");
      expect(document.querySelector("[role='dialog'] p")?.className).not.toContain("capitalize");
      // Falta lugar embaixo, mas em cima também não cabe o painel (300px): abre embaixo, onde a área rolável alcança.
      await clicar(gatilho); // fecha
      rect.mockReturnValue(retangulo(200, 230));
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 400 });
      await clicar(gatilho);
      expect(document.querySelector("[role='dialog']")?.className).toContain("top-full");
    } finally {
      rect.mockRestore();
      if (altura) Object.defineProperty(HTMLElement.prototype, "offsetHeight", altura);
    }
  });

  it("Esc fecha só o calendário e devolve o foco", async () => {
    tela = montar();
    await tela.render(<Exemplo />);
    const gatilho = document.getElementById("prazo") as HTMLButtonElement;
    await clicar(gatilho);
    await tecla(document.querySelector("[role='dialog']") as HTMLElement, "Escape");
    expect(document.querySelector("[role='dialog']")).toBeNull();
    expect(document.activeElement).toBe(gatilho);
  });
});

describe("Dialog como gaveta lateral", () => {
  it("desliza da direita por classe (gaveta), ocupa a altura toda e fecha pelo véu", async () => {
    let fechou = 0;
    tela = montar();
    await tela.render(
      <Dialog aberto aoFechar={() => (fechou += 1)} titulo="Card" variante="gaveta" tamanho="largo">
        conteúdo
      </Dialog>,
    );
    const dialogo = document.querySelector("dialog") as HTMLDialogElement;
    expect(dialogo.open).toBe(true);
    expect(dialogo.className).toContain("gaveta");
    expect(dialogo.className).toContain("h-dvh");
    expect(dialogo.className).toContain("ml-auto");
    expect(dialogo.className).not.toContain("abre-suave");
    expect(dialogo.hasAttribute("style")).toBe(false);
    await act(async () => {
      dialogo.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      dialogo.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }); // pointerdown e click no véu
    expect(fechou).toBe(1);
    await clicar(document.querySelector("dialog button[aria-label='Fechar']"));
    expect(fechou).toBe(2);
  });

  it("o modal central continua como era", async () => {
    tela = montar();
    await tela.render(
      <Dialog aberto aoFechar={() => undefined} titulo="Novo">
        x
      </Dialog>,
    );
    const dialogo = document.querySelector("dialog") as HTMLDialogElement;
    expect(dialogo.className).toContain("abre-suave");
    expect(dialogo.className).not.toContain("gaveta");
  });
});

describe("Avisos (toast)", () => {
  function Disparo() {
    const { avisar } = useAvisos();
    return (
      <>
        <button id="ok" onClick={() => avisar("Alterações salvas")} />
        <button id="erro" onClick={() => avisar("Não salvou", "erro")} />
      </>
    );
  }

  it("mostra o aviso com o tipo, anuncia em região aria-live polite e some sozinho", async () => {
    vi.useFakeTimers();
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <Disparo />
      </ProvedorAvisos>,
    );
    await clicar(document.getElementById("ok"));
    await act(async () => void vi.advanceTimersByTime(50));
    const aviso = document.querySelector("[data-aviso='sucesso']");
    expect(aviso?.textContent).toBe("Alterações salvas");
    expect(aviso?.className).toContain("aviso-animado");
    const regiao = document.querySelector("[aria-live='polite']");
    expect(regiao?.getAttribute("role")).toBe("status");
    expect(regiao?.textContent).toBe("Alterações salvas");
    expect(document.querySelectorAll("[style]")).toHaveLength(0);

    await clicar(document.getElementById("erro"));
    expect(document.querySelector("[data-aviso='erro']")?.textContent).toBe("Não salvou");

    await act(async () => void vi.advanceTimersByTime(DURACAO_AVISO_MS + 10));
    expect(document.querySelector("[data-estado='saindo']")).not.toBeNull(); // esmaece primeiro
    await act(async () => void vi.advanceTimersByTime(300));
    expect(document.querySelector("[data-aviso]")).toBeNull();
  });

  it("sem o provedor, avisar não quebra nada", async () => {
    tela = montar();
    await tela.render(<Disparo />);
    await clicar(document.getElementById("ok"));
    expect(document.querySelector("[data-aviso]")).toBeNull();
  });
});

describe("Paleta de comandos (Ctrl+K)", () => {
  it("normaliza acento e exige todas as palavras", () => {
    expect(normalizar("Atribuição")).toBe("atribuicao");
    const lista: Comando[] = [
      { id: "1", rotulo: "Ir para a Tabela", grupo: "Ir para", palavras: "lista", executar: () => undefined },
      { id: "2", rotulo: "Alternar para o tema escuro", grupo: "Tela", executar: () => undefined },
    ];
    expect(filtrarComandos(lista, "").map((c) => c.id)).toEqual(["1", "2"]);
    expect(filtrarComandos(lista, "tabela").map((c) => c.id)).toEqual(["1"]);
    expect(filtrarComandos(lista, "TEMA esc").map((c) => c.id)).toEqual(["2"]);
    expect(filtrarComandos(lista, "lista").map((c) => c.id)).toEqual(["1"]); // palavra de apoio
    expect(filtrarComandos(lista, "xyz")).toEqual([]);
  });

  it("CK-01: grupos na ordem Ações, Ir para, Áreas, Cards; Cards só com 2+ caracteres e no máximo 8", () => {
    const nada = () => undefined;
    const cards = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, rotulo: `Ofício ${i}`, grupo: "Cards", executar: nada }));
    const lista: Comando[] = [
      ...cards,
      { id: "a1", rotulo: "Área: Atendimento", grupo: "Áreas", executar: nada },
      { id: "ir", rotulo: "Ir para o Quadro", grupo: "Ir para", executar: nada },
      { id: "novo", rotulo: "Novo card", grupo: "Ações", executar: nada },
    ];
    expect(prepararComandos(lista, "").map((c) => c.id)).toEqual(["novo", "ir", "a1"]);
    expect(prepararComandos(lista, "o").some((c) => c.grupo === "Cards")).toBe(false); // 1 caractere não basta
    const achados = prepararComandos(lista, "of");
    expect(achados.map((c) => c.grupo)).toEqual(Array(8).fill("Cards")); // só os cards casam, no máximo 8
    const todos = prepararComandos([...lista, { id: "of", rotulo: "Abrir ofício", grupo: "Ações", executar: nada }], "of");
    expect(todos[0]?.id).toBe("of");
    expect(todos.filter((c) => c.grupo === "Cards")).toHaveLength(8);
    expect(todos.at(-1)?.grupo).toBe("Cards");
  });

  function Tela({ aoExecutar }: { aoExecutar: (id: string) => void }) {
    const comandos = useMemo<Comando[]>(
      () => [
        { id: "tabela", rotulo: "Ir para a Tabela", grupo: "Ir para", executar: () => aoExecutar("tabela") },
        { id: "tema", rotulo: "Alternar tema", grupo: "Tela", atalho: "Ctrl T", executar: () => aoExecutar("tema") },
        { id: "card", rotulo: "Ligar para a secretaria", grupo: "Cards", executar: () => aoExecutar("card") },
      ],
      [aoExecutar],
    );
    useRegistrarComandos("teste", comandos);
    return <PaletaComandos />;
  }

  it("Ctrl+K abre e fecha; setas e Enter executam; Esc fecha; clicar executa", async () => {
    const feitos: string[] = [];
    const aoExecutar = (id: string) => feitos.push(id);
    tela = montar();
    await tela.render(
      <ProvedorShell>
        <button id="origem">origem</button>
        <Tela aoExecutar={aoExecutar} />
      </ProvedorShell>,
    );
    const dialogo = document.querySelector("dialog") as HTMLDialogElement;
    expect(dialogo.open).toBe(false);

    await tecla(document, "k", { ctrlKey: true });
    expect(dialogo.open).toBe(true);
    const entrada = dialogo.querySelector("input") as HTMLInputElement;
    expect(document.activeElement).toBe(entrada);
    // Sem busca, os Cards ficam de fora (CK-01): só as duas ações de navegação e de tela.
    expect(dialogo.querySelectorAll("[role='option']")).toHaveLength(2);
    expect(dialogo.textContent).toContain("Ctrl T"); // dica de atalho

    // Todo comando leva um ícone de 16 px (o do grupo, quando o comando não traz o seu).
    for (const o of dialogo.querySelectorAll("[role='option']")) expect(o.querySelector("svg")?.getAttribute("width")).toBe("16");
    await tecla(entrada, "ArrowDown");
    await tecla(entrada, "Enter"); // segunda opção
    expect(feitos).toEqual(["tema"]);
    expect(dialogo.open).toBe(false);

    await tecla(document, "k", { metaKey: true }); // Cmd+K também
    expect(dialogo.open).toBe(true);
    await digitarTexto(dialogo.querySelector("input") as HTMLInputElement, "secretaria");
    const opcoes = dialogo.querySelectorAll("[role='option']");
    expect(opcoes).toHaveLength(1);
    await clicar(opcoes[0]);
    expect(feitos).toEqual(["tema", "card"]);

    await tecla(document, "k", { ctrlKey: true });
    expect(dialogo.open).toBe(true);
    await act(async () => {
      dialogo.dispatchEvent(new Event("cancel", { cancelable: true })); // Esc
    });
    expect(dialogo.open).toBe(false);
  });

  it("sem resultado mostra 'Nada encontrado.'", async () => {
    tela = montar();
    await tela.render(
      <ProvedorShell>
        <Tela aoExecutar={() => undefined} />
      </ProvedorShell>,
    );
    await tecla(document, "k", { ctrlKey: true });
    await digitarTexto(document.querySelector("dialog input") as HTMLInputElement, "zzzz");
    expect(document.querySelector("dialog")?.textContent).toContain("Nada encontrado.");
  });
});

describe("Shell: sidebar única", () => {
  const cliques: string[] = [];
  const GRUPOS: GrupoMenu[] = [
    { titulo: "Comando", itens: [{ rotulo: "Central", href: "#/inicio", icone: Home }] },
    {
      titulo: "Operação",
      itens: [
        { rotulo: "Flow30", href: "#/mesa", icone: Columns3, atual: true },
        { rotulo: "Disk30", href: "#/disk", icone: Headset, contador: 7 },
      ],
    },
    {
      titulo: "Equipe & configurações",
      itens: [
        { rotulo: "Chat da equipe", icone: MessagesSquare, aoClicar: () => cliques.push("chat") },
        { rotulo: "Etiquetas", icone: Palette, aoClicar: () => cliques.push("etiquetas") },
      ],
    },
  ];
  const ATALHOS: AtalhoMenu[] = [
    { rotulo: "+ Demanda", descricao: "Nova demanda", aoClicar: () => cliques.push("demanda") },
    { rotulo: "+ Protocolo", descricao: "Novo protocolo", aoClicar: () => cliques.push("protocolo") },
  ];

  function Pagina() {
    useTrecho("Chefia");
    return <p>conteúdo</p>;
  }

  function Casca({ filhos = <Pagina />, auto = false, largura = "padrao" }: { filhos?: ReactNode; auto?: boolean; largura?: "padrao" | "larga" | "cheia" }) {
    return (
      <ProvedorShell>
        <Shell
          temaEfetivo="claro"
          aoAlternarTema={() => undefined}
          comMenu
          largura={largura}
          recolherAuto={auto}
          titulo="Flow30 · Quadro"
          grupos={GRUPOS}
          atalhos={ATALHOS}
          chat={<button type="button">Chat</button>}
          sininho={<button type="button">Sino</button>}
          conta={<button type="button">Conta</button>}
        >
          {filhos}
        </Shell>
      </ProvedorShell>
    );
  }

  it("a sidebar é uma só: marca Base30 no topo, seções agrupadas e os atalhos no rodapé (sem cartão de perfil)", async () => {
    cliques.length = 0;
    tela = montar();
    await tela.render(<Casca />);
    expect(document.querySelectorAll("aside")).toHaveLength(1);
    const menu = document.querySelector("aside") as HTMLElement;
    // Só a marca Base30 no topo (e nenhuma logo de módulo).
    expect(menu.querySelector("a[href='#/inicio'][aria-label^='Ir para a Central']")).not.toBeNull();
    expect(menu.querySelectorAll("svg[role='img']")).toHaveLength(0);
    expect(menu.textContent).not.toContain("Flow30 |");
    expect([...menu.querySelectorAll("ul[aria-label]")].map((u) => u.getAttribute("aria-label"))).toEqual([
      "Comando",
      "Operação",
      "Equipe & configurações",
      "Atalhos rápidos",
    ]);
    // Link de verdade com aria-current="page"; Disk30 com o selo de pendentes; os outros itens são botões.
    expect(menu.querySelector("a[href='#/mesa']")?.getAttribute("aria-current")).toBe("page");
    expect(menu.querySelector("a[href='#/disk'] [data-contador]")?.textContent).toBe("7");
    await clicar([...menu.querySelectorAll("button")].find((b) => b.textContent?.includes("Chat da equipe")));
    await clicar([...menu.querySelectorAll("button")].find((b) => b.textContent?.includes("Etiquetas")));
    await clicar(menu.querySelector("button[aria-label='Nova demanda']"));
    await clicar(menu.querySelector("button[aria-label='Novo protocolo']"));
    expect(cliques).toEqual(["chat", "etiquetas", "demanda", "protocolo"]);
    expect(menu.textContent).not.toContain("Em breve");
    expect(menu.querySelector("button[aria-label^='Abrir o perfil']")).toBeNull(); // o perfil mora só na conta da topbar
  });

  it("recolhe de 232px para 64px pelo botão da borda e por Ctrl+B: só o ícone B da marca, sem perder os nomes", async () => {
    tela = montar();
    await tela.render(<Casca />);
    const menu = document.querySelector("aside") as HTMLElement;
    expect(menu.className).toContain("largura-menu");
    expect(menu.className).not.toContain("largura-menu-curto");
    expect(menu.textContent).toContain("Base");
    const recolher = document.querySelector("[aria-label='Recolher o menu (Ctrl B)']");
    expect(recolher?.getAttribute("aria-expanded")).toBe("true");
    expect(menu.contains(recolher)).toBe(false); // o botão fica na borda, fora do <aside> que corta o conteúdo
    await clicar(recolher);
    expect(menu.className).toContain("largura-menu-curto");
    // Recolhida: só o ícone quadrado "B" (svg com nome acessível), sem o texto "Base30" cortado nem repetido.
    expect(menu.querySelectorAll("a[aria-label^='Ir para a Central'] svg[role='img'][aria-label='Base30']")).toHaveLength(1);
    expect(menu.querySelector("a[aria-label^='Ir para a Central']")?.textContent).toBe("");
    const item = menu.querySelector("a[href='#/mesa']") as HTMLElement;
    expect(item.querySelector(".sr-only")?.textContent).toBe("Flow30"); // o nome continua lá
    expect(item.hasAttribute("data-rotulo")).toBe(false); // a dica agora é a primitiva Dica
    expect(item.hasAttribute("title")).toBe(false);
    expect(menu.textContent).not.toContain("Demanda"); // os atalhos viram só ícones (nome no aria-label)
    expect(menu.querySelector("button[aria-label='Nova demanda']")).not.toBeNull();
    expect(menu.querySelector("ul[aria-label='Atalhos rápidos']")?.className).toContain("flex-col"); // recolhida, empilham
    expect(document.querySelector("[aria-label='Expandir o menu (Ctrl B)']")).not.toBeNull();

    await tecla(document, "b", { ctrlKey: true });
    expect(menu.className).not.toContain("largura-menu-curto");
    await tecla(document, "b", { ctrlKey: true });
    expect(menu.className).toContain("largura-menu-curto");
  });

  it("PR #65: a seta da sidebar mora num contêiner sticky da altura da tela e não sobe com a rolagem da página", async () => {
    tela = montar();
    await tela.render(<Casca />);
    const seta = document.querySelector("[aria-label='Recolher o menu (Ctrl B)']") as HTMLElement;
    const fixo = seta.closest("[data-seta-fixa]") as HTMLElement;
    expect(fixo.className).toContain("sticky");
    expect(fixo.className).toContain("top-0");
    expect(fixo.className).toContain("z-30"); // acima da topbar (z-20): o sticky cria contexto de empilhamento, o z da seta fica preso nele
    expect(fixo.className).toContain("h-screen");
    expect(fixo.querySelector("aside")).not.toBeNull(); // a seta e a sidebar andam juntas
    expect(seta.parentElement?.classList.contains("sticky")).toBe(true);
  });

  it("PR #65: recolherAuto recolhe a sidebar (só ícones), deixa expandir à mão e restaura o estado anterior ao sair", async () => {
    tela = montar();
    await tela.render(<Casca auto={false} />);
    const menu = () => document.querySelector("aside") as HTMLElement;
    expect(menu().className).not.toContain("largura-menu-curto");
    await tela.render(<Casca auto />);
    expect(menu().className).toContain("largura-menu-curto");
    await clicar(document.querySelector("[aria-label='Expandir o menu (Ctrl B)']")); // manual
    expect(menu().className).not.toContain("largura-menu-curto");
    await tela.render(<Casca auto={false} />);
    expect(menu().className).not.toContain("largura-menu-curto"); // voltou ao que era antes de entrar
  });

  it("PR #65: largura 'cheia' tira padding e max-w do <main> e trava a rolagem na viewport", async () => {
    tela = montar();
    await tela.render(<Casca largura="cheia" />);
    const main = document.querySelector("main") as HTMLElement;
    expect(main.className).toContain("overflow-hidden");
    expect(main.className).toContain("p-0");
    expect(main.className).not.toContain("max-w");
    expect(main.className).not.toContain("px-4");
  });

  it("Ctrl+B não recolhe enquanto a pessoa digita num campo", async () => {
    tela = montar();
    await tela.render(<Casca filhos={<input id="campo" />} />);
    await tecla(document.getElementById("campo") as HTMLElement, "b", { ctrlKey: true });
    expect(document.querySelector("aside")?.className).not.toContain("largura-menu-curto");
  });

  it("topbar limpa: título à esquerda, seletor de tema centralizado, busca, chat, sino e conta à direita (sem logos nem pílulas)", async () => {
    function Gatilho() {
      const { paletaAberta } = useShell();
      return <output id="estado">{String(paletaAberta)}</output>;
    }
    tela = montar();
    await tela.render(<Casca filhos={<Gatilho />} />);
    const cabecalho = document.querySelector("header") as HTMLElement;
    expect(cabecalho.querySelector("[data-titulo-pagina]")?.textContent).toBe("Flow30 · Quadro");
    expect(cabecalho.querySelector("svg[role='img']")).toBeNull(); // nenhuma logo repetida na topbar
    expect(cabecalho.querySelector("nav")).toBeNull(); // sem pílulas de produtos nem de visões
    // Centro: só o seletor segmentado Claro | Escuro (o lugar que a pessoa prefere); direita: busca, chat, sino e conta (sem o tema).
    const centro = cabecalho.querySelector("[data-zona='centro']") as HTMLElement;
    expect([...centro.querySelectorAll("[role='radio']")].map((b) => b.getAttribute("aria-label"))).toEqual(["Escuro", "Claro"]); // lua à esquerda, sol à direita
    expect(centro.querySelector("[role='radio'][aria-checked='true']")?.getAttribute("aria-label")).toBe("Claro");
    const dir = cabecalho.querySelector("[data-zona='direita']") as HTMLElement;
    expect(dir.querySelector("[role='radiogroup']")).toBeNull();
    const direita = dir.textContent ?? "";
    expect(direita.indexOf("Chat")).toBeLessThan(direita.indexOf("Sino"));
    expect(direita.indexOf("Sino")).toBeLessThan(direita.indexOf("Conta"));
    expect(cabecalho.className).toContain("lg:grid-cols-[1fr_auto_1fr]"); // o centro fica no meio da barra de verdade
    expect(document.getElementById("estado")?.textContent).toBe("false");
    expect(cabecalho.querySelector("[aria-label='Abrir busca rápida de comandos']")).not.toBeNull();
    await tecla(document, "k", { ctrlKey: true });
    expect(document.getElementById("estado")?.textContent).toBe("true");
  });

  it("PR #83: o filete do item ativo é uma barra reta (span absoluto, rounded-full), não um border-l que vira \"(\"", async () => {
    tela = montar();
    await tela.render(<Casca />);
    const ativo = document.querySelector("aside a[aria-current='page']") as HTMLElement;
    const filete = ativo.querySelector("[data-filete]") as HTMLElement;
    expect(filete).not.toBeNull();
    expect(filete.className).toContain("absolute");
    expect(filete.className).toContain("rounded-full");
    expect(filete.className).toContain("bg-acento");
    expect(filete.className).toContain("w-[3px]");
    expect(ativo.className).not.toMatch(/\bborder-l/); // sem borda esquerda acompanhando o raio do botão
    // Só o item ativo tem filete.
    expect(document.querySelectorAll("aside [data-filete]")).toHaveLength(1);
  });

  it("PR #83: os atalhos ficam lado a lado numa linha só (um botão por atalho) e respeitam a gaveta do celular", async () => {
    tela = montar();
    await tela.render(<Casca />);
    const linha = document.querySelector("aside ul[aria-label='Atalhos rápidos']") as HTMLElement;
    expect(linha.className).toContain("flex");
    expect(linha.className).not.toContain("flex-col");
    expect([...linha.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual(["Demanda", "Protocolo"]);
    expect([...linha.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual(["Nova demanda", "Novo protocolo"]);
    expect(linha.querySelector("button")?.hasAttribute("title")).toBe(false); // dica pela primitiva Dica, nunca `title=`
  });

  it("o seletor de tema do centro da topbar só troca ao clicar no tema que não está em uso", async () => {
    const trocas = vi.fn();
    tela = montar();
    await tela.render(
      <ProvedorShell>
        <Shell temaEfetivo="claro" aoAlternarTema={trocas} comMenu>
          x
        </Shell>
      </ProvedorShell>,
    );
    await clicar(document.querySelector("[role='radio'][aria-label='Claro']"));
    expect(trocas).not.toHaveBeenCalled();
    await clicar(document.querySelector("[role='radio'][aria-label='Escuro']"));
    expect(trocas).toHaveBeenCalledTimes(1);
  });

  it("no celular o menu abre numa gaveta (dialog) e fecha ao navegar", async () => {
    tela = montar();
    await tela.render(<Casca filhos="x" />);
    const gaveta = document.querySelector("dialog") as HTMLDialogElement;
    expect(gaveta.className).toContain("gaveta-esquerda");
    expect(gaveta.open).toBe(false);
    expect(gaveta.querySelector("nav a")).toBeNull(); // sem itens duplicados enquanto fechada
    await clicar(document.querySelector("[aria-label='Abrir o menu']"));
    expect(gaveta.open).toBe(true);
    const link = [...gaveta.querySelectorAll("nav a")].find((a) => a.textContent?.includes("Central"));
    expect(link).toBeDefined();
    await clicar(link);
    expect(gaveta.open).toBe(false);
  });

  it("o acento nunca vira texto fino: o item ativo usa filete e fundo escuro; o menu não tem item morto", async () => {
    tela = montar();
    await tela.render(<Casca filhos="x" />);
    const ativo = document.querySelector("aside a[aria-current='page']") as HTMLElement;
    expect(ativo.querySelector("[data-filete]")?.className).toContain("bg-acento");
    expect(ativo.className).toContain("bg-menu-ativo");
    expect(document.querySelectorAll("aside [aria-disabled='true']")).toHaveLength(0);
    expect(document.querySelector("aside")?.textContent).not.toContain("Em breve");
    expect(document.querySelector("aside")?.textContent).not.toContain("Quem sou eu");
  });

  it("sem sessão (sem menu) não há sidebar: só a marca e o tema na topbar", async () => {
    tela = montar();
    await tela.render(
      <ProvedorShell>
        <Shell temaEfetivo="claro" aoAlternarTema={() => undefined}>
          x
        </Shell>
      </ProvedorShell>,
    );
    expect(document.querySelector("aside")).toBeNull();
    expect(document.querySelector("header a[href='#/inicio']")).not.toBeNull();
  });

  it("seletor de módulos (AppSwitcher): lista o Flow30, o Disk30, o CRM30 e o Fiscal30 ativos e os 2 módulos planejados, desativados", async () => {
    tela = montar();
    await tela.render(<AppSwitcher />);
    const botao = document.querySelector("button[aria-label='Módulos do Base30']") as HTMLButtonElement;
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    await clicar(botao);
    expect(botao.getAttribute("aria-expanded")).toBe("true");
    const painel = document.getElementById(botao.getAttribute("aria-controls") ?? "") as HTMLElement;
    expect(painel.className).toContain("surge-popover");
    const ativos = [...painel.querySelectorAll("a")];
    expect(ativos).toHaveLength(4);
    expect(ativos[0]?.textContent).toContain("Flow30");
    expect(ativos[1]?.textContent).toContain("Disk30");
    expect(ativos[2]?.textContent).toContain("CRM30");
    expect(ativos[3]?.textContent).toContain("Fiscal30");
    expect(ativos[3]?.getAttribute("href")).toBe("#/fiscal");
    const futuros = [...painel.querySelectorAll("[aria-disabled='true']")];
    expect(futuros.map((f) => f.textContent)).toEqual([
      expect.stringContaining("Radar30"),
      expect.stringContaining("Eixo30"),
    ]);
    for (const f of futuros) {
      expect(f.tagName).toBe("SPAN"); // sem link e sem foco: nenhuma rota quebrada
      expect(f.textContent).toContain("Em breve");
    }
    await tecla(painel, "Escape");
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(botao);
    await clicar(botao);
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(botao.getAttribute("aria-expanded")).toBe("false"); // clique fora fecha
  });
});

describe("Painel Temas", () => {
  it("modo e paleta são grupos de rádio nativos; escolher chama na hora e Esc fecha", async () => {
    const escolhas: string[] = [];
    let fechou = 0;
    tela = montar();
    await tela.render(
      <PainelTemas
        escolha="sistema"
        paleta="marinho"
        aoMudarEscolha={(e) => escolhas.push(`modo:${e}`)}
        aoMudarPaleta={(p) => escolhas.push(`paleta:${p}`)}
        aoFechar={() => (fechou += 1)}
      />,
    );
    const dialogo = document.querySelector("dialog") as HTMLDialogElement;
    expect(dialogo.open).toBe(true);
    expect(dialogo.textContent).toContain("Temas");
    const grupos = [...dialogo.querySelectorAll("fieldset")];
    expect(grupos.map((g) => g.querySelector("legend")?.textContent)).toEqual(["Modo", "Paleta do Flow30"]);
    const radios = (g: Element) => [...g.querySelectorAll<HTMLInputElement>("input[type='radio']")];
    expect(radios(grupos[0] as Element).map((r) => r.value)).toEqual(["claro", "escuro", "sistema"]);
    expect(radios(grupos[0] as Element).find((r) => r.checked)?.value).toBe("sistema");
    expect(radios(grupos[1] as Element).map((r) => r.value)).toEqual(["marinho", "floresta", "grafite", "novo"]);
    expect(radios(grupos[1] as Element).find((r) => r.checked)?.value).toBe("marinho");
    expect(dialogo.textContent).toContain("Costenaro Marinho");
    expect(dialogo.textContent).toContain("Costenaro Floresta");
    expect(dialogo.textContent).toContain("Grafite");
    expect(dialogo.textContent).toContain("NOVO");
    expect(dialogo.textContent).toContain("Laranja sobre azul-profundo e branco");
    // Amostra de 3 faixas por paleta (base, acento e superfície), só com classes de token.
    const amostras = dialogo.querySelectorAll("fieldset:nth-of-type(2) label > span[aria-hidden='true']");
    expect(amostras).toHaveLength(4);
    for (const a of amostras) expect(a.querySelectorAll(":scope > span")).toHaveLength(3);
    await clicar(radios(grupos[0] as Element).find((r) => r.value === "escuro"));
    await clicar(radios(grupos[1] as Element).find((r) => r.value === "grafite"));
    expect(escolhas).toEqual(["modo:escuro", "paleta:grafite"]);
    expect(dialogo.querySelectorAll("[style]")).toHaveLength(0);
    await act(async () => dialogo.dispatchEvent(new Event("cancel", { cancelable: true })));
    expect(fechou).toBe(1);
  });
});

describe("Quadro controlado pelo menu lateral", () => {
  const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true, gere_etiquetas: true });
  const FISC = area({ id: AREA_FISC, codigo: "fiscalizacao", nome: "Fiscalização" });

  it("a barra fica enxuta: sem alternador Quadro | Tabela, com o seletor de área sempre no cabeçalho e sem 'Gerenciar etiquetas' duplicado", async () => {
    const cliente = clienteFalso({ areas: async () => ok([ATEND, FISC]) });
    const trocas: string[] = [];
    const geriu: boolean[] = [];
    tela = montar();
    await tela.render(
      <Quadro
        cliente={cliente}
        usuarioId="u"
        modo="quadro"
        aoMudarModo={() => undefined}
        areas={[ATEND, FISC]}
        areaId={AREA_ATEND}
        aoMudarArea={(id) => trocas.push(id)}
        gerindo={false}
        aoMudarGerindo={(b) => geriu.push(b)}
      />,
    );
    await esperar();
    // O Quadro não pede as áreas de novo: o menu já as carregou.
    expect(cliente.areas).not.toHaveBeenCalled();
    expect(tela.caixa.querySelector("[role='group'][aria-label='Visão']")).toBeNull();
    expect(tela.caixa.querySelector("h1")?.className).toContain("sr-only");
    expect(tela.caixa.querySelector("h1")?.textContent).toBe("Flow30: Atendimento");
    // O seletor de área mora sempre no cabeçalho do Flow30 (as áreas saíram do menu lateral).
    expect(document.getElementById("area")).not.toBeNull();
    // Barra: busca, Filtrar, total e Novo card.
    expect(tela.caixa.querySelector("input[type='search']")).not.toBeNull();
    expect(botao(tela.caixa, "Filtrar")).toBeDefined();
    expect(botao(tela.caixa, "Novo card")).toBeDefined();
    // O painel Filtrar não repete o "Gerenciar etiquetas" (a gestão fica no menu lateral).
    await clicar(botao(tela.caixa, "Filtrar"));
    expect(document.body.textContent).not.toContain("Gerenciar etiquetas");
    expect(trocas).toEqual([]);
    expect(geriu).toEqual([]);
  });

  it("a gestão de etiquetas abre pelo estado de fora (item Etiquetas do menu)", async () => {
    const cliente = clienteFalso({ areas: async () => ok([ATEND]), cards: async () => pagina([]) });
    tela = montar();
    await tela.render(
      <Quadro cliente={cliente} usuarioId="u" modo="quadro" aoMudarModo={() => undefined} areas={[ATEND]} areaId={AREA_ATEND} aoMudarArea={() => undefined} gerindo aoMudarGerindo={() => undefined} />,
    );
    await esperar();
    expect(document.querySelector("dialog[open]")).not.toBeNull();
    expect(document.querySelector("dialog[open]")?.textContent?.toLowerCase()).toContain("etiquetas");
  });
});
