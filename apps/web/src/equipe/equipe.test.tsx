// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import type {
  ClienteEquipe,
  Conversa,
  Heatmap,
  Membro,
  Mensagem,
  NoOrganograma,
  PerfilEquipe,
  Reacao,
  ResumoEquipe,
} from "./api";
import { ehMensagem, ehPerfilEquipe, ehResumoEquipe } from "./api";
import { EquipeTela } from "./EquipeTela";
import { Mensagens } from "./Mensagens";
import { EVENTO_ABRIR_CHAT } from "./ChatFlutuante";
import { PerfilPessoa, ritmoDoHeatmap } from "./PerfilPessoa";
import { PessoasAtividade } from "./PessoasAtividade";
import { rotuloDePresenca } from "./tempo";
import { tocarAviso, tocarEnvio } from "../notificacoes/som";

vi.mock("../notificacoes/som", () => ({ tocarAviso: vi.fn(() => true), tocarEnvio: vi.fn(() => true) }));

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  window.location.hash = "";
  vi.useRealTimers();
});
beforeEach(() => {
  window.location.hash = "";
});

const EU = "00000000-0000-4000-8000-000000000003";
const ANA = "00000000-0000-4000-8000-000000000004";
const BIA = "00000000-0000-4000-8000-000000000005";
const AREA_ATEND = "a0000000-0000-4000-8000-000000000001";
const AGORA = new Date("2026-12-08T15:00:00-03:00");
const SEGREDO = "Segredo do denunciante";

const membro = (parcial: Partial<Membro> = {}): Membro => ({
  id: EU,
  nome: "Coordenadora Atend.",
  handle: "coordenadora.atend",
  avatar_versao: null,
  ultimo_acesso_em: new Date("2026-12-08T14:55:00-03:00").toISOString(),
  online: true,
  ativo_hoje: true,
  entregas_semana: 3,
  atividade_7d: [0, 1, 0, 2, 4, 0, 3],
  areas: [{ codigo: "atendimento", nome: "Atendimento" }],
  papeis: [],
  ...parcial,
});

const heatmap = (total = 9): Heatmap => ({
  dias: 28,
  celulas: Array.from({ length: 84 }, (_, i) => ({ dia_semana: Math.floor(i / 12), faixa: i % 12, total: i === 52 ? total : 0 })),
  maximo: total,
  total,
});

const RESUMO: ResumoEquipe = {
  membros: [
    membro(),
    membro({ id: ANA, nome: "Assessor Fiscalização", handle: "assessor.fisc", online: false, ativo_hoje: true, ultimo_acesso_em: new Date("2026-12-08T09:05:00-03:00").toISOString(), entregas_semana: 1, areas: [{ codigo: "fiscalizacao", nome: "Fiscalização" }] }),
    membro({ id: BIA, nome: "Estagiária Atend.", handle: null, online: false, ativo_hoje: false, ultimo_acesso_em: null, entregas_semana: 0, atividade_7d: [0, 0, 0, 0, 0, 0, 0] }),
  ],
  online: 1,
  ativos_hoje: 2,
  heatmap: heatmap(),
};

const PERFIL: PerfilEquipe = {
  ...RESUMO.membros[1]!,
  funcional: [{ codigo: "fiscalizacao", nome: "Fiscalização", papel_na_area: "assessor" }],
  heatmap: heatmap(5),
  diario: [{ dia: "2026-12-08", criados: 1, movidos: 2, concluidos: 1, notas: 0, mensagens: 1, total: 5 }],
  totais_28d: { criados: 4, movidos: 9, concluidos: 3, notas: 2, mensagens: 6, total: 24 },
  feed: [
    { quando: "2026-12-08T12:00:00Z", tipo: "card_concluido", tarefa_id: "c0000000-0000-4000-8000-00000000000a", titulo: "Responder o ofício", visivel: true },
    { quando: "2026-12-08T11:00:00Z", tipo: "card_criado", tarefa_id: null, titulo: "Atividade em demanda restrita", visivel: false },
  ],
  eu: false,
};

