// @vitest-environment happy-dom
// Mesclagem de cadastros duplicados no Dossiê 360°: quem vê a ação, a busca, a comparação lado a lado, a escolha campo a
// campo, a confirmação e as recusas do servidor.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, digitar, falha, montar, ok } from "../mesa/teste-apoio";
import { criarClienteCrm, mensagemErroCrm, type ClienteCrm, type Dossie, type LadoDaMesclagem, type PessoaDossie, type PreviaMesclagem } from "./api";
import { DossieCidadao } from "./DossieCidadao";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const ID_MARIA = "10000000-0000-4000-8000-000000000001";
const ID_OUTRA = "10000000-0000-4000-8000-000000000002";

const pessoa = (p: Partial<PessoaDossie> = {}): PessoaDossie => ({
  id: ID_MARIA,
  nome: "Maria da Silva",
  contato: { telefone: "+5521987654321", email: null, mascarado: false },
  categoria: "cidadao",
  situacao: "ativo",
  municipio_ibge: "3304557",
  bairro: "Tijuca",
  origem_principal: "presencial",
  etiquetas: [{ id: "e1", nome: "Saúde" }],
  total_protocolos: 3,
  ultima_interacao: "2026-12-08T12:00:00Z",
  // 02h em UTC ainda é o dia anterior no Rio: a data não pode depender do fuso da máquina.
  criado_em: "2026-10-01T02:00:00Z",
  endereco: null,
  observacao: "Presidente da associação",
  ...p,
});

const OUTRA = pessoa({
  id: ID_OUTRA,
  contato: { telefone: "+5521911112222", email: "maria@exemplo.invalid", mascarado: false },
  categoria: "lideranca",
  bairro: "Tijuca",
  etiquetas: [{ id: "e2", nome: "Zona Norte" }],
  total_protocolos: 2,
  criado_em: "2026-11-15T12:00:00Z",
  observacao: "Ligar depois das 18h",
});

const lado = (p: PessoaDossie, versao: string, extra: Partial<LadoDaMesclagem> = {}): LadoDaMesclagem => ({
  pessoa: p,
  versao,
  conversas: 0,
  grupos: [],
  ...extra,
});

const PREVIA: PreviaMesclagem = {
  principal: lado(pessoa(), "2026-12-01T10:00:00.000001Z"),
  absorvido: lado(OUTRA, "2026-12-02T10:00:00.000002Z", { conversas: 1 }),
  etiquetas: ["Saúde", "Zona Norte"],
  protocolos: 5,
};

const SUGESTAO = {
  id: ID_OUTRA,
  nome: "Maria da Silva",
  contato: OUTRA.contato,
  municipio_ibge: "3304557",
  bairro: "Tijuca",
  total_protocolos: 2,
};

const DOSSIE: Dossie = { pessoa: pessoa(), protocolos: [], cards: [], pode_escrever: true, pode_mesclar: true, homonimos: [] };

type Falso = ClienteCrm & { [K in keyof ClienteCrm]: ReturnType<typeof vi.fn> };
function cliente(p: Partial<{ [K in keyof ClienteCrm]: ReturnType<typeof vi.fn> }> = {}): Falso {
  return {
    dossie: vi.fn(async () => ok(DOSSIE)),
    etiquetas: vi.fn(async () => ok({ itens: [] })),
    sugerir: vi.fn(async () => ok({ itens: [{ ...SUGESTAO, id: ID_MARIA }, SUGESTAO] })),
    previaMesclagem: vi.fn(async () => ok(PREVIA)),
    mesclar: vi.fn(async () => ok({ pessoa_id: ID_MARIA, protocolos: 2, conversas: 1, grupos: 0, etiquetas: 2 })),
    ...p,
  } as never;
}

async function abrir(c: Falso, aoAtualizar = vi.fn()) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <DossieCidadao cliente={c} pessoaId={ID_MARIA} aoFechar={vi.fn()} aoNovoProtocolo={vi.fn()} aoAtualizar={aoAtualizar} />
    </ProvedorAvisos>,
  );
}

const botao = (texto: string, raiz: ParentNode = document.body) =>
  [...raiz.querySelectorAll("button")].find((b) => b.textContent?.trim() === texto || b.getAttribute("aria-label") === texto);
const dialogoMesclar = () =>
  [...document.querySelectorAll("dialog")].find((d) => d.querySelector("h2")?.textContent === "Mesclar cadastros");
