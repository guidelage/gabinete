// @vitest-environment happy-dom
// Achados do /code-review do PR #104: a largura da pílula vai no invólucro, sem dicas empilhadas nem Tab dentro de botão.
import { afterEach, describe, expect, it, vi } from "vitest";

import { EtiquetaPilula } from "./EtiquetaPilula";
import { EtiquetasCard } from "./EtiquetasCard";
import { KpisArea } from "./KpisArea";
import { AREA_ATEND, clienteFalso, dicaDe, etiqueta, falha, montar, noCard } from "./teste-apoio";

let tela: ReturnType<typeof montar> | undefined;
afterEach(() => {
  tela?.desmontar();
  tela = undefined;
});

const oficio = () => noCard(etiqueta({ nome: "Ofício" }));

describe("EtiquetaPilula", () => {
  it("a largura do chamador vale no invólucro da dica; a pílula de dentro só se limita a ele", async () => {
    tela = montar();
    await tela.render(<EtiquetaPilula etiqueta={oficio()} compacta className="max-w-[45%] shrink" />);
    const involucro = tela.caixa.firstElementChild as HTMLElement;
    const pilula = involucro.firstElementChild as HTMLElement;
    expect(involucro.className).toContain("max-w-[45%]");
    expect(involucro.className).toContain("shrink");
    expect(pilula.className).toContain("max-w-full");
    expect(pilula.className).not.toContain("max-w-[45%]");
    expect(await dicaDe(pilula)).toBe("Ofício");
  });

  it("no detalhe do card, a dica fica só no nome: o botão de remover não mostra dois balões", async () => {
    tela = montar();
    await tela.render(
      <EtiquetasCard cliente={clienteFalso()} cardId="c1" areaId={AREA_ATEND} iniciais={[oficio()]} podeEditar aoMudar={vi.fn()} />,
    );
    const remover = tela.caixa.querySelector("button[aria-label='Remover etiqueta: Ofício']") as HTMLElement;
    expect(await dicaDe(remover)).toBe("Remover etiqueta");
    await dicaDe(remover); // a primeira dica já fechou
    const nome = [...tela.caixa.querySelectorAll("span")].find((s) => s.className === "truncate") as HTMLElement;
    expect(await dicaDe(nome)).toBe("Ofício");
    // Nenhum ancestral do botão, além do invólucro dele, é gatilho de dica.
    expect(nome.parentElement?.contains(remover)).toBe(false);
  });
});

describe("KpisArea", () => {
  it("número que falhou: a explicação vai no botão (dica em volta e sr-only), sem Tab dentro dele", async () => {
    tela = montar();
    const cliente = clienteFalso({ resumo: vi.fn(async () => falha(500, "http_500")) });
    await tela.render(<KpisArea cliente={cliente} areaId={AREA_ATEND} recarga={0} liberado ligados={new Set()} aoAlternar={vi.fn()} />);
    const botoes = [...tela.caixa.querySelectorAll("button")];
    expect(botoes).toHaveLength(4);
    for (const b of botoes) {
      expect(b.querySelector("[tabindex]")).toBeNull();
      expect(b.textContent).toContain("Não foi possível carregar este número");
    }
    expect(await dicaDe(botoes[0])).toBe("Não foi possível carregar este número");
  });
});
