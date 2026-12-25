// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../App";
import type { Usuario } from "../api";
import { ProvedorAvisos } from "../components/ui/toast";
import type { Card } from "../mesa/api";
import {
  AREA_ATEND,
  AREA_FISC,
  area,
  card,
  clicar,
  clienteFalso,
  digitar,
  esperar,
  montar,
  ok,
  pagina,
} from "../mesa/teste-apoio";
import type { ClienteDoSininho } from "../notificacoes/api";
import { rotaDoHash } from "../rota";
import { PALETAS } from "../tema";
import { consumirPerguntaDaCentral } from "../consulta/conversas-util";
import { CHIPS_DA_CENTRAL } from "./BarraDeConsulta";
import { HubInicio, dataEditorialHoje, saudacaoDoHorario } from "./HubInicio";

let tela: ReturnType<typeof montar> | undefined;

const USUARIO: Usuario = {
  id: "00000000-0000-4000-8000-000000000003",
  nome: "Gabriel Costenaro",
  nome_institucional: "Gabriel Costenaro",
  nome_exibicao: null,
  handle: "gabriel.costenaro",
  avatar_versao: null,
  areas: ["atendimento", "fiscalizacao"],
  papeis: ["chefia"],
  url_conta: null,
};

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, pode_escrever: true });
const FISC = area({ id: AREA_FISC, codigo: "fiscalizacao", nome: "Fiscalização", pode_escrever: true });
const AGORA = new Date(2026, 11, 6, 10, 30, 0); // domingo, 6 de dezembro de 2026, 10:30

function clienteNotifFalso(naoLidas = 3): ClienteDoSininho {
  return {
    contagem: vi.fn(async () => ok({ nao_lidas: naoLidas })),
    listar: vi.fn(async () => ok({ itens: [], proximo_cursor: null })),
    marcarLida: vi.fn(async () => ok(null)),
    marcarTodasComoLidas: vi.fn(async () => ok({ marcadas: 0 })),
  };
}

/** Os `aria-label` das listas da sidebar, na ordem (as seções e os atalhos rápidos). */
function rotulosDosGrupos(menu: Element): (string | null)[] {
  return [...menu.querySelectorAll("ul[aria-label]")].map((u) => u.getAttribute("aria-label"));
}

/** O texto dos itens de uma seção da sidebar, na ordem. */
function itensDoGrupo(menu: Element, titulo: string): string[] {
  return [...(menu.querySelector(`ul[aria-label='${titulo}']`)?.querySelectorAll("a, button") ?? [])].map((i) => i.textContent?.trim() ?? "");
}

async function assentar(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await esperar();
}

/** Espera o elemento aparecer (polling com prazo), em vez de contar ciclos: no CI a tela assenta mais devagar. */
async function aguardarElemento(seletor: string, prazoMs = 5000): Promise<Element> {
  const limite = Date.now() + prazoMs;
  for (;;) {
    const el = document.querySelector(seletor);
    if (el) return el;
    if (Date.now() > limite) throw new Error(`elemento não apareceu em ${prazoMs} ms: ${seletor}`);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  window.location.hash = "";
  document.documentElement.removeAttribute("data-paleta");
  document.documentElement.removeAttribute("data-tema");
});

