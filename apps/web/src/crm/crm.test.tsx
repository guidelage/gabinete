// @vitest-environment happy-dom
import { usuarioTemAcessoCrm, usuarioTemAcessoAtende } from "../atende/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, digitar, falha, montar, ok } from "../mesa/teste-apoio";
import { crmDoHash, hashDoDossie, rotaDoHash } from "../rota";
import {
  SEGMENTOS,
  ehResumoCrm,
  mensagemErroCrm,
  queryCrm,
  urlExportarCrm,
  type ClienteCrm,
  type Dossie,
  type PaginaPessoas,
  type PessoaCrm,
  type ResumoCrm,
} from "./api";
import { CrmTela } from "./CrmTela";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  window.location.hash = "";
});
beforeEach(() => {
  window.location.hash = "";
});

const ID_MARIA = "10000000-0000-4000-8000-000000000001";
const ID_JOSE = "10000000-0000-4000-8000-000000000002";
const ID_PROTO = "20000000-0000-4000-8000-000000000001";
const ID_CARD = "30000000-0000-4000-8000-000000000001";

const pessoa = (p: Partial<PessoaCrm> = {}): PessoaCrm => ({
  id: ID_MARIA,
  nome: "Maria da Silva",
  contato: { telefone: "+5521987654321", email: "maria@exemplo.invalid", mascarado: false },
  categoria: "cidadao",
  situacao: "ativo",
  municipio_ibge: "3304557",
  bairro: "Tijuca",
  origem_principal: "presencial",
  etiquetas: [{ id: "e1", nome: "Saúde" }],
  total_protocolos: 3,
  ultima_interacao: "2026-12-08T12:00:00Z",
  criado_em: "2026-10-01T12:00:00Z",
  ...p,
});

const RESUMO: ResumoCrm = {
  base_total: 1280,
  novos_30d: 42,
  retorno_entregue: 610,
  taxa_recorrencia: 18.5,
  protocolos_vinculados: 2210,
  segmentos: {
    recorrentes: 237,
    novos_30d: 42,
    aguardando_retorno: 58,
    liderancas: 31,
    sem_interacao_60d: 410,
    canal_whatsapp_presencial: 700,
  },
  amostras: { recorrentes: [{ id: ID_MARIA, iniciais: "MS" }, { id: ID_JOSE, iniciais: "JP" }] },
};

const PAGINA: PaginaPessoas = {
  itens: [pessoa(), pessoa({ id: ID_JOSE, nome: "José Pereira", categoria: "lideranca", situacao: "aguardando_retorno", total_protocolos: 1, etiquetas: [] })],
  total: 2,
  pagina: 1,
  por_pagina: 20,
};

const DOSSIE: Dossie = {
  pessoa: { ...pessoa(), endereco: "Rua Conde de Bonfim, 100", observacao: "Presidente da associação de moradores" },
  protocolos: [
    { id: ID_PROTO, protocolo: "2026-000123", tema: "Saúde", status_publico: "respondida", canal: "presencial", municipio_ibge: "3304557", criada_em: "2026-11-02T12:00:00Z" },
  ],
  cards: [{ id: ID_CARD, titulo: "2026-000123 — Saúde", status: "em_andamento", area: "Fiscalização", criado_em: "2026-11-03T12:00:00Z" }],
};

type Parcial = Partial<{ [K in keyof ClienteCrm]: ReturnType<typeof vi.fn> }>;
function cliente(p: Parcial = {}): ClienteCrm & { [K in keyof ClienteCrm]: ReturnType<typeof vi.fn> } {
  return {
    resumo: vi.fn(async () => ok(RESUMO)),
    listar: vi.fn(async () => ok(PAGINA)),
    sugerir: vi.fn(async () => ok({ itens: [] })),
    dossie: vi.fn(async () => ok(DOSSIE)),
    criar: vi.fn(async () => ok(DOSSIE.pessoa)),
    editar: vi.fn(async (_id: string, corpo: { etiquetas?: string[] }) =>
      ok({ ...DOSSIE.pessoa, etiquetas: (corpo.etiquetas ?? []).map((nome, i) => ({ id: `n${i}`, nome })) }),
    ),
    etiquetas: vi.fn(async () => ok({ itens: [{ id: "e1", nome: "Saúde", total: 4 }] })),
    ...p,
  } as never;
}

