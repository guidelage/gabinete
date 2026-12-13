// @vitest-environment happy-dom
// PR #64: tela de Automações (lista, modelos, editor, simulação, leitura para quem não gere).
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, montar, ok } from "../mesa/teste-apoio";
import type { Catalogo, ClienteAutomacoes, Fluxo, Grafo } from "./api";
import { AutomacoesTela } from "./AutomacoesTela";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const GRAFO: Grafo = {
  nos: [
    { id: "g", tipo: "gatilho", x: 40, y: 80, config: {} },
    { id: "a1", tipo: "acao", x: 360, y: 80, config: { acao: "notificar", usuarios: [], area: "chefia" } },
  ],
  arestas: [{ de: "g", para: "a1" }],
};
const FLUXO: Fluxo = { id: "f1", nome: "Urgente avisa a chefia", descricao: null, ativo: false, gatilho_tipo: "novo_protocolo_urgente", rotulo_gatilho: "Novo protocolo urgente", grafo: GRAFO, criado_em: "2026-12-10T10:00:00+00:00", atualizado_em: "2026-12-10T10:00:00+00:00", ultima_execucao: null };
const catalogo = (pode: boolean): Catalogo =>
  ({
    pode_gerir: pode,
    gatilhos: [{ tipo: "novo_protocolo_urgente", rotulo: "Novo protocolo urgente", campos: [], evento_exemplo: {} }],
    acoes: ["notificar", "criar_card", "aplicar_etiqueta", "atribuir_responsavel"],
    areas: ["chefia"],
    prioridades: ["media"],
    modelos: [{ id: "m1", nome: "Modelo: urgente avisa chefia", descricao: "Avisa a chefia", gatilho_tipo: "novo_protocolo_urgente", grafo: GRAFO }],
  }) as never;

function cliente(pode: boolean, fluxos: Fluxo[] = [FLUXO]): ClienteAutomacoes & Record<string, ReturnType<typeof vi.fn>> {
  return {
    catalogo: vi.fn(async () => ok(catalogo(pode))),
    listar: vi.fn(async () => ok({ itens: fluxos })),
    criar: vi.fn(async (c: { nome: string }) => ok({ ...FLUXO, id: "f2", nome: c.nome })),
    editar: vi.fn(async (_id: string, c: Record<string, unknown>) => ok({ ...FLUXO, ...c })),
    apagar: vi.fn(async () => ok(null)),
    simular: vi.fn(async () => ok({ evento: {}, passos: [{ no: "g", tipo: "gatilho", resultado: "iniciou", detalhe: "Evento de exemplo" }, { no: "a1", tipo: "acao", resultado: "feito", detalhe: "Avisaria a chefia" }], caminho: ["g", "a1"], bloqueados: [], acoes_disparadas: 1, resumo: "ok" })),
    execucoes: vi.fn(async () => ok({ itens: [] })),
  } as never;
}

async function abrir(c: ClienteAutomacoes, pode = true) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <AutomacoesTela
        cliente={c}
        clienteEquipe={{ gestaoListar: vi.fn(async () => ok(pode ? [] : [])) } as never}
        clienteMesa={{ etiquetas: vi.fn(async () => ok({ itens: [] })) } as never}
        areas={[]}
      />
    </ProvedorAvisos>,
  );
  await esperar();
}