describe("HubInicio — dados reais, módulos e interações", () => {
  const CARDS: Card[] = [
    card({
      id: "00000000-0000-4000-8000-000000000101",
      titulo: "Ofício vencido de saúde",
      status: "em_andamento",
      prioridade: "urgente",
      prazo_interno: "2026-12-01",
      situacao_prazo: "atrasado",
      responsavel_id: USUARIO.id,
      area_id: AREA_ATEND,
    }),
    card({
      id: "00000000-0000-4000-8000-000000000102",
      titulo: "Vistoria que vence hoje",
      status: "a_fazer",
      prioridade: "alta",
      prazo_interno: "2026-12-06",
      situacao_prazo: "atencao",
      responsavel_id: USUARIO.id,
      area_id: AREA_FISC,
      area_codigo: "fiscalizacao",
      convidado: true,
    }),
    card({
      id: "00000000-0000-4000-8000-000000000103",
      titulo: "Relatório em andamento",
      status: "em_andamento",
      prioridade: "media",
      prazo_interno: "2026-12-15",
      situacao_prazo: "em_dia",
      responsavel_id: USUARIO.id,
      area_id: AREA_ATEND,
    }),
    card({
      id: "00000000-0000-4000-8000-000000000104",
      titulo: "Card convidado em andamento de outra pessoa",
      status: "em_andamento",
      prioridade: "baixa",
      prazo_interno: null,
      situacao_prazo: "sem_prazo",
      responsavel_id: "00000000-0000-4000-8000-000000000999",
      area_id: AREA_FISC,
      area_codigo: "fiscalizacao",
      convidado: true,
    }),
    card({
      id: "00000000-0000-4000-8000-000000000105",
      titulo: "Demanda de rotina 5",
      status: "backlog",
      prioridade: "media",
      prazo_interno: null,
      situacao_prazo: "sem_prazo",
      responsavel_id: USUARIO.id,
      area_id: AREA_ATEND,
    }),
    card({
      id: "00000000-0000-4000-8000-000000000106",
      titulo: "Demanda excedente 6 (fora dos top 5)",
      status: "backlog",
      prioridade: "baixa",
      prazo_interno: null,
      situacao_prazo: "sem_prazo",
      responsavel_id: USUARIO.id,
      area_id: AREA_ATEND,
    }),
  ];

  it("PR #65: barra 'Pergunte algo ao Base30...' com 3 chips leva a pergunta à Consulta30; ícones idênticos aos da Sidebar", async () => {
    const cliente = clienteFalso({ minhaFila: vi.fn(async () => pagina(CARDS)) });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <HubInicio usuario={USUARIO} cliente={cliente} clienteNotificacoes={clienteNotifFalso()} areas={[ATEND, FISC]} aoAbrirAvisos={vi.fn()} agora={AGORA} />
      </ProvedorAvisos>,
    );
    await assentar();

    const barra = document.querySelector("section[aria-label='Pergunte ao Base30']") as HTMLElement;
    const campo = barra.querySelector("input") as HTMLInputElement;
    expect(campo.placeholder).toBe("Pergunte algo ao Base30...");
    expect([...barra.querySelectorAll("ul[aria-label='Perguntas sugeridas'] button")].map((b) => b.textContent)).toEqual([...CHIPS_DA_CENTRAL]);
    await digitar(campo, "quais demandas estão paradas?");
    await clicar(barra.querySelector("button[aria-label='Perguntar']"));
    expect(window.location.hash).toBe("#/consulta");
    expect(consumirPerguntaDaCentral()).toBe("quais demandas estão paradas?");
    expect(consumirPerguntaDaCentral()).toBeNull(); // consumida uma única vez

    // Ícone de cada módulo na Central === o da Sidebar (fonte única em icones-modulo)
    const icone = (base: string) => document.querySelector(`[data-icone-modulo='${base}'] svg`) as SVGElement;
    expect(icone("Flow").getAttribute("class")).toContain("lucide-columns-3");
    expect(icone("Disk").getAttribute("class")).toContain("lucide-headset");
    expect(icone("CRM").getAttribute("class")).toContain("lucide-contact-round");
    // o bloco do CRM30 ganhou cor de marca só com tokens (como Flow30 e Disk30), sem hex e sem o cinza neutro dos "Em breve"
    const blocoCrm = document.querySelector("[data-icone-modulo='CRM']") as HTMLElement;
    expect(blocoCrm.className).toContain("bg-marca-grafite");
    expect(blocoCrm.className).toContain("text-marca-ouro");
    expect(blocoCrm.className).not.toContain("text-texto-fraco");
    expect(icone("Radar").getAttribute("class")).toBeNull(); // o disco que era do Disk30, sem classe do lucide
    expect(icone("Radar").querySelector("circle")).not.toBeNull();
    expect(document.documentElement.innerHTML).not.toMatch(/#[0-9a-fA-F]{6}\b/);
  });

  it("renderiza cabeçalho editorial, 4 KPIs reais com WIP sem inflar convidados, 5 módulos e top 5 da fila", async () => {
    const cliente = clienteFalso({
      minhaFila: vi.fn(async () => pagina(CARDS)),
    });
    const notif = clienteNotifFalso(4);
    const aoAbrirAvisos = vi.fn();

    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <HubInicio
          usuario={USUARIO}
          cliente={cliente}
          clienteNotificacoes={notif}
          areas={[ATEND, FISC]}
          aoAbrirAvisos={aoAbrirAvisos}
          agora={AGORA}
        />
      </ProvedorAvisos>,
    );
    await assentar();

    // Cabeçalho editorial
    expect(document.body.textContent).toContain("Plataforma Base30 · Gabinete Gabriel Costenaro");
    expect(document.querySelector("h1")?.textContent).toContain("Bom dia, Gabriel");
    expect(document.body.textContent).toContain("@gabriel.costenaro");
    expect(document.body.textContent).toContain(dataEditorialHoje(AGORA));

    // Pulso Real (4 KPIs)
    const pulso = document.querySelector("section[aria-label='Pulso real']")!;
    expect(pulso.textContent).toContain("Na minha fila");
    expect(pulso.textContent).toContain("6");
    expect(pulso.textContent).toContain("Atrasadas / Hoje");
    expect(pulso.textContent).toContain("2"); // 1 atrasada + 1 vence hoje
    expect(pulso.textContent).toContain("2/3"); // WIP exclui convidado de terceiro
    expect(pulso.querySelector("[data-barra-segmentada]")).not.toBeNull();
    expect(pulso.textContent).toContain("Avisos não lidos");
    expect(pulso.textContent).toContain("4");

    // Grade dos 7 módulos (01..07) para a Chefia: Flow30, Disk30, CRM30, Fiscal30 e Cockpit ativos; Radar30 e Eixo30 em breve
    const modulos = [...document.querySelectorAll("article[data-modulo]")];
    expect(modulos).toHaveLength(7);
    expect(document.body.textContent).toContain("01 — 07");
    expect(modulos[0]?.textContent).toContain("01");
    expect(modulos[0]?.textContent).toContain("Flow30");
    expect(modulos[0]?.textContent).toContain("Ativo");
    expect(modulos[0]?.textContent).toContain("2 áreas · 6 na sua fila");
    expect(modulos[1]?.textContent).toContain("02");
    expect(modulos[1]?.textContent).toContain("Disk30");
    expect(modulos[1]?.textContent).toContain("Ativo");
    expect(modulos[1]?.getAttribute("aria-disabled")).toBeNull();
    expect(document.querySelector("nav[aria-label='Atalhos do Disk30'] a[href='#/disk']")).not.toBeNull();
    expect(modulos[2]?.textContent).toContain("03");
    expect(modulos[2]?.textContent).toContain("CRM30");
    expect(modulos[2]?.textContent).toContain("Ativo");
    expect(modulos[2]?.getAttribute("aria-disabled")).toBeNull();
    expect(document.querySelector("nav[aria-label='Atalhos do CRM30'] a[href='#/crm']")).not.toBeNull();
    expect(modulos[3]?.textContent).toContain("04");
    expect(modulos[3]?.textContent).toContain("Fiscal30");
    expect(modulos[3]?.textContent).toContain("Ativo");
    expect(modulos[3]?.getAttribute("aria-disabled")).toBeNull();
    expect(document.querySelector("nav[aria-label='Atalhos do Fiscal30'] a[href='#/fiscal']")).not.toBeNull();
    expect(modulos[4]?.textContent).toContain("05");
    expect(modulos[4]?.textContent).toContain("Cockpit");
    expect(modulos[4]?.textContent).not.toContain("Cockpit30");
    expect(modulos[4]?.textContent).toContain("Ativo");
    expect(modulos[4]?.getAttribute("aria-disabled")).toBeNull();
    expect(document.querySelector("nav[aria-label='Atalhos do Cockpit'] a[href='#/cockpit']")).not.toBeNull();
    for (const futuro of modulos.slice(5)) {
      expect(futuro.textContent).toContain("Em breve");
      expect(futuro.getAttribute("aria-disabled")).toBe("true");
    }

    // Atalhos diretos do Flow30
    const atalhos = [...document.querySelectorAll("nav[aria-label='Atalhos do Flow30'] a")].map((a) =>
      a.getAttribute("href"),
    );
    expect(atalhos).toEqual(["#/mesa", "#/tabela", "#/cronograma", "#/fila"]);

    // Bloco "Sua fila agora": no máximo 5 itens, ordenados por urgência, com link direto #/mesa/card/<uuid>
    const itens = [...document.querySelectorAll("section[aria-labelledby='hub-fila-titulo'] li a")];
    expect(itens).toHaveLength(5);
    expect(itens[0]?.textContent).toContain("Ofício vencido de saúde");
    expect(itens[0]?.getAttribute("href")).toBe("#/mesa/card/00000000-0000-4000-8000-000000000101");
    expect(itens[1]?.textContent).toContain("Vistoria que vence hoje");
    expect(itens[1]?.textContent).toContain("Convidado · Fiscalização");
    expect(document.body.textContent).not.toContain("Demanda excedente 6");

    // O primeiro KPI é o card escuro invertido (atenção imediata) e há micro-visualizações em SVG puro.
    expect(pulso.querySelector("[data-cartao='invertido']")?.textContent).toContain("Atrasadas / Hoje");
    expect(pulso.querySelector("svg[data-micro='anel']")).not.toBeNull();
    expect(pulso.querySelector("svg[data-micro='pilulas-da-semana']")).not.toBeNull();
    // Só a física do motion (opacity/transform) pode ir em style= (ADR 0014); nenhuma cor ou medida fixa.
    for (const el of pulso.querySelectorAll("[style]")) expect(el.getAttribute("style") ?? "").toMatch(/^(?:\s*(?:opacity|transform)\s*:[^;]*;?)+\s*$/);

    // Clique nos KPIs
    const botoesKpi = [...pulso.querySelectorAll("button")];
    await clicar(botoesKpi[0]);
    expect(window.location.hash).toBe("#/fila");
    await clicar(botoesKpi[2]);
    expect(window.location.hash).toBe("#/mesa");
    await clicar(botoesKpi[3]);
    expect(aoAbrirAvisos).toHaveBeenCalledTimes(1);

    // CSP: zero <style> injetado
    expect(document.querySelectorAll("style")).toHaveLength(0);
  });

  it("exibe estado vazio limpo e positivo quando a fila está vazia, com botão para o Quadro e Nova demanda", async () => {
    const cliente = clienteFalso({
      minhaFila: vi.fn(async () => pagina([])),
    });
    const notif = clienteNotifFalso(0);

    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <HubInicio
          usuario={USUARIO}
          cliente={cliente}
          clienteNotificacoes={notif}
          areas={[ATEND]}
          aoAbrirAvisos={vi.fn()}
          agora={AGORA}
        />
      </ProvedorAvisos>,
    );
    await assentar();

    expect(document.body.textContent).toContain("Sua fila está em dia");
    expect(document.querySelector("a[href='#/mesa']")?.textContent).toContain("Abrir Flow30");
    const btnNova = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Nova demanda"));
    await clicar(btnNova);
    await assentar();
    expect(document.querySelector("dialog[open]")?.textContent).toContain("Novo card");
  });

  it("saudação acompanha o período do dia", () => {
    expect(saudacaoDoHorario(new Date(2026, 11, 6, 8, 0))).toBe("Bom dia");
    expect(saudacaoDoHorario(new Date(2026, 11, 6, 14, 0))).toBe("Boa tarde");
    expect(saudacaoDoHorario(new Date(2026, 11, 6, 20, 0))).toBe("Boa noite");
  });

  it("suporta as 4 paletas × 2 modos usando apenas tokens semânticos", async () => {
    const cliente = clienteFalso({ minhaFila: vi.fn(async () => pagina([])) });
    const notif = clienteNotifFalso(0);
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <HubInicio
          usuario={USUARIO}
          cliente={cliente}
          clienteNotificacoes={notif}
          areas={[ATEND]}
          aoAbrirAvisos={vi.fn()}
          agora={AGORA}
        />
      </ProvedorAvisos>,
    );
    await assentar();

    for (const paleta of PALETAS) {
      for (const modo of ["claro", "escuro"] as const) {
        document.documentElement.dataset.paleta = paleta;
        document.documentElement.dataset.tema = modo;
        expect(document.querySelector("h1")?.textContent).toContain("Bom dia, Gabriel");
        expect(document.querySelectorAll("style")).toHaveLength(0);
      }
    }
  });
});

