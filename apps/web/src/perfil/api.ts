// Cliente de /perfil e do endereço da foto (PR #33, ADR 0007), na mesma origem. Quem pode o quê decide o banco: cada pessoa
// altera só o próprio perfil (o id sai da sessão, nunca do corpo). Aqui há só o formato da entrada, a checagem do formato
// da resposta e o código de erro fixo.

import { ehVersaoDeFotoOuNula, pedir, type Buscar } from "../mesa/api";

/** O que `PATCH /perfil`, `PUT /perfil/avatar` e `DELETE /perfil/avatar` devolvem (e o que `/me` traz de nome e foto). */
export interface Perfil {
  /** O nome que aparece em todo lugar: o de exibição, ou o institucional quando não há escolha. */
  nome: string;
  nome_institucional: string;
  nome_exibicao: string | null;
  /** Versão da foto (nulo = sem foto). Entra na URL: trocar ou remover nunca reaproveita o cache anterior. */
  avatar_versao: number | null;
}

export function ehPerfil(v: unknown): v is Perfil {
  if (typeof v !== "object" || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.nome === "string" &&
    typeof p.nome_institucional === "string" &&
    (p.nome_exibicao === null || typeof p.nome_exibicao === "string") &&
    ehVersaoDeFotoOuNula(p.avatar_versao)
  );
}

/**
 * Endereço da foto no BFF, na mesma origem (a CSP `img-src 'self'` não muda; nada de blob: nem data:). A versão faz
 * parte da URL: o navegador guarda cada versão por muito tempo, e uma foto nova é sempre uma URL nova.
 */
export function urlDoAvatar(usuarioId: string, versao: number): string {
  return `/pessoas/${encodeURIComponent(usuarioId)}/avatar?v=${versao}`;
}

export function criarClientePerfil(buscar: Buscar = fetch) {
  return {
    /** Nulo (ou vazio) limpa o nome de exibição e volta ao institucional. */
    alterarNome: (nomeExibicao: string | null) =>
      pedir(buscar, "/perfil", ehPerfil, { metodo: "PATCH", corpo: { nome_exibicao: nomeExibicao } }),
    /** O corpo é o próprio arquivo (PNG, JPEG ou WebP, até 2 MiB); a API recorta, recodifica e confere o conteúdo. */
    enviarFoto: (arquivo: File) =>
      pedir(buscar, "/perfil/avatar", ehPerfil, { metodo: "PUT", arquivo, semNomeDoArquivo: true }),
    removerFoto: () => pedir(buscar, "/perfil/avatar", ehPerfil, { metodo: "DELETE" }),
  };
}

export type ClientePerfil = ReturnType<typeof criarClientePerfil>;
