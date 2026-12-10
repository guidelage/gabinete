// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import type { ClienteCrm, SugestaoPessoa } from "../crm/api";
import { clicar, digitar, esperar, montar, ok } from "../mesa/teste-apoio";
import type { ClienteAtende, DemandaCriada, DemandaDetalhe } from "./api";
import { DetalheProtocolo } from "./DetalheProtocolo";
import { NovoProtocolo } from "./NovoProtocolo";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  window.location.hash = "";
});

const ID_PESSOA = "10000000-0000-4000-8000-000000000001";
const ID_DEMANDA = "00000000-0000-4000-8000-00000000a001";

const SUGESTAO: SugestaoPessoa = {
  id: ID_PESSOA,
  nome: "Maria da Silva",
  contato: { telefone: "+5521987654321", email: "maria@exemplo.invalid", mascarado: false },
  municipio_ibge: "3303302",
  bairro: "Icaraí",
  total_protocolos: 3,
};

const DETALHE: DemandaDetalhe = {
  id: ID_DEMANDA,
  protocolo: "2026-000001",
  canal: "presencial",
  municipio_ibge: "3304557",
  bairro: "Tijuca",
  tema: "Saúde",
  status_publico: "recebida",
  criada_em: "2026-12-06T12:00:00Z",
  atualizada_em: "2026-12-06T12:00:00Z",
  aguardando_dias: 3,
  contato: { nome: "Maria da Silva", telefone: "+5521987654321", email: "maria@exemplo.invalid", mascarado: false },
  endereco: null,
  orgao_rj: null,
  card_vinculado: null,
  relato: "Falta de medicamentos.",
  pauta_id: null,
  andamentos: [],
  respostas: [],
  pode_aprovar: false,
};

const CRIADA: DemandaCriada = { ...DETALHE, codigo_consulta: "ABCD-2345", pessoa_id: ID_PESSOA, total_protocolos_cidadao: 4 };

function clienteAtende(extra: Partial<ClienteAtende> = {}): ClienteAtende {
  return {
    orgaos: vi.fn(async () => ok([])),
    pessoas: vi.fn(async () => ok([])),
    criar: vi.fn(async () => ok(CRIADA)),
    detalhar: vi.fn(async () => ok(DETALHE)),
    ...extra,
  } as unknown as ClienteAtende;
}

function clienteCrm(itens: SugestaoPessoa[] = [SUGESTAO]) {
  return { sugerir: vi.fn(async () => ok({ itens })) } as unknown as ClienteCrm & { sugerir: ReturnType<typeof vi.fn> };
}

const AREAS = [{ id: "00000000-0000-4000-8000-00000000f001", codigo: "fiscalizacao", nome: "Fiscalização" }];

async function pausa(ms = 450): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
  await esperar();
}

const abrir = (atende: ClienteAtende, crm?: ClienteCrm, pessoaInicial?: SugestaoPessoa) =>
  tela!.render(
    <ProvedorAvisos>
      <NovoProtocolo cliente={atende} areasDestino={AREAS} aoFechar={vi.fn()} aoCriar={vi.fn()} clienteCrm={crm} pessoaInicial={pessoaInicial ?? null} />
    </ProvedorAvisos>,
  );
const campo = (id: string) => document.getElementById(id) as HTMLInputElement;
const botaoComTexto = (t: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(t));

