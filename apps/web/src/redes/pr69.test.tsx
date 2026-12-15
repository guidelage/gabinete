// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clicar, esperar, montar, ok } from "../mesa/teste-apoio";
import { ehCockpit, type CanalDoCockpit, type ClienteRedes, type Cockpit, type PublicacaoDoRanking, type Somas } from "./api";
import { comentariosAmostra, metaLista, rotuloFormato } from "./formato";
import { clienteInteligenciaFalso } from "./teste-inteligencia";
import { RedesTela } from "./RedesTela";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const ZERO: Somas = { impressoes: 0, alcance: 0, visualizacoes: 0, interacoes: 0, cliques: 0 };
const SEM_VAR = { impressoes: null, alcance: null, visualizacoes: null, interacoes: null, cliques: null };
const SEG_VAZIO = { atual: null, inicio: null, variacao: null, variacao_pct: null };
const NOMES = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", x: "X" } as const;

function canal(rede: CanalDoCockpit["rede"], p: Partial<CanalDoCockpit> = {}): CanalDoCockpit {
  return {
    id: `c-${rede}`, rede, nome: NOMES[rede], handle: null, url: null, ativo: true, ultimo_dia: null, seguidores: SEG_VAZIO,
    atual: ZERO, anterior: ZERO, variacao: SEM_VAR, engajamento: null, engajamento_anterior: null, serie: [], ...p,
  };
}

// TikTok sem série privada: valem as métricas públicas das publicações coletadas.
const tiktok = canal("tiktok", {
  handle: "costenarorj",
  fonte_metricas: "publicas",
  publicacoes_no_periodo: 2,
  seguidores: { atual: 5000, inicio: 5000, variacao: 0, variacao_pct: 0 },
  atual: { ...ZERO, visualizacoes: 12_000, interacoes: 1_175 },
  anterior: { ...ZERO, visualizacoes: 4_000, interacoes: 400 },
  variacao: { ...SEM_VAR, visualizacoes: 200, interacoes: 193.8 },
  engajamento: 9.8,
  engajamento_anterior: 10,
  serie_publica: [{ data: "2026-12-05", visualizacoes: 2000, interacoes: 100 }, { data: "2026-12-10", visualizacoes: 10000, interacoes: 1075 }],
  perfil: {
    data: "2026-12-12", seguidores: 5000, seguindo: 20, total_publicacoes: 90, visualizacoes_totais_canal: null,
    curtidas_totais_perfil: 120_000, bio: "Bio", link_externo: "https://exemplo.invalid/b", verificado: true, metadados: {},
  },
});
const youtube = canal("youtube", {
  handle: "costenarorj",
  ultimo_dia: "2026-12-12",
  seguidores: { atual: 9000, inicio: 8000, variacao: 1000, variacao_pct: 12.5 },
  perfil: {
    data: "2026-12-12", seguidores: 9000, seguindo: null, total_publicacoes: 400, visualizacoes_totais_canal: 9_000_000,
    curtidas_totais_perfil: null, bio: null, link_externo: "http://inseguro.invalid", verificado: null, metadados: { pais: "BR" },
  },
});

function pub(p: Partial<PublicacaoDoRanking>): PublicacaoDoRanking {
  return {
    id: "p1", rede: "tiktok", titulo: "Vídeo campeão", formato: "video", publicado_em: "2026-12-10T15:00:00Z", impressoes: 0, alcance: 0,
    curtidas: 900, comentarios: 100, compartilhamentos: 50, salvamentos: 25, url_externa: "https://www.tiktok.com/@costenarorj/video/1",
    interacoes: 1075, engajamento: null, visualizacoes: 10_000, duracao_segundos: 42, taxa_engajamento: 10, hashtags: ["alerj", "rj"],
    descricao_completa: "Legenda completa do vídeo\nsegunda linha", thumbnail_url: "https://p16.tiktokcdn.com/capa.jpg",
    metadados_json: { musica: "som original — mandato", local: "Rio de Janeiro", marcados: ["parceiro"], fixado: true, comentarios_amostra: [{ texto: "Parabéns!", curtidas: 3 }] },
    ...p,
  };
}

