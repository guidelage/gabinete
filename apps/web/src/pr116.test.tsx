// @vitest-environment happy-dom
// PR #116: contato e vínculo depois da abertura, filtros que a API já aceita e edição sem regravar valor mascarado.
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClienteAtende, DemandaDetalhe } from "./atende/api";
import { AtendeTela } from "./atende/AtendeTela";
import { DetalheProtocolo } from "./atende/DetalheProtocolo";
import { FormularioContato } from "./components/ui/formulario-contato";
import { ProvedorAvisos } from "./components/ui/toast";
import type { ClienteCrm } from "./crm/api";
import { CrmTela } from "./crm/CrmTela";
import { NovoContato } from "./crm/NovoContato";
import { clicar, digitar, esperar, montar, ok } from "./mesa/teste-apoio";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const botao = (t: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === t);
const campo = (rotulo: string) =>
  document.getElementById([...document.querySelectorAll("label")].find((l) => l.textContent === rotulo)!.htmlFor) as HTMLInputElement;

async function renderizar(no: React.ReactNode) {
  tela = montar();
  await tela.render(<ProvedorAvisos>{no}</ProvedorAvisos>);
  await esperar();
}

async function escolher(gatilho: Element | null, opcao: string) {
  await clicar(gatilho as HTMLElement);
  await clicar([...document.querySelectorAll("[role='option']")].find((o) => o.textContent?.trim() === opcao) as HTMLElement);
}

const ORGAO = { id: "o1", sigla: "SES", nome: "Saúde", categoria: "secretaria", esfera: "estadual", municipio_ibge: null };
const DEMANDA: DemandaDetalhe = {
  id: "d1",
  protocolo: "2026-000116",
  canal: "presencial",
  municipio_ibge: null,
  bairro: null,
  tema: null,
  status_publico: "recebida",
  criada_em: "2026-12-26T12:00:00Z",
  atualizada_em: "2026-12-26T12:00:00Z",
  aguardando_dias: 0,
  contato: null,
  endereco: null,
  orgao_rj: null,
  card_vinculado: null,
  relato: "Exemplo.",
  pauta_id: null,
  andamentos: [],
  respostas: [],
  pode_aprovar: false,
};
const PESSOA = {
  id: "p1",
  nome: "Iolanda Teste",
  contato: { telefone: "(21) *****-4321", email: null, mascarado: true },
  municipio_ibge: null,
  bairro: null,
  total_protocolos: 0,
};

function atende(demanda: DemandaDetalhe = DEMANDA) {
  return {
    listar: vi.fn(async (_o: Record<string, unknown>) =>
      ok({ itens: [], proximo_cursor: null, por_status: {}, pode_escrever: true, pode_aprovar: false, areas_destino: [] }),
    ),
    orgaos: vi.fn(async () => ok([ORGAO])),
    pessoas: vi.fn(async () => ok([])),
    detalhar: vi.fn(async () => ok(demanda)),
    triar: vi.fn(async (_id: string, _c: unknown) => ok(demanda)),
    editarContato: vi.fn(async (_id: string, _c: unknown) => ok(demanda)),
    vincularPessoa: vi.fn(async (_id: string, _p: string) => ok({ ...demanda, pessoa_id: "p1" })),
  };
}

const detalhe = (c: ReturnType<typeof atende>, crm?: ClienteCrm, podeEscrever = true) =>
  renderizar(
    <DetalheProtocolo
      cliente={c as unknown as ClienteAtende}
      clienteCrm={crm}
      demandaId="d1"
      podeEscrever={podeEscrever}
      aoFechar={vi.fn()}
      aoAtualizar={vi.fn()}
    />,
  );

describe("FormularioContato", () => {
  it("mascarado: o preenchido fica desabilitado e o valor parcial nunca volta ao servidor", async () => {
    const salvar = vi.fn();
    await renderizar(
      <FormularioContato
        atual={{ nome: "Ana", telefone: "(21) *****-4321", email: "an***@x.invalid" }}
        mascarado
        salvando={false}
        aoCancelar={vi.fn()}
        aoSalvar={salvar}
      />,
    );
    expect(campo("Telefone com DDD").disabled).toBe(true);
    expect(campo("E-mail").disabled).toBe(true);
    await digitar(campo("Nome"), "Ana Paula");
    await clicar(botao("Salvar contato"));
    expect(salvar).toHaveBeenCalledWith({ nome: "Ana Paula" });
  });

  it("sem máscara: preenche com o atual, envia só o que mudou e vazio limpa", async () => {
    const salvar = vi.fn();
    await renderizar(
      <FormularioContato
        atual={{ nome: "Ana", telefone: "+5521987654321", email: "a@x.invalid", endereco: "Rua A" }}
        mascarado={false}
        comEndereco
        salvando={false}
        aoCancelar={vi.fn()}
        aoSalvar={salvar}
      />,
    );
    expect(botao("Salvar contato")!.disabled).toBe(true);
    await digitar(campo("E-mail"), "");
    await digitar(campo("Endereço"), "Rua B");
    await clicar(botao("Salvar contato"));
    expect(salvar).toHaveBeenCalledWith({ email: null, endereco: "Rua B" });
  });
});

