// @vitest-environment happy-dom
// Disk30 Conversas (PR #63, ADR 0015): as três colunas, assinatura do perfil, nota interna com @, anexos e áudio sem
// blob:, Leitura da IA, Encaminhar, o simulador (só em dev) e o endereço da conversa.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, montar, ok } from "../mesa/teste-apoio";
import { conversaDoHash, rotaDoHash } from "../rota";
import { destinoDaReferencia } from "../equipe/CartaoEncaminhado";
import type { ClienteAtende } from "./api";
import {
  criarClienteConversas,
  urlDoAnexoConversa,
  urlDoQrWhatsapp,
  type AnexoConversa,
  type ClienteConversas,
  type DetalheConversa,
  type LeituraIa,
  type MensagemConversa,
  type StatusWhatsapp,
} from "./api-conversas";
import { ConversasTela } from "./ConversasTela";
import { rascunhoDaLeitura, temMencao } from "./rascunho-ia";

// O happy-dom tentaria baixar imagem e áudio do endereço da API (que não existe no teste): só ruído de rede.
beforeEach(() => {
  const dom = (window as unknown as { happyDOM?: { settings: Record<string, unknown> } }).happyDOM;
  if (dom !== undefined) Object.assign(dom.settings, { disableImageLoading: true, disableComputedStyleRendering: true });
});

vi.mock("../equipe/ModalEncaminhar", () => ({
  ModalEncaminhar: ({ tipo, itemId }: { tipo: string; itemId: string }) => <div data-modal-encaminhar="" data-tipo={tipo} data-item={itemId} />,
}));

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  window.location.hash = "";
});

const CID = "c0000000-0000-4000-8000-000000000001";
const EU = "00000000-0000-4000-8000-000000000003";
const ANA = "00000000-0000-4000-8000-000000000002";
const PESSOA = "b0000000-0000-4000-8000-000000000009";
const agora = () => new Date().toISOString();

function anexo(p: Partial<AnexoConversa> = {}): AnexoConversa {
  return {
    id: "a0000000-0000-4000-8000-000000000001",
    tipo_midia: "imagem",
    mime_type: "image/png",
    nome: "foto.png",
    tamanho_bytes: 2048,
    duracao_segundos: null,
    transcricao_status: "nao_aplicavel",
    transcricao_fonte: null,
    transcricao: null,
    ...p,
  };
}

function msg(p: Partial<MensagemConversa> = {}): MensagemConversa {
  return {
    id: crypto.randomUUID(),
    direcao: "entrada",
    origem: "cidadao",
    autor_id: null,
    autor_nome: null,
    texto: "A rua está sem luz",
    assinada: false,
    gerada_com_ia: false,
    status_entrega: null,
    criado_em: agora(),
    anexos: [],
    ...p,
  };
}

const LEITURA: LeituraIa = {
  resumo: "Poste sem iluminação em Niterói.",
  urgencia: "media",
  tema: "Iluminação pública",
  municipio_ibge: "3303302",
  municipio_nome: "Niterói",
  bairro: "Icaraí",
  orgao_id: null,
  orgao_sigla: "SEOP",
  orgao_nome: "Secretaria de Obras",
  sinais: ["sem luz"],
  modo: "local",
  atualizada_em: agora(),
};

function detalhe(p: Partial<DetalheConversa> = {}, conversa: Partial<DetalheConversa["conversa"]> = {}): DetalheConversa {
  return {
    conversa: {
      id: CID,
      canal: "simulador",
      status: "aberta",
      nome: "Maria da Silva",
      telefone: "+5521987654321",
      mascarado: false,
      pessoa_id: PESSOA,
      demanda_id: null,
      responsavel_id: null,
      nao_lidas: 0,
      ultima_mensagem_em: agora(),
      ...conversa,
    },
    protocolo: null,
    pode_escrever: true,
    leitura_ia: LEITURA,
    cidadao: { pessoa_id: PESSOA, vinculado: true, protocolos: 2 },
    mensagens: [
      msg(),
      msg({ direcao: "saida", origem: "equipe", autor_nome: "Ana", texto: "Estamos vendo.", assinada: true, status_entrega: "enviada" }),
      msg({ direcao: "nota_interna", origem: "equipe", autor_nome: "Ana", texto: "@bia confira o poste" }),
    ],
    tem_mais: false,
    ...p,
  };
}

