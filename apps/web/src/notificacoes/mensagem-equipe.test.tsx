// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { clicar, esperar, montar, ok } from "../mesa/teste-apoio";
import { ehNotificacao, ehTipoDeMensagem, type ClienteDoSininho, type Notificacao } from "./api";
import { Sininho } from "./Sininho";
import { textoDaNotificacao } from "./texto";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const AUTOR = "00000000-0000-4000-8000-000000000003";
const base: Notificacao = {
  id: "d0000000-0000-4000-8000-000000000001",
  tipo: "mensagem",
  contagem: 1,
  tarefa_id: null,
  mensagem_id: "m0000000-0000-4000-8000-000000000001",
  autor_id: AUTOR,
  autor_nome: "Coordenadora Atend.",
  autor_avatar_versao: null,
  comentario_id: null,
  relogio: null,
  criada_em: new Date().toISOString(),
  atualizada_em: new Date().toISOString(),
  lida: false,
  tarefa_titulo: null,
};

describe("notificação de mensagem da equipe", () => {
  it("o texto diz quem mandou e quantas, sem nunca ter o texto da mensagem", () => {
    expect(textoDaNotificacao(base)).toBe("Coordenadora Atend. enviou uma mensagem para você");
    expect(textoDaNotificacao({ ...base, contagem: 3 })).toBe("3 novas mensagens (a última de Coordenadora Atend.)");
    expect(textoDaNotificacao({ ...base, tipo: "mencao_mural" })).toBe("Coordenadora Atend. mencionou você no mural da equipe");
    expect(ehTipoDeMensagem("mensagem") && ehTipoDeMensagem("mencao_mural") && !ehTipoDeMensagem("status")).toBe(true);
  });

  it("o validador aceita mensagem sem card e recusa as incoerências que o banco proíbe", () => {
    expect(ehNotificacao(base)).toBe(true);
    expect(ehNotificacao({ ...base, tipo: "mencao_mural" })).toBe(true);
    expect(ehNotificacao({ ...base, tarefa_id: "c0000000-0000-4000-8000-00000000000a" })).toBe(false); // mensagem com card
    expect(ehNotificacao({ ...base, mensagem_id: null })).toBe(false);
    expect(ehNotificacao({ ...base, autor_id: null })).toBe(false);
    // Tipo de card sem card ou com mensagem também é recusado.
    expect(ehNotificacao({ ...base, tipo: "comentario" })).toBe(false);
    expect(ehNotificacao({ ...base, tipo: "comentario", tarefa_id: "c0000000-0000-4000-8000-00000000000a", mensagem_id: null, tarefa_titulo: "Card" })).toBe(true);
    expect(ehNotificacao({ ...base, tipo: "comentario", tarefa_id: "c0000000-0000-4000-8000-00000000000a", mensagem_id: base.mensagem_id, tarefa_titulo: "Card" })).toBe(false);
  });

  it("no sininho, a mensagem direta abre a conversa e o mural abre o mural", async () => {
    const cliente: ClienteDoSininho = {
      contagem: vi.fn(async () => ok({ nao_lidas: 2 })),
      listar: vi.fn(async () => ok({ itens: [base, { ...base, id: "d0000000-0000-4000-8000-000000000002", tipo: "mencao_mural" as const }], proximo_cursor: null })),
      marcarLida: vi.fn(async () => ok(null)),
      marcarTodasComoLidas: vi.fn(async () => ok({ marcadas: 0 })),
    };
    tela = montar();
    await tela.render(<Sininho cliente={cliente} sinalAbrir={0} />);
    await clicar(tela.caixa.querySelector("button[aria-label^='Notificações']"));
    await esperar();
    const links = [...document.querySelectorAll("a[href^='#/equipe']")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([`#/equipe/mensagens/${AUTOR}`, "#/equipe/mensagens"]);
    expect(links[0]?.textContent).toContain("Mensagem direta");
    expect(links[1]?.textContent).toContain("Mural da equipe");
    expect(document.querySelector("a[href^='#/mesa/card/']")).toBeNull();
  });
});
