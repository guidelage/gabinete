// @vitest-environment happy-dom
import type { TipoDeReferencia } from "./api";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { botao, clicar, digitar, falha, montar, ok } from "../mesa/teste-apoio";
import type { ClienteEquipe, DestinatarioEncaminhar, Mensagem, Referencia } from "./api";
import { EVENTO_ABRIR_CHAT } from "./ChatFlutuante";
import { CartaoEncaminhado, destinoDaReferencia, resumoDaReferencia } from "./CartaoEncaminhado";
import { Mensagens } from "./Mensagens";
import { BotaoEncaminhar, LIMITE_RECADO_ENCAMINHAR, ModalEncaminhar } from "./ModalEncaminhar";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const ITEM = "10000000-0000-4000-8000-000000000001";
const ANA = "00000000-0000-4000-8000-0000000000a1";
const BIA = "00000000-0000-4000-8000-0000000000b1";
const dest = (id: string, nome: string): DestinatarioEncaminhar => ({ id, nome, handle: nome.toLowerCase(), avatar_url: null, nivel: "N3", titulo_cargo: null });

type C = ClienteEquipe & { [K in keyof ClienteEquipe]: ReturnType<typeof vi.fn> };
const cliente = (p: Partial<Record<keyof ClienteEquipe, unknown>> = {}): C =>
  ({
    destinatariosDoEncaminhamento: vi.fn(async () => ok({ itens: [dest(ANA, "Ana"), dest(BIA, "Bia")] })),
    encaminhar: vi.fn(async () => ok({ id: "m1" })),
    conversas: vi.fn(async () => ok([])),
    marcarConversaLida: vi.fn(async () => ok({ marcadas: 0 })),
    ...p,
  }) as never;

const modal = () => document.querySelector("dialog");

describe("cartão de compromisso e de aviso do mural", () => {
  it("resume subtítulo e status em português e abre a Agenda ou o Mural", () => {
    const base = { id: ITEM, disponivel: true, titulo: "Reunião", status: null as string | null, subtitulo: "Reunião · 14/12/2026 09:00" };
    expect(resumoDaReferencia({ ...base, tipo: "compromisso", status: "equipe" })).toBe("Reunião · 14/12/2026 09:00 · Da equipe");
    expect(resumoDaReferencia({ ...base, tipo: "mural", subtitulo: "Urgente", status: "fixado" })).toBe("Urgente · Fixado");
  });
});

describe("CartaoEncaminhado", () => {
  const ref = (p: Partial<Referencia> = {}): Referencia => ({ tipo: "card", id: ITEM, disponivel: true, titulo: "Ofício à Seplag", subtitulo: "Atendimento", status: "em_andamento", ...p });

  it("mostra o módulo, o título, o resumo em português e o link só com o id", async () => {
    tela = montar();
    await tela.render(<CartaoEncaminhado referencia={ref()} />);
    const c = document.querySelector("[data-referencia='card']")!;
    expect(c.textContent).toContain("Flow30");
    expect(c.textContent).toContain("Ofício à Seplag");
    expect(c.textContent).toContain("Atendimento · Em andamento");
    expect(c.querySelector("a")?.getAttribute("href")).toBe(destinoDaReferencia("card", ITEM));
    expect(c.querySelector("a")?.getAttribute("href")).not.toContain("Seplag");
  });

  it("sem acesso, só o aviso fixo: sem link e sem status", async () => {
    tela = montar();
    await tela.render(<CartaoEncaminhado referencia={ref({ disponivel: false, titulo: "Item restrito ou indisponível", subtitulo: null, status: null })} />);
    const c = document.querySelector("[data-referencia='card']")!;
    expect(c.getAttribute("data-disponivel")).toBe("false");
    expect(c.querySelector("a")).toBeNull();
    expect(c.textContent).toContain("Item restrito ou indisponível");
  });

  it("rótulos e destinos de cada módulo", () => {
    expect(resumoDaReferencia(ref({ tipo: "cidadao", subtitulo: "lideranca", status: "aguardando_retorno" }))).toBe("Liderança · Aguardando retorno");
    expect(resumoDaReferencia(ref({ subtitulo: null, status: null }))).toBe("");
    expect(destinoDaReferencia("pauta", ITEM)).toBe("#/redes");
    expect(destinoDaReferencia("compromisso", ITEM)).toBe("#/mural");
    expect(destinoDaReferencia("mural", ITEM)).toBe("#/mural?aba=mural");
    for (const t of ["card", "protocolo", "cidadao"] as const) expect(destinoDaReferencia(t, ITEM)).toContain(ITEM);
  });
});

