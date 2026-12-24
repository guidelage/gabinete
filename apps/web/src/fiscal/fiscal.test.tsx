// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MODULOS_BASE30 } from "../components/ui/app-switcher";
import { ICONE_DO_MODULO } from "../components/ui/icones-modulo";
import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, digitar, falha, montar, ok } from "../mesa/teste-apoio";
import { fiscalDoHash, hashDoDossieFiscal, rotaDoHash } from "../rota";
import {
  urlExportarDossie,
  usuarioTemAcessoFiscal,
  type ClienteFiscal,
  type Conector,
  type DossieCompleto,
  type DossieDaLista,
  type RespostaConsulta,
  type ResumoFiscal,
} from "./api";
import { FiscalTela } from "./FiscalTela";

let tela: ReturnType<typeof montar> | undefined;
beforeEach(() => {
  window.location.hash = "#/fiscal";
});
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  window.location.hash = "";
});

const ID = "40000000-0000-4000-8000-000000000001";
const CNPJ_URL = "https://brasilapi.com.br/api/cnpj/v1/00000000000191";

const DOSSIE: DossieDaLista = {
  id: ID,
  codigo: "FISC-2026-0001",
  titulo: "Contratos emergenciais da saúde",
  resumo: "Apurar dispensas.",
  eixo: "saude",
  esfera: "estadual",
  municipio_ibge: null,
  municipio_nome: null,
  orgao_alvo: "SES-RJ",
  status: "em_apuracao",
  prioridade: "alta",
  reservado: false,
  tarefa_id: null,
  criado_por: "u1",
  criado_por_nome: "Chefia",
  criado_em: "2026-12-01T12:00:00Z",
  atualizado_em: "2026-12-10T12:00:00Z",
  n_evidencias: 1,
  n_com_alertas: 1,
  n_encaminhamentos: 0,
};
const COMPLETO: DossieCompleto = {
  ...DOSSIE,
  evidencias: [
    {
      id: "e1",
      dossie_id: ID,
      fonte: "pncp",
      identificador_externo: "x1",
      titulo: "Dispensa 12/2026 - Medicamentos",
      subtitulo: "SES-RJ",
      url_externa: "https://pncp.gov.br/app/contratos/1",
      valor_centavos: 25000000,
      data_fato: "2026-11-20",
      alertas_json: [{ codigo: "contratacao_direta", nivel: "atencao", mensagem: "Contratação por dispensa ou inexigibilidade com valor acima do limiar de conferência (R$ 100 mil)." }],
      coletado_em: "2026-12-02T12:00:00Z",
    },
  ],
  encaminhamentos: [],
  documentos_drive: [],
};
const RESUMO: ResumoFiscal = {
  ano: 2026,
  quadrimestre_atual: 3,
  e_gestor: true,
  dossies: { ativos: 1, total: 1, por_status: { em_apuracao: 1 }, por_eixo: { saude: 1 } },
  encaminhamentos: { por_destino: {}, por_tipo: {} },
  quadrimestres: [1, 2, 3].map((q) => ({ q, rotulo: `Q${q}`, dossies_criados: q === 3 ? 1 : 0, encaminhamentos: q === 3 ? 4 : 0, mprj: q === 3 ? 2 : 0, tce_rj: q === 3 ? 1 : 0, executivo: 0, oficios_requerimentos: q === 3 ? 3 : 0, emplacados: 0 })),
};
const CONECTORES: Conector[] = [
  { slug: "brasilapi_cnpj", nome: "BrasilAPI CNPJ", rotulo_curto: "BrasilAPI CNPJ", categoria: "cadastro", status_disponibilidade: "ativo", requer_chave: false, escopo: "Cadastro de CNPJ." },
  { slug: "cgu_sancoes", nome: "CGU Sanções", rotulo_curto: "CGU Sanções", categoria: "sancoes", status_disponibilidade: "aguardando_chave", requer_chave: true, escopo: "CEIS e CNEP." },
  { slug: "tce_rj", nome: "TCE-RJ", rotulo_curto: "TCE-RJ", categoria: "contratacoes", status_disponibilidade: "planejado", requer_chave: false, escopo: "Tribunal de Contas." },
];
const CONSULTA: RespostaConsulta = {
  consulta: "00000000000191",
  tipo: "cnpj",
  cautela: "Sinais automáticos são alertas objetivos para conferência técnica na fonte oficial. Não indicam irregularidade nem autorizam acusação.",
  resultados: [
    {
      fonte: "brasilapi_cnpj",
      rotulo: "BrasilAPI CNPJ",
      estado: "ok",
      motivo: null,
      mensagem: null,
      total: 1,
      latencia_ms: 80,
      itens: [
        {
          fonte: "brasilapi_cnpj",
          identificador_externo: "00000000000191",
          titulo: "EMPRESA EXEMPLO LTDA",
          subtitulo: "CNPJ 00.000.000/0001-91",
          url_externa: CNPJ_URL,
          valor_centavos: null,
          data_fato: "2026-09-01",
          alertas: [{ codigo: "empresa_recem_aberta", nivel: "atencao", mensagem: "Empresa aberta há menos de 180 dias na data da consulta." }],
          dados: {},
        },
      ],
    },
    { fonte: "pncp", rotulo: "PNCP Contratos", estado: "sem_resultado", motivo: null, mensagem: null, total: 0, latencia_ms: 50, itens: [] },
    { fonte: "querido_diario", rotulo: "Querido Diário RJ", estado: "erro", motivo: "fonte_fora_do_ar", mensagem: "A fonte está fora do ar ou inacessível agora.", total: null, latencia_ms: 10, itens: [] },
    { fonte: "cgu_sancoes", rotulo: "CGU Sanções", estado: "nao_configurado", motivo: null, mensagem: null, total: null, latencia_ms: 0, itens: [] },
  ],
};

