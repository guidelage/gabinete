// @vitest-environment happy-dom
// Perfil (PR #33, ADR 0007): regras de nome e de foto, cliente de /perfil, o Avatar com foto e a volta às iniciais, a gaveta
// de Perfil (nome, foto, atalho para a conta no IdP) e a cobertura de nome e foto em todo lugar onde uma pessoa aparece.
// Nada de blob:, data:, style= nem nome digitado ou nome de arquivo em mensagem de erro.
import { act } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Avatar } from "../components/ui/avatar";
import { MenuConta } from "../components/ui/menu-conta";
import { ProvedorAvisos } from "../components/ui/toast";
import { ehCardLista, ehComentario, ehMembro, ehEvento, type Falha, type Resultado } from "../mesa/api";
import { ComentariosCard } from "../mesa/ComentariosCard";
import { DetalheCard } from "../mesa/DetalheCard";
import { ItemCard } from "../mesa/ItemCard";
import { Tabela } from "../mesa/Tabela";
import {
  AREA_ATEND,
  CHEFIA,
  ESTAGIARIA,
  EU,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  digitar,
  esperar,
  falha,
  montar,
  ok,
  pagina,
  opcoesDe,
} from "../mesa/teste-apoio";
import type { Usuario } from "../api";
import {
  criarClientePerfil,
  ehPerfil,
  urlDoAvatar,
  type ClientePerfil,
  type FotoDaEquipe,
  type MotivoDeModeracao,
  type Perfil,
  type Preferencias,
} from "./api";
import { PainelPerfil } from "./PainelPerfil";
import {
  LIMITE_FOTO_BYTES,
  conferirFoto,
  conferirHandle,
  conferirNome,
  mensagemDoPerfil,
  normalizarHandle,
  normalizarNome,
  tipoDaFoto,
} from "./regras";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const ID = "00000000-0000-4000-8000-0000000000aa";
const arquivo = (nome: string, tipo: string, tamanho = 10): File => {
  const f = new File([new Uint8Array(Math.min(tamanho, 16))], nome, { type: tipo });
  if (tamanho > 16) Object.defineProperty(f, "size", { value: tamanho });
  return f;
};

// --- regras ---------------------------------------------------------------------------------------------------------
describe("nome de exibição (só resposta rápida: a API e o banco decidem)", () => {
  it("normaliza como a API: NFC, espaços juntados e aparados", () => {
    expect(normalizarNome("  Ana   Maria\u00a0Souza ")).toBe("Ana Maria Souza");
    expect(normalizarNome("Jose\u0301")).toBe("Jos\u00e9"); // e + acento combinante vira "\u00e9"
    expect(normalizarNome("   ")).toBe("");
  });

  it.each(["Ana", "Ana Maria Souza", "João d'Ávila", "Maria-Clara", "Ana O\u2019Neil", "Zé", "Mr. Silva", "", "   "])(
    "%j é aceito (vazio volta ao institucional)",
    (nome) => {
      expect(conferirNome(nome)).toBeNull();
    },
  );

  it.each([
    "A",
    "x".repeat(61),
    "1Ana",
    "Ana2",
    "Base30",
    "Ana<b>",
    "Ana_Souza",
    "-Ana",
    "Ana@casa",
    String.fromCharCode(0x410) + "na", // "А" cirílico parecido com o latino
    "Ana" + String.fromCharCode(0x200b) + "Souza", // espaço de largura zero
    "Ana" + String.fromCharCode(0x202e), // inverte o sentido do texto
    "Ana" + String.fromCodePoint(0x1f600), // emoji
  ])("%j é recusado", (nome) => {
    expect(conferirNome(nome)).toBe("nome_invalido");
  });

  it("60 caracteres passam; 61, não", () => {
    expect(conferirNome("a".repeat(60))).toBeNull();
    expect(conferirNome("a".repeat(61))).toBe("nome_invalido");
  });
});

describe("foto (só resposta rápida: a API confere o CONTEÚDO)", () => {
  it("tipo pelo MIME declarado e, sem MIME, pela extensão; PDF e o resto não entram", () => {
    expect(tipoDaFoto({ name: "a.bin", type: "image/png" })).toBe("image/png");
    expect(tipoDaFoto({ name: "a.JPG", type: "" })).toBe("image/jpeg");
    expect(tipoDaFoto({ name: "a.webp", type: "application/octet-stream" })).toBe("image/webp");
    for (const [nome, tipo] of [
      ["a.pdf", "application/pdf"],
      ["a.pdf", ""],
      ["a.svg", "image/svg+xml"],
      ["a.gif", "image/gif"],
      ["a.png", "text/html"],
      ["sem-extensao", ""],
    ] as const) {
      expect(tipoDaFoto({ name: nome, type: tipo })).toBeNull();
    }
  });

  it("vazio, grande demais (2 MiB é o teto) e fora da lista são barrados antes de enviar", () => {
    expect(conferirFoto({ name: "a.png", type: "image/png", size: 0 })).toBe("arquivo_vazio");
    expect(conferirFoto({ name: "a.png", type: "image/png", size: LIMITE_FOTO_BYTES })).toBeNull();
    expect(conferirFoto({ name: "a.png", type: "image/png", size: LIMITE_FOTO_BYTES + 1 })).toBe("arquivo_grande_demais");
    expect(conferirFoto({ name: "a.pdf", type: "application/pdf", size: 10 })).toBe("tipo_nao_permitido");
  });

  it("as mensagens do perfil valem antes das gerais e nunca repetem o que a pessoa digitou", () => {
    expect(mensagemDoPerfil({ status: 413, codigo: "arquivo_grande_demais" })).toContain("2 MB");
    expect(mensagemDoPerfil({ status: 415, codigo: "tipo_nao_permitido" })).not.toContain("PDF");
    expect(mensagemDoPerfil({ status: 409, codigo: "nome_em_uso" })).toContain("já está em uso");
    expect(mensagemDoPerfil({ status: 422, codigo: "nome_reservado" })).toContain("reservado");
    expect(mensagemDoPerfil({ status: 429, codigo: "limite_de_fotos" })).toContain("mais tarde");
    expect(mensagemDoPerfil({ status: 503, codigo: "antivirus_indisponivel" })).toContain("antivírus"); // cai na geral
    expect(mensagemDoPerfil({ status: 500, codigo: "inventado" })).toBe("Não foi possível concluir. Tente de novo.");
  });
});

// --- cliente --------------------------------------------------------------------------------------------------------
const PERFIL: Perfil = { nome: "Ana", nome_institucional: "Ana Maria Souza", nome_exibicao: "Ana", handle: "ana.souza", avatar_versao: 2 };

