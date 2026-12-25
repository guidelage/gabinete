// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";

import { Dialog } from "../components/ui/dialog";
import { DetalheCard, mesclarRascunho } from "./DetalheCard";
import { MinhaFila } from "./MinhaFila";
import { NovoCard } from "./NovoCard";
import { Quadro } from "./Quadro";
import {
  AREA_ATEND,
  AREA_FISC,
  ESTAGIARIA,
  EU,
  MEMBROS,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  digitar,
  escolherNoCombobox,
  esperar,
  falha,
  montar,
  ok,
  opcoesDoCombobox,
  pagina,
  valorDoCombobox,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });
const FISC = area({ id: AREA_FISC, codigo: "fiscalizacao", nome: "Fiscalização" });
const OCULTA = area({ id: "a0000000-0000-4000-8000-000000000009", codigo: "comunicacao", nome: "Comunicação", ve_cards: false });

function colunas(): { titulo: string; contagem: string; cards: string[] }[] {
  return [...tela.caixa.querySelectorAll("section[aria-labelledby^='col-']")].map((s) => ({
    titulo: s.querySelector("h2 [data-titulo-coluna]")?.textContent ?? "",
    // O número visível (sem o texto só para leitor de tela).
    contagem: [...(s.querySelector("h2 .etiqueta")?.childNodes ?? [])]
      .filter((no) => no.nodeType === Node.TEXT_NODE)
      .map((no) => no.textContent)
      .join(""),
    // O título do cartão (sem o texto que só o leitor de tela ouve).
    cards: [...s.querySelectorAll("li button[data-card-id]")].map((b) => b.querySelector("[data-titulo-card]")?.textContent ?? ""),
  }));
}

describe("Quadro (por área)", () => {
  it("abre na área da pessoa, só lista áreas visíveis e mostra as 6 colunas com contagem", async () => {
    const cliente = clienteFalso({
      areas: async () => ok([FISC, ATEND, OCULTA]),
      cards: async ({ status }: { status: string }) =>
        status === "em_andamento" ? pagina([card({ titulo: "Em curso", status: "em_andamento", responsavel_id: ESTAGIARIA })]) : pagina([]),
    });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);

    expect(valorDoCombobox("area")).toBe("Atendimento"); // membro: abre aqui, mesmo não sendo a primeira da lista
    expect(await opcoesDoCombobox("area")).toEqual(["Fiscalização", "Atendimento"]);
    const cols = colunas();
    expect(cols.map((c) => c.titulo)).toEqual([
      "Backlog",
      "A fazer",
      "Em andamento",
      "Aguardando terceiro",
      "Em revisão",
      "Encerrados",
    ]);
    expect(cols[2]).toMatchObject({ contagem: "1", cards: ["Em curso"] });
    expect(tela.caixa.textContent).toContain("Estagiária Atend."); // nome do responsável vem dos membros
  });

  it("Carregar mais usa o cursor da API, soma os cards e a contagem mostra + enquanto houver mais", async () => {
    const chamadas: (string | null | undefined)[] = [];
    const cliente = clienteFalso({
      areas: async () => ok([ATEND]),
      cards: async ({ status, cursor }: { status: string; cursor?: string | null }) => {
        if (status !== "backlog") return pagina([]);
        chamadas.push(cursor);
        // Como a API: a página seguinte traz cards mais antigos (criado_em DESC).
        return cursor
          ? pagina([card({ titulo: "Segundo", status: "backlog", criado_em: "2026-11-28T09:00:00+00:00" })])
          : pagina([card({ titulo: "Primeiro", status: "backlog", criado_em: "2026-11-29T09:00:00+00:00" })], "CUR1");
      },
    });
    tela = montar();
    await tela.render(<Quadro cliente={cliente} usuarioId={EU} />);
    expect(colunas()[0]).toMatchObject({ contagem: "1+" });
    await clicar(botao(tela.caixa.querySelector("section[aria-labelledby='col-backlog']") ?? tela.caixa, "Carregar mais"));
    expect(chamadas).toEqual([null, "CUR1"]);
    expect(colunas()[0]).toMatchObject({ contagem: "2", cards: ["Primeiro", "Segundo"] });
    expect(botao(tela.caixa.querySelector("section[aria-labelledby='col-backlog']") ?? tela.caixa, "Carregar mais")).toBeUndefined();
  });

  it("Novo card só aparece para quem escreve na área", async () => {
    const soLe = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", pode_escrever: false });
    tela = montar();
    await tela.render(<Quadro cliente={clienteFalso({ areas: async () => ok([soLe]) })} usuarioId={EU} />);
    expect(botao(tela.caixa, "Novo card")).toBeUndefined();
    tela.desmontar();
    tela = montar();
    await tela.render(<Quadro cliente={clienteFalso({ areas: async () => ok([ATEND]) })} usuarioId={EU} />);
    expect(botao(tela.caixa, "Novo card")).toBeDefined();
  });

  it("sem área visível, explica e aponta para Minha fila", async () => {
    tela = montar();
    await tela.render(<Quadro cliente={clienteFalso({ areas: async () => ok([OCULTA]) })} usuarioId={EU} />);
    expect(tela.caixa.textContent).toContain("Minha fila");
    expect(tela.caixa.querySelector("#area")).toBeNull();
  });
});