// O organograma que o perfil consulta para cargo, gestor e subordinados: Coordenadora (EU) lidera Ana e Bia; Ana lidera Caio.
const CAIO = "00000000-0000-4000-8000-000000000009";
const no = (n: Partial<NoOrganograma> & Pick<NoOrganograma, "id" | "nome">): NoOrganograma => ({
  handle: null,
  avatar_url: null,
  online: false,
  papel: "assessor",
  nivel: "N3",
  titulo_cargo: null,
  areas: [],
  gestor_id: null,
  ordem_organograma: 0,
  organograma_x: null,
  organograma_y: null,
  pode_mover: false,
  ...n,
});
const NOS_ORG: NoOrganograma[] = [
  no({ id: EU, nome: "Coordenadora Atend.", papel: "coordenador", nivel: "N2" }),
  no({ id: ANA, nome: "Assessor Fiscalização", gestor_id: EU, titulo_cargo: "Analista de Fiscalização" }),
  no({ id: BIA, nome: "Estagiária Atend.", papel: "estagiario", nivel: "N4", gestor_id: EU }),
  no({ id: CAIO, nome: "Caio Apoio", nivel: "N4", gestor_id: ANA }),
];

const reacoes = (extra: Partial<Record<Reacao["emoji"], Partial<Reacao>>> = {}): Reacao[] =>
  (["ok", "aplauso", "foco", "olho"] as const).map((emoji) => ({ emoji, total: 0, minha: false, ...extra[emoji] }));

const mensagem = (parcial: Partial<Mensagem> = {}): Mensagem => ({
  id: "m0000000-0000-4000-8000-000000000001",
  autor_id: ANA,
  autor_nome: "Assessor Fiscalização",
  autor_avatar_versao: null,
  autor_handle: "assessor.fisc",
  destinatario_id: null,
  area_id: null,
  texto: "Bom dia, equipe",
  criado_em: "2026-12-08T11:00:00Z",
  reacoes: reacoes(),
  ...parcial,
});

type Parcial = Partial<{ [K in keyof ClienteEquipe]: ReturnType<typeof vi.fn> }>;
function cliente(parcial: Parcial = {}): ClienteEquipe & { [K in keyof ClienteEquipe]: ReturnType<typeof vi.fn> } {
  return {
    resumo: vi.fn(async () => ok(RESUMO)),
    pessoa: vi.fn(async () => ok(PERFIL)),
    mensagens: vi.fn(async () => ok({ itens: [mensagem()], proximo_cursor: null })),
    conversas: vi.fn(async () => ok<Conversa[]>([])),
    enviar: vi.fn(async (c: { texto: string }) => ok(mensagem({ id: "m0000000-0000-4000-8000-000000000002", autor_id: EU, autor_nome: "Coordenadora Atend.", texto: c.texto }))),
    organograma: vi.fn(async () => ok({ nos: NOS_ORG, pode_editar: false })),
    reagir: vi.fn(async () => ok({ ativa: true, reacoes: reacoes({ aplauso: { total: 1, minha: true } }) })),
    marcarConversaLida: vi.fn(async () => ok({ marcadas: 0 })),
    ...parcial,
  } as never;
}

describe("validadores do cliente da Equipe", () => {
  it("aceitam o formato da API e recusam o que quebra o contrato", () => {
    expect(ehResumoEquipe(RESUMO)).toBe(true);
    expect(ehPerfilEquipe(PERFIL)).toBe(true);
    expect(ehMensagem(mensagem())).toBe(true);
    expect(ehResumoEquipe({ ...RESUMO, membros: [{ ...membro(), atividade_7d: [1, 2] }] })).toBe(false);
    expect(ehResumoEquipe({ ...RESUMO, heatmap: { ...heatmap(), celulas: [{ dia_semana: 9, faixa: 0, total: 1 }] } })).toBe(false);
    // Card invisível nunca pode trazer id: resposta assim é recusada.
    const vaza = { ...PERFIL, feed: [{ quando: "x", tipo: "card_criado", tarefa_id: "c0000000-0000-4000-8000-00000000000a", titulo: SEGREDO, visivel: false }] };
    expect(ehPerfilEquipe(vaza)).toBe(false);
    expect(ehMensagem({ ...mensagem(), reacoes: [{ emoji: "bomba", total: 1, minha: false }] })).toBe(false);
  });
});

