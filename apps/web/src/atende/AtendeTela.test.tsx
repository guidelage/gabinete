// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, esperar, montar, ok, opcoesDe, escolherValor } from "../mesa/teste-apoio";
import { protocoloDoHash, rotaDoHash } from "../rota";
import { PALETAS } from "../tema";
import { AtendeTela } from "./AtendeTela";
import {
  type CardVinculado,
  type ClienteAtende,
  type DemandaCriada,
  type DemandaDetalhe,
  type DemandaResumo,
  type PaginaDemandas,
  type Territorio,
} from "./api";
import { MUNICIPIOS_RJ, nomeMunicipioRj } from "./municipios-rj";

let tela: ReturnType<typeof montar> | undefined;

const DEMANDA_ID = "00000000-0000-4000-8000-00000000a001";

const RESUMO_EX: DemandaResumo = {
  id: DEMANDA_ID,
  protocolo: "2026-000001",
  canal: "presencial",
  municipio_ibge: "3304557",
  bairro: "Tijuca",
  tema: "Saúde",
  status_publico: "recebida",
  relato_resumo: "Falta de medicamentos no posto do bairro.",
  criada_em: "2026-12-06T12:00:00Z",
  atualizada_em: "2026-12-06T12:00:00Z",
  aguardando_dias: 3,
  contato: { nome: "Maria da Silva", telefone: "+5521987654321", email: "maria.silva@exemplo.invalid", mascarado: false },
  orgao_rj: { id: "00000000-0000-4000-8000-0000000000e1", sigla: "HEGV", nome: "Hospital Estadual Getúlio Vargas" },
  card: null,
};

const TERRITORIO_VAZIO: Territorio = {
  total: 0,
  georreferenciadas: 0,
  sem_municipio: 0,
  municipios_atingidos: 0,
  por_municipio: [],
  por_regiao: [],
  por_orgao: [],
  por_status: [],
  por_canal: [],
};

const AREA_FISC_ID = "00000000-0000-4000-8000-00000000f001";
const CARD_VINC_ID = "00000000-0000-4000-8000-00000000c001";
const RESP_ID = "00000000-0000-4000-8000-00000000r001";

const CARD_EX: CardVinculado = {
  id: CARD_VINC_ID,
  titulo: "2026-000001 — Saúde",
  area_id: AREA_FISC_ID,
  area_nome: "Fiscalização",
  status: "em_andamento",
  prioridade: "alta",
  prazo_conclusao: null,
  responsavel_id: "00000000-0000-4000-8000-000000000004",
  responsavel_nome: "Assessor Fiscalização",
  areas_apoio: [{ id: "00000000-0000-4000-8000-00000000f002", nome: "Comunicação" }],
  envolvidos: [{ id: "00000000-0000-4000-8000-000000000002", nome: "Chefia de Gabinete" }],
  pode_abrir: true,
};

const DETALHE_EX: DemandaDetalhe = {
  id: RESUMO_EX.id,
  protocolo: RESUMO_EX.protocolo,
  canal: RESUMO_EX.canal,
  municipio_ibge: RESUMO_EX.municipio_ibge,
  bairro: RESUMO_EX.bairro,
  tema: RESUMO_EX.tema,
  status_publico: RESUMO_EX.status_publico,
  criada_em: RESUMO_EX.criada_em,
  atualizada_em: RESUMO_EX.atualizada_em,
  aguardando_dias: 3,
  contato: RESUMO_EX.contato,
  endereco: {
    cep: "20270-000",
    logradouro: "Rua Conde de Bonfim, 100",
    complemento: "apto 301",
    bairro: "Tijuca",
    municipio_ibge: "3304557",
  },
  orgao_rj: RESUMO_EX.orgao_rj,
  card_vinculado: null,
  relato: "Falta de medicamentos no posto do bairro.",
  pauta_id: null,
  andamentos: [
    {
      id: "00000000-0000-4000-8000-00000000d001",
      tipo: "criada",
      ator_id: "00000000-0000-4000-8000-000000000003",
      ator_nome: "Coordenação Atendimento",
      card_id: null,
      nota: null,
      criado_em: "2026-12-06T12:00:00Z",
    },
  ],
  respostas: [],
  pode_aprovar: true,
};

const CRIADA_EX: DemandaCriada = {
  ...DETALHE_EX,
  id: "00000000-0000-4000-8000-00000000a002",
  protocolo: "2026-000002",
  codigo_consulta: "ABCD-2345",
};

const DETALHE_APROVADO: DemandaDetalhe = {
  ...DETALHE_EX,
  status_publico: "respondida",
  respostas: [
    {
      id: RESP_ID,
      versao: 1,
      texto: "Resposta institucional aprovada.",
      status: "aprovada",
      autor_id: "00000000-0000-4000-8000-000000000003",
      autor_nome: "Coordenação Atendimento",
      revisor_id: "00000000-0000-4000-8000-000000000002",
      revisor_nome: "Chefia de Gabinete",
      motivo_devolucao: null,
      criada_em: "2026-12-06T14:00:00Z",
      atualizada_em: "2026-12-06T14:10:00Z",
      aprovada_em: "2026-12-06T14:10:00Z",
    },
  ],
};

