// @vitest-environment happy-dom
// Meu Perfil (PR #62): a gaveta em document.body, Seus dados (telefone e assinatura), Conta & Acesso, o aviso urgente
// (só preferência), o interruptor de Animações e o Backup da unidade (só chefia e deputado).
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Usuario } from "../api";
import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import type { ClientePerfil, PerfilCompleto, Preferencias } from "./api";
import { criarClientePerfil, ehPerfilCompleto } from "./api";
import { MeuPerfilGaveta } from "./MeuPerfilGaveta";

let tela: ReturnType<typeof montar>;
afterEach(() => {
  tela?.desmontar();
  vi.restoreAllMocks();
});

const ID = "00000000-0000-4000-8000-000000000003";
const USUARIO: Usuario = {
  id: ID,
  nome: "Ana Maria Souza",
  nome_institucional: "Ana Maria Souza",
  nome_exibicao: null,
  handle: "ana.souza",
  avatar_versao: null,
  areas: ["atendimento"],
  papeis: [],
  url_conta: null,
};
const CHEFIA: Usuario = { ...USUARIO, papeis: ["chefia"] };
const COMPLETO: PerfilCompleto = {
  nome: "Ana Maria Souza",
  nome_institucional: "Ana Maria Souza",
  nome_exibicao: null,
  handle: "ana.souza",
  avatar_versao: null,
  telefone_pessoal: null,
  assinatura_mensagem: null,
  aviso_whatsapp_urgente: false,
  animacoes_ativas: true,
  email: "ana@gabinete.example",
  papeis: [],
};
const PREFERENCIAS: Preferencias = {
  preferencias: [],
  silencio: { inicio: "20:00", fim: "07:00", furar_se_urgente: false, resumo_hora: "07:30", resumo_so_dias_uteis: true },
};

function perfilFalso(sobrescrever: Record<string, unknown> = {}) {
  const base = {
    perfilCompleto: vi.fn(async () => ok(COMPLETO)),
    salvarPreferenciasDoPerfil: vi.fn(async (c: object) => ok({ ...COMPLETO, ...c })),
    fotosDaEquipe: vi.fn(async () => ok([])),
    preferencias: vi.fn(async () => ok(PREFERENCIAS)),
    alterarNome: vi.fn(),
    alterarHandle: vi.fn(),
    alterarChamadoComo: vi.fn(),
    enviarFoto: vi.fn(),
    removerFoto: vi.fn(),
    moderarFoto: vi.fn(),
    salvarPreferencias: vi.fn(),
    salvarAparencia: vi.fn(),
    ...sobrescrever,
  };
  return base as unknown as ClientePerfil & { [K in keyof typeof base]: ReturnType<typeof vi.fn> };
}

async function abrir(usuario: Usuario, cliente: ClientePerfil, extra: Partial<Parameters<typeof MeuPerfilGaveta>[0]> = {}) {
  const aoMudarAnimacoes = vi.fn();
  const aoSair = vi.fn();
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <MeuPerfilGaveta
        usuario={usuario}
        cliente={cliente}
        aoMudar={vi.fn()}
        aoFechar={vi.fn()}
        aoMudarAnimacoes={aoMudarAnimacoes}
        aoSair={aoSair}
        saindo={false}
        {...extra}
      />
    </ProvedorAvisos>,
  );
  await esperar();
  return { aoMudarAnimacoes, aoSair };
}


describe("cliente do perfil completo", () => {
  it("valida o formato do perfil completo", () => {
    expect(ehPerfilCompleto(COMPLETO)).toBe(true);
    expect(ehPerfilCompleto({ ...COMPLETO, aviso_whatsapp_urgente: "sim" })).toBe(false);
    expect(ehPerfilCompleto({ ...COMPLETO, email: 3 })).toBe(false);
  });
});

const aba = (rotulo: string) => [...document.querySelectorAll("[role='tab']")].find((t) => t.textContent?.includes(rotulo)) as HTMLElement | undefined;
const irParaAvisos = () => clicar(aba("Avisos e unidade"));

