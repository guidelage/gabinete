// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import type { CanalDoCockpit, Cockpit, ClienteRedes, PublicacaoDoRanking, Somas } from "./api";
import { compacto, ehLinkSeguro, exato, pct, pctComSinal, pontos } from "./formato";
import { lerContador, mensagemDoRegistro } from "./RegistrarDialogo";
import { clienteInteligenciaFalso } from "./teste-inteligencia";
import { RedesTela, visaoDoCockpit } from "./RedesTela";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const ZERO: Somas = { impressoes: 0, alcance: 0, visualizacoes: 0, interacoes: 0, cliques: 0 };
const SEM_VAR = { impressoes: null, alcance: null, visualizacoes: null, interacoes: null, cliques: null };
const SEG_VAZIO = { atual: null, inicio: null, variacao: null, variacao_pct: null };

function canal(rede: CanalDoCockpit["rede"], p: Partial<CanalDoCockpit> = {}): CanalDoCockpit {
  return {
    id: `c-${rede}`,
    rede,
    nome: { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", x: "X" }[rede],
    handle: null,
    url: null,
    ativo: true,
    ultimo_dia: null,
    seguidores: SEG_VAZIO,
    atual: ZERO,
    anterior: ZERO,
    variacao: SEM_VAR,
    engajamento: null,
    engajamento_anterior: null,
    serie: [],
    ...p,
  };
}

const ig = canal("instagram", {
  handle: "meu.perfil",
  url: "https://exemplo.invalid/ig",
  ultimo_dia: "2026-12-08",
  seguidores: { atual: 1100, inicio: 1000, variacao: 100, variacao_pct: 10 },
  atual: { impressoes: 1500, alcance: 800, visualizacoes: 0, interacoes: 60, cliques: 5 },
  anterior: { impressoes: 750, alcance: 400, visualizacoes: 0, interacoes: 20, cliques: 0 },
  variacao: { impressoes: 100, alcance: 100, visualizacoes: null, interacoes: 200, cliques: null },
  engajamento: 7.5,
  engajamento_anterior: 5,
  serie: [
    { data: "2026-12-05", seguidores: 1080, impressoes: 500, alcance: 300, visualizacoes: 0, interacoes: 10, cliques: 0 },
    { data: "2026-12-08", seguidores: 1100, impressoes: 1000, alcance: 500, visualizacoes: 0, interacoes: 50, cliques: 5 },
  ],
});
const tk = canal("tiktok", {
  ultimo_dia: "2026-12-07",
  seguidores: { atual: 200, inicio: 200, variacao: 0, variacao_pct: 0 },
  atual: { impressoes: 500_000, alcance: 100, visualizacoes: 0, interacoes: 25, cliques: 0 },
  engajamento: 25,
  serie: [
    { data: "2026-12-06", seguidores: 200, impressoes: 100, alcance: 50, visualizacoes: 0, interacoes: 5, cliques: 0 },
    { data: "2026-12-07", seguidores: 200, impressoes: 200, alcance: 50, visualizacoes: 0, interacoes: 20, cliques: 0 },
  ],
});

function pub(p: Partial<PublicacaoDoRanking>): PublicacaoDoRanking {
  return {
    id: "p1", rede: "instagram", titulo: "Reels campeão", formato: "reels", publicado_em: "2026-12-07T15:00:00Z",
    impressoes: 9000, alcance: 5000, curtidas: 400, comentarios: 50, compartilhamentos: 30, salvamentos: 20,
    url_externa: "https://exemplo.invalid/p/1", interacoes: 500, engajamento: 10, ...p,
  };
}

const COCKPIT: Cockpit = {
  dias: 30,
  periodo: { inicio: "2026-11-09", fim: "2026-12-08", anterior_inicio: "2026-10-10" },
  atualizado_em: "2026-12-08T15:30:00Z",
  canais: [ig, canal("tiktok", tk), canal("x"), canal("youtube")].map((c, i) => (i === 1 ? tk : c)),
  total: {
    atual: { impressoes: 501_500, alcance: 900, visualizacoes: 0, interacoes: 85, cliques: 5 },
    anterior: { impressoes: 750, alcance: 400, visualizacoes: 0, interacoes: 20, cliques: 0 },
    variacao: { impressoes: 66_766.7, alcance: 125, visualizacoes: null, interacoes: 325, cliques: null },
    engajamento: 9.4,
    engajamento_anterior: 5,
    seguidores: { atual: 1300, inicio: 1200, variacao: 100, variacao_pct: 8.3 },
    serie: [
      { data: "2026-12-05", seguidores: 1080, impressoes: 500, alcance: 300, visualizacoes: 0, interacoes: 10, cliques: 0 },
      { data: "2026-12-08", seguidores: 1300, impressoes: 1000, alcance: 500, visualizacoes: 0, interacoes: 50, cliques: 5 },
    ],
  },
  ranking: [
    pub({}),
    pub({ id: "p2", titulo: "Vídeo do TikTok", rede: "tiktok", formato: "video", interacoes: 250, engajamento: 5, url_externa: "http://inseguro.invalid" }),
    pub({ id: "p3", titulo: "Post do X", rede: "x", formato: "post", interacoes: 100, engajamento: null, url_externa: null }),
  ],
  pode_escrever: true,
};

const VAZIO: Cockpit = {
  ...COCKPIT,
  atualizado_em: null,
  canais: ["instagram", "tiktok", "youtube", "x"].map((r) => canal(r as CanalDoCockpit["rede"])),
  total: { atual: ZERO, anterior: ZERO, variacao: SEM_VAR, engajamento: null, engajamento_anterior: null, seguidores: SEG_VAZIO, serie: [] },
  ranking: [],
  pode_escrever: false,
};

function cliente(c: Cockpit = COCKPIT) {
  return {
    cockpit: vi.fn(async (dias: number) => ok({ ...c, dias } as Cockpit)),
    registrarMetrica: vi.fn(async () => ok({ rede: "instagram" })),
    registrarPublicacao: vi.fn(async () => ok({ rede: "instagram" })),
  } satisfies Record<string, unknown> as unknown as ClienteRedes & Record<"cockpit" | "registrarMetrica" | "registrarPublicacao", ReturnType<typeof vi.fn>>;
}

const grupo = (nome: string) => document.querySelector(`[aria-label="${nome}"]`) as HTMLElement;
const botaoDe = (raiz: ParentNode, texto: string) => [...raiz.querySelectorAll("button")].find((b) => b.textContent?.trim() === texto);
const campo = (rotulo: string) => {
  const l = [...document.querySelectorAll("label")].find((x) => x.textContent === rotulo);
  return document.getElementById(l?.htmlFor ?? "") as HTMLInputElement;
};
async function enviarForm() {
  const f = document.querySelector("dialog form") as HTMLFormElement;
  await act(async () => f.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await esperar();
}

describe("formatação pt-BR", () => {
  it("compacta com valor exato à parte", () => {
    expect([compacto(999), compacto(1200), compacto(3_400_000), compacto(2_000_000_000), compacto(0)]).toEqual(["999", "1,2 mil", "3,4 mi", "2 bi", "0"]);
    expect(exato(1234567)).toBe("1.234.567");
    expect(pct(7.5)).toBe("7,5%");
    expect(pctComSinal(12.5)).toBe("+12,5%");
    expect(pctComSinal(-3)).toBe("-3,0%");
    expect(pontos(1.2)).toBe("+1,2 p.p.");
  });
  it("só https vira link", () => {
    expect(ehLinkSeguro("https://a.invalid/x")).toBe(true);
    for (const u of ["http://a.invalid", "javascript:alert(1)", null, "https://a b"]) expect(ehLinkSeguro(u)).toBe(false);
  });
  it("lê contadores inteiros e recusa o resto", () => {
    expect(lerContador("12")).toBe(12);
    expect(lerContador("")).toBe(0);
    expect(lerContador("", true)).toBeNull();
    for (const t of ["-1", "1,5", "abc", "99999999999999"]) expect(lerContador(t)).toBeNull();
  });
  it("mensagens de erro do registro", () => {
    expect(mensagemDoRegistro({ status: 403, codigo: "acesso negado" })).toContain("Sem permissão");
    expect(mensagemDoRegistro({ status: 422, codigo: "data_futura" })).toContain("futura");
    expect(mensagemDoRegistro({ status: 422, codigo: "url_invalida" })).toContain("https://");
  });
  it("a visão por rede vem do canal; sem canal ou sem registro, sem dados", () => {
    expect(visaoDoCockpit(COCKPIT, "instagram").atual.impressoes).toBe(1500);
    expect(visaoDoCockpit(COCKPIT, "x").comDados).toBe(false);
    expect(visaoDoCockpit(COCKPIT, "todas").comDados).toBe(true);
  });
});

describe("RedesTela", () => {
  it("carrega o cockpit de 30 dias e mostra os 4 KPIs com o card invertido protagonista", async () => {
    const c = cliente();
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={c} />);
    expect(c.cockpit.mock.calls[0]?.[0]).toBe(30);
    const kpis = grupo("Indicadores das redes");
    expect(kpis.children).toHaveLength(4);
    const invertido = kpis.querySelector('[data-cartao="invertido"]') as HTMLElement;
    expect(invertido.textContent).toContain("Impressões totais");
    expect(invertido.textContent).toContain("501,5 mil");
    expect(invertido.querySelector('[aria-label="501.500 impressões"]')).not.toBeNull();
    expect(invertido.querySelector('svg[data-micro="sparkline"]')).not.toBeNull();
    expect(invertido.querySelector('[data-variacao="alta"]')?.textContent).toContain("+66.766,7%");
    expect(kpis.textContent).toContain("Alcance total");
    expect(kpis.textContent).toContain("1,3 mil");
    expect(kpis.textContent).toContain("+100 (+8,3%)");
    expect(kpis.textContent).toContain("9,4%");
    expect(kpis.textContent).toContain("+4,4 p.p.");
    expect(tela.caixa.textContent).toContain("Atualizado em");
    expect(tela.caixa.textContent).not.toContain("Sem dados reais ainda");
  });

  it("tabela comparativa com rede, @handle, barra segmentada, sparkline e rodapé agregador", async () => {
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={cliente()} />);
    const linhas = [...document.querySelectorAll("tbody tr")];
    expect(linhas.map((l) => l.getAttribute("data-rede"))).toEqual(["instagram", "tiktok", "x", "youtube"]);
    const li = linhas[0] as HTMLElement;
    expect(li.textContent).toContain("@meu.perfil");
    expect(li.querySelector('a[href="https://exemplo.invalid/ig"]')?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(li.textContent).toContain("7,5%");
    expect(li.querySelector('svg[data-micro="barra-segmentada-rede"] rect[data-cheio="true"]')).toBeNull(); // 0,3% das impressões
    expect(linhas[1]?.querySelectorAll('svg[data-micro="barra-segmentada-rede"] rect[data-cheio="true"]')).toHaveLength(10);
    expect(linhas[1]?.querySelector('svg[data-micro="barra-segmentada-rede"] rect[class*="fill-serie-tiktok"]')).not.toBeNull();
    expect(li.querySelector('svg[data-micro="sparkline"]')).not.toBeNull();
    expect(linhas[2]?.textContent).toContain("Handle a definir");
    expect(linhas[2]?.textContent).toContain("Sem registro");
    const rodape = document.querySelector('tfoot [data-linha="total"]') as HTMLElement;
    expect(rodape.textContent).toContain("Total das redes");
    expect(rodape.textContent).toContain("501,5 mil");
    for (const th of document.querySelectorAll("th")) expect(th.getAttribute("scope")).toMatch(/col|row/);
  });

  it("trocar o período refaz o GET, e a resposta antiga não sobrescreve a nova", async () => {
    const c = cliente();
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={c} />);
    await clicar(botaoDe(grupo("Período"), "7 dias"));
    expect(c.cockpit.mock.calls.map((x) => x[0])).toEqual([30, 7]);
    expect(botaoDe(grupo("Período"), "7 dias")?.getAttribute("aria-selected")).toBe("true");
    expect(c.cockpit.mock.calls[1]?.[1]).toBeInstanceOf(AbortSignal);
    expect((c.cockpit.mock.calls[0]?.[1] as AbortSignal).aborted).toBe(true);
  });

  it("filtro por rede troca os KPIs para a rede e filtra o ranking", async () => {
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={cliente()} />);
    await clicar(botaoDe(grupo("Filtrar por rede"), "Instagram"));
    const kpis = grupo("Indicadores das redes");
    expect(kpis.textContent).toContain("1,5 mil");
    expect(kpis.textContent).toContain("1,1 mil");
    expect(kpis.textContent).toContain("7,5%");
    const itens = [...grupo("Ranking de publicações por interações").children];
    expect(itens.map((i) => i.getAttribute("data-publicacao"))).toEqual(["p1"]);
    // Rede sem registro: nada de número inventado.
    await clicar(botaoDe(grupo("Filtrar por rede"), "YouTube"));
    expect(grupo("Indicadores das redes").textContent).toContain("Sem registro no período");
    expect(grupo("Indicadores das redes").textContent).toContain("—");
  });

  it("ranking: barras proporcionais, filtro por formato e link externo só https", async () => {
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={cliente()} />);
    const lista = grupo("Ranking de publicações por interações");
    const barras = [...lista.querySelectorAll('svg[data-micro="barra-ranking"] rect:last-child')];
    expect(barras.map((r) => r.getAttribute("width"))).toEqual(["100", "50", "20"]);
    expect(lista.textContent).toContain("500 interações");
    expect(lista.textContent).toContain("10,0% de engajamento");
    expect(lista.querySelector('a[href="https://exemplo.invalid/p/1"]')?.getAttribute("target")).toBe("_blank");
    expect(lista.querySelector('a[href^="http:"]')).toBeNull();
    await clicar(botaoDe(grupo("Filtrar publicações por formato"), "Vídeo"));
    expect([...grupo("Ranking de publicações por interações").children].map((i) => i.getAttribute("data-publicacao"))).toEqual(["p2"]);
    await clicar(botaoDe(grupo("Filtrar publicações por formato"), "Short"));
    expect(tela.caixa.textContent).toContain("Nenhuma publicação registrada no período");
  });

  it("ranking: mostra 10 e 'Ver mais' abre o resto", async () => {
    const muitos = Array.from({ length: 12 }, (_, i) => pub({ id: `m${i}`, titulo: `Post ${i}`, interacoes: 100 - i, url_externa: null }));
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={cliente({ ...COCKPIT, ranking: muitos })} />);
    expect(grupo("Ranking de publicações por interações").children).toHaveLength(10);
    await clicar(botaoDe(document.body, "Ver mais (2)"));
    expect(grupo("Ranking de publicações por interações").children).toHaveLength(12);
  });

  it("estado vazio é honesto: sem número, sem variação e com orientação", async () => {
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={cliente(VAZIO)} />);
    const texto = tela.caixa.textContent ?? "";
    expect(texto).toContain("Sem dados reais ainda — importe um CSV ou registre uma coleta");
    expect(grupo("Indicadores das redes").textContent).toContain("—");
    expect(document.querySelector("[data-variacao]")).toBeNull();
    expect(botaoDe(document.body, "Registrar métricas / post")).toBeUndefined();
  });

  it("falha mostra o erro e 'Tentar de novo' refaz o GET", async () => {
    const c = cliente();
    c.cockpit.mockResolvedValueOnce(falha(500, "http_500"));
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={c} />);
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    await clicar(botaoDe(document.body, "Tentar de novo"));
    expect(c.cockpit).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(grupo("Indicadores das redes")).not.toBeNull();
  });

  it("o botão de registrar só existe com pode_escrever", async () => {
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={cliente({ ...COCKPIT, pode_escrever: false })} />);
    expect(botaoDe(document.body, "Registrar métricas / post")).toBeUndefined();
  });

  it("não usa style= nos gráficos", async () => {
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={cliente()} />);
    expect(tela.caixa.querySelector("svg [style], svg[style]")).toBeNull(); // o style do motion só existe nos seletores
    expect(tela.caixa.querySelectorAll("svg[data-micro]").length).toBeGreaterThan(5);
  });
});

