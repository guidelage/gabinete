// @vitest-environment happy-dom
// Dados sintéticos de teste (nada real): servem só para provar o comportamento das 5 abas do PR #60.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import { AbaConcorrentes, BarrasDeSeguidores, TEXTO_SEM_CONCORRENTES } from "./AbaConcorrentes";
import { ATALHOS_IA, AbaIa } from "./AbaIa";
import { AbaRadar, TEXTO_SEM_PAUTAS, resumoParaWhatsapp } from "./AbaRadar";
import { AbaVideos, TEXTO_SEM_VIDEOS } from "./AbaVideos";
import { duracao, partirMarcas } from "./formato";
import {
  criarClienteInteligencia,
  type Comparativo,
  type ItemComparativo,
  type ListaPautas,
  type ListaVideos,
  type Pauta,
  type RespostaIa,
  type Video,
  type VideoDetalhe,
} from "./inteligencia";
import { RedesTela, SeloUltimaColeta } from "./RedesTela";
import { clienteInteligenciaFalso } from "./teste-inteligencia";
import type { ClienteRedes } from "./api";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const renderizar = async (no: React.ReactNode) => {
  await tela!.render(<ProvedorAvisos>{no}</ProvedorAvisos>);
  await esperar();
  await esperar();
};
const botaoPorTexto = (texto: string, raiz: ParentNode = document) =>
  [...raiz.querySelectorAll("button")].find((b) => b.textContent?.includes(texto));
const aba = (texto: string) => [...document.querySelectorAll("[role='tab']")].find((t) => t.textContent?.includes(texto)) as HTMLElement;

const SEG = (atual: number | null, variacao: number | null = null, pct: number | null = null) => ({ atual, variacao, variacao_pct: pct });
const item = (p: Partial<ItemComparativo> = {}): ItemComparativo => ({
  origem: "concorrente", id: "k1", nome: "Perfil de Teste", partido_ou_cargo: "Partido X", rede: "instagram", handle: "perfil.teste",
  seguidores: SEG(null), visualizacoes: null, interacoes: null, publicacoes: null, ultimo_dia: null, ...p,
});

const video = (p: Partial<Video> = {}): Video => ({
  id: "v1", rede: "youtube", titulo: "Vídeo de teste", url_externa: "https://exemplo.invalid/v/1", publicado_em: "2026-12-07T15:00:00Z",
  duracao_segundos: 510, visualizacoes: 12_345, curtidas: 100, comentarios: 10, compartilhamentos: 5, transcricao_status: "pronta",
  transcricao_fonte: "youtube_legenda", gancho_abertura: "Você sabia que o hospital está parado?", tema_principal: "Saúde",
  formato_roteiro: "fiscalizacao", do_mandato: true, concorrente_nome: null, concorrente_handle: null, tem_transcricao: true, engajamento: 0.93,
  ...p,
});
const detalhe = (p: Partial<VideoDetalhe> = {}): VideoDetalhe => ({
  ...video(), transcricao_texto: "Linha um da fala.\nLinha dois da fala.", notas_roteiro: null, pode_escrever: true, ...p,
});

const pauta = (p: Partial<Pauta> = {}): Pauta => ({
  id: "p1", titulo: "Alerj discute fiscalização de hospitais", resumo: "Resumo da matéria de teste.", fonte_nome: "G1 Rio",
  fonte_url: "https://exemplo.invalid/materia", publicado_em: "2026-12-09T10:00:00Z", categoria: "alerj", relevancia_score: 80,
  palavras_chave: ["alerj"], status: "nova", tarefa_id: null, captado_em: "2026-12-09T11:00:00Z",
  resumo_ia: null, relevancia_motivos: [{ fator: "ALERJ", pontos: 30 }, { fator: "Saúde", pontos: 15 }, { fator: "Publicada hoje", pontos: 10 }],
  extracao_status: "pendente", tem_texto: false, ...p,
});