describe("Roteamento Base30 (#/inicio) e preservação de deep-links", () => {
  const POR_STATUS = {
    backlog: 0,
    a_fazer: 0,
    em_andamento: 0,
    aguardando_terceiro: 0,
    em_revisao: 0,
    concluido: 0,
    cancelado: 0,
  };

  function json(corpo: unknown, status = 200): Response {
    return new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });
  }

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (entrada: string | URL | Request) => {
        const url = String(entrada);
        if (url === "/me") return json(USUARIO);
        if (url === "/mesa/areas") return json([ATEND, FISC]);
        if (url === "/mesa/notificacoes/contagem") return json({ nao_lidas: 2 });
        if (url.includes("/resumo")) return json({ area_id: AREA_ATEND, por_status: POR_STATUS, total: 0 });
        return json({ itens: [], proximo_cursor: null });
      }),
    );
  });

  it("sem hash abre a Central com a sidebar única (seções e atalhos) e a topbar limpa, e registra comando no Ctrl+K", async () => {
    window.location.hash = "";
    tela = montar();
    await tela.render(<App />);
    await assentar();

    expect(document.querySelector("h1")?.textContent).toContain("Gabriel");
    expect(document.body.textContent).toContain("Ecossistema Base30");
    // Sidebar única em todas as telas: seções, item atual com aria-current e atalhos rápidos.
    const menu = document.querySelector("aside") as HTMLElement;
    expect(menu).not.toBeNull();
    expect(rotulosDosGrupos(menu)).toEqual(["Comando", "Operação", "Inteligência", "Equipe & configurações", "Atalhos rápidos"]);
    expect(itensDoGrupo(menu, "Comando")).toEqual(["Central", "Cockpit"]);
    expect(itensDoGrupo(menu, "Operação")).toEqual(["Flow30", "Disk30", "CRM30", "Agenda"]);
    expect(itensDoGrupo(menu, "Inteligência")).toEqual(["Fiscal30", "Consulta30", "Redes", "Território"]);
    expect(menu.querySelector("a[aria-current='page']")?.textContent).toContain("Central");
    expect(itensDoGrupo(menu, "Equipe & configurações")).toEqual(
      expect.arrayContaining(["Equipe", "Calendário & Mural", "Chat da equipe", "Automações", "Conexões"]),
    );
    expect(itensDoGrupo(menu, "Equipe & configurações").slice(-2)).toEqual(["Automações", "Conexões"]); // Conexões é o último item
    expect(menu.querySelector("button[aria-label='Novo protocolo']")).not.toBeNull();
    // Topbar limpa: título da página e, à direita, busca, chat, sininho, tema e conta (sem logos nem pílulas).
    const topo = document.querySelector("header.sticky") as HTMLElement;
    expect(document.querySelectorAll("header.sticky").length).toBe(1);
    expect(topo.querySelector("[data-titulo-pagina]")?.textContent).toBe("Central");
    expect(topo.querySelector("nav")).toBeNull();
    expect(document.querySelector("a[href='#/inicio'][aria-label='Ir para a Central (Base30)']")).not.toBeNull();
    expect(document.querySelector("header button[aria-label^='Chat interno']")).not.toBeNull();
    expect(document.querySelector("header button[aria-label*='otificaç']")).not.toBeNull();
    // PR #83: o chat tem duas portas (topbar e sidebar), sem o botão flutuante; o perfil mora só na conta da topbar.
    expect(document.querySelector("[data-chat-flutuante]")).toBeNull();
    expect(document.querySelectorAll("button[aria-label^='Abrir o chat']")).toHaveLength(0);
    expect(menu.querySelector("button[aria-label^='Abrir o perfil de']")).toBeNull();
    expect(topo.querySelector("button[aria-label^='Conta de']")).not.toBeNull();
    expect(topo.querySelector("[data-zona='centro'] [role='radiogroup'][aria-label='Tema']")).not.toBeNull(); // o tema fica centralizado na topbar

    // CommandButton contém o comando "Ir para a Central (Base30)"
    const btnBusca = document.querySelector("button[aria-label='Abrir busca rápida de comandos']");
    await clicar(btnBusca);
    await assentar();
    expect(document.body.textContent).toContain("Ir para a Central (Base30)");
    expect(document.body.textContent).toContain("Ir para Disk30");
    expect(document.body.textContent).toContain("Ir para o CRM30 (base de cidadãos)");
    expect(document.body.textContent).toContain("Ir para o Território (mapa do RJ)");
    // PR #56: Equipe e Redes (e as mensagens) também estão no Ctrl+K.
    expect(document.body.textContent).toContain("Ir para a Equipe (pessoas e atividade)");
    expect(document.body.textContent).toContain("Abrir o chat interno (mural e conversas)");
    expect(document.body.textContent).toContain("Ir para Redes (cockpit das redes sociais)");
  });

  it("PR #83: a sidebar muda por papel (chefia, deputado, fiscalização, assessor) sem abrir porta que o banco fecha", async () => {
    const base = globalThis.fetch;
    const casos: {
      nome: string;
      usuario: Partial<Usuario>;
      grupos: string[];
      comando: string[];
      operacao: string[];
      inteligencia: string[];
      atalhos: string[];
    }[] = [
      {
        nome: "chefia",
        usuario: { areas: ["atendimento", "fiscalizacao"], papeis: ["chefia"] },
        grupos: ["Comando", "Operação", "Inteligência", "Equipe & configurações", "Atalhos rápidos"],
        comando: ["Central", "Cockpit"],
        operacao: ["Flow30", "Disk30", "CRM30", "Agenda"],
        inteligencia: ["Fiscal30", "Consulta30", "Redes", "Território"],
        atalhos: ["Nova demanda", "Novo protocolo"],
      },
      {
        nome: "deputado",
        usuario: { areas: [], papeis: ["deputado"] },
        grupos: ["Comando", "Operação", "Inteligência", "Equipe & configurações", "Atalhos rápidos"],
        comando: ["Central", "Cockpit"],
        operacao: ["Flow30", "Disk30", "CRM30", "Agenda"],
        inteligencia: ["Fiscal30", "Consulta30", "Redes", "Território"],
        atalhos: ["Nova demanda", "Novo protocolo"],
      },
      {
        nome: "fiscalizacao",
        usuario: { areas: ["fiscalizacao"], papeis: ["assessor"] },
        grupos: ["Comando", "Operação", "Inteligência", "Equipe & configurações", "Atalhos rápidos"],
        comando: ["Central"], // sem Cockpit: só chefia e deputado
        operacao: ["Flow30", "Agenda"], // sem Disk30 nem CRM30
        inteligencia: ["Fiscal30", "Consulta30", "Redes"], // sem Território (vem do Atende)
        atalhos: ["Nova demanda"],
      },
      {
        nome: "assessor",
        usuario: { areas: ["comunicacao"], papeis: ["assessor"] },
        grupos: ["Comando", "Operação", "Inteligência", "Equipe & configurações", "Atalhos rápidos"],
        comando: ["Central"],
        operacao: ["Flow30", "Agenda"],
        inteligencia: ["Consulta30", "Redes"], // sem Fiscal30
        atalhos: ["Nova demanda"],
      },
    ];
    for (const caso of casos) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (entrada: string | URL | Request, init?: RequestInit) => {
          if (String(entrada) === "/me") return json({ ...USUARIO, ...caso.usuario });
          return base(entrada, init);
        }),
      );
      window.location.hash = "";
      tela = montar();
      await tela.render(<App />);
      await assentar();
      const menu = document.querySelector("aside") as HTMLElement;
      expect(rotulosDosGrupos(menu), caso.nome).toEqual(caso.grupos);
      expect(itensDoGrupo(menu, "Comando"), caso.nome).toEqual(caso.comando);
      expect(itensDoGrupo(menu, "Operação"), caso.nome).toEqual(caso.operacao);
      expect(itensDoGrupo(menu, "Inteligência"), caso.nome).toEqual(caso.inteligencia);
      expect([...menu.querySelectorAll("ul[aria-label='Atalhos rápidos'] button")].map((b) => b.getAttribute("aria-label")), caso.nome).toEqual(
        caso.atalhos,
      );
      // O Temas saiu da sidebar (vive na conta da topbar e no Ctrl+K); a configuração fica só com o que a pessoa usa.
      expect(menu.textContent, caso.nome).not.toContain("Temas");
      tela.desmontar();
      tela = undefined;
    }
  });

  it("PR #83: as ações rápidas ficam numa linha só (+ Demanda e + Protocolo, lado a lado) e abrem o que abriam", async () => {
    window.location.hash = "#/inicio";
    tela = montar();
    await tela.render(<App />);
    await assentar();
    const linha = document.querySelector("aside ul[aria-label='Atalhos rápidos']") as HTMLElement;
    expect(linha.className).not.toContain("flex-col"); // lado a lado
    expect([...linha.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual(["Demanda", "Protocolo"]);
    await clicar(linha.querySelector("button[aria-label='Novo protocolo']"));
    await assentar();
    expect(window.location.hash).toBe("#/disk");
  });

  it("PR #83: o chat abre pela topbar e pela sidebar, sem o botão flutuante", async () => {
    window.location.hash = "#/inicio";
    tela = montar();
    await tela.render(<App />);
    await assentar();
    expect(document.querySelector("[data-chat-flutuante]")).toBeNull();
    const topbar = document.querySelector("header button[aria-label^='Chat interno']") as HTMLButtonElement;
    expect(topbar.getAttribute("aria-expanded")).toBe("false");
    await clicar(topbar);
    expect(topbar.getAttribute("aria-expanded")).toBe("true");
    await clicar(topbar);
    expect(topbar.getAttribute("aria-expanded")).toBe("false");
    const sidebar = [...document.querySelectorAll("aside button")].find((b) => b.textContent?.includes("Chat da equipe"));
    await clicar(sidebar);
    expect(topbar.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("[data-chat-flutuante]")).toBeNull();
  });

  it("#/crm abre o CRM30: item ativo na sidebar (logo abaixo do Disk30), título na topbar e a base carregada", async () => {
    const base = globalThis.fetch;
    const pessoa = {
      id: "10000000-0000-4000-8000-000000000001",
      nome: "Maria da Silva",
      contato: { telefone: "+5521987654321", email: null, mascarado: false },
      categoria: "cidadao",
      situacao: "ativo",
      municipio_ibge: "3304557",
      bairro: "Tijuca",
      origem_principal: "presencial",
      etiquetas: [],
      total_protocolos: 2,
      ultima_interacao: null,
      criado_em: "2026-10-01T12:00:00Z",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (entrada: string | URL | Request, init?: RequestInit) => {
        const url = String(entrada);
        if (url === "/crm/resumo") {
          return json({
            base_total: 1,
            novos_30d: 0,
            retorno_entregue: 0,
            taxa_recorrencia: 0,
            protocolos_vinculados: 2,
            segmentos: { recorrentes: 1, novos_30d: 0, aguardando_retorno: 0, liderancas: 0, sem_interacao_60d: 0, canal_whatsapp_presencial: 1 },
            amostras: {},
          });
        }
        if (url.startsWith("/crm/pessoas")) return json({ itens: [pessoa], total: 1, pagina: 1, por_pagina: 20 });
        return base(entrada, init);
      }),
    );
    window.location.hash = "#/crm";
    tela = montar();
    await tela.render(<App />);
    await assentar();

    expect(document.querySelector("h1")?.textContent).toContain("CRM30");
    const itens = [...document.querySelectorAll("aside ul[aria-label='Operação'] a")].map((a) => a.textContent?.trim());
    expect(itens.indexOf("CRM30")).toBe(itens.indexOf("Disk30") + 1);
    expect(document.querySelector("aside a[aria-current='page']")?.textContent).toContain("CRM30");
    expect(document.querySelector("[data-titulo-pagina]")?.textContent).toBe("CRM30");
    expect(document.body.textContent).toContain("Maria da Silva");
  });

  it("#/cockpit abre o Cockpit para a Chefia: item ativo na sidebar, título na topbar e ícone idêntico ao da Central", async () => {
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (entrada: string | URL | Request, init?: RequestInit) => {
        if (String(entrada).startsWith("/cockpit/")) return json({ mensagem: "fora do escopo deste teste" }, 500);
        return base(entrada, init);
      }),
    );
    window.location.hash = "#/cockpit";
    tela = montar();
    await tela.render(<App />);
    await assentar();

    expect(document.querySelector("h1")?.textContent).toContain("Cockpit de Gestão do Mandato");
    expect(document.querySelector("aside a[aria-current='page']")?.textContent).toContain("Cockpit");
    expect(document.querySelector("[data-titulo-pagina]")?.textContent).toBe("Cockpit");
    const sidebar = document.querySelector("aside a[href='#/cockpit'] svg")?.innerHTML;
    expect(sidebar).toBeTruthy();
    // A Central (cartão do módulo) usa a mesma fonte de ícone: o desenho do SVG é o mesmo.
    window.location.hash = "#/inicio";
    await assentar();
    const iconeDaCentral = await aguardarElemento("article[data-modulo='cockpit'] [data-icone-modulo] svg");
    expect(iconeDaCentral.innerHTML).toBe(sidebar);
  });

  it("#/cockpit para quem não é Chefia nem Deputado: aviso de acesso, sem item na sidebar nem comando no Ctrl+K", async () => {
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (entrada: string | URL | Request, init?: RequestInit) => {
        if (String(entrada) === "/me") return json({ ...USUARIO, papeis: ["assessor"] });
        if (String(entrada).startsWith("/cockpit/")) throw new Error("o Cockpit não pode ser chamado por quem não é gestor");
        return base(entrada, init);
      }),
    );
    window.location.hash = "#/cockpit";
    tela = montar();
    await tela.render(<App />);
    await assentar();

    expect(document.body.textContent).toContain("O Cockpit é restrito à Chefia e ao Deputado.");
    expect(document.querySelector("aside a[href='#/cockpit']")).toBeNull();
    expect(document.querySelector("h1")?.textContent ?? "").not.toContain("Cockpit de Gestão");
  });

  it("#/territorio abre o mapa: item ativo na sidebar e título na topbar", async () => {
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (entrada: string | URL | Request, init?: RequestInit) => {
        if (String(entrada).startsWith("/atendimento/territorio")) {
          return json({
            total: 1,
            georreferenciadas: 1,
            sem_municipio: 0,
            municipios_atingidos: 1,
            por_municipio: [{ municipio_ibge: "3304557", nome: "Rio de Janeiro", regiao: "metropolitana", total: 1 }],
            por_regiao: [{ regiao: "metropolitana", nome: "Metropolitana", total: 1 }],
            por_orgao: [],
            por_status: [],
            por_canal: [],
          });
        }
        return base(entrada, init);
      }),
    );
    window.location.hash = "#/territorio";
    tela = montar();
    await tela.render(<App />);
    await assentar();

    expect(document.querySelector("h1")?.textContent).toContain("Território");
    expect(document.querySelectorAll("path[data-municipio]")).toHaveLength(92);
    expect(document.querySelector("aside a[aria-current='page']")?.textContent).toContain("Território");
    expect(document.querySelector("[data-titulo-pagina]")?.textContent).toBe("Território");
    expect(document.querySelector("[data-palco]")).not.toBeNull(); // o mapa vive no palco azul-marinho
  });

  it("não dispara chamada /atendimento/* no Hub para usuário sem acesso ao Disk30", async () => {
    const listarAtende = vi.fn();
    const cliente = clienteFalso({ minhaFila: vi.fn(async () => pagina([])) });
    const semAtende: Usuario = { ...USUARIO, areas: ["fiscalizacao"], papeis: ["assessor"] };

    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <HubInicio
          usuario={semAtende}
          cliente={cliente}
          clienteNotificacoes={clienteNotifFalso(0)}
          clienteAtende={{ listar: listarAtende } as never}
          areas={[FISC]}
          aoAbrirAvisos={vi.fn()}
          agora={AGORA}
        />
      </ProvedorAvisos>,
    );
    await assentar();

    expect(listarAtende).not.toHaveBeenCalled();
    const cardDisk = document.querySelector("article[data-modulo='disk']");
    expect(cardDisk?.textContent).toContain("Restrito");
    expect(cardDisk?.getAttribute("aria-disabled")).toBe("true");
    // O Cockpit é só de Chefia e Deputado: para o assessor o cartão nem existe e a numeração fecha em 06.
    expect(document.querySelector("article[data-modulo='cockpit']")).toBeNull();
    expect(document.body.textContent).toContain("01 — 06");
  });

  it("preserva deep-links diretos (#/mesa, #/tabela, #/cronograma, #/minha-fila, #/perfil, #/mesa/card/<uuid>)", async () => {
    expect(rotaDoHash("#/inicio")).toBe("inicio");
    expect(rotaDoHash("#/mesa")).toBe("mesa");
    expect(rotaDoHash("#/tabela")).toBe("tabela");
    expect(rotaDoHash("#/cronograma")).toBe("cronograma");
    expect(rotaDoHash("#/fila")).toBe("fila");
    expect(rotaDoHash("#/minha-fila")).toBe("fila");
    expect(rotaDoHash("#/mesa/card/00000000-0000-4000-8000-000000000101")).toBe("mesa");

    // #/minha-fila abre direto a Minha fila sem redirecionar para #/inicio
    window.location.hash = "#/minha-fila";
    tela = montar();
    await tela.render(<App />);
    await assentar();
    expect(document.querySelector("h1")?.textContent).toContain("Minha fila");

    // #/perfil abre o PainelPerfil diretamente
    await act(async () => {
      window.location.hash = "#/perfil";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await assentar();
    expect(document.querySelector("dialog[open]")?.textContent).toContain("Perfil");
  });
});

