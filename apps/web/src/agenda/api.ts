// Cliente da Agenda da equipe (`/agenda/*`, migration 0041) e da conexão Google (`/integracoes/google/*`, ADR 0017), na
// mesma origem. Quem vê e quem altera cada compromisso é o banco (RLS); aqui há só o formato da resposta e o código de
// erro fixo. Token do Google nunca chega ao navegador: a conexão é uma navegação de página inteira e o status só diz
// se há conexão e qual conta.

import { pedir, type Buscar } from "../mesa/api";

export const CATEGORIAS = ["reuniao", "treinamento", "plantao", "folga", "externo", "outro"] as const;
export type Categoria = (typeof CATEGORIAS)[number];
/** Classificação institucional (Cockpit Executivo); `Categoria` acima é o tipo operacional do calendário. */
export const CATEGORIAS_ATIVIDADE = [
  "agenda_politica",
  "reuniao_tecnica_externa",
  "reuniao_tecnica_interna",
  "evento_palestra",
  "imprensa",
  "fiscalizacao",
  "audiencia_publica",
  "podcast",
  "solenidade",
  "outros",
] as const;
export type CategoriaAtividade = (typeof CATEGORIAS_ATIVIDADE)[number];
export type Escopo = "pessoal" | "equipe";
export type RespostaConvite = "pendente" | "confirmado" | "recusado";
export type MeetStatus = "gerado" | "falhou" | "nao_solicitado";

export interface Participante {
  id: string;
  nome: string;
  resposta: RespostaConvite;
}

export interface Compromisso {
  id: string;
  titulo: string;
  descricao: string | null;
  categoria: Categoria;
  categoria_atividade: CategoriaAtividade;
  escopo: Escopo;
  area_id: string | null;
  inicio_em: string;
  fim_em: string;
  dia_inteiro: boolean;
  local_texto: string | null;
  link_meet: string | null;
  google: boolean;
  criado_por: string;
  criado_por_nome: string;
  pode_editar: boolean;
  /** Nulo: não sou convidado (criei ou é da equipe). */
  minha_resposta: RespostaConvite | null;
  participantes: Participante[];
  meu: boolean;
}

export interface Kpis {
  compromissos: number;
  horas_reuniao: number;
  treinamentos: number;
  folgas_ferias: number;
  aguardando_resposta: number;
}

export interface FaixaLivre {
  hora: string;
  livre: boolean;
}

export interface SemanaDaAgenda {
  inicio: string;
  fim: string;
  dias: string[];
  hoje: string;
  compromissos: Compromisso[];
  kpis: Kpis;
  kpis_meus: Kpis;
  horarios: { dia: string; faixas: FaixaLivre[] };
  /** Contagem por categoria institucional (tudo o que a pessoa vê na semana). */
  resumo_atividades?: Record<CategoriaAtividade, number>;
}

export interface PessoaConvidavel {
  id: string;
  nome: string;
  handle: string | null;
  avatar_versao: number | null;
}

export interface CompromissoNovo {
  titulo: string;
  descricao?: string | null;
  categoria: Categoria;
  categoria_atividade?: CategoriaAtividade;
  escopo: Escopo;
  inicio_em: string;
  fim_em: string;
  dia_inteiro: boolean;
  local_texto?: string | null;
  participantes: string[];
  gerar_meet: boolean;
}

export type CompromissoMudanca = Partial<CompromissoNovo>;

export interface EstadoGoogle {
  disponivel: boolean;
  conectado: boolean;
  email_google: string | null;
  conectado_em: string | null;
}

// --- Escala por regra (migration 0042) ----------------------------------------------------------------------------------
// A escala NÃO é compromisso: é uma regra por pessoa (recorrente por dias da semana, ou pontual/período), resolvida no banco
// (pontual vence recorrente). Dias da semana em ISO: 1 = segunda ... 7 = domingo.