describe("Minha fila", () => {
  it("lista os cards com status e carrega mais pelo cursor", async () => {
    const cliente = clienteFalso({
      minhaFila: async (c?: string | null) =>
        c ? pagina([card({ titulo: "Mais um", status: "em_revisao" })]) : pagina([card({ titulo: "Meu", status: "em_andamento" })], "C2"),
    });
    tela = montar();
    await tela.render(<MinhaFila cliente={cliente} usuarioId={EU} />);
    expect(tela.caixa.textContent).toContain("Meu");
    expect(tela.caixa.textContent).toContain("Em andamento");
    expect(tela.caixa.querySelector("h1 .etiqueta")?.firstChild?.textContent).toBe("1");
    expect(tela.caixa.querySelector("h1 .etiqueta")?.textContent).toContain("+");
    await clicar(botao(tela.caixa, "Carregar mais"));
    expect(tela.caixa.textContent).toContain("Mais um");
    expect(tela.caixa.querySelector("h1 .etiqueta")?.textContent).toBe("2 cards");
  });

  it("vazia, diz que não há card aberto", async () => {
    tela = montar();
    await tela.render(<MinhaFila cliente={clienteFalso()} usuarioId={EU} />);
    expect(tela.caixa.textContent).toContain("Nenhum card aberto");
  });
});

describe("Novo card", () => {
  it("valida antes de enviar: o título, com aria-invalid e mensagem ligada ao campo", async () => {
    const cliente = clienteFalso();
    tela = montar();
    await tela.render(<NovoCard cliente={cliente} area={ATEND} membros={MEMBROS} aoFechar={() => undefined} aoCriar={() => undefined} />);
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.criar).not.toHaveBeenCalled();
    const titulo = document.getElementById("nc-titulo");
    expect(titulo?.getAttribute("aria-invalid")).toBe("true");
    expect(titulo?.getAttribute("aria-describedby")).toBe("nc-titulo-erro");
    expect(document.getElementById("nc-titulo-erro")?.textContent).toBe("Informe o título.");
    expect(document.getElementById("nc-rotina-erro")).toBeNull(); // a rotina é opcional
    expect(document.activeElement).toBe(titulo); // o foco vai ao primeiro campo com erro
  });

  it("envia só o que a pessoa escolhe (sem criador, versão ou status de trabalho) e devolve o card criado", async () => {
    const criado = card({ titulo: "Novo" });
    const cliente = clienteFalso({ criar: async () => ok(criado) });
    let recebido: unknown = null;
    tela = montar();
    await tela.render(
      <NovoCard cliente={cliente} area={ATEND} membros={MEMBROS} aoFechar={() => undefined} aoCriar={(c) => (recebido = c)} />,
    );
    await digitar(document.getElementById("nc-titulo"), "  Ligar para a secretaria  ");
    await digitar(document.getElementById("nc-rotina"), "rotina semanal");
    expect(await opcoesDoCombobox("nc-responsavel")).toEqual(["Sem responsável", ...MEMBROS.map((m) => m.nome)]);
    await escolherNoCombobox("nc-responsavel", MEMBROS.find((m) => m.id === ESTAGIARIA)?.nome ?? "");
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.criar).toHaveBeenCalledWith({
      titulo: "Ligar para a secretaria",
      tipo_demanda_id: null,
      descricao: "",
      area_id: AREA_ATEND,
      origem: "rotina",
      rotina_descricao: "rotina semanal",
      responsavel_id: ESTAGIARIA,
      prioridade: "media",
      prazo_interno: null,
      status: "backlog",
      confidencialidade: "interno",
    });
    expect(recebido).toBe(criado);
  });

  it("erro da API vira mensagem em português, sem texto técnico", async () => {
    const cliente = clienteFalso({ criar: async () => falha(403, "http_403") });
    tela = montar();
    await tela.render(<NovoCard cliente={cliente} area={ATEND} membros={MEMBROS} aoFechar={() => undefined} aoCriar={() => undefined} />);
    await digitar(document.getElementById("nc-titulo"), "x");
    await digitar(document.getElementById("nc-rotina"), "r");
    await clicar(botao(document.body, "Criar card"));
    expect(document.querySelector("dialog [role=alert]")?.textContent).toBe("Você não tem permissão para esta ação.");
  });
});

