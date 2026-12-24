// @vitest-environment happy-dom
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import type { TipoCard } from "./api";
import { criarCliente, ehTipoCard } from "./api";
import { DetalheCard } from "./DetalheCard";
import { ItemCard } from "./ItemCard";
import { NovoCard } from "./NovoCard";
import { PrazosCard } from "./PrazosCard";
import { urlSegura } from "./regras";
import { SeloSla } from "./SeloSla";
import {
  AREA_ATEND,
  EU,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  digitar,
  montar,
  ok,
  opcoesDe,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true });
const TIPOS: TipoCard[] = [
  {
    id: "d0000000-0000-4000-8000-000000000001",
    nome: "Demanda de cidadão",
    exige_revisao: true,
    primeira_acao_du: 2,
    conclusao_du: 10,
    sla_observacao: "obs",
  },
  {
    id: "d0000000-0000-4000-8000-000000000002",
    nome: "Evento",
    exige_revisao: false,
    primeira_acao_du: null,
    conclusao_du: null,
    sla_observacao: null,
  },
];

describe("selo do SLA", () => {
  it("no prazo e sem SLA não desenham nada: o cartão continua limpo", () => {
    expect(renderToString(<SeloSla sla_situacao="no_prazo" sla_relogio="conclusao" sla_vence_em="2026-05-18" sla_primeira_acao_vence_em={null} />)).toBe("");
    expect(renderToString(<SeloSla sla_situacao={null} sla_relogio={null} sla_vence_em={null} sla_primeira_acao_vence_em={null} />)).toBe("");
  });

  it("atenção da primeira ação: rótulo curto, cor amarela com texto azul e frase completa para o leitor", () => {
    const html = renderToString(
      <SeloSla sla_situacao="atencao" sla_relogio="primeira_acao" sla_vence_em="2026-05-18" sla_primeira_acao_vence_em="2026-05-06" />,
    );
    expect(html).toContain("1ª ação");
    expect(html).toContain("Atenção");
    expect(html).toContain("bg-destaque");
    expect(html).toContain("text-sobre-destaque");
    expect(html).toContain("Prazo da 1ª ação: atenção, vence em 06/05/2026");
    expect(html).not.toContain("style=");
  });

  it("estourado da conclusão e pausado", () => {
    const estourado = renderToString(
      <SeloSla sla_situacao="estourado" sla_relogio="conclusao" sla_vence_em="2026-05-18" sla_primeira_acao_vence_em="2026-05-06" />,
    );
    expect(estourado).toContain("bg-perigo-suave");
    expect(estourado).toContain("Prazo de conclusão: atrasado, vence em 18/05/2026");
    const pausado = renderToString(
      <SeloSla sla_situacao="pausado" sla_relogio="conclusao" sla_vence_em="2026-05-18" sla_primeira_acao_vence_em={null} />,
    );
    expect(pausado).toContain("Pausado");
    expect(pausado).toContain("aguardando terceiro");
  });

  it("o cartão mostra o selo só quando pede atenção", () => {
    const comSelo = renderToString(
      <ItemCard card={card({ sla_situacao: "estourado", sla_relogio: "conclusao", sla_vence_em: "2026-05-18" })} aoAbrir={() => undefined} />,
    );
    const semSelo = renderToString(
      <ItemCard card={card({ sla_situacao: "no_prazo", sla_relogio: "conclusao", sla_vence_em: "2026-05-18" })} aoAbrir={() => undefined} />,
    );
    expect(comSelo).toContain("Atrasado");
    expect(semSelo).not.toContain("No prazo");
    expect(semSelo).not.toContain("Prazo ·");
  });
});

describe("link da base legal", () => {
  it("só https vira link", () => {
    expect(urlSegura("https://www.planalto.gov.br/ccivil_03/leis/l0662.htm")).toBe(
      "https://www.planalto.gov.br/ccivil_03/leis/l0662.htm",
    );
    for (const ruim of ["http://exemplo.invalid", "javascript:alert(1)", "data:text/html,x", "texto solto", "https://", "", null, undefined]) {
      expect(urlSegura(ruim)).toBeNull();
    }
  });
});

