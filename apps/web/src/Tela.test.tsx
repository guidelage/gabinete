import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Estado } from "./api";
import { Tela } from "./Tela";

describe("Tela", () => {
  it("autenticado mostra nome, áreas e papéis", () => {
    const html = renderToString(
      <Tela
        estado={{ tipo: "autenticado", usuario: { id: "u2", nome: "Chefia Teste", areas: ["chefia"], papeis: ["chefia"] } }}
      />,
    );
    expect(html).toContain("Quem sou eu");
    expect(html).toContain("Chefia Teste");
    expect(html).toContain("<li>Chefia</li>");
  });

  it("autenticado sem papel global diz 'Nenhum'", () => {
    const html = renderToString(
      <Tela estado={{ tipo: "autenticado", usuario: { id: "u5", nome: "E", areas: ["atendimento"], papeis: [] } }} />,
    );
    expect(html).toContain("<li>Atendimento</li>");
    expect(html).toContain("Nenhum");
  });

  it("sem sessão mostra a entrada, com o botão de login ainda desligado (sem login falso)", () => {
    const html = renderToString(<Tela estado={{ tipo: "sem_sessao" }} />);
    expect(html).toContain("Não há sessão ativa.");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Entrar com a conta do gabinete<\/button>/);
    expect(html).not.toContain("Quem sou eu");
  });

  it("nada é renderizado com style inline (a CSP bloquearia)", () => {
    const estados: Estado[] = [
      { tipo: "carregando" },
      { tipo: "sem_sessao" },
      { tipo: "erro" },
      { tipo: "autenticado", usuario: { id: "x", nome: "X", areas: ["chefia"], papeis: ["auditor"] } },
    ];
    for (const estado of estados) {
      expect(renderToString(<Tela estado={estado} />)).not.toContain("style=");
    }
  });
});