describe("DetalheProtocolo depois da abertura", () => {
  it("inclui o contato", async () => {
    const c = atende();
    await detalhe(c);
    await clicar(botao("Incluir contato"));
    await digitar(campo("Nome"), "Iolanda");
    await clicar(botao("Salvar contato"));
    expect(c.editarContato).toHaveBeenCalledWith("d1", { nome: "Iolanda" });
  });

  it("sem vínculo, o formulário avisa que salvar liga o protocolo ao CRM30; vinculado, não avisa", async () => {
    const aviso = () => document.body.textContent?.includes("Salvar liga este protocolo ao CRM30") === true;
    await detalhe(atende(), {} as ClienteCrm);
    expect(aviso()).toBe(false);
    await clicar(botao("Incluir contato"));
    expect(aviso()).toBe(true);
    tela!.desmontar();
    document.body.innerHTML = "";
    await detalhe(atende({ ...DEMANDA, pessoa_id: "p1" }), {} as ClienteCrm);
    await clicar(botao("Incluir contato"));
    expect(aviso()).toBe(false);
  });

  it("apagar o último dado de contato orienta a substituir", async () => {
    const c = atende();
    c.editarContato = vi.fn(async () => ({ ok: false as const, status: 422, codigo: "contato_vazio" })) as never;
    await detalhe(c);
    await clicar(botao("Incluir contato"));
    await digitar(campo("Nome"), "Iolanda");
    await clicar(botao("Salvar contato"));
    expect(document.body.textContent).toContain("O protocolo precisa de ao menos um dado de contato: substitua em vez de apagar");
  });

  it("vincula uma pessoa do CRM30 só depois da confirmação", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const c = atende();
    const crm = { sugerir: vi.fn(async () => ok({ itens: [PESSOA] })) } as unknown as ClienteCrm;
    await detalhe(c, crm);
    await clicar(botao("Vincular pessoa do CRM30"));
    await digitar(campo("Buscar na base"), "Iolanda");
    await vi.advanceTimersByTimeAsync(400);
    await esperar();
    await clicar(document.querySelector("[aria-label='Pessoas encontradas'] button") as HTMLElement);
    expect(c.vincularPessoa).not.toHaveBeenCalled();
    await clicar(botao("Confirmar vínculo"));
    expect(c.vincularPessoa).toHaveBeenCalledWith("d1", "p1");
    expect(botao("Vincular pessoa do CRM30")).toBeUndefined();
    vi.useRealTimers();
  });

  it("o órgão vai na triagem só quando muda", async () => {
    const c = atende();
    await detalhe(c);
    await clicar(botao("Salvar triagem"));
    expect(c.triar.mock.calls[0]![1]).not.toHaveProperty("orgao_rj_id");
    await escolher(document.getElementById("atende-triagem-orgao"), "SES · Saúde");
    await clicar(botao("Salvar triagem") ?? botao("Salvo"));
    expect(c.triar.mock.calls.at(-1)![1]).toMatchObject({ orgao_rj_id: "o1" });
  });

  it("quem só lê não edita nem vincula, e sem CRM30 não há vínculo", async () => {
    await detalhe(atende(), {} as ClienteCrm, false);
    expect(botao("Incluir contato")).toBeUndefined();
    expect(botao("Vincular pessoa do CRM30")).toBeUndefined();
    tela!.desmontar();
    document.body.innerHTML = "";
    await detalhe(atende());
    expect(botao("Vincular pessoa do CRM30")).toBeUndefined();
  });
});

describe("falhas que não podem passar em silêncio", () => {
  const comBusca = async (crm: ClienteCrm, c = atende()) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await detalhe(c, crm);
    await clicar(botao("Vincular pessoa do CRM30"));
    await digitar(campo("Buscar na base"), "Iolanda");
    await vi.advanceTimersByTimeAsync(400);
    await esperar();
  };
  const texto = () => document.body.textContent ?? "";

  it("erro na sugestão é erro, não 'Ninguém encontrado', e dá para tentar de novo", async () => {
    let vez = 0;
    const sugerir = vi.fn(async () => (vez++ === 0 ? { ok: false as const, status: 500, codigo: "x" } : ok({ itens: [PESSOA] })));
    await comBusca({ sugerir } as unknown as ClienteCrm);
    expect(texto()).toContain("Não foi possível buscar na base");
    expect(texto()).not.toContain("Ninguém encontrado");
    await clicar(botao("Tentar novamente"));
    await vi.advanceTimersByTimeAsync(400);
    await esperar();
    expect(sugerir).toHaveBeenCalledTimes(2);
    expect(texto()).toContain("Iolanda Teste");
    vi.useRealTimers();
  });

  it.each(["contato_ilegivel", "pessoa_invalida"])("%s no vínculo não manda informar contato nem desvincular", async (codigo) => {
    const c = atende();
    c.vincularPessoa = vi.fn(async () => ({ ok: false as const, status: 409, codigo })) as never;
    await comBusca({ sugerir: vi.fn(async () => ok({ itens: [PESSOA] })) } as unknown as ClienteCrm, c);
    await clicar(document.querySelector("[aria-label='Pessoas encontradas'] button") as HTMLElement);
    await clicar(botao("Confirmar vínculo"));
    expect(texto()).toContain("não pode ser vinculado agora");
    expect(texto()).not.toMatch(/Informe o contato|Desvincule/);
    vi.useRealTimers();
  });

  const semOrgaos = () => {
    const c = atende();
    let vez = 0;
    c.orgaos = vi.fn(async () => (vez++ === 0 ? { ok: false as const, status: 503, codigo: "x" } : ok([ORGAO]))) as never;
    return c;
  };

  it("fila do Disk30: órgãos que não carregam são avisados", async () => {
    const c = semOrgaos();
    await renderizar(<AtendeTela cliente={c as unknown as ClienteAtende} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />);
    expect(texto()).toContain("Não foi possível carregar a lista de órgãos");
    await clicar(botao("Tentar novamente"));
    expect(texto()).not.toContain("Não foi possível carregar a lista de órgãos");
  });

  it("protocolo: órgãos que não carregam são avisados", async () => {
    await detalhe(semOrgaos());
    expect(texto()).toContain("Não foi possível carregar a lista de órgãos");
    await clicar(botao("Tentar novamente"));
    expect(texto()).not.toContain("Não foi possível carregar a lista de órgãos");
  });
});