describe("cliente de /perfil", () => {
  type Pedido = { url: string; init?: RequestInit };
  const buscarFalso = (status: number, corpo: unknown, pedidos: Pedido[]): typeof fetch =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      pedidos.push({ url: String(url), ...(init ? { init } : {}) });
      return new Response(corpo === undefined ? null : JSON.stringify(corpo), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

  it("a URL da foto leva o id e a versão; o id é codificado", () => {
    expect(urlDoAvatar(ID, 3)).toBe(`/pessoas/${ID}/avatar?v=3`);
    expect(urlDoAvatar("a/b?c", 1)).toBe("/pessoas/a%2Fb%3Fc/avatar?v=1");
    expect(urlDoAvatar(ID, 3)).not.toMatch(/^(blob|data|https?):/);
  });

  it("valida o formato da resposta", () => {
    expect(ehPerfil(PERFIL)).toBe(true);
    expect(ehPerfil({ ...PERFIL, nome_exibicao: null, avatar_versao: null })).toBe(true);
    for (const ruim of [
      null,
      {},
      { ...PERFIL, avatar_versao: 0 },
      { ...PERFIL, avatar_versao: "2" },
      { ...PERFIL, avatar_versao: 1.5 },
      { ...PERFIL, nome: 3 },
      { ...PERFIL, nome_exibicao: undefined },
    ]) {
      expect(ehPerfil(ruim)).toBe(false);
    }
  });

  it("PATCH /perfil leva só o nome de exibição (nulo limpa)", async () => {
    const pedidos: Pedido[] = [];
    const cliente = criarClientePerfil(buscarFalso(200, PERFIL, pedidos));
    expect(await cliente.alterarNome("Ana")).toEqual({ ok: true, dados: PERFIL });
    expect(pedidos[0]?.url).toBe("/perfil");
    expect(pedidos[0]?.init?.method).toBe("PATCH");
    expect(pedidos[0]?.init?.body).toBe('{"nome_exibicao":"Ana"}');
    expect(pedidos[0]?.init?.credentials).toBe("same-origin");
    await cliente.alterarNome(null);
    expect(pedidos[1]?.init?.body).toBe('{"nome_exibicao":null}');
  });

  it("PUT /perfil/avatar leva o próprio arquivo, com o tipo declarado e SEM o nome do arquivo", async () => {
    const pedidos: Pedido[] = [];
    const cliente = criarClientePerfil(buscarFalso(200, PERFIL, pedidos));
    const f = arquivo("Minha foto de férias (praia).png", "image/png");
    expect(await cliente.enviarFoto(f)).toEqual({ ok: true, dados: PERFIL });
    const init = pedidos[0]?.init;
    expect(pedidos[0]?.url).toBe("/perfil/avatar");
    expect(init?.method).toBe("PUT");
    expect(init?.body).toBe(f); // o próprio File: sem multipart e sem ler o arquivo em memória
    const h = init?.headers as Record<string, string>;
    expect(h["Content-Type"]).toBe("image/png");
    expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain("x-nome-arquivo");
    expect(JSON.stringify(h)).not.toContain("praia");
  });

  it("DELETE /perfil/avatar remove a foto", async () => {
    const pedidos: Pedido[] = [];
    const r = await criarClientePerfil(buscarFalso(200, { ...PERFIL, avatar_versao: null }, pedidos)).removerFoto();
    expect(r.ok).toBe(true);
    expect(pedidos[0]?.init?.method).toBe("DELETE");
    expect(pedidos[0]?.init?.body).toBeUndefined();
  });

  it.each([
    [409, "nome_em_uso"],
    [422, "nome_invalido"],
    [415, "tipo_nao_permitido"],
    [429, "limite_de_fotos"],
    [503, "antivirus_indisponivel"],
  ])("o código fixo da API (%i %s) volta como está", async (status, codigo) => {
    const r = await criarClientePerfil(buscarFalso(status, { detail: codigo }, [])).alterarNome("x");
    expect(r).toEqual({ ok: false, status, codigo });
  });

  it("resposta fora do formato é recusada; sem rede, vira sem_conexao", async () => {
    expect(await criarClientePerfil(buscarFalso(200, { nome: "x" }, [])).alterarNome("x")).toEqual({
      ok: false,
      status: 200,
      codigo: "resposta_invalida",
    });
    const semRede = (async () => {
      throw new TypeError("rede");
    }) as unknown as typeof fetch;
    expect(await criarClientePerfil(semRede).removerFoto()).toEqual({ ok: false, status: 0, codigo: "sem_conexao" });
  });
});

describe("formato das respostas que trazem pessoa", () => {
  const MEMBRO = { id: ID, nome: "Ana", avatar_versao: 3, papel_na_area: null, chefia: false };
  it("membro, comentário, evento e card exigem o nome e a versão da foto (nula ou inteiro positivo)", () => {
    expect(ehMembro(MEMBRO)).toBe(true);
    expect(ehMembro({ ...MEMBRO, avatar_versao: null })).toBe(true);
    expect(ehMembro({ ...MEMBRO, avatar_versao: 0 })).toBe(false);
    expect(ehMembro({ ...MEMBRO, avatar_versao: undefined })).toBe(false);

    const comentario = {
      id: "1",
      tarefa_id: "2",
      autor_id: ID,
      autor_nome: "Ana",
      autor_avatar_versao: 3,
      texto: "t",
      criado_em: "x",
    };
    expect(ehComentario(comentario)).toBe(true);
    expect(ehComentario({ ...comentario, autor_avatar_versao: "3" })).toBe(false);
    expect(ehComentario({ ...comentario, autor_avatar_versao: undefined })).toBe(false);

    const evento = { de: null, para: "a_fazer", quem: ID, quem_nome: "Ana", quem_avatar_versao: 3, quando: "x", motivo: null };
    expect(ehEvento(evento)).toBe(true);
    expect(ehEvento({ ...evento, quem: null, quem_nome: null, quem_avatar_versao: null })).toBe(true);
    expect(ehEvento({ ...evento, quem_avatar_versao: -1 })).toBe(false);

    const c = card({ responsavel_id: ID, responsavel_nome: "Ana", responsavel_avatar_versao: 3 });
    expect(ehCardLista(c)).toBe(true);
    expect(ehCardLista({ ...c, responsavel_avatar_versao: undefined })).toBe(false);
    expect(ehCardLista({ ...c, responsavel_nome: 7 })).toBe(false);
  });
});

// --- Avatar ---------------------------------------------------------------------------------------------------------
describe("Avatar com foto", () => {
  const fotos = () => [...document.querySelectorAll("img")];

  it("sem versão (ou sem id), só as iniciais: nenhuma imagem", async () => {
    tela = montar();
    await tela.render(
      <>
        <Avatar nome="Ana Maria Souza" usuarioId={ID} versao={null} />
        <Avatar nome="Ana Maria Souza" usuarioId={ID} />
        <Avatar nome="Ana Maria Souza" versao={3} />
        <Avatar nome="Ana Maria Souza" />
      </>,
    );
    expect(fotos()).toHaveLength(0);
    expect(tela.caixa.textContent).toContain("AS");
  });

  it("com versão, a foto vem do BFF pela URL com a versão; as iniciais ficam até a foto carregar", async () => {
    tela = montar();
    await tela.render(<Avatar nome="Ana Maria Souza" usuarioId={ID} versao={3} decorativo />);
    const [img] = fotos();
    expect(img?.getAttribute("src")).toBe(`/pessoas/${ID}/avatar?v=3`);
    expect(img?.getAttribute("alt")).toBe(""); // decorativa: o nome já está em texto
    expect(img?.className).toContain("opacity-0");
    const iniciais = tela.caixa.querySelector("span[aria-hidden='true']:not([class*='lucide'])");
    expect(iniciais?.className ?? "").not.toContain("invisible");
    await act(async () => img?.dispatchEvent(new Event("load")));
    expect(fotos()[0]?.className).toContain("opacity-100");
    expect(tela.caixa.querySelector("span.invisible")?.textContent).toBe("AS"); // a foto cobre; sem fresta de transparência
  });

  it("foto que falha (404, rede, sessão vencida) some e as iniciais continuam à vista", async () => {
    tela = montar();
    await tela.render(<Avatar nome="Ana Maria Souza" usuarioId={ID} versao={3} />);
    await act(async () => fotos()[0]?.dispatchEvent(new Event("error")));
    expect(fotos()).toHaveLength(0);
    expect(tela.caixa.textContent).toContain("AS");
    expect(tela.caixa.querySelector(".invisible")).toBeNull();
  });

  it("versão nova é URL nova: a falha da anterior não esconde a foto nova, e o cache velho não é reaproveitado", async () => {
    tela = montar();
    await tela.render(<Avatar nome="Ana Maria Souza" usuarioId={ID} versao={3} />);
    await act(async () => fotos()[0]?.dispatchEvent(new Event("error")));
    expect(fotos()).toHaveLength(0);
    await tela.render(<Avatar nome="Ana Maria Souza" usuarioId={ID} versao={4} />);
    expect(fotos()[0]?.getAttribute("src")).toBe(`/pessoas/${ID}/avatar?v=4`);
    await act(async () => fotos()[0]?.dispatchEvent(new Event("load")));
    await tela.render(<Avatar nome="Ana Maria Souza" usuarioId={ID} versao={5} />);
    expect(fotos()[0]?.getAttribute("src")).toBe(`/pessoas/${ID}/avatar?v=5`);
    expect(fotos()[0]?.className).toContain("opacity-0"); // a foto 5 ainda não carregou: as iniciais voltam a aparecer
    expect(tela.caixa.querySelector(".invisible")).toBeNull();
  });

  it("remover a foto (versão volta a nulo) tira a imagem na hora", async () => {
    tela = montar();
    await tela.render(<Avatar nome="Ana Maria Souza" usuarioId={ID} versao={3} />);
    expect(fotos()).toHaveLength(1);
    await tela.render(<Avatar nome="Ana Maria Souza" usuarioId={ID} versao={null} />);
    expect(fotos()).toHaveLength(0);
  });

  it("sem nome, o ícone neutro de 'sem responsável' (nunca foto)", async () => {
    tela = montar();
    await tela.render(<Avatar nome={null} usuarioId={ID} versao={3} />);
    expect(fotos()).toHaveLength(0);
    expect(tela.caixa.textContent).toContain("Sem responsável");
  });

  it("o nome vai para o leitor de tela e para a dica, nunca para title; decorativo esconde; nada de style=, blob: ou data:", () => {
    const html = renderToString(<Avatar nome="Ana Maria Souza" usuarioId={ID} versao={3} tamanho="grande" />);
    expect(html).toContain('<span class="sr-only">Ana Maria Souza</span>');
    expect(html).toContain('<span class="sr-only">Ana Maria Souza</span>');
    expect(html).toContain(`src="/pessoas/${ID}/avatar?v=3"`);
    expect(html).not.toMatch(/style=|blob:|data:/);
    expect(renderToString(<Avatar nome="Ana Maria Souza" usuarioId={ID} versao={3} decorativo />)).toContain(
      'aria-hidden="true"',
    );
  });
});

// --- menu da conta ---------------------------------------------------------------------------------------------------
describe("menu da conta", () => {
  it("o botão do avatar e o painel mostram a foto; 'Perfil' abre a gaveta e só existe com o gancho", async () => {
    const aoAbrirPerfil = vi.fn();
    tela = montar();
    await tela.render(
      <MenuConta
        nome="Ana"
        usuarioId={ID}
        avatarVersao={7}
        areas={[]}
        papeis={[]}
        aoSair={() => undefined}
        saindo={false}
        aoAbrirPerfil={aoAbrirPerfil}
      />,
    );
    const gatilho = botao(tela.caixa, "Conta de Ana");
    expect(gatilho?.querySelector("img")?.getAttribute("src")).toBe(`/pessoas/${ID}/avatar?v=7`);
    await clicar(gatilho);
    expect(tela.caixa.querySelectorAll("img")).toHaveLength(2);
    await clicar(botao(tela.caixa, "Perfil"));
    expect(aoAbrirPerfil).toHaveBeenCalledTimes(1);
    expect(gatilho?.getAttribute("aria-expanded")).toBe("false"); // o painel fecha ao abrir a gaveta
  });

  it("sem o gancho, não há item Perfil", async () => {
    tela = montar();
    await tela.render(<MenuConta nome="Ana" areas={[]} papeis={[]} aoSair={() => undefined} saindo={false} />);
    await clicar(botao(tela.caixa, "Conta de Ana"));
    expect(botao(tela.caixa, "Perfil")).toBeUndefined();
    expect(tela.caixa.querySelectorAll("img")).toHaveLength(0);
  });
});

// --- gaveta de Perfil -------------------------------------------------------------------------------------------------
const USUARIO: Usuario = {
  id: ID,
  nome: "Ana Maria Souza",
  nome_institucional: "Ana Maria Souza",
  nome_exibicao: null,
  handle: "ana.souza",
  avatar_versao: null,
  areas: ["atendimento"],
  papeis: [],
  url_conta: "https://conta.exemplo.invalid/ui/",
};

const PREFERENCIAS: Preferencias = {
  preferencias: [],
  silencio: { inicio: "20:00", fim: "07:00", furar_se_urgente: false, resumo_hora: "07:30", resumo_so_dias_uteis: true },
};

type ClienteDePerfil = ClientePerfil & { alterarNome: ReturnType<typeof vi.fn> };
function perfilFalso(sobrescrever: Partial<Record<keyof ClientePerfil, unknown>> = {}): ClienteDePerfil {
  const base = {
    alterarNome: vi.fn(async (_n: string | null): Promise<Resultado<Perfil>> => falha(500, "http_500")),
    alterarHandle: vi.fn(async (_h: string): Promise<Resultado<Perfil>> => falha(500, "http_500")),
    enviarFoto: vi.fn(async (_f: File): Promise<Resultado<Perfil>> => falha(500, "http_500")),
    removerFoto: vi.fn(async (): Promise<Resultado<Perfil>> => falha(500, "http_500")),
    fotosDaEquipe: vi.fn(async (): Promise<Resultado<FotoDaEquipe[]>> => ok([])),
    moderarFoto: vi.fn(
      async (_id: string, _m: MotivoDeModeracao): Promise<Resultado<{ removida: boolean }>> => falha(500, "http_500"),
    ),
    preferencias: vi.fn(async (): Promise<Resultado<Preferencias>> => ok(PREFERENCIAS)),
    salvarPreferencias: vi.fn(async (_p: Preferencias): Promise<Resultado<Preferencias>> => falha(500, "http_500")),
  };
  for (const [k, f] of Object.entries(sobrescrever)) (base as Record<string, unknown>)[k] = vi.fn(f as () => unknown);
  return base as unknown as ClienteDePerfil;
}

async function abrirPerfil(
  usuario: Usuario,
  cliente: ClientePerfil,
): Promise<{ aoMudar: ReturnType<typeof vi.fn>; aoFechar: ReturnType<typeof vi.fn> }> {
  const aoMudar = vi.fn();
  const aoFechar = vi.fn();
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <PainelPerfil usuario={usuario} cliente={cliente} aoMudar={aoMudar} aoFechar={aoFechar} />
    </ProvedorAvisos>,
  );
  return { aoMudar, aoFechar };
}

