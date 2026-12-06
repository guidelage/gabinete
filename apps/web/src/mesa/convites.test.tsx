// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { ehCardLista, ehConviteCard, ehElegivelConvite, type ConviteCard, type ElegivelConvite } from "./api";
import { ConvitesCard, MAX_CONVITES, filtrarElegiveisConvite } from "./ConvitesCard";
import { DetalheCard } from "./DetalheCard";
import { MinhaFila } from "./MinhaFila";
import { Quadro } from "./Quadro";
import {
  AREA_ATEND,
  AREA_FISC,
  EU,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  digitar,
  esperar,
  falha,
  montar,
  ok,
  pagina,
} from "./teste-apoio";

const ASSESSOR_FISC = "00000000-0000-4000-8000-000000000004";
const ASSESSORA_COM = "00000000-0000-4000-8000-000000000099";

const ELEGIVEL_FISC: ElegivelConvite = {
  id: ASSESSOR_FISC,
  nome: "Assessor Fiscalização",
  avatar_versao: null,
  handle: "assessor.fiscalizacao",
  areas: ["Fiscalização"],
};

const ELEGIVEL_COM: ElegivelConvite = {
  id: ASSESSORA_COM,
  nome: "Helena Comunicação",
  avatar_versao: 2,
  handle: "helena.comunicacao",
  areas: ["Comunicação"],
};

function convite(parcial: Partial<ConviteCard> = {}): ConviteCard {
  return {
    tarefa_id: "c0000000-0000-4000-8000-000000000001",
    usuario_id: ASSESSOR_FISC,
    nome: "Assessor Fiscalização",
    avatar_versao: null,
    handle: "assessor.fiscalizacao",
    areas: ["Fiscalização"],
    concedido_por: EU,
    concedido_por_nome: "Coordenadora Atend.",
    criado_em: "2026-12-05T14:00:00+00:00",
    ...parcial,
  };
}

let tela: ReturnType<typeof montar>;
afterEach(() => {
  tela?.desmontar();
  document.body.innerHTML = "";
});