const COCKPIT: Cockpit = {
  dias: 30,
  periodo: { inicio: "2026-11-09", fim: "2026-12-08", anterior_inicio: "2026-10-10" },
  atualizado_em: "2026-12-12T15:30:00Z",
  canais: [canal("instagram"), tiktok, canal("x"), youtube],
  total: {
    atual: { ...ZERO, visualizacoes: 12_000, interacoes: 1_175 }, anterior: { ...ZERO, visualizacoes: 4_000, interacoes: 400 },
    variacao: { ...SEM_VAR, visualizacoes: 200, interacoes: 193.8 }, engajamento: 9.8, engajamento_anterior: 10,
    seguidores: { atual: 14000, inicio: 13000, variacao: 1000, variacao_pct: 7.7 }, serie: [], fonte_metricas: "publicas",
    serie_publica: [{ data: "2026-12-10", visualizacoes: 12000, interacoes: 1175 }],
  },
  ranking: [
    pub({}),
    pub({ id: "p2", rede: "x", titulo: "Thread do dia", formato: "thread", url_externa: "http://inseguro.invalid", interacoes: 300, hashtags: null, descricao_completa: null, thumbnail_url: "http://inseguro.invalid/t.jpg", duracao_segundos: null, taxa_engajamento: null, metadados_json: { tipo_x: "Quote", quotes: 4, bookmarks: 9 }, compartilhamentos: 0, salvamentos: 0 }),
  ],
  pode_escrever: false,
};

function cliente(c: Cockpit = COCKPIT) {
  return {
    cockpit: vi.fn(async (dias: number) => ok({ ...c, dias } as Cockpit)),
    registrarMetrica: vi.fn(),
    registrarPublicacao: vi.fn(),
  } as unknown as ClienteRedes;
}
const grupo = (nome: string) => document.querySelector(`[aria-label="${nome}"]`) as HTMLElement;
/** O diálogo de detalhes (o de registro também existe, fechado, na tela). */
const detalhe = () => document.querySelector("[data-detalhe-publicacao]")?.closest("dialog") ?? null;
const montarTela = async (c: Cockpit = COCKPIT) => {
  tela = montar();
  await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={cliente(c)} />);
};

describe("PR #69: métricas públicas das publicações coletadas", () => {
  it("sem série privada, os cartões somam as publicações e o rótulo diz que são métricas públicas", async () => {
    await montarTela();
    const kpis = grupo("Indicadores das redes");
    expect(kpis.children).toHaveLength(4);
    expect(kpis.textContent).toContain("Visualizações (públicas)");
    expect(kpis.textContent).toContain("12 mil");
    expect(kpis.textContent).toContain("Interações (públicas)");
    expect(kpis.textContent).not.toContain("Impressões totais");
    expect(kpis.textContent).toContain("+200,0%");
    expect(kpis.textContent).toContain("9,8%");
    const nota = document.querySelector("[data-fonte-publica]") as HTMLElement;
    expect(nota.textContent).toContain("Métricas públicas das publicações coletadas");
  });

  it("o comparativo marca a rede pública, não mostra 0 enganoso e traz visualizações e interações", async () => {
    await montarTela();
    const linha = document.querySelector('tbody tr[data-rede="tiktok"]') as HTMLElement;
    expect(linha.querySelector('[data-fonte="publica"]')).not.toBeNull();
    expect(linha.textContent).toContain("12 mil");
    expect(linha.textContent).toContain("1,2 mil");
    const celulas = [...linha.querySelectorAll("td")].map((c) => c.textContent);
    expect(celulas[0]).toContain("5 mil"); // seguidores
    expect(celulas[1]).toBe("—"); // impressões: sem fonte privada, nada de 0
    expect(celulas[2]).toBe("—"); // alcance
    expect([...document.querySelectorAll("thead th")].map((t) => t.textContent)).toEqual(
      expect.arrayContaining(["Visualizações", "Interações", "Engajamento"]),
    );
    expect(document.querySelector("#redes-tabela-titulo")?.nextElementSibling?.textContent).toContain("métricas públicas das publicações coletadas");
    const youtubeLinha = document.querySelector('tbody tr[data-rede="youtube"]') as HTMLElement;
    expect(youtubeLinha.querySelector('[data-fonte="publica"]')).toBeNull();
  });

  it("filtrar a rede pública mostra o rótulo público; rede privada segue com impressões e alcance", async () => {
    await montarTela();
    const botao = (t: string) => [...(grupo("Filtrar por rede").querySelectorAll("button"))].find((b) => b.textContent === t);
    await clicar(botao("TikTok"));
    expect(grupo("Indicadores das redes").textContent).toContain("Visualizações (públicas)");
    await clicar(botao("YouTube"));
    expect(grupo("Indicadores das redes").textContent).toContain("Impressões totais");
  });
});