describe("cliente da Inteligência (contrato e URLs)", () => {
  const buscarCom = (corpo: unknown, status = 200) =>
    vi.fn(async (_u: RequestInfo | URL, _i?: RequestInit) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

  it("monta a query só com o que foi escolhido e recusa resposta fora do contrato", async () => {
    const b = buscarCom({ itens: [], total: 0, pode_escrever: false, marcas: ["⟦", "⟧"] });
    const c = criarClienteInteligencia(b);
    await c.videos({ rede: "todas", origem: "concorrentes", formato: "todos", ordem: "views", q: "  hospital  " });
    expect(b.mock.calls[0]![0]).toBe("/redes/videos?origem=concorrentes&ordem=views&q=hospital");
    await c.videos({});
    expect(b.mock.calls[1]![0]).toBe("/redes/videos");
    const ruim = criarClienteInteligencia(buscarCom({ itens: [{ id: 1 }], total: 0 }));
    const r = await ruim.videos({});
    expect(r.ok).toBe(false);
    expect(!r.ok && r.codigo).toBe("resposta_invalida");
  });

  it("virar-demanda e status usam POST e PATCH nos endereços certos, com o id escapado", async () => {
    const b = buscarCom({ pauta: pauta({ status: "virou_card", tarefa_id: "t1" }), card_id: "t1", href: "#/mesa/card/t1" });
    const c = criarClienteInteligencia(b);
    const r = await c.virarDemanda("a/b");
    expect(r.ok).toBe(true);
    expect(b.mock.calls[0]![0]).toBe("/redes/radar/a%2Fb/virar-demanda");
    expect((b.mock.calls[0]![1] as RequestInit).method).toBe("POST");
  });
});

describe("formato: trecho marcado e duração", () => {
  it("parte o trecho nas marcas ⟦ ⟧ sem tocar em HTML", () => {
    expect(partirMarcas("o ⟦hospital⟧ está ⟦parado⟧")).toEqual([
      { texto: "o ", destaque: false },
      { texto: "hospital", destaque: true },
      { texto: " está ", destaque: false },
      { texto: "parado", destaque: true },
    ]);
    expect(partirMarcas("sem marca")).toEqual([{ texto: "sem marca", destaque: false }]);
    expect(partirMarcas("aberta ⟦sem fim")).toEqual([{ texto: "aberta ", destaque: false }, { texto: "sem fim", destaque: false }]);
    expect(partirMarcas("<b>x</b>")[0]!.texto).toBe("<b>x</b>");
  });
  it("duração em m:ss e h:mm:ss", () => {
    expect([duracao(45), duracao(510), duracao(3725)]).toEqual(["0:45", "8:30", "1:02:05"]);
  });
});

describe("Redes em 6 abas", () => {
  it("mostra as seis abas e troca de seção sem perder a visão geral por padrão", async () => {
    const cockpit = vi.fn(async () => falha(500, "x"));
    tela = montar();
    await renderizar(<RedesTela cliente={{ cockpit } as unknown as ClienteRedes} inteligencia={clienteInteligenciaFalso()} />);
    expect([...document.querySelectorAll("[aria-label='Seções de Redes'] [role='tab']")].map((t) => t.textContent)).toEqual(["Visão geral", "Concorrentes", "Vídeos & Roteiros", "Radar de pautas", "Imprensa", "Consultar IA"]);
    expect(aba("Visão geral").getAttribute("aria-selected")).toBe("true");
    await clicar(aba("Radar de pautas"));
    await esperar();
    expect(document.querySelector("[data-aba='radar']")).not.toBeNull();
    await clicar(aba("Consultar IA"));
    expect(document.querySelector("[data-aba='ia']")).not.toBeNull();
    expect(cockpit).toHaveBeenCalledTimes(1);
  });

  it("selo da coleta: sem nenhuma, diz isso; com data, mostra a data (e some se a consulta falhar)", async () => {
    tela = montar();
    await renderizar(<SeloUltimaColeta cliente={clienteInteligenciaFalso()} />);
    expect(document.querySelector("[data-selo-coleta]")?.textContent).toBe("Nenhuma coleta automática ainda");
    tela.desmontar();
    tela = montar();
    const comData = clienteInteligenciaFalso({ comparativo: vi.fn(async () => ok<Comparativo>({ itens: [], ultima_coleta: "2026-12-09T09:30:00Z" })) });
    await renderizar(<SeloUltimaColeta cliente={comData} />);
    expect(document.querySelector("[data-selo-coleta]")?.textContent).toContain("Última coleta automática: 09/12/2026");
    tela.desmontar();
    tela = montar();
    await renderizar(<SeloUltimaColeta cliente={clienteInteligenciaFalso({ comparativo: vi.fn(async () => falha(500, "x")) })} />);
    expect(document.querySelector("[data-selo-coleta]")).toBeNull();
  });
});

describe("aba Concorrentes", () => {
  it("sem concorrente, o estado vazio é honesto e nenhum número aparece", async () => {
    tela = montar();
    await renderizar(<AbaConcorrentes cliente={clienteInteligenciaFalso()} />);
    expect(document.querySelector("[data-vazio-concorrentes]")?.textContent).toBe(TEXTO_SEM_CONCORRENTES);
    expect(document.querySelector("table")).toBeNull();
    expect(botaoPorTexto("Adicionar concorrente")).toBeDefined();
  });

  it("só mostra '+ Adicionar' a quem pode escrever", async () => {
    tela = montar();
    await renderizar(<AbaConcorrentes cliente={clienteInteligenciaFalso({ concorrentes: vi.fn(async () => ok({ itens: [], pode_escrever: false })) })} />);
    expect(botaoPorTexto("Adicionar concorrente")).toBeUndefined();
  });

  it("perfil cadastrado e sem coleta mostra '—' e 'sem coleta', não zero", async () => {
    const c = clienteInteligenciaFalso({ comparativo: vi.fn(async () => ok<Comparativo>({ itens: [item()], ultima_coleta: null })) });
    tela = montar();
    await renderizar(<AbaConcorrentes cliente={c} />);
    const linha = document.querySelector("tr[data-origem='concorrente']")!;
    expect(linha.textContent).toContain("—");
    expect(linha.textContent).toContain("sem coleta");
    expect(document.querySelector("[data-vazio-concorrentes]")?.textContent).toContain("sem números coletados");
    expect(document.querySelector("[data-barras-seguidores]")).toBeNull();
  });

  it("tabela e barras com dado real, mandato destacado e período refeito na API", async () => {
    const itens = [
      item({ origem: "mandato", id: "m1", nome: "Mandato", handle: "costenarorj", seguidores: SEG(12_000, 500, 4.3), visualizacoes: 90_000, interacoes: 3000, publicacoes: 12, ultimo_dia: "2026-12-08" }),
      item({ seguidores: SEG(6000, -100, -1.6) }),
    ];
    const comparativo = vi.fn(async () => ok<Comparativo>({ itens, ultima_coleta: "2026-12-09T09:00:00Z" }));
    tela = montar();
    await renderizar(<AbaConcorrentes cliente={clienteInteligenciaFalso({ comparativo })} />);
    const mandato = document.querySelector("tr[data-origem='mandato']")!;
    expect(mandato.textContent).toContain("Mandato");
    expect(mandato.textContent).toContain("12 mil");
    expect(mandato.textContent).toContain("+4,3%");
    expect(document.querySelector("tr[data-origem='concorrente']")?.textContent).toContain("-1,6%");
    expect(document.querySelectorAll("[data-barras-seguidores] svg")).toHaveLength(2);
    expect(document.body.textContent).toContain("Última coleta automática: 09/12/2026");
    await clicar(aba("90 dias"));
    expect(comparativo).toHaveBeenLastCalledWith("90", expect.anything());
  });

  it("barras: a largura é a razão sobre o maior valor informado", async () => {
    tela = montar();
    await renderizar(<BarrasDeSeguidores itens={[item({ id: "a", seguidores: SEG(100) }), item({ id: "b", seguidores: SEG(50) }), item({ id: "c", seguidores: SEG(null) })]} />);
    const larguras = [...document.querySelectorAll("[data-barras-seguidores] rect")].map((r) => Number(r.getAttribute("width")));
    expect(larguras).toEqual([100, 50]);
  });

  it("adicionar concorrente valida, envia e recarrega", async () => {
    const criarConcorrente = vi.fn(async () => ok({ id: "n1", nome: "Novo", partido_ou_cargo: null, rede: "instagram", handle: "novo.perfil", url_perfil: null, notas: null, ativo: true }));
    const comparativo = vi.fn(async () => ok<Comparativo>({ itens: [], ultima_coleta: null }));
    tela = montar();
    await renderizar(<AbaConcorrentes cliente={clienteInteligenciaFalso({ criarConcorrente, comparativo })} />);
    await clicar(botaoPorTexto("Adicionar concorrente"));
    const dialogo = document.querySelector("dialog")!;
    await clicar([...dialogo.querySelectorAll("button")].find((b) => b.textContent === "Adicionar"));
    expect(criarConcorrente).not.toHaveBeenCalled();
    expect(dialogo.textContent).toContain("Informe o nome.");
    await digitar(dialogo.querySelector("input[maxlength='120']"), "Novo");
    await digitar([...dialogo.querySelectorAll("input")].find((i) => i.id.endsWith("handle")), "@novo.perfil");
    await digitar([...dialogo.querySelectorAll("input")].find((i) => i.id.endsWith("url")), "http://inseguro.invalid");
    await clicar([...dialogo.querySelectorAll("button")].find((b) => b.textContent === "Adicionar"));
    expect(dialogo.textContent).toContain("https://");
    await digitar([...dialogo.querySelectorAll("input")].find((i) => i.id.endsWith("url")), "");
    await clicar([...dialogo.querySelectorAll("button")].find((b) => b.textContent === "Adicionar"));
    expect(criarConcorrente).toHaveBeenCalledWith({ nome: "Novo", rede: "instagram", handle: "novo.perfil" });
    expect(comparativo.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("aba Vídeos & Roteiros", () => {
  const lista = (itens: Video[], extra: Partial<ListaVideos> = {}) => vi.fn(async () => ok<ListaVideos>({ itens, total: itens.length, pode_escrever: true, marcas: ["⟦", "⟧"], ...extra }));

  it("acervo vazio: estado honesto, sem cartão de padrões", async () => {
    tela = montar();
    await renderizar(<AbaVideos cliente={clienteInteligenciaFalso()} />);
    expect(document.querySelector("[data-vazio-videos]")?.textContent).toBe(TEXTO_SEM_VIDEOS);
    expect(document.querySelector("[data-padroes]")).toBeNull();
  });

  it("lista com trecho da busca destacado em <mark> (texto puro) e filtros refeitos na API", async () => {
    const videos = lista([video({ trecho: "o ⟦hospital⟧ <b>parado</b>" })]);
    tela = montar();
    await renderizar(<AbaVideos cliente={clienteInteligenciaFalso({ videos })} />);
    const trecho = document.querySelector("[data-trecho]")!;
    expect(trecho.querySelector("mark")?.textContent).toBe("hospital");
    expect(trecho.querySelector("b")).toBeNull(); // o "<b>" vem como texto, nunca vira elemento
    expect(trecho.textContent).toContain("<b>parado</b>");
    await digitar(document.querySelector("input[type='search']"), "hospital");
    await clicar(botaoPorTexto("Buscar"));
    expect(videos).toHaveBeenLastCalledWith(expect.objectContaining({ q: "hospital" }), expect.anything());
    await clicar(aba("Concorrentes"));
    expect(videos).toHaveBeenLastCalledWith(expect.objectContaining({ origem: "concorrentes" }), expect.anything());
  });

  it("o <dl> de cada vídeo tem dt e dd como filhos diretos do grupo; a dica fica dentro do dd", async () => {
    tela = montar();
    await renderizar(<AbaVideos cliente={clienteInteligenciaFalso({ videos: lista([video()]) })} />);
    const grupos = [...document.querySelectorAll("[data-video='v1'] dl > div")];
    expect(grupos).toHaveLength(3);
    for (const g of grupos) expect([...g.children].map((f) => f.tagName)).toEqual(["DT", "DD"]);
    expect(grupos[0]?.querySelector("dd [tabindex='0'] span")?.textContent).not.toBe("");
  });

  it("mostra '—' no que a fonte não trouxe e os padrões só com cobertura real", async () => {
    const padroes = vi.fn(async () =>
      ok({
        cobertura: { total: 3, com_transcricao: 1, classificados: 2, com_views: 2 },
        por_formato: [{ formato: "fiscalizacao" as const, videos: 2, media_visualizacoes: 5000, media_engajamento: 4.2 }],
        duracao_top: { media_segundos: 90, videos: 2 },
        temas: [{ tema: "Saúde", videos: 2, media_visualizacoes: 5000 }],
        ganchos: [{ id: "v1", titulo: "T", gancho_abertura: "Gancho campeão", visualizacoes: 9000, rede: "youtube" as const }],
      }),
    );
    const sem = video({ id: "v2", visualizacoes: null, engajamento: null, duracao_segundos: null, transcricao_status: "indisponivel", formato_roteiro: null });
    tela = montar();
    await renderizar(<AbaVideos cliente={clienteInteligenciaFalso({ videos: lista([sem]), padroes })} />);
    const cartao = document.querySelector("[data-video='v2']")!;
    expect(cartao.textContent).toContain("Sem legenda");
    expect(cartao.textContent?.match(/—/g)).toHaveLength(3);
    const p = document.querySelector("[data-padroes]")!;
    expect(p.textContent).toContain("Fiscalização");
    expect(p.textContent).toContain("1:30");
    expect(p.textContent).toContain("3 vídeos");
    expect(p.textContent).toContain("1 com transcrição");
    expect(p.textContent).toContain("Gancho campeão");
  });

  it("gaveta: gancho em destaque, transcrição, copiar e salvar anotações", async () => {
    const escrever = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: escrever }, configurable: true });
    const editarVideo = vi.fn(async () => ok({}));
    const videoDet = vi.fn(async () => ok(detalhe()));
    tela = montar();
    await renderizar(<AbaVideos cliente={clienteInteligenciaFalso({ videos: lista([video()]), video: videoDet, editarVideo })} />);
    await clicar(botaoPorTexto("Abrir"));
    await esperar();
    const gaveta = document.querySelector("dialog")!;
    expect(videoDet).toHaveBeenCalledWith("v1");
    expect(gaveta.querySelector("[data-gancho]")?.textContent).toContain("Você sabia que o hospital está parado?");
    expect(gaveta.querySelector("[data-transcricao]")?.textContent).toContain("Linha dois da fala.");
    expect(gaveta.querySelector("a[href='https://exemplo.invalid/v/1']")?.getAttribute("rel")).toContain("noopener");
    await clicar(botaoPorTexto("Copiar transcrição", gaveta));
    expect(escrever).toHaveBeenCalledWith("Linha um da fala.\nLinha dois da fala.");
    await digitar(gaveta.querySelector("textarea[id$='notas']"), "Abrir com a pergunta e cortar para a prova.");
    await clicar(botaoPorTexto("Salvar anotações", gaveta));
    expect(editarVideo).toHaveBeenCalledWith("v1", {
      gancho_abertura: "Você sabia que o hospital está parado?",
      tema_principal: "Saúde",
      formato_roteiro: "fiscalizacao",
      notas_roteiro: "Abrir com a pergunta e cortar para a prova.",
    });
  });

  it("gaveta sem permissão de escrita não mostra o formulário; sem transcrição não inventa texto", async () => {
    const videoDet = vi.fn(async () => ok(detalhe({ pode_escrever: false, transcricao_texto: null, transcricao_status: "indisponivel", gancho_abertura: null })));
    tela = montar();
    await renderizar(<AbaVideos cliente={clienteInteligenciaFalso({ videos: lista([video()]), video: videoDet })} />);
    await clicar(botaoPorTexto("Abrir"));
    await esperar();
    const gaveta = document.querySelector("dialog")!;
    expect(gaveta.querySelector("form")).toBeNull();
    expect(gaveta.querySelector("[data-transcricao]")).toBeNull();
    expect(gaveta.textContent).toContain("Ainda sem gancho registrado.");
    expect(botaoPorTexto("Copiar transcrição", gaveta)).toBeUndefined();
  });
});

describe("aba Radar de pautas", () => {
  const pautas = (itens: Pauta[], extra: Partial<ListaPautas> = {}) => vi.fn(async () => ok<ListaPautas>({ itens, ultima_coleta: null, pode_escrever: true, ...extra }));
  const recorte = (nome: string) => [...document.querySelectorAll("[role='tablist'][aria-label='Situação das pautas'] [role='tab']")].find((t) => t.textContent?.includes(nome));
  const menu = async (id: string) => clicar(document.querySelector(`[data-pauta='${id}'] button[aria-label='Mais ações da pauta']`));
  const itemMenu = (texto: string) => [...document.querySelectorAll("ul[aria-label='Mais ações da pauta'] button")].find((b) => b.textContent?.includes(texto));
  const marcar = async (el: Element | null | undefined) => clicar(el);

  it("sem pauta: estado vazio honesto", async () => {
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso()} />);
    expect(document.querySelector("[data-vazio-radar]")?.textContent).toBe(TEXTO_SEM_PAUTAS);
  });

  it("filtra por categoria na API e só vira link a fonte com https://", async () => {
    const f = pautas([pauta(), pauta({ id: "p2", titulo: "Pauta com link ruim", fonte_url: "javascript:alert(1)" })]);
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: f })} />);
    expect(document.querySelectorAll("a[href='https://exemplo.invalid/materia']")).toHaveLength(1);
    expect(document.querySelector("[data-pauta='p2'] a[href^='javascript']")).toBeNull();
    await clicar([...document.querySelectorAll("button[aria-pressed]")].find((b) => b.textContent === "Saúde"));
    expect(f).toHaveBeenLastCalledWith("saude", expect.anything());
  });

  it("recortes por situação com contagem em tabular-nums e busca sem acento", async () => {
    const f = pautas([pauta(), pauta({ id: "p2", titulo: "Ônibus lotado na Baixada", status: "em_pauta" }), pauta({ id: "p3", titulo: "Arquivada antiga", status: "arquivada" })]);
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: f })} />);
    expect(document.querySelectorAll("[data-pauta]")).toHaveLength(1);
    expect(recorte("Novas")?.textContent).toContain("1");
    await clicar(recorte("Em pauta"));
    expect(document.querySelector("[data-pauta='p2']")).not.toBeNull();
    expect(document.querySelector("[data-pauta='p1']")).toBeNull();
    await digitar(document.querySelector("input[aria-label='Buscar nas pautas']"), "onibus");
    expect(document.querySelectorAll("[data-pauta]")).toHaveLength(1);
    await digitar(document.querySelector("input[aria-label='Buscar nas pautas']"), "zzz");
    expect(document.querySelector("[data-vazio-recorte]")?.textContent).toBe("Nenhuma pauta combina com a busca.");
  });

  it("virar demanda cria o card uma vez e recarrega; quem não escreve não vê o botão", async () => {
    const virarDemanda = vi.fn(async () => ok({ pauta: pauta({ status: "virou_card", tarefa_id: "t1" }), card_id: "t1", href: "#/mesa/card/t1" }));
    const f = pautas([pauta()]);
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: f, virarDemanda })} />);
    await clicar(botaoPorTexto("Virar demanda no Flow30"));
    expect(virarDemanda).toHaveBeenCalledWith("p1");
    expect(f.mock.calls.length).toBeGreaterThanOrEqual(2);
    tela.desmontar();
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: pautas([pauta()], { pode_escrever: false }) })} />);
    expect(botaoPorTexto("Virar demanda no Flow30")).toBeUndefined();
    expect(document.querySelector("input[type='checkbox']")).toBeNull();
    expect(document.querySelector("[data-barra-lote]")).toBeNull();
    await menu("p1");
    expect(itemMenu("Copiar resumo WhatsApp")).toBeDefined();
    expect(itemMenu("Apagar")).toBeUndefined();
    expect(itemMenu("Arquivar")).toBeUndefined();
  });

  it("pauta que já virou demanda aponta para o card e não oferece virar de novo", async () => {
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: pautas([pauta({ status: "virou_card", tarefa_id: "t9" })]) })} />);
    await clicar(recorte("Virou demanda"));
    expect(botaoPorTexto("Virar demanda no Flow30")).toBeUndefined();
    expect(document.querySelector("a[href='#/mesa/card/t9']")).not.toBeNull();
  });

  it("copiar resumo monta o texto do WhatsApp (título, resumo, fonte, link; com leitura, tópicos)", async () => {
    expect(resumoParaWhatsapp(pauta())).toBe("*Alerj discute fiscalização de hospitais*\nResumo da matéria de teste.\nFonte: G1 Rio\nhttps://exemplo.invalid/materia");
    expect(resumoParaWhatsapp(pauta({ resumo: null, fonte_url: "http://x.invalid" }))).toBe("*Alerj discute fiscalização de hospitais*\nFonte: G1 Rio");
    expect(resumoParaWhatsapp(pauta({ resumo_ia: "- Um\n- Dois" }))).toBe("*Alerj discute fiscalização de hospitais*\n• Um\n• Dois\nFonte: G1 Rio\nhttps://exemplo.invalid/materia");
    const escrever = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: escrever }, configurable: true });
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: pautas([pauta()]) })} />);
    await menu("p1");
    await clicar(itemMenu("Copiar resumo WhatsApp"));
    expect(escrever).toHaveBeenCalledWith(resumoParaWhatsapp(pauta()));
  });

  it("marcar em pauta e arquivar (menu •••) mandam o status certo; o menu fecha com Esc", async () => {
    const statusPauta = vi.fn(async () => ok(pauta()));
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: pautas([pauta()]), statusPauta })} />);
    await menu("p1");
    await clicar(itemMenu("Marcar em pauta"));
    expect(statusPauta).toHaveBeenLastCalledWith("p1", "em_pauta");
    await menu("p1");
    await clicar(itemMenu("Arquivar"));
    expect(statusPauta).toHaveBeenLastCalledWith("p1", "arquivada");
    await menu("p1");
    expect(itemMenu("Apagar")).toBeDefined();
    await act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector("ul[aria-label='Mais ações da pauta']")).toBeNull();
  });

  it("selo Alta/Média/Baixa traz a nota em tabular-nums e a dica lista os motivos", async () => {
    vi.useFakeTimers();
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: pautas([pauta(), pauta({ id: "p2", relevancia_score: 45, relevancia_motivos: [] }), pauta({ id: "p3", relevancia_score: 20 })]) })} />);
    expect([...document.querySelectorAll("[data-relevancia]")].map((e) => e.getAttribute("data-relevancia"))).toEqual(["alta", "media", "baixa"]);
    const selo = document.querySelector<HTMLElement>("[data-pauta='p1'] [data-relevancia]")!;
    expect(selo.textContent).toBe("Alta80");
    expect(selo.querySelector(".tabular-nums")?.textContent).toBe("80");
    await act(async () => void selo.dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
    await act(async () => void vi.advanceTimersByTime(300));
    expect(document.querySelector("[role='tooltip']")?.textContent).toContain("+30 ALERJ \u00b7 +15 Saúde \u00b7 +10 Publicada hoje");
    vi.useRealTimers();
  });

  it("selecionar todas, barra em lote (marcar em pauta, arquivar) e limpar seleção", async () => {
    const loteAcao = vi.fn(async () => ok({ acao: "em_pauta" as const, pedidas: 2, afetadas: 2 }));
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: pautas([pauta(), pauta({ id: "p2", titulo: "Outra pauta" })]), loteAcao })} />);
    expect(document.querySelector("[data-barra-lote]")).toBeNull();
    const todas = document.querySelector<HTMLInputElement>("label input[type='checkbox']")!;
    await marcar(todas);
    expect(document.querySelector("[data-contagem-selecao]")?.textContent).toBe("(2/2)");
    expect(document.querySelector("[data-barra-lote]")?.textContent).toContain("2 selecionadas");
    await clicar(botaoPorTexto("Limpar seleção"));
    expect(document.querySelector("[data-barra-lote]")).toBeNull();
    await marcar(document.querySelector("[data-pauta='p1'] input[type='checkbox']"));
    expect(document.querySelector("[data-barra-lote]")?.textContent).toContain("1 selecionada");
    await marcar(document.querySelector("[data-pauta='p2'] input[type='checkbox']"));
    await clicar(botaoPorTexto("Marcar em pauta", document.querySelector("[data-barra-lote]")!));
    expect(loteAcao).toHaveBeenCalledWith("em_pauta", ["p1", "p2"]);
    expect(document.querySelector("[data-barra-lote]")).toBeNull();
    await marcar(document.querySelector("[data-pauta='p1'] input[type='checkbox']"));
    await clicar(botaoPorTexto("Arquivar", document.querySelector("[data-barra-lote]")!));
    expect(loteAcao).toHaveBeenLastCalledWith("arquivar", ["p1"]);
  });

  it("apagar selecionadas pede confirmação (Dialog) e só apaga ao confirmar; cancelar não chama a API", async () => {
    const loteAcao = vi.fn(async () => ok({ acao: "apagar" as const, pedidas: 2, afetadas: 2 }));
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: pautas([pauta(), pauta({ id: "p2", titulo: "Outra pauta" })]), loteAcao })} />);
    await marcar(document.querySelector("label input[type='checkbox']"));
    await clicar(botaoPorTexto("Apagar selecionadas"));
    const dialogo = [...document.querySelectorAll("dialog")].find((d) => d.textContent?.includes("Apagar 2 pautas?"))!;
    expect(dialogo).toBeDefined();
    expect(dialogo.textContent).toContain("permanente");
    await clicar(botaoPorTexto("Cancelar", dialogo));
    expect(loteAcao).not.toHaveBeenCalled();
    await clicar(botaoPorTexto("Apagar selecionadas"));
    await clicar(botaoPorTexto("Apagar de vez"));
    expect(loteAcao).toHaveBeenCalledWith("apagar", ["p1", "p2"]);
  });

  it("apagar uma pauta pelo menu ••• passa pela mesma confirmação; sem permissão o servidor nega e a tela avisa", async () => {
    const loteAcao = vi.fn(async () => falha(403, "sem_permissao"));
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: pautas([pauta()]), loteAcao })} />);
    await menu("p1");
    await clicar(itemMenu("Apagar"));
    expect(document.body.textContent).toContain("Apagar esta pauta?");
    await clicar(botaoPorTexto("Apagar de vez"));
    expect(loteAcao).toHaveBeenCalledWith("apagar", ["p1"]);
    expect(document.body.textContent).toContain("Sem permissão para esta ação");
  });

  it("resumo em tópicos e o indicador de matéria lida; leitura rápida mostra o texto puro e lê a matéria sob demanda", async () => {
    const lida = pauta({ resumo_ia: "- Primeiro ponto\n- Segundo ponto\n- Terceiro ponto", extracao_status: "ok", tem_texto: true });
    const abrirPauta = vi.fn(async () => ok({ ...lida, texto_extraido: "Parágrafo um.\n\n<b>não é HTML</b>" }));
    const enriquecerPauta = vi.fn(async () => ok({ ...lida, texto_extraido: "Texto novo." }));
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: pautas([lida]), abrirPauta, enriquecerPauta })} />);
    const cartao = document.querySelector("[data-pauta='p1']")!;
    expect([...cartao.querySelectorAll("ul[aria-label='Resumo da matéria'] li")].map((l) => l.textContent)).toEqual(["Primeiro ponto", "Segundo ponto", "Terceiro ponto"]);
    expect(cartao.querySelector("[data-leitura='ok']")?.textContent).toBe("Matéria lida");
    await clicar(botaoPorTexto("Leitura rápida", cartao));
    expect(abrirPauta).toHaveBeenCalledWith("p1");
    const texto = document.querySelector("[data-texto-extraido]")!;
    expect(texto.textContent).toContain("<b>não é HTML</b>");
    expect(texto.querySelector("b")).toBeNull();
    await clicar(botaoPorTexto("Ler a matéria agora"));
    expect(enriquecerPauta).toHaveBeenCalledWith("p1");
    expect(document.querySelector("[data-texto-extraido]")?.textContent).toBe("Texto novo.");
  });

  it("sem leitura: diz que usa só o resumo do feed e não inventa tópicos", async () => {
    tela = montar();
    await renderizar(<AbaRadar cliente={clienteInteligenciaFalso({ pautas: pautas([pauta({ extracao_status: "falhou" })]) })} />);
    const cartao = document.querySelector("[data-pauta='p1']")!;
    expect(cartao.querySelector("[data-leitura='falhou']")?.textContent).toBe("Só o resumo do feed");
    expect(cartao.querySelector("ul[aria-label='Resumo da matéria']")).toBeNull();
  });
});