function clienteFalso(sobre: Partial<ClienteFiscal> = {}): ClienteFiscal {
  return {
    conectores: vi.fn(async () => ok({ itens: CONECTORES, cautela: CONSULTA.cautela })),
    consultar: vi.fn(async () => ok(CONSULTA)),
    resumo: vi.fn(async () => ok(RESUMO)),
    listar: vi.fn(async () => ok({ itens: [DOSSIE], e_gestor: true })),
    criar: vi.fn(async () => ok(COMPLETO)),
    detalhar: vi.fn(async () => ok(COMPLETO)),
    atualizar: vi.fn(async () => ok(COMPLETO)),
    adicionarEvidencia: vi.fn(async () => ok(COMPLETO.evidencias[0]!)),
    removerEvidencia: vi.fn(async () => ok(null)),
    registrarEncaminhamento: vi.fn(async () => ok({ id: "n1", dossie_id: ID, tipo: "oficio", destino: "mprj", orgao_detalhe: null, numero_protocolo: null, data_envio: null, status: "rascunho", observacao: null, criado_em: "2026-12-11T12:00:00Z" })),
    atualizarEncaminhamento: vi.fn(),
    removerEncaminhamento: vi.fn(async () => ok(null)),
    vincularDrive: vi.fn(),
    desvincularDrive: vi.fn(async () => ok(null)),
    virarDemanda: vi.fn(async () => ok({ card_id: "c1", href: "#/mesa/card/c1" })),
    gerarMinuta: vi.fn(async () => ok({ modelo: "oficio", nome_modelo: "Ofício", texto: "OFÍCIO\nTexto da minuta.", origem: "local", aviso: "ia_desligada" })),
    ...sobre,
  } as ClienteFiscal;
}

async function abrir(cliente: ClienteFiscal) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <FiscalTela cliente={cliente} ehGestor />
    </ProvedorAvisos>,
  );
}
const aba = (nome: string) => [...document.querySelectorAll("[role='tab']")].find((t) => t.textContent?.includes(nome));
/** O <dialog> com este título (vários ficam montados, só um aberto por vez). */
const dialogo = (titulo: string) =>
  [...document.querySelectorAll("dialog")].find((d) => d.querySelector("h2")?.textContent?.includes(titulo)) as HTMLElement;
const botao = (texto: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === texto || b.getAttribute("aria-label") === texto);

