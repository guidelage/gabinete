// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import type { ClienteEquipe, MembroGestao } from "./api";
import { EquipeTela } from "./EquipeTela";
import { GestaoEquipe, mensagemDaGestao } from "./GestaoEquipe";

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

const EU = "00000000-0000-4000-8000-000000000003";
const ANA = "00000000-0000-4000-8000-000000000004";
const BIA = "00000000-0000-4000-8000-000000000005";

const membro = (p: Partial<MembroGestao> = {}): MembroGestao => ({
  id: ANA,
  nome: "Ana Assessora",
  email: "ana@gabinete.example",
  handle: "ana.assessora",
  ativo: true,
  criado_em: "2026-11-01T10:00:00Z",
  desativado_em: null,
  papeis: [],
  protegido: false,
  areas: [{ codigo: "atendimento", nome: "Atendimento", papel_na_area: "assessor", ativo: true }],
  ...p,
});
const LISTA: MembroGestao[] = [
  membro({ id: EU, nome: "Chefe Costenaro", email: "chefe@gabinete.example", handle: "chefe", papeis: ["chefia"], protegido: true, areas: [] }),
  membro(),
  membro({ id: BIA, nome: "Bia Inativa", email: "bia@gabinete.example", handle: null, ativo: false, desativado_em: "2026-12-01T10:00:00Z", areas: [] }),
];

type Parcial = Partial<{ [K in keyof ClienteEquipe]: ReturnType<typeof vi.fn> }>;
function cliente(parcial: Parcial = {}): ClienteEquipe & { [K in keyof ClienteEquipe]: ReturnType<typeof vi.fn> } {
  return {
    gestaoListar: vi.fn(async () => ok(LISTA)),
    gestaoCriar: vi.fn(async () => ok(membro({ id: "00000000-0000-4000-8000-000000000009", nome: "Nova Pessoa", email: "nova@gabinete.example", handle: "nova.pessoa", areas: [] }))),
    gestaoEditar: vi.fn(async () => ok(membro({ areas: [{ codigo: "fiscalizacao", nome: "Fiscalização", papel_na_area: "coordenador", ativo: true }] }))),
    gestaoDefinirAtivo: vi.fn(async (_id: string, ativo: boolean) => ok(membro({ ativo }))),
    ...parcial,
  } as never;
}
const render = (c: ReturnType<typeof cliente>, ehDeputado = false) =>
  tela!.render(
    <ProvedorAvisos>
      <GestaoEquipe cliente={c} usuarioId={EU} ehDeputado={ehDeputado} />
    </ProvedorAvisos>,
  );
const linha = (id: string) => document.querySelector(`li[data-membro='${id}']`) as HTMLElement;
const botaoDe = (raiz: ParentNode, texto: string) => [...raiz.querySelectorAll("button")].find((b) => b.textContent?.trim() === texto) as HTMLButtonElement;

