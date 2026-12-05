// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { useCardNoHash } from "../rota";
import type { Comentario, EstadoSeguir, Mencionavel, Resultado } from "./api";
import { ComentariosCard } from "./ComentariosCard";
import { Quadro } from "./Quadro";
import { SeguirCard } from "./SeguirCard";
import { AREA_ATEND, AREA_FISC, EU, area, botao, card, clicar, clienteFalso, esperar, falha, montar, ok } from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => {
  tela?.desmontar();
  window.location.hash = "";
});

const CARD = "c0000000-0000-4000-8000-0000000000aa";
const pessoa = (id: string, nome: string, handle: string | null = null): Mencionavel => ({
  id,
  nome,
  avatar_versao: null,
  handle,
});
const ANA = pessoa("a1", "Ana");
const ANA_PAULA = pessoa("a2", "Ana Paula Souza");
const JOAO = pessoa("j1", "João da Silva");
const EU_MESMA = pessoa(EU, "Coordenadora Atend.");

const COMENTARIO: Comentario = {
  id: "e0000000-0000-4000-8000-000000000001",
  tarefa_id: CARD,
  autor_id: EU,
  autor_nome: "Coordenadora Atend.",
  autor_avatar_versao: null,
  texto: "Primeiro comentário",
  criado_em: "2026-12-03T13:00:00+00:00",
};

async function teclar(el: Element | null | undefined, opcoes: KeyboardEventInit): Promise<KeyboardEvent> {
  if (!el) throw new Error("campo não existe");
  const evento = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...opcoes });
  await act(async () => {
    el.dispatchEvent(evento);
  });
  await esperar();
  return evento;
}

/** Escreve no campo com o cursor onde se quer (o padrão é o fim), como o navegador faz ao digitar. */
async function escrever(el: HTMLTextAreaElement, valor: string, cursor = valor.length): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(el, valor);
    el.setSelectionRange(cursor, cursor);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await esperar();
}

describe("Seguir card", () => {
  const botaoSeguir = () => document.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
  const texto = () => botaoSeguir().textContent?.replace(/\s+/g, "") ?? "";

  async function montarSeguir(cliente: ReturnType<typeof clienteFalso>, cardId = CARD) {
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <SeguirCard cliente={cliente} cardId={cardId} />
      </ProvedorAvisos>,
    );
  }

  it("mostra Seguir com o total e aria-pressed falso", async () => {
    const cliente = clienteFalso({ seguir: async () => ok({ seguindo: false, total: 3 }) });
    await montarSeguir(cliente);
    expect(texto()).toBe("Seguir(3)");
    expect(botaoSeguir().getAttribute("aria-pressed")).toBe("false");
    expect(cliente.seguir).toHaveBeenCalledWith(CARD);
  });

  it("seguir aparece na hora, ignora o segundo clique enquanto espera e adota a resposta do servidor", async () => {
    let responder: (r: Resultado<EstadoSeguir>) => void = () => undefined;
    const cliente = clienteFalso({
      seguir: async () => ok({ seguindo: false, total: 1 }),
      definirSeguir: () => new Promise((r) => (responder = r)),
    });
    await montarSeguir(cliente);
    await clicar(botaoSeguir());
    expect(texto()).toBe("Seguindo(2)"); // otimista, antes de o servidor responder
    expect(botaoSeguir().getAttribute("aria-pressed")).toBe("true");
    expect(botaoSeguir().getAttribute("aria-busy")).toBe("true");
    await clicar(botaoSeguir());
    expect(cliente.definirSeguir).toHaveBeenCalledTimes(1);
    expect(cliente.definirSeguir).toHaveBeenCalledWith(CARD, true);
    await act(async () => responder(ok({ seguindo: true, total: 5 })));
    await esperar();
    expect(texto()).toBe("Seguindo(5)");
    expect(botaoSeguir().getAttribute("aria-busy")).toBe("false");
    expect(document.querySelector("[data-aviso='sucesso']")?.textContent).toBe("Você está seguindo este card");
  });

  it("deixar de seguir também é na hora, e o total nunca fica abaixo de zero", async () => {
    const cliente = clienteFalso({ seguir: async () => ok({ seguindo: true, total: 0 }) });
    await montarSeguir(cliente);
    expect(texto()).toBe("Seguindo(0)");
    await clicar(botaoSeguir());
    expect(cliente.definirSeguir).toHaveBeenCalledWith(CARD, false);
    expect(botaoSeguir().getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector("[data-aviso='sucesso']")?.textContent).toBe("Você deixou de seguir este card");
  });

  it("se o servidor recusar, volta ao que era e avisa com o texto do código fixo", async () => {
    const cliente = clienteFalso({
      seguir: async () => ok({ seguindo: false, total: 200 }),
      definirSeguir: async () => falha(422, "limite_de_observadores"),
    });
    await montarSeguir(cliente);
    await clicar(botaoSeguir());
    expect(texto()).toBe("Seguir(200)");
    expect(botaoSeguir().getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector("[data-aviso='erro']")?.textContent).toBe("Este card já tem 200 pessoas seguindo, o máximo.");
  });

  it("sem conseguir ler o estado, o botão nem aparece (e o resto do card segue)", async () => {
    await montarSeguir(clienteFalso({ seguir: async () => falha(500, "http_500") }));
    expect(document.querySelector("button")).toBeNull();
  });

  it("trocar de card pede o estado do novo", async () => {
    const cliente = clienteFalso();
    await montarSeguir(cliente);
    await tela.render(
      <ProvedorAvisos>
        <SeguirCard cliente={cliente} cardId="c0000000-0000-4000-8000-0000000000bb" />
      </ProvedorAvisos>,
    );
    expect(cliente.seguir).toHaveBeenLastCalledWith("c0000000-0000-4000-8000-0000000000bb");
  });
});

