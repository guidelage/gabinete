// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import {
  urlExportarAtendimento,
  urlExportarEquipe,
  urlExportarMesa,
  urlExportarRedes,
  urlExportarTerritorio,
} from "../lib/exportar";
import { clicar, esperar, montar, ok, falha } from "../mesa/teste-apoio";
import { ehCockpit, type ClienteRedes, type Cockpit, type Somas } from "./api";
import { conferirCsv, ehPrevia, mensagemDaImportacao, type ClienteImportacao, type PreviaImportacao } from "./importar";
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
const SEG = { atual: null, inicio: null, variacao: null, variacao_pct: null };

const COCKPIT: Cockpit = {
  dias: 30,
  periodo: { inicio: "2026-11-09", fim: "2026-12-08", anterior_inicio: "2026-10-10" },
  atualizado_em: "2026-12-08T15:30:00Z",
  canais: (["instagram", "tiktok", "youtube", "x"] as const).map((rede) => ({
    id: `c-${rede}`,
    rede,
    nome: rede,
    handle: "costenarorj",
    url: `https://exemplo.invalid/${rede}`,
    ativo: true,
    ultimo_dia: "2026-12-08",
    seguidores: SEG,
    atual: ZERO,
    anterior: ZERO,
    variacao: SEM_VAR,
    engajamento: null,
    engajamento_anterior: null,
    serie: [],
  })),
  total: { atual: ZERO, anterior: ZERO, variacao: SEM_VAR, engajamento: null, engajamento_anterior: null, seguidores: SEG, serie: [] },
  ranking: [],
  pode_escrever: true,
};

function clienteRedes(podeEscrever = true) {
  return {
    cockpit: vi.fn(async (dias: number | "todos") => ok({ ...COCKPIT, dias, pode_escrever: podeEscrever } as Cockpit)),
    registrarMetrica: vi.fn(async () => ok({ rede: "instagram" })),
    registrarPublicacao: vi.fn(async () => ok({ rede: "instagram" })),
  } as unknown as ClienteRedes & { cockpit: ReturnType<typeof vi.fn> };
}

const PREVIA: PreviaImportacao = {
  tipo: "conteudo",
  periodo: { inicio: "2026-11-01", fim: "2026-11-30" },
  linhas_validas: 12,
  novas: 9,
  atualizacoes: 3,
  colunas_mapeadas: [
    { coluna: "Horário de publicação", campo: "publicado_em" },
    { coluna: "Link permanente", campo: "url" },
  ],
  colunas_ignoradas: ["Duração"],
  amostra: [{ titulo: "Reels", curtidas: 10 }],
  avisos: [{ codigo: "data_invalida", quantidade: 2 }],
  precisa_seguidores_total: false,
};

function importacaoFalsa(sobrescrever: Partial<ClienteImportacao> = {}) {
  return {
    previa: vi.fn(async () => ok(PREVIA)),
    confirmar: vi.fn(async () =>
      ok({ lote_id: "l1", arquivo_nome: "conteudo.csv", tipo: "conteudo" as const, linhas_lidas: 12, linhas_validas: 12, inseridas: 9, atualizadas: 3, avisos: [] }),
    ),
    lotes: vi.fn(async () =>
      ok([{ id: "l0", tipo: "resultados" as const, arquivo_nome: "resultados.csv", linhas_lidas: 30, linhas_inseridas: 30, linhas_atualizadas: 0, criado_em: "2026-12-01T10:00:00Z", criado_por_nome: "Comunicação" }]),
    ),
    ...sobrescrever,
  } as unknown as ClienteImportacao & Record<"previa" | "confirmar" | "lotes", ReturnType<typeof vi.fn>>;
}

const botao = (raiz: ParentNode, texto: string) => [...raiz.querySelectorAll("button")].find((b) => b.textContent?.includes(texto));