const renderizar = (c: ReturnType<typeof cliente>, extra: Partial<Parameters<typeof CrmTela>[0]> = {}) =>
  tela!.render(
    <ProvedorAvisos>
      <CrmTela cliente={c} dossieDoLink={null} aoFecharDossieDoLink={vi.fn()} aoNovoProtocolo={vi.fn()} {...extra} />
    </ProvedorAvisos>,
  );
const aba = (texto: string) => [...document.querySelectorAll("[role='tab']")].find((t) => t.textContent?.includes(texto)) as HTMLElement;

describe("contrato do cliente do CRM30", () => {
  it("valida o resumo, recusa o que quebra o contrato e fala a língua do mandato", () => {
    expect(ehResumoCrm(RESUMO)).toBe(true);
    expect(ehResumoCrm({ ...RESUMO, segmentos: { ...RESUMO.segmentos, recorrentes: "x" } })).toBe(false);
    expect(SEGMENTOS).toHaveLength(6);
    expect(mensagemErroCrm("x", 403)).toContain("permissão");
    expect(mensagemErroCrm("contato_duplicado", 409)).toContain("Já existe");
  });

  it("filtros viram query só quando em uso; a exportação nunca leva o texto da busca e o contato é opt-in", () => {
    expect(queryCrm({})).toBe("");
    expect(queryCrm({ q: " maria ", segmento: "recorrentes", ordem: "protocolos", pagina: 2 })).toBe(
      "?q=maria&segmento=recorrentes&ordem=protocolos&pagina=2",
    );
    const sem = urlExportarCrm({ q: "maria", situacao: "ativo" }, false);
    expect(sem).toBe("/crm/exportar.csv?situacao=ativo&incluir_contato=false");
    expect(sem).not.toContain("maria");
    expect(urlExportarCrm({}, true)).toBe("/crm/exportar.csv?incluir_contato=true");
  });

  it("o dossiê tem endereço próprio só com o id: #/crm/pessoa/<uuid>", () => {
    expect(hashDoDossie(ID_MARIA)).toBe(`#/crm/pessoa/${ID_MARIA}`);
    expect(crmDoHash(`#/crm/pessoa/${ID_MARIA}`)).toBe(ID_MARIA);
    expect(crmDoHash("#/crm/pessoa/maria-da-silva")).toBeNull();
    expect(rotaDoHash("#/crm")).toBe("crm");
    expect(rotaDoHash(`#/crm/pessoa/${ID_MARIA}`)).toBe("crm");
  });
});