describe("Gestão da equipe", () => {
  it("lista ativos e inativos, com papel, áreas e situação", async () => {
    tela = montar();
    await render(cliente());
    expect(document.querySelectorAll("li[data-membro]")).toHaveLength(3);
    expect(linha(EU).textContent).toContain("Chefia");
    expect(linha(EU).textContent).toContain("Você");
    expect(linha(ANA).textContent).toContain("Atendimento · Assessoria");
    expect(linha(BIA).textContent).toContain("Inativo");
    expect(document.body.textContent).toContain("2 pessoas ativas de 3");
  });

  it("o filtro mostra só ativas ou só inativas", async () => {
    tela = montar();
    await render(cliente());
    await digitar(document.querySelector("#gestao-filtro"), "inativos");
    expect(document.querySelectorAll("li[data-membro]")).toHaveLength(1);
    expect(linha(BIA)).not.toBeNull();
  });

  it("adiciona um membro com nome, e-mail, @handle e áreas, e avisa que o acesso depende do vínculo", async () => {
    tela = montar();
    const c = cliente();
    await render(c);
    await clicar(botaoDe(document, "Adicionar membro"));
    const dialogo = document.querySelector("dialog") as HTMLDialogElement;
    expect(botaoDe(dialogo, "Adicionar").disabled).toBe(true); // nome e e-mail são obrigatórios
    await digitar(dialogo.querySelector("input[id$='-nome']"), "Nova Pessoa");
    await digitar(dialogo.querySelector("input[id$='-email']"), "NOVA@gabinete.example");
    await digitar(dialogo.querySelector("input[id$='-handle']"), "@nova.pessoa");
    await digitar(dialogo.querySelector("[data-seletor][id$='-a-comunicacao']"), "estagiario");
    expect(dialogo.textContent).toContain("não cria senha");
    await clicar(botaoDe(dialogo, "Adicionar"));
    expect(c.gestaoCriar).toHaveBeenCalledWith({
      nome: "Nova Pessoa",
      email: "NOVA@gabinete.example",
      handle: "nova.pessoa",
      areas: [{ codigo: "comunicacao", papel_na_area: "estagiario" }],
    });
    expect(document.querySelectorAll("li[data-membro]")).toHaveLength(4);
  });

  it("chefia (não deputado) não consegue mudar papel global: o campo fica desabilitado", async () => {
    tela = montar();
    await render(cliente(), false);
    await clicar(document.querySelector("button[aria-label='Editar Ana Assessora']"));
    expect((document.querySelector("dialog [data-seletor][id$='-papel']") as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector("dialog")?.textContent).toContain("Só o deputado concede");
  });

  it("o deputado muda o papel de outra pessoa, mas não o próprio", async () => {
    tela = montar();
    const c = cliente();
    await render(c, true);
    await clicar(document.querySelector("button[aria-label='Editar Chefe Costenaro']"));
    expect((document.querySelector("dialog [data-seletor][id$='-papel']") as HTMLButtonElement).disabled).toBe(true);
    await clicar(botaoDe(document.querySelector("dialog")!, "Cancelar"));
    await clicar(document.querySelector("button[aria-label='Editar Ana Assessora']"));
    const papel = document.querySelector("dialog [data-seletor][id$='-papel']") as HTMLButtonElement;
    expect(papel.disabled).toBe(false);
    await digitar(papel, "chefia");
    await digitar(document.querySelector("dialog [data-seletor][id$='-a-fiscalizacao']"), "coordenador");
    await clicar(botaoDe(document.querySelector("dialog")!, "Salvar alterações"));
    expect(c.gestaoEditar).toHaveBeenCalledWith(ANA, {
      papel_global: "chefia",
      areas: [
        { codigo: "fiscalizacao", papel_na_area: "coordenador" },
        { codigo: "atendimento", papel_na_area: "assessor" },
      ],
    });
  });

  it("desativar pede confirmação; o próprio acesso não pode ser desativado", async () => {
    tela = montar();
    const c = cliente();
    await render(c);
    expect((document.querySelector("button[aria-label='Desativar Chefe Costenaro']") as HTMLButtonElement).disabled).toBe(true);
    await clicar(document.querySelector("button[aria-label='Desativar Ana Assessora']"));
    expect(document.querySelector("dialog")?.textContent).toContain("perde o acesso agora");
    expect(c.gestaoDefinirAtivo).not.toHaveBeenCalled();
    await clicar(botaoDe(document.querySelector("dialog")!, "Desativar acesso"));
    expect(c.gestaoDefinirAtivo).toHaveBeenCalledWith(ANA, false);
    expect(linha(ANA).textContent).toContain("Inativo");
  });

  it("ativar uma pessoa inativa chama o servidor na hora", async () => {
    tela = montar();
    const c = cliente();
    await render(c);
    await clicar(document.querySelector("button[aria-label='Ativar Bia Inativa']"));
    expect(c.gestaoDefinirAtivo).toHaveBeenCalledWith(BIA, true);
  });

  it("recusas do banco viram frases claras (último chefe, e-mail em uso, 403)", async () => {
    expect(mensagemDaGestao(falha(409, "ultimo_chefe"))).toContain("sem uma chefia ativa");
    expect(mensagemDaGestao(falha(409, "autoalteracao"))).toContain("próprio papel");
    expect(mensagemDaGestao(falha(409, "email_em_uso"))).toContain("Já existe");
    expect(mensagemDaGestao(falha(403, "forbidden"))).toContain("Só a chefia e o deputado");
  });

  it("falha ao desativar mostra o motivo e a lista continua igual", async () => {
    tela = montar();
    const c = cliente({ gestaoDefinirAtivo: vi.fn(async () => falha(409, "ultimo_chefe")) });
    await render(c);
    await clicar(document.querySelector("button[aria-label='Desativar Ana Assessora']"));
    await clicar(botaoDe(document.querySelector("dialog")!, "Desativar acesso"));
    await esperar();
    expect(document.body.textContent).toContain("sem uma chefia ativa");
    expect(linha(ANA).textContent).toContain("Ativo");
  });

  it("não autorizado: a lista mostra a recusa e oferece tentar de novo", async () => {
    tela = montar();
    await render(cliente({ gestaoListar: vi.fn(async () => falha(403, "forbidden")) }));
    expect(document.querySelector("[role='alert']")?.textContent).toContain("Só a chefia e o deputado");
  });
});

describe("aba Gestão na Equipe", () => {
  const props = { usuarioId: EU, areas: [] };
  const resumo = vi.fn(async () => ok({ membros: [], online: 0, ativos_hoje: 0, heatmap: { dias: 28, celulas: [], maximo: 0, total: 0 } }));

  it("só aparece para quem gere a equipe", async () => {
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <EquipeTela cliente={cliente({ resumo })} {...props} />
      </ProvedorAvisos>,
    );
    expect([...document.querySelectorAll("[role='tab']")].map((t) => t.textContent)).toEqual(["Pessoas & atividade", "Organograma", "Cargos", "Mensagens"]);
  });

  it("chefia e deputado veem a aba e o endereço #/equipe/gestao abre nela; os outros caem em Pessoas", async () => {
    window.location.hash = "#/equipe/gestao";
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <EquipeTela cliente={cliente({ resumo })} {...props} podeGerir />
      </ProvedorAvisos>,
    );
    expect([...document.querySelectorAll("[role='tab']")].map((t) => t.textContent)).toEqual(["Pessoas & atividade", "Organograma", "Cargos", "Mensagens", "Gestão"]);
    expect(document.querySelector("[role='tab'][aria-selected='true']")?.textContent).toBe("Gestão");
    expect(document.body.textContent).toContain("Gestão da equipe");
    tela.desmontar();
    document.body.innerHTML = "";
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <EquipeTela cliente={cliente({ resumo })} {...props} />
      </ProvedorAvisos>,
    );
    expect(document.querySelector("[role='tab'][aria-selected='true']")?.textContent).toBe("Pessoas & atividade");
    expect(document.body.textContent).not.toContain("Gestão da equipe");
  });
});