describe("URLs de exportação", () => {
  it("cada módulo monta o endereço certo, sem texto livre", () => {
    expect(urlExportarRedes("csv", "todos", null)).toBe("/redes/exportar.csv?dias=todos");
    expect(urlExportarRedes("pdf", 30, "instagram")).toBe("/redes/relatorio.pdf?dias=30&rede=instagram");
    expect(urlExportarRedes("pptx", 7, null)).toBe("/redes/relatorio.pptx?dias=7");
    expect(urlExportarEquipe()).toBe("/equipe/exportar.csv");
    expect(urlExportarTerritorio("pdf", { dias: "30", status_publico: "recebida" })).toBe(
      "/atendimento/territorio/relatorio.pdf?status=recebida&dias=30",
    );
    expect(urlExportarTerritorio("csv", {})).toBe("/atendimento/territorio/exportar.csv");
    expect(urlExportarAtendimento({ status_publico: "recebida", canal: "email" }, false)).toBe(
      "/atendimento/exportar.csv?status_publico=recebida&canal=email&incluir_contato=false",
    );
    expect(urlExportarAtendimento({}, true)).toContain("incluir_contato=true");
  });

  it("Flow30: área e filtros do painel; a busca por texto nunca vai na URL", () => {
    const url = urlExportarMesa("a1", { prioridades: ["alta"], responsavel: "meus", busca: "Maria da Silva", etiquetas: ["e1"] });
    expect(url).toBe("/mesa/exportar.csv?area_id=a1&prioridade=alta&responsavel_id=meus&etiqueta=e1");
    expect(url).not.toContain("Maria");
  });
});

describe("Redes — Todo o histórico e Exportar", () => {
  it("o seletor ganha 'Todo o histórico' e pede dias=todos", async () => {
    const c = clienteRedes();
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={c} importacao={importacaoFalsa()} />);
    const abas = [...document.querySelectorAll("[role='tablist'][aria-label='Período'] [role='tab']")];
    expect(abas.map((a) => a.textContent)).toEqual(["7 dias", "30 dias", "90 dias", "Todo o histórico"]);
    await clicar(abas[3]);
    await esperar();
    expect(c.cockpit.mock.calls.at(-1)?.[0]).toBe("todos");
  });

  it("aceita a resposta com dias 'todos' e rejeita período inválido", () => {
    expect(ehCockpit({ ...COCKPIT, dias: "todos" })).toBe(true);
    expect(ehCockpit({ ...COCKPIT, dias: 15 })).toBe(false);
  });

  it("menu Exportar tem CSV, PDF e PPTX com período e rede filtrada, como download", async () => {
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={clienteRedes()} importacao={importacaoFalsa()} />);
    await clicar(botao(document, "Exportar"));
    const links = [...document.querySelectorAll("ul[aria-label='Formatos de exportação'] a")] as HTMLAnchorElement[];
    expect(links.map((a) => a.textContent)).toEqual(["CSV", "Relatório PDF", "Apresentação PPTX"]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/redes/exportar.csv?dias=30",
      "/redes/relatorio.pdf?dias=30",
      "/redes/relatorio.pptx?dias=30",
    ]);
    expect(links.every((a) => a.hasAttribute("download"))).toBe(true);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(document.querySelector("ul[aria-label='Formatos de exportação']")).toBeNull();
  });

  it("os handles dos canais são links https seguros", async () => {
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={clienteRedes()} importacao={importacaoFalsa()} />);
    const a = document.querySelector('a[href="https://exemplo.invalid/instagram"]');
    expect(a?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a?.getAttribute("target")).toBe("_blank");
    expect(document.body.textContent).toContain("@costenarorj");
  });
});