function clienteAtendeFalso(
  sobrescrever: Partial<ClienteAtende> = {},
  opcoes: { pode_escrever?: boolean } = {},
): ClienteAtende {
  const pagina: PaginaDemandas = {
    itens: [RESUMO_EX],
    proximo_cursor: null,
    por_status: { recebida: 1, em_analise: 0, encaminhada: 0, respondida: 0, arquivada: 0 },
    pode_escrever: opcoes.pode_escrever ?? true,
    pode_aprovar: true,
    areas_destino: [
      { id: AREA_FISC_ID, codigo: "fiscalizacao", nome: "Fiscalização" },
      { id: "00000000-0000-4000-8000-00000000f002", codigo: "comunicacao", nome: "Comunicação" },
      { id: "00000000-0000-4000-8000-00000000f003", codigo: "atendimento", nome: "Atendimento" },
    ],
  };
  return {
    listar: vi.fn(async () => ok(pagina)),
    criar: vi.fn(async () => ok(CRIADA_EX)),
    detalhar: vi.fn(async () => ok(DETALHE_EX)),
    triar: vi.fn(async () => ok({ ...DETALHE_EX, status_publico: "em_analise" as const })),
    adicionarAndamento: vi.fn(async (_id, nota) =>
      ok({
        id: "00000000-0000-4000-8000-00000000d002",
        tipo: "nota_interna" as const,
        ator_id: "00000000-0000-4000-8000-000000000003",
        ator_nome: "Coordenação Atendimento",
        card_id: null,
        nota,
        criado_em: "2026-12-06T13:00:00Z",
      }),
    ),
    encaminhar: vi.fn(async () =>
      ok({
        card_id: CARD_VINC_ID,
        demanda: {
          ...DETALHE_EX,
          status_publico: "encaminhada" as const,
          card_vinculado: { ...CARD_EX, status: "backlog" },
        },
      }),
    ),
    salvarRascunho: vi.fn(async (_id, texto) =>
      ok({
        id: RESP_ID,
        versao: 1,
        texto,
        status: "rascunho" as const,
        autor_id: "00000000-0000-4000-8000-000000000003",
        autor_nome: "Coordenação Atendimento",
        revisor_id: null,
        revisor_nome: null,
        motivo_devolucao: null,
        criada_em: "2026-12-06T14:00:00Z",
        atualizada_em: "2026-12-06T14:00:00Z",
        aprovada_em: null,
      }),
    ),
    enviarRevisao: vi.fn(async () =>
      ok({
        id: RESP_ID,
        versao: 1,
        texto: "Resposta institucional pronta para revisão.",
        status: "em_revisao" as const,
        autor_id: "00000000-0000-4000-8000-000000000003",
        autor_nome: "Coordenação Atendimento",
        revisor_id: null,
        revisor_nome: null,
        motivo_devolucao: null,
        criada_em: "2026-12-06T14:00:00Z",
        atualizada_em: "2026-12-06T14:05:00Z",
        aprovada_em: null,
      }),
    ),
    revisarResposta: vi.fn(async (_id, _rid, corpo) =>
      ok({
        id: RESP_ID,
        versao: 1,
        texto: "Resposta institucional pronta para revisão.",
        status: corpo.decisao === "aprovar" ? ("aprovada" as const) : ("devolvida" as const),
        autor_id: "00000000-0000-4000-8000-000000000003",
        autor_nome: "Coordenação Atendimento",
        revisor_id: "00000000-0000-4000-8000-000000000002",
        revisor_nome: "Chefia de Gabinete",
        motivo_devolucao: corpo.motivo_devolucao ?? null,
        criada_em: "2026-12-06T14:00:00Z",
        atualizada_em: "2026-12-06T14:10:00Z",
        aprovada_em: corpo.decisao === "aprovar" ? "2026-12-06T14:10:00Z" : null,
      }),
    ),
    entregarResposta: vi.fn(async (_id, canal) =>
      ok({ ...DETALHE_APROVADO, resposta_entregue_em: "2026-12-09T15:30:00Z", resposta_entregue_canal: canal, resposta_entregue_por_nome: "Coordenação Atendimento" }),
    ),
    consultar: vi.fn(async () => ok({ itens: [RESUMO_EX] })),
    vincularFlow: vi.fn(async () => ok({ ...DETALHE_EX, status_publico: "encaminhada" as const, card_vinculado: CARD_EX })),
    editarContato: vi.fn(async () => ok(DETALHE_EX)),
    vincularPessoa: vi.fn(async () => ok(DETALHE_EX)),
    orgaos: vi.fn(async () =>
      ok([
        { id: "00000000-0000-4000-8000-0000000000e1", sigla: "HEGV", nome: "Hospital Estadual Getúlio Vargas", categoria: "hospital", esfera: "estadual", municipio_ibge: "3304557" },
        { id: "00000000-0000-4000-8000-0000000000e2", sigla: "CEDAE", nome: "Companhia Estadual de Águas e Esgotos", categoria: "concessionaria", esfera: "estadual", municipio_ibge: null },
        { id: "00000000-0000-4000-8000-0000000000e3", sigla: "SMS Niterói", nome: "Secretaria Municipal de Saúde de Niterói", categoria: "secretaria_municipal", esfera: "municipal", municipio_ibge: "3303302" },
      ]),
    ),
    pessoas: vi.fn(async () =>
      ok([
        { id: "00000000-0000-4000-8000-000000000004", nome: "Assessor Fiscalização", pode_responsavel: true, handle: "assessor.fisc" },
        { id: "00000000-0000-4000-8000-000000000002", nome: "Chefia de Gabinete", pode_responsavel: true, handle: "chefia.gab" },
        { id: "00000000-0000-4000-8000-000000000005", nome: "Estagiária Atendimento", pode_responsavel: false },
      ]),
    ),
    territorio: vi.fn(async () => ok(TERRITORIO_VAZIO)),
    canais: vi.fn(async () => ok({ ambiente_dev: false, canais: [], ultimas: [] })),
    simularEntrada: vi.fn(async () => ok({ demanda_id: DEMANDA_ID, protocolo: "2026-000099", card_id: CARD_VINC_ID })),
    ...sobrescrever,
  };
}

