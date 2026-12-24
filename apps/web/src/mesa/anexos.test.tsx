// @vitest-environment happy-dom
// Anexos do card (0016, ADR 0006): regras de arquivo, cliente de corpo bruto e a tela (botão, arrastar e soltar,
// Ctrl+V, visualizador, remoção). Nada de blob:, data:, style= nem nome de arquivo em mensagem de erro.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Dialog } from "../components/ui/dialog";
import { AnexosCard } from "./AnexosCard";
import { criarCliente, ehAnexo, urlDoAnexo, type Anexo } from "./api";
import {
  ACEITA,
  arquivosDaColagem,
  conferirArquivo,
  eCampoDeTexto,
  LIMITE_BYTES,
  MAX_ANEXOS,
  tamanhoLegivel,
  tipoDoArquivo,
} from "./arquivos";
import { DetalheCard } from "./DetalheCard";
import { ItemCard } from "./ItemCard";
import { mensagemDeErro } from "./regras";
import {
  AREA_ATEND,
  EU,
  anexo,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  esperar,
  falha,
  montar,
  ok,
  type ClienteFalso,
  dicaDe,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const CARD = "c0000000-0000-4000-8000-000000000099";
const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });
const SO_LE = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", pode_escrever: false });

const arquivo = (nome: string, tipo: string, tamanho = 10): File => {
  const f = new File([new Uint8Array(Math.min(tamanho, 16))], nome, { type: tipo });
  if (tamanho > 16) Object.defineProperty(f, "size", { value: tamanho });
  return f;
};
const png = (nome = "captura.png") => arquivo(nome, "image/png");

// --- regras de arquivo ----------------------------------------------------------------------------------------------
describe("regras de arquivo (só resposta rápida: a API decide)", () => {
  it("tipo pelo MIME declarado e, sem MIME, pela extensão", () => {
    expect(tipoDoArquivo({ name: "a.bin", type: "image/png" })).toBe("image/png");
    expect(tipoDoArquivo({ name: "a.JPG", type: "" })).toBe("image/jpeg");
    expect(tipoDoArquivo({ name: "a.jpeg", type: "application/octet-stream" })).toBe("image/jpeg");
    expect(tipoDoArquivo({ name: "a.webp", type: "" })).toBe("image/webp");
    expect(tipoDoArquivo({ name: "a.pdf", type: "" })).toBe("application/pdf");
    expect(tipoDoArquivo({ name: "a.pdf", type: "IMAGE/PNG; x=y" })).toBe("image/png");
  });

  it.each([
    ["a.svg", "image/svg+xml"],
    ["a.html", "text/html"],
    ["a.gif", "image/gif"],
    ["a.exe", "application/x-msdownload"],
    ["a.zip", "application/zip"],
    ["sem-extensao", ""],
    ["a.png.exe", ""],
    ["a.png", "text/html"], // o MIME declarado diferente e fora da lista não é "consertado" pela extensão
  ])("%s (%s) não entra", (nome, tipo) => {
    expect(tipoDoArquivo({ name: nome, type: tipo })).toBeNull();
    expect(conferirArquivo({ name: nome, type: tipo, size: 10 }, 0)).toBe("tipo_nao_permitido");
  });

  it("confere vazio, tamanho e o teto de 20 por card", () => {
    expect(conferirArquivo({ name: "a.png", type: "image/png", size: 0 }, 0)).toBe("arquivo_vazio");
    expect(conferirArquivo({ name: "a.png", type: "image/png", size: LIMITE_BYTES }, 0)).toBeNull();
    expect(conferirArquivo({ name: "a.png", type: "image/png", size: LIMITE_BYTES + 1 }, 0)).toBe("arquivo_grande_demais");
    expect(conferirArquivo({ name: "a.png", type: "image/png", size: 5 }, MAX_ANEXOS - 1)).toBeNull();
    expect(conferirArquivo({ name: "a.png", type: "image/png", size: 5 }, MAX_ANEXOS)).toBe("limite_de_anexos");
  });

  it("o seletor só oferece a lista fechada", () => {
    expect(ACEITA).toContain(".pdf");
    expect(ACEITA).toContain("image/webp");
    expect(ACEITA).not.toContain("svg");
    expect(ACEITA).not.toContain("gif");
  });

  it.each([
    [0, "0 B"],
    [512, "512 B"],
    [49_152, "48,0 KB"],
    [1_258_291, "1,2 MB"],
    [LIMITE_BYTES, "10,0 MB"],
  ])("tamanho legível de %i bytes", (bytes, texto) => {
    expect(tamanhoLegivel(bytes)).toBe(texto);
  });

  it("toda mensagem de recusa do arquivo está em português e nenhuma ecoa nome", () => {
    for (const codigo of [
      "arquivo_vazio",
      "arquivo_grande_demais",
      "tipo_nao_permitido",
      "tipo_diferente_do_declarado",
      "imagem_invalida",
      "imagem_pixels",
      "imagem_grande_demais",
      "pdf_invalido",
      "pdf_protegido",
      "pdf_com_conteudo_ativo",
      "arquivo_infectado",
      "antivirus_indisponivel",
      "storage_indisponivel",
      "processamento_indisponivel",
      "anexos_indisponiveis",
      "envio_demorou_demais",
      "limite_de_anexos",
      "limite_de_envios",
      "nome_do_arquivo_invalido",
      "anexo_ilegivel",
    ]) {
      const m = mensagemDeErro({ status: 422, codigo });
      expect(m).not.toBe("Não foi possível concluir. Tente de novo.");
      expect(m).not.toContain("{");
    }
  });
});

