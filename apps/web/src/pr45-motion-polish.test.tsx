// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Palette } from "lucide-react";
import { act } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorShell } from "./components/ui/comandos";
import { Shell } from "./components/ui/shell";
import { ProvedorAvisos } from "./components/ui/toast";
import { Cronograma } from "./mesa/Cronograma";
import { GerirEtiquetas } from "./mesa/GerirEtiquetas";
import { Quadro } from "./mesa/Quadro";
import { tituloCurtoDaJanela } from "./mesa/agenda";
import {
  AREA_ATEND,
  EU,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  digitar,
  esperar,
  etiqueta,
  montar,
  ok,
  pagina,
} from "./mesa/teste-apoio";
import { Tela } from "./Tela";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const css = readFileSync(join(process.cwd(), "src/estilo.css"), "utf-8");

describe("PR #45: Sistema de Motion CSS & Física", () => {
  it("define curvas linear() amortecidas, @starting-style, allow-discrete, checklist-texto e prefers-reduced-motion", () => {
    expect(css).toMatch(/--ease-mola-suave:\s*linear\(/);
    expect(css).toMatch(/--ease-mola-tatil:\s*linear\(/);
    expect(css).toContain("transition-behavior: allow-discrete");
    expect(css).toContain("@starting-style");
    expect(css).toContain("@utility checklist-texto");
    expect(css).toContain("@utility acordeao-grade");
    expect(css).toContain("@utility visao-transicao");
    expect(css).toContain("@utility card-pousou");
    expect(css).toContain("@utility entrada-revela");
    expect(css).toContain("@utility rotador-frase");
    expect(css).toContain("@utility entrada-horizontal");
    expect(css).toContain("@utility tema-check-entra");
    expect(css).toContain("html.transicao-tema::view-transition-new(root)");
    expect(css).toContain("html.transicao-paleta");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("PR #45: Seletor rápido de Mês/Ano no Cronograma", () => {
  it("salta direto para qualquer mês e ano, fecha com Esc devolvendo o foco e mantém 0 style=", async () => {
    const pedidos: { de: string; ate: string }[] = [];
    const c = clienteFalso({
      calendario: async (p: { de: string; ate: string }) => {
        pedidos.push({ de: p.de, ate: p.ate });
        return ok({
          hoje: "2026-12-04",
          itens: [],
          truncado: false,
          feriados: [],
          calendario_confirmado: true,
          sem_prazo_total: 0,
        });
      },
    });
    tela = montar();
    await tela.render(
      <Cronograma cliente={c} areaId={AREA_ATEND} filtros={{}} aoAbrir={() => undefined} recarga={0} hoje={() => ({ a: 2026, m: 11, d: 4 })} />,
    );

    const gatilho = botao(tela.caixa, "Escolher mês e ano: dezembro de 2026");
    expect(gatilho).toBeDefined();
    expect(gatilho?.getAttribute("aria-expanded")).toBe("false");
    await clicar(gatilho);
    expect(gatilho?.getAttribute("aria-expanded")).toBe("true");

    const selectAno = tela.caixa.querySelector<HTMLSelectElement>("select[aria-label='Ano']");
    expect(selectAno).not.toBeNull();
    await act(async () => {
      if (selectAno) {
        selectAno.value = "2028";
        selectAno.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    await esperar();

    await clicar(botao(tela.caixa, "março de 2028"));
    expect(gatilho?.getAttribute("aria-expanded")).toBe("false");
    expect(tela.caixa.querySelector("p[aria-live]")?.textContent).toBe("março de 2028");
    expect(pedidos.at(-1)?.de).toMatch(/^2028-02-28|2028-03-01$/);

    // Reabre e fecha com Esc devolvendo foco ao gatilho
    await clicar(botao(tela.caixa, "Escolher mês e ano: março de 2028"));
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await esperar();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Escolher mês e ano: março de 2028");
    expect(tela.caixa.querySelector("[style]")).toBeNull();
  });
});

describe("PR #45: Gerenciar Etiquetas com pré-visualização ao vivo", () => {
  it("exibe contagem de ativas/desativadas e atualiza a prévia do pill ao digitar e trocar a cor", async () => {
    const a = { ...area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true }), gere_etiquetas: true };
    const e1 = etiqueta({ nome: "Ofício", cor: "amarelo", ativa: true, em_uso: 2, pode_gerir: true });
    const e2 = etiqueta({ nome: "Antiga", cor: "cinza", ativa: false, em_uso: 0 });
    const c = clienteFalso({ etiquetas: async () => ok([e1, e2]) });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <GerirEtiquetas cliente={c} area={a} aoFechar={() => undefined} aoMudar={() => undefined} />
      </ProvedorAvisos>,
    );

    expect(tela.caixa.textContent).toContain("Ofício");
    expect(tela.caixa.textContent).toContain("Desativadas (1)");
    // Etiqueta desativada fica fora da lista principal até expandir a gaveta no rodapé.
    expect(tela.caixa.textContent).not.toContain("Antiga");
    await clicar(botao(tela.caixa, "Desativadas (1)"));
    expect(tela.caixa.textContent).toContain("Antiga");

    const campo = tela.caixa.querySelector<HTMLInputElement>("input[id$='-nome']");
    await digitar(campo, "Urgente ALERJ");
    expect(tela.caixa.textContent).toContain("13/40");
    expect(tela.caixa.querySelector("style")).toBeNull();
  });

  it("permite renomear/trocar cor em linha e excluir etiqueta com confirmação do total de cards", async () => {
    const a = { ...area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, coordena: true }), gere_etiquetas: true };
    const e1 = etiqueta({ nome: "Ofício", cor: "amarelo", ativa: true, em_uso: 2, pode_gerir: true });
    const c = clienteFalso({
      etiquetas: async () => ok([e1]),
      mudarEtiqueta: async (_id: string, m: boolean | { nome?: string; cor?: string }) =>
        ok({ ...e1, ...(typeof m === "boolean" ? { ativa: m } : m) }),
      excluirEtiqueta: async () => ok(null),
    });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <GerirEtiquetas cliente={c} area={a} aoFechar={() => undefined} aoMudar={() => undefined} />
      </ProvedorAvisos>,
    );

    // Editar nome e cor inline
    await clicar(botao(tela.caixa, "Editar etiqueta: Ofício"));
    const inputEdit = tela.caixa.querySelector<HTMLInputElement>("input[id*='-ed-']");
    await digitar(inputEdit, "Ofício Urgente");
    await clicar(botao(tela.caixa, "Salvar"));
    expect(c.mudarEtiqueta).toHaveBeenCalledWith(e1.id, { nome: "Ofício Urgente", cor: "amarelo" });

    // Excluir etiqueta com 2 cards vinculados
    await clicar(botao(tela.caixa, "Excluir etiqueta: Ofício"));
    expect(tela.caixa.textContent).toContain("Ela será removida de 2 cards");
    await clicar(botao(tela.caixa, "Confirmar exclusão"));
    expect(c.excluirEtiqueta).toHaveBeenCalledWith(e1.id);
    expect(tela.caixa.querySelector("style")).toBeNull();
  });
});

describe("PR #45 (revisto no PR #57): sidebar enxuta e atalhos rápidos", () => {
  it("a sidebar traz as seções, o botão de recolher na borda e 0 style=", async () => {
    tela = montar();
    await tela.render(
      <ProvedorShell>
        <Shell
          temaEfetivo="claro"
          aoAlternarTema={() => undefined}
          comMenu
          grupos={[
            { titulo: "Operação", itens: [{ rotulo: "Flow30", href: "#/mesa", icone: Palette, atual: true }] },
            { titulo: "Configurações", itens: [{ rotulo: "Temas", icone: Palette, aoClicar: () => undefined }] },
          ]}
        >
          <p>Conteúdo</p>
        </Shell>
      </ProvedorShell>,
    );

    const aside = tela.caixa.querySelector("aside");
    expect(aside?.textContent).not.toContain("Áreas");
    expect(aside?.querySelector("[aria-current='page']")?.textContent).toContain("Flow30");
    // A busca rápida vive no CommandButton da barra superior (sem duplicação na sidebar); o recolher é o botão `‹ / ›` da borda.
    expect(aside?.textContent).not.toContain("Ir para…");
    expect(tela.caixa.querySelector("[aria-label='Recolher o menu (Ctrl B)']")).not.toBeNull();
    expect(tela.caixa.querySelector("style")).toBeNull();
  });
});

describe("PR #45: Kanban padding de topo e tela inicial com canvas", () => {
  it("coluna do Kanban tem respiro superior (pt-1) para não cortar o 1º card no hover", async () => {
    const a = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, pode_escrever: true });
    const c = clienteFalso({
      areas: async () => ok([a]),
      cards: async (p: { status: string }) => pagina(p.status === "backlog" ? [card({ titulo: "Primeiro card", status: "backlog" })] : []),
    });
    tela = montar();
    await tela.render(<Quadro cliente={c} usuarioId={EU} />);
    const colBacklog = tela.caixa.querySelector("#coluna-backlog .overflow-y-auto");
    expect(colBacklog?.className).toContain("pt-1");
    expect(tela.caixa.querySelector("style")).toBeNull();
  });

  it("\"+ Nova demanda\" da sidebar abre o Novo card no Quadro e consome o pedido", async () => {
    const a = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true, pode_escrever: true });
    const c = clienteFalso({ areas: async () => ok([a]), cards: async () => pagina([]) });
    const consumido = vi.fn();
    tela = montar();
    await tela.render(<Quadro cliente={c} usuarioId={EU} abrirNovoNaCarga aoConsumirAbrirNovo={consumido} />);
    await esperar();
    expect(consumido).toHaveBeenCalled();
    expect(document.querySelector("[role='dialog'], dialog[open]")?.textContent).toContain("Novo card");
  });

  it("tela inicial renderiza apenas MalhaCanvas (sem grade CSS duplicada), rotador sem CLS e entrada horizontal sem style=", () => {
    const html = renderToString(<Tela estado={{ tipo: "sem_sessao" }} />);
    expect(html).toContain("<canvas");
    expect(html).not.toMatch(/class="[^"]*\bmalha\b/);
    expect(html).toContain("rotador-frase");
    expect(html).toContain("entrada-horizontal");
    expect(html).not.toContain("style=");
  });

  it("Cronograma > Semana formata período compacto e legível", () => {
    expect(tituloCurtoDaJanela({ a: 2026, m: 11, d: 4 }, "semana")).toEqual({ principal: "30 nov – 6 dez", ano: "2026" });
    expect(tituloCurtoDaJanela({ a: 2026, m: 11, d: 9 }, "semana")).toEqual({ principal: "7 – 13 dez", ano: "2026" });
    expect(tituloCurtoDaJanela({ a: 2026, m: 11, d: 30 }, "semana")).toEqual({
      principal: "28 dez 2026 – 3 jan 2027",
      ano: "",
    });
    expect(tituloCurtoDaJanela({ a: 2026, m: 11, d: 4 }, "mes")).toEqual({ principal: "dezembro", ano: "2026" });
  });
});