describe("Redes — importador de CSV do Instagram", () => {
  async function abrirEEscolher(imp: ReturnType<typeof importacaoFalsa>, nome = "conteudo.csv") {
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <RedesTela inteligencia={clienteInteligenciaFalso()} cliente={clienteRedes()} importacao={imp} />
      </ProvedorAvisos>,
    );
    await clicar(botao(document, "Importar CSV (Instagram)"));
    await esperar();
    const entrada = document.querySelector("dialog input[type='file']") as HTMLInputElement;
    const arquivo = new File(["a;b\n1;2\n"], nome, { type: "text/csv" });
    Object.defineProperty(entrada, "files", { value: [arquivo], configurable: true });
    await act(async () => entrada.dispatchEvent(new Event("change", { bubbles: true })));
    await esperar();
    return arquivo;
  }

  it("só quem pode escrever vê o botão", async () => {
    tela = montar();
    await tela.render(<RedesTela inteligencia={clienteInteligenciaFalso()} cliente={clienteRedes(false)} importacao={importacaoFalsa()} />);
    expect(botao(document, "Importar CSV (Instagram)")).toBeUndefined();
  });

  it("prévia mostra tipo, período, novas x atualizações e amostra; confirmar grava e recarrega", async () => {
    const imp = importacaoFalsa();
    const arquivo = await abrirEEscolher(imp);
    expect(imp.previa).toHaveBeenCalledWith(arquivo, null);
    const previa = document.querySelector("section[aria-label='Prévia da importação']") as HTMLElement;
    expect(previa.textContent).toContain("Conteúdo (posts, Reels e carrosséis)");
    expect(previa.textContent).toContain("01/11/2026 a 30/11/2026");
    expect(previa.textContent).toContain("Novas");
    expect(previa.textContent).toContain("9");
    expect(previa.textContent).toContain("Atualizações");
    expect(previa.textContent).toContain("Ignoradas: Duração");
    expect(previa.textContent).toContain("2 linhas descartadas por data inválida");
    expect(previa.querySelector("table")?.textContent).toContain("Reels");
    expect(document.querySelector("section[aria-label='Últimas importações']")?.textContent).toContain("resultados.csv");
    expect(imp.confirmar).not.toHaveBeenCalled(); // a prévia não grava

    await clicar(botao(document, "Confirmar importação"));
    await esperar();
    expect(imp.confirmar).toHaveBeenCalledWith(arquivo, null);
    expect(document.querySelector("section[aria-label='Prévia da importação']")).toBeNull();
    expect(document.body.textContent).toContain("9 novas e 3 atualizadas");
  });

  it("erro da API vira mensagem em português e não há prévia", async () => {
    const imp = importacaoFalsa({ previa: vi.fn(async () => falha(422, "tipo_nao_reconhecido")) } as never);
    await abrirEEscolher(imp);
    expect(document.querySelector("dialog")?.textContent).toContain("Não reconhecemos as colunas");
    expect(document.querySelector("section[aria-label='Prévia da importação']")).toBeNull();
    expect((botao(document, "Confirmar importação") as HTMLButtonElement).disabled).toBe(true);
  });

  it("arquivo que não é .csv é barrado no navegador, sem chamar a API", async () => {
    const imp = importacaoFalsa();
    await abrirEEscolher(imp, "planilha.xlsx");
    expect(imp.previa).not.toHaveBeenCalled();
    expect(document.querySelector("dialog")?.textContent).toContain("Não foi possível ler este arquivo como CSV");
  });

  it("Resultados sem base pede o total de seguidores antes de confirmar", async () => {
    const imp = importacaoFalsa({
      previa: vi.fn(async () => ok({ ...PREVIA, tipo: "resultados" as const, precisa_seguidores_total: true })),
    } as never);
    await abrirEEscolher(imp);
    await clicar(botao(document, "Confirmar importação"));
    expect(imp.confirmar).not.toHaveBeenCalled();
    expect(document.querySelector("dialog")?.textContent).toContain("Informe o total de seguidores");
  });

  it("validações e mensagens do contrato", () => {
    expect(ehPrevia(PREVIA)).toBe(true);
    expect(ehPrevia({ ...PREVIA, tipo: "outro" })).toBe(false);
    expect(ehPrevia({ ...PREVIA, periodo: null })).toBe(true);
    expect(mensagemDaImportacao({ status: 422, codigo: "seguidores_total_invalido" })).toContain("número inteiro");
    expect(conferirCsv({ name: "a.csv", size: 10 })).toBeNull();
    expect(conferirCsv({ name: "a.csv", size: 0 })).toBe("arquivo_vazio");
    expect(conferirCsv({ name: "a.csv", size: 6 * 1024 * 1024 })).toBe("arquivo_grande_demais");
    expect(conferirCsv({ name: "a.txt", size: 10 })).toBe("csv_invalido");
    expect(mensagemDaImportacao({ status: 413, codigo: "http_413" })).toContain("5 MB");
    expect(mensagemDaImportacao({ status: 403, codigo: "acesso_negado" })).toContain("Comunicação");
  });
});