function detalhe(c: ReturnType<typeof clienteFalso>, areas = [ATEND], usuarioId = EU) {
  return <DetalheCard cliente={c} cardId="X" areas={areas} usuarioId={usuarioId} aoFechar={() => undefined} aoMudar={() => undefined} />;
}

const alerta = () => document.querySelector("dialog [role=alert]");

describe("Detalhe do card", () => {
  it("mostra dados e histórico; edição manda só o que mudou, com a versão", async () => {
    const base = card({
      titulo: "Original",
      versao: 4,
      status: "em_andamento",
      historico: [
        {
          de: null,
          para: "a_fazer",
          quem: EU,
          quem_nome: "Coordenadora Atend.",
          quem_avatar_versao: null,
          quando: "2026-11-29T10:00:00+00:00",
          motivo: null,
        },
        {
          de: "a_fazer",
          para: "em_andamento",
          quem: ESTAGIARIA,
          quem_nome: "Estagiária Atend.",
          quem_avatar_versao: null,
          quando: "2026-11-29T11:00:00+00:00",
          motivo: "começar",
        },
      ],
    });
    const cliente = clienteFalso({ card: async () => ok(base), editar: async () => ok({ ...base, titulo: "Novo título", versao: 5 }) });
    tela = montar();
    await tela.render(detalhe(cliente));
    const historico = document.querySelector("section[aria-labelledby='t-historico']")?.textContent ?? "";
    expect(historico).toContain("Criado em A fazer, por Você");
    expect(historico).toContain("A fazer → Em andamento, por Estagiária Atend.");
    expect(historico).toContain("Motivo: começar");
    await digitar(document.getElementById("ed-titulo"), "Novo título");
    await clicar(botao(document.body, "Salvar alterações"));
    expect(cliente.editar).toHaveBeenCalledWith(base.id, { titulo: "Novo título", versao: 4 });
    expect(document.querySelector("dialog [role=status]")?.textContent).toBe("Alterações salvas.");
  });

  it("409 de versão: avisa, recarrega sem perder o que foi digitado e pega o resto da versão nova", async () => {
    const v1 = card({ titulo: "T", descricao: "antiga", versao: 1 });
    const v2 = { ...v1, descricao: "editada por outra pessoa", versao: 2 };
    let leituras = 0;
    const cliente = clienteFalso({
      card: async () => ok(leituras++ === 0 ? v1 : v2),
      editar: async () => falha(409, "versao_desatualizada"),
    });
    tela = montar();
    await tela.render(detalhe(cliente));
    await digitar(document.getElementById("ed-titulo"), "Meu título");
    await clicar(botao(document.body, "Salvar alterações"));
    expect(alerta()?.textContent).toContain("Este card mudou desde que você o abriu");
    expect(alerta()?.textContent).toContain("O que você digitou continua no formulário.");
    await clicar(botao(document.body, "Recarregar card"));
    expect((document.getElementById("ed-titulo") as HTMLInputElement).value).toBe("Meu título");
    expect((document.getElementById("ed-descricao") as HTMLTextAreaElement).value).toBe("editada por outra pessoa");
    expect(alerta()).toBeNull();
  });

  it("limite de WIP sem coordenar: explica e não oferece exceção", async () => {
    const c = card({ status: "a_fazer" });
    const cliente = clienteFalso({ card: async () => ok(c), mover: async () => falha(409, "limite_wip") });
    tela = montar();
    await tela.render(detalhe(cliente, [{ ...ATEND, coordena: false }]));
    await clicar(botao(document.body, "Iniciar (em andamento)"));
    expect(alerta()?.textContent).toContain("3 cards em andamento");
    expect(alerta()?.textContent).toContain("Só a coordenação da área pode abrir uma exceção.");
    expect(botao(document.body, "Confirmar exceção ao limite (fica registrada)")).toBeUndefined();
  });

  it("limite de WIP coordenando: a exceção pede o motivo e repete o movimento com excecao_wip", async () => {
    const c = card({ status: "a_fazer", versao: 3 });
    const pedidos: Record<string, unknown>[] = [];
    const cliente = clienteFalso({
      card: async () => ok(c),
      mover: async (_id: string, m: Record<string, unknown>) => {
        pedidos.push(m);
        return m.excecao_wip ? ok({ ...c, status: "em_andamento" as const, versao: 4 }) : falha(409, "limite_wip");
      },
    });
    tela = montar();
    await tela.render(detalhe(cliente));
    await clicar(botao(document.body, "Iniciar (em andamento)"));
    const confirmar = botao(document.body, "Confirmar exceção ao limite (fica registrada)");
    expect(confirmar?.disabled).toBe(true); // sem motivo, não confirma
    await digitar(document.getElementById("motivo-excecao"), "mutirão da semana");
    expect(confirmar?.disabled).toBe(false);
    await clicar(confirmar);
    expect(pedidos).toEqual([
      { para: "em_andamento", versao: 3 },
      { para: "em_andamento", versao: 3, motivo: "mutirão da semana", excecao_wip: true },
    ]);
  });

  it("limite de WIP ao trocar o responsável (PATCH) também oferece a exceção a quem coordena", async () => {
    const c = card({ status: "em_andamento", versao: 2 });
    const pedidos: Record<string, unknown>[] = [];
    const cliente = clienteFalso({
      card: async () => ok(c),
      editar: async (_id: string, d: Record<string, unknown>) => {
        pedidos.push(d);
        return d.excecao_wip ? ok({ ...c, responsavel_id: ESTAGIARIA, versao: 3 }) : falha(409, "limite_wip");
      },
    });
    tela = montar();
    await tela.render(detalhe(cliente));
    await escolherNoCombobox("ed-responsavel", MEMBROS.find((m) => m.id === ESTAGIARIA)?.nome ?? "");
    await clicar(botao(document.body, "Salvar alterações"));
    await clicar(botao(document.body, "Confirmar exceção ao limite (fica registrada)"));
    expect(pedidos).toEqual([
      { responsavel_id: ESTAGIARIA, versao: 2 },
      { responsavel_id: ESTAGIARIA, versao: 2, excecao_wip: true },
    ]);
  });

  it("cancelar pede o motivo e só envia com ele", async () => {
    const c = card({ status: "a_fazer" });
    const cliente = clienteFalso({ card: async () => ok(c), mover: async () => ok({ ...c, status: "cancelado" as const }) });
    tela = montar();
    await tela.render(detalhe(cliente));
    const abrir = botao(document.body, "Cancelar card");
    await clicar(abrir);
    expect(abrir?.getAttribute("aria-expanded")).toBe("true");
    const confirmar = botao(document.body, "Confirmar cancelamento");
    expect(confirmar?.disabled).toBe(true);
    await digitar(document.getElementById("motivo-cancelamento"), "duplicado");
    expect(confirmar?.disabled).toBe(false);
    await clicar(confirmar);
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "cancelado", versao: 1, cancelado_motivo: "duplicado" });
  });

  it("permissões visuais: sem concluir não há Concluir; sem coordenar não há confidencialidade; só leitura não edita", async () => {
    const c = card({ status: "em_andamento" });
    const cliente = clienteFalso({ card: async () => ok(c) });
    tela = montar();
    await tela.render(detalhe(cliente, [{ ...ATEND, pode_concluir: false, coordena: false }], ESTAGIARIA));
    expect(botao(document.body, "Concluir")).toBeUndefined();
    expect(botao(document.body, "Enviar para revisão")).toBeDefined();
    expect(document.getElementById("ed-confidencialidade")).toBeNull();
    tela.desmontar();

    tela = montar();
    await tela.render(detalhe(cliente, [ATEND]));
    expect(botao(document.body, "Concluir")).toBeDefined();
    expect(document.getElementById("ed-confidencialidade")).not.toBeNull();
    tela.desmontar();

    tela = montar();
    await tela.render(detalhe(cliente, [{ ...ATEND, pode_escrever: false }]));
    expect(document.getElementById("ed-titulo")).toBeNull(); // só leitura: nada editável
    expect(botao(document.body, "Salvar alterações")).toBeUndefined();
    expect(botao(document.body, "Concluir")).toBeUndefined();
    expect(document.querySelector("section[aria-labelledby='t-historico']")).not.toBeNull();
  });

  it("card concluído ou cancelado não oferece mudança de status", async () => {
    const cliente = clienteFalso({ card: async () => ok(card({ status: "concluido" })) });
    tela = montar();
    await tela.render(detalhe(cliente));
    const status = document.querySelector("section[aria-labelledby='t-status']");
    expect(status?.querySelectorAll("button").length).toBe(0); // mostra o status, sem botões de mudança
  });

  it("card que não abre (404) mostra mensagem sem detalhe técnico", async () => {
    tela = montar();
    await tela.render(detalhe(clienteFalso()));
    expect(alerta()?.textContent).toBe("Não encontrado, ou você não tem acesso a ele.");
  });

  it("mesclarRascunho: fica o que foi alterado, o resto vem da versão nova", () => {
    const antes = card({ titulo: "A", descricao: "d1", prioridade: "baixa" });
    const novo = { ...antes, descricao: "d2", prioridade: "alta" as const, versao: 2 };
    const r = mesclarRascunho(
      antes,
      { titulo: "Meu", descricao: "d1", responsavel_id: "", revisor_id: "", prioridade: "baixa", prazo_interno: "", tipo_demanda_id: "", prazo_externo: "", prazo_externo_base_legal: "", prazo_externo_url: "", confidencialidade: "interno" },
      novo,
    );
    expect(r).toMatchObject({ titulo: "Meu", descricao: "d2", prioridade: "alta" });
  });
});