const campoNome = () => document.querySelector<HTMLInputElement>("input[autocomplete='nickname']");
const salvar = () => botao(document.body, "Salvar nome");
const alertas = () => [...document.querySelectorAll("[role='alert']")].map((e) => e.textContent ?? "");
const avisos = () => document.body.textContent ?? "";

async function escolherFoto(...arquivos: File[]): Promise<void> {
  const entrada = document.querySelector<HTMLInputElement>("input[type='file']");
  if (!entrada) throw new Error("o seletor de arquivo não existe");
  Object.defineProperty(entrada, "files", { value: arquivos, configurable: true });
  await act(async () => entrada.dispatchEvent(new Event("change", { bubbles: true })));
  await esperar();
}

describe("gaveta de Perfil", () => {
  it("o nome institucional é só leitura; o de exibição é um campo, com o institucional como sugestão", async () => {
    await abrirPerfil({ ...USUARIO, nome: "Aninha", nome_exibicao: "Aninha" }, perfilFalso());
    const gaveta = document.querySelector("dialog");
    expect(gaveta?.getAttribute("aria-labelledby")).toBeTruthy();
    expect(gaveta?.textContent).toContain("Perfil");
    const texto = gaveta?.textContent ?? "";
    expect(texto).toContain("Nome institucional");
    expect(texto).toContain("Ana Maria Souza");
    expect([...document.querySelectorAll("input")].filter((i) => i.value === "Ana Maria Souza")).toHaveLength(0);
    expect(campoNome()?.value).toBe("Aninha");
    expect(campoNome()?.placeholder).toBe("Ana Maria Souza");
    expect(campoNome()?.maxLength).toBeGreaterThanOrEqual(60);
  });

  it("Salvar fica desligado até mudar; salvar manda o nome já normalizado, avisa e atualiza a tela", async () => {
    const cliente = perfilFalso({
      alterarNome: async (_n: string | null) => ok<Perfil>({ ...PERFIL, nome: "Aninha Souza", nome_exibicao: "Aninha Souza" }),
    });
    const { aoMudar } = await abrirPerfil(USUARIO, cliente);
    expect(salvar()?.disabled).toBe(true);
    await digitar(campoNome(), "  Aninha   Souza ");
    expect(salvar()?.disabled).toBe(false);
    await clicar(salvar());
    expect(cliente.alterarNome).toHaveBeenCalledWith("Aninha Souza");
    expect(aoMudar).toHaveBeenCalledWith(expect.objectContaining({ nome: "Aninha Souza", nome_exibicao: "Aninha Souza" }));
    expect(avisos()).toContain("Nome de exibição salvo");
    expect(campoNome()?.value).toBe("Aninha Souza");
  });

  it("deixar em branco limpa o nome de exibição e volta ao institucional", async () => {
    const cliente = perfilFalso({
      alterarNome: async (_n: string | null) => ok<Perfil>({ ...PERFIL, nome: "Ana Maria Souza", nome_exibicao: null }),
    });
    const { aoMudar } = await abrirPerfil({ ...USUARIO, nome: "Aninha", nome_exibicao: "Aninha" }, cliente);
    await digitar(campoNome(), "   ");
    await clicar(salvar());
    expect(cliente.alterarNome).toHaveBeenCalledWith(null);
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(avisos()).toContain("Nome de exibição removido");
    expect(campoNome()?.value).toBe("");
  });

  it("formato inválido é barrado na tela, sem chamar a API, e a mensagem não repete o que foi digitado", async () => {
    const cliente = perfilFalso();
    const { aoMudar } = await abrirPerfil(USUARIO, cliente);
    await digitar(campoNome(), "Ana2<script>");
    expect(campoNome()?.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(`${campoNome()?.id}-erro`)?.textContent).toContain("2 a 60 caracteres");
    expect(document.body.textContent).not.toContain("Ana2<script>");
    expect(salvar()?.disabled).toBe(true);
    expect(cliente.alterarNome).not.toHaveBeenCalled();
    expect(aoMudar).not.toHaveBeenCalled();
  });

  it("nome já usado por outra pessoa (409) aparece no campo e nada muda na tela", async () => {
    const cliente = perfilFalso({ alterarNome: async () => falha(409, "nome_em_uso") });
    const { aoMudar } = await abrirPerfil(USUARIO, cliente);
    await digitar(campoNome(), "Aninha");
    await clicar(salvar());
    expect(document.getElementById(`${campoNome()?.id}-erro`)?.textContent).toContain("já está em uso");
    expect(campoNome()?.getAttribute("aria-invalid")).toBe("true");
    expect(aoMudar).not.toHaveBeenCalled();
    expect(avisos()).not.toContain("Nome de exibição salvo");
    await digitar(campoNome(), "Aninha S"); // digitar de novo limpa o erro do servidor
    expect(document.getElementById(`${campoNome()?.id}-erro`)).toBeNull();
  });

  it("enviar foto: o arquivo vai como está, o servidor devolve a versão, a tela atualiza e avisa", async () => {
    const cliente = perfilFalso({ enviarFoto: async (_f: File) => ok<Perfil>({ ...PERFIL, avatar_versao: 4 }) });
    const { aoMudar } = await abrirPerfil(USUARIO, cliente);
    expect(botao(document.body, "Remover foto")).toBeUndefined(); // sem foto, não há o que remover
    expect(botao(document.body, "Enviar foto")).toBeDefined();
    const f = arquivo("foto.png", "image/png");
    await escolherFoto(f);
    expect(cliente.enviarFoto).toHaveBeenCalledWith(f);
    expect(aoMudar).toHaveBeenCalledWith(expect.objectContaining({ avatar_versao: 4 }));
    expect(avisos()).toContain("Foto atualizada");
    expect(alertas()).toEqual([]);
  });

  it.each([
    ["foto.pdf", "application/pdf", 10, "Use uma imagem PNG, JPEG ou WebP."],
    ["foto.png", "image/png", LIMITE_FOTO_BYTES + 1, "A foto passa de 2 MB. Escolha uma menor."],
    ["foto.png", "image/png", 0, "O arquivo está vazio."],
    ["logo.svg", "image/svg+xml", 10, "Use uma imagem PNG, JPEG ou WebP."],
  ])("%s (%s, %i bytes) é barrado antes de enviar", async (nome, tipo, tamanho, mensagem) => {
    const cliente = perfilFalso();
    const { aoMudar } = await abrirPerfil(USUARIO, cliente);
    await escolherFoto(arquivo(nome, tipo, tamanho));
    expect(cliente.enviarFoto).not.toHaveBeenCalled();
    expect(aoMudar).not.toHaveBeenCalled();
    expect(alertas()).toEqual([mensagem]);
    expect(alertas()[0]).not.toContain(nome); // a mensagem nunca repete o nome do arquivo
  });

  it.each([
    [415, "tipo_diferente_do_declarado", "não é do tipo que o nome indica"],
    [422, "imagem_invalida", "Não foi possível ler a imagem"],
    [429, "limite_de_fotos", "mais tarde"],
    [503, "antivirus_indisponivel", "antivírus"],
    [503, "armazenamento_indisponivel", "não está ativado"],
    [0, "sem_conexao", "Não foi possível falar com o servidor"],
  ])("falha do servidor (%i %s) aparece como alerta e a foto não muda", async (status, codigo, trecho) => {
    const cliente = perfilFalso({ enviarFoto: async () => falha(status, codigo) as Falha });
    const { aoMudar } = await abrirPerfil({ ...USUARIO, avatar_versao: 2 }, cliente);
    await escolherFoto(arquivo("foto.png", "image/png"));
    expect(alertas()[0]).toContain(trecho);
    expect(aoMudar).not.toHaveBeenCalled();
    expect(botao(document.body, "Trocar foto")?.disabled).toBe(false); // dá para tentar de novo
  });

  it("enquanto envia, os botões ficam desligados e dizem Enviando…", async () => {
    let liberar: (p: Perfil) => void = () => undefined;
    const cliente = perfilFalso({
      enviarFoto: () => new Promise((resolver) => (liberar = (p) => resolver(ok(p)))),
    });
    await abrirPerfil({ ...USUARIO, avatar_versao: 2 }, cliente);
    await escolherFoto(arquivo("foto.png", "image/png"));
    expect(botao(document.body, "Enviando…")?.disabled).toBe(true);
    expect(botao(document.body, "Remover foto")?.disabled).toBe(true);
    await act(async () => liberar({ ...PERFIL, avatar_versao: 3 }));
    await esperar();
    expect(botao(document.body, "Trocar foto")?.disabled).toBe(false);
  });

  it("remover a foto: só aparece com foto; chama a API, atualiza e avisa", async () => {
    const cliente = perfilFalso({ removerFoto: async () => ok<Perfil>({ ...PERFIL, avatar_versao: null }) });
    const { aoMudar } = await abrirPerfil({ ...USUARIO, avatar_versao: 2 }, cliente);
    expect(botao(document.body, "Trocar foto")).toBeDefined();
    await clicar(botao(document.body, "Remover foto"));
    expect(cliente.removerFoto).toHaveBeenCalledTimes(1);
    expect(aoMudar).toHaveBeenCalledWith(expect.objectContaining({ avatar_versao: null }));
    expect(avisos()).toContain("Foto removida");
  });

  it("a foto mostrada é a do servidor, pela URL com a versão (nada de blob: nem data:)", async () => {
    await abrirPerfil({ ...USUARIO, avatar_versao: 6 }, perfilFalso());
    const img = document.querySelector("dialog img");
    expect(img?.getAttribute("src")).toBe(`/pessoas/${ID}/avatar?v=6`);
    expect(document.body.innerHTML).not.toMatch(/blob:|data:|style=/);
  });

  it("o seletor só oferece PNG, JPEG e WebP", async () => {
    await abrirPerfil(USUARIO, perfilFalso());
    const accept = document.querySelector<HTMLInputElement>("input[type='file']")?.accept ?? "";
    expect(accept).toContain("image/png");
    expect(accept).toContain(".webp");
    expect(accept).not.toMatch(/pdf|svg|gif/);
  });

  it("'Alterar senha ou passkey' leva só à URL https configurada, em outra aba e sem referência", async () => {
    await abrirPerfil(USUARIO, perfilFalso());
    const links = [...document.querySelectorAll("dialog a")];
    expect(links).toHaveLength(1);
    const a = links[0] as HTMLAnchorElement;
    expect(a.textContent).toContain("Alterar senha ou passkey");
    expect(a.getAttribute("href")).toBe("https://conta.exemplo.invalid/ui/");
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a.textContent).toContain("abre em outra aba");
  });

  it.each([
    ["sem endereço (Dex local)", null],
    ["vazio", ""],
    ["http", "http://conta.exemplo.invalid/ui/"],
    ["javascript:", "javascript:alert(1)"],
    ["data:", "data:text/html,<b>x</b>"],
    ["com usuário e senha", "https://usuario:senha@conta.exemplo.invalid/"],
    ["relativo", "/conta"],
    ["sem host", "https://"],
  ])("sem link quando a URL da conta é %s", async (_rotulo, url) => {
    await abrirPerfil({ ...USUARIO, url_conta: url }, perfilFalso());
    expect(document.querySelector("dialog a")).toBeNull();
    expect(document.querySelector("dialog")?.textContent).not.toContain("Alterar senha ou passkey");
    expect(document.body.innerHTML).not.toContain("javascript:");
  });

  it("Esc fecha a gaveta pelo estado (aoFechar), como todo diálogo", async () => {
    const { aoFechar } = await abrirPerfil(USUARIO, perfilFalso());
    const gaveta = document.querySelector("dialog") as HTMLDialogElement;
    await act(async () => gaveta.dispatchEvent(new Event("cancel", { cancelable: true })));
    expect(aoFechar).toHaveBeenCalledTimes(1);
  });
});

