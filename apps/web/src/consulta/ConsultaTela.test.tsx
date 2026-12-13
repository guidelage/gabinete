// @vitest-environment happy-dom
// PR #64: Consulta30. Perguntar ao Gabinete (resposta com fontes, histórico privado, virar demanda, encaminhar, copiar) e
// APIs Públicas (consulta, resultado normalizado, virar demanda, DataJud sem chave).
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import type { ClienteConsulta, ItemHistorico, RespostaConsulta } from "./api";
import { ConsultaTela } from "./ConsultaTela";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const RESPOSTA: RespostaConsulta = {
  id: "c1",
  modo: "local",
  aviso: null,
  resposta: "Encontrei 1 demanda parada: protocolo 2026-0001.",
  escopos: [
    { escopo: "flow30", rotulo: "Flow30", acesso: true, registros: 1 },
    { escopo: "disk30", rotulo: "Disk30", acesso: false, registros: 0 },
  ],
  fontes: [{ rotulo: "Card: Esgoto na Rua A", href: "#/mesa/card/10000000-0000-4000-8000-000000000001", escopo: "flow30" }],
};
const ITEM: ItemHistorico = { id: "h1", pergunta: "demandas paradas", resposta: "Antiga.", modo: "local", escopos: ["tudo"], fontes: [], criado_em: "2026-12-10T10:00:00+00:00" };

type C = { [K in keyof ClienteConsulta]: ReturnType<typeof vi.fn> };
function cliente(p: Partial<Record<keyof ClienteConsulta, unknown>> = {}): C & ClienteConsulta {
  return {
    perguntar: vi.fn(async () => ok(RESPOSTA)),
    historico: vi.fn(async () => ok({ itens: [ITEM] })),
    apagarHistorico: vi.fn(async () => ok(null)),
    virarDemanda: vi.fn(async () => ok({ card_id: "20000000-0000-4000-8000-000000000002", href: "#/mesa/card/20000000-0000-4000-8000-000000000002" })),
    catalogo: vi.fn(async () => ok({ itens: [{ fonte: "datajud", rotulo: "DataJud", host: "h", estado: "pronto", falta: null, ultima_consulta: null }] })),
    cnpj: vi.fn(async () => ok({ fonte: "brasilapi", rotulo: "BrasilAPI", cache: false, consultado_em: "2026-12-10T10:00:00+00:00", dados: { cnpj: "11222333000181", razao_social: "EMPRESA TESTE LTDA", situacao: "ATIVA" } })),
    cep: vi.fn(async () => ok({ fonte: "brasilapi", rotulo: "BrasilAPI", dados: { cep: "20010000", logradouro: "Rua A" } })),
    pncp: vi.fn(async () => ok({ fonte: "pncp", rotulo: "PNCP", dados: { itens: [] } })),
    camara: vi.fn(async () => ok({ fonte: "camara", rotulo: "Câmara", dados: { itens: [{ id: 1, sigla: "PL", numero: "1", ano: "2026", ementa: "Ementa X", url: "https://www.camara.leg.br/p" }] } })),
    senado: vi.fn(async () => ok({ fonte: "senado", rotulo: "Senado", dados: { itens: [] } })),
    datajud: vi.fn(async () => ok({ fonte: "datajud", rotulo: "DataJud", estado: "ok", dados: { itens: [] } })),
    virarDemandaPublica: vi.fn(async () => ok({ card_id: "30000000-0000-4000-8000-000000000003", href: "#/mesa/card/x" })),
    ...p,
  } as never;
}

async function abrir(c: ClienteConsulta) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <ConsultaTela cliente={c} />
    </ProvedorAvisos>,
  );
  await esperar();
}
const campo = (rotulo: string) => [...document.querySelectorAll("label")].find((l) => l.textContent === rotulo)?.control as HTMLInputElement | HTMLTextAreaElement;

