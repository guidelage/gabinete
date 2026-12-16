import type { DestinoEnc, Eixo, Esfera, FonteEvidencia, ModeloMinuta, PrioridadeDossie, StatusDossie, StatusEnc, TipoEnc } from "./api";

export const ROTULO_EIXO: Record<Eixo, string> = {
  saude: "Saúde",
  seguranca: "Segurança",
  transporte: "Transporte",
  educacao: "Educação",
  orcamento: "Orçamento",
  contratos_os: "Contratos e OSs",
  meio_ambiente: "Meio ambiente",
  administracao: "Administração",
  outros: "Outros",
};
export const ROTULO_ESFERA: Record<Esfera, string> = { estadual: "Estadual", municipal: "Municipal", federal: "Federal" };
export const ROTULO_STATUS: Record<StatusDossie, string> = {
  em_apuracao: "Em apuração",
  diligencia: "Em diligência",
  encaminhado: "Encaminhado",
  concluido: "Concluído",
  arquivado: "Arquivado",
};
export const ROTULO_PRIORIDADE: Record<PrioridadeDossie, string> = { baixa: "Baixa", media: "Média", alta: "Alta", critica: "Crítica" };
export const ROTULO_TIPO_ENC: Record<TipoEnc, string> = {
  oficio: "Ofício",
  representacao: "Representação",
  requerimento_informacao: "Requerimento de informação",
  diligencia: "Diligência",
  denuncia: "Denúncia",
  nota_imprensa: "Nota à imprensa",
  judicializacao: "Judicialização",
};
export const ROTULO_DESTINO: Record<DestinoEnc, string> = {
  mprj: "MPRJ",
  tce_rj: "TCE-RJ",
  governo_estado: "Governo do Estado",
  prefeitura: "Prefeitura",
  alerj_comissao: "Comissão da Alerj",
  mpf_tcu: "MPF / TCU",
  imprensa: "Imprensa",
  judiciario: "Judiciário",
  outro: "Outro",
};
export const ROTULO_STATUS_ENC: Record<StatusEnc, string> = {
  rascunho: "Rascunho",
  enviado: "Enviado",
  respondido: "Respondido",
  emplacado: "Emplacado",
  arquivado: "Arquivado",
};
export const ROTULO_MODELO: Record<ModeloMinuta, string> = {
  dossie_tecnico: "Dossiê técnico",
  oficio: "Ofício",
  requerimento_informacao: "Requerimento de Informação",
  nota_fiscalizacao: "Nota de fiscalização",
};
/** O selo da fonte: o NOME carrega o sentido (a cor só reforça). */
export const SELO_DA_FONTE: Record<FonteEvidencia, string> = {
  brasilapi_cnpj: "BRASILAPI",
  pncp: "PNCP",
  querido_diario: "QUERIDO DIÁRIO",
  cgu_sancoes: "CGU",
  drive: "DRIVE",
  manual: "MANUAL",
};

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
/** 12345600 centavos -> "R$ 123.456,00". Sem valor, traço. */
export function moeda(centavos: number | null): string {
  return centavos === null ? "—" : BRL.format(centavos / 100);
}
