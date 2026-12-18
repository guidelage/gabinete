// Cliente das rotas /atendimento/conversas e /integracoes/whatsapp do BFF (PR #63, ADR 0015), na mesma origem.
// Telefone, nome e texto só vão em corpo de POST: nunca na URL. Anexo, áudio e QR Code são endereços do próprio BFF
// (`<img>` e `<audio>` apontam para eles); a tela nunca cria blob: nem data:.

import { pedir, type Buscar, type Falha, type Resultado } from "../mesa/api";

export type AbaConversas = "minhas" | "fila" | "todas";
export const STATUS_CONVERSA = ["aberta", "em_atendimento", "aguardando_cidadao", "encerrada"] as const;
export type StatusConversa = (typeof STATUS_CONVERSA)[number];
export type CanalConversa = "whatsapp_oficial" | "gateway_qr" | "simulador";
export type DirecaoMensagem = "entrada" | "saida" | "nota_interna";
export type TipoMidia = "imagem" | "documento" | "audio";
export type EstadoTranscricao = "nao_aplicavel" | "pendente" | "pronta" | "indisponivel";
export type EntregaMensagem = "pendente" | "enviada" | "entregue" | "lida" | "falha";
export type UrgenciaLeitura = "baixa" | "media" | "alta";

export const ROTULO_STATUS_CONVERSA: Record<StatusConversa, string> = {
  aberta: "Aberta",
  em_atendimento: "Em atendimento",
  aguardando_cidadao: "Aguardando cidadão",
  encerrada: "Encerrada",
};

export const ROTULO_CANAL_CONVERSA: Record<CanalConversa, string> = {
  whatsapp_oficial: "WhatsApp Oficial",
  gateway_qr: "Gateway QR",
  simulador: "Simulador",
};

export const ROTULO_ENTREGA: Record<EntregaMensagem, string> = {
  pendente: "Enviando",
  enviada: "Enviada",
  entregue: "Entregue",
  lida: "Lida",
  falha: "Falhou",
};

export const ROTULO_URGENCIA: Record<UrgenciaLeitura, string> = { baixa: "Baixa", media: "Média", alta: "Alta" };

export interface ConversaResumo {
  id: string;
  canal: CanalConversa;
  status: StatusConversa;
  nome: string | null;
  telefone: string | null;
  mascarado: boolean;
  pessoa_id: string | null;
  demanda_id: string | null;
  responsavel_id: string | null;
  nao_lidas: number;
  ultima_mensagem_em: string;
  /** PR #87: as chaves de cifra do servidor não abrem o contato desta conversa (nome e telefone vêm nulos). */
  cifra_invalida?: boolean;
}

export interface Contadores {
  minhas: number;
  fila: number;
  todas: number;
  nao_lidas: number;
}

export interface ListaConversas {
  itens: ConversaResumo[];
  total: number;
  contadores: Contadores;
}

export interface AnexoConversa {
  id: string;
  tipo_midia: TipoMidia;
  mime_type: string;
  nome: string;
  tamanho_bytes: number;
  duracao_segundos: number | null;
  transcricao_status: EstadoTranscricao;
  transcricao_fonte: string | null;
  transcricao: string | null;
}

export interface MensagemConversa {
  id: string;
  direcao: DirecaoMensagem;
  origem: "cidadao" | "equipe" | "simulador";
  autor_id: string | null;
  autor_nome: string | null;
  texto: string | null;
  assinada: boolean;
  gerada_com_ia: boolean;
  status_entrega: EntregaMensagem | null;
  criado_em: string;
  anexos: AnexoConversa[];
}

export interface LeituraIa {
  resumo: string;
  urgencia: UrgenciaLeitura;
  tema: string | null;
  municipio_ibge: string | null;
  municipio_nome: string | null;
  bairro: string | null;
  orgao_id: string | null;
  orgao_sigla: string | null;
  orgao_nome: string | null;
  sinais: string[];
  modo: "local" | "byok";
  atualizada_em: string | null;
}

export interface CidadaoCrm {
  pessoa_id: string | null;
  vinculado: boolean;
  protocolos: number;
}

