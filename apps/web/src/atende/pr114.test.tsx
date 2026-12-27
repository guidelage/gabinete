// @vitest-environment happy-dom
// PR #114: protocolo sem card e sem município presumido, filas de retorno, card cancelado, dica da busca cifrada.
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, digitar, montar, ok, opcoesDe } from "../mesa/teste-apoio";
import type { CardVinculado, ClienteAtende, DemandaDetalhe, DemandaResumo, PaginaDemandas } from "./api";
import { criarClienteAtende } from "./api";
import { urlExportarAtendimento } from "../lib/exportar";
import { AtendeTela } from "./AtendeTela";
import { DetalheProtocolo } from "./DetalheProtocolo";
import { NovoProtocolo } from "./NovoProtocolo";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const AREA = { id: "00000000-0000-4000-8000-00000000f001", codigo: "fiscalizacao", nome: "Fiscalização" };
const CARD: CardVinculado = {
  id: "00000000-0000-4000-8000-00000000c001",
  titulo: "2026-000035 — Saúde",
  area_id: AREA.id,
  area_nome: AREA.nome,
  status: "cancelado",
  prioridade: "media",
  prazo_conclusao: null,
  responsavel_id: null,
  responsavel_nome: null,
  areas_apoio: [],
  envolvidos: [],
  pode_abrir: true,
};
const DETALHE: DemandaDetalhe = {
  id: "00000000-0000-4000-8000-00000000a035",
  protocolo: "2026-000035",
  canal: "presencial",
  municipio_ibge: null,
  bairro: null,
  tema: "Saúde",
  status_publico: "encaminhada",
  criada_em: "2026-12-20T12:00:00Z",
  atualizada_em: "2026-12-20T12:00:00Z",
  aguardando_dias: 6,
  contato: null,
  endereco: null,
  orgao_rj: null,
  card_vinculado: CARD,
  relato: "Exemplo.",
  pauta_id: null,
  andamentos: [],
  respostas: [],
  pode_aprovar: true,
};

const botao = (t: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(t));
const el = (id: string) => document.getElementById(id);

async function abrirNovo() {
  const criar = vi.fn(async (_corpo: unknown) => ok({ ...DETALHE, card_vinculado: null, codigo_consulta: "ABCD-2345" }));
  const cliente = {
    orgaos: vi.fn(async () => ok([])),
    pessoas: vi.fn(async () => ok([])),
    criar,
  } as unknown as ClienteAtende;
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <NovoProtocolo cliente={cliente} areasDestino={[AREA]} aoFechar={vi.fn()} aoCriar={vi.fn()} />
    </ProvedorAvisos>,
  );
  return criar;
}

describe("abertura sem atrito", () => {
  it("abre sem card e sem município presumido", async () => {
    const criar = await abrirNovo();
    expect(el("disk-flow-area")!.textContent).toContain("Registrar sem criar card");
    expect(el("disk-municipio")!.textContent).toContain("Não informado");
    expect(el("disk-flow-resp")).toBeNull(); // sem área, nada do card a preencher
    await digitar(el("disk-relato"), "Falta de médico no posto.");
    await clicar(botao("Abrir protocolo"));
    expect(criar.mock.calls[0]![0]).toMatchObject({ flow: null, municipio_ibge: null });
  });

  it("sem card, avisa que a marcação com @ não é salva; com área, volta o texto do Sininho", async () => {
    await abrirNovo();
    const tela1 = () => document.body.textContent ?? "";
    expect(tela1()).toContain("Marcações com @ no relato não são salvas sem card");
    expect(tela1()).toContain("inclua as pessoas ao encaminhar");
    expect(tela1()).not.toContain("quando houver card");
    expect(tela1()).not.toContain("recebe aviso no Sininho");
    await digitar(el("disk-flow-area"), AREA.id);
    expect(tela1()).not.toContain("não são salvas sem card");
    expect(tela1()).toContain("recebe aviso no Sininho");
  });

  it("escolher a área volta a pedir o card", async () => {
    const criar = await abrirNovo();
    await digitar(el("disk-flow-area"), AREA.id);
    expect(el("disk-flow-resp")).not.toBeNull();
    await digitar(el("disk-relato"), "Falta de médico no posto.");
    await clicar(botao("Abrir protocolo"));
    expect(criar.mock.calls[0]![0]).toMatchObject({ flow: { area_id: AREA.id } });
  });

  it("acha um dos 92 municípios digitando o nome, na abertura e na triagem", async () => {
    await abrirNovo();
    await clicar(el("disk-municipio"));
    await digitar(document.querySelector("[role='searchbox']"), "sao goncalo");
    expect([...document.querySelectorAll("[role='option']")].map((o) => o.textContent?.trim())).toEqual(["São Gonçalo"]);
    tela!.desmontar();
    document.body.innerHTML = "";

    await detalhe({ card_vinculado: null, status_publico: "recebida" });
    await clicar(el("atende-triagem-mun"));
    await digitar(document.querySelector("[role='searchbox']"), "niter");
    expect([...document.querySelectorAll("[role='option']")].map((o) => o.textContent?.trim())).toEqual(["Niterói"]);
  });
});