const texto = () => dialogoMesclar()?.textContent ?? "";
const coluna = (qual: "permanece" | "absorvido") => dialogoMesclar()!.querySelector(`[data-lado='${qual}']`)!.textContent ?? "";
const radio = (campo: string, valor: string) =>
  dialogoMesclar()!.querySelector<HTMLInputElement>(`fieldset[data-campo='${campo}'] input[value='${valor}']`);
const guardar = (campo: "telefone" | "email") => dialogoMesclar()!.querySelector<HTMLInputElement>(`input[data-guardar='${campo}']`);

/** Abre a comparação pelo caminho da busca. */
async function comparar(c: Falso, aoAtualizar = vi.fn()) {
  await abrir(c, aoAtualizar);
  await clicar(botao("Mesclar com outro cadastro"));
  await digitar(dialogoMesclar()!.querySelector("input[type='search']"), "Maria");
  await clicar(botao("Buscar", dialogoMesclar()));
  await clicar(botao("Comparar", dialogoMesclar()));
}

async function confirmar() {
  await clicar(botao("Mesclar cadastros", dialogoMesclar()));
  await clicar(botao("Confirmar mesclagem", dialogoMesclar()));
}

describe("quem vê a mesclagem", () => {
  it.each([
    ["sem o campo na resposta", { pode_mesclar: undefined }],
    ["sem permissão (estagiário, deputado)", { pode_mesclar: false }],
  ])("%s: nem botão nem aviso", async (_nome, extra) => {
    const d = { ...DOSSIE, ...extra, homonimos: [SUGESTAO] } as Dossie;
    await abrir(cliente({ dossie: vi.fn(async () => ok(d)) }));
    expect(botao("Mesclar com outro cadastro")).toBeUndefined();
    expect(botao("Comparar e mesclar")).toBeUndefined();
    expect(document.body.textContent).not.toContain("mesmo nome");
  });

  it("contato ilegível: a ação não é oferecida", async () => {
    const d: Dossie = { ...DOSSIE, pessoa: pessoa({ cifra_invalida: true, nome: null }), homonimos: [SUGESTAO] };
    await abrir(cliente({ dossie: vi.fn(async () => ok(d)) }));
    expect(botao("Mesclar com outro cadastro")).toBeUndefined();
    expect(botao("Comparar e mesclar")).toBeUndefined();
  });

  it("com permissão e sem homônimo: botão, sem aviso", async () => {
    await abrir(cliente());
    expect(botao("Mesclar com outro cadastro")).toBeDefined();
    expect(botao("Comparar e mesclar")).toBeUndefined();
  });

  it("homônimo: o dossiê avisa e leva direto à comparação", async () => {
    const c = cliente({ dossie: vi.fn(async () => ok({ ...DOSSIE, homonimos: [SUGESTAO] })) });
    await abrir(c);
    expect(document.body.textContent).toContain("Há outro cadastro com o mesmo nome");
    await clicar(botao("Comparar e mesclar"));
    expect(c.previaMesclagem).toHaveBeenCalledWith(ID_MARIA, ID_OUTRA);
    expect(c.sugerir).not.toHaveBeenCalled();
    expect(coluna("absorvido")).toContain("+5521911112222");
  });
});

describe("busca do outro cadastro", () => {
  it("não lista o próprio cadastro", async () => {
    const c = cliente();
    await abrir(c);
    await clicar(botao("Mesclar com outro cadastro"));
    await digitar(dialogoMesclar()!.querySelector("input[type='search']"), "Maria");
    await clicar(botao("Buscar", dialogoMesclar()));
    expect(c.sugerir).toHaveBeenCalledWith("Maria");
    expect(dialogoMesclar()!.querySelectorAll("[data-resultado]")).toHaveLength(1);
  });

  it("falha avisa e deixa tentar de novo (nunca vira 'nenhum resultado')", async () => {
    let vez = 0;
    const c = cliente({ sugerir: vi.fn(async () => (vez++ === 0 ? falha(500, "x") : ok({ itens: [SUGESTAO] }))) });
    await abrir(c);
    await clicar(botao("Mesclar com outro cadastro"));
    await digitar(dialogoMesclar()!.querySelector("input[type='search']"), "Maria");
    await clicar(botao("Buscar", dialogoMesclar()));
    expect(texto()).toContain("Não foi possível buscar");
    expect(texto()).not.toContain("Nenhum outro cadastro");
    await clicar(botao("Tentar novamente", dialogoMesclar()));
    expect(c.sugerir).toHaveBeenCalledTimes(2);
    expect(dialogoMesclar()!.querySelectorAll("[data-resultado]")).toHaveLength(1);
  });

  it("nada encontrado diz que não há outro cadastro", async () => {
    await abrir(cliente({ sugerir: vi.fn(async () => ok({ itens: [] })) }));
    await clicar(botao("Mesclar com outro cadastro"));
    await digitar(dialogoMesclar()!.querySelector("input[type='search']"), "Zulmira");
    await clicar(botao("Buscar", dialogoMesclar()));
    expect(texto()).toContain("Nenhum outro cadastro");
  });
});

