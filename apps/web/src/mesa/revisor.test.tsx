// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { textoDaNotificacao } from "../notificacoes/texto";
import type { Card, TipoCard } from "./api";
import { DetalheCard } from "./DetalheCard";
import { ItemCard } from "./ItemCard";
import { MinhaFila } from "./MinhaFila";
import { NovoCard } from "./NovoCard";
import {
  AREA_ATEND,
  CHEFIA,
  ESTAGIARIA,
  EU,
  MEMBROS,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  digitar,
  escolherValor,
  esperar,
  montar,
  ok,
  opcoesDe,
  pagina,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const atendimento = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });
const PEDIDO: TipoCard = {
  id: "d0000000-0000-4000-8000-000000000001",
  nome: "Pedido de informação",
  exige_revisao: true,
  primeira_acao_du: null,
  conclusao_du: 10,
  sla_observacao: null,
};
const seletor = (id: string) => document.getElementById(id) as HTMLButtonElement;

async function novoCard(cliente: ReturnType<typeof clienteFalso>) {
  tela = montar();
  await tela.render(
    <NovoCard cliente={cliente} area={atendimento} membros={MEMBROS} aoFechar={() => {}} aoCriar={() => {}} />,
  );
  await esperar();
}

async function detalhe(c: Card, cliente = clienteFalso({ card: vi.fn(async () => ok(c)) })) {
  tela = montar();
  await tela.render(
    <DetalheCard cliente={cliente} cardId={c.id} areas={[atendimento]} usuarioId={EU} aoFechar={() => {}} aoMudar={() => {}} />,
  );
  await esperar();
  return cliente;
}

const CHEFE = { id: CHEFIA, nome: "Chefia Teste" };
const EU_REVISO = { id: EU, nome: "Coordenadora Atend." };
const aviso = () => document.querySelector("[data-aviso-de-revisao]")?.textContent;

describe("Revisor no card", () => {
  it("lista só quem pode aprovar, com a coordenação automática no topo, e envia o escolhido", async () => {
    const cliente = clienteFalso();
    await novoCard(cliente);
    const opcoes = await opcoesDe(seletor("nc-revisor"));
    expect(opcoes.map((o) => o.valor)).toEqual(["", CHEFIA, EU]);
    expect(opcoes[0]?.texto).toBe("Coordenação da área (automático)");

    await digitar(document.getElementById("nc-titulo"), "Ofício");
    await escolherValor(seletor("nc-revisor"), CHEFIA);
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.criar).toHaveBeenCalledWith(expect.objectContaining({ revisor_id: CHEFIA }));
  });

  it("sem revisor escolhido o POST não leva o campo", async () => {
    const cliente = clienteFalso();
    await novoCard(cliente);
    await digitar(document.getElementById("nc-titulo"), "Ofício");
    await clicar(botao(document.body, "Criar card"));
    expect(vi.mocked(cliente.criar).mock.calls[0]?.[0]).not.toHaveProperty("revisor_id");
  });

  it("tipo com revisão obrigatória traz o campo para fora de 'Mais opções'", async () => {
    await novoCard(clienteFalso({ tipos: vi.fn(async () => ok([PEDIDO])) }));
    expect(seletor("nc-revisor").closest("details")).not.toBeNull();
    await escolherValor(seletor("nc-tipo"), PEDIDO.id);
    expect(seletor("nc-revisor").closest("details")).toBeNull();
    expect(document.querySelectorAll("#nc-revisor")).toHaveLength(1);
  });

  it("no detalhe, trocar o revisor salva só revisor_id", async () => {
    const c = card({ status: "em_andamento", revisor_id: CHEFIA, revisor_nome: "Chefia Teste" });
    const cliente = await detalhe(c);
    await escolherValor(seletor("ed-revisor"), "");
    await clicar(botao(document.body, "Salvar alterações"));
    expect(cliente.editar).toHaveBeenCalledWith(c.id, { revisor_id: null, versao: 1 });
  });

  it("antes de enviar para revisão diz quem será avisado, sem contar quem envia", async () => {
    await detalhe(card({ status: "em_andamento", revisores_efetivos: [CHEFE, EU_REVISO] }));
    expect(aviso()).toBe("Você também revisa este card. Ao enviar para revisão, o aviso vai para: Chefia Teste.");
  });

  it("quando o único revisor é quem envia, diz que ninguém mais será avisado", async () => {
    await detalhe(card({ status: "em_andamento", revisor_id: EU, revisores_efetivos: [EU_REVISO] }));
    expect(aviso()).toBe("Você é quem revisa este card. Ao enviar para revisão, ninguém além de você será avisado.");
  });

  it("sem ninguém para revisar, não promete aviso", async () => {
    await detalhe(card({ status: "em_andamento", revisores_efetivos: [] }));
    expect(aviso()).toBe("Ao enviar para revisão, ninguém além de você será avisado.");
  });

  it("em revisão, o detalhe nomeia quem de fato revisa, não o revisor gravado que caiu", async () => {
    await detalhe(
      card({ status: "em_revisao", revisor_id: ESTAGIARIA, revisor_nome: "Estagiária Atend.", revisores_efetivos: [CHEFE] }),
    );
    expect(document.querySelector("[data-revisor]")?.textContent).toBe("Aguarda revisão de: Chefia Teste");
  });

  it("o cartão mostra quem de fato revisa, e só em revisão", async () => {
    tela = montar();
    const revisores_efetivos = [CHEFE, { id: ESTAGIARIA, nome: "Outra Pessoa" }];
    await tela.render(<ItemCard card={card({ status: "em_revisao", revisores_efetivos })} aoAbrir={() => {}} />);
    expect(tela.caixa.querySelector("[data-revisor-do-card]")?.textContent).toBe("Revisa: Chefia Teste e Outra Pessoa");
    await tela.render(<ItemCard card={card({ status: "em_andamento", revisores_efetivos })} aoAbrir={() => {}} />);
    expect(tela.caixa.querySelector("[data-revisor-do-card]")).toBeNull();
  });
});

