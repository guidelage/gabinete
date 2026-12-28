// @vitest-environment happy-dom
// PR #65: Consulta30 conversacional (projetos, conversas agrupadas, multi-turno, anexos sem blob:, ações da resposta, barra
// da Central) e as fontes públicas no diálogo (a aba "APIs Públicas" saiu).
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import type { ClienteDrive } from "../drive/api-drive";
import type { Area } from "../mesa/api";
import { area, botao, clicar, digitar, esperar, falha, montar, ok, opcoesDe } from "../mesa/teste-apoio";
import { criarClienteConsulta, type ClienteConsulta, type ConversaCompleta, type ConversaResumo, type PreviaDaDemanda, type Projeto, type RespostaMensagem } from "./api";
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

const escrita = (codigo: string, pode_escrever = true) => area({ id: `a-${codigo}`, codigo, nome: codigo, pode_escrever });
const AREAS = ["legislativo", "fiscalizacao", "comunicacao", "atendimento", "articulacao", "administrativo", "chefia"].map((c) => escrita(c));
const COLEGA = { id: "d0000000-0000-4000-8000-000000000001", nome: "Colega Sintética", handle: "colega", avatar_url: null, nivel: "assessor", titulo_cargo: null };

const previa = (p: Partial<PreviaDaDemanda> = {}): PreviaDaDemanda => ({ omitidos: [], pergunta_omitida: false, sem_resposta: false, ...p });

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
    editarMensagem: vi.fn(),
    virarDemandaDaMensagem: vi.fn(async () => ok({ card_id: "20000000-0000-4000-8000-000000000002", href: "#/mesa/card/20000000-0000-4000-8000-000000000002" })),
    virarDemandaDaConversa: vi.fn(async () => ok({ card_id: "40000000-0000-4000-8000-000000000004", href: "#/mesa/card/40000000-0000-4000-8000-000000000004" })),
    anexar: vi.fn(async () => ok({ id: "an1", nome: "foto.png", mime_type: "image/png", tamanho_bytes: 10, mensagem_id: null })),
    removerAnexo: vi.fn(async () => ok(null)),
    previaDaDemanda: vi.fn(async () => ok(previa())),
    destinatariosDoCard: vi.fn(async () => ok({ itens: [COLEGA] })),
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

async function abrir(c: ClienteConsulta, extra: { areas?: readonly Area[] | null; clienteDrive?: ClienteDrive } = {}) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <ConsultaTela cliente={c} areas={AREAS} {...extra} />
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
    // nenhuma aba: nem "APIs Públicas" nem os antigos 3 botões de modo; o compositor tem só o botão "Fontes"
    expect(document.querySelectorAll("[role='tab']")).toHaveLength(0);
    expect(document.querySelector("[data-botao-fontes]")).not.toBeNull();
    expect(document.querySelector("form[aria-label='Enviar mensagem'] select")).toBeNull();
    expect(document.body.textContent).not.toContain("BYOK");
    expect(document.body.textContent).toContain("Como posso ajudar?");
    expect(document.querySelectorAll("ul[aria-label='Sugestões'] > li")).toHaveLength(4);
    const nav = document.querySelector("nav[aria-label='Conversas da Consulta30']") as HTMLElement;
    expect(nav.textContent).toContain("Saneamento");
    expect([...nav.querySelectorAll("section[aria-label]")].map((x) => x.getAttribute("aria-label"))).toEqual(["Projetos", "Fixadas", "Hoje"]);
    expect(botao(nav, "Nova conversa")).toBeDefined();
    // nenhum title="" nativo: a dica é o Dica
    expect(document.querySelectorAll("[title]")).toHaveLength(0);
  });

  it("agrupa por Fixadas, Hoje, Últimos 7 dias e Anteriores", () => {
    // instantes com fuso explícito: o resultado não depende do fuso da máquina que roda o teste
    const agora = new Date("2026-12-13T12:00:00-03:00");
    const mk = (id: string, atualizado_em: string, fixada = false): ConversaResumo => ({ id, titulo: id, projeto_id: null, fixada, atualizado_em });
    const grupos = agruparConversas([mk("a", "2026-12-13T08:00:00-03:00"), mk("b", "2026-12-09T12:00:00-03:00"), mk("c", "2026-11-01T12:00:00-03:00"), mk("d", "2020-01-01T00:00:00Z", true)], agora);
    expect(grupos.map((g) => [g.faixa, g.itens.map((i) => i.id)])).toEqual([["Fixadas", ["d"]], ["Hoje", ["a"]], ["Últimos 7 dias", ["b"]], ["Anteriores", ["c"]]]);
    expect(faixaDe({ fixada: false, atualizado_em: "lixo" }, agora)).toBe("Anteriores");
  });

  it("Enter envia, Shift+Enter só quebra a linha; resposta limpa, origem na dica do ícone e fontes recolhidas", async () => {
    const c = cliente();
    await abrir(c);
    await digitar(compositor(), "demandas paradas de esgoto");
    await teclar(compositor(), "Enter", true);
    expect(c.enviarMensagem).not.toHaveBeenCalled();
    await teclar(compositor(), "Enter");
    expect(c.criarConversa).toHaveBeenCalledTimes(1);
    expect(c.enviarMensagem).toHaveBeenCalledWith("novo", { conteudo: "demandas paradas de esgoto", escopos: ["tudo"], anexo_ids: [], modo_pesquisa: "gabinete", usar_gabinete: true });
    const art = document.querySelector("article[aria-label='Resposta do Base30']") as HTMLElement;
    expect(art.textContent).toContain("Encontrei 1 demanda parada");
    // pediu só o gabinete: nenhum selo pesado (nem "Modo local", nem "BYOK", nem "Sem acesso"); a origem vai na dica
    expect(art.querySelector("[data-caiu-modo-local]")).toBeNull();
    expect(art.textContent).not.toContain("Modo local");
    expect(art.textContent).not.toContain("Sem acesso");
    const origem = document.querySelector("[data-origem]") as HTMLElement;
    expect(origem.getAttribute("data-origem")).toBe("local");
    expect(origem.getAttribute("aria-label")).toBe("Origem da resposta: Modo local (sem IA externa) · sem acesso a Disk30");
    // fontes recolhidas por padrão: só a pílula com o total; o cartão aparece ao abrir
    const pilula = art.querySelector("[data-pilula-fontes='gabinete']") as HTMLElement;
    expect(pilula.textContent).toBe("Fontes do gabinete (1)");
    expect(pilula.getAttribute("aria-expanded")).toBe("false");
    expect(art.querySelector("a")).toBeNull();
    expect(art.querySelector("[data-pilula-fontes='web']")).toBeNull();
    await clicar(pilula);
    expect(pilula.getAttribute("aria-expanded")).toBe("true");
    expect(art.querySelector("a")?.getAttribute("href")).toBe("#/mesa/card/10000000-0000-4000-8000-000000000001");
    expect(compositor().value).toBe("");
  });

  it("multi-turno: a segunda pergunta reaproveita a conversa e o escopo escolhido vai no pedido", async () => {
    let turno = 0; // o servidor nunca repete id de mensagem
    const c = cliente({
      enviarMensagem: vi.fn(async () => {
        turno += 1;
        return ok({ ...RESPOSTA, mensagem_usuario: { ...RESPOSTA.mensagem_usuario, id: `u${turno}` }, mensagem: { ...RESPOSTA.mensagem, id: `a${turno}` } });
      }),
    });
    await abrir(c);
    await perguntar();
    await clicar(document.querySelector("[data-botao-fontes]"));
    await clicar(document.querySelector("[data-escopo='flow30']"));
    await teclar(document.body, "Escape");
    await perguntar("e as de saneamento?");
    expect(c.criarConversa).toHaveBeenCalledTimes(1);
    expect(c.enviarMensagem).toHaveBeenLastCalledWith("novo", { conteudo: "e as de saneamento?", escopos: ["flow30"], anexo_ids: [], modo_pesquisa: "gabinete", usar_gabinete: true });
    expect(document.querySelectorAll("article[aria-label='Resposta do Base30']")).toHaveLength(2);
  });

  it("resposta da IA sem jargão; aviso discreto quando a IA não respondeu; falha da API tira a mensagem provisória", async () => {
    await abrir(cliente({ enviarMensagem: vi.fn(async () => ok({ ...RESPOSTA, mensagem: { ...RESPOSTA.mensagem, modo: "byok" } })) }));
    await perguntar();
    expect(document.querySelector("[data-origem]")?.getAttribute("aria-label")).toContain("IA conectada");
    expect(document.body.textContent).not.toContain("BYOK");
    tela?.desmontar();
    document.body.innerHTML = "";
    await abrir(cliente({ enviarMensagem: vi.fn(async () => ok({ ...RESPOSTA, aviso: "llm_indisponivel" })) }));
    await perguntar();
    expect(document.querySelector("[data-aviso-modo='llm_indisponivel']")?.closest("[role='note']")).not.toBeNull();
    expect(document.body.textContent).toContain("A IA não respondeu agora");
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
    await digitar(d2.querySelector("[data-seletor]"), "");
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
    expect(c.enviarMensagem).toHaveBeenCalledWith("novo", { conteudo: "analise a foto", escopos: ["tudo"], anexo_ids: ["an1"], modo_pesquisa: "gabinete", usar_gabinete: true });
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
    expect(c.enviarMensagem).toHaveBeenCalledWith("novo", { conteudo: "quais demandas estão paradas?", escopos: ["tudo"], anexo_ids: [], modo_pesquisa: "gabinete", usar_gabinete: true });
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

  it("Copiar manda título, resposta e fontes para a área de transferência", async () => {
    const escrever = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: escrever }, configurable: true });
    await abrir(cliente());
    await perguntar();
    await clicar(botao(document.body, "Copiar resposta"));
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

  it("PNCP sem correspondência mostra o recorte lido e não diz que a contratação não existe", async () => {
    const dados = {
      itens: [],
      analisados: 50,
      correspondencias: 0,
      total_no_periodo: 1234,
      recorte: { modalidade: 6, modalidade_nome: "Pregão eletrônico", uf: "RJ", de: "2026-11-27", ate: "2026-12-27", pagina: 1 },
    };
    await abrirApis(cliente({ pncp: vi.fn(async () => ok({ fonte: "pncp", rotulo: "PNCP", dados })) }));
    const li = document.querySelectorAll("ul[aria-label='Fontes públicas'] > li")[2] as HTMLElement;
    expect(li.textContent).toContain("Só pregão eletrônico do RJ");
    await digitar(li.querySelector("input"), "ambulância");
    await clicar(botao(li, "Consultar"));
    expect(li.textContent).toContain("pregão eletrônico (RJ), publicações de 27/11/2026 a 27/12/2026");
    expect(li.querySelector("[role='status']")?.textContent).toContain("Isso não quer dizer que não existam contratações");
    expect(li.textContent).not.toContain("A fonte não devolveu registros");
  });

  it("DataJud sem chave explica o que falta, sem campo de busca", async () => {
    await abrirApis(cliente({ catalogo: vi.fn(async () => ok({ itens: [{ fonte: "datajud", rotulo: "DataJud", host: "h", estado: "nao_configurado", falta: "GABINETE_DATAJUD_API_KEY", ultima_consulta: null }] })) }));
    const datajud = document.querySelectorAll("ul[aria-label='Fontes públicas'] > li")[5] as HTMLElement;
    expect(datajud.textContent).toContain("GABINETE_DATAJUD_API_KEY");
    expect(datajud.querySelector("input")).toBeNull();
  });
});

