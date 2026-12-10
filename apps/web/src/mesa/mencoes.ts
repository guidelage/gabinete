// Lógica pura das @menções do comentário (PR #35, ADR 0008; handle no PR #43). Sem React e sem DOM: o que a tela faz com o
// campo, a lista e o destaque está aqui, para o teste cobrir os casos de borda (nome com espaço, handles que começam
// igual, e-mail).
//
// O texto inserido é o "@handle" da pessoa (único, sem espaço, estável). Quem ainda não tem handle (nunca entrou) entra
// pelo "@Nome", como antes. Comentários antigos, com "@Nome" exato, continuam destacados.
//
// Quem é avisado NUNCA vem do texto: a tela guarda o id de cada pessoa escolhida na lista e só o envia se o "@handle" (ou o
// "@Nome") ainda estiver no texto na hora de publicar. O servidor limpa a lista (quem não vê o card, o próprio autor,
// repetidos) e nunca lê o texto para decidir quem avisar (T16).

import { normalizar } from "../components/ui/paleta-comandos";
import type { Mencionavel } from "./api";

export const MAX_MENCOES = 10;
/** O trecho depois do "@" que ainda conta como busca de nome (nomes com espaço cabem; texto corrido não). */
const MAX_CONSULTA = 40;
/** Quantas pessoas a lista mostra de uma vez. */
export const MAX_SUGESTOES = 8;

export interface Gatilho {
  /** Posição do "@" no texto. */
  inicio: number;
  /** O que foi digitado depois do "@" até o cursor (pode ter espaço). */
  consulta: string;
}

/**
 * Há um "@" aberto logo antes do cursor? O "@" precisa estar no começo ou depois de espaço, abre-parêntese ou aspas
 * (e-mail como "ana@exemplo.org" não abre), sem quebra de linha entre ele e o cursor e com até 40 caracteres de busca.
 */