export interface DetalheConversa {
  conversa: ConversaResumo;
  protocolo: string | null;
  pode_escrever: boolean;
  leitura_ia: LeituraIa | null;
  cidadao: CidadaoCrm;
  mensagens: MensagemConversa[];
  tem_mais: boolean;
}

export interface MensagemEnviada {
  mensagem: MensagemConversa;
  avisados: number;
}

export interface TranscricaoResposta {
  anexo_id: string;
  status: "pronta" | "indisponivel";
  fonte: string | null;
  texto: string | null;
}

export interface ProtocoloAberto {
  demanda_id: string;
  protocolo: string;
}

export interface SimuladorResposta {
  conversa_id: string;
  mensagem_id: string;
  conversa_criada: boolean;
}

export type ModoWhatsapp = "desligado" | "oficial" | "gateway_qr" | "simulador";

export interface StatusWhatsapp {
  modo: ModoWhatsapp;
  rotulo: string;
  conectado: boolean | null;
  detalhe: string;
  simulador_disponivel: boolean;
  pode_conectar_qr: boolean;
  pode_gerenciar: boolean;
  webhook_caminho: string | null;
  variaveis_por_modo: Record<string, string[]>;
  ia: IaStatus;
}

/** O bloco `ia` do status: o que a tela do `#/conexoes` mostra, sem segredo nenhum. */
export interface IaStatus {
  leitura: { modo: "local" | "byok"; rotulo: string };
  transcricao: { conectada: boolean; fonte: string | null };
  audio_ia: { conectada: boolean };
}

// --- validação do que chega ---------------------------------------------------------------------------------------
const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehTexto = (v: unknown): v is string => typeof v === "string";
const ehTextoOuNulo = (v: unknown): boolean => v === null || typeof v === "string";
const ehNumero = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ehLista = (v: unknown): v is unknown[] => Array.isArray(v);

export function ehResumo(v: unknown): v is ConversaResumo {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.canal) &&
    ehTexto(v.status) &&
    ehTextoOuNulo(v.nome) &&
    ehTextoOuNulo(v.telefone) &&
    typeof v.mascarado === "boolean" &&
    ehTextoOuNulo(v.pessoa_id) &&
    ehTextoOuNulo(v.demanda_id) &&
    ehTextoOuNulo(v.responsavel_id) &&
    ehNumero(v.nao_lidas) &&
    ehTexto(v.ultima_mensagem_em) &&
    (v.cifra_invalida === undefined || typeof v.cifra_invalida === "boolean")
  );
}

const ehContadores = (v: unknown): v is Contadores =>
  ehObjeto(v) && ehNumero(v.minhas) && ehNumero(v.fila) && ehNumero(v.todas) && ehNumero(v.nao_lidas);

const ehLista_ = (v: unknown): v is ListaConversas =>
  ehObjeto(v) && ehLista(v.itens) && v.itens.every(ehResumo) && ehNumero(v.total) && ehContadores(v.contadores);

const ehAnexo = (v: unknown): v is AnexoConversa =>
  ehObjeto(v) &&
  ehTexto(v.id) &&
  ehTexto(v.tipo_midia) &&
  ehTexto(v.mime_type) &&
  ehTexto(v.nome) &&
  ehNumero(v.tamanho_bytes) &&
  ehTexto(v.transcricao_status) &&
  ehTextoOuNulo(v.transcricao_fonte) &&
  ehTextoOuNulo(v.transcricao);

export const ehMensagem = (v: unknown): v is MensagemConversa =>
  ehObjeto(v) &&
  ehTexto(v.id) &&
  ehTexto(v.direcao) &&
  ehTexto(v.origem) &&
  ehTextoOuNulo(v.autor_id) &&
  ehTextoOuNulo(v.autor_nome) &&
  ehTextoOuNulo(v.texto) &&
  typeof v.assinada === "boolean" &&
  typeof v.gerada_com_ia === "boolean" &&
  ehTextoOuNulo(v.status_entrega) &&
  ehTexto(v.criado_em) &&
  ehLista(v.anexos) &&
  v.anexos.every(ehAnexo);