describe("CrmTela — lista, KPIs e filtros", () => {
  it("mostra os 4 KPIs (o último invertido), a tabela com contato, categoria, origem, situação e protocolos", async () => {
    const c = cliente();
    tela = montar();
    await renderizar(c);

    expect(document.querySelector("h1")?.textContent).toContain("CRM30");
    const kpis = [...document.querySelectorAll("[data-kpi]")];
    expect(kpis).toHaveLength(4);
    expect(kpis.map((k) => k.getAttribute("data-kpi"))).toEqual(["claro", "claro", "claro", "invertido"]);
    expect(kpis[0]?.textContent).toContain("1.280");
    expect(kpis[0]?.textContent).toContain("42 novos nos últimos 30 dias");
    expect(kpis[1]?.textContent).toContain("610");
    expect(kpis[2]?.textContent).toContain("18,5%");
    expect(kpis[3]?.textContent).toContain("2.210");
    expect(kpis[3]?.textContent).toContain("Protocolos vinculados");

    const lista = document.querySelector("section[aria-label='Pessoas da base']")!;
    expect(lista.textContent).toContain("Maria da Silva");
    expect(lista.textContent).toContain("+5521987654321");
    expect(lista.textContent).toContain("Cidadão");
    expect(lista.textContent).toContain("Tijuca · Rio de Janeiro");
    expect(lista.textContent).toContain("Presencial");
    expect(lista.textContent).toContain("Aguardando retorno");
    expect(lista.textContent).toContain("Liderança");
    expect(lista.querySelector("footer")?.textContent).toContain("2 pessoas na visão");
    // O cabeçalho da grade tem as seis colunas pedidas.
    expect(document.querySelector("[data-crm='cabecalho']")?.textContent).toBe(
      "Cidadão e contatoCategoria e municípioOrigemSituaçãoProtocolosÚltima interação",
    );
  });

  it("as pílulas e a ordenação pedem a lista de novo com o filtro certo", async () => {
    const c = cliente();
    tela = montar();
    await renderizar(c);
    expect(c.listar).toHaveBeenLastCalledWith(expect.objectContaining({ segmento: "", situacao: "", ordem: "recente" }));

    await clicar(aba("Recorrentes"));
    expect(c.listar).toHaveBeenLastCalledWith(expect.objectContaining({ segmento: "recorrentes", situacao: "" }));
    await clicar(aba("Arquivado"));
    expect(c.listar).toHaveBeenLastCalledWith(expect.objectContaining({ segmento: "", situacao: "arquivado" }));

    await digitar(document.querySelector("select[aria-label='Ordenar a lista']"), "protocolos");
    expect(c.listar).toHaveBeenLastCalledWith(expect.objectContaining({ ordem: "protocolos" }));
  });

  it("a busca só sai ao confirmar (nunca a cada tecla) e exige 2 caracteres", async () => {
    const c = cliente();
    tela = montar();
    await renderizar(c);
    const chamadas = c.listar.mock.calls.length;
    const campo = document.querySelector("input[type='search']") as HTMLInputElement;
    await digitar(campo, "mar");
    expect(c.listar.mock.calls.length).toBe(chamadas);
    await digitar(campo, "m");
    await clicar([...document.querySelectorAll("button")].find((b) => b.textContent === "Buscar"));
    expect(document.body.textContent).toContain("ao menos 2 caracteres");
    await digitar(campo, "maria");
    await clicar([...document.querySelectorAll("button")].find((b) => b.textContent === "Buscar"));
    expect(c.listar).toHaveBeenLastCalledWith(expect.objectContaining({ q: "maria" }));
  });

  it("Exportar CSV: o contato começa desmarcado e a opção muda o endereço do download", async () => {
    tela = montar();
    await renderizar(cliente());
    const link = [...document.querySelectorAll("a")].find((a) => a.textContent?.includes("Exportar CSV")) as HTMLAnchorElement;
    const caixa = [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("Incluir contato"))!.querySelector("input") as HTMLInputElement;
    expect(caixa.checked).toBe(false);
    expect(link.getAttribute("href")).toContain("incluir_contato=false");
    expect(link.hasAttribute("download")).toBe(true);
    await clicar(caixa);
    expect(link.getAttribute("href")).toContain("incluir_contato=true");
    expect(document.body.textContent).toContain("registrada na auditoria");
  });

  it("403 mostra o estado de sem acesso, sem lista", async () => {
    tela = montar();
    await renderizar(cliente({ listar: vi.fn(async () => falha(403, "sem_permissao")) }));
    expect(document.body.textContent).toContain("restrito à equipe de Mobilização");
    expect(document.querySelector("section[aria-label='Pessoas da base']")).toBeNull();
  });

  it("estagiária vê o contato mascarado como a API devolve (a tela não reconstrói nada)", async () => {
    const mascarada = pessoa({ contato: { telefone: "(21) *****-4321", email: "m***@exemplo.invalid", mascarado: true } });
    tela = montar();
    await renderizar(cliente({ listar: vi.fn(async () => ok({ ...PAGINA, itens: [mascarada], total: 1 })) }));
    const lista = document.querySelector("section[aria-label='Pessoas da base']")!;
    expect(lista.textContent).toContain("(21) *****-4321");
    expect(lista.textContent).not.toContain("+5521987654321");
  });
});