describe("PR #69: resumo do perfil por rede", () => {
  it("mostra seguidores, seguindo, total e views/curtidas totais só do que a fonte informou", async () => {
    await montarTela();
    const bloco = document.querySelector("#redes-resumo-perfil-titulo") as HTMLElement;
    expect(bloco.textContent).toBe("Resumo do perfil por rede");
    const tk = document.querySelector('[data-perfil="tiktok"]') as HTMLElement;
    expect(tk.textContent).toContain("Seguindo");
    expect(tk.textContent).toContain("Vídeos");
    expect(tk.textContent).toContain("Curtidas totais");
    expect(tk.textContent).toContain("120 mil");
    expect(tk.querySelector('[aria-label="Perfil verificado"]')).not.toBeNull();
    expect(tk.querySelector('a[href="https://exemplo.invalid/b"]')?.getAttribute("rel")).toBe("noopener noreferrer");
    const yt = document.querySelector('[data-perfil="youtube"]') as HTMLElement;
    expect(yt.textContent).toContain("Views do canal");
    expect(yt.textContent).toContain("9 mi");
    expect(yt.textContent).not.toContain("Seguindo"); // NULL = não informado: nada de 0
    expect(yt.querySelector("a")).toBeNull(); // link http:// nunca vira href
    expect(document.querySelector('[data-perfil="instagram"]')).toBeNull();
  });
});

