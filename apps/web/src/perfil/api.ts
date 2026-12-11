// Cliente de /perfil e do endereço da foto (PR #33, ADR 0007), na mesma origem. Quem pode o quê decide o banco: cada pessoa
// altera só o próprio perfil (o id sai da sessão, nunca do corpo). Aqui há só o formato da entrada, a checagem do formato
// da resposta e o código de erro fixo.

import { ehVersaoDeFotoOuNula, pedir, type Buscar } from "../mesa/api";
import { ehEscolha, ehPaleta, type Escolha, type Paleta } from "../tema";

/** A aparência guardada no banco (migration 0034): o modo e a paleta que a pessoa escolheu por último, em qualquer aparelho. */
export interface Aparencia {
  tema_preferido: Escolha | null;
  paleta_preferida: Paleta | null;
}

export function ehAparencia(v: unknown): v is Aparencia {
  if (typeof v !== "object" || v === null) return false;
  const a = v as Record<string, unknown>;
  return (a.tema_preferido === null || ehEscolha(a.tema_preferido)) && (a.paleta_preferida === null || ehPaleta(a.paleta_preferida));
}

/** O que `PATCH /perfil`, `PUT /perfil/avatar` e `DELETE /perfil/avatar` devolvem (e o que `/me` traz de nome e foto). */
export interface Perfil {
  /** O nome que aparece em todo lugar: o de exibição, ou o institucional quando não há escolha. */
  nome: string;
  nome_institucional: string;
  nome_exibicao: string | null;
  /** O @handle único da pessoa (migration 0024). */
  handle: string;
  /** Como a pessoa quer ser chamada (migration 0037): saudação, menções e listas. Nulo = sem escolha. */
  chamado_como?: string | null;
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
    typeof p.handle === "string" &&
    (p.chamado_como === undefined || p.chamado_como === null || typeof p.chamado_como === "string") &&
    ehVersaoDeFotoOuNula(p.avatar_versao)
  );
}

/** O perfil com as preferências da migration 0041 (o que `PATCH /perfil` devolve). */
export interface PerfilComPreferencias extends Perfil {
  telefone_pessoal: string | null;
  assinatura_mensagem: string | null;
  /** Só PREFERÊNCIA gravada: o sistema não envia WhatsApp na Onda 0 (ADR 0010). */
  aviso_whatsapp_urgente: boolean;
  animacoes_ativas: boolean;
}

/** `GET /perfil`: o perfil completo da própria pessoa, com o e-mail de login e os papéis. */
export interface PerfilCompleto extends PerfilComPreferencias {
  email: string | null;
  papeis: string[];
}

export function ehPerfilComPreferencias(v: unknown): v is PerfilComPreferencias {
  if (!ehPerfil(v)) return false;
  const p = v as unknown as Record<string, unknown>;
  return (
    (p.telefone_pessoal === null || typeof p.telefone_pessoal === "string") &&
    (p.assinatura_mensagem === null || typeof p.assinatura_mensagem === "string") &&
    typeof p.aviso_whatsapp_urgente === "boolean" &&
    typeof p.animacoes_ativas === "boolean"
  );
}

export function ehPerfilCompleto(v: unknown): v is PerfilCompleto {
  if (!ehPerfilComPreferencias(v)) return false;
  const p = v as unknown as Record<string, unknown>;
  return (p.email === null || typeof p.email === "string") && Array.isArray(p.papeis) && p.papeis.every((x) => typeof x === "string");
}

/** O que `PATCH /perfil` aceita das preferências (nulo ou vazio limpa telefone e assinatura). */
export interface PreferenciasDoPerfil {
  telefone_pessoal?: string | null;
  assinatura_mensagem?: string | null;
  aviso_whatsapp_urgente?: boolean;
  animacoes_ativas?: boolean;
}

/** O backup é um download por NAVEGAÇÃO na mesma origem (`<a href download>`): sem URL temporária de arquivo (a CSP não a permite). */
export const URL_DO_BACKUP = "/perfil/backup-unidade.json";

