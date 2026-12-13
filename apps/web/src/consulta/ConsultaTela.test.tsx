// @vitest-environment happy-dom
// PR #65: Consulta30 conversacional (projetos, conversas agrupadas, multi-turno, anexos sem blob:, ações da resposta, barra
// da Central) e as fontes públicas no diálogo (a aba "APIs Públicas" saiu).
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import type { ClienteConsulta, ConversaCompleta, ConversaResumo, Projeto, RespostaMensagem } from "./api";
import { ConsultaTela } from "./ConsultaTela";
import { agruparConversas, blocosDaResposta, faixaDe, guardarPerguntaDaCentral } from "./conversas-util";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  guardarPerguntaDaCentral("");
});

const AGORA = new Date().toISOString();
const CONVERSA: ConversaResumo = { id: "cv1", titulo: "Demandas paradas", projeto_id: "pr1", fixada: false, atualizado_em: AGORA };
const FIXADA: ConversaResumo = { id: "cv2", titulo: "Pauta fixa do mandato com um título muito longo para truncar", projeto_id: null, fixada: true, atualizado_em: "2026-01-01T10:00:00+00:00" };
const PROJETO: Projeto = { id: "pr1", nome: "Saneamento", cor_token: "sucesso", total_conversas: 1 };
const COMPLETA: ConversaCompleta = {
  ...CONVERSA,
  mensagens: [
    { id: "m1", papel: "usuario", conteudo: "quais demandas?", anexos: [] },
    { id: "m2", papel: "assistente", conteudo: "Antiga resposta.", modo: "local", fontes: [], escopos: [] },
  ],
};
const RESPOSTA: RespostaMensagem = {
  titulo: "Demandas de esgoto",
  aviso: null,
  mensagem_usuario: { id: "u1", papel: "usuario", conteudo: "demandas paradas de esgoto", anexos: [] },
  mensagem: {
    id: "a1",
    papel: "assistente",
    conteudo: "Encontrei 1 demanda parada: protocolo 2026-0001.",
    modo: "local",
    fontes: [{ rotulo: "Card: Esgoto na Rua A", href: "#/mesa/card/10000000-0000-4000-8000-000000000001", escopo: "flow30" }],
    escopos: [
      { escopo: "flow30", rotulo: "Flow30", acesso: true, registros: 1 },
      { escopo: "disk30", rotulo: "Disk30", acesso: false, registros: 0 },
    ],
  },
};

type C = { [K in keyof ClienteConsulta]: ReturnType<typeof vi.fn> };
function cliente(p: Partial<Record<keyof ClienteConsulta, unknown>> = {}): C & ClienteConsulta {
  return {
    projetos: vi.fn(async () => ok({ itens: [PROJETO] })),
    criarProjeto: vi.fn(async () => ok({ id: "pr2", nome: "Novo", cor_token: "primaria" })),
    editarProjeto: vi.fn(async () => ok(PROJETO)),
    apagarProjeto: vi.fn(async () => ok({ conversas_soltas: 1 })),
    conversas: vi.fn(async () => ok({ itens: [CONVERSA, FIXADA] })),
    criarConversa: vi.fn(async () => ok({ id: "novo", titulo: "Nova conversa", projeto_id: null, fixada: false, atualizado_em: AGORA })),
    conversa: vi.fn(async () => ok(COMPLETA)),
    editarConversa: vi.fn(async () => ok(CONVERSA)),
    apagarConversa: vi.fn(async () => ok(null)),
    enviarMensagem: vi.fn(async () => ok(RESPOSTA)),
    virarDemandaDaMensagem: vi.fn(async () => ok({ card_id: "20000000-0000-4000-8000-000000000002", href: "#/mesa/card/20000000-0000-4000-8000-000000000002" })),
    anexar: vi.fn(async () => ok({ id: "an1", nome: "foto.png", mime_type: "image/png", tamanho_bytes: 10, mensagem_id: null })),
    removerAnexo: vi.fn(async () => ok(null)),
    perguntar: vi.fn(),
    historico: vi.fn(),
    apagarHistorico: vi.fn(),
    virarDemanda: vi.fn(),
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
const compositor = () => document.querySelector("form[aria-label='Enviar mensagem'] textarea") as HTMLTextAreaElement;
async function teclar(el: Element, key: string, shiftKey = false) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
  });
  await esperar();
}
async function perguntar(texto = "demandas paradas de esgoto") {
  await digitar(compositor(), texto);
  await teclar(compositor(), "Enter");
}