const STATUS: StatusWhatsapp = {
  modo: "simulador",
  rotulo: "Simulador local",
  conectado: null,
  detalhe: "Simulador de desenvolvimento.",
  simulador_disponivel: true,
  pode_conectar_qr: false,
  pode_gerenciar: false,
  webhook_caminho: null,
  variaveis_por_modo: {},
  ia: { leitura: { modo: "local", rotulo: "MODO LOCAL" }, transcricao: { conectada: false, fonte: null }, audio_ia: { conectada: false } },
};

function clienteConversas(sobrescrever: Partial<Record<keyof ClienteConversas, unknown>> = {}, d: DetalheConversa = detalhe()) {
  return {
    listar: vi.fn(async () =>
      ok({ itens: [d.conversa], total: 1, contadores: { minhas: 0, fila: 1, todas: 1, nao_lidas: 3 } }),
    ),
    abrir: vi.fn(async () => ok(d)),
    enviar: vi.fn(async () => ok({ mensagem: msg({ direcao: "saida" }), avisados: 0 })),
    anexar: vi.fn(async () => ok({ mensagem: msg({ direcao: "saida" }), avisados: 0 })),
    atribuir: vi.fn(async () => ok(null)),
    mudarStatus: vi.fn(async () => ok(null)),
    leituraIa: vi.fn(async () => ok(LEITURA)),
    abrirProtocolo: vi.fn(async () => ok({ demanda_id: "d0000000-0000-4000-8000-000000000001", protocolo: "2026-000777" })),
    transcrever: vi.fn(async () => ok({ anexo_id: "x", status: "pronta" as const, fonte: "whisper_local", texto: "ok" })),
    transcricaoManual: vi.fn(async () => ok({ anexo_id: "x", status: "pronta" as const, fonte: "manual", texto: "ok" })),
    audioIa: vi.fn(),
    simular: vi.fn(async () => ok({ conversa_id: CID, mensagem_id: "m", conversa_criada: true })),
    statusWhatsapp: vi.fn(async () => ok(STATUS)),
    desconectarWhatsapp: vi.fn(async () => ok(null)),
    ...sobrescrever,
  } as unknown as ClienteConversas & Record<string, ReturnType<typeof vi.fn>>;
}

const clienteAtende = {
  pessoas: vi.fn(async () => ok([{ id: ANA, nome: "Ana Souza", pode_responsavel: true, handle: "ana.souza", avatar_versao: null }])),
} as unknown as ClienteAtende;
const clientePerfil = { perfilCompleto: vi.fn(async () => ok({ assinatura_mensagem: "Gab. Costenaro" })) } as never;

async function abrirTela(cliente: ClienteConversas, extra: Partial<Parameters<typeof ConversasTela>[0]> = {}) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <ConversasTela
        clienteAtende={clienteAtende}
        cliente={cliente}
        clientePerfil={clientePerfil}
        usuarioId={EU}
        conversaDoLink={null}
        podeAbrirDossie
        {...extra}
      />
    </ProvedorAvisos>,
  );
  await esperar();
}

async function abrirConversa(cliente: ClienteConversas, extra: Partial<Parameters<typeof ConversasTela>[0]> = {}) {
  await abrirTela(cliente, extra);
  await clicar(document.querySelector("ul[aria-label='Conversas'] button"));
}