/** Motivos da remoção de foto pela chefia (lista fechada, ADR 0011): só o código vai para a auditoria. */
export const MOTIVOS_DE_MODERACAO = ["conteudo_inadequado", "nao_e_a_pessoa", "pedido_da_pessoa", "outro"] as const;
export type MotivoDeModeracao = (typeof MOTIVOS_DE_MODERACAO)[number];

/** Quem tem foto hoje, para a chefia moderar: só id, nome e a versão da foto (nunca e-mail nem o arquivo). */
export interface FotoDaEquipe {
  id: string;
  nome: string;
  avatar_versao: number;
}

export function ehFotoDaEquipe(v: unknown): v is FotoDaEquipe {
  if (typeof v !== "object" || v === null) return false;
  const f = v as Record<string, unknown>;
  return typeof f.id === "string" && typeof f.nome === "string" && ehVersaoDeFotoOuNula(f.avatar_versao) && f.avatar_versao !== null;
}

const ehListaDeFotos = (v: unknown): v is FotoDaEquipe[] => Array.isArray(v) && v.every(ehFotoDaEquipe);
const ehRemocao = (v: unknown): v is { removida: boolean } =>
  typeof v === "object" && v !== null && typeof (v as Record<string, unknown>).removida === "boolean";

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
    /** "Ser chamado como": nulo (ou vazio) limpa e a tela volta ao primeiro nome. */
    alterarChamadoComo: (chamado: string | null) =>
      pedir(buscar, "/perfil", ehPerfil, { metodo: "PATCH", corpo: { chamado_como: chamado } }),
    /** O perfil completo (telefone, assinatura, interruptores, e-mail de login e papéis). */
    perfilCompleto: () => pedir(buscar, "/perfil", ehPerfilCompleto),
    /** Telefone, assinatura, aviso urgente e animações: só a própria pessoa, só o que foi enviado muda. */
    salvarPreferenciasDoPerfil: (corpo: PreferenciasDoPerfil) =>
      pedir(buscar, "/perfil", ehPerfilComPreferencias, { metodo: "PATCH", corpo }),
    /** Troca o @handle (o servidor normaliza e confere formato, reservados, unicidade, 3 trocas em 30 dias e reserva). */
    alterarHandle: (handle: string) => pedir(buscar, "/perfil", ehPerfil, { metodo: "PATCH", corpo: { handle } }),
    /** O corpo é o próprio arquivo (PNG, JPEG ou WebP, até 2 MiB); a API recorta, recodifica e confere o conteúdo. */
    enviarFoto: (arquivo: File) =>
      pedir(buscar, "/perfil/avatar", ehPerfil, { metodo: "PUT", arquivo, semNomeDoArquivo: true }),
    removerFoto: () => pedir(buscar, "/perfil/avatar", ehPerfil, { metodo: "DELETE" }),
    /** Só a chefia (o banco decide; os outros papéis recebem 403 auditado). */
    fotosDaEquipe: () => pedir(buscar, "/perfil/fotos-da-equipe", ehListaDeFotos),
    /** A chefia remove a foto de OUTRA pessoa, com o motivo da lista fechada. `removida` é false se a pessoa já não tinha foto. */
    moderarFoto: (usuarioId: string, motivo: MotivoDeModeracao) =>
      pedir(buscar, `/pessoas/${encodeURIComponent(usuarioId)}/avatar/moderar`, ehRemocao, { metodo: "POST", corpo: { motivo } }),
    /** Guarda o modo e/ou a paleta (só valores das listas fechadas; o servidor recusa o resto). */
    salvarAparencia: (corpo: { tema?: Escolha; paleta?: Paleta }) =>
      pedir(buscar, "/perfil/aparencia", ehAparencia, { metodo: "PUT", corpo }),
    /** A matriz tipo x canal e o silêncio da própria pessoa (padrões do banco quando nada foi gravado). */
    preferencias: () => pedir(buscar, "/perfil/preferencias", ehPreferencias),
    salvarPreferencias: (novas: Preferencias) =>
      pedir(buscar, "/perfil/preferencias", ehPreferencias, { metodo: "PUT", corpo: novas }),
  };
}

export type ClientePerfil = ReturnType<typeof criarClientePerfil>;