// --- nome e foto em todo lugar onde a pessoa aparece ------------------------------------------------------------------
const FOTO_EU = `/pessoas/${EU}/avatar?v=5`;
const srcs = () => [...document.querySelectorAll("img")].map((i) => i.getAttribute("src"));

describe("cobertura: o mesmo nome e a mesma foto em todo lugar", () => {
  it("cartão do quadro: nome e foto do responsável vêm do próprio card", () => {
    const html = renderToString(
      <ItemCard
        card={card({ responsavel_id: EU, responsavel_nome: "Dona Aninha", responsavel_avatar_versao: 5 })}
        aoAbrir={() => undefined}
      />,
    );
    expect(html).toContain('<span class="sr-only">Dona Aninha</span>');
    expect(html).toContain(`src="${FOTO_EU}"`);
    expect(html).not.toMatch(/style=|blob:|data:/);
  });

  it("cartão sem foto: só as iniciais do nome de exibição", () => {
    const html = renderToString(
      <ItemCard card={card({ responsavel_id: EU, responsavel_nome: "Dona Aninha" })} aoAbrir={() => undefined} />,
    );
    expect(html).toContain("DA");
    expect(html).not.toContain("<img");
  });

  it("tabela: o responsável aparece com o mesmo nome e a mesma foto", async () => {
    const c = card({ responsavel_id: EU, responsavel_nome: "Dona Aninha", responsavel_avatar_versao: 5 });
    const cliente = clienteFalso({ cards: async () => pagina([c]) });
    tela = montar();
    await tela.render(<Tabela cliente={cliente} areaId={AREA_ATEND} filtros={{}} aoAbrir={() => undefined} recarga={0} />);
    expect(tela.caixa.textContent).toContain("Dona Aninha");
    expect(srcs()).toEqual([FOTO_EU]);
  });

  it("comentários: o autor aparece com a foto da versão que veio no comentário", async () => {
    const cliente = clienteFalso({
      comentarios: async () =>
        ok([
          {
            id: "e0000000-0000-4000-8000-000000000001",
            tarefa_id: "c0000000-0000-4000-8000-000000000001",
            autor_id: EU,
            autor_nome: "Dona Aninha",
            autor_avatar_versao: 5,
            texto: "Oi",
            criado_em: "2026-12-03T13:00:00+00:00",
          },
          {
            id: "e0000000-0000-4000-8000-000000000002",
            tarefa_id: "c0000000-0000-4000-8000-000000000001",
            autor_id: ESTAGIARIA,
            autor_nome: "Estagiária Atend.",
            autor_avatar_versao: null,
            texto: "Tchau",
            criado_em: "2026-12-03T14:00:00+00:00",
          },
        ]),
    });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <ComentariosCard cliente={cliente} cardId="c0000000-0000-4000-8000-000000000001" aoMudar={() => undefined} />
      </ProvedorAvisos>,
    );
    expect(tela.caixa.textContent).toContain("Dona Aninha");
    expect(srcs()).toEqual([FOTO_EU]); // quem não tem foto fica só com as iniciais
  });

  it("detalhe: histórico (nome e foto de quem fez), responsável e lista de membros dizem o mesmo", async () => {
    const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });
    const c = card({
      responsavel_id: EU,
      responsavel_nome: "Dona Aninha",
      responsavel_avatar_versao: 5,
      historico: [
        { de: null, para: "a_fazer", quem: null, quem_nome: null, quem_avatar_versao: null, quando: "2026-11-29T10:00:00+00:00", motivo: null },
        {
          de: "a_fazer",
          para: "em_andamento",
          quem: CHEFIA,
          quem_nome: "Chefe Nova",
          quem_avatar_versao: 9,
          quando: "2026-11-29T11:00:00+00:00",
          motivo: null,
        },
      ],
    });
    const cliente = clienteFalso({
      card: async () => ok(c),
      membros: async () =>
        ok([
          { id: CHEFIA, nome: "Chefia Teste", avatar_versao: 9, papel_na_area: null, chefia: true },
          { id: EU, nome: "Dona Aninha", avatar_versao: 5, papel_na_area: "coordenador", chefia: false },
        ]),
    });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <DetalheCard cliente={cliente} cardId={c.id} areas={[ATEND]} usuarioId={ESTAGIARIA} aoFechar={() => undefined} aoMudar={() => undefined} />
      </ProvedorAvisos>,
    );
    const historico = document.querySelector("section[aria-labelledby='t-historico']");
    // O nome do evento (como a pessoa o mostra hoje) vale sobre o da lista de membros.
    expect(historico?.textContent).toContain("por Chefe Nova");
    expect(historico?.textContent).not.toContain("por Chefia Teste");
    expect(historico?.textContent).toContain("pelo sistema");
    expect([...(historico?.querySelectorAll("img") ?? [])].map((i) => i.getAttribute("src"))).toEqual([
      `/pessoas/${CHEFIA}/avatar?v=9`,
    ]);
    // O responsável, no Combobox: nome e foto da pessoa.
    const gatilho = document.getElementById("ed-responsavel");
    expect(gatilho?.textContent).toContain("Dona Aninha");
    expect(gatilho?.querySelector("img")?.getAttribute("src")).toBe(FOTO_EU);
    // A lista de membros: cada um com a própria foto, pela versão que veio na lista.
    await clicar(gatilho);
    const opcoes = [...document.querySelectorAll("[role='option']")];
    expect(opcoes.map((o) => o.querySelector("img")?.getAttribute("src") ?? null)).toEqual([
      null, // "Sem responsável"
      `/pessoas/${CHEFIA}/avatar?v=9`,
      FOTO_EU,
    ]);
    expect(document.body.innerHTML).not.toMatch(/blob:|data:/);
    // Só o painel aberto tem posição, escrita pelo CSSOM.
    expect(document.querySelectorAll("[style]:not([data-painel-seletor])")).toHaveLength(0);
  });

  it("detalhe: o responsável que saiu da lista de membros continua com o nome e a foto do próprio card", async () => {
    const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true });
    const c = card({ responsavel_id: ID, responsavel_nome: "Ex Membro", responsavel_avatar_versao: 8 });
    const cliente = clienteFalso({ card: async () => ok(c), membros: async () => ok([]) });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <DetalheCard cliente={cliente} cardId={c.id} areas={[ATEND]} usuarioId={EU} aoFechar={() => undefined} aoMudar={() => undefined} />
      </ProvedorAvisos>,
    );
    const gatilho = document.getElementById("ed-responsavel");
    expect(gatilho?.textContent).toContain("Ex Membro");
    expect(gatilho?.querySelector("img")?.getAttribute("src")).toBe(`/pessoas/${ID}/avatar?v=8`);
  });
});

