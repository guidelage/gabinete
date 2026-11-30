import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Estado } from "./api";
import { Button } from "./components/ui/button";
import { Tela } from "./Tela";

// Acha o primeiro Button na árvore devolvida pela Tela (sem DOM: o Vitest roda em node). Procura nos filhos e nas
// ações do Card, sem renderizar.
type PropsBotao = { onClick?: () => void; disabled?: boolean };
function botao(no: ReactNode): ReactElement<PropsBotao> | null {
  if (Array.isArray(no)) {
    for (const filho of no) {
      const achado = botao(filho as ReactNode);
      if (achado) return achado;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode; acoes?: ReactNode }>(no)) return null;
  if (no.type === Button) return no as ReactElement<PropsBotao>;
  return botao(no.props.acoes) ?? botao(no.props.children);
}

const CHEFIA: Estado = {
  tipo: "autenticado",
  usuario: { id: "u2", nome: "Chefia Teste", areas: ["chefia"], papeis: ["chefia"] },
};

describe("Tela", () => {
  it("autenticado mostra nome, áreas e papéis", () => {
    const html = renderToString(
      <Tela
        estado={{ tipo: "autenticado", usuario: { id: "u2", nome: "Chefia Teste", areas: ["chefia"], papeis: ["chefia"] } }}
      />,
    );
    expect(html).toContain("Quem sou eu");
    expect(html).toContain("Chefia Teste");
    expect(html).toMatch(/<li><span[^>]*>Chefia<\/span><\/li>/);
  });

  it("autenticado sem papel global diz 'Nenhum'", () => {
    const html = renderToString(
      <Tela estado={{ tipo: "autenticado", usuario: { id: "u5", nome: "E", areas: ["atendimento"], papeis: [] } }} />,
    );
    expect(html).toMatch(/<li><span[^>]*>Atendimento<\/span><\/li>/);
    expect(html).toContain("Nenhum");
  });

  it("sem sessão: Entrar é um link para /auth/login na mesma origem, e não há formulário de senha", () => {
    const html = renderToString(<Tela estado={{ tipo: "sem_sessao" }} />);
    expect(html).toContain("Não há sessão ativa.");
    expect(html).toMatch(/<a class="[^"]*" href="\/auth\/login">(<svg[^>]*>.*?<\/svg>)?Entrar com a conta do gabinete<\/a>/);
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("Quem sou eu");
    expect(html).not.toContain("role=\"alert\"");
  });

  it("volta do login com falha mostra um aviso sem dizer o motivo", () => {
    const falhou = renderToString(<Tela estado={{ tipo: "sem_sessao" }} aviso="falhou" />);
    expect(falhou).toContain("Não foi possível entrar.");
    const fora = renderToString(<Tela estado={{ tipo: "sem_sessao" }} aviso="indisponivel" />);
    expect(fora).toContain("O provedor de identidade não respondeu.");
  });

  it("autenticado tem o botão Sair, que chama aoSair", () => {
    let chamou = 0;
    const b = botao(Tela({ estado: CHEFIA, aoSair: () => (chamou += 1) }));
    expect(b).not.toBeNull();
    expect(b?.props.disabled).toBe(false);
    b?.props.onClick?.();
    expect(chamou).toBe(1);
    expect(renderToString(<Tela estado={CHEFIA} aoSair={() => undefined} />)).toMatch(/<button[^>]*>(<svg[^>]*>.*?<\/svg>)?Sair<\/button>/);
  });

  it("enquanto sai, o botão fica desligado e diz Saindo…", () => {
    const html = renderToString(<Tela estado={CHEFIA} aoSair={() => undefined} saindo />);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>(<svg[^>]*>.*?<\/svg>)?Saindo…<\/button>/);
  });

  it("nada é renderizado com style inline (a CSP bloquearia)", () => {
    const estados: Estado[] = [
      { tipo: "carregando" },
      { tipo: "sem_sessao" },
      { tipo: "erro" },
      { tipo: "autenticado", usuario: { id: "x", nome: "X", areas: ["chefia"], papeis: ["auditor"] } },
    ];
    for (const estado of estados) {
      expect(renderToString(<Tela estado={estado} aviso="falhou" />)).not.toContain("style=");
    }
  });
});