describe("Fiscal30: regras e rotas", () => {
  it("acesso: Fiscalização, Chefia e Deputado; o resto fica de fora", () => {
    expect(usuarioTemAcessoFiscal({ areas: ["fiscalizacao"], papeis: [] })).toBe(true);
    expect(usuarioTemAcessoFiscal({ areas: [], papeis: ["chefia"] })).toBe(true);
    expect(usuarioTemAcessoFiscal({ areas: [], papeis: ["deputado"] })).toBe(true);
    expect(usuarioTemAcessoFiscal({ areas: ["atendimento"], papeis: ["assessor"] })).toBe(false);
  });
  it("#/fiscal e #/fiscal/dossie/<uuid> são a rota do Fiscal30; só o id vai ao endereço", () => {
    expect(rotaDoHash("#/fiscal")).toBe("fiscal");
    expect(rotaDoHash(hashDoDossieFiscal(ID))).toBe("fiscal");
    expect(fiscalDoHash(hashDoDossieFiscal(ID))).toBe(ID);
    expect(fiscalDoHash("#/fiscal/dossie/nao-e-uuid")).toBeNull();
  });
  it("o ícone do Fiscal30 é o mesmo da Sidebar, da Central e do seletor de módulos (fonte única)", () => {
    const fiscal = MODULOS_BASE30.find((m) => m.base === "Fiscal");
    expect(fiscal?.icone).toBe(ICONE_DO_MODULO.Fiscal);
    expect(fiscal?.ativo).toBe(true);
    expect(fiscal?.href).toBe("#/fiscal");
  });
  it("a exportação é um link da API (anexo), nunca um blob", () => {
    expect(urlExportarDossie(ID)).toBe(`/fiscal/dossies/${ID}/exportar?formato=md`);
    expect(urlExportarDossie(ID, "oficio")).toBe(`/fiscal/dossies/${ID}/exportar?formato=md&modelo=oficio`);
    expect(urlExportarDossie(ID)).not.toContain("blob:");
  });
});

describe("FiscalTela", () => {
  it("tem as 3 abas, o painel do quadrimestre com selo BASE30 e a lista de dossiês", async () => {
    await abrir(clienteFalso());
    expect([...document.querySelectorAll("[role='tab']")].map((t) => t.textContent?.trim())).toEqual(["Dossiês & Painel", "Consultar Fontes", "Fontes & Conectores"]);
    const painel = document.querySelector("section[aria-labelledby='fiscal-kpis']");
    expect(painel?.textContent).toContain("BASE30");
    expect(painel?.textContent).toContain("Q3");
    expect(painel?.textContent).toContain("Dossiês ativos");
    expect(document.querySelector("main, body")?.textContent).toContain("FISC-2026-0001");
    expect(document.querySelector("h1")?.textContent).toContain("Fiscal30");
  });

  it("filtra por busca no servidor", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await digitar(document.querySelector("input[aria-label='Buscar dossiê']"), "saude");
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    vi.useRealTimers();
    expect(cliente.listar).toHaveBeenLastCalledWith(expect.objectContaining({ busca: "saude" }));
  });

  it("abre o dossiê: evidência com selo da fonte, link oficial e sinal com a cautela; sem blob nem title nativo", async () => {
    await abrir(clienteFalso());
    await clicar([...document.querySelectorAll("li button")].find((b) => b.textContent?.includes("FISC-2026-0001")));
    const gaveta = dialogo("Contratos emergenciais da saúde");
    expect(window.location.hash).toBe(hashDoDossieFiscal(ID));
    expect(gaveta.querySelector("[data-fonte='pncp']")?.textContent).toBe("PNCP");
    const link = gaveta.querySelector("a[href='https://pncp.gov.br/app/contratos/1']") as HTMLAnchorElement;
    expect(link.rel).toContain("noopener");
    expect(gaveta.querySelector("[data-alerta='contratacao_direta']")?.textContent).toContain("limiar de conferência");
    expect(gaveta.querySelector("a[href='/fiscal/dossies/" + ID + "/exportar?formato=md']")).not.toBeNull();
    expect(gaveta.innerHTML).not.toContain("blob:");
    expect(gaveta.querySelector("[title]")).toBeNull();
  });

  it("registra um encaminhamento e recarrega o dossiê", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar([...document.querySelectorAll("li button")].find((b) => b.textContent?.includes("FISC-2026-0001")));
    await clicar(botao("Registrar encaminhamento"));
    const dlg = dialogo("Registrar encaminhamento");
    await digitar(dlg.querySelector("input[type='date']"), "2026-12-11");
    await clicar([...dlg.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Registrar"));
    expect(cliente.registrarEncaminhamento).toHaveBeenCalledWith(ID, expect.objectContaining({ tipo: "oficio", destino: "mprj", status: "rascunho", data_envio: "2026-12-11" }));
    expect(cliente.detalhar).toHaveBeenCalledTimes(2);
  });

  it("gera a minuta: mostra o texto, copia em 1 clique e baixa pela rota da API (sem blob)", async () => {
    const escrever = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: escrever }, configurable: true });
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar([...document.querySelectorAll("li button")].find((b) => b.textContent?.includes("FISC-2026-0001")));
    await clicar(botao("Gerar minuta"));
    const dlg = dialogo("Gerar minuta");
    await digitar(dlg.querySelector("[data-seletor]"), "oficio");
    await clicar([...dlg.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Gerar minuta"));
    expect(cliente.gerarMinuta).toHaveBeenCalledWith(ID, "oficio");
    expect((dlg.querySelector("textarea[aria-label='Texto da minuta']") as HTMLTextAreaElement).value).toContain("Texto da minuta.");
    expect(dlg.textContent).toContain("minuta estruturada local");
    await clicar([...dlg.querySelectorAll("button")].find((b) => b.textContent?.includes("Copiar texto")));
    expect(escrever).toHaveBeenCalledWith("OFÍCIO\nTexto da minuta.");
    const baixar = dlg.querySelector("a[download]") as HTMLAnchorElement;
    expect(baixar.getAttribute("href")).toBe(`/fiscal/dossies/${ID}/exportar?formato=md&modelo=oficio`);
  });

  it("virar demanda chama a API; encaminhar a um colega usa o ref_tipo dossie", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar([...document.querySelectorAll("li button")].find((b) => b.textContent?.includes("FISC-2026-0001")));
    expect(document.querySelector("[data-encaminhar='dossie']")).not.toBeNull();
    await clicar(botao("Virar demanda no Flow30"));
    expect(cliente.virarDemanda).toHaveBeenCalledWith(ID);
  });
});

