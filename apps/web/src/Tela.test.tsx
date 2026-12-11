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

/** Os campos de perfil que `/me` sempre traz (sem nome de exibição, sem foto e sem página de conta no IdP). */
const BASE_PERFIL = { nome_exibicao: null, handle: "usuario.teste", avatar_versao: null, url_conta: null };

const CHEFIA: Estado = {
  tipo: "autenticado",
  usuario: { ...BASE_PERFIL, id: "u2", nome: "Chefia Teste", nome_institucional: "Chefia Teste", areas: ["chefia"], papeis: ["chefia"] },
};

describe("Tela", () => {
  it("autenticado não desenha tela própria: a conta (nome, @handle, áreas e papéis) mora no Perfil", () => {
    expect(renderToString(<Tela estado={CHEFIA} />)).toBe("");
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
    expect(falhou).toContain("Não conseguimos concluir a entrada.");
    const fora = renderToString(<Tela estado={{ tipo: "sem_sessao" }} aviso="indisponivel" />);
    expect(fora).toContain("O serviço de login não respondeu agora.");
  });

  it("login: falha mostra 'Tentar novamente' no lugar do botão de entrada, em português, e os selos de segurança", () => {
    const html = renderToString(<Tela estado={{ tipo: "sem_sessao" }} aviso="falhou" />);
    expect(html).toContain("Tentar novamente");
    expect(html).not.toContain("Entrar com a conta do gabinete");
    expect(html).toContain("Sessão protegida · Cookie HttpOnly · Proteção CSRF");
    expect(html).not.toMatch(/Erro HTTP|500/);
  });

  it("login: erro de servidor explica em português, oferece 'Tentar novamente' e não mostra código cru", () => {
    const html = renderToString(<Tela estado={{ tipo: "erro" }} />);
    expect(html).toContain("Não conseguimos falar com o servidor agora.");
    expect(html).toContain("Tentar novamente");
    expect(html).toContain("Sessão protegida");
    expect(html).not.toMatch(/Erro HTTP|HTTP 5/);
  });

  it("login: o estado de carregamento é um esqueleto limpo, sem texto de erro nem botão", () => {
    const html = renderToString(<Tela estado={{ tipo: "carregando" }} />);
    expect(html).not.toContain("Tentar novamente");
    expect(html).not.toContain("role=\"alert\"");
  });

  it("autenticado não repete o Sair: ele fica só no menu da conta, no cabeçalho", () => {
    expect(botao(Tela({ estado: CHEFIA }))).toBeNull();
    expect(renderToString(<Tela estado={CHEFIA} />)).not.toContain("Sair");
  });

  it("nenhum <style> nem <script> inline no HTML renderizado (ADR 0014: style-src-elem 'self', script-src 'self')", () => {
    const estados: Estado[] = [
      { tipo: "carregando" },
      { tipo: "sem_sessao" },
      { tipo: "erro" },
      { tipo: "autenticado", usuario: { ...BASE_PERFIL, id: "x", nome: "X", nome_institucional: "X", areas: ["chefia"], papeis: ["auditor"] } },
    ];
    for (const estado of estados) {
      const html = renderToString(<Tela estado={estado} aviso="falhou" />);
      expect(html).not.toMatch(/<style[\s>]/i);
      expect(html).not.toMatch(/<script[\s>]/i);
    }
  });
});
