// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import type {
  ClienteEquipe,
  Conversa,
  Heatmap,
  Membro,
  Mensagem,
  PerfilEquipe,
  Reacao,
  ResumoEquipe,
} from "./api";
import { ehMensagem, ehPerfilEquipe, ehResumoEquipe } from "./api";
import { EquipeTela } from "./EquipeTela";
import { Mensagens } from "./Mensagens";
import { PerfilPessoa } from "./PerfilPessoa";
import { PessoasAtividade } from "./PessoasAtividade";
import { rotuloDePresenca } from "./tempo";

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
const AGORA = new Date(2026, 11, 8, 15, 0, 0);
const SEGREDO = "Segredo do denunciante";

const membro = (parcial: Partial<Membro> = {}): Membro => ({
  id: EU,
  nome: "Coordenadora Atend.",
  handle: "coordenadora.atend",
  avatar_versao: null,
  ultimo_acesso_em: new Date(2026, 11, 8, 14, 55).toISOString(),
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
    membro({ id: ANA, nome: "Assessor Fiscalização", handle: "assessor.fisc", online: false, ativo_hoje: true, ultimo_acesso_em: new Date(2026, 11, 8, 9, 5).toISOString(), entregas_semana: 1, areas: [{ codigo: "fiscalizacao", nome: "Fiscalização" }] }),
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
    expect(rotuloDePresenca({ online: false, ultimo_acesso_em: new Date(2026, 11, 8, 9, 5).toISOString() }, AGORA)).toBe("Ativo hoje às 09:05");
    expect(rotuloDePresenca({ online: false, ultimo_acesso_em: new Date(2026, 11, 5, 18, 30).toISOString() }, AGORA)).toBe("Último acesso em 05/12 às 18:30");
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
    expect(t).toContain("Fiscalização · assessor");
    expect(t).toContain("Responder o ofício");
    expect(document.querySelector("svg[data-micro='mapa-de-calor']")?.getAttribute("aria-label")).toContain("Atividade de Assessor Fiscalização");
    expect(document.querySelector(`a[href='#/equipe/mensagens/${ANA}']`)?.textContent).toContain("Enviar mensagem");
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
    expect(document.querySelector("a[href^='#/equipe/mensagens/']")).toBeNull();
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

  it("envia para o mural, limpa o campo e acrescenta a mensagem", async () => {
    tela = montar();
    const c = cliente();
    await tela.render(<Mensagens cliente={c} {...props} />);
    await digitar(tela.caixa.querySelector("textarea"), "  Reunião às 15h  ");
    await clicar([...tela.caixa.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Enviar"));
    expect(c.enviar).toHaveBeenCalledWith({ texto: "Reunião às 15h" });
    expect(tela.caixa.querySelector("textarea")?.value).toBe("");
    expect(tela.caixa.textContent).toContain("Reunião às 15h");
  });

  it("a conversa direta do endereço envia com destinatário e marca as notificações como lidas", async () => {
    tela = montar();
    const c = cliente({ mensagens: vi.fn(async () => ok({ itens: [], proximo_cursor: null })) });
    await tela.render(<Mensagens cliente={c} {...props} conversaCom={ANA} />);
    expect(c.mensagens).toHaveBeenCalledWith({ tipo: "direta", com: ANA });
    expect(c.marcarConversaLida).toHaveBeenCalledWith(ANA);
    expect(tela.caixa.querySelector("h2")?.textContent).toBe("Conversa com Assessor Fiscalização");
    expect(tela.caixa.textContent).toContain("Só você e a outra pessoa veem esta conversa.");
    await digitar(tela.caixa.querySelector("textarea"), "Pode revisar o ofício?");
    await clicar([...tela.caixa.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Enviar"));
    expect(c.enviar).toHaveBeenCalledWith({ texto: "Pode revisar o ofício?", destinatario_id: ANA });
  });

  it("recado de área envia com area_id", async () => {
    tela = montar();
    const c = cliente();
    await tela.render(<Mensagens cliente={c} {...props} />);
    await digitar(tela.caixa.querySelector("select"), AREA_ATEND);
    expect(c.mensagens).toHaveBeenCalledWith({ tipo: "area", areaId: AREA_ATEND });
    await digitar(tela.caixa.querySelector("textarea"), "Recado");
    await clicar([...tela.caixa.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Enviar"));
    expect(c.enviar).toHaveBeenCalledWith({ texto: "Recado", area_id: AREA_ATEND });
  });

  it("não envia vazio nem acima de 1.000 caracteres, e mostra o contador", async () => {
    tela = montar();
    const c = cliente();
    await tela.render(<Mensagens cliente={c} {...props} />);
    const enviar = () => [...tela!.caixa.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Enviar") as HTMLButtonElement;
    expect(enviar().disabled).toBe(true);
    await digitar(tela.caixa.querySelector("textarea"), "x".repeat(1001));
    expect(enviar().disabled).toBe(true);
    expect(tela.caixa.textContent).toContain("1001/1000");
    await digitar(tela.caixa.querySelector("textarea"), "x".repeat(1000));
    expect(enviar().disabled).toBe(false);
  });

  it("falha no envio mantém o texto no campo e explica", async () => {
    tela = montar();
    const c = cliente({ enviar: vi.fn(async () => falha(422, "muitas_mensagens")) });
    await tela.render(<Mensagens cliente={c} {...props} />);
    await digitar(tela.caixa.querySelector("textarea"), "Importante");
    await clicar([...tela.caixa.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Enviar"));
    expect(tela.caixa.querySelector("textarea")?.value).toBe("Importante");
    expect(tela.caixa.querySelector("p[role='alert']")?.textContent).toContain("Muitas mensagens em pouco tempo");
  });

  it("reação em pílula: aria-pressed, contagem e chamada ao cliente", async () => {
    tela = montar();
    const c = cliente();
    await tela.render(<Mensagens cliente={c} {...props} />);
    const pilula = () => tela!.caixa.querySelector("article button[aria-label^='Aplauso']") as HTMLButtonElement;
    expect(pilula().getAttribute("aria-pressed")).toBe("false");
    await clicar(pilula());
    expect(c.reagir).toHaveBeenCalledWith("m0000000-0000-4000-8000-000000000001", "aplauso");
    expect(pilula().getAttribute("aria-pressed")).toBe("true");
    expect(pilula().getAttribute("aria-label")).toBe("Aplauso: 1 reação");
    expect(tela.caixa.querySelectorAll("article ul[aria-label='Reações'] button")).toHaveLength(4);
  });

  it("lista conversas com não lidas e oferece iniciar uma nova", async () => {
    tela = montar();
    const c = cliente({ conversas: vi.fn(async () => ok<Conversa[]>([{ id: ANA, nome: "Assessor Fiscalização", avatar_versao: null, handle: "assessor.fisc", ultima_em: "2026-12-08T11:00:00Z", nao_lidas: 2 }])) });
    await tela.render(<Mensagens cliente={c} {...props} />);
    const link = tela.caixa.querySelector(`nav a[href='#/equipe/mensagens/${ANA}']`);
    expect(link?.textContent).toContain("Assessor Fiscalização");
    expect(link?.textContent).toContain("2 não lidas");
    await digitar(tela.caixa.querySelectorAll("select")[1], BIA);
    expect(window.location.hash).toBe(`#/equipe/mensagens/${BIA}`);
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
