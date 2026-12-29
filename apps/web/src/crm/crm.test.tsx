// @vitest-environment happy-dom
import { usuarioTemAcessoCrm, usuarioTemAcessoAtende } from "../atende/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { act } from "react";

import {
  clicar,
  digitar,
  falha,
  montar,
  ok,
  opcoesDe,
} from "../mesa/teste-apoio";
import { crmDoHash, hashDoDossie, rotaDoHash } from "../rota";
import {
  SEGMENTOS,
  corpoBuscaCrm,
  corpoExportacaoCrm,
  criarClienteCrm,
  ehPessoaCrm,
  ehResumoCrm,
  mensagemErroCrm,
  type ClienteCrm,
  type Dossie,
  type GrupoCrm,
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

const GRUPO: GrupoCrm = { id: "g1", nome: "AP - Hospitais", descricao: "Audiência sobre a rede de hospitais", origem_tipo: "audiencia_publica", data_evento: "2026-11-20", cor_token: "primaria", criado_em: "2026-11-21T10:00:00Z", arquivado: false, total: 1 };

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

const IMPORTACAO = { importados: 3, atualizados: 0, ja_no_grupo: 0, ja_existiam: 2, grupo_id: null, grupo_criado: false, ignorados: 1, motivos: { sem_contato: 1 }, linhas: 6, vinculados_agora: 0 };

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
    grupos: vi.fn(async () => ok({ itens: [GRUPO], pode_escrever: true })),
    criarGrupo: vi.fn(async (g: { nome: string }) => ok({ ...GRUPO, id: "g2", nome: g.nome, total: 0 })),
    editarGrupo: vi.fn(async () => ok(GRUPO)),
    apagarGrupo: vi.fn(async () => ok({ membros_desvinculados: 1 })),
    membrosDoGrupo: vi.fn(async () => ok({ ...PAGINA, itens: [pessoa()], total: 1 })),
    adicionarAoGrupo: vi.fn(async () => ok({ adicionados: 1, pedidos: 1 })),
    removerDoGrupo: vi.fn(async () => ok(null)),
    importarCsvGeral: vi.fn(async () => ok(IMPORTACAO)),
    ...p,
  } as never;
}

const renderizar = (c: ReturnType<typeof cliente>, extra: Partial<Parameters<typeof CrmTela>[0]> = {}) =>
  tela!.render(
    <ProvedorAvisos>
      <CrmTela cliente={c} dossieDoLink={null} aoFecharDossieDoLink={vi.fn()} aoNovoProtocolo={vi.fn()} {...extra} />
    </ProvedorAvisos>,
  );
const botaoPor = (texto: string, raiz: ParentNode = document.body) => [...raiz.querySelectorAll("button")].find((b) => b.textContent?.trim() === texto || b.getAttribute("aria-label") === texto);
const aba = (texto: string) => [...document.querySelectorAll("[role='tab']")].find((t) => t.textContent?.includes(texto)) as HTMLElement;

