// @vitest-environment happy-dom
// PR #64: Painel de Saúde das Integrações (estado real por conector, teste de conexão só para quem gere, nada de segredo).
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorAvisos } from "../components/ui/toast";
import { botao, clicar, esperar, falha, montar, ok } from "../mesa/teste-apoio";
import type { ClienteSaude, Conector, PainelDeSaude } from "./api-saude";
import { PainelSaude } from "./PainelSaude";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

const conector = (id: Conector["id"], rotulo: string, estado: Conector["estado"], pode_testar: boolean): Conector => ({
  id,
  rotulo,
  estado,
  detalhe: `detalhe ${id}`,
  pode_testar,
  itens: [{ rotulo: `item ${id}`, estado, detalhe: "tudo certo", ultima: estado === "ok" ? "2026-12-10T10:00:00+00:00" : null }],
});
const PAINEL = (pode: boolean): PainelDeSaude => ({
  resumo: { ok: 2, atencao: 1, erro: 1, desligado: 0, nao_configurado: 1, total: 5 },
  conectores: [
    conector("google", "Google Calendar e Meet", "nao_configurado", pode),
    conector("whatsapp", "WhatsApp (Disk30)", "atencao", pode),
    conector("redes", "Coletor de Redes e Radar", "erro", pode),
    conector("ia", "IA e Áudio", "ok", pode),
    conector("apis_publicas", "APIs Públicas", "ok", pode),
  ],
  pode_gerir: pode,
  pode_provisionar_whatsapp: pode,
  gerado_em: "2026-12-10T10:00:00+00:00",
});

async function abrir(c: ClienteSaude) {
  tela = montar();
  await tela.render(
    <ProvedorAvisos>
      <PainelSaude cliente={c} />
    </ProvedorAvisos>,
  );
  await esperar();
}
const cli = (pode: boolean, testar?: unknown): ClienteSaude & { testar: ReturnType<typeof vi.fn> } =>
  ({
    painel: vi.fn(async () => ok(PAINEL(pode))),
    testar: testar ?? vi.fn(async () => ok({ conector: "ia", rotulo: "IA e Áudio", estado: "ok", testes: [{ rotulo: "Consulta30", estado: "ok", detalhe: "respondeu", latencia_ms: 42 }] })),
  }) as never;

describe("PainelSaude", () => {
  it("mostra o resumo e cinco cartões, cada um com o estado real", async () => {
    await abrir(cli(true));
    const resumo = document.querySelector("[aria-label='Resumo']")?.textContent ?? "";
    expect(resumo).toContain("2 saudáveis");
    expect(resumo).toContain("1 em atenção");
    expect(resumo).toContain("1 com erro");
    const cartoes = [...document.querySelectorAll("li[data-conector]")];
    expect(cartoes.map((c) => c.getAttribute("data-conector"))).toEqual(["google", "whatsapp", "redes", "ia", "apis_publicas"]);
    expect(cartoes[0]?.textContent).toContain("Não configurado");
    expect(cartoes[1]?.textContent).toContain("Atenção");
    expect(cartoes[2]?.textContent).toContain("Com erro");
    expect(cartoes[3]?.textContent).toContain("Saudável");
  });

  it("Testar conexão aparece só para quem gere e mostra a latência de cada sonda", async () => {
    const c = cli(true);
    await abrir(c);
    const ia = document.querySelector("li[data-conector='ia']") as HTMLElement;
    await clicar(botao(ia, "Testar conexão"));
    expect(c.testar).toHaveBeenCalledWith("ia");
    expect(ia.textContent).toContain("42 ms");
    expect(ia.textContent).toContain("respondeu");
  });

  it("quem não gere não vê o botão de teste", async () => {
    await abrir(cli(false));
    expect(botao(document.body, "Testar conexão")).toBeUndefined();
  });

  it("falha do teste vira aviso e falha do painel vira alerta", async () => {
    await abrir(cli(true, vi.fn(async () => falha(403, "http_403"))));
    await clicar(botao(document.querySelector("li[data-conector='ia']") as HTMLElement, "Testar conexão"));
    expect(document.body.textContent).toContain("Só a chefia e o deputado testam conexões.");
    tela?.desmontar();
    await abrir({ painel: vi.fn(async () => falha(500, "http_500")), testar: vi.fn() } as never);
    expect(document.querySelector("[role='alert']")).not.toBeNull();
  });
});