// --- fotos da equipe: moderação pela chefia (ADR 0011) ------------------------------------------------------------------
const OUTRA = "00000000-0000-4000-8000-0000000000bb";
const FOTOS: FotoDaEquipe[] = [
  { id: OUTRA, nome: "Bruno Lima", avatar_versao: 3 },
  { id: ID, nome: "Ana Maria Souza", avatar_versao: 1 }, // a própria chefia: sai da lista (a foto dela se remove em "Foto")
];
const CHEFE: Usuario = { ...USUARIO, papeis: ["chefia"] };

describe("Fotos da equipe (só chefia)", () => {
  it("quem não é chefia não vê o bloco e a API de moderação nem é chamada", async () => {
    const cliente = perfilFalso({ fotosDaEquipe: async () => ok(FOTOS) });
    await abrirPerfil({ ...USUARIO, papeis: ["coordenador", "auditor"] }, cliente);
    expect(document.body.textContent).not.toContain("Fotos da equipe");
    expect(cliente.fotosDaEquipe).not.toHaveBeenCalled();
  });

  it("a chefia vê quem tem foto (sem a própria) e remove com motivo da lista fechada e confirmação", async () => {
    const cliente = perfilFalso({
      fotosDaEquipe: async () => ok(FOTOS),
      moderarFoto: async () => ok({ removida: true }),
    });
    await abrirPerfil(CHEFE, cliente);
    expect(document.body.textContent).toContain("Fotos da equipe");
    expect(document.body.textContent).toContain("Bruno Lima");
    expect(document.querySelectorAll("li img").length).toBeLessThanOrEqual(1);

    await clicar(botao(document.body, "Remover foto de Bruno Lima"));
    const confirmar = botao(document.body, "Confirmar remoção");
    expect(confirmar?.disabled).toBe(true); // sem motivo escolhido não confirma
    const seletor = document.querySelector("[data-seletor]");
    expect((await opcoesDe(seletor)).map((o) => o.valor)).toEqual([
      "",
      "conteudo_inadequado",
      "nao_e_a_pessoa",
      "pedido_da_pessoa",
      "outro",
    ]);
    await digitar(seletor, "nao_e_a_pessoa");
    expect(botao(document.body, "Confirmar remoção")?.disabled).toBe(false);
    await clicar(botao(document.body, "Confirmar remoção"));

    expect(cliente.moderarFoto).toHaveBeenCalledWith(OUTRA, "nao_e_a_pessoa");
    expect(document.body.textContent).not.toContain("Bruno Lima");
    expect(document.body.textContent).toContain("Nenhuma outra pessoa da equipe tem foto.");
  });

  it("Cancelar não remove; falha mostra a mensagem fixa e mantém a pessoa na lista", async () => {
    const cliente = perfilFalso({
      fotosDaEquipe: async () => ok(FOTOS),
      moderarFoto: async () => falha(403, "http_403"),
    });
    await abrirPerfil(CHEFE, cliente);
    await clicar(botao(document.body, "Remover foto de Bruno Lima"));
    await clicar(botao(document.body, "Cancelar"));
    expect(cliente.moderarFoto).not.toHaveBeenCalled();
    expect(document.querySelector("[data-seletor]")).toBeNull();

    await clicar(botao(document.body, "Remover foto de Bruno Lima"));
    await digitar(document.querySelector("[data-seletor]"), "outro");
    await clicar(botao(document.body, "Confirmar remoção"));
    expect(alertas().join(" ")).toContain("Você não tem permissão para esta ação.");
    expect(document.body.textContent).toContain("Bruno Lima");
  });

  it("o cliente chama as rotas certas: lista por GET e remoção por POST só com o motivo", async () => {
    const chamadas: { url: string; method: string; body: unknown }[] = [];
    const buscar = (async (url: string, init?: RequestInit) => {
      chamadas.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify(init?.method === "POST" ? { removida: true } : FOTOS), { status: 200 });
    }) as unknown as typeof fetch;
    const c = criarClientePerfil(buscar);
    const lista = await c.fotosDaEquipe();
    const r = await c.moderarFoto(OUTRA, "pedido_da_pessoa");
    expect(lista.ok && lista.dados).toHaveLength(2);
    expect(r).toEqual({ ok: true, dados: { removida: true } });
    expect(chamadas).toEqual([
      { url: "/perfil/fotos-da-equipe", method: "GET", body: undefined },
      { url: `/pessoas/${OUTRA}/avatar/moderar`, method: "POST", body: { motivo: "pedido_da_pessoa" } },
    ]);
  });
});