export const ehLeitura = (v: unknown): v is LeituraIa =>
  ehObjeto(v) &&
  ehTexto(v.resumo) &&
  ehTexto(v.urgencia) &&
  ehTextoOuNulo(v.tema) &&
  ehTextoOuNulo(v.municipio_ibge) &&
  ehTextoOuNulo(v.municipio_nome) &&
  ehTextoOuNulo(v.bairro) &&
  ehTextoOuNulo(v.orgao_id) &&
  ehTextoOuNulo(v.orgao_sigla) &&
  ehTextoOuNulo(v.orgao_nome) &&
  ehLista(v.sinais) &&
  (v.modo === "local" || v.modo === "byok");

const ehCidadao = (v: unknown): v is CidadaoCrm =>
  ehObjeto(v) && ehTextoOuNulo(v.pessoa_id) && typeof v.vinculado === "boolean" && ehNumero(v.protocolos);

const ehDetalhe = (v: unknown): v is DetalheConversa =>
  ehObjeto(v) &&
  ehResumo(v.conversa) &&
  ehTextoOuNulo(v.protocolo) &&
  typeof v.pode_escrever === "boolean" &&
  (v.leitura_ia === null || ehLeitura(v.leitura_ia)) &&
  ehCidadao(v.cidadao) &&
  ehLista(v.mensagens) &&
  v.mensagens.every(ehMensagem) &&
  typeof v.tem_mais === "boolean";

const ehEnviada = (v: unknown): v is MensagemEnviada => ehObjeto(v) && ehMensagem(v.mensagem) && ehNumero(v.avisados ?? 0);

const ehTranscricao = (v: unknown): v is TranscricaoResposta =>
  ehObjeto(v) && ehTexto(v.anexo_id) && ehTexto(v.status) && ehTextoOuNulo(v.fonte) && ehTextoOuNulo(v.texto);

const ehProtocolo = (v: unknown): v is ProtocoloAberto => ehObjeto(v) && ehTexto(v.demanda_id) && ehTexto(v.protocolo);

const ehSimulada = (v: unknown): v is SimuladorResposta =>
  ehObjeto(v) && ehTexto(v.conversa_id) && ehTexto(v.mensagem_id) && typeof v.conversa_criada === "boolean";

const ehVazio = (v: unknown): v is null => v === null || v === undefined;
export interface Provisionado {
  instancia_criada: boolean;
  webhook_configurado: boolean;
  conectado: boolean | null;
  proximo_passo: "conectado" | "ler_qr_code";
  instancia: string;
}
const ehProvisionado = (v: unknown): v is Provisionado =>
  typeof v === "object" && v !== null && "webhook_configurado" in v && "proximo_passo" in v;

const ehStatusWhatsapp = (v: unknown): v is StatusWhatsapp =>
  ehObjeto(v) &&
  ehTexto(v.modo) &&
  ehTexto(v.rotulo) &&
  (v.conectado === null || typeof v.conectado === "boolean") &&
  ehTexto(v.detalhe) &&
  typeof v.simulador_disponivel === "boolean" &&
  typeof v.pode_conectar_qr === "boolean" &&
  typeof v.pode_gerenciar === "boolean" &&
  ehTextoOuNulo(v.webhook_caminho) &&
  ehObjeto(v.variaveis_por_modo) &&
  ehObjeto(v.ia) &&
  ehObjeto(v.ia.leitura) &&
  ehObjeto(v.ia.transcricao) &&
  ehObjeto(v.ia.audio_ia);

// --- endereços do BFF ---------------------------------------------------------------------------------------------
const seg = encodeURIComponent;

/** Endereço autenticado do anexo (a imagem, o PDF e o áudio vêm daqui). `baixar` força o download. */
export function urlDoAnexoConversa(anexoId: string, baixar = false): string {
  const base = `/atendimento/conversas/anexos/${seg(anexoId)}`;
  return baixar ? `${base}?baixar=true` : base;
}

/** O QR Code do gateway é um PNG servido por este endereço (só chefia e deputado); `t` evita reaproveitar o anterior. */
export function urlDoQrWhatsapp(tentativa: number): string {
  return `/integracoes/whatsapp/qr?t=${tentativa}`;
}

