import { describe, expect, it } from "vitest";

import { ehNotificacao, type Notificacao } from "./api";
import { textoDaNotificacao } from "./texto";

const BASE: Notificacao = {
  id: "n1",
  tipo: "convite_agenda",
  contagem: 1,
  tarefa_id: null,
  mensagem_id: null,
  compromisso_id: "c1",
  autor_id: "u1",
  autor_nome: "Ana Souza",
  autor_avatar_versao: null,
  comentario_id: null,
  relogio: null,
  criada_em: "2026-12-11T10:00:00+00:00",
  atualizada_em: "2026-12-11T10:00:00+00:00",
  lida: false,
  tarefa_titulo: null,
};

describe("convite de agenda no sininho", () => {
  it("é um ponteiro: sem card, sem mensagem, com o compromisso e o autor", () => {
    expect(ehNotificacao(BASE)).toBe(true);
    expect(ehNotificacao({ ...BASE, compromisso_id: null })).toBe(false);
    expect(ehNotificacao({ ...BASE, tarefa_id: "t1", tarefa_titulo: "x" })).toBe(false);
    expect(ehNotificacao({ ...BASE, autor_id: null })).toBe(false);
  });

  it("o texto nomeia quem convidou e nunca traz o título", () => {
    expect(textoDaNotificacao(BASE)).toBe("Ana Souza convidou você para um compromisso");
  });

  it("os tipos antigos continuam exigindo o card", () => {
    expect(ehNotificacao({ ...BASE, tipo: "comentario", compromisso_id: undefined })).toBe(false);
  });
});

describe("escala atualizada no sininho", () => {
  const ESCALA: Notificacao = { ...BASE, tipo: "escala_atualizada", compromisso_id: null, escala_id: "e1" };

  it("é um ponteiro único: sem card, sem mensagem, com a regra; sem RSVP", () => {
    expect(ehNotificacao(ESCALA)).toBe(true);
    expect(ehNotificacao({ ...ESCALA, escala_id: null })).toBe(false);
    expect(ehNotificacao({ ...ESCALA, tarefa_id: "t1", tarefa_titulo: "x" })).toBe(false);
  });

  it("o texto diz só quem atualizou, nunca o tipo nem os dias", () => {
    expect(textoDaNotificacao(ESCALA)).toBe("Ana Souza atualizou a sua escala");
  });
});