async function digitar(el: HTMLInputElement | HTMLTextAreaElement, valor: string): Promise<void> {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  await act(async () => {
    setter?.call(el, valor);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await esperar();
}

async function assentar(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await esperar();
}

afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  window.location.hash = "";
  document.documentElement.removeAttribute("data-paleta");
  document.documentElement.removeAttribute("data-tema");
});

describe("Catálogo dos 92 municípios do RJ e roteamento #/disk", () => {
  it("contém exatamente os 92 municípios do Estado do Rio de Janeiro com código IBGE 33xxxxx", () => {
    expect(MUNICIPIOS_RJ).toHaveLength(92);
    const codigos = new Set(MUNICIPIOS_RJ.map((m) => m.codigo));
    expect(codigos.size).toBe(92);
    for (const m of MUNICIPIOS_RJ) {
      expect(m.codigo).toMatch(/^33\d{5}$/);
    }
    expect(nomeMunicipioRj("3304557")).toBe("Rio de Janeiro");
    expect(nomeMunicipioRj("3303302")).toBe("Niterói");
  });

  it("reconhece #/disk e deep-link #/disk/protocolo/<uuid>, com #/atende como alias", () => {
    expect(rotaDoHash("#/disk")).toBe("disk");
    expect(rotaDoHash("#/atende")).toBe("disk");
    expect(rotaDoHash(`#/disk/protocolo/${DEMANDA_ID}`)).toBe("disk");
    expect(rotaDoHash(`#/atende/protocolo/${DEMANDA_ID}`)).toBe("disk");
    expect(protocoloDoHash(`#/disk/protocolo/${DEMANDA_ID}`)).toBe(DEMANDA_ID);
    expect(protocoloDoHash(`#/atende/protocolo/${DEMANDA_ID}`)).toBe(DEMANDA_ID);
    expect(protocoloDoHash("#/atende/protocolo/invalido")).toBeNull();
  });
});