describe("Consulta30 · Perguntar ao Gabinete", () => {
  it("abas, histórico só do usuário, escopos e sugestões", async () => {
    await abrir(cliente());
    expect([...document.querySelectorAll("[role='tab']")].map((t) => t.textContent)).toEqual(["Perguntar ao Gabinete", "APIs Públicas"]);
    expect(document.body.textContent).toContain("demandas paradas");
    const escopos = [...document.querySelectorAll("[role='group'] button[aria-pressed]")].map((b) => b.textContent);
    expect(escopos).toEqual(["Tudo", "Flow30", "Disk30", "CRM30", "Agenda & Escala", "Redes & Radar", "Território"]);
    expect(document.querySelector("button[aria-pressed='true']")?.textContent).toBe("Tudo");
  });

  it("pergunta com escopos escolhidos e mostra resposta, selo Modo local, fontes com link e escopo sem acesso", async () => {
    const c = cliente();
    await abrir(c);
    await clicar(botao(document.body, "Flow30"));
    expect(botao(document.body, "Tudo")?.getAttribute("aria-pressed")).toBe("false");
    await digitar(campo("Pergunte ao Gabinete"), "demandas paradas de esgoto");
    await clicar(botao(document.body, "Perguntar"));
    expect(c.perguntar).toHaveBeenCalledWith({ pergunta: "demandas paradas de esgoto", escopos: ["flow30"] });
    const art = document.querySelector("article[aria-label='Resposta']") as HTMLElement;
    expect(art.textContent).toContain("Modo local");
    expect(art.textContent).toContain("Encontrei 1 demanda parada");
    expect(art.textContent).toContain("Sem acesso: Disk30");
    const link = art.querySelector("a") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("#/mesa/card/10000000-0000-4000-8000-000000000001");
    expect(c.historico).toHaveBeenCalledTimes(2); // recarrega o histórico depois de perguntar
  });

  it("modo BYOK e aviso quando a IA externa não respondeu", async () => {
    await abrir(cliente({ perguntar: vi.fn(async () => ok({ ...RESPOSTA, modo: "byok", aviso: "llm_indisponivel" })) }));
    await digitar(campo("Pergunte ao Gabinete"), "qualquer coisa");
    await clicar(botao(document.body, "Perguntar"));
    expect(document.querySelector("article")?.textContent).toContain("BYOK");
    expect(document.body.textContent).toContain("A IA configurada não respondeu");
  });

  it("falha da API aparece como erro e não deixa resposta velha", async () => {
    await abrir(cliente({ perguntar: vi.fn(async () => falha(503, "http_503")) }));
    await digitar(campo("Pergunte ao Gabinete"), "qualquer coisa");
    await clicar(botao(document.body, "Perguntar"));
    expect(document.querySelector("[role='alert']")).not.toBeNull();
    expect(document.querySelector("article")).toBeNull();
  });

  it("apaga do histórico e abre uma pergunta antiga sem chamar a API", async () => {
    const c = cliente();
    await abrir(c);
    await clicar(document.querySelector("aside button.cursor-pointer") as HTMLElement);
    expect(document.querySelector("article")?.textContent).toContain("Antiga.");
    expect(c.perguntar).not.toHaveBeenCalled();
    await clicar(botao(document.body, "Apagar do histórico: demandas paradas"));
    expect(c.apagarHistorico).toHaveBeenCalledWith("h1");
  });

  it("Virar demanda no Flow30 abre o diálogo de título/área e cria o card", async () => {
    const c = cliente();
    await abrir(c);
    await digitar(campo("Pergunte ao Gabinete"), "demandas paradas de esgoto");
    await clicar(botao(document.body, "Perguntar"));
    await clicar(botao(document.body, "Virar demanda no Flow30"));
    const dialogo = document.querySelector("dialog") as HTMLDialogElement;
    expect(dialogo.textContent).toContain("Título do card");
    await clicar(botao(dialogo, "Criar demanda"));
    expect(c.virarDemanda).toHaveBeenCalledWith("c1", { area: "legislativo", titulo: "Consulta30: demandas paradas de esgoto", prioridade: "media" });
  });

  it("recusa de criação (403) vira aviso e não fecha em silêncio", async () => {
    const c = cliente({ virarDemanda: vi.fn(async () => falha(403, "http_403")) });
    await abrir(c);
    await digitar(campo("Pergunte ao Gabinete"), "demandas paradas de esgoto");
    await clicar(botao(document.body, "Perguntar"));
    await clicar(botao(document.body, "Virar demanda no Flow30"));
    await clicar(botao(document.querySelector("dialog") as HTMLElement, "Criar demanda"));
    expect(document.body.textContent).toContain("Você não pode criar cards nesta área");
  });

  it("Encaminhar cria o card interno e abre o diálogo de encaminhamento com RLS dos dois lados", async () => {
    const c = cliente();
    await abrir(c);
    await digitar(campo("Pergunte ao Gabinete"), "demandas paradas de esgoto");
    await clicar(botao(document.body, "Perguntar"));
    await clicar(botao(document.body, "Encaminhar"));
    await clicar(botao(document.querySelector("dialog") as HTMLElement, "Criar e encaminhar"));
    expect(c.virarDemanda).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("Encaminhar");
    expect(document.querySelector("dialog")).not.toBeNull();
  });

  it("Copiar resumo manda título, resposta e fontes para a área de transferência", async () => {
    const escrever = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: escrever }, configurable: true });
    await abrir(cliente());
    await digitar(campo("Pergunte ao Gabinete"), "demandas paradas de esgoto");
    await clicar(botao(document.body, "Perguntar"));
    await clicar(botao(document.body, "Copiar resumo"));
    expect(escrever).toHaveBeenCalledTimes(1);
    const texto = (escrever.mock.calls[0] as unknown as [string])[0];
    expect(texto).toContain("Consulta30 — demandas paradas de esgoto");
    expect(texto).toContain("#/mesa/card/10000000");
  });
});

