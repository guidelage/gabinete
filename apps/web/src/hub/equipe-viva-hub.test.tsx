// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClienteEquipe, ResumoEquipe } from "../equipe/api";
import {
  falha,
  montar,
  ok,
  dicaDe,
} from "../mesa/teste-apoio";
import type { ClienteRedes, Cockpit, Somas } from "../redes/api";
import { CartaoRedes, compacto } from "./CartaoRedes";
import { FaixaDeRotina } from "./FaixaDeRotina";
import { PulsoDaEquipe } from "./PulsoDaEquipe";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const HOJE = new Date("2026-12-09T10:00:00-03:00"); // quarta, 9 de dezembro de 2026
const ANA = "00000000-0000-4000-8000-000000000004";
const BIA = "00000000-0000-4000-8000-000000000005";

describe("Faixa de rotina diária", () => {
  it("mostra 7 dias ao redor de hoje, com hoje marcado, e a frase com as pílulas", async () => {
    tela = montar();
    await tela.render(<FaixaDeRotina hoje={HOJE} prazosHoje={2} emAndamento={3} avisos={1} semana={[2, 0, 1, 4, 0, 0, 0]} />);
    const dias = [...tela.caixa.querySelectorAll("ol[aria-label='Dias ao redor de hoje'] li")];
    expect(dias).toHaveLength(7);
    expect(dias.map((d) => d.querySelector("span.font-display, span[class*='font-display']")?.textContent)).toEqual(["6", "7", "8", "9", "10", "11", "12"]);
    expect(dias.filter((d) => d.getAttribute("aria-current") === "date")).toHaveLength(1);
    expect(dias[3]?.getAttribute("aria-current")).toBe("date");
    expect(dias[3]?.textContent).toContain("qua");
    expect(dias[3]?.textContent).toContain("2 prazos"); // hoje
    expect(dias[6]?.textContent).toContain("4 prazos"); // hoje + 3
    expect(dias[0]?.textContent).not.toContain("prazo"); // passado: sem dado, sem contagem
    expect(tela.caixa.querySelector("[data-pilula='prazos']")?.textContent).toBe("2 prazos hoje");
    expect(tela.caixa.querySelector("[data-pilula='andamento']")?.textContent).toBe("3 em andamento");
    expect(tela.caixa.querySelector("[data-pilula='avisos']")?.textContent).toBe("1 aviso");
    expect(tela.caixa.querySelector("p")?.textContent).toContain("Você tem");
  });

  it("enquanto carrega mostra traço, nunca zero inventado; singular e plural certos", async () => {
    tela = montar();
    await tela.render(<FaixaDeRotina hoje={HOJE} prazosHoje={null} emAndamento={null} avisos={null} semana={[]} />);
    expect(tela.caixa.querySelector("[data-pilula='prazos']")?.textContent).toBe("— prazos hoje");
    await tela.render(<FaixaDeRotina hoje={HOJE} prazosHoje={1} emAndamento={0} avisos={0} semana={[1]} />);
    expect(tela.caixa.querySelector("[data-pilula='prazos']")?.textContent).toBe("1 prazo hoje");
    expect(tela.caixa.querySelector("[data-pilula='avisos']")?.textContent).toBe("0 avisos");
  });

  it("as pílulas usam só tokens de etiqueta (sem hex nem style)", async () => {
    tela = montar();
    await tela.render(<FaixaDeRotina hoje={HOJE} prazosHoje={1} emAndamento={1} avisos={1} semana={[]} />);
    expect(tela.caixa.innerHTML).not.toMatch(/style=|#[0-9a-f]{6}/i);
    expect(tela.caixa.querySelector("[data-pilula='prazos']")?.className).toContain("bg-etiqueta-vermelho");
  });
});

const membro = (id: string, nome: string, extra: Record<string, unknown> = {}) => ({
  id,
  nome,
  handle: null,
  avatar_versao: null,
  ultimo_acesso_em: null,
  online: false,
  ativo_hoje: false,
  entregas_semana: 0,
  atividade_7d: [0, 0, 0, 0, 0, 0, 2],
  areas: [],
  papeis: [],
  ...extra,
});

const RESUMO: ResumoEquipe = {
  membros: [
    membro(ANA, "Assessor Fiscalização", { online: true, ativo_hoje: true, ultimo_acesso_em: new Date("2026-12-09T09:59:00-03:00").toISOString() }),
    membro(BIA, "Estagiária Atend.", { ativo_hoje: true, ultimo_acesso_em: new Date("2026-12-09T08:15:00-03:00").toISOString() }),
    membro("00000000-0000-4000-8000-000000000009", "Quem não veio", {}),
  ],
  online: 1,
  ativos_hoje: 2,
  heatmap: { dias: 28, celulas: Array.from({ length: 84 }, (_, i) => ({ dia_semana: Math.floor(i / 12), faixa: i % 12, total: i === 30 ? 4 : 0 })), maximo: 4, total: 4 },
};

describe("Pulso da equipe", () => {
  it("lista só quem esteve ativo hoje, com último horário, e o heatmap compacto", async () => {
    tela = montar();
    const resumo = vi.fn(async () => ok(RESUMO));
    await tela.render(<PulsoDaEquipe cliente={{ resumo } as unknown as ClienteEquipe} agora={HOJE} />);
    const itens = [...tela.caixa.querySelectorAll("ul[aria-label='Quem esteve ativo hoje'] li")];
    expect(itens).toHaveLength(2);
    expect(itens[0]?.textContent).toContain("Assessor Fiscalização");
    expect(itens[0]?.textContent).toContain("Online agora");
    expect(itens[1]?.textContent).toContain("Último acesso 08:15");
    expect(tela.caixa.textContent).not.toContain("Quem não veio");
    expect(itens[0]?.querySelector("a")?.getAttribute("href")).toBe(`#/equipe/pessoa/${ANA}`);
    expect(tela.caixa.textContent).toContain("1 online agora · 2 ativas hoje");
    expect(tela.caixa.querySelectorAll("svg[data-micro='mapa-de-calor'] rect[data-nivel]")).toHaveLength(84);
    expect(tela.caixa.querySelector("svg[data-micro='mapa-de-calor'] text")).toBeNull(); // compacto
  });

  it("tem atalhos para o chat interno e para a equipe inteira", async () => {
    tela = montar();
    await tela.render(<PulsoDaEquipe cliente={{ resumo: vi.fn(async () => ok(RESUMO)) } as unknown as ClienteEquipe} agora={HOJE} />);
    expect(tela.caixa.querySelector("a[href='#/equipe/mensagens']")?.textContent).toContain("Abrir o chat interno");
    expect(tela.caixa.querySelector("a[href='#/equipe']")?.textContent).toContain("Ver toda a equipe");
  });

  it("ninguém ativo hoje e falha da API: mensagens honestas", async () => {
    tela = montar();
    const vazio: ResumoEquipe = { ...RESUMO, membros: [membro("x", "Fulano")], online: 0, ativos_hoje: 0 };
    await tela.render(<PulsoDaEquipe cliente={{ resumo: vi.fn(async () => ok(vazio)) } as unknown as ClienteEquipe} agora={HOJE} />);
    expect(tela.caixa.textContent).toContain("Ninguém acessou o sistema hoje ainda.");
    tela.desmontar();
    tela = montar();
    await tela.render(<PulsoDaEquipe cliente={{ resumo: vi.fn(async () => falha(500, "http_500")) } as unknown as ClienteEquipe} agora={HOJE} />);
    expect(tela.caixa.textContent).toContain("Não foi possível carregar a equipe agora.");
  });
});

const somas = (impressoes: number): Somas => ({ impressoes, alcance: 0, visualizacoes: 0, interacoes: 0, cliques: 0 });
function cockpit(parcial: Partial<Cockpit> = {}): Cockpit {
  const canal = (rede: "instagram" | "tiktok" | "youtube" | "x", imp: number) => ({
    id: `c-${rede}`,
    rede,
    nome: rede,
    handle: null,
    url: null,
    ativo: true,
    ultimo_dia: "2026-12-08",
    seguidores: { atual: 10, inicio: 9, variacao: 1, variacao_pct: 11.1 },
    atual: somas(imp),
    anterior: somas(imp / 2),
    variacao: { impressoes: 100, alcance: null, visualizacoes: null, interacoes: null, cliques: null },
    engajamento: null,
    engajamento_anterior: null,
    serie: [],
  });
  return {
    dias: 30,
    periodo: { inicio: "2026-11-10", fim: "2026-12-09", anterior_inicio: "2026-10-11" },
    atualizado_em: "2026-12-09T12:00:00Z",
    canais: [canal("instagram", 1_200_000), canal("tiktok", 340_000), canal("youtube", 52_300), canal("x", 800)],
    total: {
      atual: somas(1_593_100),
      anterior: somas(796_550),
      variacao: { impressoes: 100, alcance: null, visualizacoes: null, interacoes: null, cliques: null },
      engajamento: null,
      engajamento_anterior: null,
      seguidores: { atual: 40, inicio: 36, variacao: 4, variacao_pct: 11.1 },
      serie: [
        { data: "2026-12-07", seguidores: 1, ...somas(10) },
        { data: "2026-12-08", seguidores: 1, ...somas(20) },
      ],
    },
    ranking: [],
    pode_escrever: false,
    ...parcial,
  };
}

describe("Redes do mandato (Central)", () => {
  it("mostra as impressões consolidadas das 4 redes, a variação e o link para o cockpit", async () => {
    tela = montar();
    const c = vi.fn(async () => ok(cockpit()));
    await tela.render(<CartaoRedes cliente={{ cockpit: c } as unknown as ClienteRedes} />);
    expect(c).toHaveBeenCalledWith(30);
    const total = [...tela.caixa.querySelectorAll("p")].find((p) => p.textContent === "1,6 mi");
    expect(await dicaDe(total)).toBe("1.593.100");
    expect(tela.caixa.textContent).toContain("+100%");
    const redes = [...tela.caixa.querySelectorAll("ul li")].map((li) => li.textContent);
    expect(redes).toEqual(["Instagram1,2 mi", "TikTok340 mil", "YouTube52 mil", "X800"]);
    expect(tela.caixa.querySelector("a[href='#/redes']")?.textContent).toContain("Abrir o cockpit de redes");
    expect(tela.caixa.querySelector("svg[data-micro='sparkline']")).not.toBeNull();
  });

  it("sem métrica registrada diz isso (nada inventado) e falha não derruba a Central", async () => {
    tela = montar();
    await tela.render(<CartaoRedes cliente={{ cockpit: vi.fn(async () => ok(cockpit({ atualizado_em: null }))) } as unknown as ClienteRedes} />);
    expect(tela.caixa.textContent).toContain("Nenhuma métrica registrada ainda");
    tela.desmontar();
    tela = montar();
    await tela.render(<CartaoRedes cliente={{ cockpit: vi.fn(async () => falha(500, "http_500")) } as unknown as ClienteRedes} />);
    expect(tela.caixa.textContent).toContain("Não foi possível carregar as redes agora.");
    expect(tela.caixa.querySelector("a[href='#/redes']")).not.toBeNull();
  });

  it("formata números compactos em pt-BR", () => {
    expect(compacto(0)).toBe("0");
    expect(compacto(999)).toBe("999");
    expect(compacto(1500)).toBe("1,5 mil");
    expect(compacto(52_300)).toBe("52 mil");
    expect(compacto(2_340_000)).toBe("2,3 mi");
  });
});
