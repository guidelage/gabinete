// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, digitar, falha, montar, ok } from "../mesa/teste-apoio";
import type { ClienteEquipe, NoOrganograma } from "./api";
import { Organograma } from "./Organograma";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const DEP = id(1);
const CHEFE = id(2);
const COORD = id(3);
const ASSES = id(4);
const SOLTO = id(8);

const no = (n: Partial<NoOrganograma> & Pick<NoOrganograma, "id" | "nome">): NoOrganograma => ({
  handle: null,
  avatar_url: null,
  online: false,
  papel: "assessor",
  nivel: "N3",
  titulo_cargo: null,
  areas: [],
  gestor_id: null,
  ordem_organograma: 0,
  organograma_x: null,
  organograma_y: null,
  pode_mover: true,
  ...n,
});

const NOS: NoOrganograma[] = [
  no({ id: DEP, nome: "Gabriel Costenaro", papel: "deputado", nivel: "N1", pode_mover: false }),
  no({ id: CHEFE, nome: "Chefe de Gabinete", papel: "chefia", nivel: "N1", gestor_id: DEP, ordem_organograma: 1 }),
  no({ id: COORD, nome: "Coordenadora Atend.", papel: "coordenador", nivel: "N2", gestor_id: CHEFE, ordem_organograma: 1 }),
  no({ id: ASSES, nome: "Assessor Fiscalização", gestor_id: CHEFE, ordem_organograma: 2 }),
  no({ id: SOLTO, nome: "Pessoa Sem Gestor" }),
];

type C = ClienteEquipe & { [K in keyof ClienteEquipe]: ReturnType<typeof vi.fn> };
function cliente(p: Partial<Record<keyof ClienteEquipe, unknown>> = {}, podeEditar = true): C {
  return {
    organograma: vi.fn(async () => ok({ nos: NOS, pode_editar: podeEditar })),
    moverNoOrganograma: vi.fn(async () => ok({ nos: NOS, pode_editar: podeEditar })),
    posicionarOrganograma: vi.fn(async () => ok({ nos: NOS, pode_editar: podeEditar })),
    gestaoEditar: vi.fn(async () => ok({})),
    ...p,
  } as never;
}

async function render(c: C, abrir = vi.fn()) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <Organograma cliente={c} aoAbrirPessoa={abrir} />
    </ProvedorAvisos>,
  );
}