describe("presença escrita", () => {
  it("online, ativo hoje, último acesso e sem acesso", () => {
    expect(rotuloDePresenca({ online: true, ultimo_acesso_em: null }, AGORA)).toBe("Online agora");
    expect(rotuloDePresenca({ online: false, ultimo_acesso_em: new Date("2026-12-08T09:05:00-03:00").toISOString() }, AGORA)).toBe("Ativo hoje às 09:05");
    expect(rotuloDePresenca({ online: false, ultimo_acesso_em: new Date("2026-12-05T18:30:00-03:00").toISOString() }, AGORA)).toBe("Último acesso em 05/12 às 18:30");
    expect(rotuloDePresenca({ online: false, ultimo_acesso_em: null }, AGORA)).toBe("Sem acesso registrado");
  });
});

describe("Pessoas & atividade", () => {
  it("lista a equipe com presença, entregas da semana, mini-barra e o heatmap do gabinete", async () => {
    tela = montar();
    await tela.render(<PessoasAtividade resumo={RESUMO} pessoaAbertaId={null} agora={AGORA} />);
    const linhas = [...tela.caixa.querySelectorAll("a[data-pessoa]")];
    expect(linhas).toHaveLength(3);
    expect(linhas[0]?.getAttribute("href")).toBe(`#/equipe/pessoa/${EU}`);
    expect(linhas[0]?.textContent).toContain("Online agora");
    expect(linhas[1]?.textContent).toContain("Ativo hoje às 09:05");
    expect(linhas[2]?.textContent).toContain("Sem acesso registrado");
    expect(linhas[0]?.querySelector("[data-micro='pilulas-da-semana']")?.getAttribute("aria-label")).toBe("10 ações nos últimos 7 dias");
    expect(tela.caixa.textContent).toContain("1 online agora · 2 ativas hoje");
    expect(tela.caixa.querySelectorAll("svg[data-micro='mapa-de-calor'] rect[data-nivel]")).toHaveLength(84);
    expect(tela.caixa.textContent).not.toContain("@exemplo");
  });

  it("marca a pessoa aberta e não mostra @ para quem ainda não tem handle", async () => {
    tela = montar();
    await tela.render(<PessoasAtividade resumo={RESUMO} pessoaAbertaId={ANA} agora={AGORA} />);
    expect(tela.caixa.querySelector(`a[data-pessoa='${ANA}']`)?.getAttribute("aria-current")).toBe("true");
    expect(tela.caixa.querySelector(`a[data-pessoa='${BIA}']`)?.textContent).not.toContain("@");
  });
});

