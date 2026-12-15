// Cliente do Cofre de Integrações, do Agendador interno e do estado do Drive (PR #66, ADR 0018). O servidor NUNCA devolve o
// valor de um segredo: só "configurado", a origem (cofre, env ou nenhuma) e uma máscara com os 4 últimos caracteres. O valor
// digitado vive só no estado do diálogo, em memória, e some ao fechar; nada vai para localStorage nem para o log.

import { pedir, type Buscar } from "../mesa/api";

export type OrigemDaChave = "cofre" | "env" | "nenhuma";
export type IdDoConectorCofre = "google" | "whatsapp" | "ia" | "redes" | "apis_publicas";

export interface CampoDoCofre {
  chave: string;
  rotulo: string;
  dica: string;
  sensivel: boolean;
  configurado: boolean;
  origem: OrigemDaChave;
  mascara: string | null;
  atualizado_em: string | null;
  atualizado_por: { id: string; nome: string } | null;
}
export interface ConectorDoCofre {
  id: IdDoConectorCofre;
  rotulo: string;
  campos: CampoDoCofre[];
}
export interface EstadoDoCofre {
  conectores: ConectorDoCofre[];
  aviso: string | null;
  gerado_em: string;
}

export type IdDaRotina = "coleta_redes" | "coleta_redes_apify" | "radar_rss" | "automacoes_avaliar";
export type StatusDaRotina = "executando" | "ok" | "parcial" | "erro" | "ignorado";
export interface Rotina {
  rotina: IdDaRotina;
  ativo: boolean;
  intervalo_minutos: number;
  ultima_execucao_em: string | null;
  ultimo_status: StatusDaRotina | null;
  ultimo_resumo: string | null;
  proxima_execucao_em: string | null;
  em_execucao: boolean;
  atualizado_em: string;
}
export interface Agendamentos {
  itens: Rotina[];
  relogio_configurado: boolean;
}
export interface ExecucaoDaRotina {
  rotina: IdDaRotina;
  status: StatusDaRotina;
  resumo: string;
}

export interface EstadoDoDrive {
  disponivel: boolean;
  conectado: boolean;
  drive_autorizado: boolean;
  pasta_raiz_configurada: boolean;
  pode_configurar: boolean;
}

/** Endereço que leva ao consentimento do Google COM o Drive (navegação de página inteira; o BFF cuida do `state`). */
export const URL_AUTORIZAR_DRIVE = "/integracoes/google/autorizar?drive=1";

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehCampo = (v: unknown): v is CampoDoCofre =>
  ehObjeto(v) && typeof v.chave === "string" && typeof v.configurado === "boolean" && typeof v.origem === "string" && typeof v.sensivel === "boolean";
const ehEstadoCofre = (v: unknown): v is EstadoDoCofre =>
  ehObjeto(v) && Array.isArray(v.conectores) && v.conectores.every((c) => ehObjeto(c) && typeof c.id === "string" && Array.isArray(c.campos) && c.campos.every(ehCampo));
const ehAgendamentos = (v: unknown): v is Agendamentos =>
  ehObjeto(v) && Array.isArray(v.itens) && v.itens.every((r) => ehObjeto(r) && typeof r.rotina === "string" && typeof r.ativo === "boolean");
const ehExecucao = (v: unknown): v is ExecucaoDaRotina => ehObjeto(v) && typeof v.rotina === "string" && typeof v.status === "string";
const ehOk = (v: unknown): v is { rotina: string; ok: boolean } => ehObjeto(v) && v.ok === true;
const ehDrive = (v: unknown): v is EstadoDoDrive => ehObjeto(v) && typeof v.conectado === "boolean" && typeof v.drive_autorizado === "boolean";

export function criarClienteCofre(buscar: Buscar = fetch) {
  return {
    estado: () => pedir(buscar, "/integracoes/cofre", ehEstadoCofre),
    /** Grava só as chaves preenchidas (valor vazio nem é enviado). */
    gravar: (conector: IdDoConectorCofre, valores: Record<string, string>) =>
      pedir(buscar, `/integracoes/cofre/${conector}`, ehEstadoCofre, { metodo: "PUT", corpo: { valores } }),
    remover: (conector: IdDoConectorCofre, chave: string) =>
      pedir(buscar, `/integracoes/cofre/${conector}/${encodeURIComponent(chave)}`, ehEstadoCofre, { metodo: "DELETE" }),
    agendamentos: () => pedir(buscar, "/integracoes/agendamentos", ehAgendamentos),
    atualizarRotina: (rotina: IdDaRotina, alteracao: { ativo?: boolean; intervalo_minutos?: number }) =>
      pedir(buscar, `/integracoes/agendamentos/${rotina}`, ehOk, { metodo: "PATCH", corpo: alteracao }),
    executarAgora: (rotina: IdDaRotina) =>
      pedir(buscar, `/integracoes/agendamentos/${rotina}/executar-agora`, ehExecucao, { metodo: "POST" }),
    driveStatus: () => pedir(buscar, "/integracoes/google/drive/status", ehDrive),
  };
}
export type ClienteCofre = ReturnType<typeof criarClienteCofre>;