const menu = () => document.querySelector("[role='menu']");
const item = (acao: string) => menu()?.querySelector(`[data-acao='${acao}']`) as HTMLElement | null;
const palco = () => document.querySelector("[data-organograma='palco']") as HTMLElement;
const posicaoDe = (pid: string) => {
  const [x, y] = (document.querySelector(`[data-no='${pid}'] [data-posicao]`)?.getAttribute("data-posicao") ?? "").split(",").map(Number);
  return { x: x ?? NaN, y: y ?? NaN };
};
async function abrirMenu(pid: string) {
  await clicar(document.querySelector(`[data-menu-no='${pid}']`));
}
async function botaoDireito(alvo: Element, x = 400, y = 300) {
  await act(async () => {
    alvo.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y }));
  });
}
const idsDasOpcoes = () => [...document.querySelectorAll("[data-opcao-pessoa]")].map((e) => e.getAttribute("data-opcao-pessoa"));
async function ponteiro(alvo: EventTarget, tipo: "pointerdown" | "pointermove" | "pointerup", x: number, y: number) {
  await act(async () => {
    alvo.dispatchEvent(new MouseEvent(tipo, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
  });
}

describe("Organograma como grafo livre (PR #61)", () => {
  it("quem edita vê menu, ponto de ligação e Auto-organizar; quem só lê, não", async () => {
    await render(cliente());
    expect(document.querySelector(`[data-menu-no='${CHEFE}']`)).not.toBeNull();
    expect(document.querySelector(`[data-ponto-saida='${CHEFE}']`)).not.toBeNull();
    expect(document.querySelector("[data-acao-palco='auto-organizar']")).not.toBeNull();
    tela?.desmontar();
    document.body.innerHTML = "";
    await render(cliente({}, false));
    expect(document.querySelector("[data-menu-no]")).toBeNull();
    expect(document.querySelector("[data-ponto-saida]")).toBeNull();
    expect(document.querySelector("[data-acao-palco='auto-organizar']")).toBeNull();
    await botaoDireito(palco());
    expect(menu()).toBeNull(); // só-leitura: o botão direito é o do navegador
  });

  it("pinta a malha pontilhada que acompanha o pan e o zoom", async () => {
    await render(cliente());
    const padrao = document.querySelector("[data-organograma='malha'] pattern");
    expect(padrao).not.toBeNull();
    expect(padrao?.getAttribute("patternTransform")).toMatch(/^translate\(.+\) scale\(.+\)$/);
    expect(document.querySelector("[data-organograma='malha'] rect")?.getAttribute("fill")).toMatch(/^url\(#organograma-malha-/);
  });

  it("a posição livre salva manda sobre a automática; quem tem posição sem ligação fica no quadro, não na bandeja", async () => {
    const nos = NOS.map((n) => (n.id === COORD ? { ...n, organograma_x: 500, organograma_y: 300 } : n.id === SOLTO ? { ...n, organograma_x: 40, organograma_y: -20 } : n));
    await render(cliente({ organograma: vi.fn(async () => ok({ nos, pode_editar: true })) }));
    expect(posicaoDe(COORD)).toEqual({ x: 500, y: 300 });
    expect(posicaoDe(SOLTO)).toEqual({ x: 40, y: -20 });
    expect(document.querySelector("[data-bandeja]")?.textContent).not.toContain("Pessoa Sem Gestor");
    expect(document.querySelector("[data-organograma='arvore'] [data-no='" + SOLTO + "']")).not.toBeNull();
  });

  it("arrastar qualquer cartão o deixa onde foi solto, acompanha o ponteiro ao vivo e grava x e y (sem abrir o perfil)", async () => {
    const c = cliente();
    const abrir = vi.fn();
    await render(c, abrir);
    const antes = posicaoDe(COORD);
    const botao = document.querySelector(`[data-cartao-no='${COORD}']`)!;
    const ligacao = () => document.querySelector(`[data-ligacao-alvo='${CHEFE}>${COORD}']`)?.getAttribute("d");
    const caminhoAntes = ligacao();
    await ponteiro(botao, "pointerdown", 100, 100);
    await ponteiro(window, "pointermove", 102, 101); // abaixo do limiar: ainda é clique
    expect(posicaoDe(COORD)).toEqual(antes);
    await ponteiro(window, "pointermove", 220, 160);
    expect(posicaoDe(COORD)).toEqual({ x: antes.x + 120, y: antes.y + 60 }); // 1:1 com o ponteiro (zoom 100%)
    expect(ligacao()).not.toBe(caminhoAntes); // a curva Bézier acompanha, sem esperar o banco
    expect(c.moverNoOrganograma).not.toHaveBeenCalled();
    // No navegador o clique vem logo depois do pointerup, na mesma tarefa: aqui ele vai junto, dentro do mesmo act.
    await act(async () => {
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 220, clientY: 160 }));
      (botao as HTMLElement).click();
    });
    expect(c.moverNoOrganograma).toHaveBeenCalledTimes(1);
    expect(c.moverNoOrganograma).toHaveBeenCalledWith(COORD, { organograma_x: Math.round(antes.x + 120), organograma_y: Math.round(antes.y + 60) });
    expect(abrir).not.toHaveBeenCalled(); // o clique que vem logo após o arraste não abre o perfil
    await new Promise((r) => setTimeout(r, 5));
    await clicar(botao);
    expect(abrir).toHaveBeenCalledWith(COORD);
  });

  it("Esc no meio do arraste devolve o cartão; o deputado (não movível) e o modo leitura não arrastam", async () => {
    const c = cliente();
    await render(c);
    const antes = posicaoDe(ASSES);
    await ponteiro(document.querySelector(`[data-cartao-no='${ASSES}']`)!, "pointerdown", 10, 10);
    await ponteiro(window, "pointermove", 90, 90);
    expect(posicaoDe(ASSES)).not.toEqual(antes);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(posicaoDe(ASSES)).toEqual(antes);
    await ponteiro(window, "pointerup", 90, 90);
    const dep = posicaoDe(DEP);
    await ponteiro(document.querySelector(`[data-cartao-no='${DEP}']`)!, "pointerdown", 10, 10);
    await ponteiro(window, "pointermove", 90, 90);
    expect(posicaoDe(DEP)).toEqual(dep);
    await ponteiro(window, "pointerup", 90, 90);
    expect(c.moverNoOrganograma).not.toHaveBeenCalled();
  });

  it("ao passar o mouse numa linha aparece o ×; desconectar mantém o cartão onde estava e fixa o resto do quadro", async () => {
    const c = cliente();
    await render(c);
    await act(async () => {
      document.querySelector(`[data-ligacao-alvo='${CHEFE}>${ASSES}']`)?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const x = document.querySelector(`[data-desconectar='${ASSES}']`) as HTMLElement;
    expect(x.getAttribute("aria-label")).toBe("Desconectar Assessor Fiscalização de Chefe de Gabinete");
    await clicar(x);
    // Primeiro grava, em lote, a posição de quem a sessão pode mover e ainda não tinha posição (o deputado não entra) ...
    expect(c.posicionarOrganograma).toHaveBeenCalledTimes(1);
    const lote = (c.posicionarOrganograma.mock.calls[0]?.[0] ?? []) as { id: string; x: number; y: number }[];
    expect(lote.map((p) => p.id).sort()).toEqual([CHEFE, COORD, ASSES].sort()); // o solto da bandeja e o deputado ficam de fora
    expect(lote.find((p) => p.id === ASSES)).toMatchObject({ x: posicaoDe(ASSES).x, y: posicaoDe(ASSES).y });
    // ... e só então tira o gestor.
    expect(c.moverNoOrganograma).toHaveBeenCalledWith(ASSES, { gestor_id: null });
    expect(document.querySelector(`[data-desconectar]`)).toBeNull();
  });

  it("a ligação com a chefia sob o deputado que não vem de gestor_id (co-chefia) não oferece ×", async () => {
    const nos = NOS.map((n) => (n.id === CHEFE ? { ...n, gestor_id: null } : n));
    await render(cliente({ organograma: vi.fn(async () => ok({ nos, pode_editar: true })) }));
    expect(document.querySelector(`[data-ligacao='${DEP}>${CHEFE}']`)).not.toBeNull(); // a linha existe (desenho)
    expect(document.querySelector(`[data-ligacao-alvo='${DEP}>${CHEFE}']`)).toBeNull(); // mas não há o que desconectar
  });

  it("menu do cartão: Conectar a outro gestor, Desconectar, Retirar do quadro, Editar cargo e Abrir perfil", async () => {
    const c = cliente();
    await render(c);
    await abrirMenu(ASSES);
    expect([...(menu()?.querySelectorAll("[data-acao]") ?? [])].map((e) => e.getAttribute("data-acao"))).toEqual(["perfil", "adicionar", "trocar", "desvincular", "retirar", "cargo"]);
    expect(menu()?.textContent).toContain("Conectar a outro gestor");
    expect(menu()?.textContent).toContain("Desconectar ligação");
    expect(menu()?.textContent).toContain("Retirar do quadro (bandeja)");
    await clicar(item("retirar"));
    expect(c.moverNoOrganograma).toHaveBeenCalledWith(ASSES, { gestor_id: null, organograma_x: null, organograma_y: null });
    // Quem lidera gente e o topo não voltam para a bandeja.
    await abrirMenu(CHEFE);
    expect(item("retirar")?.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await abrirMenu(SOLTO);
    expect(item("desvincular")?.getAttribute("aria-disabled")).toBe("true");
  });

  it("'Adicionar subordinado existente' só lista contas do organograma (ativas), sem ciclo, e vincula pelo gestor escolhido", async () => {
    const c = cliente();
    await render(c);
    await abrirMenu(COORD);
    await clicar(item("adicionar"));
    const seletor = document.querySelector("[data-seletor-pessoa]")!;
    expect(seletor.textContent).toContain("já têm conta");
    // Fora: a própria Coordenadora, o gestor dela (Chefe: criaria ciclo) e o Deputado (não movível). Dentro: o Assessor e quem está solto.
    expect(idsDasOpcoes().sort()).toEqual([ASSES, SOLTO].sort());
    expect(seletor.querySelector(`[data-opcao-pessoa='${SOLTO}']`)?.textContent).toContain("Sem gestor definido");
    expect(seletor.querySelector(`[data-opcao-pessoa='${ASSES}']`)?.textContent).toContain("Hoje reporta a Chefe de Gabinete");
    await digitar(seletor.querySelector("input"), "sem gestor");
    expect(idsDasOpcoes()).toEqual([SOLTO]);
    await clicar(document.querySelector(`[data-opcao-pessoa='${SOLTO}']`));
    expect(c.moverNoOrganograma).toHaveBeenCalledWith(SOLTO, { gestor_id: COORD });
  });

  it("'Conectar a outro gestor' não oferece a própria subárvore (anti-ciclo no cliente)", async () => {
    await render(cliente());
    await abrirMenu(CHEFE);
    await clicar(item("trocar"));
    expect(idsDasOpcoes()).not.toContain(COORD);
    expect(idsDasOpcoes()).not.toContain(ASSES);
    expect(idsDasOpcoes()).not.toContain(DEP); // já é o gestor de hoje
    expect(idsDasOpcoes()).toContain(SOLTO);
  });

  it("botão direito no espaço vazio abre o menu do quadro (só para quem edita), e no cartão abre o do cartão", async () => {
    await render(cliente());
    await botaoDireito(palco());
    expect(menu()?.getAttribute("data-menu-organograma")).toBe("quadro");
    expect([...(menu()?.querySelectorAll("[data-acao]") ?? [])].map((e) => e.textContent)).toEqual([
      "Adicionar pessoa aqui",
      "Conectar duas pessoas",
      "Auto-organizar",
      "Centralizar visualização",
    ]);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await botaoDireito(document.querySelector(`[data-no-cartao='${COORD}']`)!);
    expect(menu()?.getAttribute("data-menu-organograma")).toBe(COORD);
    expect(document.querySelectorAll("[role='menu']")).toHaveLength(1);
  });

  it("'Adicionar pessoa aqui' lista só contas ativas existentes (bandeja primeiro) e posiciona no ponto clicado", async () => {
    const c = cliente();
    await render(c);
    const antes = posicaoDe(ASSES);
    await botaoDireito(palco(), 400, 300);
    await clicar(item("adicionar-aqui"));
    const ids = idsDasOpcoes();
    expect(ids[0]).toBe(SOLTO); // quem está na bandeja vem primeiro
    expect(ids).toContain(ASSES); // e quem já está no quadro também pode ser trazido
    expect(ids).not.toContain(DEP); // não movível: o banco recusaria
    expect(document.querySelector(`[data-opcao-pessoa='${ASSES}']`)?.textContent).toContain("Já está no quadro");
    await clicar(document.querySelector(`[data-opcao-pessoa='${SOLTO}']`));
    // Câmera inicial (16, 16, 100%): o ponto (400, 300) da janela é (384, 284) no canvas; o cartão fica centrado nele (288 x 72).
    expect(c.moverNoOrganograma).toHaveBeenCalledWith(SOLTO, { organograma_x: 384 - 144, organograma_y: 284 - 36 });
    expect(posicaoDe(ASSES)).toEqual(antes);
  });

  it("'Conectar duas pessoas' escolhe o gestor e depois o subordinado, sem ciclo, e liga", async () => {
    const c = cliente();
    await render(c);
    await botaoDireito(palco());
    await clicar(item("conectar"));
    expect(document.querySelector("dialog")?.textContent).toContain("escolha o gestor");
    expect(idsDasOpcoes()).toContain(DEP); // qualquer pessoa pode ser gestora
    await clicar(document.querySelector(`[data-opcao-pessoa='${COORD}']`));
    expect(document.querySelector("dialog")?.textContent).toContain("quem reporta a Coordenadora Atend.");
    // Subordinado de COORD: quem a sessão move, que não reporta a ela e não é gestor dela (ciclo): sobram o Assessor e o solto.
    expect(idsDasOpcoes().sort()).toEqual([ASSES, SOLTO].sort());
    await clicar(document.querySelector(`[data-opcao-pessoa='${SOLTO}']`));
    expect(c.moverNoOrganograma).toHaveBeenCalledWith(SOLTO, { gestor_id: COORD });
  });

  it("Auto-organizar (menu do quadro ou botão da barra) grava as posições em lote, só de quem a sessão pode mover", async () => {
    const c = cliente();
    await render(c);
    await botaoDireito(palco());
    await clicar(item("auto-organizar"));
    expect(c.posicionarOrganograma).toHaveBeenCalledTimes(1);
    const lote = (c.posicionarOrganograma.mock.calls[0]?.[0] ?? []) as { id: string; x: number; y: number }[];
    expect(lote.map((p) => p.id).sort()).toEqual([CHEFE, COORD, ASSES].sort()); // o deputado não entra; o solto da bandeja também não
    expect(lote.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    // Em árvore limpa: a chefia (nível 0) acima das duas pessoas dela, lado a lado na mesma linha.
    const y = (i: string) => lote.find((p) => p.id === i)!.y;
    expect(y(CHEFE)).toBeLessThan(y(COORD));
    expect(y(COORD)).toBe(y(ASSES));
    await clicar(document.querySelector("[data-acao-palco='auto-organizar']"));
    expect(c.posicionarOrganograma).toHaveBeenCalledTimes(2);
  });

  it("se o banco recusar, relê o quadro e avisa", async () => {
    const c = cliente({ moverNoOrganograma: vi.fn(async () => falha(409, "ciclo_hierarquico")) });
    await render(c);
    await abrirMenu(COORD);
    await clicar(item("desvincular"));
    expect(c.moverNoOrganograma).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("Isso criaria um ciclo");
    expect(c.organograma).toHaveBeenCalledTimes(2); // carga inicial + a releitura depois da recusa
    const ordem = [...document.querySelectorAll("[data-no]")].map((e) => e.getAttribute("data-no"));
    expect(ordem.indexOf(COORD)).toBeLessThan(ordem.indexOf(ASSES));
  });

  it("'Editar cargo' grava o cargo pela mesma rota da Gestão e atualiza o cartão", async () => {
    const c = cliente();
    await render(c);
    await abrirMenu(COORD);
    await clicar(item("cargo"));
    const form = document.querySelector(`[data-editar-cargo='${COORD}']`)!;
    await digitar(form.querySelector("input"), "Coordenadora de Atendimento");
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(c.gestaoEditar).toHaveBeenCalledWith(COORD, { titulo_cargo: "Coordenadora de Atendimento" });
    expect(document.querySelector(`[data-cartao-no='${COORD}']`)?.textContent).toContain("Coordenadora de Atendimento");
    expect(document.querySelector("[data-editar-cargo]")).toBeNull();
  });

  it("'Editar cargo' mostra a recusa do banco sem fechar", async () => {
    const c = cliente({ gestaoEditar: vi.fn(async () => falha(403, "permissao_insuficiente")) });
    await render(c);
    await abrirMenu(COORD);
    await clicar(item("cargo"));
    const form = document.querySelector(`[data-editar-cargo='${COORD}']`)!;
    await digitar(form.querySelector("input"), "Outro cargo");
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(document.querySelector("dialog")?.textContent).toContain("não tem permissão");
    expect(document.querySelector(`[data-editar-cargo='${COORD}']`)).not.toBeNull();
  });

  it("Escape fecha o menu sem chamar a API; 'Abrir perfil' abre a pessoa", async () => {
    const c = cliente();
    const abrir = vi.fn();
    await render(c, abrir);
    await abrirMenu(COORD);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(menu()).toBeNull();
    await abrirMenu(COORD);
    await clicar(item("perfil"));
    expect(abrir).toHaveBeenCalledWith(COORD);
    expect(c.moverNoOrganograma).not.toHaveBeenCalled();
    expect(c.posicionarOrganograma).not.toHaveBeenCalled();
  });

  it("o arraste só começa depois de 8 px (mouse): 6 px ainda é clique e não grava nada", async () => {
    const c = cliente();
    const abrir = vi.fn();
    await render(c, abrir);
    const antes = posicaoDe(COORD);
    const botao = document.querySelector(`[data-cartao-no='${COORD}']`)!;
    // Só o pointerdown carrega o tipo do ponteiro (o limiar é lido ali).
    const baixar = async (tipo: string) => {
      await act(async () => {
        const ev = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 });
        Object.defineProperty(ev, "pointerType", { value: tipo });
        botao.dispatchEvent(ev);
      });
    };
    await baixar("mouse");
    await ponteiro(window, "pointermove", 106, 100);
    expect(posicaoDe(COORD)).toEqual(antes);
    await ponteiro(window, "pointerup", 106, 100);
    expect(c.moverNoOrganograma).not.toHaveBeenCalled();
    await clicar(botao);
    expect(abrir).toHaveBeenCalledWith(COORD);
    await baixar("mouse");
    await ponteiro(window, "pointermove", 110, 100);
    expect(posicaoDe(COORD)).toEqual({ x: antes.x + 10, y: antes.y }); // 10 px já passa do limiar do mouse
    await ponteiro(window, "pointerup", 110, 100);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    // No toque o limiar é 12 px: os mesmos 10 px ainda são um toque.
    const depois = posicaoDe(COORD);
    await baixar("touch");
    await ponteiro(window, "pointermove", 110, 100);
    expect(posicaoDe(COORD)).toEqual(depois);
    await ponteiro(window, "pointerup", 110, 100);
  });

  it("soltar um cartão avisa 'Posição salva' com Desfazer, que devolve a posição (a automática, se não havia salva)", async () => {
    const c = cliente();
    await render(c);
    const botao = document.querySelector(`[data-cartao-no='${COORD}']`)!;
    await ponteiro(botao, "pointerdown", 100, 100);
    await ponteiro(window, "pointermove", 200, 150);
    await ponteiro(window, "pointerup", 200, 150);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(document.querySelector("[data-aviso='sucesso']")?.textContent).toContain("Posição salva");
    await clicar(document.querySelector("[data-aviso-acao]"));
    expect(c.moverNoOrganograma).toHaveBeenLastCalledWith(COORD, { organograma_x: null, organograma_y: null });
  });

  it("Auto-organizar guarda o instantâneo e o Desfazer do aviso o restaura em lote", async () => {
    const nos = NOS.map((n) => (n.id === COORD ? { ...n, organograma_x: 500, organograma_y: 300 } : n));
    const c = cliente({ organograma: vi.fn(async () => ok({ nos, pode_editar: true })) });
    await render(c);
    await clicar(document.querySelector("[data-acao-palco='auto-organizar']"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(document.querySelector("[data-aviso='sucesso']")?.textContent).toContain("Organograma reorganizado");
    await clicar(document.querySelector("[data-aviso-acao]"));
    const lote = (c.posicionarOrganograma.mock.calls.at(-1)?.[0] ?? []) as { id: string; x: number | null; y: number | null }[];
    expect(lote.find((p) => p.id === COORD)).toEqual({ id: COORD, x: 500, y: 300 }); // tinha posição salva: volta para ela
    expect(lote.find((p) => p.id === ASSES)).toEqual({ id: ASSES, x: null, y: null }); // nunca tinha: volta ao automático
  });

  it("a roda do mouse rola a página; só Ctrl/Cmd + roda dá zoom (e segura a rolagem)", async () => {
    await render(cliente());
    const zoom = () => document.querySelector("[data-organograma='palco'] span[aria-live]")?.textContent;
    const roda = async (init: WheelEventInit) => {
      const ev = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -200, ...init });
      if (init.ctrlKey) Object.defineProperty(ev, "ctrlKey", { value: true });
      await act(async () => {
        palco().dispatchEvent(ev);
      });
      return ev;
    };
    const sozinha = await roda({});
    expect(sozinha.defaultPrevented).toBe(false);
    expect(zoom()).toBe("100%");
    const comCtrl = await roda({ ctrlKey: true });
    expect(comCtrl.defaultPrevented).toBe(true);
    expect(zoom()).not.toBe("100%");
  });

  it("setas movem o cartão em foco (Shift = passo grande) e a posição só é gravada depois de uma pausa; Esc cancela", async () => {
    const c = cliente();
    await render(c);
    const antes = posicaoDe(ASSES);
    const botao = document.querySelector(`[data-cartao-no='${ASSES}']`)!;
    const tecla = async (key: string, shiftKey = false) => {
      await act(async () => {
        botao.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
      });
    };
    await tecla("ArrowRight");
    await tecla("ArrowDown", true);
    expect(posicaoDe(ASSES)).toEqual({ x: antes.x + 24, y: antes.y + 96 });
    expect(c.moverNoOrganograma).not.toHaveBeenCalled();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(c.moverNoOrganograma).toHaveBeenCalledWith(ASSES, { organograma_x: Math.round(antes.x + 24), organograma_y: Math.round(antes.y + 96) });
    await tecla("ArrowLeft");
    await tecla("Escape");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(c.moverNoOrganograma).toHaveBeenCalledTimes(1);
  });

  it("'Encaixar' arredonda a posição para a malha de 24 px ao soltar", async () => {
    const c = cliente();
    await render(c);
    const alternar = document.querySelector("[data-acao-palco='encaixar']") as HTMLElement;
    expect(alternar.getAttribute("aria-pressed")).toBe("false");
    await clicar(alternar);
    expect(alternar.getAttribute("aria-pressed")).toBe("true");
    const botao = document.querySelector(`[data-cartao-no='${COORD}']`)!;
    await ponteiro(botao, "pointerdown", 100, 100);
    await ponteiro(window, "pointermove", 137, 119);
    await ponteiro(window, "pointerup", 137, 119);
    const corpo = c.moverNoOrganograma.mock.calls.at(-1)?.[1] as { organograma_x: number; organograma_y: number };
    expect(corpo.organograma_x % 24).toBe(0);
    expect(corpo.organograma_y % 24).toBe(0);
  });

  it("o ponto de ligação está sempre no cartão de quem edita, com o rótulo 'Ligar'; Auto-organizar fica fora do grupo de zoom", async () => {
    await render(cliente());
    const ponto = document.querySelector(`[data-ponto-saida='${CHEFE}']`)!;
    expect(ponto.textContent).toContain("Ligar");
    expect(ponto.className).not.toContain("opacity-0");
    const auto = document.querySelector("[data-acao-palco='auto-organizar']")!;
    const zoomMais = document.querySelector("button[aria-label='Aumentar o zoom']")!;
    expect(auto.parentElement).not.toBe(zoomMais.parentElement);
  });

  it("'Como editar' abre a lista de gestos e atalhos e o Esc fecha; quem só lê vê 'Como navegar' sem os gestos de edição", async () => {
    await render(cliente());
    const botao = () => document.querySelector("[data-acao-ajuda]") as HTMLElement;
    expect(botao().textContent).toContain("Como editar");
    expect(document.querySelector("[data-ajuda-organograma]")).toBeNull();
    await clicar(botao());
    const painel = document.querySelector("[data-ajuda-organograma]")!;
    expect(painel.textContent).toContain("Ctrl (ou Cmd) + roda");
    expect(painel.textContent).toContain("Arrastar um cartão");
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector("[data-ajuda-organograma]")).toBeNull();
    tela?.desmontar();
    document.body.innerHTML = "";
    await render(cliente({}, false));
    expect(botao().textContent).toContain("Como navegar");
    await clicar(botao());
    expect(document.querySelector("[data-ajuda-organograma]")?.textContent).not.toContain("Arrastar um cartão");
  });

  it("itens desabilitados do menu dizem por quê", async () => {
    await render(cliente());
    await abrirMenu(CHEFE);
    expect(item("retirar")?.getAttribute("aria-disabled")).toBe("true");
    expect(item("retirar")?.textContent).toContain("N1 fica sempre no quadro");
    expect(item("retirar")?.getAttribute("aria-describedby")).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    tela?.desmontar();
    document.body.innerHTML = "";
    const nos = NOS.map((n) => (n.id === ASSES ? { ...n, gestor_id: COORD } : n));
    await render(cliente({ organograma: vi.fn(async () => ok({ nos, pode_editar: true })) }));
    await abrirMenu(COORD);
    expect(item("retirar")?.textContent).toContain("desconecte quem reporta");
    expect(item("desvincular")?.getAttribute("aria-disabled")).toBeNull();
  });

  it("o deputado e os níveis ganham destaque próprio e a área vira selo", async () => {
    const nos = NOS.map((n) => (n.id === COORD ? { ...n, areas: [{ codigo: "atendimento", nome: "Atendimento", papel_na_area: "coordenador" }] } : n));
    await render(cliente({ organograma: vi.fn(async () => ok({ nos, pode_editar: true })) }));
    expect(document.querySelector(`[data-cartao-no='${DEP}']`)?.className).toContain("border-primaria");
    expect(document.querySelector(`[data-cartao-no='${COORD}'] [data-areas-do-no] span`)?.className).toContain("bg-etiqueta-");
    expect(document.querySelector(`[data-cartao-no='${COORD}']`)?.textContent).toContain("N2");
  });
});