// --- @handle e a fusão do "Quem sou eu" (PR #43) -----------------------------------------------------------------------------
describe("regras do @handle", () => {
  it("normaliza: sem espaço nas pontas, sem @ na frente e em minúsculas", () => {
    expect(normalizarHandle("  @Ana.Souza ")).toBe("ana.souza");
  });

  it.each(["abc", "a1b", "ana.souza", "ana_souza", "ana-souza", "a".repeat(30), "9ana.9", "@Ana.Souza"])("aceita %s", (h) => {
    expect(conferirHandle(h)).toBeNull();
  });

  it.each(["", "ab", "a".repeat(31), "com espaco", "a..b", "a.-b", "a--b", "a__b", "-abc", "abc.", "ação", "x@y.z"])(
    "recusa %j com o código fixo da API",
    (h) => {
      expect(conferirHandle(h)).toBe("handle_invalido");
    },
  );

  it("as mensagens do handle são em português e não repetem o que foi digitado", () => {
    for (const c of ["handle_invalido", "handle_reservado", "handle_indisponivel", "handle_limite_de_trocas"]) {
      const m = mensagemDoPerfil({ status: 409, codigo: c });
      expect(m).toMatch(/@handle|caracteres/);
      expect(m).not.toBe(mensagemDoPerfil({ status: 500, codigo: "outro" }));
    }
  });
});

