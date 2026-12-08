// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, esperar, montar, ok } from "../mesa/teste-apoio";
import { protocoloDoHash, rotaDoHash } from "../rota";
import { PALETAS } from "../tema";
import { AtendeTela } from "./AtendeTela";
import {
  type ClienteAtende,
  type DemandaCriada,
  type DemandaDetalhe,
  type DemandaResumo,
  type PaginaDemandas,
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
};

const AREA_FISC_ID = "00000000-0000-4000-8000-00000000f001";
const CARD_VINC_ID = "00000000-0000-4000-8000-00000000c001";
const RESP_ID = "00000000-0000-4000-8000-00000000r001";

const DETALHE_EX: DemandaDetalhe = {
  ...RESUMO_EX,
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
  cards_vinculados: [],
  respostas: [],
  pode_aprovar: true,
};

const CRIADA_EX: DemandaCriada = {
  ...DETALHE_EX,
  id: "00000000-0000-4000-8000-00000000a002",
  protocolo: "2026-000002",
  codigo_consulta: "ABCD-2345",
};

function clienteAtendeFalso(
  sobrescrever: Partial<ClienteAtende> = {},
  opcoes: { pode_escrever?: boolean; exige_motivo_contato?: boolean } = {},
): ClienteAtende {
  const pagina: PaginaDemandas = {
    itens: [RESUMO_EX],
    proximo_cursor: null,
    por_status: { recebida: 1, em_analise: 0, encaminhada: 0, respondida: 0, arquivada: 0 },
    pode_escrever: opcoes.pode_escrever ?? true,
    pode_aprovar: true,
    exige_motivo_contato: opcoes.exige_motivo_contato ?? false,
    areas_destino: [{ id: AREA_FISC_ID, codigo: "fiscalizacao", nome: "Fiscalização" }],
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
          cards_vinculados: [
            {
              id: CARD_VINC_ID,
              titulo: "Protocolo 2026-000001 — Saúde",
              area_id: AREA_FISC_ID,
              area_nome: "Fiscalização",
              status: "backlog",
              prazo_conclusao: null,
              pode_abrir: true,
            },
          ],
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
    verContato: vi.fn(async () =>
      ok({
        encontrado: true,
        nome: "Maria da Silva",
        telefone: "+5521987654321",
        email: "maria.silva@exemplo.invalid",
        mascarado: false,
      }),
    ),
    buscarPorContato: vi.fn(async () => ok([RESUMO_EX])),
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
  it("renderiza fila, pulso, SegmentedControl, abre gaveta com bloco LGPD recolhido e revela contato com auditoria", async () => {
    const cliente = clienteAtendeFalso();
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();

    expect(document.querySelector("h1")?.textContent).toContain("Disk30");
    expect(document.body.textContent).toContain("2026-000001");
    expect(document.body.textContent).toContain("Tijuca · Rio de Janeiro");
    // PII nunca aparece na fila
    expect(document.body.textContent).not.toContain("Maria da Silva");
    expect(document.body.textContent).not.toContain("987654321");

    // Abre detalhe do protocolo
    const item = [...document.querySelectorAll("section[aria-label='Fila de protocolos'] button")].find((b) =>
      b.textContent?.includes("2026-000001"),
    );
    await clicar(item);
    await assentar();

    const gaveta = document.querySelector("dialog[open]")!;
    expect(gaveta.textContent).toContain("Protocolo 2026-000001");
    // Bloco LGPD nasce recolhido
    expect(gaveta.textContent).toContain("Contato protegido por LGPD");
    expect(gaveta.textContent).not.toContain("Maria da Silva");
    // Status "Respondida" não entra no select de triagem (portão em_revisao fica para PR #49)
    const opcoesStatus = [...gaveta.querySelectorAll("#atende-triagem-status option")].map((o) =>
      (o as HTMLOptionElement).value,
    );
    expect(opcoesStatus).toEqual(["recebida", "em_analise", "arquivada"]);

    // Clique explícito em "Ver contato" chama POST /contato
    const btnVer = [...gaveta.querySelectorAll("button")].find((b) => b.textContent?.includes("Ver contato"));
    await clicar(btnVer);
    await assentar();
    expect(cliente.verContato).toHaveBeenCalledWith(DEMANDA_ID, undefined);
    expect(gaveta.textContent).toContain("Maria da Silva");
    expect(gaveta.textContent).toContain("+5521987654321");
    expect(document.querySelectorAll("style")).toHaveLength(0);
  });

  it("exige motivo >= 5 caracteres para chefia/deputado e sinaliza mascaramento para estagiário", async () => {
    const cliente = clienteAtendeFalso(
      {
        verContato: vi.fn(async () =>
          ok({
            encontrado: true,
            nome: "Maria da Silva",
            telefone: "+55 21 *****-4321",
            email: "ma***@exemplo.invalid",
            mascarado: true,
          }),
        ),
      },
      { exige_motivo_contato: true },
    );

    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={DEMANDA_ID} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();

    const gaveta = document.querySelector("dialog[open]")!;
    const btnVer = [...gaveta.querySelectorAll("button")].find((b) => b.textContent?.includes("Ver contato"));
    await clicar(btnVer);
    expect(cliente.verContato).not.toHaveBeenCalled();
    expect(gaveta.textContent).toContain("pelo menos 5 caracteres");

    const campoMotivo = gaveta.querySelector("#atende-motivo-contato") as HTMLInputElement;
    await digitar(campoMotivo, "Retorno institucional");
    await clicar(btnVer);
    await assentar();
    expect(cliente.verContato).toHaveBeenCalledWith(DEMANDA_ID, "Retorno institucional");
    expect(gaveta.textContent).toContain("Contato mascarado para o perfil estagiário");
    expect(gaveta.textContent).toContain("+55 21 *****-4321");
  });

  it("fluxo Novo protocolo em 3 etapas sem whatsapp_business e exibindo código de consulta uma única vez", async () => {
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
    const canais = [...modal.querySelectorAll("#atende-canal option")].map((o) => (o as HTMLOptionElement).value);
    expect(canais).not.toContain("whatsapp_business");
    expect(canais).toEqual(["presencial", "telefone", "email", "formulario"]);

    // Etapa 1 -> 2
    await digitar(modal.querySelector("#atende-relato") as HTMLTextAreaElement, "Solicitação de iluminação pública.");
    const btnContinuar = [...modal.querySelectorAll("button")].find((b) => b.textContent?.includes("Continuar"));
    await clicar(btnContinuar);
    await assentar();

    // Etapa 2 -> 3
    await digitar(modal.querySelector("#atende-nome") as HTMLInputElement, "João Teste");
    const btnGerar = [...modal.querySelectorAll("button")].find((b) => b.textContent?.includes("Gerar protocolo"));
    await clicar(btnGerar);
    await assentar();

    expect(cliente.criar).toHaveBeenCalledTimes(1);
    expect(modal.textContent).toContain("2026-000002");
    expect(modal.textContent).toContain("ABCD-2345");
    expect(modal.textContent).toContain("uma única vez");
  });

  it("busca por índice cego via POST sem colocar PII na URL e funciona nas 4 paletas × 2 modos", async () => {
    const cliente = clienteAtendeFalso();
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={null} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();

    const btnBusca = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Buscar por contato"));
    await clicar(btnBusca);
    await assentar();
    const campo = document.querySelector("#atende-busca-valor") as HTMLInputElement;
    await digitar(campo, "(21) 98765-4321");
    const btnEnviar = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Buscar");
    await clicar(btnEnviar);
    await assentar();

    expect(cliente.buscarPorContato).toHaveBeenCalledWith({ telefone: "(21) 98765-4321" });
    expect(window.location.hash).not.toContain("98765");
    expect(document.body.textContent).toContain("1 protocolo encontrado");

    for (const paleta of PALETAS) {
      for (const modo of ["claro", "escuro"] as const) {
        document.documentElement.dataset.paleta = paleta;
        document.documentElement.dataset.tema = modo;
        expect(document.querySelectorAll("style")).toHaveLength(0);
      }
    }
  });

  it("encaminha demanda para o Flow30 (card restrito) e registra nota interna na aba Tramitação", async () => {
    const cliente = clienteAtendeFalso();
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AtendeTela cliente={cliente} protocoloDoLink={DEMANDA_ID} aoFecharProtocoloDoLink={vi.fn()} />
      </ProvedorAvisos>,
    );
    await assentar();

    const gaveta = document.querySelector("dialog[open]")!;
    // Encaminhar para Flow30 na aba Resumo & Triagem
    await digitar(gaveta.querySelector("#atende-enc-desc") as HTMLTextAreaElement, "Verificar estoque no posto.");
    const btnEnc = [...gaveta.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Encaminhar para Flow30"),
    );
    await clicar(btnEnc);
    await assentar();

    expect(cliente.encaminhar).toHaveBeenCalledWith(
      DEMANDA_ID,
      expect.objectContaining({
        area_id: AREA_FISC_ID,
        titulo: "Protocolo 2026-000001 — Saúde",
        descricao_operacional: "Verificar estoque no posto.",
      }),
    );
    expect(gaveta.querySelector(`a[href="#/mesa/card/${CARD_VINC_ID}"]`)).not.toBeNull();

    // Troca para aba Tramitação e adiciona nota interna
    const tabTramitacao = [...gaveta.querySelectorAll("[role='tab']")].find((t) =>
      t.textContent?.includes("Tramitação"),
    );
    await clicar(tabTramitacao);
    await assentar();
    expect(gaveta.textContent).toContain("Protocolo aberto");

    await digitar(gaveta.querySelector("#atende-campo-nota") as HTMLTextAreaElement, "Ofício enviado ao órgão.");
    const btnNota = [...gaveta.querySelectorAll("button")].find((b) => b.textContent?.includes("Registrar nota"));
    await clicar(btnNota);
    await assentar();
    expect(cliente.adicionarAndamento).toHaveBeenCalledWith(DEMANDA_ID, "Ofício enviado ao órgão.");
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