describe("Perfil da pessoa", () => {
  it("mostra heatmap pessoal, totais e o feed, com 'Enviar mensagem'", async () => {
    tela = montar();
    await tela.render(<PerfilPessoa cliente={cliente()} pessoaId={ANA} aoFechar={() => undefined} />);
    const t = document.body.textContent ?? "";
    expect(t).toContain("Assessor Fiscalização");
    expect(t).toContain("Fiscalização · Assessoria");
    expect(t).toContain("Responder o ofício");
    expect(document.querySelector("svg[data-micro='mapa-de-calor']")?.getAttribute("aria-label")).toContain("Atividade de Assessor Fiscalização");
    expect(document.querySelector("[data-acao-perfil='mensagem']")?.textContent).toContain("Enviar mensagem");
    expect(document.querySelector("a[href^='#/mesa/card/']")?.textContent).toBe("Responder o ofício");
  });

  it("card que o observador não vê aparece como atividade restrita, sem título e sem link", async () => {
    tela = montar();
    await tela.render(<PerfilPessoa cliente={cliente()} pessoaId={ANA} aoFechar={() => undefined} />);
    const restrito = document.querySelector("[data-restrito='true']");
    expect(restrito?.textContent).toBe("Atividade em demanda restrita");
    expect(restrito?.closest("a")).toBeNull();
    expect(document.body.textContent).not.toContain(SEGREDO);
  });

  it("no próprio perfil não oferece enviar mensagem a si mesma", async () => {
    tela = montar();
    const c = cliente({ pessoa: vi.fn(async () => ok({ ...PERFIL, eu: true })) });
    await tela.render(<PerfilPessoa cliente={c} pessoaId={EU} aoFechar={() => undefined} />);
    expect(document.querySelector("[data-acao-perfil='mensagem']")).toBeNull();
  });

  it("a gaveta tem largura equilibrada (~800px) e o heatmap divide a linha com o cartão Ritmo & Vínculos", async () => {
    tela = montar();
    await tela.render(<PerfilPessoa cliente={cliente()} pessoaId={ANA} aoFechar={() => undefined} />);
    expect(document.querySelector("dialog")?.className).toContain("w-[min(50rem,100vw)]");
    expect(document.querySelector("dialog")?.className).not.toContain("64rem");
    const linha = document.querySelector("[data-ritmo-vinculos]")?.parentElement;
    expect(linha?.className).toContain("grid-cols-1");
    expect(linha?.className).toContain("md:grid-cols-[auto_1fr]");
    expect(linha?.querySelector("svg[data-micro='mapa-de-calor']")).not.toBeNull(); // heatmap à esquerda, cartão à direita
  });

  it("Ritmo & Vínculos: pico e dia saem do heatmap; cargo, gestor e subordinados saem do organograma", async () => {
    tela = montar();
    const abrir = vi.fn();
    await tela.render(<PerfilPessoa cliente={cliente()} pessoaId={ANA} aoFechar={() => undefined} aoAbrirPessoa={abrir} />);
    const q = (s: string) => document.querySelector(s)?.textContent;
    expect(q("[data-ritmo='pico']")).toBe("08h–10h");
    expect(q("[data-ritmo='dia']")).toBe("Sexta");
    expect(q("[data-vinculo='cargo']")).toBe("Analista de Fiscalização");
    expect(q("[data-vinculo='gestor']")).toBe("Coordenadora Atend.");
    expect(q("[data-vinculo='lidera']")).toContain("1 pessoa: Caio Apoio");
    await clicar(document.querySelector(`[data-vinculo='gestor'] [data-abrir-pessoa='${EU}']`));
    expect(abrir).toHaveBeenCalledWith(EU);
    await clicar(document.querySelector(`[data-vinculo='lidera'] [data-abrir-pessoa='${CAIO}']`));
    expect(abrir).toHaveBeenCalledWith(CAIO);
  });

  it("sem atividade registrada: diz isso em vez de inventar horário; sem cargo escrito usa o papel; sem gestor e sem equipe, idem", async () => {
    tela = montar();
    const c = cliente({
      pessoa: vi.fn(async () => ok({ ...PERFIL, id: BIA, nome: "Estagiária Atend.", heatmap: heatmap(0) })),
      organograma: vi.fn(async () => ok({ nos: [no({ id: BIA, nome: "Estagiária Atend.", papel: "estagiario", nivel: "N4" })], pode_editar: false })),
    });
    await tela.render(<PerfilPessoa cliente={c} pessoaId={BIA} aoFechar={() => undefined} />);
    expect(document.querySelector("[data-ritmo='pico']")?.textContent).toBe("Sem atividade registrada");
    expect(document.querySelector("[data-ritmo='dia']")?.textContent).toBe("Sem atividade registrada");
    expect(document.querySelector("[data-vinculo='cargo']")?.textContent).toBe("Estágio");
    expect(document.querySelector("[data-vinculo='gestor']")?.textContent).toBe("Sem gestor definido");
    expect(document.querySelector("[data-vinculo='lidera']")?.textContent).toBe("Ninguém diretamente");
  });

  it("se o organograma não carregar, o perfil segue com o ritmo e sem a parte dos vínculos", async () => {
    tela = montar();
    await tela.render(<PerfilPessoa cliente={cliente({ organograma: vi.fn(async () => falha(500, "erro")) })} pessoaId={ANA} aoFechar={() => undefined} />);
    expect(document.querySelector("[data-ritmo='pico']")?.textContent).toBe("08h–10h");
    expect(document.querySelector("[data-vinculo]")).toBeNull();
  });

  it("o horário de pico e o dia mais ativo: o maior total, e no empate o mais cedo", () => {
    expect(ritmoDoHeatmap([])).toEqual({ faixa: null, dia: null });
    expect(ritmoDoHeatmap(heatmap(0).celulas)).toEqual({ faixa: null, dia: null });
    expect(
      ritmoDoHeatmap([
        { dia_semana: 3, faixa: 9, total: 4 },
        { dia_semana: 1, faixa: 2, total: 4 },
        { dia_semana: 1, faixa: 9, total: 1 },
      ]),
    ).toEqual({ faixa: 9, dia: 1 }); // faixa 9 soma 5; dia 1 soma 5 e dia 3 soma 4
    expect(ritmoDoHeatmap([{ dia_semana: 5, faixa: 7, total: 2 }, { dia_semana: 2, faixa: 3, total: 2 }])).toEqual({ faixa: 3, dia: 2 });
  });

  it("'Enviar mensagem' fecha a gaveta e pede o chat flutuante já na conversa com a pessoa", async () => {
    tela = montar();
    const fechar = vi.fn();
    const ouvinte = vi.fn();
    window.addEventListener(EVENTO_ABRIR_CHAT, ouvinte);
    await tela.render(<PerfilPessoa cliente={cliente()} pessoaId={ANA} aoFechar={fechar} />);
    await clicar(document.querySelector("[data-acao-perfil='mensagem']"));
    window.removeEventListener(EVENTO_ABRIR_CHAT, ouvinte);
    expect(fechar).toHaveBeenCalled();
    expect(ouvinte).toHaveBeenCalledTimes(1);
    expect((ouvinte.mock.calls[0]?.[0] as CustomEvent<string>).detail).toBe(ANA);
  });

  it("na aba Mensagens (onde o chat flutuante some) 'Enviar mensagem' abre a conversa da própria aba", async () => {
    tela = montar();
    window.location.hash = "#/equipe/mensagens";
    const ouvinte = vi.fn();
    window.addEventListener(EVENTO_ABRIR_CHAT, ouvinte);
    await tela.render(<PerfilPessoa cliente={cliente()} pessoaId={ANA} aoFechar={() => undefined} />);
    await clicar(document.querySelector("[data-acao-perfil='mensagem']"));
    window.removeEventListener(EVENTO_ABRIR_CHAT, ouvinte);
    expect(ouvinte).not.toHaveBeenCalled();
    expect(window.location.hash).toBe(`#/equipe/mensagens/${ANA}`);
  });

  it("'Enviar mensagem' fica no cabeçalho da gaveta, ao lado do nome", async () => {
    tela = montar();
    await tela.render(<PerfilPessoa cliente={cliente()} pessoaId={ANA} aoFechar={() => undefined} />);
    expect(document.querySelector("header [data-acao-perfil='mensagem']")).not.toBeNull();
    expect(document.querySelector("[data-ritmo-vinculos] [data-acao-perfil='mensagem']")).toBeNull();
  });

  it("veio de outro perfil: 'Voltar a <nome>' aparece e chama aoVoltar; a gaveta não some ao trocar de pessoa", async () => {
    tela = montar();
    const voltar = vi.fn();
    await tela.render(<PerfilPessoa cliente={cliente()} pessoaId={ANA} aoFechar={() => undefined} voltarPara={ANA} aoVoltar={voltar} />);
    const b = document.querySelector("[data-acao-perfil='voltar']") as HTMLElement;
    expect(b.textContent).toMatch(/^Voltar/);
    await clicar(b);
    expect(voltar).toHaveBeenCalledTimes(1);
  });

  it("pessoa que saiu da equipe: aviso claro (404), sem quebrar", async () => {
    tela = montar();
    await tela.render(<PerfilPessoa cliente={cliente({ pessoa: vi.fn(async () => falha(404, "não encontrado")) })} pessoaId={ANA} aoFechar={() => undefined} />);
    expect(document.body.textContent).toContain("não está mais na equipe ativa");
  });
});