export const TIPOS_ESCALA = ["gabinete", "home_office", "plantao", "evento", "ferias", "folga"] as const;
export type TipoEscala = (typeof TIPOS_ESCALA)[number];

export interface RegraEscala {
  id: string;
  tipo: TipoEscala;
  recorrente: boolean;
  dias_semana: number[] | null;
  data_inicio: string;
  data_fim: string;
  observacao: string | null;
  ativa: boolean;
  dias_restantes: number;
}

export interface DiaDaEscala {
  dia: string;
  tipo: TipoEscala | null;
  origem: "excecao" | "recorrente" | null;
  regra_id: string | null;
}

export interface VigenciaDaEscala {
  regra_id: string;
  data_fim: string;
  dias_restantes: number;
  vence_em_breve: boolean;
}

export interface PessoaDaEscala {
  id: string;
  nome: string;
  handle: string | null;
  avatar_versao: number | null;
  pode_gerir: boolean;
  dias: DiaDaEscala[];
  vigencia: VigenciaDaEscala | null;
  regras: RegraEscala[];
}

export interface EscalaDaSemana {
  inicio: string;
  fim: string;
  dias: string[];
  hoje: string;
  pode_gerir: boolean;
  pessoas: PessoaDaEscala[];
}

export interface RegraNova {
  tipo: TipoEscala;
  recorrente: boolean;
  dias_semana?: number[];
  data_inicio: string;
  data_fim: string;
  observacao?: string | null;
}

export type RegraMudanca = Partial<Pick<RegraNova, "tipo" | "data_inicio" | "data_fim" | "observacao"> & { dias_semana: number[] }>;

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const ehTexto = (v: unknown): v is string => typeof v === "string";
const ehTextoOuNulo = (v: unknown): v is string | null => v === null || typeof v === "string";
const ehNumero = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const RESPOSTAS: readonly unknown[] = ["pendente", "confirmado", "recusado"];

function ehParticipante(v: unknown): v is Participante {
  return ehObjeto(v) && ehTexto(v.id) && ehTexto(v.nome) && RESPOSTAS.includes(v.resposta);
}

export function ehCompromisso(v: unknown): v is Compromisso {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.titulo) &&
    ehTextoOuNulo(v.descricao) &&
    (CATEGORIAS as readonly unknown[]).includes(v.categoria) &&
    (CATEGORIAS_ATIVIDADE as readonly unknown[]).includes(v.categoria_atividade) &&
    (v.escopo === "pessoal" || v.escopo === "equipe") &&
    ehTexto(v.inicio_em) &&
    ehTexto(v.fim_em) &&
    typeof v.dia_inteiro === "boolean" &&
    ehTextoOuNulo(v.local_texto) &&
    ehTextoOuNulo(v.link_meet) &&
    typeof v.google === "boolean" &&
    ehTexto(v.criado_por) &&
    ehTexto(v.criado_por_nome) &&
    typeof v.pode_editar === "boolean" &&
    (v.minha_resposta === null || RESPOSTAS.includes(v.minha_resposta)) &&
    Array.isArray(v.participantes) &&
    v.participantes.every(ehParticipante) &&
    typeof v.meu === "boolean"
  );
}

function ehKpis(v: unknown): v is Kpis {
  return (
    ehObjeto(v) &&
    ehNumero(v.compromissos) &&
    ehNumero(v.horas_reuniao) &&
    ehNumero(v.treinamentos) &&
    ehNumero(v.folgas_ferias) &&
    ehNumero(v.aguardando_resposta)
  );
}

function ehSemana(v: unknown): v is SemanaDaAgenda {
  if (!ehObjeto(v) || !ehObjeto(v.horarios)) return false;
  return (
    ehTexto(v.inicio) &&
    ehTexto(v.fim) &&
    ehTexto(v.hoje) &&
    Array.isArray(v.dias) &&
    v.dias.length === 7 &&
    v.dias.every(ehTexto) &&
    Array.isArray(v.compromissos) &&
    v.compromissos.every(ehCompromisso) &&
    ehKpis(v.kpis) &&
    ehKpis(v.kpis_meus) &&
    ehTexto(v.horarios.dia) &&
    Array.isArray(v.horarios.faixas) &&
    v.horarios.faixas.every((f) => ehObjeto(f) && ehTexto(f.hora) && typeof f.livre === "boolean")
  );
}