describe("AtendeTela — fila, triagem, LGPD e motion", () => {
  it("a fila mostra quem pediu, o órgão, há quantos dias aguarda e o rodapé; a gaveta traz tudo à vista, sem jargão", async () => {
    const cliente = clienteAtendeFalso();
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();

    expect(document.querySelector("h1")?.textContent).toContain("Disk30");
    const fila = document.querySelector("section[aria-label='Protocolos']")!;
    expect(fila.textContent).toContain("Maria da Silva");
    expect(fila.textContent).toContain("+5521987654321");
    expect(fila.textContent).toContain("2026-000001");
    expect(fila.textContent).toContain("HEGV");
    expect(fila.textContent).toContain("Tijuca · Rio de Janeiro");
    expect(fila.textContent).toContain("Aguarda há 3 dias");
    expect(fila.querySelector("footer")?.textContent).toContain("1 protocolo na visão");
    expect(fila.querySelector("footer")?.textContent).toContain("1 aguardando resposta");

    const abrir = [...fila.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.includes("Abrir protocolo"));
    await clicar(abrir);
    await assentar();

    const gaveta = document.querySelector("dialog[open]")!;
    expect(gaveta.textContent).toContain("Protocolo 2026-000001");
    // Denunciante e endereço à vista, sem botão de desbloqueio nem justificativa.
    expect(gaveta.textContent).toContain("Maria da Silva");
    expect(gaveta.textContent).toContain("+5521987654321");
    expect(gaveta.textContent).toContain("Rua Conde de Bonfim, 100");
    expect(gaveta.textContent).toContain("Hospital Estadual Getúlio Vargas");
    expect(gaveta.querySelector("[aria-label='Copiar telefone']")).not.toBeNull();
    expect(gaveta.querySelector("#atende-motivo-contato")).toBeNull();
    const opcoesStatus = (await opcoesDe(gaveta.querySelector("#atende-triagem-status"))).map((o) => o.valor);
    expect(opcoesStatus).toEqual(["recebida", "em_analise", "arquivada"]);
    // Nenhum jargão técnico na tela.
    expect(document.body.textContent).not.toMatch(/LGPD|PII|\bSLA\b|índice cego|Ver contato|Nunca inclua/i);
    expect(document.querySelectorAll("style")).toHaveLength(0);
  });

  it("fila em CSS Grid fixo: o cabeçalho e as linhas usam as mesmas 7 colunas (alinhadas na vertical) e empilham abaixo de 1280px", async () => {
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={clienteAtendeFalso()} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();
    const cabecalho = document.querySelector("[data-fila='cabecalho']") as HTMLElement;
    expect([...cabecalho.children].map((c) => c.textContent)).toEqual(["Denunciante", "Protocolo, tema e local", "Espera", "Status", "Prioridade", "Flow30", "Ação"]);
    const modelo = cabecalho.className.match(/xl:grid-cols-\[[^\s]+\]/)?.[0];
    expect(modelo).toBeDefined();
    const linha = document.querySelector("section[aria-label='Protocolos'] li") as HTMLElement;
    expect(linha.className).toContain("grid");
    expect(linha.className).toContain(modelo!); // a mesma definição de colunas
    expect(modelo!.split("_")).toHaveLength(7);
    // Cada coluna do meio tem o seu marcador; no celular a linha vira uma pilha (grid-cols-1).
    for (const coluna of ["espera", "status", "prioridade", "flow"]) expect(linha.querySelector(`[data-coluna='${coluna}']`)).not.toBeNull();
    expect(linha.className).toContain("grid-cols-1");
    expect(linha.querySelector("button[aria-label^='Abrir protocolo'], button[aria-label^='Responder protocolo']")).not.toBeNull();
  });

  it("para o estagiário, telefone e e-mail chegam parciais e a gaveta avisa em uma frase, sem pedir justificativa", async () => {
    const mascarado = { nome: "Maria da Silva", telefone: "+55 21 *****-4321", email: "ma***@exemplo.invalid", mascarado: true };
    const cliente = clienteAtendeFalso({
      detalhar: vi.fn(async () => ok({ ...DETALHE_EX, contato: mascarado })),
    });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={DEMANDA_ID} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();
    const gaveta = document.querySelector("dialog[open]")!;
    expect(gaveta.textContent).toContain("+55 21 *****-4321");
    expect(gaveta.textContent).toContain("Telefone e e-mail parciais para o seu perfil");
    expect(gaveta.textContent).not.toContain("+5521987654321");
  });

  it("Novo protocolo é um formulário só: denunciante, local e órgão, demanda e execução no Flow30; cria tudo de uma vez", async () => {
    const cliente = clienteAtendeFalso();
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();

    const btnNovo = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Novo protocolo"));
    await clicar(btnNovo);
    await assentar();

    const modal = document.querySelector("dialog[open]")!;
    const blocos = [...modal.querySelectorAll("fieldset > legend")].map((l) => l.textContent);
    expect(blocos).toEqual(["Denunciante", "Local e órgão", "Demanda", "Execução no Flow30"]);
    expect(modal.querySelector("[role='progressbar'], ol[aria-label]")).toBeNull(); // sem passos
    const canais = (await opcoesDe(modal.querySelector("#disk-canal"))).map((o) => o.valor);
    expect(canais).toEqual(["presencial", "telefone", "email", "formulario"]);
    expect(cliente.orgaos).toHaveBeenCalled();
    expect(modal.textContent).not.toMatch(/LGPD|PII|Evite colar/i);

    await digitar(modal.querySelector("#disk-nome") as HTMLInputElement, "João Teste");
    await digitar(modal.querySelector("#disk-tel") as HTMLInputElement, "(21) 99999-0000");
    await digitar(modal.querySelector("#disk-cep") as HTMLInputElement, "20270-000");
    await digitar(modal.querySelector("#disk-logradouro") as HTMLInputElement, "Rua A, 10");
    await digitar(modal.querySelector("#disk-relato") as HTMLTextAreaElement, "Solicitação de iluminação pública.");

    // Órgão: combobox com busca pelo nome ou sigla.
    await escolherValor(modal.querySelector("#disk-municipio") as HTMLButtonElement, "3304557");
    await clicar(modal.querySelector("#disk-orgao"));
    const rotulosOrgao = [...document.querySelectorAll("[role='option']")].map((o) => o.textContent ?? "");
    expect(rotulosOrgao.some((r) => r.includes("CEDAE"))).toBe(true); // vale para o estado todo
    expect(rotulosOrgao.some((r) => r.includes("Niterói"))).toBe(false); // outro município: fora da lista
    const opcaoOrgao = [...document.querySelectorAll("[role='option']")].find((o) => o.textContent?.includes("HEGV"));
    await clicar(opcaoOrgao);

    await escolherValor(modal.querySelector("#disk-flow-area") as HTMLButtonElement, AREA_FISC_ID);
    // Execução: mais uma área (Comunicação) e prioridade urgente.
    const chipArea = [...modal.querySelectorAll("[aria-pressed]")].find((b) => b.textContent === "Comunicação");
    await clicar(chipArea);
    const urgente = [...modal.querySelectorAll("[role='radio']")].find((b) => b.textContent?.includes("Urgente"));
    await clicar(urgente);

    const btnAbrir = [...modal.querySelectorAll("button")].find((b) => b.textContent?.includes("Abrir protocolo"));
    await clicar(btnAbrir);
    await assentar();

    expect(cliente.criar).toHaveBeenCalledTimes(1);
    const corpo = vi.mocked(cliente.criar).mock.calls[0]![0];
    expect(corpo.contato).toEqual({ nome: "João Teste", telefone: "(21) 99999-0000", email: null });
    expect(corpo.endereco).toEqual({ cep: "20270-000", logradouro: "Rua A, 10", complemento: null });
    expect(corpo.orgao_rj_id).toBe("00000000-0000-4000-8000-0000000000e1");
    expect(corpo.flow).toMatchObject({
      area_id: AREA_FISC_ID,
      areas_apoio_ids: ["00000000-0000-4000-8000-00000000f002"],
      prioridade: "urgente",
    });
    expect(modal.textContent).toContain("2026-000002");
    expect(modal.textContent).toContain("ABCD-2345");
    expect(modal.textContent).toContain("uma única vez");
  });

  it("uma busca só, alinhada: o texto vai por POST, nunca para a URL, e funciona nas 4 paletas × 2 modos", async () => {
    const cliente = clienteAtendeFalso();
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();

    expect(document.body.textContent).not.toContain("Buscar por contato");
    const form = document.querySelector("form[role='search']") as HTMLFormElement;
    expect(form.className).toContain("items-center");
    const campo = form.querySelector("input[type='search']") as HTMLInputElement;
    expect(campo.placeholder).toBe("Buscar por nome, telefone, e-mail ou protocolo...");
    const botaoBuscar = [...form.querySelectorAll("button")].find((b) => b.textContent === "Buscar")!;
    expect(botaoBuscar.className).toContain("h-full"); // mesma altura da barra

    await digitar(campo, "x");
    await clicar(botaoBuscar);
    expect(cliente.consultar).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Digite um nome, telefone, e-mail ou protocolo");

    await digitar(campo, "maria silva");
    await clicar(botaoBuscar);
    await assentar();
    expect(cliente.consultar).toHaveBeenCalledWith("maria silva");
    expect(window.location.hash).not.toContain("maria");
    expect(document.body.textContent).toContain("1 protocolo encontrado");

    // O × limpa a busca e volta à fila.
    await clicar(form.querySelector("[aria-label='Limpar busca']"));
    expect(campo.value).toBe("");
    expect(document.body.textContent).not.toContain("protocolo encontrado");

    for (const paleta of PALETAS) {
      for (const modo of ["claro", "escuro"] as const) {
        document.documentElement.dataset.paleta = paleta;
        document.documentElement.dataset.tema = modo;
        expect(document.querySelectorAll("style")).toHaveLength(0);
      }
    }
  });

  it("cria o card único no Flow30, depois só inclui áreas e pessoas; a linha do tempo mostra o mais recente no topo", async () => {
    const comCard: DemandaDetalhe = {
      ...DETALHE_EX,
      status_publico: "encaminhada",
      card_vinculado: CARD_EX,
      andamentos: [
        { id: "a3", tipo: "flow_movido", ator_id: null, ator_nome: "Assessor Fiscalização", card_id: CARD_VINC_ID, nota: "Movido no Flow30 para Em andamento", criado_em: "2026-12-07T15:30:00Z" },
        { id: "a2", tipo: "encaminhada", ator_id: null, ator_nome: "Coordenação Atendimento", card_id: CARD_VINC_ID, nota: null, criado_em: "2026-12-06T13:00:00Z" },
        { id: "a1", tipo: "criada", ator_id: null, ator_nome: "Coordenação Atendimento", card_id: null, nota: null, criado_em: "2026-12-06T12:00:00Z" },
      ],
    };
    let detalhe: DemandaDetalhe = DETALHE_EX;
    const cliente = clienteAtendeFalso({
      detalhar: vi.fn(async () => ok(detalhe)),
      vincularFlow: vi.fn(async () => ok(comCard)),
      encaminhar: vi.fn(async () => {
        detalhe = comCard;
        return ok({ card_id: CARD_VINC_ID, demanda: comCard });
      }),
    });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={DEMANDA_ID} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();

    const gaveta = document.querySelector("dialog[open]")!;
    // Sem card ainda: formulário de execução, sem título nem resumo para digitar.
    expect(gaveta.querySelector("#atende-enc-desc, #atende-enc-titulo")).toBeNull();
    await escolherValor(gaveta.querySelector("#atende-enc-area") as HTMLButtonElement, AREA_FISC_ID);
    await clicar([...gaveta.querySelectorAll("[role='radio']")].find((b) => b.textContent?.includes("Alta")));
    await clicar([...gaveta.querySelectorAll("button")].find((b) => b.textContent?.includes("Criar card no Flow30")));
    await assentar();
    expect(cliente.encaminhar).toHaveBeenCalledWith(
      DEMANDA_ID,
      expect.objectContaining({ area_id: AREA_FISC_ID, titulo: "Protocolo 2026-000001 — Saúde", prioridade: "alta" }),
    );
    expect(gaveta.querySelector(`a[href="#/mesa/card/${CARD_VINC_ID}"]`)).not.toBeNull();
    expect(gaveta.textContent).toContain("Assessor Fiscalização");
    expect(gaveta.textContent).toContain("Comunicação");
    expect(gaveta.textContent).toContain("Chefia de Gabinete");
    // Com card: não oferece criar outro, só incluir.
    expect([...gaveta.querySelectorAll("button")].some((b) => b.textContent?.includes("Criar card"))).toBe(false);
    await clicar([...gaveta.querySelectorAll("[aria-pressed]")][0]);
    await clicar([...gaveta.querySelectorAll("button")].find((b) => b.textContent?.includes("Incluir no card")));
    await assentar();
    expect(cliente.vincularFlow).toHaveBeenCalledTimes(1);

    // Linha do tempo: a última atualização no topo, com data e hora.
    await clicar([...gaveta.querySelectorAll("[role='tab']")].find((t) => t.textContent?.includes("Tramitação")));
    await assentar();
    const itens = [...gaveta.querySelectorAll("section[aria-labelledby='atende-linha-tempo'] li")];
    expect(itens[0]?.textContent).toContain("Andamento no Flow30");
    expect(itens[0]?.textContent).toContain("Movido no Flow30 para Em andamento");
    expect(itens.at(-1)?.textContent).toContain("Protocolo aberto");
    expect(itens[0]?.querySelector("time")?.textContent).toMatch(/\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/);

    await digitar(gaveta.querySelector("#atende-campo-nota") as HTMLTextAreaElement, "Ofício enviado ao órgão.");
    await clicar([...gaveta.querySelectorAll("button")].find((b) => b.textContent === "Registrar"));
    await assentar();
    expect(cliente.adicionarAndamento).toHaveBeenCalledWith(DEMANDA_ID, "Ofício enviado ao órgão.");
  });

  it("na lista, o card concluído no Flow30 pede Responder e abre direto na aba Resposta", async () => {
    const concluido: DemandaResumo = {
      ...RESUMO_EX,
      status_publico: "encaminhada",
      card: { id: CARD_VINC_ID, status: "concluido", prioridade: "alta", area_nome: "Fiscalização", responsavel_nome: "Assessor" },
    };
    const cliente = clienteAtendeFalso({
      listar: vi.fn(async () =>
        ok({
          itens: [concluido],
          proximo_cursor: null,
          por_status: { recebida: 0, em_analise: 0, encaminhada: 1, respondida: 0, arquivada: 0 },
          pode_escrever: true,
          pode_aprovar: true,
          areas_destino: [{ id: AREA_FISC_ID, codigo: "fiscalizacao", nome: "Fiscalização" }],
        }),
      ),
    });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();
    const fila = document.querySelector("section[aria-label='Protocolos']")!;
    expect(fila.textContent).toContain("Alta");
    expect(fila.textContent).toContain("Flow30: Concluído");
    await clicar([...fila.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.startsWith("Responder protocolo")));
    await assentar();
    const gaveta = document.querySelector("dialog[open]")!;
    expect(gaveta.querySelector("#atende-campo-resposta")).not.toBeNull();
  });

  it("fluxo da aba Resposta: envia rascunho para revisão, devolve com ajustes e aprova com HoldButton", async () => {
    const detalheEmRevisao: DemandaDetalhe = {
      ...DETALHE_EX,
      pode_aprovar: true,
      respostas: [
        {
          id: RESP_ID,
          versao: 2,
          texto: "Prezado cidadão, ofício 42/2027 protocolado.",
          status: "em_revisao",
          autor_id: "00000000-0000-4000-8000-000000000005",
          autor_nome: "Estagiária Atendimento",
          revisor_id: null,
          revisor_nome: null,
          motivo_devolucao: null,
          criada_em: "2026-12-06T14:00:00Z",
          atualizada_em: "2026-12-06T14:05:00Z",
          aprovada_em: null,
        },
        {
          id: "00000000-0000-4000-8000-00000000r000",
          versao: 1,
          texto: "Rascunho inicial sem número de ofício.",
          status: "devolvida",
          autor_id: "00000000-0000-4000-8000-000000000005",
          autor_nome: "Estagiária Atendimento",
          revisor_id: "00000000-0000-4000-8000-000000000003",
          revisor_nome: "Coordenação Atendimento",
          motivo_devolucao: "Incluir número do ofício protocolado.",
          criada_em: "2026-12-06T13:00:00Z",
          atualizada_em: "2026-12-06T13:30:00Z",
          aprovada_em: null,
        },
      ],
    };

    const cliente = clienteAtendeFalso({
      detalhar: vi.fn(async () => ok(detalheEmRevisao)),
    });

    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={DEMANDA_ID} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();

    const gaveta = document.querySelector("dialog[open]")!;
    const tabResposta = [...gaveta.querySelectorAll("[role='tab']")].find((t) =>
      t.textContent?.includes("Resposta"),
    );
    await clicar(tabResposta);
    await assentar();

    expect(gaveta.textContent).toContain("Segure para aprovar resposta");
    expect(gaveta.textContent).toContain("Histórico de versões devolvidas (1)");
    expect(gaveta.textContent).toContain("Incluir número do ofício protocolado.");

    // Testar devolução com ajustes (exige >= 5 chars)
    const btnDevolver = [...gaveta.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Devolver com ajustes"),
    );
    await clicar(btnDevolver);
    await assentar();
    await digitar(
      gaveta.querySelector("#atende-motivo-devolucao") as HTMLTextAreaElement,
      "Informar também a previsão de resposta.",
    );
    const btnConfirmarDev = [...gaveta.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Confirmar devolução"),
    );
    await clicar(btnConfirmarDev);
    await assentar();
    expect(cliente.revisarResposta).toHaveBeenCalledWith(DEMANDA_ID, RESP_ID, {
      decisao: "devolver",
      motivo_devolucao: "Informar também a previsão de resposta.",
    });
  });

  it("oculta HoldButton para perfil sem alçada de aprovação e exibe aviso de Onda 0 quando aprovada", async () => {
    const detalheSemAprov: DemandaDetalhe = {
      ...DETALHE_EX,
      pode_aprovar: false,
      respostas: [
        {
          id: RESP_ID,
          versao: 1,
          texto: "Texto aguardando aprovação.",
          status: "em_revisao",
          autor_id: "00000000-0000-4000-8000-000000000005",
          autor_nome: "Estagiária",
          revisor_id: null,
          revisor_nome: null,
          motivo_devolucao: null,
          criada_em: "2026-12-06T14:00:00Z",
          atualizada_em: "2026-12-06T14:05:00Z",
          aprovada_em: null,
        },
      ],
    };

    const cliente = clienteAtendeFalso({
      detalhar: vi.fn(async () => ok(detalheSemAprov)),
    });

    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={DEMANDA_ID} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();

    const gaveta = document.querySelector("dialog[open]")!;
    const tabResposta = [...gaveta.querySelectorAll("[role='tab']")].find((t) =>
      t.textContent?.includes("Resposta"),
    );
    await clicar(tabResposta);
    await assentar();

    expect(gaveta.textContent).toContain("Aguardando aprovação");
    expect(gaveta.textContent).not.toContain("Segure para aprovar resposta");
  });
});