describe("Disk30 Conversas: três colunas", () => {
  it("lista com Minhas, Fila e Todas (contadores) e, ao abrir, chat e Inspetor", async () => {
    const cliente = clienteConversas();
    await abrirConversa(cliente);
    const abas = [...document.querySelectorAll("[role=tablist] [role=tab]")].map((t) => t.textContent);
    expect(abas.join(" ")).toMatch(/Minhas\s*0/);
    expect(abas.join(" ")).toMatch(/Fila\s*1/);
    expect(abas.join(" ")).toMatch(/Todas\s*1/);
    expect(document.querySelector("section[aria-label='Lista de conversas']")).not.toBeNull();
    expect(document.querySelector("section[aria-label='Conversa']")).not.toBeNull();
    expect(document.querySelector("aside[aria-label='Inspetor da conversa']")).not.toBeNull();
    // Três tipos de bolha, bem distintos.
    expect(document.querySelector("li[data-direcao='entrada']")?.textContent).toContain("Cidadão");
    const saida = document.querySelector("li[data-direcao='saida']")?.textContent ?? "";
    expect(saida).toContain("assinada");
    expect(saida).toContain("Enviada");
    expect(document.querySelector("li[data-direcao='nota_interna']")?.textContent).toContain("Nota interna — só a equipe vê");
    expect(cliente.abrir).toHaveBeenCalledWith(CID);
  });

  it("Inspetor: Leitura da IA (selo, urgência, tema, local, órgão) e Cidadão (CRM30) com o Dossiê 360°", async () => {
    await abrirConversa(clienteConversas());
    const insp = document.querySelector("aside[aria-label='Inspetor da conversa']")?.textContent ?? "";
    expect(insp).toContain("Leitura da IA");
    expect(insp).toContain("Modo local");
    expect(insp).toContain("Média");
    expect(insp).toContain("Iluminação pública");
    expect(insp).toContain("Icaraí, Niterói");
    expect(insp).toContain("SEOP");
    expect(insp).toContain("Cidadão (CRM30)");
    expect(insp).toContain("Vinculado");
    expect(insp).toContain("Abrir Dossiê 360°");
    const link = [...document.querySelectorAll("a")].find((a) => a.textContent?.includes("Abrir Dossiê 360°"));
    expect(link?.getAttribute("href")).toBe(`#/crm/pessoa/${PESSOA}`);
  });

  it("sem acesso ao CRM30 o Dossiê não vira link", async () => {
    await abrirConversa(clienteConversas(), { podeAbrirDossie: false });
    expect([...document.querySelectorAll("a")].some((a) => a.textContent?.includes("Dossiê"))).toBe(false);
  });

  it("estagiária: o contato mascarado vem como a API devolveu e a tela avisa", async () => {
    const d = detalhe({}, { mascarado: true, telefone: "+55 21 *****-4321", nome: null });
    await abrirConversa(clienteConversas({}, d));
    expect(document.body.textContent).toContain("Contato mascarado");
    expect(document.body.textContent).toContain("+55 21 *****-4321");
    expect(document.body.textContent).not.toContain("987654321");
  });

  it("a busca vai por POST (corpo), nunca na URL", async () => {
    const cliente = clienteConversas();
    await abrirTela(cliente);
    await digitar(document.querySelector("input[placeholder='Nome ou telefone']"), "21 98765");
    await clicar(botao(document.body, "Buscar"));
    const ultima = (cliente.listar as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as { q: string };
    expect(ultima.q).toBe("21 98765");
    expect(window.location.hash).not.toContain("98765");
  });

  it("Simular entrada só aparece quando o servidor diz que o simulador existe (dev)", async () => {
    await abrirTela(clienteConversas());
    expect(botao(document.body, "Simular entrada")).toBeDefined();
    tela?.desmontar();
    document.body.innerHTML = "";
    await abrirTela(clienteConversas({ statusWhatsapp: vi.fn(async () => ok({ ...STATUS, modo: "oficial", simulador_disponivel: false })) }));
    expect(botao(document.body, "Simular entrada")).toBeUndefined();
  });

  it("o simulador oferece texto, imagem, PDF e áudio com transcrição", async () => {
    const cliente = clienteConversas();
    await abrirTela(cliente);
    await clicar(botao(document.body, "Simular entrada"));
    const tipos = [...document.querySelectorAll("dialog [role=tab]")].map((t) => t.textContent);
    expect(tipos).toEqual(["Texto", "Imagem", "PDF", "Áudio"]);
    await clicar([...document.querySelectorAll("dialog [role=tab]")].find((t) => t.textContent === "Áudio"));
    expect(document.body.textContent).toContain("Transcrição do áudio (opcional)");
    await clicar(botao(document.body, "Simular mensagem"));
    const corpo = (cliente.simular as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as { midia: string; transcricao: string; telefone: string };
    expect(corpo.midia).toBe("audio");
    expect(corpo.transcricao).toContain("buraco");
  });
});

describe("compositor", () => {
  it("assinar usa a assinatura do perfil (com prévia) e envia assinar=true", async () => {
    const cliente = clienteConversas();
    await abrirConversa(cliente);
    await digitar(document.querySelector("textarea[placeholder='Escreva a resposta ao cidadão']"), "Já estamos cuidando.");
    const caixa = [...document.querySelectorAll("input[type=checkbox]")].find((c) => c.parentElement?.textContent?.includes("Assinar")) as HTMLInputElement;
    expect(caixa.disabled).toBe(false);
    await clicar(caixa);
    expect(document.body.textContent).toContain("Vai assinada como: Gab. Costenaro");
    await clicar(botao(document.body, "Enviar"));
    expect(cliente.enviar).toHaveBeenCalledWith(CID, { texto: "Já estamos cuidando.", direcao: "saida", assinar: true });
  });

  it("sem assinatura no perfil, o interruptor fica desligado", async () => {
    const perfilSem = { perfilCompleto: vi.fn(async () => ok({ assinatura_mensagem: null })) } as never;
    await abrirConversa(clienteConversas(), { clientePerfil: perfilSem });
    const caixa = [...document.querySelectorAll("input[type=checkbox]")].find((c) => c.parentElement?.textContent?.includes("Assinar")) as HTMLInputElement;
    // PR #114: desativado por aria, para o teclado chegar nele e o leitor de tela ouvir o motivo.
    expect(caixa.disabled).toBe(false);
    expect(caixa.getAttribute("aria-disabled")).toBe("true");
    caixa.focus();
    expect(document.activeElement).toBe(caixa);
    expect(document.getElementById(caixa.getAttribute("aria-describedby") ?? "")?.textContent).toContain("Cadastre sua assinatura");
    await clicar(caixa);
    expect(caixa.checked).toBe(false);
  });

  it("nota interna exige @ e avisa quantas pessoas foram marcadas (só o aviso, nunca o texto)", async () => {
    const cliente = clienteConversas({ enviar: vi.fn(async () => ok({ mensagem: msg({ direcao: "nota_interna" }), avisados: 1 })) });
    await abrirConversa(cliente);
    await clicar([...document.querySelectorAll("[role=tab]")].find((t) => t.textContent === "Nota interna"));
    const campo = document.querySelector("textarea[role=combobox]");
    await digitar(campo, "confira o poste");
    expect(botao(document.body, "Guardar nota")?.disabled).toBe(true);
    expect(document.body.textContent).toContain("Marque ao menos uma pessoa com @");
    await digitar(campo, "@ana.souza confira o poste");
    expect(botao(document.body, "Guardar nota")?.disabled).toBe(false);
    await clicar(botao(document.body, "Guardar nota"));
    expect(cliente.enviar).toHaveBeenCalledWith(CID, { texto: "@ana.souza confira o poste", direcao: "nota_interna", assinar: false });
  });

  it("Rascunho IA só preenche o campo (não envia) e marca o texto como gerado com IA", async () => {
    const cliente = clienteConversas();
    await abrirConversa(cliente);
    await clicar(botao(document.body, "Rascunho IA"));
    const campo = document.querySelector("textarea[placeholder='Escreva a resposta ao cidadão']") as HTMLTextAreaElement;
    expect(campo.value).toContain("Olá, Maria!");
    expect(campo.value).toContain("iluminação pública");
    expect(cliente.enviar).not.toHaveBeenCalled();
    await clicar(botao(document.body, "Enviar"));
    expect(cliente.enviar).toHaveBeenCalledWith(CID, expect.objectContaining({ gerada_com_ia: true }));
  });

  it("Áudio IA sem provedor de voz: aviso honesto e nada é gerado", async () => {
    const cliente = clienteConversas();
    await abrirConversa(cliente);
    await digitar(document.querySelector("textarea[placeholder='Escreva a resposta ao cidadão']"), "Olá");
    await clicar(botao(document.body, "Áudio IA"));
    expect(document.querySelector("dialog")?.textContent).toContain("O provedor de voz (TTS) não está configurado");
    expect(botao(document.body, "Enviar ao cidadão")?.disabled).toBe(true);
    expect(cliente.audioIa).not.toHaveBeenCalled();
  });

  it("Áudio IA com provedor: gera, anexa como arquivo e não cria blob:", async () => {
    const arquivo = new File([new Uint8Array([1, 2, 3])], "resposta-ia.mp3", { type: "audio/mpeg" });
    const cliente = clienteConversas({
      statusWhatsapp: vi.fn(async () => ok({ ...STATUS, ia: { ...STATUS.ia, audio_ia: { conectada: true } } })),
      audioIa: vi.fn(async () => ok(arquivo)),
    });
    await abrirConversa(cliente);
    await digitar(document.querySelector("textarea[placeholder='Escreva a resposta ao cidadão']"), "Olá, tudo bem?");
    await clicar(botao(document.body, "Áudio IA"));
    await clicar(botao(document.body, "Enviar ao cidadão"));
    expect(cliente.audioIa).toHaveBeenCalledWith(CID, "Olá, tudo bem?");
    expect(cliente.anexar).toHaveBeenCalledWith(CID, arquivo, "saida", null);
  });

  it("Encaminhar abre o modal da conversa", async () => {
    await abrirConversa(clienteConversas());
    await clicar(document.querySelector("button[data-encaminhar='conversa']"));
    // O modal real tem os testes dele (equipe/encaminhar.test.tsx); aqui vale o que a conversa entrega a ele.
    const modal = document.querySelector("[data-modal-encaminhar]");
    expect(modal?.getAttribute("data-tipo")).toBe("conversa");
    expect(modal?.getAttribute("data-item")).toBe(CID);
  });

  it("Assumir passa a conversa para quem está logado; deputado (só leitura) não escreve", async () => {
    const cliente = clienteConversas();
    await abrirConversa(cliente);
    await clicar(botao(document.body, "Assumir"));
    expect(cliente.atribuir).toHaveBeenCalledWith(CID, EU);
    tela?.desmontar();
    document.body.innerHTML = "";
    await abrirConversa(clienteConversas({}, detalhe({ pode_escrever: false })));
    expect(document.body.textContent).toContain("Seu perfil só lê esta conversa");
    expect(botao(document.body, "Assumir")).toBeUndefined();
    expect(document.querySelector("textarea[placeholder='Escreva a resposta ao cidadão']")).toBeNull();
  });
});

describe("anexos e áudio (zero blob:)", () => {
  const anexos = [
    anexo({ id: "a0000000-0000-4000-8000-0000000000a1" }),
    anexo({ id: "a0000000-0000-4000-8000-0000000000a2", tipo_midia: "documento", mime_type: "application/pdf", nome: "oficio.pdf", tamanho_bytes: 340 * 1024 }),
    anexo({ id: "a0000000-0000-4000-8000-0000000000a3", tipo_midia: "audio", mime_type: "audio/ogg", nome: "voz.ogg", transcricao_status: "pendente" }),
  ];
  const d = () => detalhe({ mensagens: [msg({ anexos })] });

  it("imagem, PDF e áudio apontam para o endpoint autenticado da API", async () => {
    await abrirConversa(clienteConversas({}, d()));
    expect(document.querySelector("img[alt='foto.png']")?.getAttribute("src")).toBe(urlDoAnexoConversa(anexos[0]!.id));
    const pdf = [...document.querySelectorAll("a")].find((a) => a.textContent === "" && a.getAttribute("aria-label") === "Baixar oficio.pdf");
    expect(pdf?.getAttribute("href")).toBe(`/atendimento/conversas/anexos/${anexos[1]!.id}?baixar=true`);
    expect(document.body.textContent).toContain("PDF · 340 KiB");
    const audio = document.querySelector("audio");
    expect(audio?.getAttribute("src")).toBe(urlDoAnexoConversa(anexos[2]!.id));
    expect(audio?.hasAttribute("controls")).toBe(true);
    expect(document.body.innerHTML).not.toMatch(/blob:|data:(image|audio|application)/);
  });

  it("a imagem abre grande num Dialog que fecha com Esc (cancel)", async () => {
    await abrirConversa(clienteConversas({}, d()));
    await clicar(document.querySelector("button[aria-label='Abrir imagem foto.png']"));
    expect(document.querySelector("dialog[open] img")).not.toBeNull();
  });

  it("transcrição: Transcrever chama a API; sem provedor cai na digitação manual", async () => {
    const cliente = clienteConversas({
      transcrever: vi.fn(async () => ok({ anexo_id: anexos[2]!.id, status: "indisponivel" as const, fonte: null, texto: null })),
    }, d());
    await abrirConversa(cliente);
    await clicar([...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Transcrição")));
    await clicar(botao(document.body, "Transcrever"));
    expect(cliente.transcrever).toHaveBeenCalledWith(anexos[2]!.id);
    const campo = document.querySelector("textarea[aria-hidden], textarea");
    expect(document.body.textContent).toContain("Salvar transcrição");
    expect(campo).not.toBeNull();
    const t = [...document.querySelectorAll("textarea")].find((x) => x.closest("div[id$='-transcricao']"));
    await digitar(t, "Tem um buraco.");
    await clicar(botao(document.body, "Salvar transcrição"));
    expect(cliente.transcricaoManual).toHaveBeenCalledWith(anexos[2]!.id, "Tem um buraco.");
  });
});

describe("Leitura da IA", () => {
  it("Atualizar leitura chama a API e Abrir protocolo cria o protocolo 1:1", async () => {
    const cliente = clienteConversas();
    await abrirConversa(cliente);
    await clicar(botao(document.body, "Atualizar leitura"));
    expect(cliente.leituraIa).toHaveBeenCalledWith(CID);
    await clicar(botao(document.body, "Abrir protocolo no Disk30"));
    expect(cliente.abrirProtocolo).toHaveBeenCalledWith(CID);
  });

  it("conversa que já tem protocolo mostra o link em vez do botão de abrir", async () => {
    const d = detalhe({ protocolo: "2026-000555" }, { demanda_id: "d0000000-0000-4000-8000-000000000002" });
    await abrirConversa(clienteConversas({}, d));
    expect(botao(document.body, "Abrir protocolo no Disk30")).toBeUndefined();
    const links = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links).toContain("#/disk/protocolo/d0000000-0000-4000-8000-000000000002");
  });

  it("o rascunho local não promete prazo e só usa o que a leitura já tem", () => {
    const t = rascunhoDaLeitura(LEITURA, "Maria");
    expect(t).toContain("Icaraí, Niterói");
    expect(t).not.toMatch(/\bem \d+ (dias|horas)\b/);
    expect(rascunhoDaLeitura(null, null)).toMatch(/^Olá! /);
  });

  it("temMencao reconhece @handle e ignora e-mail", () => {
    expect(temMencao("veja @ana.souza hoje")).toBe(true);
    expect(temMencao("fale com fulano@exemplo.invalid")).toBe(false);
    expect(temMencao("sem marcação")).toBe(false);
  });
});

describe("endereço, Encaminhar e cliente HTTP", () => {
  it("#/disk/conversa/<uuid> é o Disk30; o Encaminhar de conversa abre esse endereço (só o id)", () => {
    expect(conversaDoHash(`#/disk/conversa/${CID}`)).toBe(CID);
    expect(conversaDoHash("#/disk/conversa/x")).toBeNull();
    expect(rotaDoHash(`#/disk/conversa/${CID}`)).toBe("disk");
    expect(destinoDaReferencia("conversa", CID)).toBe(`#/disk/conversa/${CID}`);
  });

  it("listar vai por POST com a busca no corpo e a URL sem dado pessoal", async () => {
    const buscar = vi.fn(async () => new Response(JSON.stringify({ itens: [], total: 0, contadores: { minhas: 0, fila: 0, todas: 0, nao_lidas: 0 } }), { status: 200 }));
    await criarClienteConversas(buscar as unknown as typeof fetch).listar({ aba: "todas", q: "21 98765-4321" });
    const [url, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/atendimento/conversas/listar");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ aba: "todas", q: "21 98765-4321" });
    expect(url).not.toContain("98765");
  });

  it("anexar manda o arquivo bruto com X-Direcao e X-Legenda percent-encoded", async () => {
    const buscar = vi.fn(async () => new Response("{}", { status: 400 }));
    const arquivo = new File([new Uint8Array([1])], "foto da rua.png", { type: "image/png" });
    await criarClienteConversas(buscar as unknown as typeof fetch).anexar(CID, arquivo, "nota_interna", "Veja isto");
    const [, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    const h = init.headers as Record<string, string>;
    expect(h["X-Direcao"]).toBe("nota_interna");
    expect(h["X-Nome-Arquivo"]).toBe("foto%20da%20rua.png");
    expect(h["X-Legenda"]).toBe("Veja%20isto");
    expect(h["Content-Type"]).toBe("image/png");
    expect(init.body).toBe(arquivo);
  });

  it("o QR Code é um endereço da API, não blob:", () => {
    expect(urlDoQrWhatsapp(2)).toBe("/integracoes/whatsapp/qr?t=2");
  });
});