describe("Fila 'Para revisar'", () => {
  it("um clique pede a fila de revisão e mostra o responsável, sem o Pulso", async () => {
    const pendente = card({ status: "em_revisao", responsavel_id: ESTAGIARIA, titulo: "Minuta" });
    const minhaFila = vi.fn(async (_c?: unknown, _a?: unknown, revisao?: boolean) => pagina(revisao ? [pendente] : []));
    tela = montar();
    await tela.render(<MinhaFila cliente={clienteFalso({ minhaFila })} usuarioId={EU} />);
    await esperar();
    await clicar(botao(tela.caixa, "Para revisar"));
    await esperar();
    expect(minhaFila).toHaveBeenLastCalledWith(null, null, true);
    expect(botao(tela.caixa, "Para revisar")?.getAttribute("aria-pressed")).toBe("true");
    expect(tela.caixa.textContent).toContain("Minuta");
    expect(tela.caixa.textContent).toContain("Responsável: Estagiária Atend.");
    expect(tela.caixa.querySelector('[aria-label="Pulso da fila"]')).toBeNull();
  });

  it("vazia, diz que não há o que revisar", async () => {
    tela = montar();
    await tela.render(<MinhaFila cliente={clienteFalso()} usuarioId={EU} />);
    await clicar(botao(tela.caixa, "Para revisar"));
    await esperar();
    expect(tela.caixa.textContent).toContain("Nada aguardando a sua revisão.");
  });
});

describe("Avisos no Sininho", () => {
  it("dizem que o card aguarda revisão ou foi devolvido", () => {
    const base = { contagem: 1, autor_nome: "Ana" };
    expect(textoDaNotificacao({ ...base, tipo: "revisao" })).toBe("Aguarda a sua revisão (enviado por Ana)");
    expect(textoDaNotificacao({ ...base, tipo: "devolucao" })).toBe("Ana devolveu o card para ajustes");
  });
});