describe("Perfil: aba Conta com @handle, áreas e papéis", () => {
  const campoHandle = () => document.querySelector<HTMLInputElement>("input[autocapitalize='none']");
  const salvarHandle = () => botao(document.body, "Salvar @handle");

  it("mostra o @handle atual, as áreas e os papéis com nome de tela, e não há mais 'Quem sou eu'", async () => {
    await abrirPerfil({ ...USUARIO, areas: ["atendimento", "articulacao"], papeis: ["chefia"] }, perfilFalso());
    const texto = document.querySelector("dialog")?.textContent ?? "";
    expect(campoHandle()?.value).toBe("ana.souza");
    expect(texto).toContain("Áreas e papéis");
    expect(texto).toContain("Mobilização");
    expect(texto).toContain("Articulação Política");
    expect(texto).toContain("Chefia");
    expect(texto).toContain("3 vezes a cada 30 dias");
    expect(texto).not.toContain("Quem sou eu");
  });

  it("sem área nem papel, diz Nenhuma e Nenhum", async () => {
    await abrirPerfil({ ...USUARIO, areas: [], papeis: [] }, perfilFalso());
    const texto = document.querySelector("dialog")?.textContent ?? "";
    expect(texto).toContain("Nenhuma");
    expect(texto).toContain("Nenhum");
  });

  it("Salvar @handle fica desligado até mudar; formato inválido mostra o erro no campo e não chama o servidor", async () => {
    const cliente = perfilFalso();
    await abrirPerfil(USUARIO, cliente);
    expect(salvarHandle()?.disabled).toBe(true);
    await digitar(campoHandle(), "a..b");
    expect(salvarHandle()?.disabled).toBe(true);
    expect(campoHandle()?.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(campoHandle()?.getAttribute("aria-describedby")?.split(" ").at(-1) ?? "")?.textContent).toContain(
      "3 a 30 caracteres",
    );
    expect(cliente.alterarHandle).not.toHaveBeenCalled();
  });

  it("salvar manda o handle normalizado, avisa e atualiza a tela", async () => {
    const cliente = perfilFalso({ alterarHandle: async (_h: string) => ok<Perfil>({ ...PERFIL, handle: "ana.nova" }) });
    const { aoMudar } = await abrirPerfil(USUARIO, cliente);
    await digitar(campoHandle(), "  @Ana.Nova ");
    expect(salvarHandle()?.disabled).toBe(false);
    await clicar(salvarHandle());
    await esperar();
    expect(cliente.alterarHandle).toHaveBeenCalledWith("ana.nova");
    expect(aoMudar).toHaveBeenCalledWith(expect.objectContaining({ handle: "ana.nova" }));
    expect(avisos()).toContain("@handle salvo");
    expect(campoHandle()?.value).toBe("ana.nova");
  });

  it.each([
    [409, "handle_indisponivel", "não está disponível"],
    [422, "handle_reservado", "reservado"],
    [429, "handle_limite_de_trocas", "3 vezes nos últimos 30 dias"],
  ])("erro %i %s do servidor vira mensagem clara, sem apagar o que foi digitado", async (status, codigo, trecho) => {
    const cliente = perfilFalso({ alterarHandle: async (_h: string) => falha(status, codigo) });
    await abrirPerfil(USUARIO, cliente);
    await digitar(campoHandle(), "outro.handle");
    await clicar(salvarHandle());
    await esperar();
    expect(alertas().some((a) => a.includes(trecho))).toBe(true);
    expect(campoHandle()?.value).toBe("outro.handle");
  });

  it("a aba Conta marca alteração não salva quando o handle muda", async () => {
    await abrirPerfil(USUARIO, perfilFalso());
    await digitar(campoHandle(), "ana.outra");
    const aba = [...document.querySelectorAll("[role='tab']")].find((t) => t.textContent?.includes("Conta"));
    expect(aba?.textContent).toContain("alterações não salvas");
  });
});

