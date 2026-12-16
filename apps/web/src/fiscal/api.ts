// Cliente do Fiscal30 (migration 0051), na mesma origem. Só dado PÚBLICO de empresa, contrato e diário oficial trafega aqui:
// a busca vai em corpo de POST (nunca na URL) e o servidor recusa CPF, e-mail e telefone. A exportação é uma rota da API com
// `Content-Disposition: attachment` (um link comum): nenhuma URL de objeto montada no navegador.

import { pedir, type Buscar } from "../mesa/api";

export const EIXOS = ["saude", "seguranca", "transporte", "educacao", "orcamento", "contratos_os", "meio_ambiente", "administracao", "outros"] as const;
export type Eixo = (typeof EIXOS)[number];
export const ESFERAS = ["estadual", "municipal", "federal"] as const;
export type Esfera = (typeof ESFERAS)[number];
export const STATUS_DOSSIE = ["em_apuracao", "diligencia", "encaminhado", "concluido", "arquivado"] as const;
export type StatusDossie = (typeof STATUS_DOSSIE)[number];
export const PRIORIDADES = ["baixa", "media", "alta", "critica"] as const;
export type PrioridadeDossie = (typeof PRIORIDADES)[number];
export const FONTES = ["brasilapi_cnpj", "pncp", "querido_diario", "cgu_sancoes"] as const;
export type FonteFiscal = (typeof FONTES)[number];
export type FonteEvidencia = FonteFiscal | "drive" | "manual";
export const TIPOS_ENC = ["oficio", "representacao", "requerimento_informacao", "diligencia", "denuncia", "nota_imprensa", "judicializacao"] as const;
export type TipoEnc = (typeof TIPOS_ENC)[number];
export const DESTINOS_ENC = ["mprj", "tce_rj", "governo_estado", "prefeitura", "alerj_comissao", "mpf_tcu", "imprensa", "judiciario", "outro"] as const;
export type DestinoEnc = (typeof DESTINOS_ENC)[number];
export const STATUS_ENC = ["rascunho", "enviado", "respondido", "emplacado", "arquivado"] as const;
export type StatusEnc = (typeof STATUS_ENC)[number];
export const MODELOS_MINUTA = ["dossie_tecnico", "oficio", "requerimento_informacao", "nota_fiscalizacao"] as const;
export type ModeloMinuta = (typeof MODELOS_MINUTA)[number];