describe("Consultar Fontes", () => {
  it("consulta as 4 fontes, agrupa por fonte com o estado real de cada uma e salva a evidência no dossiê", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(aba("Consultar Fontes"));
    const campo = document.querySelector("input[placeholder^='Digite um CNPJ']");
    await digitar(campo, "00.000.000/0001-91");
    await clicar(botao("Consultar fontes"));
    expect(cliente.consultar).toHaveBeenCalledWith({ consulta: "00.000.000/0001-91", fontes: ["brasilapi_cnpj", "pncp", "querido_diario", "cgu_sancoes"] });
    const grupos = [...document.querySelectorAll("[data-fonte-resultado]")].map((g) => g.getAttribute("data-fonte-resultado"));
    expect(grupos).toEqual(["brasilapi_cnpj", "pncp", "querido_diario", "cgu_sancoes"]);
    const q = (f: string) => document.querySelector(`[data-fonte-resultado='${f}']`)?.textContent ?? "";
    expect(q("brasilapi_cnpj")).toContain("EMPRESA EXEMPLO LTDA");
    expect(q("brasilapi_cnpj")).toContain("Empresa aberta há menos de 180 dias");
    expect(q("pncp")).toContain("Sem registro");
    expect(q("querido_diario")).toContain("fora do ar");
    expect(q("cgu_sancoes")).toContain("Aguardando chave no Cofre");
    expect(document.body.textContent).toContain("Não indicam irregularidade");

    await clicar(botao("Salvar em dossiê"));
    const dlg = dialogo("Salvar em dossiê");
    await clicar([...dlg.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Salvar evidência"));
    expect(cliente.adicionarEvidencia).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ fonte: "brasilapi_cnpj", titulo: "EMPRESA EXEMPLO LTDA", url_externa: CNPJ_URL, alertas: [{ codigo: "empresa_recem_aberta" }] }),
    );
  });

  it("mostra a mensagem do servidor quando a busca parece dado pessoal", async () => {
    const cliente = clienteFalso({ consultar: vi.fn(async () => falha(422, "consulta_com_dado_pessoal")) });
    await abrir(cliente);
    await clicar(aba("Consultar Fontes"));
    await digitar(document.querySelector("input[placeholder^='Digite um CNPJ']"), "joao@exemplo.invalid");
    await clicar(botao("Consultar fontes"));
    expect(document.querySelector("[role='alert']")?.textContent).toContain("CPF, e-mail ou telefone");
  });
});

describe("Fontes & Conectores", () => {
  it("mostra o status real: Ativo, aguardando a chave gratuita no Cofre (com link) e Fase 2 · Planejado", async () => {
    await abrir(clienteFalso());
    await clicar(aba("Fontes & Conectores"));
    const c = (s: string) => document.querySelector(`[data-conector='${s}']`);
    expect(c("brasilapi_cnpj")?.textContent).toContain("Ativo");
    expect(c("cgu_sancoes")?.textContent).toContain("Aguardando chave gratuita no Cofre");
    expect(c("cgu_sancoes")?.querySelector("a[href='#/conexoes']")).not.toBeNull();
    expect(c("tce_rj")?.textContent).toContain("Fase 2 · Planejado");
    expect(c("tce_rj")?.querySelector("a")).toBeNull();
  });
});