describe("Perfil: 'Ser chamado como:'", () => {
  const campo = () => document.querySelector<HTMLInputElement>("input[placeholder='Ex.: Mari']");
  const salvar = () => botao(document.body, "Salvar como chamar");

  it("fica desligado até mudar, recusa formato inválido sem chamar o servidor e salva o apelido", async () => {
    const cliente = perfilFalso({
      alterarChamadoComo: async (c: string | null): Promise<Resultado<Perfil>> =>
        ok({ nome: "Ana Maria Souza", nome_institucional: "Ana Maria Souza", nome_exibicao: null, handle: "ana.souza", chamado_como: c, avatar_versao: null }),
    });
    const { aoMudar } = await abrirPerfil(USUARIO, cliente);
    expect(document.querySelector("dialog")?.textContent).toContain("Ser chamado como:");
    expect(salvar()?.disabled).toBe(true);
    await digitar(campo(), "Mari2");
    expect(salvar()?.disabled).toBe(true);
    expect(campo()?.getAttribute("aria-invalid")).toBe("true");
    await digitar(campo(), "  Mari ");
    expect(salvar()?.disabled).toBe(false);
    await clicar(salvar());
    expect((cliente as unknown as Record<string, ReturnType<typeof vi.fn>>).alterarChamadoComo).toHaveBeenCalledWith("Mari");
    expect(aoMudar).toHaveBeenCalledWith(expect.objectContaining({ chamado_como: "Mari" }));
  });

  it("traz o apelido salvo e mostra a mensagem do servidor quando ele é reservado", async () => {
    const cliente = perfilFalso({
      alterarChamadoComo: async (): Promise<Resultado<Perfil>> => falha(422, "chamado_como_reservado"),
    });
    await abrirPerfil({ ...USUARIO, chamado_como: "Ana" }, cliente);
    expect(campo()?.value).toBe("Ana");
    await digitar(campo(), "Chefia");
    await clicar(salvar());
    expect(document.querySelector("dialog")?.textContent).toContain("Esse nome é reservado");
  });
});