export interface AlertaFiscal {
  codigo: string;
  nivel: string;
  mensagem: string;
  detalhe?: string;
}
export interface Dossie {
  id: string;
  codigo: string;
  titulo: string;
  resumo: string | null;
  eixo: Eixo;
  esfera: Esfera;
  municipio_ibge: string | null;
  municipio_nome: string | null;
  orgao_alvo: string | null;
  status: StatusDossie;
  prioridade: PrioridadeDossie;
  reservado: boolean;
  tarefa_id: string | null;
  criado_por: string;
  criado_por_nome: string;
  criado_em: string;
  atualizado_em: string;
}
export interface DossieDaLista extends Dossie {
  n_evidencias: number;
  n_com_alertas: number;
  n_encaminhamentos: number;
}
export interface Evidencia {
  id: string;
  dossie_id: string;
  fonte: FonteEvidencia;
  identificador_externo: string | null;
  titulo: string;
  subtitulo: string | null;
  url_externa: string | null;
  valor_centavos: number | null;
  data_fato: string | null;
  alertas_json: AlertaFiscal[];
  coletado_em: string;
}
export interface Encaminhamento {
  id: string;
  dossie_id: string;
  tipo: TipoEnc;
  destino: DestinoEnc;
  orgao_detalhe: string | null;
  numero_protocolo: string | null;
  data_envio: string | null;
  status: StatusEnc;
  observacao: string | null;
  criado_em: string;
}
export interface DocumentoDrive {
  id: string;
  dossie_id: string;
  drive_file_id: string;
  nome: string;
  mime_type: string;
  web_view_link: string;
  vinculado_em: string;
}
export interface DossieCompleto extends Dossie {
  evidencias: Evidencia[];
  encaminhamentos: Encaminhamento[];
  documentos_drive: DocumentoDrive[];
}
/** Item de uma fonte (já normalizado e limpo pelo servidor); vira evidência como está. */
export interface ItemDeFonte {
  fonte: FonteFiscal;
  identificador_externo: string | null;
  titulo: string;
  subtitulo: string | null;
  url_externa: string | null;
  valor_centavos: number | null;
  data_fato: string | null;
  alertas: AlertaFiscal[];
  dados: Record<string, unknown>;
}
export type EstadoDaFonte = "ok" | "sem_resultado" | "erro" | "nao_configurado" | "nao_aplicavel";
export interface ResultadoDaFonte {
  fonte: FonteFiscal;
  rotulo: string;
  estado: EstadoDaFonte;
  motivo: string | null;
  mensagem: string | null;
  total: number | null;
  itens: ItemDeFonte[];
  latencia_ms: number;
}
export interface RespostaConsulta {
  consulta: string;
  tipo: "cnpj" | "termo";
  resultados: ResultadoDaFonte[];
  cautela: string;
}
export type DisponibilidadeConector = "ativo" | "aguardando_chave" | "planejado";
export interface Conector {
  slug: string;
  nome: string;
  rotulo_curto: string;
  categoria: string;
  status_disponibilidade: DisponibilidadeConector;
  requer_chave: boolean;
  escopo: string;
}
export interface Quadrimestre {
  q: number;
  rotulo: string;
  dossies_criados: number;
  encaminhamentos: number;
  mprj: number;
  tce_rj: number;
  executivo: number;
  oficios_requerimentos: number;
  emplacados: number;
}
export interface ResumoFiscal {
  ano: number;
  quadrimestre_atual: number | null;
  e_gestor: boolean;
  dossies: { ativos: number; total: number; por_status: Record<string, number>; por_eixo: Record<string, number> };
  encaminhamentos: { por_destino: Record<string, number>; por_tipo: Record<string, number> };
  quadrimestres: Quadrimestre[];
}
export interface MinutaGerada {
  modelo: ModeloMinuta;
  nome_modelo: string;
  texto: string;
  origem: "ia" | "local";
  aviso: string | null;
}
export interface EvidenciaNova {
  fonte: FonteEvidencia;
  identificador_externo?: string | null;
  titulo: string;
  subtitulo?: string | null;
  url_externa?: string | null;
  valor_centavos?: number | null;
  data_fato?: string | null;
  alertas?: { codigo: string; detalhe?: string | null }[];
  dados?: Record<string, unknown>;
}
export interface DossieNovo {
  titulo: string;
  resumo?: string | null;
  eixo: Eixo;
  esfera: Esfera;
  municipio_nome?: string | null;
  orgao_alvo?: string | null;
  prioridade: PrioridadeDossie;
  reservado?: boolean;
  evidencia?: EvidenciaNova;
}
export interface EncaminhamentoNovo {
  tipo: TipoEnc;
  destino: DestinoEnc;
  orgao_detalhe?: string | null;
  numero_protocolo?: string | null;
  data_envio?: string | null;
  status: StatusEnc;
  observacao?: string | null;
}
export interface FiltrosDossie {
  busca?: string;
  status?: StatusDossie | "";
  eixo?: Eixo | "";
  esfera?: Esfera | "";
  arquivados?: boolean;
}

const ehObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehLista = (v: unknown): v is unknown[] => Array.isArray(v);
const ehDossie = (v: unknown): v is Dossie =>
  ehObj(v) && typeof v.id === "string" && typeof v.codigo === "string" && typeof v.titulo === "string" && typeof v.status === "string";
const ehListaDeDossies = (v: unknown): v is { itens: DossieDaLista[]; e_gestor: boolean } =>
  ehObj(v) && ehLista(v.itens) && v.itens.every(ehDossie);
const ehCompleto = (v: unknown): v is DossieCompleto =>
  ehDossie(v) && ehLista((v as unknown as Record<string, unknown>).evidencias) && ehLista((v as unknown as Record<string, unknown>).encaminhamentos);
const ehConectores = (v: unknown): v is { itens: Conector[]; cautela: string } =>
  ehObj(v) && ehLista(v.itens) && v.itens.every((c) => ehObj(c) && typeof c.slug === "string") && typeof v.cautela === "string";
const ehConsulta = (v: unknown): v is RespostaConsulta =>
  ehObj(v) && ehLista(v.resultados) && v.resultados.every((r) => ehObj(r) && typeof r.fonte === "string" && ehLista(r.itens));
const ehResumo = (v: unknown): v is ResumoFiscal => ehObj(v) && ehObj(v.dossies) && ehLista(v.quadrimestres);
const ehEvidencia = (v: unknown): v is Evidencia => ehObj(v) && typeof v.id === "string" && typeof v.fonte === "string";
const ehEnc = (v: unknown): v is Encaminhamento => ehObj(v) && typeof v.id === "string" && typeof v.tipo === "string";
const ehDoc = (v: unknown): v is DocumentoDrive => ehObj(v) && typeof v.id === "string" && typeof v.web_view_link === "string";
const ehMinuta = (v: unknown): v is MinutaGerada => ehObj(v) && typeof v.texto === "string" && typeof v.modelo === "string";
const ehDemanda = (v: unknown): v is { card_id: string; href: string } => ehObj(v) && typeof v.card_id === "string" && typeof v.href === "string";
const ehNulo = (v: unknown): v is null => v === null;
const seg = encodeURIComponent;

