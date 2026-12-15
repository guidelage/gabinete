// @vitest-environment happy-dom
// PR #66: Cofre de Integrações na UI (segredo só em campo de senha, nunca devolvido), Agendador e Pasta Raiz do Drive.
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, digitar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import { AgendadorPainel } from "./AgendadorPainel";
import type { Agendamentos, ClienteCofre, EstadoDoCofre } from "./api-cofre";
import { CofreDialogo } from "./CofreDialogo";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const ESTADO: EstadoDoCofre = {
  conectores: [
    {
      id: "redes",
      rotulo: "Coletor de Redes e Radar",
      campos: [
        { chave: "youtube_api_key", rotulo: "Chave da API do YouTube", dica: "Console do Google Cloud.", sensivel: true, configurado: true, origem: "cofre", mascara: "••••AB12", atualizado_em: "2026-12-10T10:00:00+00:00", atualizado_por: null },
        { chave: "apify_token", rotulo: "Token do Apify", dica: "Opcional.", sensivel: true, configurado: false, origem: "nenhuma", mascara: null, atualizado_em: null, atualizado_por: null },
      ],
    },
  ],
  aviso: "Cofre ativo.",
  gerado_em: "2026-12-10T10:00:00+00:00",
};
const clienteCofre = (extra: Partial<Record<keyof ClienteCofre, unknown>> = {}): ClienteCofre =>
  ({
    estado: vi.fn(async () => ok(ESTADO)),
    gravar: vi.fn(async () => ok(ESTADO)),
    remover: vi.fn(async () => ok(ESTADO)),
    agendamentos: vi.fn(),
    atualizarRotina: vi.fn(),
    executarAgora: vi.fn(),
    driveStatus: vi.fn(),
    ...extra,
  }) as never;

async function abrirCofre(c: ClienteCofre) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <CofreDialogo conector="redes" aoFechar={() => undefined} aoMudar={() => undefined} cliente={c} />
    </ProvedorAvisos>,
  );
  await esperar();
}

describe("CofreDialogo", () => {
  it("campo sensível é de senha, mostra origem e máscara e nunca o valor", async () => {
    await abrirCofre(clienteCofre());
    const senha = document.querySelectorAll("input[type=password]");
    expect(senha).toHaveLength(2);
    expect([...senha].every((i) => (i as HTMLInputElement).value === "")).toBe(true);
    const texto = document.body.textContent ?? "";
    expect(texto).toContain("Cofre");
    expect(texto).toContain("••••AB12");
    expect(texto).toContain("Não configurado");
  });

  it("só os campos preenchidos são enviados e o valor digitado some depois de salvar", async () => {
    const c = clienteCofre();
    await abrirCofre(c);
    const campos = [...document.querySelectorAll("input[type=password]")] as HTMLInputElement[];
    await digitar(campos[1], "token-secreto-123");
    await clicar(botao(document.body, "Salvar no Cofre"));
    expect(c.gravar).toHaveBeenCalledWith("redes", { apify_token: "token-secreto-123" });
    expect(([...document.querySelectorAll("input[type=password]")] as HTMLInputElement[]).every((i) => i.value === "")).toBe(true);
    expect(document.body.textContent).not.toContain("token-secreto-123");
  });

  it("sem nada digitado o botão de salvar fica desligado", async () => {
    await abrirCofre(clienteCofre());
    expect(botao(document.body, "Salvar no Cofre")?.disabled).toBe(true);
  });

  it("remover pede confirmação e chama o servidor só no segundo clique", async () => {
    const c = clienteCofre();
    await abrirCofre(c);
    await clicar(botao(document.body, "Remover Chave da API do YouTube do Cofre"));
    expect(c.remover).not.toHaveBeenCalled();
    await clicar(botao(document.body, "Remover do Cofre"));
    expect(c.remover).toHaveBeenCalledWith("redes", "youtube_api_key");
  });

  it("sem permissão mostra a mensagem em português", async () => {
    await abrirCofre(clienteCofre({ estado: vi.fn(async () => falha(403, "acesso_negado")) }));
    expect(document.body.textContent).toContain("Você não tem permissão para esta ação.");
  });
});

