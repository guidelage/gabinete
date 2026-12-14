// @vitest-environment happy-dom
// PR #66: Drive (Pasta Raiz), respostas rápidas do Disk30, importar CSV no CRM30 e gestão de perfis e fontes do Radar.
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "./components/ui/toast";
import type { ClienteDrive, DocumentoDoCard, ItemDrive } from "./drive/api-drive";
import { SeletorDrive } from "./drive/SeletorDrive";
import { botao, clicar, digitar, esperar, falha, montar, ok } from "./mesa/teste-apoio";
import { DocumentosDrive } from "./mesa/DocumentosDrive";
import { consultaDeAtalho, filtrarRespostas, type RespostaRapida } from "./atende/RespostasRapidas";
import { criarClienteCrm } from "./crm/api";
import { GerirFontesDialogo } from "./redes/GerirMonitoramento";
import type { ClienteGestao } from "./redes/gestao";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const PASTA: ItemDrive = { id: "p1", nome: "Ofícios", mime_type: "application/vnd.google-apps.folder", eh_pasta: true, modificado_em: null, link: null, tamanho_bytes: null };
const ARQ: ItemDrive = { id: "f1", nome: "Oficio 12.pdf", mime_type: "application/pdf", eh_pasta: false, modificado_em: "2026-12-01T10:00:00+00:00", link: "https://drive.google.com/file/d/f1/view", tamanho_bytes: 100 };
const DOC: DocumentoDoCard = { id: "d1", tarefa_id: "t1", drive_file_id: "f1", nome: "Oficio 12.pdf", mime_type: "application/pdf", web_view_link: "https://drive.google.com/file/d/f1/view", vinculado_por: "u1", vinculado_em: "2026-12-02T10:00:00+00:00" };
const drive = (extra: Partial<Record<keyof ClienteDrive, unknown>> = {}): ClienteDrive =>
  ({
    listar: vi.fn(async (pasta?: string) => ok({ pasta_id: pasta ?? "raiz", raiz: pasta === undefined, itens: pasta === undefined ? [PASTA, ARQ] : [] })),
    buscar: vi.fn(async () => ok({ itens: [ARQ] })),
    documentosDoCard: vi.fn(async () => ok([DOC])),
    vincular: vi.fn(async () => ok(DOC)),
    desvincular: vi.fn(async () => ok(null)),
    anexarNaConsulta: vi.fn(),
    ...extra,
  }) as never;

describe("Drive restrito à Pasta Raiz", () => {
  it("o seletor lista a raiz, entra na subpasta e escolhe um documento", async () => {
    const c = drive();
    const escolher = vi.fn(async () => true);
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <SeletorDrive aberto aoFechar={() => undefined} cliente={c} titulo="Vincular" rotuloDaAcao="Vincular" aoEscolher={escolher} />
      </ProvedorAvisos>,
    );
    await esperar();
    expect(document.body.textContent).toContain("Oficio 12.pdf");
    await clicar(botao(document.body, "Ofícios"));
    expect(c.listar).toHaveBeenLastCalledWith("p1");
  });

  it("escolher chama o callback com o item", async () => {
    const escolher = vi.fn(async () => true);
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <SeletorDrive aberto aoFechar={() => undefined} cliente={drive()} titulo="Vincular" rotuloDaAcao="Vincular" aoEscolher={escolher} />
      </ProvedorAvisos>,
    );
    await esperar();
    await clicar(botao(document.body, "Vincular"));
    expect(escolher).toHaveBeenCalledWith(ARQ);
  });

  it("sem Drive autorizado mostra o caminho para autorizar, em português", async () => {
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <SeletorDrive aberto aoFechar={() => undefined} cliente={drive({ listar: vi.fn(async () => falha(409, "drive_nao_autorizado")) })} titulo="Vincular" rotuloDaAcao="Vincular" aoEscolher={async () => true} />
      </ProvedorAvisos>,
    );
    await esperar();
    expect(document.body.textContent).toContain("Autorize o acesso ao Drive");
    expect(document.querySelector("a[href='/integracoes/google/autorizar?drive=1']")).not.toBeNull();
  });

  it("o card mostra os documentos com link seguro e permite desvincular", async () => {
    const c = drive();
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <DocumentosDrive cardId="t1" podeEditar aoMudar={() => undefined} clienteDrive={c} />
      </ProvedorAvisos>,
    );
    await esperar();
    const link = document.querySelector("a[href^='https://drive.google.com/']") as HTMLAnchorElement;
    expect(link.rel).toContain("noopener");
    expect(link.target).toBe("_blank");
    await clicar(botao(document.body, "Desvincular Oficio 12.pdf"));
    expect(c.desvincular).toHaveBeenCalledWith("t1", "d1");
  });

  it("quem só lê não vê Vincular nem Desvincular", async () => {
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <DocumentosDrive cardId="t1" podeEditar={false} aoMudar={() => undefined} clienteDrive={drive()} />
      </ProvedorAvisos>,
    );
    await esperar();
    expect(botao(document.body, "Vincular do Drive")).toBeUndefined();
    expect(botao(document.body, "Desvincular Oficio 12.pdf")).toBeUndefined();
  });

  it("sem Drive no ambiente o bloco some em silêncio", async () => {
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <DocumentosDrive cardId="t1" podeEditar aoMudar={() => undefined} clienteDrive={drive({ documentosDoCard: vi.fn(async () => falha(404, "nao_encontrado")) })} />
      </ProvedorAvisos>,
    );
    await esperar();
    expect(document.querySelector("#t-drive")).toBeNull();
  });
});