describe("comparação e escolha", () => {
  it("deixa claro quem permanece, quem é absorvido, o que se une e as datas de Brasília", async () => {
    await comparar(cliente());
    expect(coluna("permanece")).toContain("Permanece");
    expect(coluna("permanece")).toContain("+5521987654321");
    expect(coluna("permanece")).toContain("30/09/2026");
    expect(coluna("absorvido")).toContain("Será absorvido");
    expect(coluna("absorvido")).toContain("+5521911112222");
    const resumo = dialogoMesclar()!.querySelector("[data-resumo]")!.textContent!;
    expect(resumo).toContain("5 protocolos");
    expect(resumo).toContain("Saúde");
    expect(resumo).toContain("Zona Norte");
    expect(resumo).toContain("1 conversa");
  });

  it("só pergunta onde há dois valores diferentes; o principal vem marcado e o vazio é preenchido", async () => {
    await comparar(cliente());
    expect(radio("telefone", "principal")?.checked).toBe(true);
    expect(radio("categoria", "absorvido")).not.toBeNull();
    // Nome e bairro iguais, e-mail só no absorvido: nada a escolher.
    expect(radio("nome", "principal")).toBeNull();
    expect(radio("bairro", "principal")).toBeNull();
    expect(radio("email", "principal")).toBeNull();
    const email = dialogoMesclar()!.querySelector("[data-campo='email']")!.textContent!;
    expect(email).toContain("maria@exemplo.invalid");
  });

  it("observação pode juntar as duas, menos quando passa de 2000 caracteres", async () => {
    await comparar(cliente());
    expect(radio("observacao", "ambas")?.disabled).toBe(false);
    tela!.desmontar();
    document.body.innerHTML = "";

    const longa: PreviaMesclagem = { ...PREVIA, principal: lado(pessoa({ observacao: "a".repeat(1999) }), "v") };
    await comparar(cliente({ previaMesclagem: vi.fn(async () => ok(longa)) }));
    expect(radio("observacao", "ambas")?.disabled).toBe(true);
    expect(texto()).toContain("2000");
  });

  it("o bairro acompanha o município escolhido", async () => {
    const previa: PreviaMesclagem = {
      ...PREVIA,
      principal: lado(pessoa({ municipio_ibge: "3303302", bairro: null }), "v1"),
      absorvido: lado({ ...OUTRA, municipio_ibge: "3304557", bairro: "Tijuca" }, "v2"),
    };
    await comparar(cliente({ previaMesclagem: vi.fn(async () => ok(previa)) }));
    const bairro = () => dialogoMesclar()!.querySelector("[data-campo='bairro']")!.textContent!;
    // Niterói fica: "Tijuca" é do Rio e não entra.
    expect(bairro()).not.toContain("Tijuca");
    expect(bairro()).toContain("em branco");
    await clicar(radio("municipio_ibge", "absorvido"));
    expect(bairro()).toContain("Tijuca");
  });

  it("falha na comparação avisa e deixa tentar de novo", async () => {
    let vez = 0;
    const c = cliente({ previaMesclagem: vi.fn(async () => (vez++ === 0 ? falha(500, "x") : ok(PREVIA))) });
    await comparar(c);
    expect(texto()).not.toContain("Será absorvido");
    await clicar(botao("Tentar novamente", dialogoMesclar()));
    expect(coluna("absorvido")).toContain("Será absorvido");
  });
});