const AGENDA: Agendamentos = {
  relogio_configurado: false,
  itens: [
    { rotina: "coleta_redes", ativo: false, intervalo_minutos: 1440, ultima_execucao_em: null, ultimo_status: null, ultimo_resumo: null, proxima_execucao_em: null, em_execucao: false, atualizado_em: "2026-12-10T10:00:00+00:00" },
    { rotina: "coleta_redes_apify", ativo: false, intervalo_minutos: 10080, ultima_execucao_em: null, ultimo_status: null, ultimo_resumo: null, proxima_execucao_em: null, em_execucao: false, atualizado_em: "2026-12-10T10:00:00+00:00" },
    { rotina: "radar_rss", ativo: true, intervalo_minutos: 360, ultima_execucao_em: "2026-12-10T09:00:00+00:00", ultimo_status: "ok", ultimo_resumo: "12 pautas", proxima_execucao_em: "2026-12-10T15:00:00+00:00", em_execucao: false, atualizado_em: "2026-12-10T10:00:00+00:00" },
    { rotina: "automacoes_avaliar", ativo: false, intervalo_minutos: 60, ultima_execucao_em: null, ultimo_status: null, ultimo_resumo: null, proxima_execucao_em: null, em_execucao: false, atualizado_em: "2026-12-10T10:00:00+00:00" },
  ],
};

describe("AgendadorPainel", () => {
  it("lista as quatro rotinas, avisa que o relógio não está ativo e executa agora", async () => {
    const c = clienteCofre({
      agendamentos: vi.fn(async () => ok(AGENDA)),
      executarAgora: vi.fn(async () => ok({ rotina: "radar_rss", status: "ok", resumo: "3 pautas" })),
    });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AgendadorPainel cliente={c} />
      </ProvedorAvisos>,
    );
    await esperar();
    expect([...document.querySelectorAll("li[data-rotina]")].map((l) => l.getAttribute("data-rotina"))).toEqual(["coleta_redes", "coleta_redes_apify", "radar_rss", "automacoes_avaliar"]);
    // PR #69: a coleta do YouTube (diária, API oficial) e a das redes pelo Apify (semanal) são rotinas separadas, ambas com "Executar agora".
    const youtube = document.querySelector("li[data-rotina='coleta_redes']") as HTMLElement;
    const apify = document.querySelector("li[data-rotina='coleta_redes_apify']") as HTMLElement;
    expect(youtube.textContent).toContain("Coleta YouTube");
    expect(youtube.textContent).toContain("diário");
    expect((youtube.querySelector("select") as HTMLSelectElement).value).toBe("1440");
    expect(apify.textContent).toContain("Coleta Redes Sociais (Apify)");
    expect(apify.textContent).toContain("Instagram, TikTok e X");
    expect((apify.querySelector("select") as HTMLSelectElement).value).toBe("10080");
    expect([...apify.querySelectorAll("option")].find((o) => (o as HTMLOptionElement).selected)?.textContent).toBe("Uma vez por semana");
    expect(botao(apify, "Executar agora")).toBeTruthy();
    expect(botao(youtube, "Executar agora")).toBeTruthy();
    expect(document.body.textContent).toContain("O relógio do agendador não está ativado");
    expect(document.body.textContent).toContain("12 pautas");
    const radar = document.querySelector("li[data-rotina='radar_rss']") as HTMLElement;
    await clicar(botao(radar, "Executar agora"));
    expect(c.executarAgora).toHaveBeenCalledWith("radar_rss");
  });

  it("quem não gere (403) não vê o painel", async () => {
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <AgendadorPainel cliente={clienteCofre({ agendamentos: vi.fn(async () => falha(403, "acesso_negado")) })} />
      </ProvedorAvisos>,
    );
    await esperar();
    expect(document.querySelector("[aria-label='Agendador automático']")).toBeNull();
  });
});
