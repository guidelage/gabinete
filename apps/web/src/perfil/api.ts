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

/** Os tipos de aviso e os canais (ADR 0010). O resumo diário só existe por e-mail. */
export const TIPOS_DE_AVISO = [
  "atribuicao",
  "mencao",
  "comentario",
  "status",
  "sla_atencao",
  "sla_estourado",
  "resumo_diario",
] as const;
export type TipoDeAviso = (typeof TIPOS_DE_AVISO)[number];
export type CanalDeAviso = "sininho" | "email";

export interface PreferenciaDeAviso {
  tipo: TipoDeAviso;
  canal: CanalDeAviso;
  ativo: boolean;
}

/** Horários em "HH:MM", de São Paulo. */
export interface Silencio {
  inicio: string;
  fim: string;
  furar_se_urgente: boolean;
  resumo_hora: string;
  resumo_so_dias_uteis: boolean;
}

export interface Preferencias {
  preferencias: PreferenciaDeAviso[];
  silencio: Silencio;
}

const HORA = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

function ehPreferenciaDeAviso(v: unknown): v is PreferenciaDeAviso {
  if (typeof v !== "object" || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    (TIPOS_DE_AVISO as readonly unknown[]).includes(p.tipo) &&
    (p.canal === "sininho" || p.canal === "email") &&
    typeof p.ativo === "boolean"
  );
}

export function ehPreferencias(v: unknown): v is Preferencias {
  if (typeof v !== "object" || v === null) return false;
  const { preferencias, silencio } = v as Record<string, unknown>;
  if (!Array.isArray(preferencias) || !preferencias.every(ehPreferenciaDeAviso)) return false;
  if (typeof silencio !== "object" || silencio === null) return false;
  const s = silencio as Record<string, unknown>;
  return (
    typeof s.inicio === "string" &&
    HORA.test(s.inicio) &&
    typeof s.fim === "string" &&
    HORA.test(s.fim) &&
    typeof s.furar_se_urgente === "boolean" &&
    typeof s.resumo_hora === "string" &&
    HORA.test(s.resumo_hora) &&
    typeof s.resumo_so_dias_uteis === "boolean"
  );
}

/** Horário "HH:MM" válido (o `<input type="time">` devolve vazio quando a pessoa apaga). */
export const ehHora = (v: string): boolean => HORA.test(v);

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
    /** A matriz tipo x canal e o silêncio da própria pessoa (padrões do banco quando nada foi gravado). */
    preferencias: () => pedir(buscar, "/perfil/preferencias", ehPreferencias),
    salvarPreferencias: (novas: Preferencias) =>
      pedir(buscar, "/perfil/preferencias", ehPreferencias, { metodo: "PUT", corpo: novas }),
  };
}

export type ClientePerfil = ReturnType<typeof criarClientePerfil>;
