// @vitest-environment happy-dom
// Notificações do Perfil (ADR 0010): a matriz tipo x canal, o silêncio e o resumo do dia. Só marcação e horário "HH:MM";
// nada de style=, e o cliente fala só com /perfil/preferencias.
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import { criarClientePerfil, ehPreferencias, TIPOS_DE_AVISO, type ClientePerfil, type Preferencias } from "./api";
import { PreferenciasNotificacao } from "./PreferenciasNotificacao";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const TIPOS_DOIS_CANAIS = TIPOS_DE_AVISO.filter((t) => t !== "resumo_diario");
function padrao(): Preferencias {
  return {
    preferencias: [
      ...TIPOS_DOIS_CANAIS.flatMap((tipo) => [
        { tipo, canal: "sininho" as const, ativo: true },
        { tipo, canal: "email" as const, ativo: false },
      ]),
      { tipo: "resumo_diario", canal: "email", ativo: false },
    ],
    silencio: { inicio: "20:00", fim: "07:00", furar_se_urgente: false, resumo_hora: "07:30", resumo_so_dias_uteis: true },
  };
}

// --- cliente ----------------------------------------------------------------------------------------------------------
describe("cliente de /perfil/preferencias", () => {
  type Pedido = { url: string; init?: RequestInit };
  const buscarFalso = (corpo: unknown, pedidos: Pedido[]): typeof fetch =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      pedidos.push({ url: String(url), ...(init ? { init } : {}) });
      return new Response(JSON.stringify(corpo), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;

  it("lê com GET e grava com PUT, só com a matriz e o silêncio", async () => {
    const pedidos: Pedido[] = [];
    const cliente = criarClientePerfil(buscarFalso(padrao(), pedidos));
    expect((await cliente.preferencias()).ok).toBe(true);
    expect((await cliente.salvarPreferencias(padrao())).ok).toBe(true);
    expect(pedidos.map((p) => [p.url, p.init?.method])).toEqual([
      ["/perfil/preferencias", "GET"],
      ["/perfil/preferencias", "PUT"],
    ]);
    expect(Object.keys(JSON.parse(String(pedidos[1]?.init?.body)))).toEqual(["preferencias", "silencio"]);
  });

  it.each([
    [{}],
    [{ preferencias: [{ tipo: "x", canal: "email", ativo: true }], silencio: padrao().silencio }],
    [{ preferencias: [{ tipo: "mencao", canal: "whatsapp", ativo: true }], silencio: padrao().silencio }],
    [{ preferencias: [], silencio: { ...padrao().silencio, inicio: "25:00" } }],
    [{ preferencias: [], silencio: { ...padrao().silencio, furar_se_urgente: "sim" } }],
  ])("resposta fora do formato é recusada: %j", (corpo) => {
    expect(ehPreferencias(corpo)).toBe(false);
  });
});

// --- a seção ----------------------------------------------------------------------------------------------------------
function clienteFalso(sobrescrever: Partial<Record<"preferencias" | "salvarPreferencias", unknown>> = {}) {
  return {
    preferencias: vi.fn(async () => ok(padrao())),
    salvarPreferencias: vi.fn(async (p: Preferencias) => ok(p)),
    ...sobrescrever,
  } as unknown as ClientePerfil & { preferencias: ReturnType<typeof vi.fn>; salvarPreferencias: ReturnType<typeof vi.fn> };
}

async function abrir(cliente: ClientePerfil): Promise<void> {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <PreferenciasNotificacao cliente={cliente} />
    </ProvedorAvisos>,
  );
  await esperar();
}

const caixa = (rotulo: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${rotulo}"]`);
const horas = () => [...document.querySelectorAll<HTMLInputElement>("input[type='time']")];
const salvar = () => botao(document.body, "Salvar notificações");

describe("seção Notificações", () => {
  it("mostra a matriz: sininho ligado, e-mail desligado, e o resumo só tem e-mail", async () => {
    await abrir(clienteFalso());
    expect(caixa("Você é mencionado, Sininho")?.checked).toBe(true);
    expect(caixa("Você é mencionado, E-mail")?.checked).toBe(false);
    expect(caixa("Resumo do dia (só por e-mail), E-mail")?.checked).toBe(false);
    expect(caixa("Resumo do dia (só por e-mail), Sininho")).toBeNull();
    expect(document.querySelectorAll("tbody tr")).toHaveLength(7);
    expect(horas().map((h) => h.value)).toEqual(["20:00", "07:00", "07:30"]);
    expect(document.body.textContent).toContain("nunca o título, o comentário nem dado de cidadão");
    expect(salvar()?.disabled).toBe(true);
  });

  it("não usa style= nem texto livre: só caixas de marcar e horários", async () => {
    await abrir(clienteFalso());
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
    const tipos = new Set([...document.querySelectorAll("input")].map((i) => i.type));
    expect(tipos).toEqual(new Set(["checkbox", "time"]));
  });

  it("marcar liga o Salvar; salvar manda a matriz completa e o silêncio, avisa e desliga o Salvar", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await clicar(caixa("Prazo estourado, E-mail"));
    await clicar(caixa("Resumo do dia (só por e-mail), E-mail"));
    await digitar(horas()[0], "21:30");
    await clicar(document.querySelector("input.caixa-marca:not([aria-label])"));
    expect(salvar()?.disabled).toBe(false);
    await clicar(salvar());
    const enviado = cliente.salvarPreferencias.mock.calls[0]?.[0] as Preferencias;
    expect(enviado.preferencias).toHaveLength(13);
    expect(enviado.preferencias.find((p) => p.tipo === "sla_estourado" && p.canal === "email")?.ativo).toBe(true);
    expect(enviado.preferencias.find((p) => p.tipo === "resumo_diario")?.ativo).toBe(true);
    expect(enviado.silencio).toMatchObject({ inicio: "21:30", furar_se_urgente: true });
    expect(document.body.textContent).toContain("Notificações salvas");
    expect(salvar()?.disabled).toBe(true);
  });

  it("horário apagado não vai para a API", async () => {
    const cliente = clienteFalso();
    await abrir(cliente);
    await digitar(horas()[1], "");
    await clicar(salvar());
    expect(cliente.salvarPreferencias).not.toHaveBeenCalled();
    expect(document.querySelector("[role='alert']")?.textContent).toContain("horários");
  });

  it("erro da API aparece em português, sem repetir texto do servidor, e o rascunho fica", async () => {
    const cliente = clienteFalso({ salvarPreferencias: vi.fn(async () => falha(422, "preferencias_invalidas")) });
    await abrir(cliente);
    await clicar(caixa("Você é mencionado, E-mail"));
    await clicar(salvar());
    expect(document.querySelector("[role='alert']")?.textContent).toContain("Confira os horários");
    expect(caixa("Você é mencionado, E-mail")?.checked).toBe(true);
    expect(salvar()?.disabled).toBe(false);
  });

  it("falha ao carregar mostra o erro e nenhum formulário", async () => {
    await abrir(clienteFalso({ preferencias: vi.fn(async () => falha(500, "http_500")) }));
    expect(document.querySelector("[role='alert']")).not.toBeNull();
    expect(document.querySelector("form")).toBeNull();
  });
});