describe("@menções no comentário", () => {
  const campo = () => document.querySelector<HTMLTextAreaElement>("textarea[role='combobox']")!;
  const opcoes = () => [...document.querySelectorAll("[role='option']")];
  const nomesDasOpcoes = () => opcoes().map((o) => o.querySelector("span.truncate")?.textContent);

  let enviados = 0;
  async function montarComentarios(sobrescrever: Record<string, unknown> = {}) {
    const cliente = clienteFalso({
      mencionaveis: async () => ok([ANA, ANA_PAULA, JOAO, EU_MESMA]),
      comentarios: async () => ok([]),
      comentar: async (_c: string, t: string) => ok({ ...COMENTARIO, id: `e0000000-0000-4000-8000-${String(++enviados).padStart(12, "0")}`, texto: t }),
      ...sobrescrever,
    });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <ComentariosCard cliente={cliente} cardId={CARD} usuarioId={EU} usuarioNome="Coordenadora Atend." aoMudar={() => undefined} />
      </ProvedorAvisos>,
    );
    campo().focus();
    return cliente;
  }

  it("o campo é um combobox ARIA 1.2: @ abre a lista de quem vê o card (sem a própria pessoa) e o foco fica no campo", async () => {
    await montarComentarios();
    expect(campo().getAttribute("aria-expanded")).toBe("false");
    expect(campo().getAttribute("aria-controls")).toBeNull();
    await escrever(campo(), "@");
    expect(campo().getAttribute("aria-expanded")).toBe("true");
    expect(campo().getAttribute("aria-autocomplete")).toBe("list");
    expect(nomesDasOpcoes()).toEqual(["Ana", "Ana Paula Souza", "João da Silva"]);
    const lista = document.querySelector("[role='listbox']");
    expect(campo().getAttribute("aria-controls")).toBe(lista?.id);
    expect(campo().getAttribute("aria-activedescendant")).toBe(opcoes()[0]?.id);
    expect(opcoes().map((o) => o.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(document.activeElement).toBe(campo());
    expect(document.querySelector("[role='status']")?.textContent).toContain("3 pessoas");
  });

  it("setas movem (e dão a volta), Enter escolhe e põe @Nome com espaço; Ctrl+Enter envia o id", async () => {
    const cliente = await montarComentarios();
    await escrever(campo(), "oi @");
    const baixo = await teclar(campo(), { key: "ArrowDown" });
    expect(baixo.defaultPrevented).toBe(true);
    expect(campo().getAttribute("aria-activedescendant")).toBe(opcoes()[1]?.id);
    await teclar(campo(), { key: "ArrowUp" });
    await teclar(campo(), { key: "ArrowUp" }); // do primeiro, volta para o último
    expect(campo().getAttribute("aria-activedescendant")).toBe(opcoes()[2]?.id);
    const enter = await teclar(campo(), { key: "Enter" });
    expect(enter.defaultPrevented).toBe(true);
    expect(campo().value).toBe("oi @João da Silva ");
    expect(campo().getAttribute("aria-expanded")).toBe("false");
    expect(campo().selectionStart).toBe(campo().value.length);
    expect(cliente.comentar).not.toHaveBeenCalled();
    await teclar(campo(), { key: "Enter", ctrlKey: true });
    expect(cliente.comentar).toHaveBeenLastCalledWith(CARD, "oi @João da Silva ", ["j1"]);
    expect(campo().value).toBe("");
  });

  it("Tab também escolhe, e a lista filtra sem acento nem maiúscula", async () => {
    await montarComentarios();
    await escrever(campo(), "@JOAO");
    expect(nomesDasOpcoes()).toEqual(["João da Silva"]);
    const tab = await teclar(campo(), { key: "Tab" });
    expect(tab.defaultPrevented).toBe(true);
    expect(campo().value).toBe("@João da Silva ");
  });

  it("nome com espaço: a lista continua filtrando depois do espaço", async () => {
    const cliente = await montarComentarios();
    await escrever(campo(), "@Ana");
    expect(nomesDasOpcoes()).toEqual(["Ana", "Ana Paula Souza"]);
    await escrever(campo(), "@Ana Pa");
    expect(nomesDasOpcoes()).toEqual(["Ana Paula Souza"]);
    await teclar(campo(), { key: "Enter" });
    expect(campo().value).toBe("@Ana Paula Souza ");
    await teclar(campo(), { key: "Enter", ctrlKey: true });
    expect(cliente.comentar).toHaveBeenLastCalledWith(CARD, "@Ana Paula Souza ", ["a2"]);
  });

  it("clicar numa pessoa escolhe sem tirar o foco do campo", async () => {
    await montarComentarios();
    await escrever(campo(), "@jo");
    const o = opcoes()[0]!;
    const baixou = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    await act(async () => {
      o.dispatchEvent(baixou);
    });
    expect(baixou.defaultPrevented).toBe(true); // o foco fica no campo
    await clicar(o);
    expect(campo().value).toBe("@João da Silva ");
  });

  it("Esc fecha só a lista (não sobe para o diálogo), e só um novo @ a reabre", async () => {
    await montarComentarios();
    let subiu = false;
    const ouvinte = () => {
      subiu = true;
    };
    document.addEventListener("keydown", ouvinte);
    await escrever(campo(), "@an");
    const esc = await teclar(campo(), { key: "Escape" });
    document.removeEventListener("keydown", ouvinte);
    expect(esc.defaultPrevented).toBe(true);
    expect(subiu).toBe(false);
    expect(campo().getAttribute("aria-expanded")).toBe("false");
    expect(campo().value).toBe("@an"); // o texto fica como está
    await escrever(campo(), "@ana"); // continuar digitando a mesma menção não reabre
    expect(campo().getAttribute("aria-expanded")).toBe("false");
    await escrever(campo(), "@ana e @");
    expect(campo().getAttribute("aria-expanded")).toBe("true");
  });

  it("Esc com a lista fechada deixa o evento seguir (fecha a gaveta como sempre)", async () => {
    await montarComentarios();
    await escrever(campo(), "texto sem arroba");
    const esc = await teclar(campo(), { key: "Escape" });
    expect(esc.defaultPrevented).toBe(false);
  });

  it("Ctrl+Enter com a lista aberta envia o comentário (não escolhe) e Enter com a lista fechada não envia", async () => {
    const cliente = await montarComentarios();
    await escrever(campo(), "olá @An");
    await teclar(campo(), { key: "Enter", ctrlKey: true });
    expect(cliente.comentar).toHaveBeenLastCalledWith(CARD, "olá @An"); // nenhuma pessoa escolhida: sem ids
    await escrever(campo(), "linha");
    await teclar(campo(), { key: "Enter" });
    expect(cliente.comentar).toHaveBeenCalledTimes(1);
  });

  it("se a pessoa apaga o @Nome antes de enviar, o id dela não vai", async () => {
    const cliente = await montarComentarios();
    await escrever(campo(), "@Ana");
    await teclar(campo(), { key: "Enter" });
    await escrever(campo(), "mudei de ideia");
    await teclar(campo(), { key: "Enter", ctrlKey: true });
    expect(cliente.comentar).toHaveBeenLastCalledWith(CARD, "mudei de ideia");
  });

  it("vão só os ids de quem continua escrito no texto, e a lista zera depois de enviar", async () => {
    const cliente = await montarComentarios();
    await escrever(campo(), "@Ana");
    await teclar(campo(), { key: "Enter" });
    await escrever(campo(), `${campo().value}@João`);
    await teclar(campo(), { key: "Enter" });
    expect(campo().value).toBe("@Ana @João da Silva ");
    await escrever(campo(), "@João da Silva só ele"); // apagou a Ana
    await teclar(campo(), { key: "Enter", ctrlKey: true });
    expect(cliente.comentar).toHaveBeenLastCalledWith(CARD, "@João da Silva só ele", ["j1"]);
    await escrever(campo(), "@João da Silva de novo sem escolher na lista");
    await teclar(campo(), { key: "Enter", ctrlKey: true });
    expect(cliente.comentar).toHaveBeenLastCalledWith(CARD, "@João da Silva de novo sem escolher na lista");
  });

  it("e-mail não abre a lista, e sem ninguém com esse nome aparece a dica (só enquanto não há espaço)", async () => {
    await montarComentarios();
    await escrever(campo(), "escreva para ana@exemplo.org");
    expect(campo().getAttribute("aria-expanded")).toBe("false");
    await escrever(campo(), "@zzz");
    expect(opcoes()).toHaveLength(0);
    expect(document.body.textContent).toContain("Ninguém com esse nome ou @handle vê este card.");
    await escrever(campo(), "@zzz yyy");
    expect(document.body.textContent).not.toContain("Ninguém com esse nome ou @handle vê este card.");
  });

  it("no máximo 10 pessoas por comentário: a 11ª é recusada com aviso e o texto não muda", async () => {
    const onze = Array.from({ length: 11 }, (_, i) => pessoa(`p${i}`, `Pessoa ${String.fromCharCode(65 + i)}`));
    const cliente = await montarComentarios({ mencionaveis: async () => ok(onze) });
    for (const p of onze.slice(0, 10)) {
      await escrever(campo(), `${campo().value}@${p.nome}`);
      await teclar(campo(), { key: "Enter" });
    }
    const antes = campo().value;
    await escrever(campo(), `${antes}@Pessoa K`);
    await teclar(campo(), { key: "Enter" });
    expect(campo().value).toBe(`${antes}@Pessoa K`); // nada foi inserido
    expect(document.querySelector("[role='alert']")?.textContent).toBe("Um comentário menciona no máximo 10 pessoas.");
    await escrever(campo(), antes);
    await teclar(campo(), { key: "Enter", ctrlKey: true });
    const ids = (cliente.comentar.mock.lastCall?.[2] ?? []) as string[];
    expect(ids).toHaveLength(10);
  });

  it("sem conseguir a lista de pessoas, comentar segue igual (só não há autocomplete)", async () => {
    const cliente = await montarComentarios({ mencionaveis: async () => falha(500, "http_500") });
    await escrever(campo(), "@");
    expect(campo().getAttribute("aria-expanded")).toBe("false");
    await escrever(campo(), "comentário comum");
    await clicar(botao(document.body, "Comentar"));
    expect(cliente.comentar).toHaveBeenLastCalledWith(CARD, "comentário comum");
  });

  it("o servidor recusar a lista de menções (código fixo) mostra a mensagem e mantém o texto", async () => {
    await montarComentarios({ comentar: async () => falha(422, "mencionados_demais") });
    await escrever(campo(), "@Ana");
    await teclar(campo(), { key: "Enter" });
    await teclar(campo(), { key: "Enter", ctrlKey: true });
    expect(document.querySelector("[role='alert']")?.textContent).toBe("Um comentário menciona no máximo 10 pessoas.");
    expect(campo().value).toBe("@Ana ");
  });

  it("destaca @Nome no comentário: o nome mais longo primeiro, e o da própria pessoa também", async () => {
    await montarComentarios({
      comentarios: async () =>
        ok([{ ...COMENTARIO, texto: "@Ana Paula Souza e @Ana, vejam. @Coordenadora Atend. também. @Fulano não existe" }]),
    });
    const marcados = [...document.querySelectorAll("[data-mencao]")].map((e) => e.textContent);
    expect(marcados).toEqual(["@Ana Paula Souza", "@Ana", "@Coordenadora Atend."]);
    expect(document.querySelector("ol li p:last-child")?.textContent).toBe(
      "@Ana Paula Souza e @Ana, vejam. @Coordenadora Atend. também. @Fulano não existe",
    );
  });
});

describe("card pedido pelo endereço (Quadro)", () => {
  const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true });
  const FISC = area({ id: AREA_FISC, codigo: "fiscalizacao", nome: "Fiscalização" });

  async function montarQuadro(cliente: ReturnType<typeof clienteFalso>, extras: { areas?: typeof ATEND[] } = {}) {
    const mudarArea = vi.fn();
    const fechar = vi.fn();
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <Quadro
          cliente={cliente}
          usuarioId={EU}
          areas={extras.areas ?? [ATEND, FISC]}
          areaId={ATEND.id}
          aoMudarArea={mudarArea}
          cardDoLink={ALVO}
          aoFecharCardDoLink={fechar}
        />
      </ProvedorAvisos>,
    );
    return { mudarArea, fechar };
  }
  const ALVO = "c0000000-0000-4000-8000-00000000f001";
  const gaveta = () => document.querySelector("dialog");

  it("abre o card pedido direto, mesmo encerrado, de outra área e sem ele estar em nenhuma página do quadro", async () => {
    const alvo = card({ id: ALVO, titulo: "Card encerrado da Fiscalização", area_id: AREA_FISC, area_codigo: "fiscalizacao", status: "concluido" });
    const cliente = clienteFalso({ card: async () => ok(alvo) }); // `cards` (as páginas do quadro) segue vazio
    const { mudarArea } = await montarQuadro(cliente);
    expect(cliente.card).toHaveBeenCalledWith(ALVO);
    expect(mudarArea).toHaveBeenCalledWith(AREA_FISC);
    expect(gaveta()?.textContent).toContain("Card encerrado da Fiscalização");
  });

  it("na mesma área não troca de área; em área que a pessoa não vê na lista, abre sem trocar", async () => {
    const mesma = card({ id: ALVO, titulo: "Na mesma área", area_id: AREA_ATEND });
    const c1 = clienteFalso({ card: async () => ok(mesma) });
    const a = await montarQuadro(c1);
    expect(a.mudarArea).not.toHaveBeenCalled();
    expect(gaveta()?.textContent).toContain("Na mesma área");
    tela.desmontar();
    const compartilhado = card({ id: ALVO, titulo: "Compartilhado", area_id: "a0000000-0000-4000-8000-0000000000ff" });
    const c2 = clienteFalso({ card: async () => ok(compartilhado) });
    const b = await montarQuadro(c2);
    expect(b.mudarArea).not.toHaveBeenCalled();
    expect(gaveta()?.textContent).toContain("Compartilhado");
  });

  it("fechar o card avisa quem controla o endereço", async () => {
    const cliente = clienteFalso({ card: async () => ok(card({ id: ALVO, titulo: "Fechável", status: "concluido" })) });
    const { fechar } = await montarQuadro(cliente);
    expect(fechar).not.toHaveBeenCalled();
    await clicar(botao(document.body, "Fechar"));
    expect(fechar).toHaveBeenCalledTimes(1);
    expect(gaveta()).toBeNull();
  });

  it("card que não existe ou que a pessoa não vê: o mesmo aviso e o endereço é limpo", async () => {
    const cliente = clienteFalso({ card: async () => falha(404, "http_404") });
    const { fechar, mudarArea } = await montarQuadro(cliente);
    expect(document.querySelector("[data-aviso='erro']")?.textContent).toBe("Não encontrado, ou você não tem acesso a ele.");
    expect(fechar).toHaveBeenCalledTimes(1);
    expect(mudarArea).not.toHaveBeenCalled();
    expect(gaveta()).toBeNull();
  });
});