describe("confirmação", () => {
  it("só grava depois de confirmar, manda o lado de cada campo e atualiza a tela", async () => {
    const c = cliente();
    const aoAtualizar = vi.fn();
    await comparar(c, aoAtualizar);
    await clicar(radio("telefone", "absorvido"));
    await clicar(radio("observacao", "ambas"));
    await clicar(botao("Mesclar cadastros", dialogoMesclar()));
    expect(c.mesclar).not.toHaveBeenCalled();
    expect(texto()).toContain("não pode ser desfeita");
    const antes = c.dossie.mock.calls.length;
    await clicar(botao("Confirmar mesclagem", dialogoMesclar()));
    expect(c.mesclar).toHaveBeenCalledWith(ID_MARIA, {
      origem_id: ID_OUTRA,
      versao_principal: PREVIA.principal.versao,
      versao_absorvido: PREVIA.absorvido.versao,
      campos: { telefone: "absorvido", observacao: "ambas", categoria: "principal" },
      manter_telefone_antigo: false,
      manter_email_antigo: false,
    });
    expect(dialogoMesclar()).toBeUndefined();
    expect(document.body.textContent).toContain("Cadastros mesclados");
    expect(aoAtualizar).toHaveBeenCalled();
    expect(c.dossie.mock.calls.length).toBeGreaterThan(antes);
  });

  it("'Inverter' troca quem permanece", async () => {
    const c = cliente();
    await comparar(c);
    await clicar(radio("telefone", "absorvido"));
    await clicar(botao("Inverter", dialogoMesclar()));
    expect(coluna("permanece")).toContain("+5521911112222");
    // A escolha feita antes não vale para o sentido contrário.
    expect(radio("telefone", "principal")?.checked).toBe(true);
    await confirmar();
    expect(c.mesclar).toHaveBeenCalledWith(ID_OUTRA, expect.objectContaining({ origem_id: ID_MARIA, versao_principal: PREVIA.absorvido.versao }));
  });

  it("recarregar a comparação mantém quem permanece e as escolhas", async () => {
    let vez = 0;
    const c = cliente({
      mesclar: vi.fn(async () => (vez++ === 0 ? falha(409, "cadastro_alterado") : ok({ pessoa_id: ID_OUTRA, protocolos: 0, conversas: 0, grupos: 0, etiquetas: 0 }))),
    });
    await comparar(c);
    await clicar(botao("Inverter", dialogoMesclar()));
    await clicar(radio("telefone", "absorvido"));
    await confirmar();
    await clicar(botao("Recarregar a comparação", dialogoMesclar()));
    expect(coluna("permanece")).toContain("+5521911112222");
    expect(radio("telefone", "absorvido")?.checked).toBe(true);
    await confirmar();
    expect(c.mesclar).toHaveBeenLastCalledWith(ID_OUTRA, expect.objectContaining({ origem_id: ID_MARIA, campos: expect.objectContaining({ telefone: "absorvido" }) }));
  });

  it("409 contato_ilegivel: diz o que houve e nada fecha", async () => {
    const c = cliente({ mesclar: vi.fn(async () => falha(409, "contato_ilegivel")) });
    const aoAtualizar = vi.fn();
    await comparar(c, aoAtualizar);
    await confirmar();
    expect(dialogoMesclar()!.querySelector("[role='alert']")!.textContent).toContain(mensagemErroCrm("contato_ilegivel", 409));
    expect(aoAtualizar).not.toHaveBeenCalled();
  });

  it("cadastro alterado no meio do caminho oferece recarregar a comparação", async () => {
    const c = cliente({ mesclar: vi.fn(async () => falha(409, "cadastro_alterado")) });
    await comparar(c);
    await confirmar();
    expect(texto()).toContain(mensagemErroCrm("cadastro_alterado", 409));
    await clicar(botao("Recarregar a comparação", dialogoMesclar()));
    expect(c.previaMesclagem).toHaveBeenCalledTimes(2);
    expect(texto()).not.toContain(mensagemErroCrm("cadastro_alterado", 409));
  });
});

describe("contato descartado", () => {
  const DOIS_EMAILS: PreviaMesclagem = {
    ...PREVIA,
    principal: lado(pessoa({ contato: { telefone: "+5521987654321", email: "certo@exemplo.invalid", mascarado: false } }), "v1"),
  };

  it("vem desmarcado, diz qual número é e o que acontece se ficar assim", async () => {
    const c = cliente();
    await comparar(c);
    expect(guardar("telefone")?.checked).toBe(false);
    const bloco = dialogoMesclar()!.querySelector("[data-campo='telefone']")!.textContent!;
    expect(bloco).toContain("Guardar o telefone descartado (+5521911112222)");
    expect(bloco).toContain("fica livre para outro cadastro");
    // O e-mail só existe no absorvido: ele entra no cadastro, nada é descartado.
    expect(guardar("email")).toBeNull();
    await confirmar();
    expect(c.mesclar).toHaveBeenCalledWith(ID_MARIA, expect.objectContaining({ manter_telefone_antigo: false, manter_email_antigo: false }));
  });

  it("marcado, vai no pedido; cada contato é autorizado em separado", async () => {
    const c = cliente({ previaMesclagem: vi.fn(async () => ok(DOIS_EMAILS)) });
    await comparar(c);
    await clicar(guardar("email"));
    expect(guardar("telefone")?.checked).toBe(false);
    await confirmar();
    expect(c.mesclar).toHaveBeenCalledWith(ID_MARIA, expect.objectContaining({ manter_telefone_antigo: false, manter_email_antigo: true }));
  });

  it("a autorização é do número mostrado: trocar o que fica desmarca", async () => {
    const c = cliente();
    await comparar(c);
    await clicar(guardar("telefone"));
    await clicar(radio("telefone", "absorvido"));
    expect(guardar("telefone")?.checked).toBe(false);
    expect(dialogoMesclar()!.querySelector("[data-campo='telefone']")!.textContent).toContain("descartado (+5521987654321)");
    await confirmar();
    expect(c.mesclar).toHaveBeenCalledWith(ID_MARIA, expect.objectContaining({ manter_telefone_antigo: false }));
  });

  it("'Inverter' também desmarca", async () => {
    await comparar(cliente());
    await clicar(guardar("telefone"));
    await clicar(botao("Inverter", dialogoMesclar()));
    expect(guardar("telefone")?.checked).toBe(false);
  });
});