async function detalhe(extra: Partial<DemandaDetalhe> = {}) {
  const demanda = { ...DETALHE, ...extra };
  const cliente = {
    pessoas: vi.fn(async () => ok([])),
    orgaos: vi.fn(async () => ok([])),
    detalhar: vi.fn(async () => ok(demanda)),
    triar: vi.fn(async () => ok({ ...demanda, status_publico: "arquivada" as const })),
    encaminhar: vi.fn(async () =>
      ok({ card_id: "novo", demanda: { ...demanda, card_vinculado: { ...CARD, id: "novo", status: "backlog" } } }),
    ),
  } as unknown as ClienteAtende;
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <DetalheProtocolo
        cliente={cliente}
        demandaId={demanda.id}
        podeEscrever
        areasDestino={[AREA]}
        aoFechar={vi.fn()}
        aoAtualizar={vi.fn()}
      />
    </ProvedorAvisos>,
  );
  return cliente;
}

describe("card cancelado não prende o protocolo", () => {
  it("mostra o cancelamento e reencaminha para um card novo", async () => {
    const cliente = await detalhe();
    expect(document.body.textContent).toContain("O card foi cancelado no Flow30");
    expect(botao("Incluir no card")).toBeUndefined();
    expect(botao("Criar novo card no Flow30")).toBeDefined();
    await clicar(botao("Criar novo card no Flow30"));
    expect(cliente.encaminhar).not.toHaveBeenCalled(); // sem área escolhida
    expect(document.body.textContent).toContain("Escolha a área principal");
    await digitar(el("atende-enc-area"), AREA.id);
    await clicar(botao("Criar novo card no Flow30"));
    expect(cliente.encaminhar).toHaveBeenCalledWith(DETALHE.id, expect.objectContaining({ area_id: AREA.id }));
    expect(document.body.textContent).not.toContain("O card foi cancelado no Flow30");
  });

  it.each([
    ["respondida", { status_publico: "respondida" as const }],
    [
      "resposta aprovada",
      { respostas: [{ id: "r1", versao: 1, status: "aprovada", texto: "x" } as DemandaDetalhe["respostas"][number]] },
    ],
  ])("com %s, não oferece responder sem card", async (_nome, extra) => {
    await detalhe(extra);
    expect(document.body.textContent).toContain("O card foi cancelado no Flow30");
    expect(botao("Responder sem card")).toBeUndefined();
    expect(document.body.textContent).not.toContain("responda na aba Resposta");
    expect(botao("Arquivar sem card")).toBeDefined();
    expect(botao("Criar novo card no Flow30")).toBeDefined();
  });

  it("segue sem card: responder", async () => {
    await detalhe();
    await clicar(botao("Responder sem card"));
    expect(document.querySelector("[role='tab'][aria-selected='true']")?.textContent).toContain("Resposta");
  });

  it("segue sem card: arquivar, com confirmação", async () => {
    const cliente = await detalhe();
    await clicar(botao("Arquivar sem card"));
    expect(cliente.triar).not.toHaveBeenCalled();
    await clicar(botao("Arquivar protocolo"));
    expect(cliente.triar).toHaveBeenCalledWith(DETALHE.id, expect.objectContaining({ status_publico: "arquivada" }));
  });
});