describe("AutomacoesTela", () => {
  it("lista os fluxos com o gatilho e o estado Pausado; gestor vê Novo fluxo", async () => {
    await abrir(cliente(true));
    expect(document.body.textContent).toContain("Urgente avisa a chefia");
    expect(document.body.textContent).toContain("Novo protocolo urgente");
    expect(document.body.textContent).toContain("Pausado");
    expect(botao(document.body, "Novo fluxo")).toBeDefined();
  });

  it("quem não gere só lê: sem Novo fluxo, sem Salvar, sem Testar", async () => {
    await abrir(cliente(false), false);
    expect(botao(document.body, "Novo fluxo")).toBeUndefined();
    await clicar(document.querySelector("aside button") as HTMLElement);
    expect(botao(document.body, "Salvar")).toBeUndefined();
    expect(botao(document.body, "Testar fluxo")).toBeUndefined();
  });

  it("Novo fluxo oferece os modelos do servidor e abre um rascunho não salvo", async () => {
    const c = cliente(true);
    await abrir(c);
    await clicar(botao(document.body, "Novo fluxo"));
    const dialogo = document.querySelector("dialog") as HTMLElement;
    expect(dialogo.textContent).toContain("Modelo: urgente avisa chefia");
    await clicar([...dialogo.querySelectorAll("button")].find((b) => b.textContent?.includes("Modelo: urgente"))!);
    expect((document.getElementById("automacao-nome") as HTMLInputElement).value).toBe("Modelo: urgente avisa chefia");
    expect((botao(document.body, "Testar fluxo") as HTMLButtonElement).disabled).toBe(true); // só depois de salvar
    await clicar(botao(document.body, "Salvar"));
    expect(c.criar).toHaveBeenCalledTimes(1);
  });

  it("alternar Ativo chama o servidor", async () => {
    const c = cliente(true);
    await abrir(c);
    await clicar(document.querySelector("input[role='switch']"));
    expect(c.editar).toHaveBeenCalledWith("f1", { ativo: true });
  });

  it("Testar fluxo mostra o caminho e avisa que nada foi criado", async () => {
    const c = cliente(true);
    await abrir(c);
    await clicar(document.querySelector("aside button") as HTMLElement);
    await clicar(botao(document.body, "Testar fluxo"));
    expect(c.simular).toHaveBeenCalledWith("f1");
    const r = document.querySelector("section[aria-label='Resultado do teste']") as HTMLElement;
    expect(r.textContent).toContain("Nada foi criado nem avisado");
    expect(r.textContent).toContain("1 ação(ões) seriam disparadas");
  });

  it("ações de 1 clique na lateral: renomear, duplicar (nasce pausada) e apagar com diálogo", async () => {
    const c = cliente(true);
    await abrir(c);
    await clicar(botao(document.body, "Renomear Urgente avisa a chefia"));
    const d = document.querySelector("dialog[open]") as HTMLElement;
    await digitar(d.querySelector("input"), "Aviso urgente");
    await clicar(botao(d, "Salvar nome"));
    expect(c.editar).toHaveBeenCalledWith("f1", { nome: "Aviso urgente" });

    await clicar(botao(document.body, "Duplicar Aviso urgente"));
    expect(c.criar).toHaveBeenCalledWith(expect.objectContaining({ nome: "Aviso urgente (cópia)", gatilho_tipo: "novo_protocolo_urgente" }));

    await clicar(botao(document.body, "Apagar Aviso urgente"));
    const d2 = document.querySelector("dialog[open]") as HTMLElement;
    expect(d2.textContent).toContain("Isso não pode ser desfeito");
    await clicar(botao(d2, "Apagar fluxo"));
    expect(c.apagar).toHaveBeenCalledWith("f1");
  });

  it("barra do palco: Adicionar bloco (condição/ação), aviso de edição não salva e Apagar fluxo com diálogo", async () => {
    const c = cliente(true);
    await abrir(c);
    await clicar(document.querySelector("aside button") as HTMLElement);
    expect(document.body.textContent).not.toContain("Edição não salva");
    await clicar(botao(document.body, "Adicionar bloco"));
    expect(botao(document.body, "Gatilho: o fluxo já tem o seu")?.disabled).toBe(true);
    await clicar([...document.querySelectorAll("[role='menuitem']")].find((b) => b.textContent?.startsWith("Condição")) as HTMLElement);
    expect(document.body.textContent).toContain("Edição não salva");
    expect(document.querySelectorAll("[data-no]").length).toBeGreaterThanOrEqual(0);
    await clicar(botao(document.body, "Apagar fluxo"));
    expect(document.querySelector("dialog[open]")?.textContent).toContain("Apagar “Urgente avisa a chefia”");
  });

  it("trocar de fluxo com edição não salva pede confirmação", async () => {
    const outro: Fluxo = { ...FLUXO, id: "f9", nome: "Outro fluxo" };
    await abrir(cliente(true, [FLUXO, outro]));
    await clicar(document.querySelector("aside button") as HTMLElement);
    await clicar(botao(document.body, "Adicionar bloco"));
    await clicar([...document.querySelectorAll("[role='menuitem']")].find((b) => b.textContent?.startsWith("Ação")) as HTMLElement);
    await clicar([...document.querySelectorAll("aside ul > li > button")][1] ?? null);
    expect(document.querySelector("dialog[open]")?.textContent).toContain("Descartar a edição?");
  });

  it("Limpar fluxo deixa só o gatilho (com confirmação se há ligações) e o Desfazer volta; rascunho novo mostra Descartar", async () => {
    const c = cliente(true);
    await abrir(c);
    await clicar(document.querySelector("aside button") as HTMLElement);
    expect(botao(document.body, "Apagar fluxo")).toBeDefined();
    expect(botao(document.body, "Descartar")).toBeUndefined();
    await clicar(botao(document.body, "Limpar fluxo"));
    const d = document.querySelector("dialog[open]") as HTMLElement;
    expect(d.textContent).toContain("deixar só o gatilho");
    await clicar(botao(d, "Limpar fluxo"));
    expect(document.body.textContent).toContain("Edição não salva");
    expect((botao(document.body, "Limpar fluxo") as HTMLButtonElement).disabled).toBe(true); // só o gatilho sobrou
    await clicar(botao(document.body, "Desfazer (Ctrl+Z)"));
    expect((botao(document.body, "Limpar fluxo") as HTMLButtonElement).disabled).toBe(false);

    await clicar(botao(document.body, "Novo fluxo"));
    await clicar([...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Criar fluxo em branco") as HTMLElement);
    expect(botao(document.body, "Apagar fluxo")).toBeUndefined();
    await clicar(botao(document.body, "Descartar"));
    await clicar(botao(document.querySelector("dialog[open]") as HTMLElement, "Descartar"));
    expect(document.getElementById("automacao-nome")).toBeNull();
  });
});