describe("envio em andamento", () => {
  it("nada muda nem fecha até a resposta chegar", async () => {
    let responder: (v: unknown) => void = () => {};
    const c = cliente({ mesclar: vi.fn(() => new Promise((r) => (responder = r))) });
    await comparar(c);
    await confirmar();
    const d = dialogoMesclar()!;
    const controles = [...d.querySelectorAll<HTMLInputElement>("input")];
    expect(controles.length).toBeGreaterThan(3);
    expect(controles.filter((i) => !i.disabled)).toEqual([]);
    for (const nome of ["Inverter", "Voltar", "Fechar"]) expect(botao(nome, d)?.disabled, nome).toBe(true);
    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.body.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);

    await act(async () => responder(falha(409, "duplicado")));
    expect(botao("Fechar", dialogoMesclar())?.disabled).toBe(false);
    expect(radio("telefone", "principal")?.disabled).toBe(false);
    expect(botao("Cancelar", dialogoMesclar())?.disabled).toBe(false);
  });
});

describe("busca cortada", () => {
  const AVISO = "Há mais cadastros do que os mostrados";

  it.each([
    ["com mais resultados", true],
    ["com todos os resultados", false],
  ])("%s", async (_nome, temMais) => {
    await abrir(cliente({ sugerir: vi.fn(async () => ok({ itens: [SUGESTAO], tem_mais: temMais })) }));
    await clicar(botao("Mesclar com outro cadastro"));
    await digitar(dialogoMesclar()!.querySelector("input[type='search']"), "Maria");
    await clicar(botao("Buscar", dialogoMesclar()));
    expect(texto().includes(AVISO)).toBe(temMais);
  });
});

describe("cliente da API", () => {
  const resposta = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });

  it("prévia e mesclagem usam só os ids no endereço; o resto vai no corpo", async () => {
    const buscar = vi.fn(async (_u: string, init?: RequestInit) =>
      resposta(init?.method === "POST" ? { pessoa_id: ID_MARIA, protocolos: 0, conversas: 0, grupos: 0, etiquetas: 0 } : PREVIA),
    );
    const c = criarClienteCrm(buscar as never);
    expect((await c.previaMesclagem(ID_MARIA, ID_OUTRA)).ok).toBe(true);
    expect(buscar.mock.calls[0]![0]).toBe(`/crm/pessoas/${ID_MARIA}/mesclagem/${ID_OUTRA}`);
    const corpo = {
      origem_id: ID_OUTRA,
      versao_principal: "v1",
      versao_absorvido: "v2",
      campos: {},
      manter_telefone_antigo: false,
      manter_email_antigo: false,
    };
    expect((await c.mesclar(ID_MARIA, corpo)).ok).toBe(true);
    expect(buscar.mock.calls[1]![0]).toBe(`/crm/pessoas/${ID_MARIA}/mesclagem`);
    expect(JSON.parse(String(buscar.mock.calls[1]![1]!.body))).toEqual(corpo);
  });

  it("resposta fora do formato não vira dado", async () => {
    const c = criarClienteCrm((async () => resposta({ principal: {} })) as never);
    expect(await c.previaMesclagem(ID_MARIA, ID_OUTRA)).toMatchObject({ ok: false, codigo: "resposta_invalida" });
  });

  it("cada recusa do servidor tem mensagem própria", () => {
    const generica = mensagemErroCrm("qualquer_coisa", 500);
    for (const codigo of ["mesma_pessoa", "ja_mesclado", "contato_ilegivel", "cadastro_alterado", "etiquetas_demais", "observacao_longa"]) {
      expect(mensagemErroCrm(codigo, 500), codigo).not.toBe(generica);
    }
  });
});