// --- mensagens de erro (códigos fixos da API) --------------------------------------------------------------------
const ERROS_CONVERSA: Record<string, string> = {
  sem_assinatura: "Cadastre sua assinatura em Meu Perfil para assinar as respostas.",
  conversa_encerrada: "A conversa está encerrada. Reabra para responder.",
  muitas_respostas: "Muitas respostas em pouco tempo. Aguarde um instante e tente de novo.",
  responsavel_sem_acesso: "Essa pessoa não tem acesso ao Disk30. Escolha outra.",
  protocolo_ja_vinculado: "Esta conversa já tem um protocolo.",
  conversa_sem_texto_do_cidadao: "Ainda não há texto do cidadão para gerar a leitura.",
  ja_transcrito: "Este áudio já tem transcrição.",
  tipo_nao_permitido: "Tipo de arquivo não permitido. Use imagem PNG, JPEG ou WebP, PDF ou áudio.",
  tipo_diferente_do_declarado: "O conteúdo do arquivo não confere com o tipo informado.",
  so_audio_tem_transcricao: "Só áudio tem transcrição.",
  audio_ia_nao_configurado: "O provedor de voz não está configurado neste ambiente.",
  audio_ia_falhou: "O provedor de voz não respondeu. Tente de novo.",
  antivirus_indisponivel: "O antivírus está indisponível. O arquivo não foi enviado.",
  storage_indisponivel: "O armazenamento está indisponível. Tente de novo.",
  busca_invalida: "Digite um nome ou telefone para buscar.",
  gateway_indisponivel: "O gateway do WhatsApp não respondeu. Tente de novo.",
  http_403: "Você não tem permissão para esta ação.",
  http_404: "Conversa não encontrada ou sem acesso.",
  http_401: "Sua sessão terminou. Entre de novo para continuar.",
  http_413: "O arquivo é grande demais (até 10 MiB; áudio até 16 MiB).",
  sem_conexao: "Sem conexão com o servidor.",
};

export function mensagemErroConversa(f: Pick<Falha, "status" | "codigo">): string {
  return ERROS_CONVERSA[f.codigo] ?? ERROS_CONVERSA[`http_${f.status}`] ?? "Não foi possível concluir. Tente de novo.";
}

// --- cliente ------------------------------------------------------------------------------------------------------
export interface FiltroConversas {
  aba: AbaConversas;
  status?: StatusConversa | null;
  q?: string;
  limite?: number;
  deslocamento?: number;
}

export interface AjustesProtocolo {
  relato?: string;
  tema?: string;
  bairro?: string;
  municipio_ibge?: string;
}

/** Lê a resposta de um upload (o arquivo vai como corpo bruto, com os cabeçalhos que a API documenta). */
async function enviarArquivo(
  buscar: Buscar,
  caminho: string,
  arquivo: File,
  direcao: "saida" | "nota_interna",
  legenda: string | null,
): Promise<Resultado<MensagemEnviada>> {
  try {
    const r = await buscar(caminho, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "Content-Type": arquivo.type || "application/octet-stream",
        "X-Nome-Arquivo": encodeURIComponent(arquivo.name),
        "X-Direcao": direcao,
        ...(legenda !== null && legenda !== "" ? { "X-Legenda": encodeURIComponent(legenda) } : {}),
      },
      body: arquivo,
    });
    const corpo: unknown = await r.json().catch(() => null);
    if (!r.ok) {
      const detalhe = ehObjeto(corpo) && ehTexto(corpo.detail) ? corpo.detail : `http_${r.status}`;
      return { ok: false, status: r.status, codigo: detalhe };
    }
    return ehEnviada(corpo) ? { ok: true, dados: corpo } : { ok: false, status: r.status, codigo: "resposta_invalida" };
  } catch {
    return { ok: false, status: 0, codigo: "sem_conexao" };
  }
}