describe("bloco Prazos do detalhe", () => {
  it("prazo externo com base legal e link https em nova aba, sem dar acesso à janela de origem", () => {
    const html = renderToString(
      <PrazosCard
        card={card({
          prazo_externo: "2026-05-15",
          prazo_externo_base_legal: "Base legal de teste, art. 1º",
          prazo_externo_url: "https://exemplo.invalid/lei",
        })}
      />,
    );
    expect(html).toMatch(/<a href="https:\/\/exemplo\.invalid\/lei" target="_blank" rel="noopener noreferrer"/);
    expect(html).toContain("15/05/2026");
    expect(html).toContain("Base legal de teste, art. 1º");
    expect(html).toContain("(abre em nova aba)");
    expect(html).not.toContain("style=");
  });

  it("URL que não é https não vira link: fica só o texto", () => {
    const html = renderToString(
      <PrazosCard
        card={card({ prazo_externo: "2026-05-15", prazo_externo_base_legal: "Base", prazo_externo_url: "javascript:alert(1)" })}
      />,
    );
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Base");
  });

  it("SLA completo: primeira ação feita com atraso, conclusão com pausa e calendário provisório", () => {
    const html = renderToString(
      <PrazosCard
        card={card({
          status: "em_andamento",
          sla_situacao: "no_prazo",
          sla_relogio: "conclusao",
          sla_primeira_acao_vence_em: "2026-05-06",
          sla_primeira_acao_em: "2026-05-07T18:00:00+00:00",
          sla_primeira_acao_resultado: "estourado",
          sla_vence_em: "2026-05-20",
          sla_pausado_du: 2,
          sla_observacao: "Proposta interna",
          sla_calendario_confirmado: false,
        })}
      />,
    );
    expect(html).toMatch(/Conclusão(<!-- -->)?: (<!-- -->)?No prazo/);
    expect(html).toContain("cumprida com atraso");
    expect(html).toContain("20/05/2026");
    expect(html.replaceAll("<!-- -->", "")).toContain("+2 dias úteis de pausa");
    expect(html).toContain("Calendário provisório");
    expect(html).toContain("Proposta interna");
  });

  it("card sem SLA e sem prazo externo diz isso com todas as letras", () => {
    const html = renderToString(<PrazosCard card={card()} />);
    expect(html).toContain("Sem prazo automático");
    expect(html).toContain("Sem prazo externo.");
  });

  it("cancelado antes da primeira ação: ela fica encerrada, não pendente", () => {
    const html = renderToString(
      <PrazosCard
        card={card({
          status: "cancelado",
          sla_primeira_acao_vence_em: "2026-05-06",
          sla_primeira_acao_resultado: "cancelado",
          sla_vence_em: "2026-05-18",
          sla_resultado: "cancelado",
        })}
      />,
    );
    expect(html).toContain("encerrada pelo cancelamento");
    expect(html).not.toContain("Atrasado");
  });
});

describe("Novo card com tipo", () => {
  it("lista os tipos da área, explica o SLA e manda o tipo escolhido", async () => {
    const cliente = clienteFalso({ tipos: async () => ok(TIPOS) });
    tela = montar();
    await tela.render(<NovoCard cliente={cliente} area={ATEND} membros={[]} aoFechar={() => undefined} aoCriar={() => undefined} />);
    const select = document.querySelector("#nc-tipo");
    expect((await opcoesDe(select)).map((o) => o.texto)).toEqual(["Sem tipo (sem prazo automático)", "Demanda de cidadão", "Evento"]);
    expect(document.getElementById("nc-tipo-dica")?.textContent).toBe("Sem tipo, o card não tem prazo automático.");
    await digitar(select, TIPOS[0]?.id ?? "");
    expect(document.getElementById("nc-tipo-dica")?.textContent).toContain("1ª ação em 2, conclusão em 10");
    await digitar(select, TIPOS[1]?.id ?? "");
    expect(document.getElementById("nc-tipo-dica")?.textContent).toBe("Este tipo não tem prazo automático definido.");
    await digitar(select, TIPOS[0]?.id ?? "");
    await digitar(document.getElementById("nc-titulo"), "Card com SLA");
    await digitar(document.getElementById("nc-rotina"), "rotina");
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.criar).toHaveBeenCalledWith(expect.objectContaining({ tipo_demanda_id: TIPOS[0]?.id }));
  });

  it("sem tipo, manda null", async () => {
    const cliente = clienteFalso({ tipos: async () => ok(TIPOS) });
    tela = montar();
    await tela.render(<NovoCard cliente={cliente} area={ATEND} membros={[]} aoFechar={() => undefined} aoCriar={() => undefined} />);
    await digitar(document.getElementById("nc-titulo"), "Sem tipo");
    await digitar(document.getElementById("nc-rotina"), "rotina");
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.criar).toHaveBeenCalledWith(expect.objectContaining({ tipo_demanda_id: null }));
  });
});

describe("cliente: tipos da área", () => {
  it("pede /mesa/areas/{id}/tipos e confere o formato", async () => {
    const urls: string[] = [];
    const c = criarCliente((async (url: string | URL | Request) => {
      urls.push(String(url));
      return new Response(JSON.stringify(TIPOS), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch);
    expect(await c.tipos("a/1")).toEqual({ ok: true, dados: TIPOS });
    expect(urls).toEqual(["/mesa/areas/a%2F1/tipos"]);
    expect(ehTipoCard({ ...TIPOS[0], conclusao_du: "10" })).toBe(false);
  });
});

describe("histórico", () => {
  it("evento gravado pelo banco, sem autor, aparece como feito pelo sistema", async () => {
    const c = card({
      historico: [
        { de: null, para: "a_fazer", quem: null, quem_nome: null, quem_avatar_versao: null, quando: "2026-11-30T12:00:00+00:00", motivo: null },
        {
          de: "a_fazer",
          para: "em_andamento",
          quem: EU,
          quem_nome: "Coordenadora Atend.",
          quem_avatar_versao: null,
          quando: "2026-11-30T13:00:00+00:00",
          motivo: null,
        },
      ],
    });
    const cliente = clienteFalso({ card: async () => ok(c) });
    tela = montar();
    await tela.render(<DetalheCard cliente={cliente} cardId={c.id} areas={[ATEND]} usuarioId={EU} aoFechar={() => undefined} aoMudar={() => undefined} />);
    const historico = document.querySelector("section[aria-labelledby='t-historico']")?.textContent ?? "";
    expect(historico).toContain("Criado em A fazer, pelo sistema");
    expect(historico).toContain("A fazer → Em andamento, por Você");
    expect(historico).not.toContain("Sem responsável");
  });
});