describe("Equipe (tela)", () => {
  it("abre em Pessoas & atividade e troca para Mensagens pelo endereço", async () => {
    tela = montar();
    const c = cliente();
    await tela.render(
      <ProvedorAvisos>
        <EquipeTela cliente={c} usuarioId={EU} areas={[{ id: AREA_ATEND, nome: "Atendimento" }]} agora={AGORA} />
      </ProvedorAvisos>,
    );
    expect(c.resumo).toHaveBeenCalledTimes(1);
    expect(tela.caixa.querySelector("h1")?.textContent).toBe("Equipe");
    expect(tela.caixa.querySelector("[role='tab'][aria-selected='true']")?.textContent).toBe("Pessoas & atividade");
    await clicar([...tela.caixa.querySelectorAll("[role='tab']")].find((a) => a.textContent === "Mensagens"));
    expect(window.location.hash).toBe("#/equipe/mensagens");
    expect(c.mensagens).toHaveBeenCalled();
    expect(tela.caixa.textContent).toContain("Mural do gabinete");
  });

  it("#/equipe/pessoa/<id> abre a gaveta de perfil", async () => {
    window.location.hash = `#/equipe/pessoa/${ANA}`;
    tela = montar();
    const c = cliente();
    await tela.render(
      <ProvedorAvisos>
        <EquipeTela cliente={c} usuarioId={EU} areas={[]} agora={AGORA} />
      </ProvedorAvisos>,
    );
    expect(c.pessoa).toHaveBeenCalledWith(ANA);
    expect(document.querySelector("dialog")?.textContent).toContain("Responder o ofício");
  });

  it("falha ao carregar: alerta com 'Tentar de novo' que refaz o pedido", async () => {
    tela = montar();
    const resumo = vi.fn().mockResolvedValueOnce(falha(500, "http_500")).mockResolvedValue(ok(RESUMO));
    const c = cliente({ resumo });
    await tela.render(
      <ProvedorAvisos>
        <EquipeTela cliente={c} usuarioId={EU} areas={[]} agora={AGORA} />
      </ProvedorAvisos>,
    );
    expect(tela.caixa.querySelector("[role='alert']")).not.toBeNull();
    await clicar([...tela.caixa.querySelectorAll("button")].find((b) => b.textContent === "Tentar de novo"));
    expect(resumo).toHaveBeenCalledTimes(2);
    expect(tela.caixa.querySelectorAll("a[data-pessoa]")).toHaveLength(3);
  });
});