describe("Central: prazo externo conta como o card mostra", () => {
  const distante = card({ titulo: "Interno distante", prazo_interno: "2027-01-30", responsavel_id: USUARIO.id });
  const renderizar = async (cards: Card[]) => {
    const cliente = clienteFalso({ minhaFila: vi.fn(async () => pagina(cards)) });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <HubInicio usuario={USUARIO} cliente={cliente} clienteNotificacoes={clienteNotifFalso(0)} areas={[ATEND]} aoAbrirAvisos={vi.fn()} agora={AGORA} />
      </ProvedorAvisos>,
    );
    await assentar();
  };
  const primeiros = () => [...document.querySelectorAll("section[aria-labelledby='hub-fila-titulo'] li a")].map((a) => a.textContent ?? "");

  it("só prazo externo hoje: entra em atrasadas/hoje, na barra de hoje e na frente", async () => {
    await renderizar([distante, card({ titulo: "Legal de hoje", prazo_externo: "2026-12-06", responsavel_id: USUARIO.id })]);
    const invertido = document.querySelector("section[aria-label='Pulso real'] [data-cartao='invertido']")!;
    expect(invertido.querySelector(".tabular-nums")?.textContent).toBe("1");
    expect(document.querySelector("[data-pilula='prazos']")?.textContent).toContain("1 prazo hoje");
    expect(document.querySelector("li[aria-current='date'] .sr-only")?.textContent).toBe("1 prazo");
    expect(primeiros()[0]).toContain("Legal de hoje");
  });

  it("desempata pelo prazo externo mais próximo que o interno de outro card", async () => {
    await renderizar([distante, card({ titulo: "Legal próximo", prazo_externo: "2026-12-12", responsavel_id: USUARIO.id })]);
    expect(primeiros()[0]).toContain("Legal próximo");
  });
});