describe("endereço do card (hook)", () => {
  const ID = "c0000000-0000-4000-8000-00000000f002";
  let fecharDoHook: () => void = () => undefined;

  function Sonda() {
    const { cardId, fechar } = useCardNoHash();
    useEffect(() => {
      fecharDoHook = fechar;
    }, [fechar]);
    return <p data-card>{cardId ?? "nenhum"}</p>;
  }
  const lido = () => document.querySelector("[data-card]")?.textContent;
  async function mudarHash(hash: string) {
    window.history.replaceState(null, "", hash);
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
  }

  it("lê o card do endereço ao abrir e acompanha as mudanças", async () => {
    window.history.replaceState(null, "", `#/mesa/card/${ID}`);
    tela = montar();
    await tela.render(<Sonda />);
    expect(lido()).toBe(ID);
    await mudarHash("#/fila");
    expect(lido()).toBe("nenhum"); // outra rota fecha o card
    await mudarHash(`#/mesa/card/${ID.toUpperCase()}`);
    expect(lido()).toBe(ID);
  });

  it("endereço torto ou âncora de pular para o conteúdo não mexem no card aberto", async () => {
    window.history.replaceState(null, "", `#/mesa/card/${ID}`);
    tela = montar();
    await tela.render(<Sonda />);
    await mudarHash("#conteudo");
    expect(lido()).toBe(ID);
    await mudarHash("#/mesa/card/nao-e-um-uuid");
    expect(lido()).toBe(ID);
  });

  it("fechar volta para #/mesa sem recarregar e deixa o mesmo link abrir de novo", async () => {
    window.history.replaceState(null, "", `#/mesa/card/${ID}`);
    tela = montar();
    await tela.render(<Sonda />);
    await act(async () => fecharDoHook());
    expect(lido()).toBe("nenhum");
    expect(window.location.hash).toBe("#/mesa");
    await mudarHash(`#/mesa/card/${ID}`);
    expect(lido()).toBe(ID);
  });
});