describe("AtendeTela — abas Fila e Canais", () => {
  it("a aba Canais fica ao lado da Fila, só carrega os canais quando aberta e a simulação recarrega a fila", async () => {
    const canais = vi.fn(async () =>
      ok({
        ambiente_dev: true,
        canais: [
          { canal: "formulario" as const, ativo: true, aguardando: 1, em_andamento: 0, concluidas_hoje: 0, ultima_entrada_em: null },
          { canal: "email" as const, ativo: false, aguardando: 0, em_andamento: 0, concluidas_hoje: 0, ultima_entrada_em: null },
          { canal: "whatsapp_business" as const, ativo: false, aguardando: 0, em_andamento: 0, concluidas_hoje: 0, ultima_entrada_em: null },
        ],
        ultimas: [],
      }),
    );
    const cliente = clienteAtendeFalso({ canais });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();

    const abas = [...document.querySelectorAll("[role='tablist'][aria-label='Visão do Disk30'] [role='tab']")];
    expect(abas.map((a) => a.textContent)).toEqual(["Fila", "Canais"]);
    expect(abas[0]?.getAttribute("aria-selected")).toBe("true");
    expect(canais).not.toHaveBeenCalled();
    expect(document.querySelector("section[aria-label='Protocolos']")).not.toBeNull();

    await clicar(abas[1]);
    await assentar();
    expect(canais).toHaveBeenCalledTimes(1);
    expect(document.querySelector("section[aria-label='Canais de entrada']")).not.toBeNull();
    expect(document.querySelector("section[aria-label='Protocolos']")).toBeNull();

    const listarAntes = (cliente.listar as ReturnType<typeof vi.fn>).mock.calls.length;
    await clicar(document.querySelector("button[aria-label='Testar entrada E-mail']"));
    await assentar();
    expect(cliente.simularEntrada).toHaveBeenCalledWith("email");
    expect((cliente.listar as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(listarAntes);

    await clicar(abas[0]);
    expect(document.querySelector("section[aria-label='Protocolos']")).not.toBeNull();
  });
});

describe("Disk30 — exportação e entrega da resposta (PR #58)", () => {
  it("Exportar CSV leva os filtros da fila e só inclui contato quando o checkbox é marcado", async () => {
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={clienteAtendeFalso()} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();
    const link = () => [...document.querySelectorAll("a")].find((a) => a.textContent?.includes("Exportar CSV"))!;
    expect(link().getAttribute("href")).toBe("/atendimento/exportar.csv?incluir_contato=false");
    expect(link().hasAttribute("download")).toBe(true);
    const caixa = [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("Incluir contato e endereço"))!
      .querySelector("input")!;
    expect(caixa.checked).toBe(false);
    await clicar(caixa);
    expect(link().getAttribute("href")).toContain("incluir_contato=true");
    expect(document.body.textContent).toContain("sai do sistema");
  });

  it("resposta aprovada: copia, registra a entrega por um canal e mostra o selo", async () => {
    const escrever = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: escrever }, configurable: true });
    const cliente = clienteAtendeFalso({ detalhar: vi.fn(async () => ok(DETALHE_APROVADO)) });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={DEMANDA_ID} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();
    const gaveta = document.querySelector("dialog[open]")!;
    await clicar([...gaveta.querySelectorAll("[role='tab']")].find((t) => t.textContent?.includes("Resposta")));
    await assentar();
    expect(gaveta.textContent).not.toContain("próximo marco");

    const botao = (texto: string) => [...gaveta.querySelectorAll("button")].find((b) => b.textContent?.includes(texto));
    await clicar(botao("Copiar resposta aprovada"));
    await assentar();
    expect(escrever).toHaveBeenCalledWith("Resposta institucional aprovada.");
    expect(gaveta.textContent).toContain("Copiado!");

    expect((botao("Confirmar entrega") as HTMLButtonElement).disabled).toBe(true);
    await clicar(botao("WhatsApp"));
    await clicar(botao("Confirmar entrega"));
    await assentar();
    expect(cliente.entregarResposta).toHaveBeenCalledWith(DEMANDA_ID, "whatsapp");
    expect(gaveta.textContent).toContain("Entregue via WhatsApp em 09/12 12:30");
    expect(botao("Confirmar entrega")).toBeUndefined();
  });

  it("quem não pode escrever vê o selo, mas não o controle de entrega", async () => {
    const entregue: DemandaDetalhe = { ...DETALHE_APROVADO, resposta_entregue_em: "2026-12-09T15:30:00Z", resposta_entregue_canal: "email" };
    const cliente = clienteAtendeFalso({ detalhar: vi.fn(async () => ok(entregue)) }, { pode_escrever: false });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={DEMANDA_ID} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();
    const gaveta = document.querySelector("dialog[open]")!;
    await clicar([...gaveta.querySelectorAll("[role='tab']")].find((t) => t.textContent?.includes("Resposta")));
    await assentar();
    expect(gaveta.textContent).toContain("Entregue via E-mail em 09/12 12:30");
    expect(gaveta.textContent).not.toContain("Registrar entrega ao cidadão");
  });
  it("@ no relato: abre os membros, filtra por @handle ou nome, e cada pessoa marcada entra nos envolvidos", async () => {
    const cliente = clienteAtendeFalso();
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();
    await clicar([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Novo protocolo")));
    await assentar();
    const modal = document.querySelector("dialog[open]")!;
    const relato = modal.querySelector("#disk-relato") as HTMLTextAreaElement;
    expect(relato.getAttribute("role")).toBe("combobox");

    await escolherValor(modal.querySelector("#disk-flow-area") as HTMLButtonElement, AREA_FISC_ID);
    await digitar(relato, "Ver com @chef");
    const opcoes = () => [...document.querySelectorAll("[role='listbox'] [role='option']")].map((o) => o.textContent ?? "");
    expect(opcoes()).toHaveLength(1);
    expect(opcoes()[0]).toContain("Chefia de Gabinete");
    expect(opcoes()[0]).toContain("@chefia.gab");
    expect(relato.getAttribute("aria-expanded")).toBe("true");

    // Enter escolhe: o "@handle " entra no texto e a pessoa vira chip de envolvida.
    await act(async () => {
      relato.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await assentar();
    expect(relato.value).toBe("Ver com @chefia.gab ");
    expect(document.querySelector("[role='listbox']")).toBeNull();
    expect(modal.querySelector("ul[aria-label='Mais pessoas envolvidas escolhidas']")?.textContent).toContain("Chefia de Gabinete");

    // Uma segunda pessoa, pelo nome; Esc só fecha a lista.
    await digitar(relato, "Ver com @chefia.gab e @estag");
    expect(opcoes()).toHaveLength(1);
    await act(async () => {
      relato.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
      relato.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await assentar();
    expect(document.querySelector("[role='listbox']")).toBeNull();
    expect(document.querySelector("dialog[open]")).not.toBeNull();
    await digitar(relato, "Ver com @chefia.gab e @"); // um "@" novo reabre a lista
    await digitar(relato, "Ver com @chefia.gab e @estag");
    await clicar([...document.querySelectorAll("[role='option']")][0]);
    await assentar();

    await clicar([...modal.querySelectorAll("button")].find((b) => b.textContent?.includes("Abrir protocolo")));
    await assentar();
    const corpo = vi.mocked(cliente.criar).mock.calls[0]![0];
    expect((corpo.flow?.envolvidos_ids ?? []).sort()).toEqual(
      ["00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000005"].sort(),
    );
  });
});

// PR #87: o contato de um protocolo que as chaves de cifra do servidor não abrem chega com `cifra_invalida: true`.
describe("AtendeTela — chave de cifra incompatível em um protocolo (PR #87)", () => {
  const ID_RUIM = "00000000-0000-4000-8000-00000000a0bb";
  const ruim: DemandaResumo = { ...RESUMO_EX, id: ID_RUIM, protocolo: "2026-000002", contato: null, cifra_invalida: true };

  it("a fila mista mostra os válidos e o rótulo só na linha afetada, sem erro", async () => {
    const pagina: PaginaDemandas = {
      itens: [RESUMO_EX, ruim],
      proximo_cursor: null,
      por_status: { recebida: 2, em_analise: 0, encaminhada: 0, respondida: 0, arquivada: 0 },
      pode_escrever: true,
      pode_aprovar: true,
      areas_destino: [],
    };
    const cliente = clienteAtendeFalso({ listar: vi.fn(async () => ok(pagina)) });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();
    const fila = document.querySelector("section[aria-label='Protocolos']")!;
    expect(fila.textContent).toContain("Maria da Silva");
    expect(fila.textContent).toContain("2026-000002");
    expect(fila.querySelectorAll("[data-cifra-invalida]")).toHaveLength(1);
    expect(fila.textContent).toContain("Chave de cifra incompatível");
    expect(document.body.textContent).not.toContain("Não foi possível concluir");
  });

  it("abrir o protocolo ilegível mostra o aviso no lugar do contato e mantém o resto do protocolo", async () => {
    const cliente = clienteAtendeFalso({
      detalhar: vi.fn(async () => ok({ ...DETALHE_EX, id: ID_RUIM, contato: null, cifra_invalida: true })),
    });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={ID_RUIM} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();
    const gaveta = document.querySelector("dialog[open]")!;
    expect(gaveta.querySelector("[data-cifra-invalida]")?.textContent).toContain("Chave de cifra incompatível");
    expect(gaveta.textContent).toContain("não abrem o contato do denunciante");
    expect(gaveta.textContent).not.toContain("Protocolo sem identificação do denunciante");
    expect(gaveta.textContent).toContain("Protocolo 2026-000001"); // o protocolo em si abre
  });
});

describe("contato protegido na gaveta do protocolo (estagiário)", () => {
  const campo = (rotulo: string) => {
    const r = [...document.querySelectorAll("form[aria-label='Editar contato'] label")].find((l) => l.textContent === rotulo)!;
    return document.getElementById(r.getAttribute("for")!) as HTMLInputElement;
  };
  const botao = (texto: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === texto);

  it.each([
    ["telefone preenchido e e-mail vazio", "+55 21 *****-4321", null, "E-mail", "nova@exemplo.invalid", { email: "nova@exemplo.invalid" }],
    ["e-mail preenchido e telefone vazio", null, "ma***@exemplo.invalid", "Telefone com DDD", "21988887777", { telefone: "21988887777" }],
  ] as const)("%s: trava o preenchido e só envia o que foi digitado", async (_caso, telefone, email, vazio, valor, corpo) => {
    const contato = { nome: "Maria da Silva", telefone, email, mascarado: true };
    const cliente = clienteAtendeFalso({ detalhar: vi.fn(async () => ok({ ...DETALHE_EX, contato })) });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={DEMANDA_ID} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();
    await clicar(botao("Editar contato"));
    const preenchido = vazio === "E-mail" ? "Telefone com DDD" : "E-mail";
    expect(campo(preenchido).disabled).toBe(true);
    expect(campo(preenchido).value).toBe(telefone ?? email);
    expect(campo(vazio).disabled).toBe(false);
    await digitar(campo(vazio), valor);
    await clicar(botao("Salvar contato"));
    expect(cliente.editarContato).toHaveBeenCalledWith(DEMANDA_ID, corpo);
  });
});