function ehListaDePessoas(v: unknown): v is PessoaConvidavel[] {
  return (
    Array.isArray(v) &&
    v.every((p) => ehObjeto(p) && ehTexto(p.id) && ehTexto(p.nome) && ehTextoOuNulo(p.handle))
  );
}

function ehCompromissoComMeet(v: unknown): v is Compromisso & { meet_status: MeetStatus } {
  return ehCompromisso(v) && ["gerado", "falhou", "nao_solicitado"].includes((v as unknown as Record<string, unknown>).meet_status as string);
}


function ehEstadoGoogle(v: unknown): v is EstadoGoogle {
  return (
    ehObjeto(v) &&
    typeof v.disponivel === "boolean" &&
    typeof v.conectado === "boolean" &&
    ehTextoOuNulo(v.email_google) &&
    ehTextoOuNulo(v.conectado_em)
  );
}

function ehDesconexao(v: unknown): v is { conectado: boolean } {
  return ehObjeto(v) && typeof v.conectado === "boolean";
}

const ehTipoEscala = (v: unknown): v is TipoEscala => (TIPOS_ESCALA as readonly unknown[]).includes(v);

export function ehRegraEscala(v: unknown): v is RegraEscala {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTipoEscala(v.tipo) &&
    typeof v.recorrente === "boolean" &&
    (v.dias_semana === null || (Array.isArray(v.dias_semana) && v.dias_semana.every((d) => ehNumero(d) && d >= 1 && d <= 7))) &&
    ehTexto(v.data_inicio) &&
    ehTexto(v.data_fim) &&
    ehTextoOuNulo(v.observacao) &&
    typeof v.ativa === "boolean" &&
    ehNumero(v.dias_restantes)
  );
}

function ehDiaDaEscala(v: unknown): v is DiaDaEscala {
  return (
    ehObjeto(v) &&
    ehTexto(v.dia) &&
    (v.tipo === null || ehTipoEscala(v.tipo)) &&
    (v.origem === null || v.origem === "excecao" || v.origem === "recorrente") &&
    ehTextoOuNulo(v.regra_id)
  );
}

function ehPessoaDaEscala(v: unknown): v is PessoaDaEscala {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.nome) &&
    ehTextoOuNulo(v.handle) &&
    (v.avatar_versao === null || ehNumero(v.avatar_versao)) &&
    typeof v.pode_gerir === "boolean" &&
    Array.isArray(v.dias) &&
    v.dias.length === 7 &&
    v.dias.every(ehDiaDaEscala) &&
    (v.vigencia === null ||
      (ehObjeto(v.vigencia) && ehTexto(v.vigencia.regra_id) && ehTexto(v.vigencia.data_fim) && ehNumero(v.vigencia.dias_restantes) && typeof v.vigencia.vence_em_breve === "boolean")) &&
    Array.isArray(v.regras) &&
    v.regras.every(ehRegraEscala)
  );
}

function ehEscala(v: unknown): v is EscalaDaSemana {
  return (
    ehObjeto(v) &&
    ehTexto(v.inicio) &&
    ehTexto(v.fim) &&
    ehTexto(v.hoje) &&
    Array.isArray(v.dias) &&
    v.dias.length === 7 &&
    v.dias.every(ehTexto) &&
    typeof v.pode_gerir === "boolean" &&
    Array.isArray(v.pessoas) &&
    v.pessoas.every(ehPessoaDaEscala)
  );
}

