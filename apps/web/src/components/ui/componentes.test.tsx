import { Columns3, ListTodo, Palette } from "lucide-react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Badge } from "./badge";
import { Button, ButtonLink } from "./button";
import { Card } from "./card";
import { Input } from "./input";
import { Label } from "./label";
import { Separator } from "./separator";
import { Shell } from "./shell";

// O contrato de cada primitiva (docs/design/COMPONENTES.md), conferido no HTML que o React gera.
describe("primitivas", () => {
  it("Button é <button type=button> por padrão e aceita submit só se pedido", () => {
    expect(renderToString(<Button>Ok</Button>)).toMatch(/^<button type="button" class="[^"]+">Ok<\/button>$/);
    expect(renderToString(<Button type="submit">Ok</Button>)).toContain('type="submit"');
    expect(renderToString(<Button disabled>Ok</Button>)).toContain('disabled=""');
  });

  it("variantes saem só dos tokens", () => {
    const primaria = renderToString(<Button variante="primaria">Ok</Button>);
    expect(primaria).toContain("bg-primaria");
    expect(primaria).toContain("text-sobre-primaria");
    // tailwind-merge: a classe de quem usa vence a da variante, sem as duas juntas.
    const trocada = renderToString(
      <Button variante="primaria" className="bg-superficie">
        Ok
      </Button>,
    );
    expect(trocada).toContain("bg-superficie");
    expect(trocada).not.toContain("bg-primaria");
  });

  it("ButtonLink é um <a href> (navegação), não um botão", () => {
    const html = renderToString(<ButtonLink href="/auth/login">Entrar</ButtonLink>);
    expect(html).toMatch(/^<a class="[^"]+" href="\/auth\/login">Entrar<\/a>$/);
  });

  it("Badge destaque é amarelo com texto azul-marinho", () => {
    const html = renderToString(<Badge variante="destaque">Novo</Badge>);
    expect(html).toContain("bg-destaque");
    expect(html).toContain("text-sobre-destaque");
    expect(html).toContain("tabular-nums");
  });

  it("Card com título vira seção nomeada pelo <h2>", () => {
    const html = renderToString(<Card titulo="Quem sou eu">x</Card>);
    const id = /<h2 id="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`<section aria-labelledby="${id}"`);
    expect(renderToString(<Card>x</Card>)).not.toContain("aria-labelledby");
  });

  it("Input e Label: rótulo ligado ao campo, borda de campo e erro por aria-invalid", () => {
    const html = renderToString(
      <>
        <Label htmlFor="nome">Nome</Label>
        <Input id="nome" aria-invalid aria-describedby="nome-erro" />
      </>,
    );
    expect(html).toMatch(/<label class="[^"]*" for="nome">Nome<\/label>/);
    expect(html).toMatch(/<input type="text" class="[^"]*border-borda-campo[^"]*aria-invalid:border-perigo/);
    expect(html).toContain('aria-describedby="nome-erro"');
  });

  it("Separator: <hr> na horizontal, role=separator na vertical, none quando decorativo", () => {
    expect(renderToString(<Separator />)).toMatch(/^<hr class="[^"]+"\/>$/);
    expect(renderToString(<Separator decorativo />)).toContain('role="none"');
    const vertical = renderToString(<Separator orientacao="vertical" />);
    expect(vertical).toContain('role="separator"');
    expect(vertical).toContain('aria-orientation="vertical"');
  });

  it("Shell: pular para o conteúdo é o primeiro link e aponta para o <main>", () => {
    const html = renderToString(
      <Shell temaEfetivo="claro" aoAlternarTema={() => undefined}>
        conteúdo
      </Shell>,
    );
    expect(html.indexOf('href="#conteudo"')).toBeLessThan(html.indexOf("<header"));
    expect(html).toMatch(/<main id="conteudo" tabindex="-1"/);
    expect(html).toContain('aria-label="Alternar para tema escuro"');
  });

  it("Shell: sem sessão não há menu lateral; com itens, o menu é <nav> com aria-current na página atual", () => {
    const sem = renderToString(
      <Shell temaEfetivo="claro" aoAlternarTema={() => undefined}>
        x
      </Shell>,
    );
    expect(sem).not.toContain('aria-label="Principal"');
    expect(sem).not.toContain("<aside");
    const com = renderToString(
      <Shell
        temaEfetivo="claro"
        aoAlternarTema={() => undefined}
        itensFlow={[
          { rotulo: "Quadro", href: "#/mesa", atual: false, icone: Columns3 },
          { rotulo: "Minha fila", href: "#/fila", atual: true, icone: ListTodo },
        ]}
        areas={[
          { rotulo: "Chefia", atual: true, aoClicar: () => undefined },
          { rotulo: "Atendimento", aoClicar: () => undefined },
        ]}
        configuracoes={[{ rotulo: "Temas", icone: Palette, aoClicar: () => undefined }]}
      >
        x
      </Shell>,
    );
    expect(com).toContain('<nav id="');
    expect(com).toContain('aria-label="Principal"');
    expect(com).toMatch(/<a href="#\/fila" aria-current="page"[^>]*>/);
    expect(com).toMatch(/<a href="#\/mesa" class="[^"]*">/);
    // O menu é só do Flow30: nenhum módulo morto "Em breve" (eles ficam no seletor de módulos, ao lado do logotipo).
    expect(com).not.toContain("Em breve");
    expect(com).not.toContain("aria-disabled");
    expect(com).not.toContain("Quem sou eu");
    // Áreas e configurações são botões (trocar de área não navega), e a área em uso leva aria-current.
    expect(com).toMatch(/<button type="button" aria-current="true"[^>]*>.*Chefia/);
    expect(com).toContain("Atendimento");
    expect(com).toContain('aria-label="Configurações do quadro"');
    expect(com).toContain("Temas");
    expect(com).toContain('aria-label="Módulos do Base30"');
  });

  it("nenhuma primitiva gera style inline", () => {
    const tudo = renderToString(
      <Shell temaEfetivo="escuro" aoAlternarTema={() => undefined}>
        <Card titulo="t" sobretitulo="s" acoes={<Badge>b</Badge>}>
          <Button variante="perigo">x</Button>
          <ButtonLink href="/">y</ButtonLink>
          <Label htmlFor="c">c</Label>
          <Input id="c" />
          <Separator />
          <Separator orientacao="vertical" />
        </Card>
      </Shell>,
    );
    expect(tudo).not.toContain("style=");
  });
});