const PAGINA: PaginaDemandas = {
  itens: [],
  proximo_cursor: null,
  por_status: { recebida: 0, em_analise: 0, encaminhada: 2, respondida: 1, arquivada: 0 },
  por_retorno: { pronta: 2, entregar: 1 },
  pode_escrever: true,
};
const LINHA: DemandaResumo = {
  id: DETALHE.id,
  protocolo: "2026-000033",
  canal: "presencial",
  municipio_ibge: null,
  bairro: null,
  tema: null,
  status_publico: "respondida",
  relato_resumo: "x",
  criada_em: "2026-12-20T12:00:00Z",
  atualizada_em: "2026-12-20T12:00:00Z",
  aguardando_dias: null,
  contato: null,
  orgao_rj: null,
  card: null,
};

describe("filas de retorno ao cidadão", () => {
  it("os atalhos filtram a fila, se alternam e não convivem com o filtro de status", async () => {
    const listar = vi.fn(async (_o: Record<string, unknown>) => ok({ ...PAGINA, itens: [LINHA] }));
    const cliente = { listar, orgaos: vi.fn(async () => ok([])) } as unknown as ClienteAtende;
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    const ultimo = () => listar.mock.calls.at(-1)![0];
    const pronta = () => botao("Pronta para responder")!;
    expect(pronta().textContent).toContain("2");
    await clicar(pronta());
    expect(ultimo()).toMatchObject({ retorno: "pronta", status_publico: null });
    expect(pronta().getAttribute("aria-pressed")).toBe("true");
    await clicar(botao("Aprovada · falta entregar"));
    expect(ultimo()).toMatchObject({ retorno: "entregar" });
    expect(document.querySelector("a[download]")?.getAttribute("href")).toContain("retorno=entregar");
    expect(botao("Entregar")).toBeDefined();
    await clicar(botao("Aprovada · falta entregar"));
    expect(ultimo()).toMatchObject({ retorno: null });
    await clicar(pronta());
    await clicar([...document.querySelectorAll("[role='tab']")].find((t) => t.textContent?.startsWith("Encaminhadas")));
    expect(ultimo()).toMatchObject({ retorno: null, status_publico: "encaminhada" });
  });

  it("quem só lê não vê o botão Entregar", async () => {
    const listar = vi.fn(async () => ok({ ...PAGINA, pode_escrever: false, itens: [LINHA] }));
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={{ listar, orgaos: vi.fn(async () => ok([])) } as unknown as ClienteAtende} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await clicar(botao("Aprovada · falta entregar"));
    expect(botao("Entregar")).toBeUndefined();
    expect(botao("Abrir")).toBeDefined();
  });

  it("o cliente e o CSV levam o filtro na query", async () => {
    const buscar = vi.fn(async (_url: string) => new Response("{}", { status: 500 }));
    await criarClienteAtende(buscar as unknown as typeof fetch).listar({ retorno: "pronta" });
    expect(String(buscar.mock.calls[0]![0])).toContain("retorno=pronta");
    expect(urlExportarAtendimento({ retorno: "entregar" }, false)).toContain("retorno=entregar");
  });

  it("a busca cifrada explica o que ela acha", async () => {
    const cliente = { listar: vi.fn(async () => ok(PAGINA)), orgaos: vi.fn(async () => ok([])) } as unknown as ClienteAtende;
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    const campo = document.querySelector("input[type='search']")!;
    const dica = el(campo.getAttribute("aria-describedby") ?? "");
    expect(dica?.textContent).toContain("palavra inteira");
    expect(dica?.textContent).toContain("telefone completo com DDD");
  });
});
