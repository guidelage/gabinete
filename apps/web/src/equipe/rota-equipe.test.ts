import { describe, expect, it } from "vitest";

import { equipeDoHash, hashDaConversa, hashDaPessoa, hashDoMural, rotaDoHash } from "../rota";

const ID = "00000000-0000-4000-8000-000000000003";

describe("endereços da Equipe", () => {
  it("#/equipe e seus filhos são a rota equipe", () => {
    for (const h of ["#/equipe", "#/equipe/mensagens", hashDaConversa(ID), hashDaPessoa(ID)]) expect(rotaDoHash(h)).toBe("equipe");
  });

  it("devolve a aba, a pessoa do perfil e a conversa pedida", () => {
    expect(equipeDoHash("#/equipe")).toEqual({ aba: "pessoas", pessoaId: null, conversaCom: null });
    expect(equipeDoHash(hashDoMural())).toEqual({ aba: "mensagens", pessoaId: null, conversaCom: null });
    expect(equipeDoHash(hashDaPessoa(ID))).toEqual({ aba: "pessoas", pessoaId: ID, conversaCom: null });
    expect(equipeDoHash(hashDaConversa(ID.toUpperCase()))).toEqual({ aba: "mensagens", pessoaId: null, conversaCom: ID });
  });

  it("id que não é UUID ou caminho estranho não é rota da Equipe", () => {
    for (const h of ["#/equipe/pessoa/lixo", "#/equipe/mensagens/1", "#/equipe/outra", "#/equipe/pessoa/", "#/equipes"]) {
      expect(equipeDoHash(h), h).toBeNull();
    }
    expect(rotaDoHash("#/equipe/pessoa/lixo")).toBeNull();
  });
});