describe("MeuPerfilGaveta", () => {
  it("monta a gaveta em document.body, fora da caixa do React, com as seções pedidas", async () => {
    await abrir(USUARIO, perfilFalso());
    const dialogo = document.querySelector("dialog[open]") as HTMLElement;
    expect(dialogo.parentElement).toBe(document.body);
    expect(tela.caixa.contains(dialogo)).toBe(false);
    expect(dialogo.textContent).toContain("Meu Perfil");
    expect(dialogo.textContent).toContain("Seus dados");
    expect(dialogo.textContent).toContain("Conta & Acesso");
    expect(dialogo.textContent).toContain("ana@gabinete.example");
    expect(dialogo.textContent).toContain("Sessão protegida pelo provedor de identidade");
    expect(botao(dialogo, "Sair da conta")).toBeDefined();
    expect(dialogo.textContent).toContain("Ex.: Ana · Recepção · Gabinete Costenaro");
  });

  it("salva telefone e assinatura (vazio limpa) e mostra o erro em português", async () => {
    const cliente = perfilFalso();
    await abrir(USUARIO, cliente);
    const tel = document.querySelector<HTMLInputElement>("input[type='tel']");
    await digitar(tel, "(21) 99999-0000");
    await digitar(document.querySelector("input[maxlength='120']"), "Ana · Atendimento");
    await clicar(botao(document.body, "Salvar"));
    expect(cliente.salvarPreferenciasDoPerfil).toHaveBeenCalledWith({ telefone_pessoal: "(21) 99999-0000", assinatura_mensagem: "Ana · Atendimento" });
    expect(document.body.textContent).toContain("Dados salvos");

    const ruim = perfilFalso({ salvarPreferenciasDoPerfil: vi.fn(async () => falha(422, "telefone_invalido")) });
    tela.desmontar();
    await abrir(USUARIO, ruim);
    await digitar(document.querySelector("input[type='tel']"), "abc");
    await clicar(botao(document.body, "Salvar"));
    expect(document.body.textContent).toContain("Use só números");
  });

  it("Avisos: Sino sempre ligado e o aviso no WhatsApp grava só a preferência, com o texto de que não há envio ainda", async () => {
    const cliente = perfilFalso();
    await abrir(USUARIO, cliente);
    await irParaAvisos();
    const painel = document.body.textContent ?? "";
    expect(painel).toContain("Sino do Base30");
    expect(painel).toContain("Sempre ligado");
    expect(painel).toContain("O que for urgente chega no telefone dos seus dados");
    expect(painel).toContain("o envio só começa depois do aval jurídico e da Meta");
    const chave = [...document.querySelectorAll<HTMLInputElement>("input[role='switch']")].find((i) => i.closest("label")?.textContent?.includes("No meu WhatsApp"));
    await clicar(chave);
    expect(cliente.salvarPreferenciasDoPerfil).toHaveBeenCalledWith({ aviso_whatsapp_urgente: true });
  });

  it("Animações: o interruptor avisa a tela na hora e grava; falha desfaz", async () => {
    const cliente = perfilFalso();
    const { aoMudarAnimacoes } = await abrir(USUARIO, cliente);
    await irParaAvisos();
    expect(document.body.textContent).toContain("Na entrada e na troca entre telas. Desligadas, tudo aparece na hora.");
    const chave = () => [...document.querySelectorAll<HTMLInputElement>("input[role='switch']")].find((i) => i.closest("label")?.textContent?.includes("Animações"));
    expect(chave()?.checked).toBe(true);
    await clicar(chave());
    expect(aoMudarAnimacoes).toHaveBeenCalledWith(false);
    expect(cliente.salvarPreferenciasDoPerfil).toHaveBeenCalledWith({ animacoes_ativas: false });

    const quebrado = perfilFalso({ salvarPreferenciasDoPerfil: vi.fn(async () => falha(500, "http_500")) });
    tela.desmontar();
    const r = await abrir(USUARIO, quebrado);
    await irParaAvisos();
    await clicar(chave());
    expect(r.aoMudarAnimacoes.mock.calls).toEqual([[false], [true]]);
  });

  it("Animações: com o interruptor desligado no banco ele vem desligado, e a gaveta não tem mais o card Aparência", async () => {
    await abrir({ ...USUARIO, animacoes_ativas: false }, perfilFalso());
    await irParaAvisos();
    const chave = [...document.querySelectorAll<HTMLInputElement>("input[role='switch']")].find((i) => i.closest("label")?.textContent?.includes("Animações"));
    expect(chave?.checked).toBe(false);
    expect(document.querySelector("input[type='radio'][value='escuro']")).toBeNull();
    expect([...document.querySelectorAll("dialog[open] h3")].map((h) => h.textContent)).not.toContain("Aparência");
  });

  it("Backup: só chefia e deputado veem; baixa o arquivo e explica o que NÃO vai nele", async () => {
    await abrir(USUARIO, perfilFalso());
    await irParaAvisos();
    expect(botao(document.body, "Baixar backup agora")).toBeUndefined();
    tela.desmontar();

    const clique = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const cliente = perfilFalso();
    await abrir(CHEFIA, cliente);
    await irParaAvisos();
    expect(document.body.textContent).toContain("Chaves, senhas, tokens e dados pessoais cifrados");
    await clicar(botao(document.body, "Baixar backup agora"));
    expect(clique).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("Backup solicitado");
  });

  it("Sair da conta chama o logout do app", async () => {
    const { aoSair } = await abrir(USUARIO, perfilFalso());
    await clicar(botao(document.body, "Sair da conta"));
    expect(aoSair).toHaveBeenCalledTimes(1);
  });

  it("nenhum <style> nem <script>; duas abas (Perfil, Avisos e unidade) de cartões, com rodapé de Conexões e Sair", async () => {
    await abrir(USUARIO, perfilFalso());
    expect(document.querySelectorAll("style, script")).toHaveLength(0);
    expect([...document.querySelectorAll("[role='tab']")].map((t) => t.textContent)).toEqual(["Perfil", "Avisos e unidade"]);
    let titulos = [...document.querySelectorAll("dialog[open] h3")].map((h) => h.textContent);
    for (const t of ["Seus dados", "Conta & Acesso"]) expect(titulos).toContain(t);
    await irParaAvisos();
    titulos = [...document.querySelectorAll("dialog[open] h3")].map((h) => h.textContent);
    expect(titulos).toContain("Avisos");
    expect(titulos).not.toContain("Aparência");
    expect(document.querySelector("dialog[open] a[href='#/conexoes']")).not.toBeNull();
    expect(document.querySelector("button[aria-label='Enviar foto'], button[aria-label='Trocar foto']")).not.toBeNull();
  });
});