describe("PR #69: melhores publicações e diálogo de detalhes", () => {
  it("cada publicação mostra formato certo, views, curtidas, comentários, salvos, duração e taxa", async () => {
    await montarTela();
    const item = document.querySelector('[data-publicacao="p1"]') as HTMLElement;
    expect(item.textContent).toContain("TikTok · Vídeo");
    const numeros = item.querySelector("[data-numeros-publicacao]") as HTMLElement;
    expect(numeros.textContent).toContain("Views 10 mil");
    expect(numeros.textContent).toContain("Curtidas 900");
    expect(numeros.textContent).toContain("Compart. 50");
    expect(numeros.textContent).toContain("Salvos 25");
    expect(numeros.textContent).toContain("Duração 0:42");
    expect(numeros.textContent).toContain("Taxa 10,0%");
    expect(numeros.className).toContain("tabular-nums");
    const x = document.querySelector('[data-publicacao="p2"]') as HTMLElement;
    expect(x.textContent).toContain("X · Quote"); // o tipo real do X, não "Thread"
    expect(x.querySelector("a")).toBeNull(); // https:// só
    expect(x.textContent).not.toContain("Compart."); // 0 não é mostrado como dado
  });

  it("clicar na publicação abre o diálogo com todos os campos, link seguro e comentários sem autor", async () => {
    await montarTela();
    expect(detalhe()).toBeNull();
    const abrir = document.querySelector('[data-publicacao="p1"] button[aria-haspopup="dialog"]') as HTMLElement;
    await clicar(abrir);
    const dialogo = detalhe() as HTMLDialogElement;
    expect(dialogo.hasAttribute("open")).toBe(true);
    const texto = dialogo.textContent ?? "";
    expect(texto).toContain("Detalhes da publicação");
    expect(texto).toContain("TikTok · Vídeo");
    expect(dialogo.querySelector('[aria-label="Legenda completa"] p')?.textContent).toBe("Legenda completa do vídeo\nsegunda linha");
    for (const t of ["Visualizações", "10.000", "Curtidas", "900", "Comentários", "Compartilhamentos", "Salvos", "Taxa de engajamento", "10,0%", "Duração", "0:42"]) expect(texto).toContain(t);
    expect(texto).toContain("#alerj");
    expect(texto).toContain("Áudio");
    expect(texto).toContain("som original — mandato");
    expect(texto).toContain("Localização");
    expect(texto).toContain("Rio de Janeiro");
    expect(texto).toContain("@parceiro");
    expect(texto).toContain("Fixado no perfil");
    expect(texto).toContain("Parabéns!");
    expect(texto).toContain("sem nome nem foto");
    const externo = dialogo.querySelector('a[href="https://www.tiktok.com/@costenarorj/video/1"]') as HTMLAnchorElement;
    expect(externo.rel).toBe("noopener noreferrer");
    expect(externo.target).toBe("_blank");
    expect(dialogo.querySelector('a[href="https://p16.tiktokcdn.com/capa.jpg"]')?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(dialogo.querySelector("img")).toBeNull(); // img-src 'self': a miniatura é só link
  });

  it("o diálogo fecha com o botão, com Esc e com clique no fundo (useFecharFora); link http:// não vira href", async () => {
    await montarTela();
    const abrir = () => document.querySelector('[data-publicacao="p2"] button[aria-haspopup="dialog"]') as HTMLElement;
    await clicar(abrir());
    let dialogo = detalhe() as HTMLDialogElement;
    expect(dialogo.textContent).toContain("X · Quote");
    expect(dialogo.textContent).toContain("Tipo no X");
    expect(dialogo.textContent).toContain("Citações (quotes)");
    expect(dialogo.textContent).toContain("Itens salvos (bookmarks)");
    expect(dialogo.querySelector("a")).toBeNull(); // nem a publicação nem a miniatura são https://
    expect(dialogo.textContent).not.toContain("Compartilhamentos");
    await clicar([...dialogo.querySelectorAll("button")].find((b) => b.textContent === "Fechar"));
    expect(detalhe()).toBeNull();

    await clicar(abrir());
    dialogo = detalhe() as HTMLDialogElement;
    await act(async () => {
      dialogo.dispatchEvent(new Event("cancel", { bubbles: false, cancelable: true }));
    });
    await esperar();
    expect(detalhe()).toBeNull();

    await clicar(abrir());
    dialogo = detalhe() as HTMLDialogElement;
    await act(async () => {
      dialogo.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      dialogo.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await esperar();
    expect(detalhe()).toBeNull();
  });
});

describe("PR #69: leitura segura do que é de terceiros", () => {
  it("o contrato do cockpit aceita os campos novos e recusa tipo errado", () => {
    expect(ehCockpit(COCKPIT)).toBe(true);
    expect(ehCockpit({ ...COCKPIT, ranking: [{ ...pub({}), hashtags: "alerj" }] })).toBe(false);
    expect(ehCockpit({ ...COCKPIT, canais: [{ ...tiktok, fonte_metricas: "mista" }] })).toBe(false);
    expect(ehCockpit({ ...COCKPIT, total: { ...COCKPIT.total, fonte_metricas: "outra" } })).toBe(false);
  });

  it("metadados com tipo errado viram vazio, nunca quebram nem viram HTML", () => {
    expect(comentariosAmostra({ comentarios_amostra: [{ texto: "ok", curtidas: "x" }, { texto: 3 }, null, "lixo"] })).toEqual([{ texto: "ok", curtidas: null }]);
    expect(comentariosAmostra({ comentarios_amostra: "não é lista" })).toEqual([]);
    expect(metaLista({ marcados: ["a", 1, "", "b"] }, "marcados")).toEqual(["a", "b"]);
    expect(rotuloFormato({ rede: "x", formato: "post", metadados_json: { tipo_x: "Resposta" } })).toBe("Resposta");
    expect(rotuloFormato({ rede: "x", formato: "post", metadados_json: { tipo_x: "<b>x</b>" } })).toBe("Post");
    expect(rotuloFormato({ rede: "instagram", formato: "reels" })).toBe("Reel");
    expect(rotuloFormato({ rede: "youtube", formato: "short" })).toBe("Short");
  });
});