describe("CrmTela — aba Segmentos", () => {
  it("mostra os 6 segmentos com contagem real e amostra; 'Ver lista' aplica o filtro na aba Todos", async () => {
    const c = cliente();
    tela = montar();
    await renderizar(c);
    await clicar(aba("Segmentos"));

    const cartoes = [...document.querySelectorAll("article[data-segmento]")];
    expect(cartoes.map((a) => a.getAttribute("data-segmento"))).toEqual([...SEGMENTOS]);
    const recorrentes = document.querySelector("article[data-segmento='recorrentes']")!;
    expect(recorrentes.textContent).toContain("237");
    expect(recorrentes.textContent).toContain("MS");
    expect(recorrentes.textContent).toContain("JP");
    expect(document.querySelector("article[data-segmento='sem_interacao_60d']")?.textContent).toContain("410");

    await clicar(document.querySelector("article[data-segmento='sem_interacao_60d'] button"));
    expect(aba("Todos").getAttribute("aria-selected")).toBe("true");
    expect(c.listar).toHaveBeenLastCalledWith(expect.objectContaining({ segmento: "sem_interacao_60d" }));
    // Segmento sem pílula própria vira um filtro removível.
    expect(document.body.textContent).toContain("Sem interação recente");
  });
});

describe("CrmTela — dossiê 360°", () => {
  it("abre a gaveta com contato, etiquetas, protocolos clicáveis do Disk30 e cards do Flow30", async () => {
    const c = cliente();
    tela = montar();
    await renderizar(c);
    await clicar(document.querySelector("li[data-pessoa='" + ID_MARIA + "'] button"));

    expect(c.dossie).toHaveBeenCalledWith(ID_MARIA);
    const gaveta = document.querySelector("dialog")!;
    expect(gaveta.textContent).toContain("Dossiê 360°");
    expect(gaveta.textContent).toContain("+5521987654321");
    expect(gaveta.textContent).toContain("Rua Conde de Bonfim, 100");
    expect(gaveta.textContent).toContain("Presidente da associação de moradores");
    const protocolo = gaveta.querySelector("a[data-protocolo]") as HTMLAnchorElement;
    expect(protocolo.getAttribute("href")).toBe(`#/disk/protocolo/${ID_PROTO}`);
    expect(protocolo.textContent).toContain("2026-000123");
    expect(protocolo.textContent).toContain("Respondida");
    const card = gaveta.querySelector("ul[aria-label='Cards do Flow30'] a") as HTMLAnchorElement;
    expect(card.getAttribute("href")).toBe(`#/mesa/card/${ID_CARD}`);
    expect(card.textContent).toContain("Fiscalização");
  });

  it("sem acesso ao Disk30 (podeAbrirProtocolo=false), o protocolo aparece como texto estático, sem link", async () => {
    const c = cliente();
    tela = montar();
    await renderizar(c, { podeAbrirProtocolo: false });
    await clicar(document.querySelector("li[data-pessoa='" + ID_MARIA + "'] button"));
    const gaveta = document.querySelector("dialog")!;
    expect(gaveta.querySelector("a[data-protocolo]")).toBeNull();
    const estatico = gaveta.querySelector("[data-protocolo][data-estatico='true']")!;
    expect(estatico.tagName).not.toBe("A");
    expect(estatico.textContent).toContain("2026-000123");
    expect(gaveta.querySelector(`a[href='#/disk/protocolo/${ID_PROTO}']`)).toBeNull();
  });

  it("etiquetas editáveis: adicionar e remover mandam a lista completa de nomes", async () => {
    const c = cliente();
    tela = montar();
    await renderizar(c);
    await clicar(document.querySelector("li[data-pessoa='" + ID_MARIA + "'] button"));
    const gaveta = document.querySelector("dialog")!;

    await digitar(gaveta.querySelector("input[aria-label='Nova etiqueta']"), "Zona Oeste");
    await clicar([...gaveta.querySelectorAll("button")].find((b) => b.textContent === "Adicionar"));
    expect(c.editar).toHaveBeenLastCalledWith(ID_MARIA, { etiquetas: ["Saúde", "Zona Oeste"] });
    expect(gaveta.textContent).toContain("Zona Oeste");

    await clicar(gaveta.querySelector("button[aria-label='Remover a etiqueta Saúde']"));
    expect(c.editar).toHaveBeenLastCalledWith(ID_MARIA, { etiquetas: ["Zona Oeste"] });
  });

  it("'Novo protocolo para este cidadão' entrega a pessoa ao Disk30", async () => {
    const aoNovoProtocolo = vi.fn();
    tela = montar();
    await renderizar(cliente(), { aoNovoProtocolo });
    await clicar(document.querySelector("li[data-pessoa='" + ID_MARIA + "'] button"));
    await clicar([...document.querySelectorAll("dialog button")].find((b) => b.textContent?.includes("Novo protocolo para este cidadão")));
    expect(aoNovoProtocolo).toHaveBeenCalledWith(expect.objectContaining({ id: ID_MARIA, nome: "Maria da Silva", total_protocolos: 3 }));
  });

  it("o endereço #/crm/pessoa/<id> abre o dossiê direto", async () => {
    const c = cliente();
    tela = montar();
    await renderizar(c, { dossieDoLink: ID_MARIA });
    expect(c.dossie).toHaveBeenCalledWith(ID_MARIA);
    expect(document.querySelector("dialog")?.textContent).toContain("Maria da Silva");
  });

  it("contato mascarado no dossiê leva a nota do ADR 0005", async () => {
    const mascarado: Dossie = { ...DOSSIE, pessoa: { ...DOSSIE.pessoa, contato: { telefone: "(21) *****-4321", email: null, mascarado: true } } };
    tela = montar();
    await renderizar(cliente({ dossie: vi.fn(async () => ok(mascarado)) }), { dossieDoLink: ID_MARIA });
    expect(document.querySelector("dialog")?.textContent).toContain("mascarados para o seu perfil");
  });
});