const R = (atalho: string, titulo: string, ativo = true): RespostaRapida => ({ id: atalho, atalho, titulo, conteudo: `texto ${atalho}`, ativo });

describe("respostas rápidas (/)", () => {
  it("só abre quando o campo é uma barra e o começo de um atalho", () => {
    expect(consultaDeAtalho("/")).toBe("");
    expect(consultaDeAtalho("/Ola")).toBe("ola");
    expect(consultaDeAtalho("/ola mundo")).toBeNull();
    expect(consultaDeAtalho("bom dia /")).toBeNull();
    expect(consultaDeAtalho("")).toBeNull();
  });
  it("filtra por atalho ou título, só as ativas, no máximo 8", () => {
    const itens = [R("ola", "Saudação"), R("prazo", "Prazo de resposta"), R("velho", "Antiga", false), ...Array.from({ length: 10 }, (_, i) => R(`x${i}`, "Outra"))];
    expect(filtrarRespostas(itens, "pra").map((r) => r.atalho)).toEqual(["prazo"]);
    expect(filtrarRespostas(itens, "").length).toBe(8);
    expect(filtrarRespostas(itens, "velho")).toEqual([]);
    expect(filtrarRespostas(itens, "saud").map((r) => r.atalho)).toEqual(["ola"]);
  });
});

describe("importar CSV no CRM30", () => {
  it("manda o arquivo cru como text/csv no corpo, sem multipart e sem nome", async () => {
    const buscar = vi.fn(async () => new Response(JSON.stringify({ importados: 2, atualizados: 1, ja_no_grupo: 0, ignorados: 1, motivos: { sem_nome: 1 }, linhas: 4, vinculados_agora: 3 }), { status: 200 }));
    const c = criarClienteCrm(buscar as never);
    const r = await c.importarCsv("g1", new File(["nome,telefone\nAna,21999990000"], "qualquer.csv", { type: "application/vnd.ms-excel" }));
    expect(r.ok && r.dados.vinculados_agora).toBe(3);
    const [url, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/crm/grupos/g1/importar-csv");
    expect(init.method).toBe("POST");
    const h = init.headers as Record<string, string>;
    expect(h["Content-Type"]).toBe("text/csv");
    expect(h["X-Nome-Arquivo"]).toBeUndefined();
    expect(init.body).toBeInstanceOf(File);
  });
});

describe("gestão das fontes do Radar", () => {
  const gestao = (extra: Partial<Record<keyof ClienteGestao, unknown>> = {}): ClienteGestao =>
    ({
      perfis: vi.fn(),
      salvarCanal: vi.fn(),
      fontes: vi.fn(async () => ok({ itens: [{ id: "f1", nome: "G1 Rio", url_rss: "https://g1.globo.com/rss/g1/rio-de-janeiro/", categoria: "rj_noticias", ativo: true }], pode_gerir: true })),
      criarFonte: vi.fn(async () => ok({ id: "f2", nome: "Nova", url_rss: "https://x.gov.br/rss", categoria: "outro", ativo: true })),
      editarFonte: vi.fn(),
      apagarFonte: vi.fn(),
      pausarConcorrente: vi.fn(),
      ...extra,
    }) as never;

  it("cadastra uma fonte e mostra o erro de URL em português", async () => {
    const c = gestao({ criarFonte: vi.fn(async () => falha(422, "host_nao_publico")) });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <GerirFontesDialogo aberto aoFechar={() => undefined} cliente={c} aoMudar={() => undefined} />
      </ProvedorAvisos>,
    );
    await esperar();
    const form = document.querySelector("form[aria-label='Nova fonte']") as HTMLFormElement;
    const campos = form.querySelectorAll("input");
    await digitar(campos[0], "Intranet");
    await digitar(campos[1], "https://localhost/rss");
    await clicar(botao(form, "Cadastrar fonte"));
    expect(c.criarFonte).toHaveBeenCalledWith({ nome: "Intranet", url_rss: "https://localhost/rss", categoria: "outro" });
    expect(document.body.textContent).toContain("Esse endereço não é público");
  });

  it("quem não gere só vê a lista", async () => {
    const c = gestao({ fontes: vi.fn(async () => ok({ itens: [{ id: "f1", nome: "G1 Rio", url_rss: "https://g1.globo.com/rss", categoria: "alerj", ativo: true }], pode_gerir: false })) });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <GerirFontesDialogo aberto aoFechar={() => undefined} cliente={c} aoMudar={() => undefined} />
      </ProvedorAvisos>,
    );
    await esperar();
    expect(document.querySelector("form[aria-label='Nova fonte']")).toBeNull();
    expect(botao(document.body, "Apagar fonte G1 Rio")).toBeUndefined();
  });
});