describe("Dialog", () => {
  it("abre como modal, Esc chama aoFechar e o foco volta para quem abriu", async () => {
    const abridor = document.createElement("button");
    abridor.textContent = "abrir";
    document.body.append(abridor);
    abridor.focus();
    let fechou = 0;
    tela = montar();
    await tela.render(
      <Dialog aberto titulo="Título" aoFechar={() => (fechou += 1)}>
        conteúdo
      </Dialog>,
    );
    const d = document.querySelector("dialog");
    expect(d?.open).toBe(true);
    expect(d?.getAttribute("aria-labelledby")).toBe(d?.querySelector("h2")?.id);
    d?.dispatchEvent(new Event("cancel", { cancelable: true }));
    await esperar();
    expect(fechou).toBe(1);
    tela.desmontar();
    expect(document.activeElement).toBe(abridor);
    abridor.remove();
  });
});

describe("Detalhe: botão primário do próximo passo (#40, DT-01)", () => {
  const principal = () => document.querySelector("section[aria-labelledby='t-status'] > button.w-full");

  it("a fazer: 'Iniciar' em destaque; as outras mudanças, inclusive Cancelar card, ficam em 'Outras mudanças de status'", async () => {
    const c = card({ status: "a_fazer" });
    const cliente = clienteFalso({ card: async () => ok(c), mover: async () => ok({ ...c, status: "em_andamento" as const }) });
    tela = montar();
    await tela.render(detalhe(cliente));
    expect(principal()?.textContent).toBe("Iniciar (em andamento)");
    const resumo = document.querySelector("details summary");
    expect(resumo?.textContent).toBe("Outras mudanças de status");
    const dentro = [...(resumo?.parentElement?.querySelectorAll("button") ?? [])].map((b) => b.textContent);
    expect(dentro).toEqual(["Voltar ao backlog", "Aguardar terceiro", "Enviar para revisão", "Cancelar card"]);
    expect(resumo?.parentElement?.hasAttribute("open")).toBe(false);
    // Os mesmos botões reais: clicar no principal move.
    await clicar(principal());
    expect(cliente.mover).toHaveBeenCalledWith(c.id, { para: "em_andamento", versao: 1 });
  });

  it("em andamento: 'Concluir' em destaque para quem conclui; sem permissão, 'Enviar para revisão'", async () => {
    const c = card({ status: "em_andamento" });
    const cliente = clienteFalso({ card: async () => ok(c) });
    tela = montar();
    await tela.render(detalhe(cliente));
    expect(principal()?.textContent).toBe("Concluir");
    tela.desmontar();
    tela = montar();
    await tela.render(detalhe(cliente, [{ ...ATEND, pode_concluir: false, coordena: false }], ESTAGIARIA));
    expect(principal()?.textContent).toBe("Enviar para revisão");
  });

  it("Cancelar card abre o bloco 'Outras mudanças' e mostra o motivo, sem esconder o formulário", async () => {
    const c = card({ status: "a_fazer" });
    const cliente = clienteFalso({ card: async () => ok(c) });
    tela = montar();
    await tela.render(detalhe(cliente));
    await clicar(botao(document.body, "Cancelar card"));
    expect(document.querySelector("details")?.hasAttribute("open")).toBe(true);
    expect(document.getElementById("motivo-cancelamento")).not.toBeNull();
  });
});