describe("Novo contato", () => {
  it("duplicidade (409) avisa 'Já existe na base' e oferece abrir o dossiê de quem já está lá", async () => {
    const c = cliente({ criar: vi.fn(async () => ({ ...falha(409, "contato_duplicado"), existente_id: ID_JOSE })) });
    tela = montar();
    await renderizar(c);
    await clicar([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Novo contato")));
    const modal = document.querySelector("dialog")!;
    await digitar(modal.querySelector("input[id$='-nome']"), "José Pereira");
    await digitar(modal.querySelector("input[id$='-tel']"), "(21) 99999-0000");
    await clicar([...modal.querySelectorAll("button")].find((b) => b.textContent === "Cadastrar"));

    expect(c.criar).toHaveBeenCalledWith(expect.objectContaining({ nome: "José Pereira", telefone: "(21) 99999-0000", categoria: "cidadao" }));
    expect(modal.textContent).toContain("Já existe na base");
    await clicar([...modal.querySelectorAll("button")].find((b) => b.textContent === "Abrir o dossiê"));
    expect(c.dossie).toHaveBeenCalledWith(ID_JOSE);
  });

  it("cadastro com sucesso abre o dossiê da pessoa nova e recarrega a lista", async () => {
    const c = cliente();
    tela = montar();
    await renderizar(c);
    const antes = c.listar.mock.calls.length;
    await clicar([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Novo contato")));
    const modal = document.querySelector("dialog")!;
    await digitar(modal.querySelector("input[id$='-nome']"), "Maria da Silva");
    await digitar(modal.querySelector("input[id$='-etiquetas']"), "Saúde, Saúde, Zona Oeste");
    await clicar([...modal.querySelectorAll("button")].find((b) => b.textContent === "Cadastrar"));
    expect(c.criar).toHaveBeenCalledWith(expect.objectContaining({ etiquetas: ["Saúde", "Zona Oeste"] }));
    expect(c.listar.mock.calls.length).toBeGreaterThan(antes);
    expect(c.dossie).toHaveBeenCalledWith(ID_MARIA);
  });
});


describe("acesso ao CRM30", () => {
  it("a área articulacao entra no Disk30 e no CRM30; comunicação segue de fora", () => {
    const u = (areas: string[], papeis: string[] = []) => ({ areas, papeis }) as Parameters<typeof usuarioTemAcessoCrm>[0];
    expect(usuarioTemAcessoCrm(u(["articulacao"]))).toBe(true);
    expect(usuarioTemAcessoAtende(u(["articulacao"]))).toBe(true);
    expect(usuarioTemAcessoAtende(u(["comunicacao"]))).toBe(false);
    expect(usuarioTemAcessoCrm(u(["atendimento"]))).toBe(true);
    expect(usuarioTemAcessoCrm(u([], ["chefia"]))).toBe(true);
    expect(usuarioTemAcessoCrm(u(["comunicacao"]))).toBe(false);
  });
});