function ehRegrasCriadas(v: unknown): v is { regras: RegraEscala[] } {
  return ehObjeto(v) && Array.isArray(v.regras) && v.regras.every(ehRegraEscala);
}

const seg = encodeURIComponent;

export function criarClienteAgenda(buscar: Buscar = fetch) {
  return {
    semana: (inicio?: string, dia?: string) => {
      const q = new URLSearchParams();
      if (inicio) q.set("inicio", inicio);
      if (dia) q.set("dia", dia);
      const texto = q.toString();
      return pedir(buscar, `/agenda/semana${texto ? `?${texto}` : ""}`, ehSemana);
    },
    pessoas: () => pedir(buscar, "/agenda/pessoas", ehListaDePessoas),
    criar: (corpo: CompromissoNovo) =>
      pedir(buscar, "/agenda/compromissos", ehCompromissoComMeet, { metodo: "POST", corpo }),
    editar: (id: string, corpo: CompromissoMudanca) =>
      pedir(buscar, `/agenda/compromissos/${seg(id)}`, ehCompromissoComMeet, { metodo: "PATCH", corpo }),
    cancelar: async (id: string) => {
      try {
        const r = await buscar(`/agenda/compromissos/${seg(id)}`, {
          method: "DELETE",
          credentials: "same-origin",
          cache: "no-store",
        });
        if (r.ok) return { ok: true as const, dados: null };
        const corpo: unknown = await r.json().catch(() => null);
        const codigo = ehObjeto(corpo) && ehTexto(corpo.detail) ? corpo.detail : `http_${r.status}`;
        return { ok: false as const, status: r.status, codigo };
      } catch {
        return { ok: false as const, status: 0, codigo: "sem_conexao" };
      }
    },
    responder: (id: string, resposta: "confirmado" | "recusado") =>
      pedir(buscar, `/agenda/compromissos/${seg(id)}/responder`, ehCompromisso, { metodo: "POST", corpo: { resposta } }),
    /** Escala por regra: matriz resolvida (pontual > recorrente), vigência e regras de quem a pessoa pode gerir. */
    escala: (inicio?: string) => pedir(buscar, `/agenda/escala${inicio ? `?inicio=${seg(inicio)}` : ""}`, ehEscala),
    /** Lança 1 a 7 regras de UMA pessoa; o banco manda um único aviso ao Sininho dela. */
    escalaCriar: (usuarioId: string, regras: RegraNova[]) =>
      pedir(buscar, "/agenda/escala", ehRegrasCriadas, { metodo: "POST", corpo: { usuario_id: usuarioId, regras } }),
    /** Edita ou renova (`data_fim`) uma regra. */
    escalaEditar: (id: string, corpo: RegraMudanca) => pedir(buscar, `/agenda/escala/${seg(id)}`, ehRegraEscala, { metodo: "PATCH", corpo }),
    escalaEncerrar: async (id: string) => {
      try {
        const r = await buscar(`/agenda/escala/${seg(id)}`, { method: "DELETE", credentials: "same-origin", cache: "no-store" });
        if (r.ok) return { ok: true as const, dados: null };
        const corpo: unknown = await r.json().catch(() => null);
        const codigo = ehObjeto(corpo) && ehTexto(corpo.detail) ? corpo.detail : `http_${r.status}`;
        return { ok: false as const, status: r.status, codigo };
      } catch {
        return { ok: false as const, status: 0, codigo: "sem_conexao" };
      }
    },
    /** Conexão Google: o status nunca traz token. */
    googleStatus: () => pedir(buscar, "/integracoes/google/status", ehEstadoGoogle),
    googleDesconectar: () => pedir(buscar, "/integracoes/google", ehDesconexao, { metodo: "DELETE" }),
  };
}

export type ClienteAgenda = ReturnType<typeof criarClienteAgenda>;


/** Conectar é navegar (o BFF redireciona ao consentimento do Google): nunca `fetch`. */
export const URL_CONECTAR_GOOGLE = "/integracoes/google/autorizar";