describe("etiquetas do filtro", () => {
  it("falha ao carregar avisa e deixa tentar de novo", async () => {
    let vez = 0;
    const c = cliente({
      etiquetas: vi.fn(async () => (vez++ === 0 ? falha(500, "x") : ok({ itens: [{ id: "e1", nome: "Saúde", total: 4 }] }))),
    });
    tela = montar();
    await renderizar(c);
    expect(document.body.textContent).toContain("Não foi possível carregar as etiquetas");
    await clicar(botaoPor("Tentar novamente"));
    expect(document.body.textContent).not.toContain("Não foi possível carregar as etiquetas");
  });

  /** A base só passa a ter a etiqueta quando a gravação acontece. */
  const baseQueCresce = () => {
    const base = ["Saúde"];
    const gravar = async () => {
      base.push("Zona Oeste");
      return ok(DOSSIE.pessoa);
    };
    return cliente({
      etiquetas: vi.fn(async () => ok({ itens: base.map((nome, i) => ({ id: `e${i}`, nome, total: 1 })) })),
      editar: vi.fn(gravar),
      criar: vi.fn(gravar),
    });
  };
  const opcoes = async () => opcoesDe(document.querySelector("[aria-label='Filtrar por etiqueta']") as HTMLElement);

  it("a etiqueta criada no dossiê já aparece no filtro", async () => {
    tela = montar();
    await renderizar(baseQueCresce(), { dossieDoLink: ID_MARIA });
    const gaveta = document.querySelector("dialog")!;
    await digitar(gaveta.querySelector("input[aria-label='Nova etiqueta']"), "Zona Oeste");
    await clicar(botaoPor("Adicionar", gaveta));
    await clicar(botaoPor("Fechar", gaveta));
    expect((await opcoes()).map((o) => o.texto)).toContain("Zona Oeste");
  });

  it("a etiqueta de um contato novo já aparece no filtro", async () => {
    tela = montar();
    await renderizar(baseQueCresce());
    await clicar(botaoPor("Novo contato"));
    const modal = document.querySelector("dialog")!;
    await digitar(modal.querySelector("input[id$='-nome']"), "Fulana de Tal");
    await clicar(botaoPor("Cadastrar", modal));
    expect((await opcoes()).map((o) => o.texto)).toContain("Zona Oeste");
  });
});