describe("Consulta30 · conversas e projetos", () => {
  it("sem aba de APIs Públicas; estado vazio com 4 cartões; coluna esquerda com projetos e conversas por faixa", async () => {
    await abrir(cliente());
    expect(document.querySelectorAll("[role='tab']")).toHaveLength(0);
    expect(document.body.textContent).toContain("Como posso ajudar?");
    expect(document.querySelectorAll("ul[aria-label='Sugestões'] > li")).toHaveLength(4);
    const nav = document.querySelector("nav[aria-label='Conversas da Consulta30']") as HTMLElement;
    expect(nav.textContent).toContain("Saneamento");
    expect([...nav.querySelectorAll("section[aria-label]")].map((x) => x.getAttribute("aria-label"))).toEqual(["Projetos", "Fixadas", "Hoje"]);
    expect(botao(nav, "Nova conversa")).toBeDefined();
    // nenhum title="" nativo: a dica é o Tooltip
    expect(document.querySelectorAll("[title]")).toHaveLength(0);
  });

  it("agrupa por Fixadas, Hoje, Últimos 7 dias e Anteriores", () => {
    const agora = new Date(2026, 11, 13, 12, 0, 0);
    const mk = (id: string, atualizado_em: string, fixada = false): ConversaResumo => ({ id, titulo: id, projeto_id: null, fixada, atualizado_em });
    const grupos = agruparConversas([mk("a", new Date(2026, 11, 13, 8).toISOString()), mk("b", new Date(2026, 11, 9).toISOString()), mk("c", new Date(2026, 10, 1).toISOString()), mk("d", "2020-01-01T00:00:00Z", true)], agora);
    expect(grupos.map((g) => [g.faixa, g.itens.map((i) => i.id)])).toEqual([["Fixadas", ["d"]], ["Hoje", ["a"]], ["Últimos 7 dias", ["b"]], ["Anteriores", ["c"]]]);
    expect(faixaDe({ fixada: false, atualizado_em: "lixo" }, agora)).toBe("Anteriores");
  });

  it("Enter envia, Shift+Enter só quebra a linha; resposta com selo Modo local, fonte clicável e escopo sem acesso", async () => {
    const c = cliente();
    await abrir(c);
    await digitar(compositor(), "demandas paradas de esgoto");
    await teclar(compositor(), "Enter", true);
    expect(c.enviarMensagem).not.toHaveBeenCalled();
    await teclar(compositor(), "Enter");
    expect(c.criarConversa).toHaveBeenCalledTimes(1);
    expect(c.enviarMensagem).toHaveBeenCalledWith("novo", { conteudo: "demandas paradas de esgoto", escopos: ["tudo"], anexo_ids: [] });
    const art = document.querySelector("article[aria-label='Resposta do Base30']") as HTMLElement;
    expect(art.textContent).toContain("Modo local");
    expect(art.textContent).toContain("Encontrei 1 demanda parada");
    expect(art.textContent).toContain("Sem acesso: Disk30");
    expect(art.querySelector("a")?.getAttribute("href")).toBe("#/mesa/card/10000000-0000-4000-8000-000000000001");
    expect(compositor().value).toBe("");
  });

  it("multi-turno: a segunda pergunta reaproveita a conversa e o escopo escolhido vai no pedido", async () => {
    const c = cliente();
    await abrir(c);
    await perguntar();
    await digitar(document.querySelector("form[aria-label='Enviar mensagem'] select"), "flow30");
    await perguntar("e as de saneamento?");
    expect(c.criarConversa).toHaveBeenCalledTimes(1);
    expect(c.enviarMensagem).toHaveBeenLastCalledWith("novo", { conteudo: "e as de saneamento?", escopos: ["flow30"], anexo_ids: [] });
    expect(document.querySelectorAll("article[aria-label='Resposta do Base30']")).toHaveLength(2);
  });

  it("selo BYOK e aviso quando a IA externa não respondeu; falha da API vira aviso e tira a mensagem provisória", async () => {
    await abrir(cliente({ enviarMensagem: vi.fn(async () => ok({ ...RESPOSTA, aviso: "llm_indisponivel", mensagem: { ...RESPOSTA.mensagem, modo: "byok" } })) }));
    await perguntar();
    expect(document.querySelector("article")?.textContent).toContain("BYOK");
    expect(document.body.textContent).toContain("A IA configurada não respondeu");
    tela?.desmontar();
    document.body.innerHTML = "";
    await abrir(cliente({ enviarMensagem: vi.fn(async () => falha(503, "http_503")) }));
    await perguntar();
    expect(document.querySelector("article")).toBeNull();
    expect(document.body.textContent).toContain("Não foi possível concluir");
  });

  it("abre uma conversa antiga sem chamar a IA e mostra o fio", async () => {
    const c = cliente();
    await abrir(c);
    await clicar(document.querySelector("nav button[aria-current], nav ul button.cursor-pointer.flex-1") ? ([...document.querySelectorAll("nav section[aria-label='Hoje'] button")][0] ?? null) : null);
    expect(c.conversa).toHaveBeenCalledWith("cv1");
    expect(document.querySelector("article")?.textContent).toContain("Antiga resposta.");
    expect(c.enviarMensagem).not.toHaveBeenCalled();
  });

  it("fixa, renomeia, move e apaga pela coluna esquerda (diálogos com título e botão de verbo)", async () => {
    const c = cliente();
    await abrir(c);
    const hoje = () => document.querySelector("section[aria-label='Hoje']") as HTMLElement;
    await clicar(botao(hoje(), "Fixar"));
    expect(c.editarConversa).toHaveBeenCalledWith("cv1", { fixada: true });

    await clicar(botao(hoje(), "Renomear"));
    const d1 = document.querySelector("dialog[open]") as HTMLElement;
    await digitar(d1.querySelector("input"), "Esgoto 2027");
    await clicar(botao(d1, "Salvar título"));
    expect(c.editarConversa).toHaveBeenCalledWith("cv1", { titulo: "Esgoto 2027" });

    await clicar(botao(hoje(), "Mover para projeto"));
    const d2 = document.querySelector("dialog[open]") as HTMLElement;
    await digitar(d2.querySelector("select"), "");
    await clicar(botao(d2, "Mover"));
    expect(c.editarConversa).toHaveBeenCalledWith("cv1", { projeto_id: null });

    await clicar(botao(hoje(), "Apagar"));
    const d3 = document.querySelector("dialog[open]") as HTMLElement;
    expect(d3.textContent).toContain("Isso não pode ser desfeito");
    await clicar(botao(d3, "Apagar conversa"));
    expect(c.apagarConversa).toHaveBeenCalledWith("cv1");
  });

  it("cria um projeto com cor por token e filtra as conversas pelo projeto", async () => {
    const c = cliente();
    await abrir(c);
    await clicar(botao(document.body, "Novo projeto"));
    const d = document.querySelector("dialog[open]") as HTMLElement;
    await digitar(d.querySelector("input"), "Obras");
    await clicar(botao(d, "Verde"));
    await clicar(botao(d, "Criar projeto"));
    expect(c.criarProjeto).toHaveBeenCalledWith({ nome: "Obras", cor_token: "sucesso" });
    await clicar(document.querySelector("section[aria-label='Projetos'] button[aria-pressed]"));
    expect(c.conversas).toHaveBeenCalled();
    expect(document.querySelector("section[aria-label='Fixadas']")).toBeNull();
  });

  it("anexo: chip removível, imagem por URL da mesma origem, nunca blob:", async () => {
    const c = cliente();
    await abrir(c);
    const entrada = document.querySelector("input[type='file']") as HTMLInputElement;
    const arquivo = new File([new Uint8Array([1, 2, 3])], "foto.png", { type: "image/png" });
    Object.defineProperty(entrada, "files", { value: [arquivo], configurable: true });
    await act(async () => {
      entrada.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await esperar();
    expect(c.criarConversa).toHaveBeenCalledTimes(1);
    expect(c.anexar).toHaveBeenCalledWith("novo", arquivo);
    const chips = document.querySelector("[aria-label='Anexos desta mensagem']") as HTMLElement;
    expect(chips.textContent).toContain("foto.png");
    expect(chips.querySelector("img")?.getAttribute("src")).toBe("/consulta/conversas/anexos/an1");
    expect(document.documentElement.innerHTML).not.toContain("blob:");
    await perguntar("analise a foto");
    expect(c.enviarMensagem).toHaveBeenCalledWith("novo", { conteudo: "analise a foto", escopos: ["tudo"], anexo_ids: ["an1"] });
    expect(document.querySelector("[aria-label='Anexos desta mensagem']")).toBeNull();
  });

  it("remover o chip apaga o anexo ainda não enviado", async () => {
    const c = cliente();
    await abrir(c);
    const entrada = document.querySelector("input[type='file']") as HTMLInputElement;
    Object.defineProperty(entrada, "files", { value: [new File([new Uint8Array([1])], "nota.txt", { type: "text/plain" })], configurable: true });
    await act(async () => {
      entrada.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await esperar();
    await clicar(botao(document.body, "Remover o anexo foto.png"));
    expect(c.removerAnexo).toHaveBeenCalledWith("an1");
    expect(document.querySelector("[aria-label='Anexos desta mensagem']")).toBeNull();
  });

  it("pergunta que veio da Central abre conversa nova e envia uma única vez", async () => {
    guardarPerguntaDaCentral("quais demandas estão paradas?");
    const c = cliente();
    await abrir(c);
    expect(c.enviarMensagem).toHaveBeenCalledTimes(1);
    expect(c.enviarMensagem).toHaveBeenCalledWith("novo", { conteudo: "quais demandas estão paradas?", escopos: ["tudo"], anexo_ids: [] });
  });

  it("Virar demanda no Flow30 usa a mensagem e o diálogo de título/área", async () => {
    const c = cliente();
    await abrir(c);
    await perguntar();
    await clicar(botao(document.body, "Virar demanda no Flow30"));
    const dialogo = document.querySelector("dialog[open]") as HTMLDialogElement;
    expect(dialogo.textContent).toContain("Título do card");
    await clicar(botao(dialogo, "Criar demanda"));
    expect(c.virarDemandaDaMensagem).toHaveBeenCalledWith("novo", "a1", { area: "legislativo", titulo: "Consulta30: demandas paradas de esgoto", prioridade: "media" });
  });

  it("recusa de criação (403) vira aviso", async () => {
    const c = cliente({ virarDemandaDaMensagem: vi.fn(async () => falha(403, "http_403")) });
    await abrir(c);
    await perguntar();
    await clicar(botao(document.body, "Virar demanda no Flow30"));
    await clicar(botao(document.querySelector("dialog[open]") as HTMLElement, "Criar demanda"));
    expect(document.body.textContent).toContain("Você não pode criar cards nesta área");
  });

  it("Encaminhar cria o card interno e abre o diálogo de encaminhamento", async () => {
    const c = cliente();
    await abrir(c);
    await perguntar();
    await clicar(botao(document.body, "Encaminhar"));
    await clicar(botao(document.querySelector("dialog[open]") as HTMLElement, "Criar e encaminhar"));
    expect(c.virarDemandaDaMensagem).toHaveBeenCalledTimes(1);
    expect(document.querySelector("dialog[open]")).not.toBeNull();
  });

  it("Copiar manda título, resposta e fontes para a área de transferência", async () => {
    const escrever = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: escrever }, configurable: true });
    await abrir(cliente());
    await perguntar();
    await clicar(botao(document.body, "Copiar"));
    const texto = (escrever.mock.calls[0] as unknown as [string])[0];
    expect(texto).toContain("Consulta30 — demandas paradas de esgoto");
    expect(texto).toContain("#/mesa/card/10000000");
  });

  it("layout full-bleed: duas colunas independentes, sem max-w externo nem overflow-x, compositor no fluxo (não sticky)", async () => {
    await abrir(cliente());
    const raiz = document.querySelector("[data-consulta-cheia]") as HTMLElement;
    expect(raiz.className).toContain("overflow-hidden");
    expect(raiz.className).not.toMatch(/max-w|mx-auto/);
    const lateral = document.querySelector("aside[aria-label='Lista de conversas']") as HTMLElement;
    expect(lateral.className).toContain("w-72");
    expect(lateral.className).toContain("border-r");
    const meio = lateral.querySelector("[data-lateral-meio]") as HTMLElement;
    expect(meio.className).toContain("overflow-y-auto");
    expect(meio.className).toContain("overflow-x-hidden");
    expect(lateral.querySelector("[data-lateral-topo]")?.className).toContain("shrink-0");
    expect(lateral.querySelector("[data-lateral-pe]")?.textContent).toContain("Fontes públicas");
    const msgs = document.querySelector("[data-consulta-mensagens]") as HTMLElement;
    expect(msgs.className).toContain("overflow-y-auto");
    expect(msgs.querySelector(".max-w-3xl")).not.toBeNull();
    const comp = document.querySelector("[data-consulta-compositor]") as HTMLElement;
    expect(comp.className).toContain("shrink-0");
    expect(comp.querySelector("form")?.className).not.toContain("sticky");
    expect(document.querySelector("section[aria-label='Conversa'] > header")?.className).toContain("shrink-0");
    // truncate em todos os títulos da lista
    expect(lateral.querySelectorAll("li span.truncate").length).toBeGreaterThan(0);
  });

  it("título do cabeçalho renomeia no próprio lugar e mostra o projeto", async () => {
    const c = cliente();
    await abrir(c);
    await clicar([...document.querySelectorAll("section[aria-label='Hoje'] button")][0]!);
    const header = document.querySelector("section[aria-label='Conversa'] > header") as HTMLElement;
    expect(header.textContent).toContain("Saneamento");
    await clicar(botao(header, "Renomear a conversa: Demandas paradas"));
    await digitar(header.querySelector("input"), "Esgoto 2027");
    await act(async () => {
      header.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await esperar();
    expect(c.editarConversa).toHaveBeenCalledWith("cv1", { titulo: "Esgoto 2027" });
  });

  it("resposta em Modo Local separa por módulo com micro-cabeçalho e lista", async () => {
    expect(blocosDaResposta("Flow30: 3 card(s) em aberto.\n- Esgoto na Rua A\n- Poda\n\nDisk30: 1 protocolo.\n\nSem acesso a: CRM30 (respeita o acesso).")).toEqual([
      { titulo: "Flow30", paragrafos: ["3 card(s) em aberto."], itens: ["Esgoto na Rua A", "Poda"] },
      { titulo: "Disk30", paragrafos: ["1 protocolo."], itens: [] },
      { titulo: "Sem acesso a", paragrafos: ["CRM30 (respeita o acesso)."], itens: [] },
    ]);
    await abrir(cliente({ enviarMensagem: vi.fn(async () => ok({ ...RESPOSTA, mensagem: { ...RESPOSTA.mensagem, conteudo: "Flow30: 2 cards.\n- A\n- B" } })) }));
    await perguntar();
    const bloco = document.querySelector("[data-bloco-resposta]") as HTMLElement;
    expect(bloco.querySelector("h4")?.textContent).toBe("Flow30");
    expect(bloco.querySelectorAll("ul li")).toHaveLength(2);
  });

  it("no celular a lista abre numa gaveta", async () => {
    await abrir(cliente());
    await clicar(botao(document.body, "Abrir a lista de conversas"));
    const gaveta = document.querySelector("dialog[open]") as HTMLElement;
    expect(gaveta.querySelector("nav[aria-label='Conversas da Consulta30']")).not.toBeNull();
    expect(botao(gaveta, "Fontes públicas")).toBeDefined();
  });

  it("recolhe e reabre a coluna esquerda", async () => {
    await abrir(cliente());
    await clicar(botao(document.body, "Recolher conversas"));
    expect(document.querySelector("nav[aria-label='Conversas da Consulta30']")).toBeNull();
    await clicar(botao(document.body, "Mostrar conversas"));
    expect(document.querySelector("nav[aria-label='Conversas da Consulta30']")).not.toBeNull();
  });
});

describe("Consulta30 · Fontes públicas (diálogo)", () => {
  async function abrirApis(c: ClienteConsulta) {
    await abrir(c);
    await clicar(botao(document.body, "Fontes públicas"));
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
    await clicar(botao(document.querySelector("dialog[open]") as HTMLElement, "Criar demanda"));
    expect(c.virarDemandaPublica).toHaveBeenCalledWith({ fonte: "camara", titulo: "PL · 1/2026", resumo: "Ementa X", url: "https://www.camara.leg.br/p", area: "legislativo", prioridade: "media" });
  });

  it("DataJud sem chave explica o que falta, sem campo de busca", async () => {
    await abrirApis(cliente({ catalogo: vi.fn(async () => ok({ itens: [{ fonte: "datajud", rotulo: "DataJud", host: "h", estado: "nao_configurado", falta: "GABINETE_DATAJUD_API_KEY", ultima_consulta: null }] })) }));
    const datajud = document.querySelectorAll("ul[aria-label='Fontes públicas'] > li")[5] as HTMLElement;
    expect(datajud.textContent).toContain("GABINETE_DATAJUD_API_KEY");
    expect(datajud.querySelector("input")).toBeNull();
  });
});