describe("filtros", () => {
  it("a fila do Disk30 pede órgão, município e período, e o CSV leva o mesmo recorte", async () => {
    const c = atende();
    await renderizar(<AtendeTela cliente={c as unknown as ClienteAtende} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />);
    const filtro = (r: string) => document.querySelector(`[aria-label='${r}']`);
    await escolher(filtro("Filtrar por município"), "Niterói");
    await escolher(filtro("Filtrar por órgão"), "SES · Saúde");
    await escolher(filtro("Filtrar por período"), "Últimos 30 dias");
    expect(c.listar.mock.calls.at(-1)![0]).toMatchObject({ municipio_ibge: "3303302", orgao_rj_id: "o1", dias: "30" });
    const href = document.querySelector("a[download]")!.getAttribute("href")!;
    expect(href).toContain("municipio_ibge=3303302");
    expect(href).toContain("orgao_rj_id=o1");
    expect(href).toContain("dias=30");
    await clicar(botao("Limpar filtros"));
    expect(c.listar.mock.calls.at(-1)![0]).toMatchObject({ municipio_ibge: null, orgao_rj_id: null, dias: "todos" });
  });

  it("o CRM30 filtra por município, categoria e etiqueta; dentro de um grupo os segmentos saem", async () => {
    const listar = vi.fn(async (_f: Record<string, unknown>) => ok({ itens: [], total: 0, pagina: 1, por_pagina: 20 }));
    const crm = {
      resumo: vi.fn(async () => ({ ok: false, status: 500, codigo: "x" })),
      listar,
      etiquetas: vi.fn(async () => ok({ itens: [{ id: "e1", nome: "Saúde", total: 1 }] })),
      grupos: vi.fn(async () => ok({ itens: [{ id: "g1", nome: "Hospitais", arquivado: false }], pode_escrever: true })),
    } as unknown as ClienteCrm;
    await renderizar(<CrmTela cliente={crm} dossieDoLink={null} aoFecharDossieDoLink={vi.fn()} aoNovoProtocolo={vi.fn()} />);
    const filtro = (r: string) => document.querySelector(`[aria-label='${r}']`);
    const abas = () => [...document.querySelectorAll("[aria-label='Filtrar a base'] [role='tab']")].map((t) => t.textContent);
    await escolher(filtro("Filtrar por município"), "Niterói");
    await escolher(filtro("Filtrar por categoria"), "Liderança");
    await escolher(filtro("Filtrar por etiqueta"), "Saúde");
    expect(abas()).toContain("Recorrentes");
    await escolher(filtro("Filtrar por grupo"), "Hospitais");
    expect(abas()).not.toContain("Recorrentes");
    const esperado = { municipio: "3303302", categoria: "lideranca", etiqueta: "Saúde", grupo_id: "g1", segmento: "" };
    expect(listar.mock.calls.at(-1)![0]).toMatchObject(esperado);
    const campos = new FormData(document.querySelector("form[action='/crm/exportar.csv']") as HTMLFormElement);
    const { segmento: _s, ...recorte } = esperado; // dentro do grupo o segmento nem vai
    expect(Object.fromEntries(campos)).toEqual({ ...recorte, incluir_contato: "false" });
  });

  it("novo contato não presume município", async () => {
    const criar = vi.fn(async (_c: Record<string, unknown>) => ({ ok: false as const, status: 500, codigo: "x" }));
    await renderizar(<NovoContato cliente={{ criar } as unknown as ClienteCrm} aoFechar={vi.fn()} aoCriar={vi.fn()} aoAbrirExistente={vi.fn()} />);
    await digitar(campo("Nome"), "Fulana de Tal");
    await clicar(botao("Cadastrar"));
    expect(criar.mock.calls[0]![0]).toMatchObject({ municipio_ibge: null });
  });
});