describe("contrato do cliente do CRM30", () => {
  it("valida o resumo, recusa o que quebra o contrato e fala a língua do mandato", () => {
    expect(ehResumoCrm(RESUMO)).toBe(true);
    expect(ehResumoCrm({ ...RESUMO, segmentos: { ...RESUMO.segmentos, recorrentes: "x" } })).toBe(false);
    expect(SEGMENTOS).toHaveLength(6);
    expect(mensagemErroCrm("x", 403)).toContain("permissão");
    expect(mensagemErroCrm("contato_duplicado", 409)).toContain("Já existe");
  });

  it("o corpo da exportação é o recorte da lista, sem paginação, e o contato é opt-in", () => {
    expect(corpoExportacaoCrm({}, false)).toEqual({ incluir_contato: false });
    expect(
      corpoExportacaoCrm(
        { q: " maria ", situacao: "ativo", municipio: "3304557", categoria: "lideranca", etiqueta: "Saúde", grupo_id: "g1", ordem: "protocolos", pagina: 2, por_pagina: 20 },
        true,
      ),
    ).toEqual({ q: "maria", situacao: "ativo", municipio: "3304557", categoria: "lideranca", etiqueta: "Saúde", grupo_id: "g1", ordem: "protocolos", incluir_contato: true });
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

    await digitar(document.querySelector("[data-seletor][aria-label='Ordenar a lista']"), "protocolos");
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

  it("Exportar CSV é um formulário POST com o que a tela mostra e só inclui contato quando marcado", async () => {
    const c = cliente();
    tela = montar();
    await renderizar(c);
    const formulario = () => document.querySelector("form[action='/crm/exportar.csv']") as HTMLFormElement;
    const campos = () => Object.fromEntries(new FormData(formulario()));
    const caixa = [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("Incluir contato"))!.querySelector("input") as HTMLInputElement;
    expect(caixa.checked).toBe(false);
    expect(formulario().getAttribute("method")).toBe("post");
    expect(botaoPor("Exportar CSV")!.getAttribute("type")).toBe("submit");
    await digitar(document.querySelector("input[type='search']") as HTMLInputElement, "maria");
    await clicar(botaoPor("Buscar"));
    expect(campos()).toEqual({ q: "maria", incluir_contato: "false" });
    await clicar(caixa);
    expect(document.body.textContent).toContain("registrada na auditoria");
    expect(campos()).toEqual({ q: "maria", incluir_contato: "true" });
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
    expect(aba("Contatos").getAttribute("aria-selected")).toBe("true");
    expect(c.listar).toHaveBeenLastCalledWith(expect.objectContaining({ segmento: "sem_interacao_60d" }));
    // Segmento sem pílula própria vira um filtro removível.
    expect(document.body.textContent).toContain("Sem interação recente");
  });
});

describe("CrmTela — Grupos e Listas", () => {
  it("lista as pastas com contagem, cria o grupo 'AP - Hospitais' e abre por dentro", async () => {
    const c = cliente();
    tela = montar();
    await renderizar(c);
    await clicar(aba("Grupos e Listas"));
    const lista = document.querySelector("ul[aria-label='Grupos']")!;
    expect(lista.textContent).toContain("AP - Hospitais");
    expect(lista.textContent).toContain("Audiência pública");
    expect(lista.querySelector(".tabular-nums")?.textContent).toBe("1");

    await clicar(botaoPor("Novo grupo"));
    const d = document.querySelector("dialog[open]") as HTMLElement;
    await digitar(d.querySelector("input"), "AP - Escolas");
    await clicar(botaoPor("Criar grupo", d));
    expect(c.criarGrupo).toHaveBeenCalledWith({ nome: "AP - Escolas", origem_tipo: "audiencia_publica", data_evento: null, descricao: null });

    await clicar(lista.querySelector("button"));
    expect(c.membrosDoGrupo).toHaveBeenCalledWith("g1");
    expect(document.querySelector("ul[aria-label='Contatos do grupo']")?.textContent).toContain("Maria da Silva");
  });

  it("adiciona contatos em lote, remove um e abre o dossiê pela lista do grupo", async () => {
    const c = cliente();
    tela = montar();
    await renderizar(c);
    await clicar(aba("Grupos e Listas"));
    await clicar(document.querySelector("ul[aria-label='Grupos'] button"));
    await clicar(botaoPor("Adicionar contatos"));
    const d = document.querySelector("dialog[open]") as HTMLElement;
    await clicar(d.querySelector("input[type='checkbox']"));
    expect(d.textContent).toContain("1 selecionados");
    await clicar(botaoPor("Adicionar ao grupo", d));
    expect(c.adicionarAoGrupo).toHaveBeenCalledWith("g1", [ID_MARIA]);

    await clicar(botaoPor("Remover Maria da Silva do grupo"));
    expect(c.removerDoGrupo).toHaveBeenCalledWith("g1", ID_MARIA);
    await clicar(document.querySelector("ul[aria-label='Contatos do grupo'] li button"));
    expect(c.dossie).toHaveBeenCalledWith(ID_MARIA);
  });

  it("quem só lê (deputado) não vê Novo grupo, Adicionar nem Remover", async () => {
    const c = cliente({ grupos: vi.fn(async () => ok({ itens: [GRUPO], pode_escrever: false })) });
    tela = montar();
    await renderizar(c);
    await clicar(aba("Grupos e Listas"));
    expect(botaoPor("Novo grupo")).toBeUndefined();
    await clicar(document.querySelector("ul[aria-label='Grupos'] button"));
    expect(botaoPor("Adicionar contatos")).toBeUndefined();
    expect(botaoPor("Remover Maria da Silva do grupo")).toBeUndefined();
  });

  it("filtro de grupo na busca vai no corpo da busca; no dossiê aparecem os chips e '+ Adicionar a um grupo'", async () => {
    const c = cliente({ dossie: vi.fn(async () => ok({ ...DOSSIE, pode_escrever: true, grupos: [{ id: "g1", nome: "AP - Hospitais", origem_tipo: "audiencia_publica", data_evento: null, cor_token: "primaria", arquivado: false }] })) });
    tela = montar();
    await renderizar(c);
    await digitar(document.querySelector("[data-seletor][aria-label='Filtrar por grupo']"), "g1");
    expect(c.listar).toHaveBeenLastCalledWith(expect.objectContaining({ grupo_id: "g1" }));
    expect(corpoBuscaCrm({ grupo_id: "g1", q: "" })).toEqual({ grupo_id: "g1" });

    await clicar(document.querySelector("li[data-pessoa='" + ID_MARIA + "'] button"));
    expect(document.querySelector("ul[aria-label='Grupos da pessoa']")?.textContent).toContain("AP - Hospitais");
    await clicar(botaoPor("Adicionar a um grupo"));
    expect(c.grupos).toHaveBeenCalled();
    const d = document.querySelector("dialog[open]:last-of-type") as HTMLElement;
    expect(d.textContent).toContain("Adicionar a um grupo");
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

describe("Importar CSV geral na aba Contatos (PR #68)", () => {
  const escolherArquivo = async (d: HTMLElement) => {
    const entrada = d.querySelector("input[type='file']") as HTMLInputElement;
    const arquivo = new File(["nome,telefone\nFulana Teste,21999990000\n"], "contatos.csv", { type: "text/csv" });
    Object.defineProperty(entrada, "files", { value: [arquivo], configurable: true });
    await act(async () => void entrada.dispatchEvent(new Event("change", { bubbles: true })));
    return arquivo;
  };
  const abrirDialogo = async (c: ReturnType<typeof cliente>) => {
    tela = montar();
    await renderizar(c);
    await clicar(botaoPor("Importar CSV"));
    return document.querySelector("dialog[open]") as HTMLElement;
  };

  it("o botão fica na barra da aba Contatos e não na aba Grupos e Listas", async () => {
    tela = montar();
    await renderizar(cliente());
    expect(botaoPor("Importar CSV")).toBeDefined();
    await clicar(aba("Grupos e Listas"));
    expect(document.querySelector("ul[aria-label='Grupos']")).not.toBeNull();
    expect([...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Importar CSV")).toHaveLength(0);
  });

  it("destino padrão é só a base geral: sem grupo na chamada, resultado em contagem", async () => {
    const c = cliente();
    const d = await abrirDialogo(c);
    const destino = d.querySelector("[data-seletor][id$='-destino']");
    expect((await opcoesDe(destino)).map((o) => o.texto)).toEqual(["Sem grupo (só base geral)", "Grupo existente", "+ Criar novo grupo na importação"]);
    expect(botaoPor("Importar", d)?.hasAttribute("disabled")).toBe(true);
    const arquivo = await escolherArquivo(d);
    await clicar(botaoPor("Importar", d));
    expect(c.importarCsvGeral).toHaveBeenCalledWith({}, arquivo);
    const r = d.querySelector("[data-resultado-importacao]")!;
    expect(r.textContent).toContain("3 contatos novos");
    expect(r.textContent).toContain("2 já existiam na base");
    expect(r.textContent).toContain("1 sem telefone nem e-mail");
  });

  it("grupo existente exige a escolha do grupo; vai grupo_id", async () => {
    const c = cliente();
    const d = await abrirDialogo(c);
    await digitar(d.querySelector("[data-seletor][id$='-destino']"), "existente");
    await escolherArquivo(d);
    expect(botaoPor("Importar", d)?.hasAttribute("disabled")).toBe(true);
    await digitar(d.querySelector("[data-seletor][id$='-grupo']"), "g1");
    await clicar(botaoPor("Importar", d));
    expect(c.importarCsvGeral).toHaveBeenCalledWith({ grupo_id: "g1" }, expect.any(File));
  });

  it("novo grupo cria na importação (nome de 2 a 80) e recarrega os grupos do filtro", async () => {
    const c = cliente({ importarCsvGeral: vi.fn(async () => ok({ ...IMPORTACAO, grupo_id: "g9", grupo_criado: true, vinculados_agora: 5 })) });
    const d = await abrirDialogo(c);
    await digitar(d.querySelector("[data-seletor][id$='-destino']"), "novo");
    await escolherArquivo(d);
    expect(botaoPor("Importar", d)?.hasAttribute("disabled")).toBe(true);
    await digitar(d.querySelector("input[id$='-nome']"), "  Plenária   da Baixada ");
    const antes = c.grupos.mock.calls.length;
    await clicar(botaoPor("Importar", d));
    expect(c.importarCsvGeral).toHaveBeenCalledWith({ novo_grupo_nome: "Plenária da Baixada" }, expect.any(File));
    expect(d.querySelector("[data-resultado-importacao]")?.textContent).toContain("5 no grupo agora (grupo criado agora)");
    expect(c.grupos.mock.calls.length).toBeGreaterThan(antes);
  });

  it("erro do servidor vira texto claro, sem expor o conteúdo", async () => {
    const c = cliente({ importarCsvGeral: vi.fn(async () => falha(422, "cabecalho_invalido")) });
    const d = await abrirDialogo(c);
    await escolherArquivo(d);
    await clicar(botaoPor("Importar", d));
    expect(d.textContent).toContain("A primeira linha precisa ter a coluna nome");
  });

  it("monta a URL certa: sem destino, grupo existente ou grupo novo", async () => {
    const buscar = vi.fn(async () => new Response(JSON.stringify({ ...IMPORTACAO }), { status: 200 }));
    const { criarClienteCrm } = await import("./api");
    const real = criarClienteCrm(buscar as never);
    const f = new File(["x"], "a.csv");
    await real.importarCsvGeral({}, f);
    await real.importarCsvGeral({ grupo_id: "a/b" }, f);
    await real.importarCsvGeral({ novo_grupo_nome: "Baixada & Cia" }, f);
    expect(buscar.mock.calls.map((c) => (c as unknown as [string])[0])).toEqual([
      "/crm/importar-csv",
      "/crm/importar-csv?grupo_id=a%2Fb",
      "/crm/importar-csv?novo_grupo_nome=Baixada+%26+Cia",
    ]);
  });
});

// PR #87: uma linha que as chaves de cifra do servidor não abrem chega com `cifra_invalida: true` e sem nome nem contato.
describe("CRM30 — chave de cifra incompatível em uma linha (PR #87)", () => {
  const ID_RUIM = "10000000-0000-4000-8000-0000000000bb";
  const ruim = (extra: Partial<PessoaCrm> = {}): PessoaCrm =>
    pessoa({ id: ID_RUIM, nome: null, contato: { telefone: null, email: null, mascarado: false }, cifra_invalida: true, ...extra });
  const fetchFalso = (corpo: unknown, status = 200) =>
    vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(corpo), { status }));

  it("o validador aceita a linha ilegível (nome nulo + aviso) e recusa aviso que não é booleano", () => {
    expect(ehPessoaCrm(ruim())).toBe(true);
    expect(ehPessoaCrm(pessoa())).toBe(true); // resposta sem o campo (servidor antigo) continua valendo
    expect(ehPessoaCrm({ ...ruim(), cifra_invalida: "sim" })).toBe(false);
    expect(ehPessoaCrm({ ...pessoa(), nome: 42 })).toBe(false); // o resto do contrato segue estrito
  });

  it("lista mista (válidas + 1 ilegível): o cliente valida, a tela mostra as válidas e o rótulo, sem erro nem alerta", async () => {
    const pagina: PaginaPessoas = { ...PAGINA, itens: [pessoa(), ruim(), pessoa({ id: ID_JOSE, nome: "José Pereira" })], total: 3 };
    const f = fetchFalso(pagina);
    const real = criarClienteCrm(f as unknown as typeof fetch);
    expect((await real.listar({})).ok).toBe(true); // nada de "resposta_invalida" para a lista inteira

    const c = cliente({ listar: vi.fn(real.listar) });
    tela = montar();
    await renderizar(c);
    const lista = document.querySelector("section[aria-label='Pessoas da base']")!;
    expect(lista.textContent).toContain("Maria da Silva");
    expect(lista.textContent).toContain("José Pereira");
    const linha = lista.querySelector(`li[data-pessoa='${ID_RUIM}']`)!;
    expect(linha.querySelector("[data-cifra-invalida]")?.textContent).toContain("Chave de cifra incompatível");
    expect(lista.querySelectorAll("[data-cifra-invalida]")).toHaveLength(1); // só a linha afetada
    expect(document.body.textContent).not.toContain("Não foi possível concluir");
    expect(document.querySelector("[role='alert']")).toBeNull();
  });

  it("clicar na linha ilegível abre o dossiê sem quebrar, avisa e bloqueia a edição", async () => {
    const dossie: Dossie = { ...DOSSIE, pessoa: { ...ruim(), endereco: null, observacao: null } };
    const c = cliente({ listar: vi.fn(async () => ok({ ...PAGINA, itens: [ruim()], total: 1 })), dossie: vi.fn(async () => ok(dossie)) });
    tela = montar();
    await renderizar(c);
    await clicar(document.querySelector(`li[data-pessoa='${ID_RUIM}'] button`));
    const gaveta = document.querySelector("dialog")!;
    expect(c.dossie).toHaveBeenCalledWith(ID_RUIM);
    expect(gaveta.textContent).toContain("não abrem os dados desta pessoa");
    expect(gaveta.querySelector("[data-cifra-invalida]")).not.toBeNull();
    expect(gaveta.textContent).toContain("2026-000123"); // protocolos e cards seguem visíveis
    const selects = [...gaveta.querySelectorAll("[data-seletor]")] as HTMLButtonElement[];
    expect(selects.length).toBeGreaterThan(0);
    expect(selects.every((x) => x.disabled)).toBe(true); // categoria e situação
    const adicionar = botaoPor("Adicionar", gaveta) as HTMLButtonElement;
    expect(adicionar.disabled).toBe(true);
    expect(c.editar).not.toHaveBeenCalled();
  });
});

describe("contato protegido no dossiê (estagiário)", () => {
  const campo = (rotulo: string) => {
    const r = [...document.querySelectorAll("form[aria-label='Editar contato'] label")].find((l) => l.textContent === rotulo)!;
    return document.getElementById(r.getAttribute("for")!) as HTMLInputElement;
  };
  const abrir = async (contato: PessoaCrm["contato"]) => {
    const dossie: Dossie = { ...DOSSIE, pessoa: { ...DOSSIE.pessoa, contato } };
    const c = cliente({ dossie: vi.fn(async () => ok(dossie)) });
    tela = montar();
    await renderizar(c, { dossieDoLink: ID_MARIA });
    await clicar(botaoPor("Editar contato"));
    return c;
  };

  it("preenchido fica desabilitado, mostra a máscara, diz por quê e não vai no corpo", async () => {
    const c = await abrir({ telefone: "+55 21 *****-4321", email: "ma***@exemplo.invalid", mascarado: true });
    for (const [rotulo, valor] of [["Telefone com DDD", "+55 21 *****-4321"], ["E-mail", "ma***@exemplo.invalid"]] as const) {
      expect(campo(rotulo).disabled).toBe(true);
      expect(campo(rotulo).value).toBe(valor);
      const dica = document.getElementById(campo(rotulo).getAttribute("aria-describedby")!);
      expect(dica?.textContent).toContain("protegido");
    }
    await digitar(campo("Nome"), "Maria Corrigida");
    await clicar(botaoPor("Salvar contato"));
    expect(c.editar).toHaveBeenCalledWith(ID_MARIA, { nome: "Maria Corrigida" });
  });

  it("vazio continua habilitado e vai no corpo; o outro, preenchido, não", async () => {
    const c = await abrir({ telefone: "+55 21 *****-4321", email: null, mascarado: true });
    expect(campo("Telefone com DDD").disabled).toBe(true);
    expect(campo("E-mail").disabled).toBe(false);
    await digitar(campo("E-mail"), "nova@exemplo.invalid");
    await clicar(botaoPor("Salvar contato"));
    expect(c.editar).toHaveBeenCalledWith(ID_MARIA, { email: "nova@exemplo.invalid" });
  });

  it("quem vê inteiro edita e apaga normalmente", async () => {
    const c = await abrir({ telefone: "+5521987654321", email: "maria@exemplo.invalid", mascarado: false });
    expect(campo("Telefone com DDD").disabled).toBe(false);
    await digitar(campo("E-mail"), "");
    await clicar(botaoPor("Salvar contato"));
    expect(c.editar).toHaveBeenCalledWith(ID_MARIA, { email: null });
  });
});