/** O link de download do dossiê (Markdown) ou da minuta estruturada local: uma rota da API que devolve anexo. */
export function urlExportarDossie(id: string, modelo?: ModeloMinuta): string {
  return `/fiscal/dossies/${seg(id)}/exportar?formato=md${modelo === undefined ? "" : `&modelo=${modelo}`}`;
}

export function criarClienteFiscal(buscar: Buscar = fetch) {
  return {
    conectores: () => pedir(buscar, "/fiscal/conectores", ehConectores),
    consultar: (corpo: { consulta: string; fontes?: FonteFiscal[] }) =>
      pedir(buscar, "/fiscal/consultar", ehConsulta, { metodo: "POST", corpo: { tipo: "auto", uf: "RJ", ...corpo } }),
    resumo: (ano?: number) => pedir(buscar, `/fiscal/resumo${ano === undefined ? "" : `?ano=${ano}`}`, ehResumo),
    listar: (f: FiltrosDossie = {}) => {
      const q = new URLSearchParams();
      if (f.busca?.trim()) q.set("busca", f.busca.trim());
      if (f.status) q.set("status", f.status);
      if (f.eixo) q.set("eixo", f.eixo);
      if (f.esfera) q.set("esfera", f.esfera);
      if (f.arquivados) q.set("arquivados", "true");
      const texto = q.toString();
      return pedir(buscar, `/fiscal/dossies${texto === "" ? "" : `?${texto}`}`, ehListaDeDossies);
    },
    criar: (corpo: DossieNovo) => pedir(buscar, "/fiscal/dossies", ehCompleto, { metodo: "POST", corpo }),
    detalhar: (id: string) => pedir(buscar, `/fiscal/dossies/${seg(id)}`, ehCompleto),
    atualizar: (id: string, corpo: Partial<Pick<Dossie, "titulo" | "resumo" | "eixo" | "esfera" | "orgao_alvo" | "status" | "prioridade" | "reservado" | "municipio_nome">>) =>
      pedir(buscar, `/fiscal/dossies/${seg(id)}`, ehCompleto, { metodo: "PATCH", corpo }),
    adicionarEvidencia: (id: string, corpo: EvidenciaNova) =>
      pedir(buscar, `/fiscal/dossies/${seg(id)}/evidencias`, ehEvidencia, { metodo: "POST", corpo }),
    removerEvidencia: (id: string, evidenciaId: string) =>
      pedir(buscar, `/fiscal/dossies/${seg(id)}/evidencias/${seg(evidenciaId)}`, ehNulo, { metodo: "DELETE" }),
    registrarEncaminhamento: (id: string, corpo: EncaminhamentoNovo) =>
      pedir(buscar, `/fiscal/dossies/${seg(id)}/encaminhamentos`, ehEnc, { metodo: "POST", corpo }),
    atualizarEncaminhamento: (id: string, encId: string, corpo: Partial<EncaminhamentoNovo>) =>
      pedir(buscar, `/fiscal/dossies/${seg(id)}/encaminhamentos/${seg(encId)}`, ehEnc, { metodo: "PATCH", corpo }),
    removerEncaminhamento: (id: string, encId: string) =>
      pedir(buscar, `/fiscal/dossies/${seg(id)}/encaminhamentos/${seg(encId)}`, ehNulo, { metodo: "DELETE" }),
    vincularDrive: (id: string, arquivoId: string) =>
      pedir(buscar, `/fiscal/dossies/${seg(id)}/drive`, ehDoc, { metodo: "POST", corpo: { arquivo_id: arquivoId } }),
    desvincularDrive: (id: string, docId: string) =>
      pedir(buscar, `/fiscal/dossies/${seg(id)}/drive/${seg(docId)}`, ehNulo, { metodo: "DELETE" }),
    virarDemanda: (id: string, prioridade: "baixa" | "media" | "alta" = "media") =>
      pedir(buscar, `/fiscal/dossies/${seg(id)}/virar-demanda`, ehDemanda, { metodo: "POST", corpo: { prioridade } }),
    gerarMinuta: (id: string, modelo: ModeloMinuta) =>
      pedir(buscar, `/fiscal/dossies/${seg(id)}/minuta`, ehMinuta, { metodo: "POST", corpo: { modelo } }),
  };
}
export type ClienteFiscal = ReturnType<typeof criarClienteFiscal>;

/** Fiscal30: chefia, deputado e a área Fiscalização. Espelha `fiscal.pode_acessar()` (o banco é quem decide; isto só esconde a porta). */
export function usuarioTemAcessoFiscal(u: { areas: readonly string[]; papeis: readonly string[] }): boolean {
  return u.areas.includes("fiscalizacao") || u.papeis.includes("chefia") || u.papeis.includes("deputado");
}
