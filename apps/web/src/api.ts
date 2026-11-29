// Acesso à API do BFF, na mesma origem. A sessão é o cookie __Host-gabinete_sessao (HttpOnly): o JavaScript não lê
// nem guarda token nenhum, e nada vai para localStorage ou sessionStorage.

export interface Usuario {
  id: string;
  nome: string;
  areas: string[];
  papeis: string[];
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
  return typeof u.id === "string" && typeof u.nome === "string" && ehListaDeTexto(u.areas) && ehListaDeTexto(u.papeis);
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