describe("Colaboração cruzada por convite (PR #44)", () => {
  it("valida formatos de resposta da API (ehConviteCard, ehElegivelConvite e convidado em ehCardLista)", () => {
    expect(ehConviteCard(convite())).toBe(true);
    expect(ehConviteCard({ ...convite(), handle: null, concedido_por: null, concedido_por_nome: null })).toBe(true);
    expect(ehConviteCard({ ...convite(), areas: [123] })).toBe(false);

    expect(ehElegivelConvite(ELEGIVEL_FISC)).toBe(true);
    expect(ehElegivelConvite({ ...ELEGIVEL_FISC, handle: null })).toBe(true);
    expect(ehElegivelConvite({ ...ELEGIVEL_FISC, id: null })).toBe(false);

    const c = card();
    expect(ehCardLista(c)).toBe(true);
    expect(ehCardLista({ ...c, convidado: true })).toBe(true);
    expect(ehCardLista({ ...c, convidado: "sim" })).toBe(false);
  });

  it("filtrarElegiveisConvite busca por @handle, nome sem acento e área, priorizando prefixo", () => {
    const lista = [ELEGIVEL_COM, ELEGIVEL_FISC];
    expect(filtrarElegiveisConvite(lista, "@assessor.fisc").map((p) => p.id)).toEqual([ASSESSOR_FISC]);
    expect(filtrarElegiveisConvite(lista, "fiscalizacao").map((p) => p.id)).toEqual([ASSESSOR_FISC]);
    expect(filtrarElegiveisConvite(lista, "comunicacao").map((p) => p.id)).toEqual([ASSESSORA_COM]);
    expect(filtrarElegiveisConvite(lista, "helena").map((p) => p.id)).toEqual([ASSESSORA_COM]);
  });

  it("em card interno: filtra, navega por teclado (Esc não vaza, Enter não submete form), convida e revoga", async () => {
    const cliente = clienteFalso({
      convites: async () => ok([]),
      elegiveisConvite: async () => ok([ELEGIVEL_FISC, ELEGIVEL_COM]),
      convidar: async (_cid: string, alvo: { usuario_id?: string; handle?: string }) =>
        ok(
          alvo.usuario_id === ASSESSORA_COM || alvo.handle === "@helena.comunicacao"
            ? convite({
                usuario_id: ASSESSORA_COM,
                nome: "Helena Comunicação",
                handle: "helena.comunicacao",
                areas: ["Comunicação"],
              })
            : convite(),
        ),
      revogarConvite: async () => ok(null),
    });
    const submitForm = vi.fn((e: Event) => e.preventDefault());
    const escNoDialogo = vi.fn();

    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <div onKeyDown={(e) => e.key === "Escape" && escNoDialogo()}>
          <form onSubmit={(e) => submitForm(e.nativeEvent)}>
            <ConvitesCard cliente={cliente} cardId="c-1" confidencialidade="interno" />
          </form>
        </div>
      </ProvedorAvisos>,
    );

    const campo = tela.caixa.querySelector("input[role='combobox']") as HTMLInputElement;
    expect(campo).toBeTruthy();

    // Digitar abre o listbox; Esc fecha apenas a lista (stopPropagation) sem vazar para o contêiner pai.
    await digitar(campo, "@helena");
    expect(tela.caixa.querySelectorAll("[role='option']")).toHaveLength(1);
    await act(async () => {
      campo.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await esperar();
    expect(tela.caixa.querySelector("[role='listbox']")).toBeNull();
    expect(escNoDialogo).not.toHaveBeenCalled();

    // Seta para baixo reabre, Enter escolhe a pessoa sem submeter o formulário do card.
    await act(async () => {
      campo.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    await esperar();
    expect(tela.caixa.querySelector("[role='listbox']")).not.toBeNull();
    await act(async () => {
      campo.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await esperar();
    expect(submitForm).not.toHaveBeenCalled();
    expect(cliente.convidar).toHaveBeenCalledWith("c-1", { usuario_id: ASSESSORA_COM });
    expect(tela.caixa.textContent).toContain("Helena Comunicação");
    expect(tela.caixa.textContent).toContain("@helena.comunicacao");

    // Também aceita digitar @handle direto e clicar em "Dar acesso".
    await digitar(campo, "@assessor.oculto");
    await clicar(botao(tela.caixa, "Dar acesso"));
    expect(cliente.convidar).toHaveBeenLastCalledWith("c-1", { handle: "@assessor.oculto" });

    // Revogar pelo botão com nome acessível desambiguado.
    await clicar(botao(tela.caixa, "Revogar acesso de Helena Comunicação"));
    expect(cliente.revogarConvite).toHaveBeenCalledWith("c-1", ASSESSORA_COM);
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
  });

  it("em card restrito: explica o bloqueio e não chama as rotas de convite", async () => {
    const cliente = clienteFalso();
    tela = montar();
    await tela.render(<ConvitesCard cliente={cliente} cardId="c-rest" confidencialidade="restrito" />);

    expect(tela.caixa.textContent).toContain("Card restrito não aceita convites entre áreas");
    expect(tela.caixa.querySelector("input[role='combobox']")).toBeNull();
    expect(cliente.convites).not.toHaveBeenCalled();
    expect(cliente.elegiveisConvite).not.toHaveBeenCalled();
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
  });

  it("mostra mensagens claras para erros da API e bloqueia novo envio no teto de 20 convites", async () => {
    const vinte = Array.from({ length: MAX_CONVITES }, (_, i) =>
      convite({
        usuario_id: `00000000-0000-4000-8000-${String(i + 10).padStart(12, "0")}`,
        nome: `Pessoa ${i + 1}`,
        handle: `pessoa.${i + 1}`,
      }),
    );
    const cliente = clienteFalso({
      convites: async () => ok(vinte),
      elegiveisConvite: async () => ok([ELEGIVEL_FISC]),
    });
    tela = montar();
    await tela.render(<ConvitesCard cliente={cliente} cardId="c-lotado" confidencialidade="interno" />);
    expect(tela.caixa.textContent).toContain("20 pessoas convidadas, o máximo");
    expect(tela.caixa.querySelector("input[role='combobox']")).toBeNull();

    // Erro do servidor (ex.: duplicado ou handle inválido) aparece em role="alert".
    tela.desmontar();
    const clienteErro = clienteFalso({
      convites: async () => ok([]),
      elegiveisConvite: async () => ok([]),
      convidar: async () => falha(422, "handle_invalido"),
    });
    tela = montar();
    await tela.render(<ConvitesCard cliente={clienteErro} cardId="c-erro" confidencialidade="interno" />);
    const campo = tela.caixa.querySelector("input[role='combobox']") as HTMLInputElement;
    await digitar(campo, "@a..b");
    await clicar(botao(tela.caixa, "Dar acesso"));
    expect(tela.caixa.querySelector("[role='alert']")?.textContent).toContain("Informe um @handle válido");
  });

  it("DetalheCard: quem escreve vê Acesso por convite; convidado (somente leitura) não vê e não chama /convites", async () => {
    const c = card({ area_id: AREA_ATEND, area_codigo: "atendimento", confidencialidade: "interno", convidado: true });
    const areaEscrita = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", pode_escrever: true });
    const areaSoLeitura = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", pode_escrever: false });

    const clienteConvidado = clienteFalso({ card: async () => ok(c) });
    tela = montar();
    await tela.render(
      <DetalheCard
        cliente={clienteConvidado}
        cardId={c.id}
        areas={[areaSoLeitura]}
        usuarioId={ASSESSOR_FISC}
        aoFechar={() => undefined}
        aoMudar={() => undefined}
      />,
    );
    expect(document.body.textContent).not.toContain("Acesso por convite");
    expect(clienteConvidado.convites).not.toHaveBeenCalled();
    expect(clienteConvidado.elegiveisConvite).not.toHaveBeenCalled();
    // Convidado continua podendo comentar.
    expect(document.body.textContent).toContain("Comentários");

    tela.desmontar();
    const clienteAutora = clienteFalso({
      card: async () => ok({ ...c, convidado: false }),
      convites: async () => ok([convite()]),
      elegiveisConvite: async () => ok([ELEGIVEL_COM]),
    });
    tela = montar();
    await tela.render(
      <DetalheCard
        cliente={clienteAutora}
        cardId={c.id}
        areas={[areaEscrita]}
        usuarioId={EU}
        aoFechar={() => undefined}
        aoMudar={() => undefined}
      />,
    );
    expect(document.body.textContent).toContain("Acesso por convite");
    expect(document.body.textContent).toContain("@assessor.fiscalizacao");
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
  });

  it("MinhaFila: exibe selo discreto da área de origem em card convidado sem inflar o WIP pessoal", async () => {
    const atend = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", ve_cards: false, pode_escrever: false });
    const fisc = area({ id: AREA_FISC, codigo: "fiscalizacao", nome: "Fiscalização", membro: true });
    const meuEmAndamento = card({
      titulo: "Vistoria própria",
      area_id: AREA_FISC,
      area_codigo: "fiscalizacao",
      responsavel_id: ASSESSOR_FISC,
      status: "em_andamento",
      convidado: false,
    });
    const convidadoEmAndamento = card({
      titulo: "Demanda conjunta da Saúde",
      area_id: AREA_ATEND,
      area_codigo: "atendimento",
      responsavel_id: EU,
      status: "em_andamento",
      convidado: true,
    });
    const cliente = clienteFalso({
      areas: async () => ok([fisc, atend]),
      minhaFila: async () => pagina([meuEmAndamento, convidadoEmAndamento]),
    });
    tela = montar();
    await tela.render(<MinhaFila cliente={cliente} usuarioId={ASSESSOR_FISC} />);

    const selos = [...tela.caixa.querySelectorAll("[data-convidado-area]")].map((s) => s.textContent?.trim());
    expect(selos).toEqual(["Convidado · Atendimento"]);
    // Só 1 card é de responsabilidade própria em andamento (o convidado pertence a EU, não a ASSESSOR_FISC).
    expect(tela.caixa.querySelector("aside[aria-label='Pulso da fila']")?.textContent).toContain("1/3");
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
  });

  it("Quadro sem áreas visíveis ainda abre DetalheCard quando recebe cardDoLink de um convite", async () => {
    const c = card({
      titulo: "Card aberto pelo link de convite",
      area_id: AREA_ATEND,
      area_codigo: "atendimento",
      convidado: true,
    });
    const cliente = clienteFalso({
      areas: async () => ok([]),
      card: async () => ok(c),
    });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={ASSESSOR_FISC} areas={[]} cardDoLink={c.id} />);
    expect(document.body.textContent).toContain("Card aberto pelo link de convite");
    expect(cliente.convites).not.toHaveBeenCalled();
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
  });
});
