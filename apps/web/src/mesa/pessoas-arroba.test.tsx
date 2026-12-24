// @vitest-environment happy-dom
// Ajustes finos do PR #58: várias pessoas marcadas num card (seletor e "@"), a menção como pílula, "Ser chamado como"
// e o convite de cada pessoa marcada na criação do card.
import { afterEach, describe, expect, it, vi } from "vitest";

import { MencaoPilula, TextoComMencoes } from "../components/ui/mencao";
import { ProvedorAvisos } from "../components/ui/toast";
import { conferirChamado, comoChamar } from "../perfil/regras";
import { filtrarMencionaveis } from "./mencoes";
import type { Mencionavel } from "./api";
import { MAX_MARCADAS, MarcarPessoas, convidarMarcadas, marcarPessoa } from "./MarcarPessoas";
import { NovoCard } from "./NovoCard";
import {
  AREA_ATEND,
  ESTAGIARIA,
  EU,
  area,
  botao,
  card,
  clicar,
  clienteFalso,
  digitar,
  escolherNoCombobox,
  falha,
  montar,
  ok,
  dicaDe,
} from "./teste-apoio";

let tela: ReturnType<typeof montar>;
afterEach(() => tela?.desmontar());

const pessoa = (id: string, nome: string, handle: string | null = null, chamado: string | null = null): Mencionavel => ({
  id,
  nome,
  avatar_versao: null,
  handle,
  chamado_como: chamado,
});

describe("menção como pílula", () => {
  it("desenha cada @handle conhecido como pílula, com o nome completo na dica, e deixa o resto como texto", async () => {
    tela = montar();
    await tela.render(
      <TextoComMencoes
        texto={"Falar com @mari.souza e @guilherme.delage hoje.\n@desconhecido fica solto"}
        pessoas={[pessoa("1", "Mariana Souza", "mari.souza"), pessoa("2", "Guilherme Delage", "guilherme.delage")]}
      />,
    );
    const pilulas = [...tela.caixa.querySelectorAll<HTMLElement>("[data-mencao]")];
    expect(pilulas.map((p) => p.textContent)).toEqual(["@mari.souza", "@guilherme.delage"]);
    expect(await dicaDe(pilulas[0])).toBe("Mariana Souza");
    expect(await dicaDe(pilulas[1])).toBe("Guilherme Delage");
    expect(pilulas[0]?.className).toContain("bg-etiqueta-azul");
    expect(pilulas[0]?.className).toContain("text-sobre-etiqueta-azul");
    expect(tela.caixa.textContent).toContain("@desconhecido fica solto");
    expect(tela.caixa.querySelector("style")).toBeNull();
    expect(tela.caixa.innerHTML).not.toContain("style=");
  });

  it("a pílula sozinha leva o nome na dica", async () => {
    tela = montar();
    await tela.render(<MencaoPilula texto="@ana" nome="Ana Maria" />);
    expect(await dicaDe(tela.caixa.querySelector("[data-mencao]"))).toBe("Ana Maria");
  });
});

describe("busca do @ por 'ser chamado como'", () => {
  it("acha a pessoa pelo apelido, pelo nome ou pelo handle", () => {
    const lista = [pessoa("1", "Mariana Souza", "mari.souza", "Mari"), pessoa("2", "Pedro Lima", "pedro.lima")];
    expect(filtrarMencionaveis(lista, "mari").map((p) => p.id)).toEqual(["1"]);
    expect(filtrarMencionaveis(lista, "lima").map((p) => p.id)).toEqual(["2"]);
    expect(filtrarMencionaveis(lista, "pedro.l").map((p) => p.id)).toEqual(["2"]);
  });
});

describe("ser chamado como", () => {
  it("usa o apelido; sem ele, o primeiro nome", () => {
    expect(comoChamar({ nome: "Guilherme Delage", chamado_como: "Gui" })).toBe("Gui");
    expect(comoChamar({ nome: "Guilherme Delage", chamado_como: null })).toBe("Guilherme");
    expect(comoChamar({ nome: "Guilherme Delage" })).toBe("Guilherme");
    expect(comoChamar({ nome: "Guilherme Delage", chamado_como: "  " })).toBe("Guilherme");
  });

  it.each(["Mari", "Zé", "João Pedro", "", "   "])("%j é aceito", (t) => expect(conferirChamado(t)).toBeNull());
  it.each(["M", "Mari2", "1Mari", "x".repeat(31), "Ma\u200bri"])("%j é recusado", (t) =>
    expect(conferirChamado(t)).toBe("chamado_como_invalido"),
  );
});