describe("Mensagens", () => {
  const props = { usuarioId: EU, membros: RESUMO.membros, areas: [{ id: AREA_ATEND, nome: "Atendimento" }], conversaCom: null };
  const enviarBtn = () => tela!.caixa.querySelector("button[aria-label='Enviar mensagem']") as HTMLButtonElement;
  const teclar = (el: Element | null, key: string, extra: KeyboardEventInit = {}) =>
    act(async () => {
      el?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }));
    });
  const porTexto = (rotulo: string) =>
    [...tela!.caixa.querySelectorAll("section[aria-label='Conversas'] button")].find((b) => b.textContent?.includes(rotulo));

  beforeEach(() => {
    vi.mocked(tocarEnvio).mockClear();
    vi.mocked(tocarAviso).mockClear();
  });

  it("carrega o mural em ordem cronológica e escapa o texto (nada de HTML)", async () => {
    tela = montar();
    const c = cliente({
      mensagens: vi.fn(async () =>
        ok({ itens: [mensagem({ id: "m2", texto: "<img src=x onerror=alert(1)>", criado_em: "2026-12-08T12:00:00Z" }), mensagem({ id: "m1" })], proximo_cursor: null }),
      ),
    });
    await tela.render(<Mensagens cliente={c} {...props} />);
    const textos = [...tela.caixa.querySelectorAll("article")].map((a) => a.textContent ?? "");
    expect(textos[0]).toContain("Bom dia, equipe");
    expect(textos[1]).toContain("<img src=x onerror=alert(1)>");
    expect(tela.caixa.querySelector("article img")).toBeNull();
    expect(c.mensagens).toHaveBeenCalledWith({ tipo: "mural" });
  });

  it("a lista é compacta (mural, conversas e áreas), sem seletores de \"Escolha uma área\" nem de pessoa", async () => {
    tela = montar();
    await tela.render(<Mensagens cliente={cliente()} {...props} />);
    expect(tela.caixa.querySelector("select")).toBeNull();
    expect(tela.caixa.textContent).not.toContain("Escolha uma");
    expect(porTexto("Mural do gabinete")).toBeDefined();
    expect(porTexto("Atendimento")).toBeDefined();
    expect(tela.caixa.querySelector("input[type='search']")).not.toBeNull();
  });

  it("Enter envia, limpa o campo, acrescenta a bolha com a hora e toca o som de envio", async () => {
    tela = montar();
    const c = cliente();
    await tela.render(<Mensagens cliente={c} {...props} somAtivo />);
    await digitar(tela.caixa.querySelector("textarea"), "  Reunião às 15h  ");
    await teclar(tela.caixa.querySelector("textarea"), "Enter");
    await esperar();
    expect(c.enviar).toHaveBeenCalledWith({ texto: "Reunião às 15h" });
    expect(tela.caixa.querySelector("textarea")?.value).toBe("");
    expect(tela.caixa.textContent).toContain("Reunião às 15h");
    expect(tela.caixa.querySelector("article time")?.textContent).toMatch(/^\d{2}:\d{2}$/);
    expect(tocarEnvio).toHaveBeenCalledTimes(1);
  });

  it("Shift+Enter quebra a linha (não envia) e, com o som desligado, o envio é silencioso", async () => {
    tela = montar();
    const c = cliente();
    await tela.render(<Mensagens cliente={c} {...props} />);
    await digitar(tela.caixa.querySelector("textarea"), "linha 1");
    await teclar(tela.caixa.querySelector("textarea"), "Enter", { shiftKey: true });
    expect(c.enviar).not.toHaveBeenCalled();
    await clicar(enviarBtn());
    expect(c.enviar).toHaveBeenCalledTimes(1);
    expect(tocarEnvio).not.toHaveBeenCalled();
  });

  it("a conversa direta do endereço envia com destinatário e marca as notificações como lidas", async () => {
    tela = montar();
    const c = cliente({ mensagens: vi.fn(async () => ok({ itens: [], proximo_cursor: null })) });
    await tela.render(<Mensagens cliente={c} {...props} conversaCom={ANA} />);
    expect(c.mensagens).toHaveBeenCalledWith({ tipo: "direta", com: ANA });
    expect(c.marcarConversaLida).toHaveBeenCalledWith(ANA);
    expect(tela.caixa.querySelector("section[aria-label^='Conversa:'] h2")?.textContent).toBe("Assessor Fiscalização");
    expect(tela.caixa.textContent).toContain("Só você e a outra pessoa veem esta conversa");
    await digitar(tela.caixa.querySelector("textarea"), "Pode revisar o ofício?");
    await clicar(enviarBtn());
    expect(c.enviar).toHaveBeenCalledWith({ texto: "Pode revisar o ofício?", destinatario_id: ANA });
  });

  it("recado de área envia com area_id", async () => {
    tela = montar();
    const c = cliente();
    await tela.render(<Mensagens cliente={c} {...props} />);
    await clicar(porTexto("Atendimento"));
    expect(c.mensagens).toHaveBeenCalledWith({ tipo: "area", areaId: AREA_ATEND });
    await digitar(tela.caixa.querySelector("textarea"), "Recado");
    await clicar(enviarBtn());
    expect(c.enviar).toHaveBeenCalledWith({ texto: "Recado", area_id: AREA_ATEND });
  });

  it("não envia vazio nem acima de 1.000 caracteres, e mostra o contador", async () => {
    tela = montar();
    const c = cliente();
    await tela.render(<Mensagens cliente={c} {...props} />);
    expect(enviarBtn().disabled).toBe(true);
    await digitar(tela.caixa.querySelector("textarea"), "x".repeat(1001));
    expect(enviarBtn().disabled).toBe(true);
    expect(tela.caixa.textContent).toContain("1001/1000");
    await digitar(tela.caixa.querySelector("textarea"), "x".repeat(1000));
    expect(enviarBtn().disabled).toBe(false);
  });

  it("falha no envio mantém o texto no campo e explica", async () => {
    tela = montar();
    const c = cliente({ enviar: vi.fn(async () => falha(422, "muitas_mensagens")) });
    await tela.render(<Mensagens cliente={c} {...props} />);
    await digitar(tela.caixa.querySelector("textarea"), "Importante");
    await clicar(enviarBtn());
    expect(tela.caixa.querySelector("textarea")?.value).toBe("Importante");
    expect(tela.caixa.querySelector("p[role='alert']")?.textContent).toContain("Muitas mensagens em pouco tempo");
  });

  it("sem os 4 botões fixos: só o micro-botão de reagir abre a barra de reações; a reação vira chip compacto", async () => {
    tela = montar();
    const c = cliente();
    await tela.render(<Mensagens cliente={c} {...props} />);
    expect(tela.caixa.querySelectorAll("article ul[aria-label='Reações'] button")).toHaveLength(0);
    expect(tela.caixa.querySelector("article button[aria-label='Aplauso']")).toBeNull();
    await clicar(tela.caixa.querySelector("article button[aria-label='Reagir a esta mensagem']"));
    const barra = tela.caixa.querySelectorAll("article ul[aria-label='Escolha uma reação'] button");
    expect([...barra].map((b) => b.getAttribute("aria-label"))).toEqual(["Ok", "Aplauso", "Foco", "De olho"]);
    await clicar(tela.caixa.querySelector("article button[aria-label='Aplauso']"));
    expect(c.reagir).toHaveBeenCalledWith("m0000000-0000-4000-8000-000000000001", "aplauso");
    const chip = tela.caixa.querySelector("article ul[aria-label='Reações'] button") as HTMLButtonElement;
    expect(chip.getAttribute("aria-label")).toBe("Aplauso: 1 reação");
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(tela.caixa.querySelector("ul[aria-label='Escolha uma reação']")).toBeNull(); // a barra fecha ao reagir
  });

  it("lista conversas com não lidas e a busca de pessoas inicia uma conversa nova", async () => {
    tela = montar();
    const c = cliente({ conversas: vi.fn(async () => ok<Conversa[]>([{ id: ANA, nome: "Assessor Fiscalização", avatar_versao: null, handle: "assessor.fisc", ultima_em: "2026-12-08T11:00:00Z", nao_lidas: 2 }])) });
    await tela.render(<Mensagens cliente={c} {...props} />);
    const item = porTexto("Assessor Fiscalização");
    expect(item?.textContent).toContain("2 não lidas");
    expect(porTexto("Estagiária Atend.")).toBeUndefined(); // só aparece na busca
    await digitar(tela.caixa.querySelector("input[type='search']"), "estagiaria");
    await clicar(porTexto("Estagiária Atend."));
    expect(c.mensagens).toHaveBeenLastCalledWith({ tipo: "direta", com: BIA });
    expect(window.location.hash).toBe(`#/equipe/mensagens/${BIA}`);
  });

  it("toca o som de aviso quando chega mensagem de outra pessoa (e só com o som ligado)", async () => {
    vi.useFakeTimers();
    tela = montar();
    const nova = mensagem({ id: "m0000000-0000-4000-8000-000000000009", texto: "Chegou agora" });
    const mensagens = vi
      .fn()
      .mockResolvedValueOnce(ok({ itens: [mensagem()], proximo_cursor: null }))
      .mockResolvedValue(ok({ itens: [nova, mensagem()], proximo_cursor: null }));
    const c = cliente({ mensagens });
    await tela.render(<Mensagens cliente={c} {...props} somAtivo />);
    expect(tocarAviso).not.toHaveBeenCalled(); // a primeira carga é muda
    await vi.advanceTimersByTimeAsync(20_000);
    await esperar();
    expect(tocarAviso).toHaveBeenCalledTimes(1);
    expect(tela.caixa.textContent).toContain("Chegou agora");
  });

  it("atualiza a conversa aberta sozinha, de 20 em 20 segundos", async () => {
    vi.useFakeTimers();
    tela = montar();
    const c = cliente();
    await tela.render(<Mensagens cliente={c} {...props} />);
    const antes = c.mensagens.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    await esperar();
    expect(c.mensagens.mock.calls.length).toBe(antes + 1);
  });
});

describe("Equipe — exportação (PR #58)", () => {
  it("botão Exportar CSV aponta para o resumo da equipe, como download", async () => {
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <EquipeTela cliente={cliente()} usuarioId={EU} areas={[]} agora={AGORA} />
      </ProvedorAvisos>,
    );
    const link = [...document.querySelectorAll("a")].find((a) => a.textContent?.includes("Exportar CSV")) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/equipe/exportar.csv");
    expect(link.hasAttribute("download")).toBe(true);
  });
});