describe("aba Consultar IA", () => {
  const resposta = (p: Partial<RespostaIa> = {}): RespostaIa => ({ modo: "local", intencao: "pautas", resposta: "Linha 1\n<b>Linha 2</b>", fontes: [{ tipo: "pauta", rotulo: "G1 Rio: Alerj discute" }], aviso: null, ...p });

  it("atalhos prontos disparam a consulta e a resposta local indica a origem e cita as fontes", async () => {
    const consultarIa = vi.fn(async () => ok(resposta()));
    tela = montar();
    await renderizar(<AbaIa cliente={clienteInteligenciaFalso({ consultarIa })} />);
    expect(document.querySelectorAll("[role='group'] button")).toHaveLength(ATALHOS_IA.length);
    await clicar(botaoPorTexto(ATALHOS_IA[0]));
    expect(consultarIa).toHaveBeenCalledWith(ATALHOS_IA[0]);
    const r = document.querySelector("[data-resposta-ia]")!;
    expect(r.querySelector("[data-modo-ia]")?.textContent).toBe("Modo local (dados do banco)");
    expect(r.textContent).toContain("G1 Rio: Alerj discute");
    expect(r.querySelector("b")).toBeNull(); // a resposta é texto puro
    expect(r.textContent).toContain("<b>Linha 2</b>");
  });

  it("LLM conectado e LLM indisponível aparecem com o rótulo certo", async () => {
    const consultarIa = vi.fn(async () => ok(resposta({ modo: "llm" })));
    tela = montar();
    await renderizar(<AbaIa cliente={clienteInteligenciaFalso({ consultarIa })} />);
    await digitar(document.querySelector("textarea"), "Compare os perfis");
    await clicar(botaoPorTexto("Perguntar"));
    expect(document.querySelector("[data-modo-ia]")?.textContent).toBe("LLM conectado");
    tela.desmontar();
    tela = montar();
    const caiu = vi.fn(async () => ok(resposta({ aviso: "llm_indisponivel" })));
    await renderizar(<AbaIa cliente={clienteInteligenciaFalso({ consultarIa: caiu })} />);
    await digitar(document.querySelector("textarea"), "Compare os perfis");
    await clicar(botaoPorTexto("Perguntar"));
    expect(document.body.textContent).toContain("LLM indisponível: resposta local");
  });

  it("pergunta curta não chama a API; falha do servidor vira mensagem sem jargão", async () => {
    const consultarIa = vi.fn(async () => falha(403, "proibido"));
    tela = montar();
    await renderizar(<AbaIa cliente={clienteInteligenciaFalso({ consultarIa })} />);
    await digitar(document.querySelector("textarea"), "oi");
    await clicar(botaoPorTexto("Perguntar"));
    expect(consultarIa).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("pelo menos 3 letras");
    await digitar(document.querySelector("textarea"), "Compare os perfis");
    await clicar(botaoPorTexto("Perguntar"));
    expect(document.body.textContent).toContain("Sem permissão");
    expect(document.querySelector("[data-resposta-ia]")).toBeNull();
  });
});