describe("marcar várias pessoas", () => {
  it("junta sem repetir e para em 20", () => {
    const a = pessoa("1", "Ana");
    expect(marcarPessoa([a], a)).toHaveLength(1);
    const cheia = Array.from({ length: MAX_MARCADAS }, (_, i) => pessoa(String(i), `P${i}`));
    expect(marcarPessoa(cheia, pessoa("x", "Extra"))).toHaveLength(MAX_MARCADAS);
  });

  it("o seletor acrescenta uma por vez, mostra as marcadas e deixa tirar", async () => {
    const mudou = vi.fn();
    const todas = [pessoa("1", "Ana Souza", "ana.souza"), pessoa("2", "Bia Lima", "bia.lima")];
    tela = montar();
    await tela.render(<MarcarPessoas id="mp" pessoas={todas} marcadas={[todas[0] as Mencionavel]} aoMudar={mudou} />);
    expect(tela.caixa.querySelector("ul[aria-label='Pessoas marcadas']")?.textContent).toContain("@ana.souza");
    await clicar(botao(tela.caixa, "Tirar Ana Souza"));
    expect(mudou).toHaveBeenLastCalledWith([]);
    await escolherNoCombobox("mp", "Bia Lima @bia.lima");
    expect(mudou).toHaveBeenLastCalledWith([todas[0], todas[1]]);
  });

  it("convida cada marcada, conta as falhas e trata 409 como já resolvido", async () => {
    const convidar = vi.fn(async (_c: string, alvo: { usuario_id: string }) =>
      alvo.usuario_id === "a" ? ok({}) : alvo.usuario_id === "b" ? falha(409, "ja_convidado") : falha(404, "nao_encontrado"),
    );
    const r = await convidarMarcadas(convidar, "card", [pessoa("a", "A"), pessoa("b", "B"), pessoa("c", "C")]);
    expect(r).toEqual({ feitos: 2, falhas: 1 });
    expect(convidar).toHaveBeenCalledTimes(3);
  });
});

describe("Novo card do Flow30 com várias pessoas marcadas", () => {
  const membros = [
    { id: EU, nome: "Coordenadora Atend.", avatar_versao: null, handle: "coordenadora.atend", papel_na_area: "coordenador", chefia: false },
    { id: ESTAGIARIA, nome: "Estagiária Atend.", avatar_versao: null, handle: "estagiaria.atend", papel_na_area: "estagiario", chefia: false },
  ];
  const ATEND = area({ id: AREA_ATEND, codigo: "atendimento", nome: "Atendimento", membro: true });

  it("convida cada pessoa marcada depois de criar o card", async () => {
    const criado = card({ id: "c0000000-0000-4000-8000-0000000000c1" });
    const cliente = clienteFalso({
      criar: async () => ok(criado),
      convidar: async () => ok({}),
    });
    const aoCriar = vi.fn();
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <NovoCard cliente={cliente} area={ATEND} membros={membros} aoFechar={() => undefined} aoCriar={aoCriar} />
      </ProvedorAvisos>,
    );
    await digitar(document.getElementById("nc-titulo"), "Com gente marcada");
    await digitar(document.getElementById("nc-rotina"), "rotina");
    await escolherNoCombobox("nc-marcadas", "Estagiária Atend. @estagiaria.atend");
    await escolherNoCombobox("nc-marcadas", "Coordenadora Atend. @coordenadora.atend");
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.convidar).toHaveBeenCalledTimes(2);
    expect(cliente.convidar).toHaveBeenCalledWith(criado.id, { usuario_id: ESTAGIARIA });
    expect(cliente.convidar).toHaveBeenCalledWith(criado.id, { usuario_id: EU });
    expect(aoCriar).toHaveBeenCalledWith(criado);
  });

  it("card restrito não convida ninguém", async () => {
    const cliente = clienteFalso({ criar: async () => ok(card()), convidar: async () => ok({}) });
    tela = montar();
    await tela.render(
      <ProvedorAvisos>
        <NovoCard cliente={cliente} area={ATEND} membros={membros} aoFechar={() => undefined} aoCriar={() => undefined} />
      </ProvedorAvisos>,
    );
    await digitar(document.getElementById("nc-titulo"), "Restrito");
    await digitar(document.getElementById("nc-rotina"), "rotina");
    await escolherNoCombobox("nc-marcadas", "Estagiária Atend. @estagiaria.atend");
    await digitar(document.getElementById("nc-confidencialidade"), "restrito");
    await clicar(botao(document.body, "Criar card"));
    expect(cliente.convidar).not.toHaveBeenCalled();
  });
});