describe("Ctrl+V só intercepta arquivo", () => {
  const evento = (arquivos: File[], tipos: string[], alvo: EventTarget | null = document.body) =>
    ({ clipboardData: { files: arquivos, types: tipos }, target: alvo }) as unknown as ClipboardEvent;

  it("arquivo sozinho (captura de tela) é interceptado, até num campo de texto", () => {
    const campo = document.createElement("textarea");
    expect(arquivosDaColagem(evento([png()], ["Files"], campo))).toHaveLength(1);
    expect(arquivosDaColagem(evento([png()], ["Files"]))).toHaveLength(1);
  });

  it("arquivo com texto: num campo de texto o texto vence; fora dele, o arquivo", () => {
    const campo = document.createElement("textarea");
    expect(arquivosDaColagem(evento([png()], ["text/plain", "Files"], campo))).toBeNull();
    const input = document.createElement("input");
    expect(arquivosDaColagem(evento([png()], ["text/plain", "Files"], input))).toBeNull();
    const caixa = document.createElement("input");
    caixa.type = "checkbox";
    expect(arquivosDaColagem(evento([png()], ["text/plain", "Files"], caixa))).toHaveLength(1);
    expect(arquivosDaColagem(evento([png()], ["text/plain", "Files"], document.body))).toHaveLength(1);
  });

  it("só texto, ou nada, o navegador cola como sempre", () => {
    expect(arquivosDaColagem(evento([], ["text/plain"]))).toBeNull();
    expect(arquivosDaColagem({ clipboardData: null, target: null })).toBeNull();
  });

  it("reconhece campo de texto, conteúdo editável e o que não é", () => {
    expect(eCampoDeTexto(document.createElement("textarea"))).toBe(true);
    expect(eCampoDeTexto(document.createElement("input"))).toBe(true);
    const file = document.createElement("input");
    file.type = "file";
    expect(eCampoDeTexto(file)).toBe(false);
    expect(eCampoDeTexto(document.createElement("button"))).toBe(false);
    expect(eCampoDeTexto(null)).toBe(false);
  });
});