describe("ModalEncaminhar", () => {
  const abrir = async (c: C, extra: { tipo?: TipoDeReferencia } = {}) => {
    tela = montar();
    await tela.render(<ModalEncaminhar aberto aoFechar={vi.fn()} tipo={extra.tipo ?? "card"} itemId={ITEM} rotulo="Ofício" cliente={c} />);
  };

  it("lista só quem a API devolveu (colegas com acesso) e pede os destinatários do item certo", async () => {
    const c = cliente();
    await abrir(c, { tipo: "protocolo" });
    expect(c.destinatariosDoEncaminhamento).toHaveBeenCalledWith("protocolo", ITEM);
    expect([...document.querySelectorAll("[data-destinatario]")].map((e) => e.getAttribute("data-destinatario"))).toEqual([ANA, BIA]);
    await digitar(modal()!.querySelector("input[type='search']"), "bi");
    expect([...document.querySelectorAll("[data-destinatario]")].map((e) => e.getAttribute("data-destinatario"))).toEqual([BIA]);
  });

  it("'Encaminhar' fica desligado até escolher alguém, e envia só ids + recado aparado", async () => {
    const c = cliente();
    await abrir(c);
    expect(botao(modal()!, "Encaminhar")?.disabled).toBe(true);
    await clicar(document.querySelector(`[data-destinatario='${ANA}']`));
    await digitar(modal()!.querySelector("input[type='text']"), "  olha este aqui  ");
    await clicar(botao(modal()!, "Encaminhar"));
    expect(c.encaminhar).toHaveBeenCalledWith({ ref_tipo: "card", ref_id: ITEM, destinatario_id: ANA, comentario: "olha este aqui" });
    expect(document.querySelector("[data-encaminhado]")?.textContent).toContain("Encaminhado para Ana");
    // "Abrir conversa" é um botão que abre o mesmo chat flutuante do perfil (não um link para a aba).
    expect(modal()!.querySelector("a")).toBeNull();
    const ouvinte = vi.fn();
    window.addEventListener(EVENTO_ABRIR_CHAT, ouvinte);
    await clicar(modal()!.querySelector("[data-acao-conversa]"));
    window.removeEventListener(EVENTO_ABRIR_CHAT, ouvinte);
    expect((ouvinte.mock.calls[0]?.[0] as CustomEvent<string>).detail).toBe(ANA);
  });

  it("a lista é um grupo de rádio: dica sem escolha, só um colega no Tab, setas escolhem e a busca nasce com o foco", async () => {
    const c = cliente();
    await abrir(c);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(document.activeElement).toBe(modal()!.querySelector("input[type='search']"));
    const lista = modal()!.querySelector("[role='radiogroup']") as HTMLElement;
    expect(lista).not.toBeNull();
    expect(modal()!.querySelector("[data-dica-encaminhar]")?.textContent).toContain("Escolha um colega");
    const radios = () => [...lista.querySelectorAll<HTMLElement>("[role='radio']")];
    expect(radios().map((r) => r.tabIndex)).toEqual([0, -1]);
    await act(async () => {
      lista.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    // Sem nada marcado, a primeira seta cai no primeiro colega; a seguinte, no segundo.
    expect(radios().map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    await act(async () => {
      lista.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    expect(radios().map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, 0]);
    expect(radios()[1]?.querySelector("svg")).not.toBeNull(); // o escolhido ganha o ícone, não só a cor
    expect(modal()!.querySelector("[data-dica-encaminhar]")).toBeNull();
  });

  it("sem recado, não manda o campo comentário", async () => {
    const c = cliente();
    await abrir(c);
    await clicar(document.querySelector(`[data-destinatario='${BIA}']`));
    await clicar(botao(modal()!, "Encaminhar"));
    expect(c.encaminhar).toHaveBeenCalledWith({ ref_tipo: "card", ref_id: ITEM, destinatario_id: BIA });
  });

  it("recado acima de 500 caracteres bloqueia o envio", async () => {
    const c = cliente();
    await abrir(c);
    await clicar(document.querySelector(`[data-destinatario='${ANA}']`));
    await digitar(modal()!.querySelector("input[type='text']"), "x".repeat(LIMITE_RECADO_ENCAMINHAR + 1));
    expect(botao(modal()!, "Encaminhar")?.disabled).toBe(true);
    expect(modal()!.textContent).toContain(`${LIMITE_RECADO_ENCAMINHAR + 1}/${LIMITE_RECADO_ENCAMINHAR}`);
  });

  it("recusa do servidor vira mensagem clara e não marca como enviado", async () => {
    const c = cliente({ encaminhar: vi.fn(async () => falha(403, "destinatario_sem_acesso")) });
    await abrir(c);
    await clicar(document.querySelector(`[data-destinatario='${ANA}']`));
    await clicar(botao(modal()!, "Encaminhar"));
    expect(modal()!.querySelector("[role='alert']")?.textContent).toContain("não tem acesso");
    expect(document.querySelector("[data-encaminhado]")).toBeNull();
  });

  it("falha ao carregar a lista é avisada, e lista vazia diz que ninguém mais tem acesso", async () => {
    await abrir(cliente({ destinatariosDoEncaminhamento: vi.fn(async () => falha(404, "http_404")) }));
    expect(modal()!.textContent).toContain("não tem mais acesso");
    tela?.desmontar();
    document.body.innerHTML = "";
    await abrir(cliente({ destinatariosDoEncaminhamento: vi.fn(async () => ok({ itens: [] })) }));
    expect(modal()!.textContent).toContain("Ninguém mais tem acesso a este item.");
  });

  it("BotaoEncaminhar só abre o modal ao clicar, e só carrega a lista então", async () => {
    const c = cliente();
    tela = montar();
    await tela.render(<BotaoEncaminhar tipo="cidadao" itemId={ITEM} cliente={c} />);
    expect(modal()).toBeNull();
    expect(c.destinatariosDoEncaminhamento).not.toHaveBeenCalled();
    await clicar(document.querySelector("[data-encaminhar='cidadao']"));
    expect(modal()).not.toBeNull();
    expect(c.destinatariosDoEncaminhamento).toHaveBeenCalledWith("cidadao", ITEM);
  });
});

describe("encaminhamento no chat", () => {
  const base: Omit<Mensagem, "id" | "texto"> = {
    autor_id: ANA,
    autor_nome: "Ana",
    autor_avatar_versao: null,
    autor_handle: "ana",
    destinatario_id: null,
    area_id: null,
    criado_em: "2026-12-10T12:00:00Z",
    reacoes: [],
  };

  it("a bolha mostra o cartão do item (sem texto vazio); sem acesso, só o aviso", async () => {
    // A API devolve a mais nova primeiro; a tela inverte para a ordem cronológica.
    const itens: Mensagem[] = [
      { ...base, id: "m2", texto: "e este?", criado_em: "2026-12-10T12:05:00Z", referencia: { tipo: "protocolo", id: ITEM, disponivel: false, titulo: "Item restrito ou indisponível", subtitulo: null, status: null } },
      { ...base, id: "m1", texto: "", referencia: { tipo: "card", id: ITEM, disponivel: true, titulo: "Ofício à Seplag", subtitulo: null, status: "a_fazer" } },
    ];
    tela = montar();
    const c = cliente({ mensagens: vi.fn(async () => ok({ itens, proximo_cursor: null })) });
    await tela.render(<Mensagens cliente={c} usuarioId={BIA} membros={[]} areas={[]} conversaCom={null} />);
    const artigos = [...tela.caixa.querySelectorAll("article")];
    expect(artigos).toHaveLength(2);
    const [primeira, segunda] = artigos as [HTMLElement, HTMLElement];
    expect(primeira.querySelector("[data-referencia='card'][data-disponivel='true'] a")?.getAttribute("href")).toBe(destinoDaReferencia("card", ITEM));
    expect(primeira.textContent).toContain("Ofício à Seplag");
    expect(segunda.querySelector("[data-referencia='protocolo'][data-disponivel='false']")).not.toBeNull();
    expect(segunda.querySelector("[data-referencia] a")).toBeNull();
    expect(segunda.textContent).toContain("e este?");
  });
});