describe("Consulta30 · popover Fontes, ações da conversa, espera e edição (PR #68)", () => {
  const caixa = (chave: string) => document.querySelector(`[data-fonte='${chave}']`) as HTMLInputElement;
  const abrirFontes = () => clicar(document.querySelector("[data-botao-fontes]"));
  const resposta = (extra: Partial<RespostaMensagem["mensagem"]> = {}, aviso: string | null = null): RespostaMensagem => ({
    ...RESPOSTA,
    aviso,
    mensagem: { ...RESPOSTA.mensagem, ...extra },
  });

  it("Fontes começa só com a base do gabinete; caixas viram o modo do servidor sem expor nomes técnicos", async () => {
    const c = cliente();
    await abrir(c);
    const fontes = document.querySelector("[data-botao-fontes]") as HTMLElement;
    expect(fontes.getAttribute("aria-label")).toBe("Fontes (1 ativas)");
    expect(fontes.getAttribute("aria-expanded")).toBe("false");
    await abrirFontes();
    expect(fontes.getAttribute("aria-expanded")).toBe("true");
    const grupo = document.querySelector("[role='group'][aria-label='Fontes da pesquisa']") as HTMLElement;
    expect(grupo.querySelectorAll("input[type='checkbox']")).toHaveLength(3);
    expect(grupo.textContent).toContain("Base do gabinete");
    expect(grupo.textContent).toContain("Conhecimento geral");
    expect(grupo.textContent).toContain("Pesquisa na web");
    expect(grupo.textContent).not.toMatch(/ia_livre|gabinete \+|BYOK/i);
    expect([caixa("gabinete").checked, caixa("geral").checked, caixa("web").checked]).toEqual([true, false, false]);
    // chips dos módulos só com a base marcada; "Tudo" é exclusivo
    expect([...grupo.querySelectorAll("[data-escopo]")].map((b) => b.textContent)).toEqual(["Tudo", "Flow30", "Disk30", "CRM30", "Agenda", "Redes", "Território"]);
    expect(grupo.querySelector("[data-escopo='tudo']")?.getAttribute("aria-pressed")).toBe("true");
    // marcar a web liga também o conhecimento geral
    await clicar(caixa("web"));
    expect([caixa("geral").checked, caixa("web").checked]).toEqual([true, true]);
    expect(fontes.getAttribute("aria-label")).toBe("Fontes (3 ativas)");
    await teclar(document.body, "Escape");
    await perguntar();
    expect(c.enviarMensagem).toHaveBeenCalledWith("novo", { conteudo: "demandas paradas de esgoto", escopos: ["tudo"], anexo_ids: [], modo_pesquisa: "web", usar_gabinete: true });
    // só conhecimento geral, sem a base
    await abrirFontes();
    await clicar(caixa("web"));
    await clicar(caixa("gabinete"));
    expect(document.querySelector("[data-escopo]")).toBeNull();
    await teclar(document.body, "Escape");
    await perguntar("roteiro de vídeo sobre hospitais");
    expect(c.enviarMensagem).toHaveBeenLastCalledWith("novo", { conteudo: "roteiro de vídeo sobre hospitais", escopos: ["tudo"], anexo_ids: [], modo_pesquisa: "ia_livre", usar_gabinete: false });
    // nunca fica sem fonte: desmarcar a última não tem efeito
    await abrirFontes();
    await clicar(caixa("geral"));
    expect(caixa("geral").checked).toBe(true);
  });

  it("popover fecha com Esc (foco volta ao botão) e com clique fora", async () => {
    await abrir(cliente());
    const fontes = document.querySelector("[data-botao-fontes]") as HTMLElement;
    await abrirFontes();
    await teclar(document.body, "Escape");
    expect(document.querySelector("[aria-label='Fontes da pesquisa']")).toBeNull();
    expect(document.activeElement).toBe(fontes);
    await abrirFontes();
    const fundo = document.querySelector("[data-fundo-fontes]") as HTMLElement;
    await act(async () => {
      fundo.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      fundo.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(document.querySelector("[aria-label='Fontes da pesquisa']")).toBeNull();
  });

  it("Fontes da web recolhidas, numeradas, só https e com rel seguro; separadas das fontes do gabinete", async () => {
    const fontes_web = [
      { titulo: "Lei do ICMS no RJ", url: "https://exemplo.invalid/icms", dominio: "exemplo.invalid", trecho: "Trecho curto da página." },
      { titulo: "Link ruim", url: "javascript:alert(1)", dominio: "x", trecho: "" },
    ];
    await abrir(cliente({ enviarMensagem: vi.fn(async () => ok(resposta({ modo: "byok", modo_pesquisa: "web", fontes_web }))) }));
    await perguntar();
    const art = document.querySelector("article[aria-label='Resposta do Base30']") as HTMLElement;
    // sem selo de modo acima da bolha
    expect(art.querySelector("[data-modo-pesquisa]")).toBeNull();
    expect(art.textContent).not.toContain("Gabinete + Web");
    const pilula = art.querySelector("[data-pilula-fontes='web']") as HTMLElement;
    expect(pilula.textContent).toBe("Fontes da web (1)");
    expect(art.querySelector("[data-fontes-web]")).toBeNull();
    await clicar(pilula);
    const bloco = art.querySelector("[data-fontes-web]") as HTMLElement;
    const links = bloco.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0]?.textContent).toContain("[1]");
    expect(links[0]?.getAttribute("href")).toBe("https://exemplo.invalid/icms");
    expect(links[0]?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(links[0]?.getAttribute("target")).toBe("_blank");
    expect(bloco.querySelector("a[href^='#/mesa/card/']")).toBeNull();
    // a do gabinete segue recolhida até ser aberta
    expect(art.querySelector("a[href^='#/mesa/card/']")).toBeNull();
  });

  it("selo sutil Modo local só quando a resposta caiu do pedido de IA; avisos sem jargão", async () => {
    const caiu: RespostaMensagem = { ...resposta({}, "ia_nao_configurada"), mensagem_usuario: { ...RESPOSTA.mensagem_usuario, modo_pesquisa: "ia_livre" } };
    await abrir(cliente({ enviarMensagem: vi.fn(async () => ok(caiu)) }));
    await abrirFontes();
    await clicar(caixa("geral"));
    expect(document.querySelector("[data-aviso-sem-ia]")).toBeNull();
    await teclar(document.body, "Escape");
    await perguntar();
    expect(document.querySelector("[data-caiu-modo-local]")?.textContent).toBe("Modo local");
    expect(document.querySelector("[data-aviso-modo='ia_nao_configurada']")?.textContent).toContain("Nenhuma IA conectada");
    await abrirFontes();
    expect(document.querySelector("[data-aviso-sem-ia]")?.textContent).toContain("Nenhuma IA conectada");
    expect(document.body.textContent).not.toContain("BYOK");
    tela?.desmontar();
    document.body.innerHTML = "";
    await abrir(cliente({ enviarMensagem: vi.fn(async () => ok(resposta({}, "web_indisponivel"))) }));
    await perguntar();
    expect(document.body.textContent).toContain("A pesquisa na web está fora do ar agora");
    tela?.desmontar();
    document.body.innerHTML = "";
    await abrir(cliente({ enviarMensagem: vi.fn(async () => ok(resposta({}, "web_sem_resultados"))) }));
    await perguntar();
    expect(document.body.textContent).toContain("A pesquisa na web não achou nada");
  });

  it("ações discretas por resposta (só ícone, com nome acessível) e menu da conversa inteira no cabeçalho", async () => {
    const c = cliente();
    await abrir(c);
    expect(botao(document.body, "Ações da conversa")).toBeUndefined();
    await perguntar();
    const acoes = document.querySelector("[data-acoes-resposta]") as HTMLElement;
    expect([...acoes.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual(["Copiar resposta", "Virar demanda no Flow30", "Encaminhar resposta"]);
    expect([...acoes.querySelectorAll("button")].every((b) => b.textContent === "")).toBe(true);
    // cabeçalho sem o selo "Tudo" solto
    const cabecalho = document.querySelector("section[aria-label='Conversa'] > header") as HTMLElement;
    expect(cabecalho.textContent).not.toContain("Tudo");
    await clicar(botao(cabecalho, "Ações da conversa"));
    await clicar(botao(cabecalho, "Virar demanda (conversa inteira)"));
    const dialogo = document.querySelector("dialog[open]") as HTMLElement;
    expect(dialogo.textContent).toContain("Virar demanda com a conversa inteira");
    await clicar(botao(dialogo, "Criar demanda"));
    expect(c.virarDemandaDaConversa).toHaveBeenCalledWith("novo", { area: "legislativo", titulo: "Consulta30: Conversa", prioridade: "media" });
    expect(c.virarDemandaDaMensagem).not.toHaveBeenCalled();
    await clicar(botao(cabecalho, "Ações da conversa"));
    await clicar(botao(cabecalho, "Encaminhar conversa inteira"));
    await clicar(botao(document.querySelector("dialog[open]") as HTMLElement, "Escolher destinatário"));
    expect(c.virarDemandaDaConversa).toHaveBeenCalledTimes(1); // nada criado antes de confirmar o destinatário
    await clicar(document.querySelector("dialog[open] [data-destinatario]"));
    await clicar(botao(document.querySelector("dialog[open]") as HTMLElement, "Criar card e encaminhar"));
    expect(c.virarDemandaDaConversa).toHaveBeenCalledTimes(2);
    expect(c.virarDemandaDaConversa).toHaveBeenLastCalledWith("novo", expect.objectContaining({ destinatario_id: COLEGA.id }));
  });

  it("espera estilo LLM: orbe, etapa que avança conforme as fontes e linhas de brilho, sem estilo inline", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let soltar: (v: unknown) => void = () => undefined;
      const c = cliente({ enviarMensagem: vi.fn(() => new Promise((r) => (soltar = r))) });
      await abrir(c);
      await abrirFontes();
      await clicar(caixa("web"));
      await teclar(document.body, "Escape");
      await perguntar();
      const espera = document.querySelector("[data-consulta-pensando]") as HTMLElement;
      expect(espera.getAttribute("role")).toBe("status");
      expect(espera.querySelector("[data-etapa]")?.textContent).toBe("Consultando registros do gabinete…");
      expect(espera.querySelectorAll(".consulta-brilho")).toHaveLength(3);
      expect(espera.querySelector(".consulta-orbe")).not.toBeNull();
      expect(espera.querySelector("[style]")).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(1500);
      });
      expect(document.querySelector("[data-etapa]")?.textContent).toBe("Pesquisando na web…");
      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      expect(document.querySelector("[data-etapa]")?.textContent).toBe("Elaborando resposta…");
      await act(async () => {
        soltar(ok(RESPOSTA));
      });
      await esperar();
      expect(document.querySelector("[data-consulta-pensando]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("editar: botão com Dica na bolha, edição no lugar, Esc cancela, Salvar e reenviar troca o fio pela conversa devolvida", async () => {
    const editada: ConversaCompleta & { aviso: string | null } = {
      ...COMPLETA,
      aviso: null,
      mensagens: [
        { id: "m1", papel: "usuario", conteudo: "quais demandas de esgoto?", anexos: [] },
        { id: "m9", papel: "assistente", conteudo: "Resposta nova.", modo: "local", fontes: [], escopos: [] },
      ],
    };
    const c = cliente({ editarMensagem: vi.fn(async () => ok(editada)) });
    await abrir(c);
    await clicar([...document.querySelectorAll("nav[aria-label='Conversas da Consulta30'] button")].find((b) => b.textContent?.includes("Demandas paradas")));
    await esperar();
    expect(document.body.textContent).toContain("Antiga resposta.");
    const editar = () => document.querySelector("[data-mensagem-usuario='m1'] button[aria-label='Editar mensagem']");
    await clicar(editar());
    const campo = document.querySelector("textarea#edit-m1") as HTMLTextAreaElement;
    expect(campo.value).toBe("quais demandas?");
    await teclar(campo, "Escape");
    expect(document.querySelector("textarea#edit-m1")).toBeNull();
    expect(editar()).not.toBeNull();
    await clicar(editar());
    await digitar(document.querySelector("textarea#edit-m1"), "quais demandas de esgoto?");
    await clicar(botao(document.querySelector("form[aria-label='Editar mensagem']")!, "Salvar e reenviar"));
    await clicar(botao(document.querySelector("dialog[open]")!, "Apagar e reenviar"));
    expect(c.editarMensagem).toHaveBeenCalledWith("cv1", "m1", { conteudo: "quais demandas de esgoto?", escopos: ["tudo"], modo_pesquisa: "gabinete", usar_gabinete: true });
    expect(document.body.textContent).toContain("Resposta nova.");
    expect(document.body.textContent).not.toContain("Antiga resposta.");
    expect(document.querySelector("textarea#edit-m1")).toBeNull();
  });

  it("falha ao editar mantém o texto na edição e avisa", async () => {
    const c = cliente({ editarMensagem: vi.fn(async () => falha(503, "http_503")) });
    await abrir(c);
    await clicar([...document.querySelectorAll("nav[aria-label='Conversas da Consulta30'] button")].find((b) => b.textContent?.includes("Demandas paradas")));
    await clicar(document.querySelector("[data-mensagem-usuario='m1'] button[aria-label='Editar mensagem']"));
    await digitar(document.querySelector("textarea#edit-m1"), "texto novo");
    await clicar(botao(document.querySelector("form[aria-label='Editar mensagem']")!, "Salvar e reenviar"));
    await clicar(botao(document.querySelector("dialog[open]")!, "Apagar e reenviar"));
    expect((document.querySelector("textarea#edit-m1") as HTMLTextAreaElement).value).toBe("texto novo");
    expect(document.body.textContent).toContain("Não foi possível concluir");
  });
});

describe("Consulta30 · o que não vai para o card", () => {
  const dialogo = () => document.querySelector("dialog[open]") as HTMLDialogElement;
  const aviso = () => dialogo().querySelector("[data-aviso-omissao]");
  const titulo = () => dialogo().querySelector("input") as HTMLInputElement;
  async function pedirDaResposta(c: ClienteConsulta) {
    await abrir(c);
    await perguntar();
    await clicar(botao(document.body, "Virar demanda no Flow30"));
  }

  it("avisa antes de confirmar o que fica fora do card e refaz a conta ao trocar a área", async () => {
    const c = cliente({
      previaDaDemanda: vi.fn(async (_id: string, p: { area: string }) =>
        ok(previa(p.area === "legislativo" ? { omitidos: ["crm30", "compromisso_pessoal", "mural_restrito", "cards_outra_area"] } : {})),
      ),
    });
    await pedirDaResposta(c);
    expect(c.previaDaDemanda).toHaveBeenCalledWith("novo", { area: "legislativo", mensagem_id: "a1" });
    expect(aviso()?.closest("[role='alert']")).not.toBeNull();
    expect(aviso()?.textContent).toContain("Por regra de segurança do card, parte deste conteúdo fica de fora do card de Legislativo");
    expect(aviso()?.textContent).toContain("escolha em Fontes só os escopos do assunto");
    // fica de fora pela regra do card, não por a área não ter acesso (Mobilização e Articulação leem CRM30 e Disk30)
    expect(aviso()?.textContent).not.toContain("não vê");
    expect([...aviso()!.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "dados do CRM30",
      "compromissos pessoais",
      "avisos de mural de outra área",
      "cards de outras áreas, inclusive nos totais",
    ]);
    expect(dialogo().querySelectorAll("[style], [title]")).toHaveLength(0);
    await digitar(dialogo().querySelector("button[data-seletor]"), "fiscalizacao");
    expect(c.previaDaDemanda).toHaveBeenLastCalledWith("novo", { area: "fiscalizacao", mensagem_id: "a1" });
    expect(aviso()).toBeNull();
  });

  it("sem nada a omitir não há aviso e o título segue com a pergunta", async () => {
    await pedirDaResposta(cliente());
    expect(aviso()).toBeNull();
    expect(titulo().value).toBe("Consulta30: demandas paradas de esgoto");
    expect(botao(dialogo(), "Criar demanda")?.disabled).toBe(false);
  });

  it("pergunta que fica de fora não volta pelo título, e o aviso diz que a resposta não vai", async () => {
    const c = cliente({
      previaDaDemanda: vi.fn(async () => ok(previa({ omitidos: ["conversa_com_restrito"], pergunta_omitida: true, sem_resposta: true }))),
    });
    await pedirDaResposta(c);
    expect(aviso()?.textContent).toContain("Por regra de segurança do card, o card de Legislativo vai sem a resposta");
    expect(aviso()?.textContent).not.toContain("não vê");
    expect(aviso()?.textContent).toContain("perguntas e respostas feitas depois de um dado restrito");
    expect(aviso()?.textContent).toContain("comece uma conversa nova e escolha em Fontes só os escopos do assunto");
    expect(titulo().value).toBe("Consulta30");
    await clicar(botao(dialogo(), "Criar demanda"));
    expect(c.virarDemandaDaMensagem).toHaveBeenCalledWith("novo", "a1", { area: "legislativo", titulo: "Consulta30", prioridade: "media" });
  });

  const avisoDoTitulo = () => dialogo().querySelector("[data-aviso-titulo]");
  const omitidaEm = (area: string) =>
    cliente({
      previaDaDemanda: vi.fn(async (_id: string, p: { area: string }) =>
        ok(previa(p.area === area ? { omitidos: ["conversa_com_restrito"], pergunta_omitida: true, sem_resposta: true } : {})),
      ),
    });

  it("trocar para uma área que omite a pergunta descarta o título sugerido, sem aviso de edição", async () => {
    await pedirDaResposta(omitidaEm("fiscalizacao"));
    expect(titulo().value).toBe("Consulta30: demandas paradas de esgoto");
    await digitar(dialogo().querySelector("button[data-seletor]"), "fiscalizacao");
    expect(titulo().value).toBe("Consulta30");
    expect(avisoDoTitulo()).toBeNull();
  });

  it("título já editado é mantido e sinalizado quando a área nova deixa a pergunta de fora", async () => {
    await pedirDaResposta(omitidaEm("fiscalizacao"));
    await digitar(titulo(), "Consulta30: demandas paradas de esgoto - urgente");
    expect(avisoDoTitulo()).toBeNull();
    await digitar(dialogo().querySelector("button[data-seletor]"), "fiscalizacao");
    expect(titulo().value).toBe("Consulta30: demandas paradas de esgoto - urgente");
    expect(avisoDoTitulo()?.closest("[role='alert']")).not.toBeNull();
    expect(avisoDoTitulo()?.textContent).toContain("Se o título repetir a pergunta inteira, o card vai como “Consulta30”");
    expect(titulo().getAttribute("aria-describedby")).toContain(avisoDoTitulo()!.id);
  });

  it("título editado enquanto a prévia carrega é sinalizado quando ela chega", async () => {
    let responder: (r: unknown) => void = () => undefined;
    await pedirDaResposta(cliente({ previaDaDemanda: vi.fn(() => new Promise((ok_) => (responder = ok_))) }));
    await digitar(titulo(), "Consulta30: demandas paradas de esgoto!");
    expect(avisoDoTitulo()).toBeNull();
    await act(async () => responder(ok(previa({ omitidos: ["conversa_com_restrito"], pergunta_omitida: true, sem_resposta: true }))));
    expect(avisoDoTitulo()).not.toBeNull();
  });

  it("não deixa confirmar antes de saber o que fica de fora", async () => {
    await pedirDaResposta(cliente({ previaDaDemanda: vi.fn(() => new Promise(() => undefined)) }));
    expect(botao(dialogo(), "Criar demanda")?.disabled).toBe(true);
    expect(dialogo().textContent).toContain("Conferindo o que fica de fora");
  });

  it("se a conferência falhar, diz isso e deixa criar (o servidor omite de qualquer forma)", async () => {
    await pedirDaResposta(cliente({ previaDaDemanda: vi.fn(async () => falha(503, "http_503")) }));
    expect(aviso()?.textContent).toContain("Não foi possível conferir");
    expect(aviso()?.textContent).toContain("A regra de segurança do card vale do mesmo jeito");
    expect(botao(dialogo(), "Criar demanda")?.disabled).toBe(false);
  });

  it("a conversa inteira também avisa, sem apontar uma mensagem", async () => {
    const c = cliente({ previaDaDemanda: vi.fn(async () => ok(previa({ omitidos: ["disk30", "territorio"] }))) });
    await abrir(c);
    await perguntar();
    await clicar(botao(document.querySelector("section[aria-label='Conversa'] header") as HTMLElement, "Ações da conversa"));
    await clicar(botao(document.body, "Virar demanda (conversa inteira)"));
    expect(c.previaDaDemanda).toHaveBeenCalledWith("novo", { area: "legislativo" });
    expect(aviso()?.textContent).toContain("dados do Disk30");
    expect(aviso()?.textContent).toContain("dados do Território");
  });

  it("o cliente manda só área e id da mensagem na URL e não tem mais as rotas aposentadas", async () => {
    const buscar = vi.fn(async () => new Response(JSON.stringify(previa()), { headers: { "Content-Type": "application/json" } }));
    const c = criarClienteConsulta(buscar);
    await c.previaDaDemanda("c 1", { area: "legislativo", mensagem_id: "m1" });
    await c.previaDaDemanda("c 1", { area: "chefia" });
    expect(buscar.mock.calls.map((chamada) => String((chamada as unknown[])[0]))).toEqual([
      "/consulta/conversas/c%201/previa-demanda?area=legislativo&mensagem_id=m1",
      "/consulta/conversas/c%201/previa-demanda?area=chefia",
    ]);
    for (const nome of ["perguntar", "historico", "apagarHistorico", "virarDemanda"]) expect(c).not.toHaveProperty(nome);
  });
});

/** Promessa que o teste resolve quando quiser: o pedido "em voo". */
function emVoo<T = unknown>() {
  let soltar: (v: T) => void = () => undefined;
  const promessa = new Promise<T>((r) => (soltar = r));
  return { promessa, soltar: async (v: T) => act(async () => soltar(v)) };
}
const conversaNaLista = (titulo: string) =>
  [...document.querySelectorAll("nav[aria-label='Conversas da Consulta30'] button")].find((b) => b.textContent?.includes(titulo));
const novaConversa = () => clicar(botao(document.querySelector("nav[aria-label='Conversas da Consulta30']")!, "Nova conversa"));
const enviarBotao = () => document.querySelector("form[aria-label='Enviar mensagem'] button[aria-label='Enviar']") as HTMLButtonElement;
const fio = () => document.querySelector("[data-consulta-mensagens]") as HTMLElement;
const dialogoAberto = () => document.querySelector("dialog[open]") as HTMLElement;
const enter = () => new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
async function escolherArquivo() {
  const entrada = document.querySelector("input[type='file']") as HTMLInputElement;
  Object.defineProperty(entrada, "files", { value: [new File([new Uint8Array([1])], "foto.png", { type: "image/png" })], configurable: true });
  await act(async () => {
    entrada.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await esperar();
}
const ANEXO = { id: "an1", nome: "foto.png", mime_type: "image/png", tamanho_bytes: 10, mensagem_id: null };
const OUTRA: ConversaCompleta = {
  ...FIXADA,
  mensagens: [
    { id: "o1", papel: "usuario", conteudo: "pergunta da outra conversa", anexos: [] },
    { id: "o2", papel: "assistente", conteudo: "Resposta da outra conversa.", modo: "local", fontes: [], escopos: [] },
  ],
};
const duasConversas = (p: Partial<Record<keyof ClienteConsulta, unknown>> = {}) =>
  cliente({ conversa: vi.fn(async (id: string) => ok(id === "cv2" ? OUTRA : COMPLETA)), ...p });

describe("Consulta30 · troca de conversa e travas de envio (PR #122)", () => {
  it("F7: a resposta que chega depois da troca não entra na outra conversa", async () => {
    const pedido = emVoo();
    const c = duasConversas({ enviarMensagem: vi.fn(() => pedido.promessa) });
    await abrir(c);
    await clicar(conversaNaLista("Demandas paradas"));
    await perguntar();
    expect(fio().querySelector("[data-consulta-pensando]")).not.toBeNull();
    await clicar(conversaNaLista("Pauta fixa"));
    expect(fio().querySelector("[data-consulta-pensando]")).toBeNull();
    await digitar(compositor(), "outra pergunta");
    expect(enviarBotao().disabled).toBe(false);
    await pedido.soltar(ok({ ...RESPOSTA, aviso: "llm_indisponivel" }));
    await esperar();
    expect(fio().textContent).toContain("Resposta da outra conversa.");
    expect(fio().textContent).not.toContain("Encontrei 1 demanda parada");
    expect(fio().textContent).not.toContain("demandas paradas de esgoto");
    expect(fio().querySelector("[data-aviso-modo]")).toBeNull();
    expect(compositor().value).toBe("outra pergunta");
  });

  it("F7: voltar à conversa com o envio pendente mostra a pergunta e a espera", async () => {
    const pedido = emVoo();
    await abrir(duasConversas({ enviarMensagem: vi.fn(() => pedido.promessa) }));
    await clicar(conversaNaLista("Demandas paradas"));
    await perguntar();
    await clicar(conversaNaLista("Pauta fixa"));
    await clicar(conversaNaLista("Demandas paradas"));
    expect(fio().textContent).toContain("demandas paradas de esgoto");
    expect(fio().querySelector("[data-consulta-pensando]")).not.toBeNull();
    await pedido.soltar(ok(RESPOSTA));
    await esperar();
    expect(fio().textContent).toContain("Encontrei 1 demanda parada");
    expect(fio().querySelector("[data-consulta-pensando]")).toBeNull();
  });

  it("F7: a falha de um envio não vai para a outra conversa e o texto volta ao abrir a de origem", async () => {
    const pedido = emVoo();
    await abrir(duasConversas({ enviarMensagem: vi.fn(() => pedido.promessa) }));
    await clicar(conversaNaLista("Demandas paradas"));
    await perguntar();
    await clicar(conversaNaLista("Pauta fixa"));
    await pedido.soltar(falha(500, "http_500"));
    await esperar();
    expect(compositor().value).toBe("");
    expect(document.querySelector("[data-falha-de-envio]")).toBeNull();
    await clicar(conversaNaLista("Demandas paradas"));
    expect(compositor().value).toBe("demandas paradas de esgoto");
    expect(document.querySelector("[data-falha-de-envio]")).not.toBeNull();
  });

  it("F7: a conversa nova cujo envio falha depois da troca entra na lista e devolve a pergunta ao ser aberta", async () => {
    const pedido = emVoo();
    let criada = false;
    const NOVA = { ...CONVERSA, id: "novo", titulo: "Conversa recém-criada", total_mensagens: 0 };
    const c = duasConversas({
      conversas: vi.fn(async () => ok({ itens: criada ? [NOVA, CONVERSA, FIXADA] : [CONVERSA, FIXADA] })),
      criarConversa: vi.fn(async () => {
        criada = true;
        return ok(NOVA);
      }),
      conversa: vi.fn(async (id: string) => ok(id === "novo" ? { ...NOVA, mensagens: [], anexos_pendentes: [] } : OUTRA)),
      enviarMensagem: vi.fn(() => pedido.promessa),
    });
    await abrir(c);
    await perguntar();
    await clicar(conversaNaLista("Pauta fixa"));
    await pedido.soltar(falha(503, "http_503"));
    await esperar();
    expect(conversaNaLista("Conversa recém-criada")).toBeDefined();
    await clicar(conversaNaLista("Conversa recém-criada"));
    expect(compositor().value).toBe("demandas paradas de esgoto");
    expect(document.querySelector("[data-falha-de-envio]")).not.toBeNull();
  });

  it("F7: o anexo que termina de subir depois da troca não vira chip da outra conversa", async () => {
    const pedido = emVoo();
    await abrir(duasConversas({ anexar: vi.fn(() => pedido.promessa) }));
    await clicar(conversaNaLista("Demandas paradas"));
    await escolherArquivo();
    await clicar(conversaNaLista("Pauta fixa"));
    await pedido.soltar(ok(ANEXO));
    await esperar();
    expect(document.querySelector("[aria-label='Anexos desta mensagem']")).toBeNull();
  });

  it("F8: dois Enter seguidos numa conversa nova criam 1 conversa e 1 envio", async () => {
    const criacao = emVoo();
    const c = cliente({ criarConversa: vi.fn(() => criacao.promessa) });
    await abrir(c);
    await digitar(compositor(), "demandas paradas de esgoto");
    await act(async () => {
      compositor().dispatchEvent(enter());
      compositor().dispatchEvent(enter());
    });
    await esperar();
    await teclar(compositor(), "Enter");
    await criacao.soltar(ok({ id: "novo", titulo: "Nova conversa", projeto_id: null, fixada: false, atualizado_em: AGORA }));
    await esperar();
    expect(c.criarConversa).toHaveBeenCalledTimes(1);
    expect(c.enviarMensagem).toHaveBeenCalledTimes(1);
  });

  it("F8: anexar e perguntar enquanto a conversa nasce não cria uma segunda conversa", async () => {
    const criacao = emVoo();
    const c = cliente({ criarConversa: vi.fn(() => criacao.promessa) });
    await abrir(c);
    await escolherArquivo();
    await perguntar("analise a foto");
    await criacao.soltar(ok({ id: "novo", titulo: "Nova conversa", projeto_id: null, fixada: false, atualizado_em: AGORA }));
    await esperar();
    expect(c.criarConversa).toHaveBeenCalledTimes(1);
    expect(c.enviarMensagem).not.toHaveBeenCalled(); // F9: o anexo ainda não tinha subido
    expect(compositor().value).toBe("analise a foto");
  });

  it("F9: com o anexo subindo, Enviar fica desativado e o Enter não manda; depois vai com o anexo", async () => {
    const pedido = emVoo();
    const c = cliente({ anexar: vi.fn(() => pedido.promessa) });
    await abrir(c);
    await digitar(compositor(), "analise a foto");
    await escolherArquivo();
    expect(enviarBotao().disabled).toBe(true);
    await teclar(compositor(), "Enter");
    expect(c.enviarMensagem).not.toHaveBeenCalled();
    expect(compositor().value).toBe("analise a foto");
    await pedido.soltar(ok(ANEXO));
    await esperar();
    expect(enviarBotao().disabled).toBe(false);
    await teclar(compositor(), "Enter");
    expect(c.enviarMensagem).toHaveBeenCalledWith("novo", expect.objectContaining({ anexo_ids: ["an1"] }));
  });

  it("F9: anexo vindo do Drive também segura o envio até chegar", async () => {
    const pedido = emVoo();
    const doc = { id: "d1", nome: "ata", mime_type: "text/plain", eh_pasta: false, modificado_em: null, link: null, tamanho_bytes: null };
    const clienteDrive = {
      listar: vi.fn(async () => ok({ pasta_id: "raiz", raiz: true, itens: [doc] })),
      anexarNaConsulta: vi.fn(() => pedido.promessa),
    } as unknown as ClienteDrive;
    const c = cliente();
    await abrir(c, { clienteDrive });
    await digitar(compositor(), "resuma a ata");
    await clicar(botao(document.body, "Anexar do Drive"));
    await clicar(botao(dialogoAberto(), "Anexar"));
    await clicar(botao(dialogoAberto(), "Fechar"));
    expect(enviarBotao().disabled).toBe(true);
    await teclar(compositor(), "Enter");
    expect(c.enviarMensagem).not.toHaveBeenCalled();
    await pedido.soltar(ok({ ...ANEXO, nome: "ata", mime_type: "text/plain", tem_texto: true, origem: "drive" }));
    await esperar();
    expect(enviarBotao().disabled).toBe(false);
  });

  it("F10: o campo esvazia no envio e o que se digita na espera continua lá depois da resposta", async () => {
    const pedido = emVoo();
    await abrir(cliente({ enviarMensagem: vi.fn(() => pedido.promessa) }));
    await perguntar();
    expect(compositor().value).toBe("");
    await digitar(compositor(), "já escrevendo a próxima");
    await pedido.soltar(ok(RESPOSTA));
    await esperar();
    expect(compositor().value).toBe("já escrevendo a próxima");
  });

  it("F10: se o envio falhar, a pergunta volta sem apagar o que foi digitado na espera", async () => {
    const pedido = emVoo();
    await abrir(cliente({ enviarMensagem: vi.fn(() => pedido.promessa) }));
    await perguntar();
    await digitar(compositor(), "mais um detalhe");
    await pedido.soltar(falha(503, "http_503"));
    await esperar();
    expect(compositor().value).toBe("demandas paradas de esgoto\nmais um detalhe");
  });
});

describe("Consulta30 · sem falha silenciosa (PR #122)", () => {
  it.each([
    [500, "http_500"],
    [0, "sem_conexao"],
  ])("F11: erro %i ao listar conversas mostra aviso com Tentar novamente, nunca o estado vazio", async (status, codigo) => {
    let falhar = true;
    const c = cliente({ conversas: vi.fn(async () => (falhar ? falha(status, codigo) : ok({ itens: [CONVERSA] }))) });
    await abrir(c);
    const nav = () => document.querySelector("nav[aria-label='Conversas da Consulta30']") as HTMLElement;
    expect(nav().textContent).not.toContain("Nenhuma conversa ainda");
    expect(nav().querySelector("[role='alert']")).not.toBeNull();
    falhar = false;
    await clicar(botao(nav().querySelector("[role='alert']")!, "Tentar novamente"));
    expect(nav().querySelector("[role='alert']")).toBeNull();
    expect(nav().textContent).toContain("Demandas paradas");
  });

  it.each([["enviarMensagem"], ["criarConversa"]])("F11: a pergunta da Central volta ao campo quando %s falha", async (qual) => {
    guardarPerguntaDaCentral("quais demandas estão paradas?");
    await abrir(cliente({ [qual]: vi.fn(async () => falha(500, "http_500")) }));
    expect(compositor().value).toBe("quais demandas estão paradas?");
    const aviso = document.querySelector("[data-falha-de-envio]") as HTMLElement;
    expect(aviso.closest("[role='alert']")).not.toBeNull();
    expect(aviso.textContent).toContain("Sua pergunta voltou para o campo");
  });
});

describe("Consulta30 · edição de mensagem (PR #122)", () => {
  const LONGA: ConversaCompleta = {
    ...CONVERSA,
    mensagens: [
      { id: "m1", papel: "usuario", conteudo: "quais demandas?", anexos: [{ ...ANEXO, id: "an0", mensagem_id: "m1" }] },
      { id: "m2", papel: "assistente", conteudo: "Primeira.", modo: "local", fontes: [], escopos: [] },
      { id: "m3", papel: "usuario", conteudo: "e de saneamento?", anexos: [{ ...ANEXO, id: "an1", mensagem_id: "m3" }, { ...ANEXO, id: "an2", mensagem_id: "m3" }] },
      { id: "m4", papel: "assistente", conteudo: "Segunda.", modo: "local", fontes: [], escopos: [] },
    ],
  };
  async function editarPrimeira(c: ClienteConsulta) {
    await abrir(c);
    await clicar(conversaNaLista("Demandas paradas"));
    await clicar(document.querySelector("[data-mensagem-usuario='m1'] button[aria-label='Editar mensagem']"));
    return document.querySelector("textarea#edit-m1") as HTMLTextAreaElement;
  }
  const salvar = () => botao(document.querySelector("form[aria-label='Editar mensagem']")!, "Salvar e reenviar")!;
  const comLonga = () => cliente({ conversa: vi.fn(async () => ok(LONGA)), editarMensagem: vi.fn(async () => ok({ ...LONGA, aviso: null })) });

  it("F12: sem mudança, o botão fica desativado e Enter só fecha a edição", async () => {
    const c = comLonga();
    const campo = await editarPrimeira(c);
    expect(salvar().disabled).toBe(true);
    await digitar(campo, "quais demandas?  ");
    expect(salvar().disabled).toBe(true);
    await teclar(campo, "Enter");
    expect(c.editarMensagem).not.toHaveBeenCalled();
    expect(document.querySelector("textarea#edit-m1")).toBeNull();
    expect(document.querySelector("dialog[open]")).toBeNull();
  });

  it("F12: com mudança, confirma antes e conta mensagens e anexos que serão apagados", async () => {
    const c = comLonga();
    const campo = await editarPrimeira(c);
    await digitar(campo, "quais demandas de esgoto?");
    await teclar(campo, "Enter");
    expect(c.editarMensagem).not.toHaveBeenCalled();
    const d = dialogoAberto();
    expect(d.textContent).toContain("3 mensagens depois desta (1 pergunta e 2 respostas)");
    expect(d.textContent).toContain("2 anexos");
    await clicar(botao(d, "Voltar"));
    expect(c.editarMensagem).not.toHaveBeenCalled();
    expect((document.querySelector("textarea#edit-m1") as HTMLTextAreaElement).value).toBe("quais demandas de esgoto?");
    await clicar(salvar());
    await clicar(botao(dialogoAberto(), "Apagar e reenviar"));
    expect(c.editarMensagem).toHaveBeenCalledTimes(1);
    expect(c.editarMensagem).toHaveBeenCalledWith("cv1", "m1", expect.objectContaining({ conteudo: "quais demandas de esgoto?" }));
  });
});

describe("Consulta30 · criar e encaminhar card (PR #122)", () => {
  const HREF = "#/mesa/card/20000000-0000-4000-8000-000000000002";
  async function perguntarE(c: ClienteConsulta, acao: string, extra: Parameters<typeof abrir>[1] = {}) {
    await abrir(c, extra);
    await perguntar();
    await clicar(botao(document.body, acao));
  }

  it("F14: cancelar em qualquer passo do Encaminhar não cria card", async () => {
    const c = cliente();
    await perguntarE(c, "Encaminhar resposta");
    await clicar(botao(dialogoAberto(), "Escolher destinatário"));
    expect(c.virarDemandaDaMensagem).not.toHaveBeenCalled();
    expect(c.destinatariosDoCard).toHaveBeenCalledWith("legislativo");
    await clicar(dialogoAberto().querySelector("[data-destinatario]"));
    await clicar(botao(dialogoAberto(), "Cancelar"));
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(c.virarDemandaDaMensagem).not.toHaveBeenCalled();
    expect(c.virarDemandaDaConversa).not.toHaveBeenCalled();
  });

  it("F14: o card nasce só ao confirmar o destinatário, num pedido só, e a tela leva ao card", async () => {
    const c = cliente();
    await perguntarE(c, "Encaminhar resposta");
    await clicar(botao(dialogoAberto(), "Escolher destinatário"));
    await clicar(dialogoAberto().querySelector("[data-destinatario]"));
    await clicar(botao(dialogoAberto(), "Criar card e encaminhar"));
    expect(c.virarDemandaDaMensagem).toHaveBeenCalledTimes(1);
    expect(c.virarDemandaDaMensagem).toHaveBeenCalledWith("novo", "a1", {
      area: "legislativo",
      titulo: "Consulta30: demandas paradas de esgoto",
      prioridade: "media",
      destinatario_id: COLEGA.id,
    });
    expect(dialogoAberto().textContent).toContain("Encaminhado para Colega Sintética.");
    expect(dialogoAberto().querySelector("a")?.getAttribute("href")).toBe(HREF);
  });

  it("F14: se o envio for recusado, o diálogo fica aberto e diz o motivo", async () => {
    const c = cliente({ virarDemandaDaMensagem: vi.fn(async () => falha(403, "destinatario_sem_acesso")) });
    await perguntarE(c, "Encaminhar resposta");
    await clicar(botao(dialogoAberto(), "Escolher destinatário"));
    await clicar(dialogoAberto().querySelector("[data-destinatario]"));
    await clicar(botao(dialogoAberto(), "Criar card e encaminhar"));
    expect(dialogoAberto().querySelector("[role='alert']")?.textContent).toContain("não tem acesso a este item");
  });

  it("F14: cancelar o Encaminhar de uma fonte pública também não cria card", async () => {
    const c = cliente();
    await abrir(c);
    await clicar(botao(document.body, "Fontes públicas"));
    const camara = [...document.querySelectorAll("dialog[open] li")].find((li) => li.querySelector("input") && li.textContent?.includes("Câmara")) as HTMLElement;
    await digitar(camara.querySelector("input"), "saneamento");
    await act(async () => {
      camara.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await esperar();
    await clicar(botao(document.body, "Encaminhar"));
    await clicar(botao(dialogoAberto(), "Escolher destinatário"));
    await clicar(botao(dialogoAberto(), "Cancelar"));
    expect(c.virarDemandaPublica).not.toHaveBeenCalled();
  });

  it("F15: o diálogo oferece só as áreas em que a pessoa escreve", async () => {
    const c = cliente();
    await perguntarE(c, "Virar demanda no Flow30", { areas: [escrita("legislativo", false), escrita("fiscalizacao"), escrita("comunicacao"), escrita("chefia", false)] });
    const seletor = dialogoAberto().querySelector("button[data-seletor]") as HTMLButtonElement;
    expect((await opcoesDe(seletor)).map((o) => o.valor)).toEqual(["fiscalizacao", "comunicacao"]);
    expect(c.previaDaDemanda).toHaveBeenCalledWith("novo", { area: "fiscalizacao", mensagem_id: "a1" });
    expect(c.previaDaDemanda).not.toHaveBeenCalledWith("novo", { area: "legislativo", mensagem_id: "a1" });
  });

  it("F15: sem área de escrita, diz isso e não deixa confirmar", async () => {
    const c = cliente();
    await perguntarE(c, "Virar demanda no Flow30", { areas: [escrita("legislativo", false)] });
    expect(dialogoAberto().textContent).toContain("Você não pode criar cards em nenhuma área");
    expect(botao(dialogoAberto(), "Criar demanda")?.disabled).toBe(true);
  });

  it("F15: depois de criar, há um link direto para o card", async () => {
    await perguntarE(cliente(), "Virar demanda no Flow30");
    await clicar(botao(dialogoAberto(), "Criar demanda"));
    const link = [...document.querySelectorAll("a")].find((a) => a.textContent?.includes("Abrir o card"));
    expect(link?.getAttribute("href")).toBe(HREF);
  });
});

describe("Consulta30 · rascunho, corrida e limite (code-review do PR #127)", () => {
  const falhaDeEnvio = () => document.querySelector("[data-falha-de-envio]") as HTMLElement | null;
  const semResposta = () => falha(500, "http_500");
  const apagarPelaLista = async () => {
    await clicar(botao(document.querySelector("section[aria-label='Hoje']")!, "Apagar"));
    await clicar(botao(dialogoAberto(), "Apagar conversa"));
  };

  it("cada conversa tem o seu rascunho: trocar não leva o texto de uma para a outra", async () => {
    await abrir(duasConversas());
    await digitar(compositor(), "da conversa nova");
    await clicar(conversaNaLista("Demandas paradas"));
    expect(compositor().value).toBe("");
    await digitar(compositor(), "só da A");
    await clicar(conversaNaLista("Pauta fixa"));
    expect(compositor().value).toBe("");
    await digitar(compositor(), "só da B");
    await clicar(conversaNaLista("Demandas paradas"));
    expect(compositor().value).toBe("só da A");
    await clicar(conversaNaLista("Pauta fixa"));
    expect(compositor().value).toBe("só da B");
    await novaConversa();
    expect(compositor().value).toBe("da conversa nova");
  });

  it("o que se digita enquanto a conversa nasce vai com ela, e a próxima Nova conversa começa vazia", async () => {
    const criacao = emVoo();
    await abrir(cliente({ criarConversa: vi.fn(() => criacao.promessa) }));
    await perguntar();
    await digitar(compositor(), "a próxima");
    await criacao.soltar(ok({ id: "novo", titulo: "Nova conversa", projeto_id: null, fixada: false, atualizado_em: AGORA }));
    await esperar();
    expect(compositor().value).toBe("a próxima");
    await novaConversa();
    expect(compositor().value).toBe("");
  });

  it("duas conversas novas que falham com a pessoa fora acumulam as duas perguntas em Nova conversa", async () => {
    const criacoes = [emVoo(), emVoo()];
    let n = 0;
    await abrir(duasConversas({ criarConversa: vi.fn(() => criacoes[n++]!.promessa) }));
    await perguntar("primeira pergunta");
    await novaConversa();
    await perguntar("segunda pergunta");
    await clicar(conversaNaLista("Pauta fixa"));
    await criacoes[0]!.soltar(semResposta());
    await criacoes[1]!.soltar(semResposta());
    await esperar();
    expect(compositor().value).toBe("");
    expect(document.body.textContent).toContain("no campo de “Nova conversa” enquanto você não sair da Consulta30");
    await novaConversa();
    expect(compositor().value).toContain("primeira pergunta");
    expect(compositor().value).toContain("segunda pergunta");
    expect(falhaDeEnvio()).not.toBeNull();
  });

  it("a pergunta de uma conversa nova que falhou não entra em outra conversa nova com envio em voo", async () => {
    const criacoes = [emVoo(), emVoo()];
    let n = 0;
    await abrir(cliente({ criarConversa: vi.fn(() => criacoes[n++]!.promessa) }));
    await perguntar("primeira pergunta");
    await novaConversa();
    await perguntar("segunda pergunta");
    await criacoes[0]!.soltar(semResposta());
    await esperar();
    expect(compositor().value).toBe("");
    expect(falhaDeEnvio()).toBeNull();
    await novaConversa();
    expect(compositor().value).toBe("primeira pergunta");
  });

  it("o que se digitou numa conversa nova que não nasceu vai junto para a Nova conversa", async () => {
    const criacao = emVoo();
    await abrir(cliente({ criarConversa: vi.fn(() => criacao.promessa) }));
    await perguntar("primeira pergunta");
    await digitar(compositor(), "com um detalhe");
    await novaConversa();
    await digitar(compositor(), "outra coisa");
    await criacao.soltar(semResposta());
    await esperar();
    expect(compositor().value).toBe("primeira pergunta\ncom um detalhe\noutra coisa");
  });

  it("falha numa conversa que existe: o aviso diz onde a pergunta está", async () => {
    const pedido = emVoo();
    await abrir(duasConversas({ enviarMensagem: vi.fn(() => pedido.promessa) }));
    await clicar(conversaNaLista("Demandas paradas"));
    await perguntar();
    await clicar(conversaNaLista("Pauta fixa"));
    await pedido.soltar(semResposta());
    await esperar();
    expect(document.body.textContent).toContain("no campo daquela conversa enquanto você não sair da Consulta30");
  });

  it.each([["antes"], ["depois"]])("conversa apagada (envio falha %s de apagar): a pergunta volta na hora ao campo em uso", async (quando) => {
    const pedido = emVoo();
    await abrir(duasConversas({ enviarMensagem: vi.fn(() => pedido.promessa) }));
    await clicar(conversaNaLista("Demandas paradas"));
    await perguntar();
    await clicar(conversaNaLista("Pauta fixa"));
    await digitar(compositor(), "o que eu escrevia aqui");
    if (quando === "antes") await pedido.soltar(semResposta());
    await apagarPelaLista();
    if (quando === "depois") await pedido.soltar(falha(404, "nao_encontrado"));
    await esperar();
    expect(compositor().value).toBe("demandas paradas de esgoto\no que eu escrevia aqui");
    expect(falhaDeEnvio()?.textContent).toContain("não abre mais");
  });

  it("conversa apagada em outro lugar (404 ao reabrir): a pergunta dela vem para o campo em uso", async () => {
    const pedido = emVoo();
    let apagada = false;
    const c = duasConversas({
      conversa: vi.fn(async (id: string) => (id === "cv2" ? ok(OUTRA) : apagada ? falha(404, "nao_encontrado") : ok(COMPLETA))),
      enviarMensagem: vi.fn(() => pedido.promessa),
    });
    await abrir(c);
    await clicar(conversaNaLista("Demandas paradas"));
    await perguntar();
    await clicar(conversaNaLista("Pauta fixa"));
    await pedido.soltar(semResposta());
    apagada = true;
    await clicar(conversaNaLista("Demandas paradas"));
    expect(compositor().value).toBe("demandas paradas de esgoto");
    expect(falhaDeEnvio()?.textContent).toContain("não abre mais");
  });

  it.each([
    ["saiu e voltou", true],
    ["clicou de novo nela", false],
  ])("resposta que chega enquanto a conversa reabre (%s) não se perde, e o anexo enviado não volta", async (_, sair) => {
    const envio = emVoo();
    const reabertura = emVoo();
    const antiga = ok({ ...COMPLETA, anexos_pendentes: [ANEXO] });
    const atual = ok({ ...COMPLETA, mensagens: [...COMPLETA.mensagens, RESPOSTA.mensagem_usuario, RESPOSTA.mensagem], anexos_pendentes: [] });
    let aberturas = 0;
    const c = cliente({
      conversa: vi.fn((id: string) => {
        if (id === "cv2") return Promise.resolve(ok(OUTRA));
        aberturas += 1;
        if (aberturas === 1) return Promise.resolve(antiga);
        return aberturas === 2 ? reabertura.promessa : Promise.resolve(atual);
      }),
      enviarMensagem: vi.fn(() => envio.promessa),
    });
    await abrir(c);
    await clicar(conversaNaLista("Demandas paradas"));
    await perguntar();
    if (sair) await clicar(conversaNaLista("Pauta fixa"));
    await clicar(conversaNaLista("Demandas paradas"));
    await envio.soltar(ok(RESPOSTA));
    await reabertura.soltar(antiga);
    await esperar();
    expect(fio().textContent).toContain("Encontrei 1 demanda parada");
    expect(fio().querySelector("[data-consulta-pensando]")).toBeNull();
    expect(document.querySelector("[aria-label='Anexos desta mensagem']")).toBeNull();
    expect(aberturas).toBe(3);
  });

  it("anexo que termina de subir enquanto a conversa reabre aparece no campo", async () => {
    const envio = emVoo();
    const reabertura = emVoo();
    let aberturas = 0;
    const c = cliente({
      conversa: vi.fn((id: string) => {
        if (id === "cv2") return Promise.resolve(ok(OUTRA));
        aberturas += 1;
        if (aberturas === 2) return reabertura.promessa;
        return Promise.resolve(ok({ ...COMPLETA, anexos_pendentes: aberturas === 1 ? [] : [ANEXO] }));
      }),
      anexar: vi.fn(() => envio.promessa),
    });
    await abrir(c);
    await clicar(conversaNaLista("Demandas paradas"));
    await escolherArquivo();
    await clicar(conversaNaLista("Pauta fixa"));
    await clicar(conversaNaLista("Demandas paradas"));
    await envio.soltar(ok(ANEXO));
    await reabertura.soltar(ok({ ...COMPLETA, anexos_pendentes: [] }));
    await esperar();
    expect(document.querySelector("[aria-label='Anexos desta mensagem']")?.textContent).toContain("foto.png");
  });

  it("com um envio em andamento, Salvar e reenviar fica desativado e diz por quê; Enter não abre o diálogo", async () => {
    const envio = emVoo();
    const c = duasConversas({ enviarMensagem: vi.fn(() => envio.promessa), editarMensagem: vi.fn(async () => ok({ ...COMPLETA, aviso: null })) });
    await abrir(c);
    await clicar(conversaNaLista("Demandas paradas"));
    await clicar(document.querySelector("[data-mensagem-usuario='m1'] button[aria-label='Editar mensagem']"));
    const campo = document.querySelector("textarea#edit-m1") as HTMLTextAreaElement;
    await digitar(campo, "quais demandas de esgoto?");
    await perguntar("mais uma pergunta");
    const form = () => document.querySelector("form[aria-label='Editar mensagem']") as HTMLElement;
    const salvar = () => botao(form(), "Salvar e reenviar")!;
    expect(salvar().disabled).toBe(true);
    expect(form().textContent).toContain("Há um envio em andamento");
    await teclar(campo, "Enter");
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(campo.value).toBe("quais demandas de esgoto?");
    await envio.soltar(ok(RESPOSTA));
    await esperar();
    expect(salvar().disabled).toBe(false);
    expect(form().textContent).not.toContain("Há um envio em andamento");
  });

  it("texto devolvido mais rascunho acima de 4000 não é cortado: a tela diz quanto passa e trava o envio", async () => {
    const envio = emVoo();
    const c = cliente({ enviarMensagem: vi.fn(() => envio.promessa) });
    await abrir(c);
    await perguntar("a".repeat(3000));
    await digitar(compositor(), "b".repeat(2000));
    await envio.soltar(falha(503, "http_503"));
    await esperar();
    expect(compositor().value).toHaveLength(5001);
    expect(compositor().hasAttribute("maxlength")).toBe(false);
    const excesso = document.querySelector("[data-excesso]") as HTMLElement;
    expect(excesso.textContent).toContain("5001 de 4000");
    expect(excesso.textContent).toContain("apague 1001");
    expect(compositor().getAttribute("aria-invalid")).toBe("true");
    expect(compositor().getAttribute("aria-describedby")).toBe(excesso.id);
    expect(enviarBotao().disabled).toBe(true);
    await teclar(compositor(), "Enter");
    expect(c.enviarMensagem).toHaveBeenCalledTimes(1);
    await digitar(compositor(), "b".repeat(4000));
    expect(document.querySelector("[data-excesso]")).toBeNull();
    expect(enviarBotao().disabled).toBe(false);
  });
});
