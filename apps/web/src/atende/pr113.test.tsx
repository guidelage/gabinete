// @vitest-environment happy-dom
// PR #113: a triagem não rebaixa o status, datas em America/Sao_Paulo e o protocolo vinculado ao CRM30 segue identificado.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, digitar, montar, ok } from "../mesa/teste-apoio";
import { dataCurta, dataHora, tempoRelativo } from "../mesa/regras";
import type { ClienteAtende, DemandaDetalhe, StatusPublico } from "./api";
import { mensagemErroAtende } from "./api";
import { DetalheProtocolo } from "./DetalheProtocolo";
import { NovoProtocolo } from "./NovoProtocolo";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const DETALHE: DemandaDetalhe = {
  id: "00000000-0000-4000-8000-00000000a001",
  protocolo: "2026-000001",
  canal: "presencial",
  municipio_ibge: "3304557",
  bairro: "Tijuca",
  tema: "Saúde",
  status_publico: "recebida",
  criada_em: "2026-12-06T12:00:00Z",
  atualizada_em: "2026-12-06T12:00:00Z",
  aguardando_dias: 3,
  contato: null,
  endereco: null,
  orgao_rj: null,
  card_vinculado: null,
  relato: "Exemplo.",
  pauta_id: null,
  andamentos: [],
  respostas: [],
  pode_aprovar: false,
};

async function triagem(status: StatusPublico) {
  const demanda = { ...DETALHE, status_publico: status };
  const cliente = {
    pessoas: vi.fn(async () => ok([])),
    detalhar: vi.fn(async () => ok(demanda)),
    triar: vi.fn(async () => ok(demanda)),
  } as unknown as ClienteAtende;
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <DetalheProtocolo cliente={cliente} demandaId={demanda.id} podeEscrever aoFechar={vi.fn()} aoAtualizar={vi.fn()} />
    </ProvedorAvisos>,
  );
  return cliente.triar as ReturnType<typeof vi.fn>;
}

const seletor = () => document.getElementById("atende-triagem-status") as HTMLButtonElement;
const botao = (t: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(t));

describe("triagem não rebaixa o status", () => {
  it.each([
    ["encaminhada", "Encaminhada"],
    ["respondida", "Respondida"],
    ["arquivada", "Arquivada"],
  ] as const)("%s: mostra o status real e salva os campos sem mandar status", async (status, rotulo) => {
    const triar = await triagem(status);
    expect(seletor().value).toBe(status);
    expect(seletor().textContent).toContain(rotulo);
    await digitar(document.getElementById("atende-triagem-bairro"), "Méier");
    await clicar(botao("Salvar triagem"));
    expect(triar).toHaveBeenCalledTimes(1);
    expect(triar.mock.calls[0]![1]).toEqual({ municipio_ibge: "3304557", bairro: "Méier", tema: "Saúde" });
  });

  it("encaminhada ainda pode ser arquivada, e não oferece voltar", async () => {
    const triar = await triagem("encaminhada");
    await clicar(seletor());
    const opcoes = [...document.querySelectorAll("[role='option']")].map((o) => o.textContent?.trim());
    expect(opcoes).toEqual(["Encaminhada", "Arquivada"]);
    await clicar([...document.querySelectorAll("[role='option']")].find((o) => o.textContent?.includes("Arquivada")));
    await clicar(botao("Salvar triagem"));
    expect(triar.mock.calls[0]![1]).toMatchObject({ status_publico: "arquivada" });
  });

  it("recebida segue podendo ir para em análise", async () => {
    const triar = await triagem("recebida");
    await digitar(seletor(), "em_analise");
    await clicar(botao("Salvar triagem"));
    expect(triar.mock.calls[0]![1]).toMatchObject({ status_publico: "em_analise" });
  });

  it("a recusa da API tem mensagem clara", () => {
    expect(mensagemErroAtende("status_nao_pode_regredir", 409)).toContain("não volta");
  });
});

describe("datas em America/Sao_Paulo com o ambiente em UTC", () => {
  const antes = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "UTC";
  });
  afterAll(() => {
    if (antes === undefined) delete process.env.TZ;
    else process.env.TZ = antes;
  });

  // 22h30 de 25/12 em Brasília; em UTC já é 26/12.
  const NOITE = "2026-12-26T01:30:00+00:00";

  it("instante vira o dia e a hora de Brasília", () => {
    expect(new Date(NOITE).getDate()).toBe(26); // o ambiente está mesmo em UTC
    expect(dataCurta(NOITE)).toBe("25/12/2026");
    expect(dataHora(NOITE)).toBe("25/12/2026 22:30");
    expect(tempoRelativo(NOITE, new Date("2027-01-10T12:00:00Z"))).toBe("25/12/2026");
  });

  it("data sem hora (prazo) não muda de dia; vazio e lixo saem vazios", () => {
    expect(dataCurta("2027-03-01")).toBe("01/03/2027");
    expect(dataCurta(null)).toBe("");
    expect(dataCurta("ontem")).toBe("");
    expect(dataHora("ontem")).toBe("");
  });
});

describe("novo protocolo vinculado ao CRM30", () => {
  it("avisa que o contato do cadastro vai para o protocolo, sem mandar o contato mascarado", async () => {
    const criar = vi.fn(async () => ok({ ...DETALHE, codigo_consulta: "ABCD-2345" }));
    const cliente = {
      orgaos: vi.fn(async () => ok([])),
      pessoas: vi.fn(async () => ok([])),
      criar,
    } as unknown as ClienteAtende;
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <NovoProtocolo
          cliente={cliente}
          areasDestino={[]}
          aoFechar={vi.fn()}
          aoCriar={vi.fn()}
          pessoaInicial={{
            id: "10000000-0000-4000-8000-000000000001",
            nome: "Pessoa Exemplo",
            contato: { telefone: "+55 21 *****-4321", email: "pe***@exemplo.invalid", mascarado: true },
            municipio_ibge: "3304557",
            bairro: "Tijuca",
            total_protocolos: 0,
          }}
        />
      </ProvedorAvisos>,
    );
    expect(document.querySelector("[data-vinculo='crm30']")?.textContent).toContain("O contato do cadastro é copiado para o protocolo");
    await digitar(document.getElementById("disk-relato"), "Exemplo");
    await clicar(botao("Abrir protocolo"));
    const corpo = (criar.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(corpo.contato).toBeNull();
    expect(JSON.stringify(corpo)).not.toContain("*");
  });
});