export function gatilhoDeMencao(texto: string, cursor: number): Gatilho | null {
  const fim = Math.min(Math.max(cursor, 0), texto.length);
  for (let i = fim - 1; i >= 0 && fim - i <= MAX_CONSULTA + 1; i -= 1) {
    const c = texto[i];
    if (c === "\n" || c === "\r") return null;
    if (c !== "@") continue;
    const antes = i === 0 ? "" : (texto[i - 1] ?? "");
    if (antes !== "" && !/[\s("'[]/.test(antes)) return null;
    return { inicio: i, consulta: texto.slice(i + 1, fim) };
  }
  return null;
}

/** O que entra no texto depois do "@": o handle, ou o nome para quem ainda não tem um. */
export const alvoDaMencao = (p: Pick<Mencionavel, "nome" | "handle">): string => p.handle ?? p.nome;

/**
 * As pessoas que combinam com o que foi digitado: cada palavra digitada precisa aparecer no nome OU no @handle (sem
 * diferença de maiúscula nem de acento). Quem começa pelo que foi digitado (no nome ou no handle) vem primeiro; empate,
 * ordem alfabética.
 */
export function filtrarMencionaveis(lista: Mencionavel[], consulta: string, excluir?: string): Mencionavel[] {
  const termos = normalizar(consulta).split(/\s+/).filter(Boolean);
  const inicio = normalizar(consulta).trimStart();
  return lista
    .filter((p) => p.id !== excluir)
    .map((p) => ({ p, alvo: normalizar(`${p.nome} ${p.chamado_como ?? ""}`), handle: normalizar(p.handle ?? "") }))
    .filter(({ alvo, handle }) => termos.every((t) => alvo.includes(t) || handle.includes(t)))
    .sort((a, b) => {
      const ai = inicio !== "" && (a.alvo.startsWith(inicio) || a.handle.startsWith(inicio)) ? 0 : 1;
      const bi = inicio !== "" && (b.alvo.startsWith(inicio) || b.handle.startsWith(inicio)) ? 0 : 1;
      return ai - bi || a.alvo.localeCompare(b.alvo, "pt-BR");
    })
    .map(({ p }) => p)
    .slice(0, MAX_SUGESTOES);
}

const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * O "@alvo" (handle ou nome) entra no texto como palavra inteira: não vale colado a letra antes nem a letra depois, e
 * "@ana" não vale dentro de "@ana.silva" nem de "@ana-maria" (um símbolo seguido de letra ou número continua o handle).
 */
function expressao(alvos: readonly string[]): RegExp | null {
  // Do mais longo para o mais curto: "ana.silva" (ou "Ana Paula") tem de ganhar de "ana" quando as duas pessoas existem.
  const ordenados = [...new Set(alvos)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (ordenados.length === 0) return null;
  return new RegExp(
    `(?<![\\p{L}\\p{N}_@])@(?:${ordenados.map(escapar).join("|")})(?![\\p{L}\\p{N}_]|[._-][\\p{L}\\p{N}])`,
    "gu",
  );
}

/** O texto contém "@alvo" (o handle, ou o nome exato como a lista o mostrava)? */
export function contemMencao(texto: string, alvo: string): boolean {
  const re = expressao([alvo]);
  return re !== null && re.test(texto);
}

/**
 * Substitui "@consulta" pelo "@alvo " escolhido (o handle da pessoa) e devolve o texto novo e onde fica o cursor
 * (depois do espaço). Se já houver um espaço logo depois, não põe outro.
 */
export function inserirMencao(
  texto: string,
  gatilho: Gatilho,
  cursor: number,
  alvo: string,
): { texto: string; cursor: number } {
  const depois = texto.slice(cursor);
  const espaco = /^\s/.test(depois) ? "" : " ";
  const novo = `${texto.slice(0, gatilho.inicio)}@${alvo}${espaco}${depois}`;
  // O cursor fica depois do espaço que separa a menção do resto, seja o que entrou agora ou o que já estava lá.
  return { texto: novo, cursor: gatilho.inicio + 1 + alvo.length + 1 };
}

/** A pessoa ainda está no texto? Vale o "@handle" ou o "@Nome" exato (o que a pessoa digitou na mão, como antes). */
const estaNoTexto = (texto: string, p: Mencionavel): boolean =>
  (p.handle !== null && contemMencao(texto, p.handle)) || contemMencao(texto, p.nome);

/** Os ids a enviar: só de quem foi escolhido na lista E ainda aparece como "@handle" (ou "@Nome") no texto. Sem repetir, até 10. */
export function idsMencionados(texto: string, escolhidos: readonly Mencionavel[]): string[] {
  const ids: string[] = [];
  for (const p of escolhidos) {
    if (ids.length >= MAX_MENCOES) break;
    if (!ids.includes(p.id) && estaNoTexto(texto, p)) ids.push(p.id);
  }
  return ids;
}

/** Quantas pessoas diferentes o texto já menciona (para recusar a 11ª antes de enviar). */
export function totalMencionado(texto: string, escolhidos: readonly Mencionavel[]): number {
  return new Set(escolhidos.filter((p) => estaNoTexto(texto, p)).map((p) => p.id)).size;
}

export interface Trecho {
  texto: string;
  mencao: boolean;
}

/**
 * Parte o texto de um comentário em pedaços, destacando cada "@handle" ou "@Nome" que for de uma pessoa conhecida (os
 * comentários antigos têm "@Nome"; os novos, "@handle"). Só enfeite: o destaque não diz quem foi avisado (isso o servidor
 * nunca devolve), só que o alvo está escrito ali.
 */
export function partirPorMencoes(texto: string, alvos: readonly string[]): Trecho[] {
  const re = expressao(alvos);
  if (re === null) return [{ texto, mencao: false }];
  const trechos: Trecho[] = [];
  let ultimo = 0;
  for (const m of texto.matchAll(re)) {
    const i = m.index;
    if (i > ultimo) trechos.push({ texto: texto.slice(ultimo, i), mencao: false });
    trechos.push({ texto: m[0], mencao: true });
    ultimo = i + m[0].length;
  }
  if (ultimo < texto.length) trechos.push({ texto: texto.slice(ultimo), mencao: false });
  return trechos.length > 0 ? trechos : [{ texto, mencao: false }];
}