describe("RegistrarDialogo", () => {
  async function abrir(c = cliente()) {
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={c} />);
    await clicar(botaoDe(document.body, "Registrar métricas / post"));
    return c;
  }

  it("valida métricas no cliente (seguidores obrigatório, inteiros, data não futura)", async () => {
    const c = await abrir();
    expect(document.querySelector("dialog")?.hasAttribute("open")).toBe(true);
    await enviarForm();
    expect(document.querySelector("dialog")?.textContent).toContain("Seguidores (total do dia): informe um número inteiro");
    await digitar(campo("Seguidores (total do dia)"), "1000");
    await digitar(campo("Impressões do dia"), "-5");
    await enviarForm();
    expect(document.querySelector("dialog")?.textContent).toContain("Impressões do dia: informe");
    await digitar(campo("Impressões do dia"), "10");
    await digitar(campo("Data"), "2999-01-01");
    await enviarForm();
    expect(document.querySelector("dialog")?.textContent).toContain("A data não pode ser futura");
    expect(c.registrarMetrica).not.toHaveBeenCalled();
  });

  it("envia a métrica, avisa e refaz o cockpit", async () => {
    const c = await abrir();
    await digitar(campo("Rede"), "tiktok");
    await digitar(campo("Seguidores (total do dia)"), "2500");
    await digitar(campo("Impressões do dia"), "9000");
    await enviarForm();
    expect(c.registrarMetrica).toHaveBeenCalledTimes(1);
    const corpo = c.registrarMetrica.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(corpo).toMatchObject({ rede: "tiktok", seguidores: 2500, impressoes: 9000, alcance: 0, cliques: 0 });
    expect(corpo.data).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(c.cockpit).toHaveBeenCalledTimes(2);
    expect(document.querySelector("dialog")?.hasAttribute("open")).toBe(false);
  });

  it("publicação: valida título e link https, e envia com fuso", async () => {
    const c = await abrir();
    await clicar(botaoDe(document.body, "Publicação"));
    await enviarForm();
    expect(document.querySelector("dialog")?.textContent).toContain("Informe o título");
    await digitar(campo("Título"), "Reels novo");
    await digitar(campo("Link da publicação (opcional)"), "http://x.invalid");
    await enviarForm();
    expect(document.querySelector("dialog")?.textContent).toContain("precisa começar com https://");
    expect(c.registrarPublicacao).not.toHaveBeenCalled();
    await digitar(campo("Link da publicação (opcional)"), "https://x.invalid/p");
    await digitar(campo("Data e hora"), "2026-12-01T12:30");
    await digitar(campo("Curtidas"), "40");
    await enviarForm();
    const corpo = c.registrarPublicacao.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(corpo).toMatchObject({ rede: "instagram", titulo: "Reels novo", formato: "reels", curtidas: 40, url_externa: "https://x.invalid/p" });
    expect(corpo.publicado_em).toBe(new Date("2026-12-01T12:30").toISOString());
    expect(String(corpo.publicado_em)).toMatch(/Z$/);
    expect(c.cockpit).toHaveBeenCalledTimes(2);
  });

  it("erros do servidor viram mensagem em pt-BR e o diálogo continua aberto", async () => {
    const c = cliente();
    c.registrarMetrica.mockResolvedValueOnce(falha(403, "acesso negado")).mockResolvedValueOnce(falha(422, "data_futura"));
    await abrir(c);
    await digitar(campo("Seguidores (total do dia)"), "10");
    await enviarForm();
    expect(document.querySelector("dialog [role='alert']")?.textContent).toContain("Sem permissão");
    await enviarForm();
    expect(document.querySelector("dialog [role='alert']")?.textContent).toContain("não pode ser futura");
    expect(document.querySelector("dialog")?.hasAttribute("open")).toBe(true);
    expect(c.cockpit).toHaveBeenCalledTimes(1);
  });

  it("canal sem dado real mostra o estado vazio próprio, mesmo com outras redes preenchidas", async () => {
    tela = montar();
    const semTiktok = {
      ...COCKPIT,
      canais: COCKPIT.canais.map((c) => (c.rede === "tiktok" ? { ...c, ultimo_dia: null } : c)),
    };
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={cliente(semTiktok)} />);
    expect(document.querySelector("[data-vazio-redes]")).toBeNull();
    await clicar(botaoDe(document.body, "TikTok"));
    expect(document.querySelector("[data-vazio-redes]")?.textContent).toContain("Sem dados reais ainda — importe um CSV ou registre uma coleta");
  });
});