// --- cliente ---------------------------------------------------------------------------------------------------------
describe("cliente de anexos", () => {
  const BASE = {
    id: "b1",
    tarefa_id: CARD,
    nome: "a.png",
    tipo_mime: "image/png",
    tamanho_bytes: 10,
    largura: 1,
    altura: 1,
    tem_miniatura: true,
    criado_por: EU,
    criado_em: "2026-12-03T10:00:00+00:00",
  };

  function buscarFalso(status: number, corpo: unknown, pedidos: { url: string; init?: RequestInit }[]): typeof fetch {
    return (async (url: string | URL | Request, init?: RequestInit) => {
      pedidos.push({ url: String(url), ...(init ? { init } : {}) });
      return new Response(corpo === undefined ? null : JSON.stringify(corpo), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
  }

  it("envia o arquivo como corpo bruto, com o tipo declarado e o nome percent-encoded", async () => {
    const pedidos: { url: string; init?: RequestInit }[] = [];
    const cliente = criarCliente(buscarFalso(201, BASE, pedidos));
    const f = arquivo("Ofício nº 1 (versão final).png", "image/png");
    const r = await cliente.enviarAnexo(CARD, f);
    expect(r).toEqual({ ok: true, dados: BASE });
    const init = pedidos[0]?.init;
    expect(pedidos[0]?.url).toBe(`/mesa/cards/${CARD}/anexos`);
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(f); // o próprio File: sem multipart, sem JSON, sem leitura em memória
    const h = init?.headers as Record<string, string>;
    expect(h["Content-Type"]).toBe("image/png");
    expect(h["X-Nome-Arquivo"]).toBe(encodeURIComponent("Ofício nº 1 (versão final).png"));
    expect(h["X-Nome-Arquivo"]).toMatch(/^[\x20-\x7e]*$/); // ASCII puro
    expect(init?.credentials).toBe("same-origin");
  });

  it("sem tipo declarado, vai como application/octet-stream", async () => {
    const pedidos: { url: string; init?: RequestInit }[] = [];
    await criarCliente(buscarFalso(201, BASE, pedidos)).enviarAnexo(CARD, arquivo("x", ""));
    expect((pedidos[0]?.init?.headers as Record<string, string>)["Content-Type"]).toBe("application/octet-stream");
  });

  it.each([
    [413, "arquivo_grande_demais"],
    [415, "tipo_nao_permitido"],
    [422, "pdf_com_conteudo_ativo"],
    [503, "antivirus_indisponivel"],
  ])("o código fixo da API (%i %s) volta como está", async (status, codigo) => {
    const r = await criarCliente(buscarFalso(status, { detail: codigo }, [])).enviarAnexo(CARD, png());
    expect(r).toEqual({ ok: false, status, codigo });
  });

  it("lista, remove e valida o formato", async () => {
    const pedidos: { url: string; init?: RequestInit }[] = [];
    const lista = await criarCliente(buscarFalso(200, [BASE], pedidos)).anexos(CARD);
    expect(lista).toEqual({ ok: true, dados: [BASE] });
    expect(pedidos[0]?.url).toBe(`/mesa/cards/${CARD}/anexos`);
    const remover = await criarCliente(buscarFalso(204, undefined, pedidos)).removerAnexo(CARD, "b1");
    expect(remover).toEqual({ ok: true, dados: null });
    expect(pedidos[1]?.url).toBe(`/mesa/cards/${CARD}/anexos/b1`);
    expect(pedidos[1]?.init?.method).toBe("DELETE");
    const lixo = await criarCliente(buscarFalso(200, [{ ...BASE, tipo_mime: "image/svg+xml" }], [])).anexos(CARD);
    expect(lixo).toEqual({ ok: false, status: 200, codigo: "resposta_invalida" });
  });

  it("ehAnexo exige os campos e a lista fechada de tipos", () => {
    expect(ehAnexo(BASE)).toBe(true);
    expect(ehAnexo({ ...BASE, largura: null, altura: null, tipo_mime: "application/pdf", tem_miniatura: false })).toBe(true);
    expect(ehAnexo({ ...BASE, tipo_mime: "text/html" })).toBe(false);
    expect(ehAnexo({ ...BASE, tamanho_bytes: "10" })).toBe(false);
    expect(ehAnexo(null)).toBe(false);
  });

  it("os endereços são sempre do BFF, na mesma origem, e o id vai escapado", () => {
    expect(urlDoAnexo("c1", "a1", "miniatura")).toBe("/mesa/cards/c1/anexos/a1/miniatura");
    expect(urlDoAnexo("c1", "a1", "arquivo")).toBe("/mesa/cards/c1/anexos/a1/arquivo");
    expect(urlDoAnexo("c1", "a1", "arquivo", true)).toBe("/mesa/cards/c1/anexos/a1/arquivo?baixar=1");
    expect(urlDoAnexo("c1", "a1", "miniatura", true)).toBe("/mesa/cards/c1/anexos/a1/miniatura"); // miniatura nunca baixa
    expect(urlDoAnexo("../x", "a/1", "arquivo")).toBe("/mesa/cards/..%2Fx/anexos/a%2F1/arquivo");
  });
});

// --- tela ------------------------------------------------------------------------------------------------------------
const FOTO = anexo({ id: "b0000000-0000-4000-8000-0000000000a1", tarefa_id: CARD, nome: "Visita à obra.png" });
const FOTO2 = anexo({
  id: "b0000000-0000-4000-8000-0000000000a2",
  tarefa_id: CARD,
  nome: "Segunda foto.jpg",
  tipo_mime: "image/jpeg",
});
const PDF = anexo({
  id: "b0000000-0000-4000-8000-0000000000a3",
  tarefa_id: CARD,
  nome: "Ofício 12.pdf",
  tipo_mime: "application/pdf",
  tamanho_bytes: 1_258_291,
  largura: null,
  altura: null,
  tem_miniatura: false,
});

async function abrir(
  sobrescrever: Record<string, unknown> = {},
  { podeEditar = true, restrito = false, aoMudar = () => undefined as void } = {},
): Promise<ClienteFalso & { aoMudar: ReturnType<typeof vi.fn> }> {
  const mudou = vi.fn(aoMudar);
  const cliente = clienteFalso(sobrescrever);
  tela = montar();
  await tela.render(
    <AnexosCard cliente={cliente} cardId={CARD} podeEditar={podeEditar} restrito={restrito} aoMudar={mudou} />,
  );
  return Object.assign(cliente, { aoMudar: mudou });
}

const secao = () => document.querySelector<HTMLElement>("section[aria-labelledby$='-t']");
const alerta = () => document.querySelector("[role='alert']")?.textContent ?? "";

async function escolher(...arquivos: File[]): Promise<void> {
  const entrada = document.querySelector<HTMLInputElement>("input[type='file']");
  if (!entrada) throw new Error("o seletor de arquivo não existe");
  Object.defineProperty(entrada, "files", { value: arquivos, configurable: true });
  await act(async () => entrada.dispatchEvent(new Event("change", { bubbles: true })));
  await esperar();
}

function comArrasto(tipo: string, arquivos: File[], tipos: string[] = ["Files"]): Event {
  const e = new Event(tipo, { bubbles: true, cancelable: true });
  Object.defineProperty(e, "dataTransfer", { value: { files: arquivos, types: tipos, dropEffect: "none" } });
  return e;
}

async function colar(arquivos: File[], tipos: string[], alvo: EventTarget = document.body): Promise<Event> {
  const e = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "clipboardData", { value: { files: arquivos, types: tipos } });
  await act(async () => alvo.dispatchEvent(e));
  await esperar();
  return e;
}

describe("AnexosCard: lista", () => {
  it("miniatura e link do BFF, PDF como download, tamanho e tipo, tudo na mesma origem", async () => {
    await abrir({ anexos: async () => ok([FOTO, PDF]) });
    const miniatura = document.querySelector("img");
    expect(miniatura?.getAttribute("src")).toBe(`/mesa/cards/${CARD}/anexos/${FOTO.id}/miniatura`);
    expect(miniatura?.getAttribute("alt")).toBe(""); // o botão em volta tem o nome acessível
    expect(botao(document.body, "Abrir imagem: Visita à obra.png")).toBeDefined();
    const baixarPdf = document.querySelector<HTMLAnchorElement>(`a[href='/mesa/cards/${CARD}/anexos/${PDF.id}/arquivo?baixar=1']`);
    expect(baixarPdf?.hasAttribute("download")).toBe(true);
    expect(baixarPdf?.getAttribute("aria-label")).toBe("Baixar: Ofício 12.pdf");
    expect(secao()?.textContent).toContain("PDF · 1,2 MB");
    expect(secao()?.textContent).toContain("PNG · 48,0 KB · 800×600");
    expect(secao()?.querySelector("h3")?.textContent).toContain("2");
    expect(botao(document.body, "Abrir imagem: Ofício 12.pdf")).toBeUndefined(); // PDF não abre dentro do site
  });

  it("nada de blob:, data:, endereço externo nem style= na tela", async () => {
    await abrir({ anexos: async () => ok([FOTO, FOTO2, PDF]) });
    await clicar(botao(document.body, "Abrir imagem: Visita à obra.png"));
    for (const el of document.querySelectorAll("[src], [href]")) {
      const url = el.getAttribute("src") ?? el.getAttribute("href") ?? "";
      expect(url).toMatch(/^\/mesa\//); // sempre o BFF
    }
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
    expect(document.documentElement.innerHTML).not.toMatch(/blob:|data:image|createObjectURL/);
  });

  it("sem anexo: texto discreto; erro ao carregar: aviso", async () => {
    await abrir();
    expect(secao()?.textContent).toContain("Nenhum anexo.");
    tela.desmontar();
    await abrir({ anexos: async () => falha(500, "http_500") });
    expect(alerta()).toContain("Não foi possível concluir");
  });

  it("o aviso muda com a confidencialidade do card", async () => {
    await abrir({}, { restrito: false });
    expect(secao()?.textContent).toContain("Documento de cidadão só em card Restrito.");
    tela.desmontar();
    await abrir({}, { restrito: true });
    expect(secao()?.textContent).toContain("cada abertura do original fica registrada");
    expect(secao()?.textContent).not.toContain("Documento de cidadão só em card Restrito.");
  });
});

describe("AnexosCard: enviar", () => {
  it("o botão abre o seletor; escolher envia, lista e avisa o quadro", async () => {
    const enviado = anexo({ id: "b0000000-0000-4000-8000-0000000000b1", tarefa_id: CARD, nome: "captura.png" });
    const cliente = await abrir({ enviarAnexo: async () => ok(enviado) });
    const seletor = document.querySelector<HTMLInputElement>("input[type='file']");
    const abriu = vi.spyOn(seletor as HTMLInputElement, "click");
    await clicar(botao(document.body, "Enviar arquivo"));
    expect(abriu).toHaveBeenCalled();
    expect(seletor?.getAttribute("accept")).toBe(ACEITA);
    expect(seletor?.multiple).toBe(true);
    const f = png();
    await escolher(f);
    expect(cliente.enviarAnexo).toHaveBeenCalledWith(CARD, f);
    expect(secao()?.textContent).toContain("captura.png");
    expect(cliente.aoMudar).toHaveBeenCalledTimes(1);
    expect(alerta()).toBe("");
  });

  it("vários arquivos vão um de cada vez, na ordem, e o quadro é avisado uma vez só", async () => {
    let n = 0;
    const ordem: string[] = [];
    const cliente = await abrir({
      enviarAnexo: async (_c: string, f: File) => {
        ordem.push(f.name);
        n += 1;
        return ok(anexo({ id: `b0000000-0000-4000-8000-0000000001${n}0`, tarefa_id: CARD, nome: f.name }));
      },
    });
    await escolher(png("um.png"), arquivo("dois.pdf", "application/pdf"), png("tres.png"));
    expect(ordem).toEqual(["um.png", "dois.pdf", "tres.png"]);
    expect(secao()?.querySelectorAll("li")).toHaveLength(3);
    expect(cliente.aoMudar).toHaveBeenCalledTimes(1);
  });

  it("enquanto envia, mostra o estado e esqueleto; o formulário do card não é enviado", async () => {
    let liberar: (a: Anexo) => void = () => undefined;
    const c = card({ id: CARD, titulo: "Card" });
    const cliente = clienteFalso({
      card: async () => ok(c),
      enviarAnexo: () => new Promise((resolver) => (liberar = (a) => resolver(ok(a)))),
    });
    tela = montar();
    await tela.render(
      <DetalheCard cliente={cliente} cardId={c.id} areas={[ATEND]} usuarioId={EU} aoFechar={() => undefined} aoMudar={() => undefined} />,
    );
    await escolher(png());
    expect(document.querySelector("[role='status'][aria-busy='true']")?.textContent).toContain("Enviando o arquivo");
    await act(async () => liberar(anexo({ tarefa_id: CARD, nome: "ok.png" })));
    await esperar();
    expect(document.querySelector("[role='status'][aria-busy='true']")).toBeNull();
    expect(cliente.editar).not.toHaveBeenCalled();
    expect(cliente.card).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["logo.svg", "image/svg+xml", 10, "Só entram imagens PNG, JPEG ou WebP e arquivos PDF."],
    ["pagina.html", "text/html", 10, "Só entram imagens PNG, JPEG ou WebP e arquivos PDF."],
    ["vazio.png", "image/png", 0, "O arquivo está vazio."],
    ["enorme.png", "image/png", LIMITE_BYTES + 1, "O arquivo passa de 10 MB. Envie um menor."],
  ])("%s é recusado na tela, sem chamar a API e sem repetir o nome", async (nome, tipo, tamanho, mensagem) => {
    const cliente = await abrir();
    await escolher(arquivo(nome, tipo, tamanho));
    expect(cliente.enviarAnexo).not.toHaveBeenCalled();
    expect(alerta()).toBe(mensagem);
    expect(alerta()).not.toContain(nome);
  });

  it("a recusa da API aparece em português, sem eco do nome, e a lista não muda", async () => {
    const cliente = await abrir({ enviarAnexo: async () => falha(422, "pdf_com_conteudo_ativo") });
    await escolher(arquivo("Contrato SENTINELA.pdf", "application/pdf"));
    expect(alerta()).toBe("O PDF tem conteúdo ativo (script ou arquivo embutido) e foi recusado.");
    expect(document.body.textContent).not.toContain("SENTINELA");
    expect(secao()?.textContent).toContain("Nenhum anexo.");
    expect(cliente.aoMudar).not.toHaveBeenCalled();
  });

  it("falha em um do lote não impede os outros; erro igual em dois vira uma frase só", async () => {
    let n = 0;
    await abrir({
      enviarAnexo: async (_c: string, f: File) => {
        n += 1;
        return f.name === "bom.png" ? ok(anexo({ tarefa_id: CARD, nome: "bom.png" })) : falha(422, "imagem_invalida");
      },
    });
    await escolher(png("ruim1.png"), png("bom.png"), png("ruim2.png"));
    expect(n).toBe(3);
    expect(secao()?.querySelectorAll("li")).toHaveLength(1);
    expect(alerta()).toBe("2 arquivos não foram enviados. Não foi possível ler a imagem. Ela pode estar corrompida.");
  });

  it("antivírus fora do ar para o lote no primeiro arquivo", async () => {
    const cliente = await abrir({ enviarAnexo: async () => falha(503, "antivirus_indisponivel") });
    await escolher(png("a.png"), png("b.png"), png("c.png"));
    expect(cliente.enviarAnexo).toHaveBeenCalledTimes(1);
    expect(alerta()).toContain("antivírus");
    expect(document.querySelector("[aria-busy='true']")).toBeNull(); // o contador de envio zerou
  });

  it("o 21º anexo é barrado na tela", async () => {
    const vinte = Array.from({ length: MAX_ANEXOS }, (_, i) =>
      anexo({ id: `b0000000-0000-4000-8000-0000000002${String(i).padStart(2, "0")}`, tarefa_id: CARD, nome: `f${i}.png` }),
    );
    const cliente = await abrir({ anexos: async () => ok(vinte) });
    await escolher(png());
    expect(cliente.enviarAnexo).not.toHaveBeenCalled();
    expect(alerta()).toBe("Este card já tem 20 anexos, o máximo.");
  });
});

describe("AnexosCard: arrastar e soltar", () => {
  it("a área destaca ao arrastar arquivo e envia ao soltar", async () => {
    const cliente = await abrir({ enviarAnexo: async () => ok(anexo({ tarefa_id: CARD, nome: "solto.png" })) });
    const s = secao() as HTMLElement;
    const entrou = comArrasto("dragenter", [png("solto.png")]);
    await act(async () => s.dispatchEvent(entrou));
    expect(entrou.defaultPrevented).toBe(true);
    expect(s.className).toContain("border-dashed");
    expect(s.textContent).toContain("Solte para anexar.");
    const f = png("solto.png");
    const soltou = comArrasto("drop", [f]);
    await act(async () => s.dispatchEvent(soltou));
    await esperar();
    expect(soltou.defaultPrevented).toBe(true);
    expect(cliente.enviarAnexo).toHaveBeenCalledWith(CARD, f);
    expect(s.className).not.toContain("border-dashed");
  });

  it("arrasto que não traz arquivo (um card do quadro, texto) é ignorado", async () => {
    const cliente = await abrir();
    const s = secao() as HTMLElement;
    const e = comArrasto("dragover", [], ["text/plain"]);
    await act(async () => s.dispatchEvent(e));
    expect(e.defaultPrevented).toBe(false);
    await act(async () => s.dispatchEvent(comArrasto("drop", [], ["text/plain"])));
    expect(cliente.enviarAnexo).not.toHaveBeenCalled();
  });

  it("soltar arquivo fora da área não abre o arquivo no lugar do site", async () => {
    const cliente = await abrir();
    const fora = comArrasto("drop", [png()]);
    await act(async () => document.body.dispatchEvent(fora));
    expect(fora.defaultPrevented).toBe(true); // o navegador não navega
    expect(cliente.enviarAnexo).not.toHaveBeenCalled(); // e também não envia: só a área envia
    const sobre = comArrasto("dragover", [png()]);
    await act(async () => document.body.dispatchEvent(sobre));
    expect(sobre.defaultPrevented).toBe(true);
  });

  it("quem só vê não recebe arquivo solto", async () => {
    const cliente = await abrir({}, { podeEditar: false });
    const s = secao() as HTMLElement;
    await act(async () => s.dispatchEvent(comArrasto("drop", [png()])));
    await esperar();
    expect(cliente.enviarAnexo).not.toHaveBeenCalled();
    expect(s.className).not.toContain("border-dashed");
  });
});

describe("AnexosCard: Ctrl+V", () => {
  it("imagem colada vira anexo e a colagem do navegador é cancelada", async () => {
    const cliente = await abrir({ enviarAnexo: async () => ok(anexo({ tarefa_id: CARD, nome: "image.png" })) });
    const f = png("image.png");
    const e = await colar([f], ["Files"]);
    expect(e.defaultPrevented).toBe(true);
    expect(cliente.enviarAnexo).toHaveBeenCalledWith(CARD, f);
    expect(secao()?.textContent).toContain("image.png");
  });

  it("texto colado não é tocado e não envia nada", async () => {
    const cliente = await abrir();
    const e = await colar([], ["text/plain"]);
    expect(e.defaultPrevented).toBe(false);
    expect(cliente.enviarAnexo).not.toHaveBeenCalled();
  });

  it("arquivo com texto, colado dentro de um campo de texto: o texto vence", async () => {
    const c = card({ id: CARD, titulo: "Card" });
    const cliente = clienteFalso({ card: async () => ok(c) });
    tela = montar();
    await tela.render(
      <DetalheCard cliente={cliente} cardId={c.id} areas={[ATEND]} usuarioId={EU} aoFechar={() => undefined} aoMudar={() => undefined} />,
    );
    const campo = document.querySelector("textarea") as HTMLTextAreaElement;
    const e = await colar([png()], ["text/plain", "text/html", "Files"], campo);
    expect(e.defaultPrevented).toBe(false);
    expect(cliente.enviarAnexo).not.toHaveBeenCalled();
    const fora = await colar([png()], ["text/plain", "Files"], document.body);
    expect(fora.defaultPrevented).toBe(true);
    expect(cliente.enviarAnexo).toHaveBeenCalledTimes(1);
  });

  it("quem só vê não anexa por colagem; e a colagem some quando o bloco sai da tela", async () => {
    const lido = await abrir({}, { podeEditar: false });
    const e = await colar([png()], ["Files"]);
    expect(e.defaultPrevented).toBe(false);
    expect(lido.enviarAnexo).not.toHaveBeenCalled();
    tela.desmontar();
    const cliente = await abrir();
    tela.desmontar();
    const depois = await colar([png()], ["Files"]);
    expect(depois.defaultPrevented).toBe(false);
    expect(cliente.enviarAnexo).not.toHaveBeenCalled();
  });

  it("dois envios seguidos (Ctrl+V e arrasto) esperam um ao outro e respeitam o teto", async () => {
    const ordem: string[] = [];
    await abrir({
      enviarAnexo: async (_c: string, f: File) => {
        ordem.push(`inicio:${f.name}`);
        await Promise.resolve();
        ordem.push(`fim:${f.name}`);
        return ok(anexo({ tarefa_id: CARD, nome: f.name }));
      },
    });
    await colar([png("a.png")], ["Files"]);
    await colar([png("b.png")], ["Files"]);
    await esperar();
    expect(ordem).toEqual(["inicio:a.png", "fim:a.png", "inicio:b.png", "fim:b.png"]);
  });
});

describe("AnexosCard: visualizador", () => {
  it("abre a imagem do BFF em diálogo, com download do original, e percorre as imagens", async () => {
    await abrir({ anexos: async () => ok([FOTO, PDF, FOTO2]) });
    expect(document.querySelector("dialog")).toBeNull();
    await clicar(botao(document.body, "Abrir imagem: Visita à obra.png"));
    const dialogo = document.querySelector("dialog") as HTMLDialogElement;
    expect(dialogo.open).toBe(true);
    expect(dialogo.querySelector("h2")?.textContent).toBe("Visita à obra.png");
    expect(dialogo.textContent).toContain("imagem 1 de 2"); // o PDF não conta
    const img = dialogo.querySelector("img");
    expect(img?.getAttribute("src")).toBe(`/mesa/cards/${CARD}/anexos/${FOTO.id}/arquivo`);
    expect(img?.getAttribute("alt")).toBe("Visita à obra.png");
    const baixar = [...dialogo.querySelectorAll("a")].find((a) => a.textContent?.includes("Baixar original"));
    expect(baixar?.getAttribute("href")).toBe(`/mesa/cards/${CARD}/anexos/${FOTO.id}/arquivo?baixar=1`);
    expect(botao(dialogo, "Anterior")?.disabled).toBe(true);
    await clicar(botao(dialogo, "Próxima"));
    expect(document.querySelector("dialog dialog, dialog h2")?.textContent).toBe("Segunda foto.jpg");
    expect(document.querySelector("dialog img")?.getAttribute("src")).toBe(`/mesa/cards/${CARD}/anexos/${FOTO2.id}/arquivo`);
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
    expect(document.querySelector("dialog h2")?.textContent).toBe("Visita à obra.png");
  });

  it("Esc fecha o visualizador", async () => {
    await abrir({ anexos: async () => ok([FOTO]) });
    await clicar(botao(document.body, "Abrir imagem: Visita à obra.png"));
    const dialogo = document.querySelector("dialog") as HTMLDialogElement;
    await act(async () => dialogo.dispatchEvent(new Event("cancel", { cancelable: true })));
    await esperar();
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("Esc no visualizador fecha só ele: o detalhe do card (e o rascunho) continua aberto", async () => {
    // O visualizador é filho do detalhe na árvore do React. O `cancel` do <dialog> não borbulha no DOM, mas o
    // `onCancel` do React borbulha pela árvore: sem a guarda no Dialog, o Esc fechava o detalhe junto (achado no
    // navegador, 03/12/2026).
    const fechouODetalhe = vi.fn();
    tela = montar();
    await tela.render(
      <Dialog aberto aoFechar={fechouODetalhe} titulo="Detalhe do card">
        <AnexosCard cliente={clienteFalso({ anexos: async () => ok([FOTO]) })} cardId={CARD} podeEditar restrito={false} aoMudar={() => undefined} />
      </Dialog>,
    );
    await clicar(botao(document.body, "Abrir imagem: Visita à obra.png"));
    const dialogos = document.querySelectorAll("dialog");
    expect(dialogos).toHaveLength(2);
    const visualizador = dialogos[1] as HTMLDialogElement;
    await act(async () => visualizador.dispatchEvent(new Event("cancel", { cancelable: true })));
    await esperar();
    expect(fechouODetalhe).not.toHaveBeenCalled();
    expect(document.querySelectorAll("dialog")).toHaveLength(1);
    expect(document.querySelector("dialog h2")?.textContent).toBe("Detalhe do card");
  });

  it("imagem que não carrega mostra o aviso no lugar do ícone quebrado", async () => {
    await abrir({ anexos: async () => ok([FOTO]) });
    await clicar(botao(document.body, "Abrir imagem: Visita à obra.png"));
    const img = document.querySelector("dialog img") as HTMLImageElement;
    await act(async () => img.dispatchEvent(new Event("error")));
    expect(document.querySelector("dialog [role='alert']")?.textContent).toBe("Não foi possível abrir esta imagem.");
  });

  it("com uma imagem só, sem Anterior nem Próxima", async () => {
    await abrir({ anexos: async () => ok([FOTO, PDF]) });
    await clicar(botao(document.body, "Abrir imagem: Visita à obra.png"));
    expect(botao(document.body, "Próxima")).toBeUndefined();
  });
});

describe("AnexosCard: remover", () => {
  it("pede confirmação antes; Cancelar volta; Remover apaga e avisa o quadro", async () => {
    const cliente = await abrir({ anexos: async () => ok([FOTO, PDF]) });
    await clicar(botao(document.body, "Remover anexo: Visita à obra.png"));
    expect(cliente.removerAnexo).not.toHaveBeenCalled();
    expect(document.querySelector("[role='group'][aria-label='Confirmar remoção']")).not.toBeNull();
    await clicar(botao(document.body, "Cancelar"));
    expect(cliente.removerAnexo).not.toHaveBeenCalled();
    expect(botao(document.body, "Remover anexo: Visita à obra.png")).toBeDefined();
    await clicar(botao(document.body, "Remover anexo: Visita à obra.png"));
    await clicar(botao(document.body, "Remover"));
    expect(cliente.removerAnexo).toHaveBeenCalledWith(CARD, FOTO.id);
    expect(secao()?.textContent).not.toContain("Visita à obra.png");
    expect(secao()?.textContent).toContain("Ofício 12.pdf");
    expect(cliente.aoMudar).toHaveBeenCalledTimes(1);
  });

  it("falha ao remover mostra o erro e mantém o anexo", async () => {
    await abrir({ anexos: async () => ok([FOTO]), removerAnexo: async () => falha(403, "http_403") });
    await clicar(botao(document.body, "Remover anexo: Visita à obra.png"));
    await clicar(botao(document.body, "Remover"));
    expect(alerta()).toBe("Você não tem permissão para esta ação.");
    expect(secao()?.textContent).toContain("Visita à obra.png");
  });

  it("depois de remover, o espaço volta a contar para o teto de 20", async () => {
    const vinte = Array.from({ length: MAX_ANEXOS }, (_, i) =>
      anexo({ id: `b0000000-0000-4000-8000-0000000003${String(i).padStart(2, "0")}`, tarefa_id: CARD, nome: `f${i}.png` }),
    );
    const cliente = await abrir({
      anexos: async () => ok(vinte),
      enviarAnexo: async () => ok(anexo({ tarefa_id: CARD, nome: "novo.png" })),
    });
    await clicar(botao(document.body, "Remover anexo: f0.png"));
    await clicar(botao(document.body, "Remover"));
    await escolher(png("novo.png"));
    expect(cliente.enviarAnexo).toHaveBeenCalledTimes(1);
  });
});

describe("AnexosCard: quem só vê", () => {
  it("lista, abre e baixa, mas não envia nem remove", async () => {
    await abrir({ anexos: async () => ok([FOTO, PDF]) }, { podeEditar: false });
    expect(secao()?.textContent).toContain("Visita à obra.png");
    expect(botao(document.body, "Abrir imagem: Visita à obra.png")).toBeDefined();
    expect(document.querySelector("a[download]")).not.toBeNull();
    expect(botao(document.body, "Enviar arquivo")).toBeUndefined();
    expect(document.querySelector("input[type='file']")).toBeNull();
    expect(botao(document.body, "Remover anexo: Visita à obra.png")).toBeUndefined();
  });
});

describe("AnexosCard no detalhe e no cartão do quadro", () => {
  it("o detalhe mostra o bloco Anexos depois dos Links, e o card restrito avisa do registro", async () => {
    const c = card({ id: CARD, titulo: "Card", confidencialidade: "restrito" });
    const cliente = clienteFalso({ card: async () => ok(c), anexos: async () => ok([FOTO]) });
    tela = montar();
    await tela.render(
      <DetalheCard cliente={cliente} cardId={c.id} areas={[ATEND]} usuarioId={EU} aoFechar={() => undefined} aoMudar={() => undefined} />,
    );
    const titulos = [...document.querySelectorAll("h3")].map((h) => h.textContent?.replace(/\d+$/, "").trim());
    expect(titulos.indexOf("Anexos")).toBeGreaterThan(titulos.indexOf("Links"));
    expect(titulos.indexOf("Anexos")).toBeLessThan(titulos.indexOf("Comentários"));
    expect(cliente.anexos).toHaveBeenCalledWith(c.id);
    expect(document.body.textContent).toContain("cada abertura do original fica registrada");
  });

  const clipe = () => document.querySelector("svg.lucide-paperclip")?.parentElement ?? null;

  it("o cartão mostra o clipe com a contagem (e o leitor de tela ouve 'anexos')", async () => {
    tela = montar();
    await tela.render(<ItemCard card={card({ anexos_total: 3 })} aoAbrir={() => undefined} />);
    const alvo = clipe();
    expect(alvo?.textContent).toContain("3");
    expect(alvo?.textContent).toContain("anexos");
    expect(await dicaDe(alvo)).toBe("Anexos");
    tela.desmontar();
    tela = montar();
    await tela.render(<ItemCard card={card({ anexos_total: 1 })} aoAbrir={() => undefined} />);
    expect(clipe()?.textContent).toContain("anexo");
    expect(clipe()?.textContent).not.toContain("anexos");
    tela.desmontar();
    tela = montar();
    await tela.render(<ItemCard card={card({ anexos_total: 0 })} aoAbrir={() => undefined} />);
    expect(clipe()).toBeNull();
  });
});