describe("Novo protocolo — reuso de cidadão do CRM30", () => {
  it("ao digitar (3+ caracteres, depois de uma pausa) sugere quem já está na base", async () => {
    const crm = clienteCrm();
    tela = montar();
    await abrir(clienteAtende(), crm);

    await digitar(campo("disk-nome"), "Ma");
    await pausa();
    expect(crm.sugerir).not.toHaveBeenCalled(); // 2 caracteres: nada sai
    await digitar(campo("disk-nome"), "Maria");
    await pausa();
    expect(crm.sugerir).toHaveBeenCalledTimes(1);
    expect(crm.sugerir).toHaveBeenCalledWith("Maria");

    const regiao = document.querySelector("[aria-label='Cidadão já na base']")!;
    expect(regiao.textContent).toContain("Cidadão já na base — reutilizar dados?");
    expect(regiao.textContent).toContain("Maria da Silva");
    expect(regiao.textContent).toContain("3 protocolos anteriores");
    expect(regiao.textContent).toContain("Icaraí, Niterói");
  });

  it("telefone e e-mail também disparam a sugestão", async () => {
    const crm = clienteCrm();
    tela = montar();
    await abrir(clienteAtende(), crm);
    await digitar(campo("disk-tel"), "21987654321");
    await pausa();
    expect(crm.sugerir).toHaveBeenLastCalledWith("21987654321");
    await digitar(campo("disk-email"), "maria@exemplo");
    await pausa();
    expect(crm.sugerir).toHaveBeenLastCalledWith("maria@exemplo");
  });

  it("escolher a sugestão preenche contato, município e bairro, mostra o selo e envia só o pessoa_id", async () => {
    const crm = clienteCrm();
    const atende = clienteAtende();
    tela = montar();
    await abrir(atende, crm);
    await digitar(campo("disk-nome"), "Maria");
    await pausa();
    await clicar(document.querySelector("button[data-sugestao]"));

    expect(campo("disk-nome").value).toBe("Maria da Silva");
    expect(campo("disk-tel").value).toBe("+5521987654321");
    expect(campo("disk-email").value).toBe("maria@exemplo.invalid");
    expect(campo("disk-bairro").value).toBe("Icaraí");
    expect((document.getElementById("disk-municipio") as HTMLSelectElement).value).toBe("3303302");
    expect(campo("disk-nome").readOnly).toBe(true);
    const selo = document.querySelector("[data-vinculo='crm30']")!;
    expect(selo.textContent).toContain("Vinculado ao CRM30 · 3 protocolos anteriores");
    expect(document.querySelector("[aria-label='Cidadão já na base']")).toBeNull();

    await digitar(document.getElementById("disk-relato"), "Falta de medicamentos");
    await clicar(botaoComTexto("Abrir protocolo"));
    expect(atende.criar).toHaveBeenCalledTimes(1);
    const corpo = (atende.criar as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
    expect(corpo.pessoa_id).toBe(ID_PESSOA);
    expect(corpo.contato).toBeNull(); // o contato já está cifrado no cadastro: nada de dado pessoal no corpo
    expect(corpo.municipio_ibge).toBe("3303302");

    // Depois de criado, o atalho para o dossiê aparece.
    expect(document.body.textContent).toContain("Vinculado ao CRM30 · 4 protocolos deste cidadão");
    expect(document.querySelector(`a[href='#/crm/pessoa/${ID_PESSOA}']`)).not.toBeNull();
  });

  it("desvincular limpa os campos (podem estar mascarados) e volta ao cadastro novo", async () => {
    const crm = clienteCrm();
    const atende = clienteAtende();
    tela = montar();
    await abrir(atende, crm);
    await digitar(campo("disk-nome"), "Maria");
    await pausa();
    await clicar(document.querySelector("button[data-sugestao]"));
    await clicar(botaoComTexto("Desvincular"));

    expect(document.querySelector("[data-vinculo='crm30']")).toBeNull();
    expect(campo("disk-nome").value).toBe("");
    expect(campo("disk-tel").value).toBe("");
    expect(campo("disk-nome").readOnly).toBe(false);

    await digitar(campo("disk-nome"), "Outra Pessoa");
    await digitar(document.getElementById("disk-relato"), "Relato");
    await clicar(botaoComTexto("Abrir protocolo"));
    const corpo = (atende.criar as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
    expect(corpo).not.toHaveProperty("pessoa_id");
    expect(corpo.contato).toEqual({ nome: "Outra Pessoa", telefone: null, email: null });
  });

  it("abre já vinculado quando vem do dossiê ('Novo protocolo para este cidadão')", async () => {
    tela = montar();
    await abrir(clienteAtende(), clienteCrm(), SUGESTAO);
    expect(document.querySelector("[data-vinculo='crm30']")?.textContent).toContain("3 protocolos anteriores");
    expect(campo("disk-nome").value).toBe("Maria da Silva");
  });

  it("sem o cliente do CRM30 o formulário funciona como antes (sem sugestão)", async () => {
    tela = montar();
    await abrir(clienteAtende());
    await digitar(campo("disk-nome"), "Maria");
    await pausa();
    expect(document.querySelector("[aria-label='Cidadão já na base']")).toBeNull();
  });

  it("singular: um protocolo anterior", async () => {
    tela = montar();
    await abrir(clienteAtende(), clienteCrm(), { ...SUGESTAO, total_protocolos: 1 });
    expect(document.querySelector("[data-vinculo='crm30']")?.textContent).toContain("1 protocolo anterior");
  });
});

describe("Detalhe do protocolo — atalho para o dossiê", () => {
  const montarDetalhe = (detalhe: DemandaDetalhe) =>
    tela!.render(
      <ProvedorAvisos>
        <DetalheProtocolo
          cliente={clienteAtende({ detalhar: vi.fn(async () => ok(detalhe)) } as Partial<ClienteAtende>)}
          demandaId={ID_DEMANDA}
          abaInicial="resumo"
          podeEscrever
          areasDestino={AREAS}
          aoFechar={vi.fn()}
          aoAtualizar={vi.fn()}
        />
      </ProvedorAvisos>,
    );

  it("protocolo vinculado mostra o total do cidadão e o link do Dossiê 360°", async () => {
    tela = montar();
    await montarDetalhe({ ...DETALHE, pessoa_id: ID_PESSOA, total_protocolos_cidadao: 3 });
    const link = document.querySelector(`a[href='#/crm/pessoa/${ID_PESSOA}']`) as HTMLAnchorElement;
    expect(link).not.toBeNull();
    expect(link.textContent).toContain("Abrir o dossiê 360°");
    expect(document.querySelector("dialog")?.textContent).toContain("Vinculado ao CRM30 · 3 protocolos deste cidadão");
  });

  it("protocolo anônimo ou sem vínculo não mostra o atalho", async () => {
    tela = montar();
    await montarDetalhe({ ...DETALHE, contato: null, pessoa_id: null, total_protocolos_cidadao: null });
    expect(document.querySelector("a[href^='#/crm/pessoa/']")).toBeNull();
    expect(document.body.textContent).not.toContain("Vinculado ao CRM30");
  });
});
