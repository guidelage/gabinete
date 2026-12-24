// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import {
  botao,
  clicar,
  digitar,
  falha,
  montar,
  ok,
  opcoesDe,
} from "../mesa/teste-apoio";
import { equipeDoHash, rotaDoHash } from "../rota";
import type { CatalogoDeCargos, ClienteEquipe, MembroGestao, NoOrganograma, PerfilEquipe } from "./api";
import { ehCatalogoDeCargos } from "./api";
import { ACESSO, Cargos } from "./Cargos";
import { EquipeTela } from "./EquipeTela";
import { GestaoEquipe, mensagemDaGestao } from "./GestaoEquipe";
import { Organograma, montarArvore, versaoDoAvatar } from "./Organograma";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  window.location.hash = "";
});
beforeEach(() => {
  window.location.hash = "";
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const DEP = id(1);
const CHEFE = id(2);
const COORD = id(3);
const ASSES = id(4);
const ESTAG = id(5);
const SOLTO = id(8);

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

const NOS: NoOrganograma[] = [
  no({ id: DEP, nome: "Gabriel Costenaro", papel: "deputado", nivel: "N1", titulo_cargo: "Deputado Estadual", online: true, handle: "gabriel" }),
  no({ id: CHEFE, nome: "Chefe de Gabinete", papel: "chefia", nivel: "N1", titulo_cargo: "Chefe de Gabinete", gestor_id: DEP, areas: [{ codigo: "chefia", nome: "Chefia" }] }),
  no({ id: COORD, nome: "Coordenadora Atend.", papel: "coordenador", nivel: "N2", titulo_cargo: "Coordenadora de Atendimento", gestor_id: CHEFE, online: true, areas: [{ codigo: "atendimento", nome: "Atendimento" }] }),
  no({ id: ASSES, nome: "Assessor Fiscalização", papel: "assessor", nivel: "N3", gestor_id: CHEFE, areas: [{ codigo: "fiscalizacao", nome: "Fiscalização" }] }),
  no({ id: ESTAG, nome: "Estagiária Atend.", papel: "estagiario", nivel: "N4", gestor_id: COORD, areas: [{ codigo: "atendimento", nome: "Atendimento" }] }),
  no({ id: SOLTO, nome: "Pessoa Sem Gestor", papel: "assessor", nivel: "N3", gestor_id: null }),
];

const CATALOGO: CatalogoDeCargos = {
  resumo: { cargos_ativos: 5, pessoas_ativas: 7, perfis_gestores: 2, perfis_so_leitura: 1 },
  niveis: [
    { nivel: "N1", nome: "Deputado e Chefia", descricao: "Decidem a agenda do mandato.", escopo: "Todo o gabinete, todas as áreas.", membros: 2, capacidades: [{ modulo: "flow", rotulo: "Flow30", acesso: "gere_aprova" }, { modulo: "disk", rotulo: "Disk30", acesso: "gere_aprova" }, { modulo: "crm", rotulo: "CRM30", acesso: "gere_aprova" }] },
    { nivel: "N2", nome: "Coordenador de área", descricao: "Coordena a própria área.", escopo: "A própria área.", membros: 1, capacidades: [{ modulo: "flow", rotulo: "Flow30", acesso: "cria_edita" }, { modulo: "disk", rotulo: "Disk30", acesso: "gere_aprova" }, { modulo: "crm", rotulo: "CRM30", acesso: "cria_edita" }] },
    { nivel: "N3", nome: "Assessor parlamentar", descricao: "Executa as demandas.", escopo: "Os cards da área e os que lhe foram compartilhados.", membros: 2, capacidades: [{ modulo: "flow", rotulo: "Flow30", acesso: "cria_edita" }, { modulo: "crm", rotulo: "CRM30", acesso: "so_ve" }] },
    { nivel: "N4", nome: "Apoio e estágio", descricao: "Apoia a equipe.", escopo: "Só o que lhe foi atribuído.", membros: 1, capacidades: [{ modulo: "flow", rotulo: "Flow30", acesso: "so_ve" }, { modulo: "crm", rotulo: "CRM30", acesso: "nenhum" }] },
    { nivel: "ESP_AUDITORIA", nome: "Auditoria", descricao: "Lê a trilha de auditoria.", escopo: "Só a trilha, sem dado de cidadão.", membros: 1, capacidades: [{ modulo: "flow", rotulo: "Flow30", acesso: "nenhum" }] },
    { nivel: "ESP_ADMIN", nome: "Admin de identidade", descricao: "Vincula contas ao provedor.", escopo: "Só o vínculo de identidade.", membros: 0, capacidades: [{ modulo: "flow", rotulo: "Flow30", acesso: "nenhum" }] },
  ],
};

const PERFIL = (pid: string): PerfilEquipe =>
  ({
    id: pid,
    nome: "Coordenadora Atend.",
    handle: "coordenadora.atend",
    avatar_versao: null,
    ultimo_acesso_em: null,
    online: true,
    ativo_hoje: true,
    entregas_semana: 3,
    atividade_7d: [0, 1, 0, 2, 4, 0, 3],
    areas: [],
    papeis: [],
    funcional: [],
    heatmap: { dias: 28, celulas: [], maximo: 0, total: 0 },
    diario: [],
    totais_28d: { criados: 0, movidos: 0, concluidos: 0, notas: 0, mensagens: 0, total: 0 },
    feed: [],
    eu: false,
  }) as PerfilEquipe;

type Parcial = Partial<{ [K in keyof ClienteEquipe]: ReturnType<typeof vi.fn> }>;
function cliente(p: Parcial = {}): ClienteEquipe & { [K in keyof ClienteEquipe]: ReturnType<typeof vi.fn> } {
  return {
    organograma: vi.fn(async () => ok({ nos: NOS, pode_editar: false })),
    cargos: vi.fn(async () => ok(CATALOGO)),
    resumo: vi.fn(async () => ok({ membros: [], online: 0, ativos_hoje: 0, heatmap: { dias: 28, celulas: [], maximo: 0, total: 0 } })),
    pessoa: vi.fn(async (pid: string) => ok(PERFIL(pid))),
    mensagens: vi.fn(async () => ok({ itens: [], proximo_cursor: null })),
    conversas: vi.fn(async () => ok([])),
    ...p,
  } as never;
}

const nosVisiveis = () => [...document.querySelectorAll("[data-no]")].map((e) => e.getAttribute("data-no"));

describe("montarArvore — a hierarquia sem confiar cegamente no gestor_id", () => {
  it("liga cada pessoa ao gestor, separa quem está solto e ordena por nível", () => {
    const a = montarArvore(NOS);
    expect(a.raizes).toEqual([DEP]);
    expect(a.filhos.get(DEP)).toEqual([CHEFE]);
    expect(a.filhos.get(CHEFE)).toEqual([COORD, ASSES]); // N2 antes de N3
    expect(a.filhos.get(COORD)).toEqual([ESTAG]);
    expect(a.soltas).toEqual([SOLTO]);
  });

  it("ciclo (A -> B -> A), gestor de si mesmo e gestor que não existe viram 'sem gestor'", () => {
    const a = no({ id: id(11), nome: "Ana", nivel: "N2", gestor_id: id(12) });
    const b = no({ id: id(12), nome: "Bia", nivel: "N2", gestor_id: id(11) });
    const c = no({ id: id(13), nome: "Caio", nivel: "N3", gestor_id: id(13) });
    const d = no({ id: id(14), nome: "Davi", nivel: "N3", gestor_id: id(99) });
    const arvore = montarArvore([a, b, c, d]);
    // O ciclo é quebrado: os dois continuam na árvore, um sob o outro, e nenhum vira laço.
    expect(arvore.raizes).toHaveLength(1);
    expect(arvore.pai.size).toBe(1);
    expect(arvore.soltas.sort()).toEqual([id(13), id(14)].sort());
  });

  it("sem nenhum gestor_id, só o nível N1 vira raiz; o resto fica em 'sem gestor'", () => {
    const a = montarArvore(NOS.map((n) => ({ ...n, gestor_id: null })));
    // A chefia (N1) é re-parenteada sob o deputado mesmo sem gestor_id (PR #60): só o deputado é raiz.
    expect(a.raizes).toEqual([DEP]);
    expect(a.filhos.get(DEP)).toEqual([CHEFE]);
    expect(a.soltas).toHaveLength(4);
  });

  it("duas chefias (N1) ficam sob o deputado, cada uma com o seu ramo (co-chefia)", () => {
    const outra = id(21);
    const a = montarArvore([...NOS, no({ id: outra, nome: "Segunda Chefe", papel: "chefia", nivel: "N1", gestor_id: null })]);
    expect(a.raizes).toEqual([DEP]);
    expect(a.filhos.get(DEP)).toEqual(expect.arrayContaining([CHEFE, outra]));
    expect(a.filhos.get(DEP)).toHaveLength(2);
    expect(a.filhos.get(CHEFE)).toEqual([COORD, ASSES]);
  });

  it("a versão da foto vem de /pessoas/<id>/avatar?v=N", () => {
    expect(versaoDoAvatar(`/pessoas/${DEP}/avatar?v=3`)).toBe(3);
    expect(versaoDoAvatar(null)).toBeNull();
    expect(versaoDoAvatar("/x")).toBeNull();
  });
});

describe("Organograma", () => {
  const render = (c: ReturnType<typeof cliente>, abrir = vi.fn()) =>
    tela!.render(
      <ProvedorAvisos>
        <Organograma cliente={c} aoAbrirPessoa={abrir} />
      </ProvedorAvisos>,
    );

  it("desenha Deputado, Chefia, Coordenação e Estágio de cima para baixo, com cargo, área, presença, nível e conectores SVG", async () => {
    tela = montar();
    await render(cliente());

    expect(nosVisiveis()).toEqual([DEP, CHEFE, COORD, ESTAG, ASSES]);
    const raiz = document.querySelector(`[data-no='${DEP}']`)!;
    expect(raiz.textContent).toContain("Gabriel Costenaro");
    expect(raiz.textContent).toContain("Deputado Estadual");
    expect(raiz.querySelector("[data-presenca='online']")).not.toBeNull();
    expect(document.querySelector(`[data-no='${ASSES}']`)?.textContent).toContain("Assessoria"); // sem cargo escrito: o papel
    expect(document.querySelector(`[data-cartao-no='${COORD}']`)?.textContent).toContain("N2");
    // A área aparece no cartão, nos dois níveis de densidade.
    expect(document.querySelector(`[data-cartao-no='${COORD}'] [data-areas-do-no]`)?.textContent).toBe("Atendimento");
    // Conectores: uma curva SVG por vínculo (Deputado>Chefe, Chefe>Coord, Chefe>Assessor, Coord>Estagiária); nenhum em quem é raiz.
    expect([...document.querySelectorAll("path[data-ligacao]")].map((p) => p.getAttribute("data-ligacao")).sort()).toEqual(
      [`${DEP}>${CHEFE}`, `${CHEFE}>${COORD}`, `${CHEFE}>${ASSES}`, `${COORD}>${ESTAG}`].sort(),
    );
    expect(document.querySelector("path[data-ligacao]")?.getAttribute("d")).toMatch(/^M [\d.]+ [\d.]+ C /);
    // Posição de cada geração: o filho está abaixo do pai (y maior).
    const y = (pid: string) => Number(document.querySelector(`[data-no='${pid}'] [data-posicao]`)!.getAttribute("data-posicao")!.split(",")[1]);
    expect(y(DEP)).toBeLessThan(y(CHEFE));
    expect(y(CHEFE)).toBeLessThan(y(COORD));
    expect(y(COORD)).toBeLessThan(y(ESTAG));
    expect(y(COORD)).toBe(y(ASSES));
    // Quem está sem gestor aparece à parte.
    expect(document.querySelector("section[aria-label='Sem gestor definido']")?.textContent).toContain("Pessoa Sem Gestor");
    expect(document.body.textContent).toContain("6 pessoas na equipe ativa · 2 online agora");
    // O leitor de tela ouve a quem a pessoa reporta.
    expect(document.querySelector(`[data-cartao-no='${COORD}']`)?.getAttribute("aria-label")).toContain("reporta a Chefe de Gabinete");
  });

  it("duas chefias de gabinete aparecem lado a lado sob o deputado, cada uma com a sua área e o seu ramo", async () => {
    const outra = id(22);
    tela = montar();
    await render(
      cliente({
        organograma: vi.fn(async () =>
          ok({
            pode_editar: false,
            nos: [
              ...NOS,
              no({
                id: outra,
                nome: "Segunda Chefe",
                papel: "chefia",
                nivel: "N1",
                titulo_cargo: "Chefe de Gabinete",
                gestor_id: null,
                areas: [{ codigo: "articulacao", nome: "Articulação Política" }],
              }),
            ],
          }),
        ),
      }),
    );
    // As duas chefias saem do deputado (duas curvas) e ficam na mesma linha (mesmo y), uma ao lado da outra.
    const ligacoes = [...document.querySelectorAll("path[data-ligacao]")].map((p) => p.getAttribute("data-ligacao"));
    expect(ligacoes).toEqual(expect.arrayContaining([`${DEP}>${CHEFE}`, `${DEP}>${outra}`]));
    const pos = (pid: string) => document.querySelector(`[data-no='${pid}'] [data-posicao]`)!.getAttribute("data-posicao")!.split(",").map(Number);
    expect(pos(CHEFE)[1]).toBe(pos(outra)[1]);
    expect(pos(CHEFE)[0]).not.toBe(pos(outra)[0]);
    // Cada uma exibe a sua área e o seu cargo.
    expect(document.querySelector(`[data-cartao-no='${CHEFE}'] [data-areas-do-no]`)?.textContent).toBe("Chefia");
    expect(document.querySelector(`[data-cartao-no='${outra}'] [data-areas-do-no]`)?.textContent).toBe("Articulação Política");
    expect(document.querySelector(`[data-cartao-no='${outra}']`)?.textContent).toContain("Chefe de Gabinete");
    // O ramo da primeira chefia continua nela.
    expect(ligacoes).toContain(`${CHEFE}>${COORD}`);
  });

  it("o palco é uma região navegável com zoom, centralizar e enquadrar, e leva a árvore em um canvas móvel", async () => {
    tela = montar();
    await render(cliente());
    const palco = document.querySelector("[data-organograma='palco']")!;
    expect(palco.getAttribute("role")).toBe("region");
    expect(palco.getAttribute("tabindex")).toBe("0");
    expect(palco.className).toContain("overflow-hidden");
    expect(palco.querySelector("[data-organograma='canvas']")).not.toBeNull();
    for (const rotulo of ["Diminuir o zoom", "Aumentar o zoom", "Centralizar", "Enquadrar tudo"]) {
      expect(palco.querySelector(`button[aria-label='${rotulo}']`), rotulo).not.toBeNull();
    }
    await clicar(palco.querySelector("button[aria-label='Aumentar o zoom']"));
    expect(palco.textContent).toMatch(/\d+%/);
    // Quem só lê não vê menu, alça nem pontos de ligação.
    expect(document.querySelector("[data-menu-no]")).toBeNull();
    expect(document.querySelector("[data-alca-no]")).toBeNull();
    expect(document.querySelector("[data-ponto-saida]")).toBeNull();
  });

  it("filtrar por área mantém a cadeia de gestores acima e tracejado em quem só está de passagem", async () => {
    tela = montar();
    await render(cliente());
    await digitar(document.getElementById("organograma-area"), "atendimento");
    expect(nosVisiveis()).toEqual([DEP, CHEFE, COORD, ESTAG]);
    expect(document.querySelector(`[data-no='${ASSES}']`)).toBeNull();
    expect(document.querySelector(`[data-cartao-no='${DEP}']`)?.className).toContain("border-dashed");
    expect(document.querySelector(`[data-cartao-no='${COORD}']`)?.className).not.toContain("border-dashed");
    expect(document.querySelector("section[aria-label='Sem gestor definido']")).toBeNull();
  });

  it("densidade Detalhado soma @handle e o nome do nível; a área aparece nos dois", async () => {
    tela = montar();
    await render(cliente());
    expect(document.querySelector(`[data-cartao-no='${DEP}']`)?.textContent).not.toContain("@gabriel");
    expect(document.querySelector(`[data-cartao-no='${COORD}']`)?.textContent).not.toContain("Coordenação de área");
    expect(document.querySelector(`[data-cartao-no='${COORD}']`)?.className).toContain("h-[4.5rem]");
    await clicar([...document.querySelectorAll("[role='tab']")].find((t) => t.textContent === "Detalhado"));
    expect(document.querySelector(`[data-cartao-no='${DEP}']`)?.textContent).toContain("@gabriel");
    expect(document.querySelector(`[data-cartao-no='${COORD}']`)?.textContent).toContain("Coordenação de área");
    expect(document.querySelector(`[data-cartao-no='${COORD}'] [data-areas-do-no]`)?.textContent).toBe("Atendimento");
    expect(document.querySelector(`[data-cartao-no='${COORD}']`)?.className).toContain("h-24");
  });

it("clicar no cartão abre a pessoa", async () => {
    const abrir = vi.fn();
    tela = montar();
    await render(cliente(), abrir);
    await clicar(document.querySelector(`[data-cartao-no='${COORD}']`));
    expect(abrir).toHaveBeenCalledWith(COORD);
  });

  it("falha mostra o erro com 'Tentar de novo'", async () => {
    const c = cliente({ organograma: vi.fn(async () => falha(500, "erro")) });
    tela = montar();
    await render(c);
    expect(botao(document.body, "Tentar de novo")).toBeDefined();
  });
});

describe("Cargos", () => {
  it("4 KPIs, um cartão por nível (N1 a N4 e os especiais) e chips com barras de acesso por módulo", async () => {
    tela = montar();
    await tela.render(<Cargos cliente={cliente()} />);

    const kpis = document.querySelector("section[aria-label='Resumo dos cargos']")!;
    expect(kpis.children).toHaveLength(4);
    expect(kpis.textContent).toContain("Cargos ativos");
    expect(kpis.textContent).toContain("Perfis gestores");
    expect(kpis.textContent).toContain("Perfis só leitura");

    expect([...document.querySelectorAll("article[data-cargo]")].map((a) => a.getAttribute("data-cargo"))).toEqual([
      "N1", "N2", "N3", "N4", "ESP_AUDITORIA", "ESP_ADMIN",
    ]);
    expect(document.querySelector("section[aria-label='Perfis especiais']")?.querySelectorAll("article")).toHaveLength(2);

    const n2 = document.querySelector("article[data-cargo='N2']")!;
    expect(n2.textContent).toContain("Coordenador de área");
    expect(n2.textContent).toContain("A própria área.");
    expect(n2.querySelector(".font-display.text-2xl")?.textContent).toBe("1");
    const disk = n2.querySelector("li[data-modulo='disk']")!;
    expect(disk.querySelector("[data-acesso='gere_aprova']")).not.toBeNull();
    expect(disk.textContent).toContain("aprova e gere");
    expect(n2.querySelector("li[data-modulo='flow']")?.textContent).toContain("cria e edita");
    expect(document.querySelector("article[data-cargo='N4'] li[data-modulo='crm']")?.textContent).toContain("sem acesso");
    // Três barras por chip; as acesas seguem o nível de acesso.
    expect(disk.querySelectorAll("[data-acesso] > span")).toHaveLength(3);
    expect([...disk.querySelectorAll("[data-acesso] > span")].filter((s) => s.className.includes("bg-texto")).length).toBe(ACESSO.gere_aprova.barras);
    expect([...document.querySelector("article[data-cargo='N3'] li[data-modulo='crm']")!.querySelectorAll("[data-acesso] > span")].filter((s) => s.className.includes("bg-texto")).length).toBe(1);
  });

  it("valida o contrato do catálogo", () => {
    expect(ehCatalogoDeCargos(CATALOGO)).toBe(true);
    expect(ehCatalogoDeCargos({ ...CATALOGO, niveis: [{ ...CATALOGO.niveis[0], nivel: "N9" }] })).toBe(false);
    expect(ehCatalogoDeCargos({ ...CATALOGO, resumo: { cargos_ativos: 1 } })).toBe(false);
  });
});

describe("Equipe: abas Organograma e Cargos", () => {
  const props = { usuarioId: DEP, areas: [] };
  const render = (c: ReturnType<typeof cliente>, extra: { podeGerir?: boolean } = {}) =>
    tela!.render(
      <ProvedorAvisos>
        <EquipeTela cliente={c} {...props} {...extra} />
      </ProvedorAvisos>,
    );

  it("os endereços #/equipe/organograma e #/equipe/cargos pertencem à Equipe", () => {
    expect(equipeDoHash("#/equipe/organograma")?.aba).toBe("organograma");
    expect(equipeDoHash("#/equipe/cargos")?.aba).toBe("cargos");
    expect(rotaDoHash("#/equipe/cargos")).toBe("equipe");
  });

  it("a aba Organograma abre a árvore e o clique no cartão abre o perfil (heatmap e mensagem) sem trocar de aba", async () => {
    window.location.hash = "#/equipe/organograma";
    const c = cliente();
    tela = montar();
    await render(c);
    expect(document.querySelector("[role='tab'][aria-selected='true']")?.textContent).toBe("Organograma");
    await clicar(document.querySelector(`[data-cartao-no='${COORD}']`));
    expect(c.pessoa).toHaveBeenCalledWith(COORD);
    expect(document.querySelector("dialog")?.textContent).toContain("Coordenadora Atend.");
    expect(document.querySelector("dialog [data-acao-perfil='mensagem']")).not.toBeNull();
    expect(document.querySelector("[role='tab'][aria-selected='true']")?.textContent).toBe("Organograma");
    expect(window.location.hash).toBe("#/equipe/organograma");
  });

  it("trocar para Cargos muda o endereço e carrega o catálogo", async () => {
    const c = cliente();
    tela = montar();
    await render(c);
    await clicar([...document.querySelectorAll("[role='tab']")].find((t) => t.textContent === "Cargos"));
    expect(window.location.hash).toBe("#/equipe/cargos");
    expect(c.cargos).toHaveBeenCalled();
    expect(document.querySelectorAll("article[data-cargo]")).toHaveLength(6);
  });
});

describe("Gestão: cargo funcional e gestor", () => {
  const membro = (p: Partial<MembroGestao>): MembroGestao => ({
    id: ASSES,
    nome: "Ana Assessora",
    email: "ana@gabinete.example",
    handle: "ana",
    ativo: true,
    criado_em: "2026-11-01T10:00:00Z",
    desativado_em: null,
    papeis: [],
    protegido: false,
    areas: [],
    titulo_cargo: null,
    gestor_id: null,
    ...p,
  });
  const LISTA = [membro({ id: CHEFE, nome: "Chefe de Gabinete", titulo_cargo: "Chefe de Gabinete", papeis: ["chefia"], protegido: true }), membro({ gestor_id: CHEFE })];

  function render(c: ReturnType<typeof cliente>) {
    return tela!.render(
      <ProvedorAvisos>
        <GestaoEquipe cliente={c} usuarioId={DEP} ehDeputado />
      </ProvedorAvisos>,
    );
  }
  const gestao = (extra: Parcial = {}) =>
    cliente({ gestaoListar: vi.fn(async () => ok(LISTA)), gestaoEditar: vi.fn(async () => ok(LISTA[1]!)), ...extra });

  it("a lista mostra o cargo e a quem a pessoa reporta", async () => {
    tela = montar();
    await render(gestao());
    expect(document.querySelector("li[data-membro='" + ASSES + "']")?.textContent).toContain("reporta a Chefe de Gabinete");
  });

  it("editar manda só o que mudou: cargo funcional e gestor (e o gestor não oferece a própria pessoa)", async () => {
    const c = gestao();
    tela = montar();
    await render(c);
    await clicar(document.querySelector("button[aria-label='Editar Ana Assessora']"));
    const modal = document.querySelector("dialog")!;
    const gestor = modal.querySelector("[data-seletor][id$='-gestor']");
    expect((await opcoesDe(gestor)).map((o) => o.texto)).toEqual(["Sem gestor", "Chefe de Gabinete · Chefe de Gabinete"]);
    await digitar(modal.querySelector("input[id$='-cargo']"), "Assessora Parlamentar");
    await digitar(gestor, "");
    await clicar(botao(modal, "Salvar alterações"));
    expect(c.gestaoEditar).toHaveBeenCalledWith(ASSES, { papel_global: "nenhum", areas: [], titulo_cargo: "Assessora Parlamentar", gestor_id: null });
  });

  it("ciclo no organograma volta como erro da API e a tela explica", async () => {
    const c = gestao({ gestaoEditar: vi.fn(async () => falha(409, "gestor_ciclo")) });
    tela = montar();
    await render(c);
    await clicar(document.querySelector("button[aria-label='Editar Ana Assessora']"));
    const modal = document.querySelector("dialog")!;
    await digitar(modal.querySelector("input[id$='-cargo']"), "Outro cargo");
    await clicar(botao(modal, "Salvar alterações"));
    expect(modal.textContent).toContain("criaria um ciclo no organograma");
    expect(mensagemDaGestao(falha(409, "gestor_invalido"))).toContain("gestor");
  });
});