/** Pede o áudio sintetizado (TTS) e devolve os bytes como `File`: nunca vira blob:; segue para `anexar`. */
async function sintetizarAudio(buscar: Buscar, id: string, texto: string): Promise<Resultado<File>> {
  try {
    const r = await buscar(`/atendimento/conversas/${seg(id)}/audio-ia`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ texto }),
    });
    if (!r.ok) {
      const corpo: unknown = await r.json().catch(() => null);
      const detalhe = ehObjeto(corpo) && ehTexto(corpo.detail) ? corpo.detail : `http_${r.status}`;
      return { ok: false, status: r.status, codigo: detalhe };
    }
    const bytes = await r.arrayBuffer();
    return { ok: true, dados: new File([bytes], "resposta-ia.mp3", { type: r.headers.get("content-type") ?? "audio/mpeg" }) };
  } catch {
    return { ok: false, status: 0, codigo: "sem_conexao" };
  }
}

export function criarClienteConversas(buscar: Buscar = fetch) {
  const base = "/atendimento/conversas";
  return {
    listar: (f: FiltroConversas) =>
      pedir(buscar, `${base}/listar`, ehLista_, {
        metodo: "POST",
        corpo: {
          aba: f.aba,
          ...(f.status ? { status: f.status } : {}),
          ...(f.q && f.q.trim() !== "" ? { q: f.q.trim() } : {}),
          ...(f.limite !== undefined ? { limite: f.limite } : {}),
          ...(f.deslocamento !== undefined ? { deslocamento: f.deslocamento } : {}),
        },
      }),
    /** `antes` (data da mensagem mais antiga que a tela já tem) pagina o histórico para trás; vai na URL só a data. */
    abrir: (id: string, antes?: string) =>
      pedir(buscar, `${base}/${seg(id)}${antes === undefined ? "" : `?antes=${seg(antes)}`}`, ehDetalhe),
    enviar: (id: string, corpo: { texto: string; direcao: "saida" | "nota_interna"; assinar: boolean; gerada_com_ia?: boolean }) =>
      pedir(buscar, `${base}/${seg(id)}/mensagens`, ehEnviada, { metodo: "POST", corpo }),
    anexar: (id: string, arquivo: File, direcao: "saida" | "nota_interna", legenda: string | null) =>
      enviarArquivo(buscar, `${base}/${seg(id)}/anexos`, arquivo, direcao, legenda),
    atribuir: (id: string, responsavelId: string | null) =>
      pedir(buscar, `${base}/${seg(id)}/atribuir`, ehVazio, { metodo: "PATCH", corpo: { responsavel_id: responsavelId } }),
    mudarStatus: (id: string, status: StatusConversa) =>
      pedir(buscar, `${base}/${seg(id)}/status`, ehVazio, { metodo: "PATCH", corpo: { status } }),
    leituraIa: (id: string) => pedir(buscar, `${base}/${seg(id)}/leitura-ia`, ehLeitura, { metodo: "POST" }),
    abrirProtocolo: (id: string, ajustes?: AjustesProtocolo) =>
      pedir(buscar, `${base}/${seg(id)}/abrir-protocolo`, ehProtocolo, {
        metodo: "POST",
        ...(ajustes === undefined ? {} : { corpo: ajustes }),
      }),
    transcrever: (anexoId: string) =>
      pedir(buscar, `${base}/anexos/${seg(anexoId)}/transcrever`, ehTranscricao, { metodo: "POST" }),
    transcricaoManual: (anexoId: string, texto: string) =>
      pedir(buscar, `${base}/anexos/${seg(anexoId)}/transcricao`, ehTranscricao, { metodo: "PATCH", corpo: { texto } }),
    audioIa: (id: string, texto: string) => sintetizarAudio(buscar, id, texto),
    simular: (corpo: { telefone: string; nome: string | null; texto: string }) =>
      pedir(buscar, `${base}/simulador/receber`, ehSimulada, { metodo: "POST", corpo }),
    statusWhatsapp: () => pedir(buscar, "/integracoes/whatsapp/status", ehStatusWhatsapp),
    desconectarWhatsapp: () => pedir(buscar, "/integracoes/whatsapp/desconectar", ehVazio, { metodo: "POST" }),
    /** PR #64: cria a instância no gateway e aponta o webhook (o segredo nunca chega ao navegador). Só chefia e deputado. */
    provisionarWhatsapp: () => pedir(buscar, "/integracoes/whatsapp/provisionar", ehProvisionado, { metodo: "POST" }),
  };
}

export type ClienteConversas = ReturnType<typeof criarClienteConversas>;
