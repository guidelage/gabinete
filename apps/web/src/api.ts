// Acesso à API do BFF, na mesma origem. A sessão é o cookie __Host-gabinete_sessao (HttpOnly): o JavaScript não lê
// nem guarda token nenhum, e nada vai para localStorage ou sessionStorage.

import { ehVersaoDeFotoOuNula } from "./mesa/api";
import { ehEscolha, ehPaleta, type Escolha, type Paleta } from "./tema";

export interface Usuario {
  id: string;
  /** O nome que aparece em todo lugar: o de exibição, ou o institucional quando não há escolha (resolvido no banco). */
  nome: string;
  nome_institucional: string;
  nome_exibicao: string | null;
  /** O @handle único da pessoa (menções): nasce automático (nome.sobrenome) e ela pode trocar. */
  handle: string;
  /** Como a pessoa quer ser chamada (migration 0037); nulo = sem escolha (vale o primeiro nome). */
  chamado_como?: string | null;
  /** Versão da foto (nulo = sem foto). Entra na URL da foto: foto nova é URL nova. */
  avatar_versao: number | null;
  areas: string[];
  papeis: string[];
  /** Página de conta no IdP (senha e passkey), de `GABINETE_IDP_URL_CONTA`; nulo no Dex local. Só https. */
  url_conta: string | null;
  /** O modo e a paleta que a pessoa escolheu por último, guardados no banco (migration 0034); nulo = nunca escolheu. */
  tema_preferido?: Escolha | null;
  paleta_preferida?: Paleta | null;
  /** Movimento da interface ligado (migration 0041; padrão verdadeiro). Desligado, tudo aparece na hora. */
  animacoes_ativas?: boolean;
}

/** O `reducedMotion` do `MotionConfig` global: animações desligadas no Meu Perfil valem "sempre reduzido"; ligadas, segue o sistema. */
export function modoDeMovimento(usuario: Pick<Usuario, "animacoes_ativas">): "always" | "user" {
  return usuario.animacoes_ativas === false ? "always" : "user";
}

export type Estado =
  | { tipo: "carregando" }
  | { tipo: "autenticado"; usuario: Usuario }
  | { tipo: "sem_sessao" }
  | { tipo: "erro" };

function ehListaDeTexto(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function ehUsuario(v: unknown): v is Usuario {
  if (typeof v !== "object" || v === null) return false;
  const u = v as Record<string, unknown>;
  return (
    typeof u.id === "string" &&
    typeof u.nome === "string" &&
    typeof u.nome_institucional === "string" &&
    (u.nome_exibicao === null || typeof u.nome_exibicao === "string") &&
    typeof u.handle === "string" &&
    (u.chamado_como === undefined || u.chamado_como === null || typeof u.chamado_como === "string") &&
    ehVersaoDeFotoOuNula(u.avatar_versao) &&
    ehListaDeTexto(u.areas) &&
    ehListaDeTexto(u.papeis) &&
    (u.url_conta === null || typeof u.url_conta === "string") &&
    (u.tema_preferido === undefined || u.tema_preferido === null || ehEscolha(u.tema_preferido)) &&
    (u.paleta_preferida === undefined || u.paleta_preferida === null || ehPaleta(u.paleta_preferida)) &&
    (u.animacoes_ativas === undefined || typeof u.animacoes_ativas === "boolean")
  );
}

export async function buscarUsuario(buscar: typeof fetch = fetch): Promise<Estado> {
  try {
    const r = await buscar("/me", {
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (r.status === 401) return { tipo: "sem_sessao" };
    if (!r.ok) return { tipo: "erro" };
    const corpo: unknown = await r.json();
    return ehUsuario(corpo) ? { tipo: "autenticado", usuario: corpo } : { tipo: "erro" };
  } catch {
    return { tipo: "erro" };
  }
}

export type Saida = { tipo: "ok"; destino: string } | { tipo: "erro" };

// Para onde o navegador vai depois do logout: "/" (logout só local) ou o end_session_endpoint do IdP, que o BFF tirou
// do discovery. Qualquer outra coisa (javascript:, data:, caminho relativo estranho) é recusada.
function destinoSeguro(v: unknown): string | null {
  if (v === "/") return "/";
  if (typeof v !== "string") return null;
  try {
    const url = new URL(v);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

// Logout: POST na mesma origem (o navegador manda Sec-Fetch-Site: same-origin, que a guarda de CSRF exige). O BFF
// revoga a sessão no servidor, apaga o cookie e manda Clear-Site-Data.
export async function sair(buscar: typeof fetch = fetch): Promise<Saida> {
  try {
    const r = await buscar("/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!r.ok) return { tipo: "erro" };
    const corpo: unknown = await r.json();
    const destino =
      typeof corpo === "object" && corpo !== null ? destinoSeguro((corpo as Record<string, unknown>).redirecionar) : null;
    return destino === null ? { tipo: "erro" } : { tipo: "ok", destino };
  } catch {
    return { tipo: "erro" };
  }
}

export type Aviso = "falhou" | "indisponivel" | null;

// O BFF volta do callback com ?login=falhou ou ?login=indisponivel, sem dizer o motivo (ele fica na auditoria).
export function avisoDoLogin(busca: string): Aviso {
  const valor = new URLSearchParams(busca).get("login");
  return valor === "falhou" || valor === "indisponivel" ? valor : null;
}
