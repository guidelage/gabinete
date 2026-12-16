// Apoio dos testes da Agenda (só importado por *.test.tsx): compromisso, semana e cliente falsos.
import { vi } from "vitest";

import { ok } from "../mesa/teste-apoio";
import type { ClienteAgenda, Compromisso, DiaDaEscala, EscalaDaSemana, EstadoGoogle, PessoaDaEscala, RegraEscala, SemanaDaAgenda } from "./api";

export const EU = "00000000-0000-4000-8000-000000000003";
export const OUTRA = "00000000-0000-4000-8000-000000000004";

export function compromisso(parcial: Partial<Compromisso> = {}): Compromisso {
  return {
    id: "c0000000-0000-4000-8000-000000000001",
    titulo: "Reunião de pauta",
    descricao: null,
    categoria: "reuniao",
    categoria_atividade: "agenda_politica",
    escopo: "equipe",
    area_id: null,
    inicio_em: "2026-12-14T12:00:00+00:00", // 09:00 em Brasília
    fim_em: "2026-12-14T13:00:00+00:00",
    dia_inteiro: false,
    local_texto: null,
    link_meet: null,
    google: false,
    criado_por: OUTRA,
    criado_por_nome: "Ana Souza",
    pode_editar: false,
    minha_resposta: null,
    participantes: [],
    meu: false,
    ...parcial,
  };
}

const KPIS = { compromissos: 1, horas_reuniao: 1, treinamentos: 0, folgas_ferias: 0, aguardando_resposta: 0 };
const DIAS = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];

export function semana(compromissos: Compromisso[] = [compromisso()], extra: Partial<SemanaDaAgenda> = {}): SemanaDaAgenda {
  return {
    inicio: "2026-12-14",
    fim: "2026-12-20",
    dias: DIAS,
    hoje: "2026-12-14",
    compromissos,
    kpis: KPIS,
    kpis_meus: { ...KPIS, compromissos: 0 },
    horarios: {
      dia: "2026-12-14",
      faixas: [
        { hora: "08:00", livre: true },
        { hora: "08:30", livre: true },
        { hora: "09:00", livre: false },
        { hora: "09:30", livre: true },
      ],
    },
    ...extra,
  };
}

export const REGRA: RegraEscala = {
  id: "e0000000-0000-4000-8000-000000000001",
  tipo: "gabinete",
  recorrente: true,
  dias_semana: [2, 3, 5],
  data_inicio: "2026-12-01",
  data_fim: "2026-12-24",
  observacao: null,
  ativa: true,
  dias_restantes: 10,
};

const vazio = (dia: string): DiaDaEscala => ({ dia, tipo: null, origem: null, regra_id: null });

/** Ana (gerenciável, escala vence em 10 dias) e Eu (sem escala, não gerenciável): semana de 14 a 20/12/2026. */
export function escalaDaSemana(extra: Partial<EscalaDaSemana> = {}): EscalaDaSemana {
  const dias = DIAS;
  const ana: PessoaDaEscala = {
    id: OUTRA,
    nome: "Ana Souza",
    handle: "ana.souza",
    avatar_versao: null,
    pode_gerir: true,
    dias: dias.map((d, i) =>
      i === 1 || i === 2 || i === 4 ? { dia: d, tipo: "gabinete", origem: "recorrente", regra_id: REGRA.id } : i === 3 ? { dia: d, tipo: "ferias", origem: "excecao", regra_id: "e0000000-0000-4000-8000-000000000002" } : vazio(d),
    ),
    vigencia: { regra_id: REGRA.id, data_fim: "2026-12-24", dias_restantes: 10, vence_em_breve: true },
    regras: [REGRA],
  };
  const eu: PessoaDaEscala = { id: EU, nome: "Eu Mesmo", handle: "eu", avatar_versao: null, pode_gerir: false, dias: dias.map(vazio), vigencia: null, regras: [] };
  return { inicio: "2026-12-14", fim: "2026-12-20", dias, hoje: "2026-12-14", pode_gerir: true, pessoas: [ana, eu], ...extra };
}

export const LOCAL: EstadoGoogle = { disponivel: true, conectado: false, email_google: null, conectado_em: null };
export const CONECTADO: EstadoGoogle = { disponivel: true, conectado: true, email_google: "ana@gmail.example", conectado_em: "2026-12-10T10:00:00+00:00" };

export function clienteFalso(sobrescrever: Partial<Record<keyof ClienteAgenda, unknown>> = {}) {
  return {
    semana: vi.fn(async () => ok(semana())),
    pessoas: vi.fn(async () => ok([{ id: OUTRA, nome: "Ana Souza", handle: "ana.souza", avatar_versao: null }, { id: EU, nome: "Eu Mesmo", handle: "eu", avatar_versao: null }])),
    criar: vi.fn(async () => ok({ ...compromisso(), meet_status: "nao_solicitado" as const })),
    editar: vi.fn(async () => ok({ ...compromisso(), meet_status: "nao_solicitado" as const })),
    cancelar: vi.fn(async () => ({ ok: true as const, dados: null })),
    responder: vi.fn(async () => ok(compromisso({ minha_resposta: "confirmado" }))),
    escala: vi.fn(async () => ok(escalaDaSemana())),
    escalaCriar: vi.fn(async () => ok({ regras: [REGRA] })),
    escalaEditar: vi.fn(async () => ok(REGRA)),
    escalaEncerrar: vi.fn(async () => ({ ok: true as const, dados: null })),
    googleStatus: vi.fn(async () => ok(LOCAL)),
    googleDesconectar: vi.fn(async () => ok({ conectado: false })),
    ...sobrescrever,
  } as unknown as ClienteAgenda & { [K in keyof ClienteAgenda]: ReturnType<typeof vi.fn> };
}