describe("Consulta30 · APIs Públicas", () => {
  async function abrirApis(c: ClienteConsulta) {
    await abrir(c);
    await clicar([...document.querySelectorAll("[role='tab']")][1]);
  }

  it("seis cartões de fonte, consulta CNPJ e mostra o resultado com selo de origem", async () => {
    const c = cliente();
    await abrirApis(c);
    const titulos = [...document.querySelectorAll("ul[aria-label='Fontes públicas'] > li > h3")].map((h) => h.textContent);
    expect(titulos).toEqual(["CNPJ (BrasilAPI)", "CEP (BrasilAPI)", "Contratações (PNCP)", "Proposições (Câmara dos Deputados)", "Matérias (Senado Federal)", "Processo (DataJud / TJRJ)"]);
    const li = document.querySelector("ul[aria-label='Fontes públicas'] > li") as HTMLElement;
    await digitar(li.querySelector("input"), "11.222.333/0001-81");
    await clicar(botao(li, "Consultar"));
    expect(c.cnpj).toHaveBeenCalledWith("11222333000181");
    expect(li.textContent).toContain("EMPRESA TESTE LTDA");
    expect(li.textContent).toContain("Agora");
  });

  it("erro da fonte vira mensagem em português e Virar demanda manda resumo e link oficial", async () => {
    const c = cliente({ cnpj: vi.fn(async () => falha(422, "cnpj_invalido")) });
    await abrirApis(c);
    const li = document.querySelector("ul[aria-label='Fontes públicas'] > li") as HTMLElement;
    await digitar(li.querySelector("input"), "123");
    await clicar(botao(li, "Consultar"));
    expect(li.textContent).toContain("CNPJ inválido");

    const lis = document.querySelectorAll("ul[aria-label='Fontes públicas'] > li");
    const camara = lis[3] as HTMLElement;
    await digitar(camara.querySelector("input"), "saneamento");
    await clicar(botao(camara, "Consultar"));
    expect(camara.querySelector("a[href='https://www.camara.leg.br/p']")?.getAttribute("rel")).toBe("noopener noreferrer");
    await clicar(botao(camara, "Virar demanda no Flow30"));
    await clicar(botao(document.querySelector("dialog") as HTMLElement, "Criar demanda"));
    expect(c.virarDemandaPublica).toHaveBeenCalledWith({ fonte: "camara", titulo: "PL · 1/2026", resumo: "Ementa X", url: "https://www.camara.leg.br/p", area: "legislativo", prioridade: "media" });
  });

  it("DataJud sem chave explica o que falta, sem campo de busca", async () => {
    await abrirApis(cliente({ catalogo: vi.fn(async () => ok({ itens: [{ fonte: "datajud", rotulo: "DataJud", host: "h", estado: "nao_configurado", falta: "GABINETE_DATAJUD_API_KEY", ultima_consulta: null }] })) }));
    const datajud = document.querySelectorAll("ul[aria-label='Fontes públicas'] > li")[5] as HTMLElement;
    expect(datajud.textContent).toContain("GABINETE_DATAJUD_API_KEY");
    expect(datajud.querySelector("input")).toBeNull();
  });
});
