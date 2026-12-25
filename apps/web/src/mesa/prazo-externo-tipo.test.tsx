// @vitest-environment happy-dom
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Card, TipoCard } from "./api";
import { DetalheCard } from "./DetalheCard";
import { ItemCard } from "./ItemCard";
import { NovoCard } from "./NovoCard";
import { PrazosCard } from "./PrazosCard";
import { sinalDePrazo } from "./regras";
import { AREA_ATEND, EU, area, botao, card, clicar, clienteFalso, digitar, montar, ok, opcoesDe } from "./teste-apoio";

// 25/12/2026 às 22h em São Paulo, já 26/12 em UTC: "hoje" tem de ser 25.
const AGORA = new Date("2026-12-26T01:00:00Z");

let tela: ReturnType<typeof montar>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
});
afterEach(() => {
  tela?.desmontar();
  vi.useRealTimers();
});

const BASE = "Lei 12.527/2011 · LAI 20 dias";
const LINK = "https://exemplo.invalid/lei";
const externo = (dia: string): Partial<Card> => ({
  prazo_externo: dia,
  prazo_externo_base_legal: BASE,
  prazo_externo_url: LINK,
});
const coordenada = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });
const soEscreve = { ...coordenada, coordena: false };
const tipo = (n: number, nome: string, exige_revisao: boolean): TipoCard => ({
  id: `d0000000-0000-4000-8000-00000000000${n}`,
  nome,
  exige_revisao,
  primeira_acao_du: null,
  conclusao_du: 10,
  sla_observacao: null,
});
const PEDIDO = tipo(1, "Pedido de informação", true);
const ANALISE = tipo(2, "Análise de ato", false);

describe("sinal de prazo com prazo externo", () => {
  it("só prazo externo: mostra a data, não apenas Atenção", () => {
    const sinal = sinalDePrazo(card({ ...externo("2026-12-26"), situacao_prazo: "atencao" }));
    expect(sinal).toMatchObject({ origem: "externo", data: "2026-12-26", texto: "Legal 26/12", nivel: "atencao" });
    expect(sinal?.frase).toContain("Prazo externo 26/12/2026 (vence em breve)");
    expect(sinal?.frase).toContain(BASE);
  });

  it("com os dois, vale o mais próximo e a frase cita o outro", () => {
    const sinal = sinalDePrazo(card({ prazo_interno: "2026-12-24", ...externo("2027-01-10") }));
    expect(sinal).toMatchObject({ origem: "interno", data: "2026-12-24", nivel: "perigo" });
    expect(sinal?.frase).toContain("10/01/2027");
  });

  it("empate: o prazo legal vem primeiro", () => {
    const sinal = sinalDePrazo(card({ prazo_interno: "2027-01-10", ...externo("2027-01-10") }));
    expect(sinal?.origem).toBe("externo");
  });

  it("SLA sem prazo digitado também leva a data", () => {
    const sinal = sinalDePrazo(
      card({ sla_situacao: "estourado", sla_relogio: "conclusao", sla_vence_em: "2026-12-18" }),
    );
    expect(sinal).toMatchObject({ origem: "sla", data: "2026-12-18", texto: "Atrasado 18/12", nivel: "perigo" });
  });

  it("card encerrado mostra a data sem cor", () => {
    const sinal = sinalDePrazo(card({ ...externo("2026-12-01"), status: "concluido" }));
    expect(sinal).toMatchObject({ texto: "Legal 01/12", nivel: null });
  });

  it("o cartão do quadro escreve a data do prazo legal", () => {
    const html = renderToString(<ItemCard card={card(externo("2026-12-20"))} aoAbrir={() => undefined} />);
    expect(html).toContain("Legal 20/12");
    expect(html).not.toContain("style=");
  });
});

describe("link da norma", () => {
  it.each(["javascript:alert(1)", "data:text/html,x", "http://exemplo.invalid/lei"])("%s não vira link", (url) => {
    const html = renderToString(<PrazosCard card={card({ ...externo("2027-01-10"), prazo_externo_url: url })} />);
    expect(html).not.toContain("<a ");
  });
});

async function detalhe(c: Card, areaDoCard = coordenada) {
  const cliente = clienteFalso({
    card: async () => ok(c),
    tipos: async () => ok([PEDIDO, ANALISE]),
    editar: async () => ok({ ...c, versao: 2 }),
  });
  tela = montar();
  await tela.render(
    <DetalheCard cliente={cliente} cardId={c.id} areas={[areaDoCard]} usuarioId={EU} aoFechar={() => undefined} aoMudar={() => undefined} />,
  );
  return cliente;
}

const salvar = () => clicar(botao(document.body, "Salvar alterações"));
const campo = (id: string) => document.getElementById(id);

describe("detalhe do card", () => {
  it("edita a base legal e o link do prazo externo", async () => {
    const c = card(externo("2027-01-10"));
    const cliente = await detalhe(c);
    await digitar(campo("ed-externo-base"), "Regimento Interno ALERJ");
    await digitar(campo("ed-externo-url"), "https://exemplo.invalid/regimento");
    await salvar();
    expect(cliente.editar).toHaveBeenCalledWith(c.id, {
      prazo_externo_base_legal: "Regimento Interno ALERJ",
      prazo_externo_url: "https://exemplo.invalid/regimento",
      versao: 1,
    });
  });

  it("link que não é https não sai da tela", async () => {
    const cliente = await detalhe(card(externo("2027-01-10")));
    await digitar(campo("ed-externo-url"), "javascript:alert(1)");
    await salvar();
    expect(cliente.editar).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("O link precisa começar com https://");
  });

  it("mostra o tipo e manda a troca", async () => {
    const c = card({ tipo_demanda_id: PEDIDO.id, exige_revisao: true });
    const cliente = await detalhe(c);
    expect(campo("ed-tipo")?.textContent).toContain(PEDIDO.nome);
    await digitar(campo("ed-tipo"), ANALISE.id);
    await salvar();
    expect(cliente.editar).toHaveBeenCalledWith(c.id, { tipo_demanda_id: ANALISE.id, versao: 1 });
  });

  it("quem não coordena não recebe a opção de tirar a revisão obrigatória", async () => {
    await detalhe(card({ tipo_demanda_id: PEDIDO.id, exige_revisao: true }), soEscreve);
    expect((await opcoesDe(campo("ed-tipo"))).map((o) => o.valor)).toEqual([PEDIDO.id]);
  });

  it("card encerrado mostra o tipo sem deixar trocar", async () => {
    await detalhe(card({ tipo_demanda_id: ANALISE.id, status: "concluido" }));
    expect(campo("ed-tipo")).toBeNull();
    expect(document.body.textContent).toContain(ANALISE.nome);
  });
});

describe("novo card", () => {
  it("manda o prazo externo com base e link, e exige os dois", async () => {
    const cliente = clienteFalso();
    tela = montar();
    await tela.render(<NovoCard cliente={cliente} area={coordenada} membros={[]} aoFechar={() => undefined} aoCriar={() => undefined} />);
    await digitar(campo("nc-titulo"), "Ofício");
    await clicar(campo("nc-externo"));
    await clicar(botao(document.body, "Hoje"));
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.criar).not.toHaveBeenCalled();
    await digitar(campo("nc-externo-base"), BASE);
    await digitar(campo("nc-externo-url"), LINK);
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.criar).toHaveBeenCalledWith(expect.objectContaining(externo("2026-12-25")));
  });
});
