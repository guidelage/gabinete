// Cliente das rotas /mesa do BFF (PR #20), na mesma origem. Quem vê e quem escreve decide o banco; aqui só há o
// formato da entrada, a checagem do formato da resposta e o código de erro fixo que o BFF devolve.

export const STATUS = ["backlog", "a_fazer", "em_andamento", "aguardando_terceiro", "em_revisao", "concluido", "cancelado"] as const;
export type Status = (typeof STATUS)[number];
/** O `area_id` da visão "Todas as áreas" (só chefia e deputado; o servidor devolve 403 para os outros papéis). */
export const TODAS_AS_AREAS = "todas";
export type Prioridade = "baixa" | "media" | "alta" | "urgente";
export type Confidencialidade = "interno" | "restrito";

export interface Area {
  /** Área desativada: não entra em seletor nem em card novo, mas os cards antigos dela continuam editáveis. */
  ativa: boolean;
  id: string;
  codigo: string;
  nome: string;
  ve_cards: boolean;
  /** A pessoa é membro ativo da área (o quadro abre na primeira delas). */
  membro: boolean;
  pode_escrever: boolean;
  pode_concluir: boolean;
  coordena: boolean;
  /** Cria e desativa as etiquetas da área (coordenação ou chefia; migration 0015). */
  gere_etiquetas: boolean;
  /** Cria e desativa as etiquetas do gabinete inteiro (só a chefia). */
  gere_etiquetas_gabinete: boolean;
}

/**
 * `nome` já é o que a pessoa escolheu mostrar (nome de exibição) ou, sem escolha, o institucional: o banco resolve em
 * `core.pessoa`, igual em todo lugar. `avatar_versao` é a versão da foto (nulo = sem foto, só iniciais); entra na URL
 * da foto (`urlDoAvatar`), então trocar ou remover a foto nunca reaproveita o cache da anterior.
 */
export interface Membro {
  id: string;
  nome: string;
  avatar_versao: number | null;
  /** O @handle da pessoa (nulo = ainda nunca entrou). */
  handle?: string | null | undefined;
  papel_na_area: string | null;
  chefia: boolean;
  /** Pode ser escolhida como revisora: quem consegue aprovar card da área (migration 0060). */
  pode_revisar?: boolean | undefined;
}

/** Quem de fato revisa o card (o banco resolve revisor definido, coordenação ou chefia). */
export interface Revisor {
  id: string;
  nome: string;
}

/** Tipo de card da área e a política de SLA (números internos, a calibrar; prazo legal não mora aqui). */
export interface TipoCard {
  id: string;
  nome: string;
  exige_revisao: boolean;
  primeira_acao_du: number | null;
  conclusao_du: number | null;
  sla_observacao: string | null;
}

/** Situação do relógio que vale agora, calculada no banco (migration 0011). Encerrado ou sem SLA: null. */
export const SITUACOES_SLA = ["no_prazo", "atencao", "estourado", "pausado"] as const;
export type SituacaoSla = (typeof SITUACOES_SLA)[number];
export type RelogioSla = "primeira_acao" | "conclusao";
export type ResultadoSla = "no_prazo" | "estourado" | "cancelado";

/** Item de um checklist do card (mesa.checklist_item, migration 0021). Marcar é um valor: nunca troca a versão do card. */
export interface ItemChecklist {
  id: string;
  texto: string;
  feito: boolean;
}

/** Checklist nomeado do card (mesa.checklist, 0021): até 10 por card, até 50 itens cada, na ordem da tela. */
export interface Checklist {
  id: string;
  tarefa_id: string;
  titulo: string;
  posicao: number;
  itens: ItemChecklist[];
}

/**
 * Faixas de atividade do filtro (migration 0022). "Atividade" é qualquer mudança no card ou no que está nele (comentário,
 * link, anexo, etiqueta, checklist); seguir, silenciar, o relógio do SLA e a leitura não contam. "Parado" não inclui
 * card encerrado. A faixa é uma só por vez.
 */
export const FAIXAS_DE_ATIVIDADE = ["ativos_24h", "ativos_7d", "parado_7d", "parado_14d", "parado_30d"] as const;
export type FaixaDeAtividade = (typeof FAIXAS_DE_ATIVIDADE)[number];

/** As 8 cores de etiqueta (CHECK etiqueta_cor_valida da 0015); cada uma é um par de tokens da IDENTIDADE. */
export const CORES_ETIQUETA = ["cinza", "azul", "ciano", "verde", "amarelo", "laranja", "vermelho", "roxo"] as const;
export type CorEtiqueta = (typeof CORES_ETIQUETA)[number];

/** A etiqueta como vem no card: da área ou do gabinete (area_id nulo); desativada continua no card que já a tem. */
export interface EtiquetaCard {
  id: string;
  area_id: string | null;
  nome: string;
  cor: CorEtiqueta;
  ativa: boolean;
}

/** A etiqueta no catálogo da área: quem gere (o banco calcula) e em quantos cards visíveis ela está. */
export interface Etiqueta extends EtiquetaCard {
  pode_gerir: boolean;
  em_uso: number;
}

/** Situação de prazo, calculada no banco (mesa.situacao_prazo, 0015). Encerrado: null. */
export const SITUACOES_PRAZO = ["atrasado", "atencao", "sem_prazo", "em_dia"] as const;
export type SituacaoPrazo = (typeof SITUACOES_PRAZO)[number];
/** O que o filtro aceita ("em dia" não é filtro). */
export type FiltroPrazo = Exclude<SituacaoPrazo, "em_dia">;

/**
 * Filtros do quadro e da tabela, aplicados no servidor (GET /mesa/cards e o resumo da área, com a mesma regra).
 * Ficam só em memória: nunca na URL (a busca pode ter nome de cidadão, ASVS 14.2.1) nem no armazenamento do navegador.
 * Entre filtros vale E; dentro de prioridade, etiqueta e prazo, OU.
 */
export interface FiltrosQuadro {
  busca?: string;
  prioridades?: Prioridade[];
  /** "meus", "sem_responsavel", o id de um membro da área, ou nenhum (todos). */
  responsavel?: string | null;
  etiquetas?: string[];
  prazos?: FiltroPrazo[];
  /** Uma faixa só (ou nenhuma). Vale também em "Minha fila". */
  atividade?: FaixaDeAtividade | null;
}

export interface Resumo {
  area_id: string;
  por_status: Record<Status, number>;
  total: number;
}

export interface Evento {
  de: Status | null;
  para: Status;
  quem: string | null;
  /** Nome e foto de quem fez, como a pessoa os mostra hoje (nulo: feito pelo sistema). */
  quem_nome: string | null;
  quem_avatar_versao: number | null;
  quando: string;
  motivo: string | null;
}

/** O cartão como vem na listagem (quadro e fila): leve, com contadores no lugar da descrição e do checklist. */
export interface CardLista {
  id: string;
  titulo: string;
  area_id: string;
  area_codigo: string;
  responsavel_id: string | null;
  /** Nome e foto da pessoa responsável, como ela os mostra hoje (nulos sem responsável). */
  responsavel_nome: string | null;
  responsavel_avatar_versao: number | null;
  /** O revisor definido no card (null = nenhum). Quem revisa de verdade está em `revisores_efetivos`. */
  revisor_id?: string | null | undefined;
  revisor_nome?: string | null | undefined;
  revisor_avatar_versao?: number | null | undefined;
  /** Quem de fato revisa e é avisado. Na listagem só vem preenchido em "Em revisão"; no detalhe, sempre. */
  revisores_efetivos?: Revisor[] | undefined;
  origem: "iniciativa" | "demanda" | "rotina";
  rotina_descricao: string | null;
  status: Status;
  prioridade: Prioridade;
  prazo_interno: string | null;
  /** Prazo legal ou regimental, digitado com a fonte: o banco exige base e link https quando há data. */
  prazo_externo?: string | null;
  prazo_externo_base_legal?: string | null;
  prazo_externo_url?: string | null;
  /** O tipo escolhido no catálogo da área (null = sem tipo, sem prazo automático). */
  tipo_demanda_id?: string | null;
  confidencialidade: Confidencialidade;
  versao: number;
  /** Posição persistida na coluna do Kanban (0 = topo, migration 0027). */
  ordem?: number | undefined;
  criado_por: string;
  criado_em: string;
  cancelado_motivo: string | null;
  checklist_total: number;
  checklist_feitos: number;
  /** Quantos checklists o card tem (0021); `checklist_total` e `checklist_feitos` somam os itens de todos. */
  checklists_total: number;
  /** Última atividade do card (0022): quando algo mudou nele ou no que está nele. */
  ultima_atividade_em: string;
  tem_descricao: boolean;
  /** SLA: só o que o selo do cartão usa. Tudo calculado no banco; a tela nunca faz conta de dia útil. */
  sla_vence_em: string | null;
  sla_primeira_acao_vence_em: string | null;
  sla_situacao: SituacaoSla | null;
  sla_relogio: RelogioSla | null;
  /** Contadores sutis do cartão (migration 0014): o texto e as URLs vêm só no detalhe. */
  comentarios_total: number;
  links_total: number;
  /** Anexos do card (migration 0016): só a contagem; a lista e os arquivos vêm do detalhe. */
  anexos_total: number;
  /** Situação de prazo (0015), a mesma regra do filtro. */
  situacao_prazo: SituacaoPrazo | null;
  etiquetas: EtiquetaCard[];
  /** Card de outra área em que esta pessoa entrou por convite explícito (migration 0025; só leitura e comentário). */
  convidado?: boolean | undefined;
  /** O tipo do card pede revisão antes de concluir (vem do catálogo, no banco). */
  exige_revisao: boolean;
}

/** Comentário do card (mesa.comentario): imutável; comenta quem vê o card, também encerrado. */
export interface Comentario {
  id: string;
  tarefa_id: string;
  autor_id: string;
  autor_nome: string;
  autor_avatar_versao: number | null;
  texto: string;
  criado_em: string;
}

/** A pessoa na lista do autocomplete de `@` (migration 0018): só quem também vê o card, sem e-mail. */
export interface Mencionavel {
  id: string;
  nome: string;
  avatar_versao: number | null;
  /** O @handle que entra no texto do comentário. Nulo só para quem nunca entrou (ainda sem perfil): aí vale o "@Nome". */
  handle: string | null;
  /** Como a pessoa quer ser chamada (migration 0037); aparece na lista do "@" quando preenchido. */
  chamado_como?: string | null | undefined;
}

/** "Seguir" do card, para quem lê: se ela segue, e quantas pessoas seguem E ainda veem o card. */
export interface EstadoSeguir {
  seguindo: boolean;
  total: number;
}

/** Convite explícito em card `interno` (`mesa.convite_card`, migration 0025): lê e comenta, sem escrita. */
export interface ConviteCard {
  tarefa_id: string;
  usuario_id: string;
  nome: string;
  avatar_versao: number | null;
  handle: string | null;
  areas: string[];
  concedido_por: string | null;
  concedido_por_nome: string | null;
  criado_em: string;
}

/** Pessoa ativa da equipe elegível a receber convite neste card `interno` (sem e-mail, até 200). */
export interface ElegivelConvite {
  id: string;
  nome: string;
  avatar_versao: number | null;
  handle: string | null;
  areas: string[];
}

/** Link do card (mesa.link_tarefa): só https, sem credenciais; o domínio vem calculado pelo banco. */
export interface LinkCard {
  id: string;
  tarefa_id: string;
  titulo: string;
  url: string;
  dominio: string;
  criado_por: string;
  criado_em: string;
}

/** Os tipos que a API aceita em anexo (lista fechada; o tipo vale pelo CONTEÚDO, não pela extensão). */
export const TIPOS_ANEXO = ["image/png", "image/jpeg", "image/webp", "application/pdf"] as const;
export type TipoAnexo = (typeof TIPOS_ANEXO)[number];

/**
 * Anexo do card (mesa.anexo, 0016). Só os metadados: o arquivo e a miniatura vêm pelo BFF (`urlDoAnexo`), nunca por
 * um endereço de storage. A chave do objeto, a DEK e o hash não saem da API.
 */
export interface Anexo {
  id: string;
  tarefa_id: string;
  nome: string;
  tipo_mime: TipoAnexo;
  tamanho_bytes: number;
  largura: number | null;
  altura: number | null;
  tem_miniatura: boolean;
  criado_por: string;
  criado_em: string;
}

/** O card no detalhe: tudo da listagem, mais a descrição, os checklists e o histórico. */
export interface Card extends CardLista {
  descricao: string;
  demanda_id?: string | null;
  checklists: Checklist[];
  historico?: Evento[];
  sla_politica?: string | null;
  sla_observacao?: string | null;
  sla_conclusao_du?: number | null;
  sla_primeira_acao_du?: number | null;
  sla_primeira_acao_em?: string | null;
  sla_primeira_acao_resultado?: ResultadoSla | null;
  sla_pausado_du?: number;
  sla_resultado?: ResultadoSla | null;
  /** false quando o vencimento cai num ano sem calendário oficial carregado. */
  sla_calendario_confirmado?: boolean;
}

export interface Pagina {
  itens: CardLista[];
  proximo_cursor: string | null;
}

// --- cronograma (PR #39) ---------------------------------------------------------------------------------------------
/** O card como o Cronograma o desenha: só o que o chip e o painel do dia precisam (sem checklist, comentário nem anexo). */
export interface CardCronograma {
  id: string;
  titulo: string;
  area_id: string;
  area_codigo: string;
  status: Status;
  prioridade: Prioridade;
  confidencialidade: Confidencialidade;
  responsavel_id: string | null;
  responsavel_nome: string | null;
  responsavel_avatar_versao: number | null;
  prazo_interno: string | null;
  prazo_externo: string | null;
  prazo_externo_base_legal?: string | null;
  situacao_prazo: SituacaoPrazo | null;
  /** Vencimento do relógio de SLA que vale agora; só vem com "Mostrar SLA" ligado (senão, null). */
  sla_data: string | null;
  sla_situacao: SituacaoSla | null;
}

export const NATUREZAS_DE_DIA = ["feriado", "ponto_facultativo", "dia_util_excepcional"] as const;
export type NaturezaDeDia = (typeof NATUREZAS_DE_DIA)[number];

/** Uma linha do calendário oficial (core.calendario, migration 0011): sempre com a norma e o link de origem. */
export interface Feriado {
  data: string;
  natureza: NaturezaDeDia;
  abrangencia: string;
  descricao: string;
  fonte: string;
  fonte_url: string;
}

export interface RespostaCalendario {
  /** O dia de hoje em São Paulo, dado pelo banco (o mesmo relógio do SLA e da situação de prazo). */
  hoje: string;
  de: string;
  ate: string;
  itens: CardCronograma[];
  /** Passou do teto de cards da janela: a tela pede para refinar os filtros ou mudar para Semana. */
  truncado: boolean;
  feriados: Feriado[];
  /** Falso quando algum ano da janela não tem calendário oficial carregado. */
  calendario_confirmado: boolean;
  /** Abertos sem prazo interno nem externo, sob os mesmos filtros (a gaveta "Sem prazo"). */
  sem_prazo_total: number;
}

export interface PedidoCalendario {
  areaId: string;
  de: string;
  ate: string;
  incluirSla?: boolean;
  encerrados?: boolean;
  filtros?: FiltrosQuadro;
}

/** Falha com o código fixo do BFF (ex.: "versao_desatualizada", "limite_wip"), ou um código local. */
export interface Falha {
  ok: false;
  status: number; // 0 = sem resposta do servidor
  codigo: string;
}
export type Resultado<T> = { ok: true; dados: T } | Falha;

export type Buscar = typeof fetch;

// --- formato da resposta ----------------------------------------------------------------------------------------
const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const ehTexto = (v: unknown): v is string => typeof v === "string";
const ehTextoOuNulo = (v: unknown): v is string | null => v === null || typeof v === "string";
const ehStatus = (v: unknown): v is Status => typeof v === "string" && (STATUS as readonly string[]).includes(v);
const ehSituacaoOuNula = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === "string" && (SITUACOES_SLA as readonly string[]).includes(v));
const ehNumeroOuNulo = (v: unknown): v is number | null => v === null || typeof v === "number";
/** Versão da foto: um inteiro positivo, ou nulo quando a pessoa não tem foto. */
export const ehVersaoDeFotoOuNula = (v: unknown): v is number | null =>
  v === null || (typeof v === "number" && Number.isInteger(v) && v > 0);
const ehSituacaoPrazoOuNula = (v: unknown): boolean =>
  v === null || (typeof v === "string" && (SITUACOES_PRAZO as readonly string[]).includes(v));

export function ehEtiquetaCard(v: unknown): v is EtiquetaCard {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTextoOuNulo(v.area_id) &&
    ehTexto(v.nome) &&
    typeof v.cor === "string" &&
    (CORES_ETIQUETA as readonly string[]).includes(v.cor) &&
    typeof v.ativa === "boolean"
  );
}

export function ehEtiqueta(v: unknown): v is Etiqueta {
  return ehEtiquetaCard(v) && ehObjeto(v) && typeof v.pode_gerir === "boolean" && typeof v.em_uso === "number";
}

export function ehComentario(v: unknown): v is Comentario {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.tarefa_id) &&
    ehTexto(v.autor_id) &&
    ehTexto(v.autor_nome) &&
    ehVersaoDeFotoOuNula(v.autor_avatar_versao) &&
    ehTexto(v.texto) &&
    ehTexto(v.criado_em)
  );
}

export function ehMencionavel(v: unknown): v is Mencionavel {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.nome) &&
    ehVersaoDeFotoOuNula(v.avatar_versao) &&
    (v.handle === null || ehTexto(v.handle)) &&
    (v.chamado_como === undefined || v.chamado_como === null || ehTexto(v.chamado_como))
  );
}

export function ehEstadoSeguir(v: unknown): v is EstadoSeguir {
  return (
    ehObjeto(v) && typeof v.seguindo === "boolean" && typeof v.total === "number" && Number.isInteger(v.total) && v.total >= 0
  );
}

const ehListaDeTextos = (v: unknown): v is string[] => Array.isArray(v) && v.every(ehTexto);

export function ehConviteCard(v: unknown): v is ConviteCard {
  return (
    ehObjeto(v) &&
    ehTexto(v.tarefa_id) &&
    ehTexto(v.usuario_id) &&
    ehTexto(v.nome) &&
    ehVersaoDeFotoOuNula(v.avatar_versao) &&
    ehTextoOuNulo(v.handle) &&
    ehListaDeTextos(v.areas) &&
    ehTextoOuNulo(v.concedido_por) &&
    ehTextoOuNulo(v.concedido_por_nome) &&
    ehTexto(v.criado_em)
  );
}

export function ehElegivelConvite(v: unknown): v is ElegivelConvite {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.nome) &&
    ehVersaoDeFotoOuNula(v.avatar_versao) &&
    ehTextoOuNulo(v.handle) &&
    ehListaDeTextos(v.areas)
  );
}

export function ehLinkCard(v: unknown): v is LinkCard {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.tarefa_id) &&
    ehTexto(v.titulo) &&
    ehTexto(v.url) &&
    ehTexto(v.dominio) &&
    ehTexto(v.criado_por) &&
    ehTexto(v.criado_em)
  );
}

export function ehAnexo(v: unknown): v is Anexo {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.tarefa_id) &&
    ehTexto(v.nome) &&
    typeof v.tipo_mime === "string" &&
    (TIPOS_ANEXO as readonly string[]).includes(v.tipo_mime) &&
    typeof v.tamanho_bytes === "number" &&
    ehNumeroOuNulo(v.largura) &&
    ehNumeroOuNulo(v.altura) &&
    typeof v.tem_miniatura === "boolean" &&
    ehTexto(v.criado_por) &&
    ehTexto(v.criado_em)
  );
}

export function ehItemChecklist(v: unknown): v is ItemChecklist {
  return ehObjeto(v) && ehTexto(v.id) && ehTexto(v.texto) && typeof v.feito === "boolean";
}

export function ehChecklist(v: unknown): v is Checklist {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.tarefa_id) &&
    ehTexto(v.titulo) &&
    typeof v.posicao === "number" &&
    Array.isArray(v.itens) &&
    v.itens.every(ehItemChecklist)
  );
}

export function ehTipoCard(v: unknown): v is TipoCard {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.nome) &&
    typeof v.exige_revisao === "boolean" &&
    ehNumeroOuNulo(v.primeira_acao_du) &&
    ehNumeroOuNulo(v.conclusao_du) &&
    ehTextoOuNulo(v.sla_observacao)
  );
}

export function ehArea(v: unknown): v is Area {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.codigo) &&
    ehTexto(v.nome) &&
    [v.ativa, v.ve_cards, v.membro, v.pode_escrever, v.pode_concluir, v.coordena, v.gere_etiquetas, v.gere_etiquetas_gabinete].every(
      (b) => typeof b === "boolean",
    )
  );
}

export function ehMembro(v: unknown): v is Membro {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.nome) &&
    ehVersaoDeFotoOuNula(v.avatar_versao) &&
    ehTextoOuNulo(v.papel_na_area) &&
    typeof v.chefia === "boolean"
  );
}

export function ehEvento(v: unknown): v is Evento {
  return (
    ehObjeto(v) &&
    (v.de === null || ehStatus(v.de)) &&
    ehStatus(v.para) &&
    ehTextoOuNulo(v.quem) &&
    ehTextoOuNulo(v.quem_nome) &&
    ehVersaoDeFotoOuNula(v.quem_avatar_versao) &&
    ehTexto(v.quando) &&
    ehTextoOuNulo(v.motivo)
  );
}

export function ehCardLista(v: unknown): v is CardLista {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.titulo) &&
    ehTexto(v.area_id) &&
    ehTextoOuNulo(v.responsavel_id) &&
    ehTextoOuNulo(v.responsavel_nome) &&
    ehVersaoDeFotoOuNula(v.responsavel_avatar_versao) &&
    (v.revisor_id === undefined || ehTextoOuNulo(v.revisor_id)) &&
    (v.revisor_nome === undefined || ehTextoOuNulo(v.revisor_nome)) &&
    (v.revisores_efetivos === undefined ||
      (Array.isArray(v.revisores_efetivos) &&
        v.revisores_efetivos.every((r: unknown) => ehObjeto(r) && ehTexto(r.id) && ehTexto(r.nome)))) &&
    ehStatus(v.status) &&
    typeof v.versao === "number" &&
    typeof v.checklist_total === "number" &&
    typeof v.checklist_feitos === "number" &&
    typeof v.checklists_total === "number" &&
    ehTexto(v.ultima_atividade_em) &&
    typeof v.tem_descricao === "boolean" &&
    ehSituacaoOuNula(v.sla_situacao) &&
    typeof v.comentarios_total === "number" &&
    typeof v.links_total === "number" &&
    typeof v.anexos_total === "number" &&
    ehSituacaoPrazoOuNula(v.situacao_prazo) &&
    (v.prazo_externo === undefined || ehDataIsoOuNula(v.prazo_externo)) &&
    Array.isArray(v.etiquetas) &&
    v.etiquetas.every(ehEtiquetaCard) &&
    (v.convidado === undefined || typeof v.convidado === "boolean") &&
    typeof v.exige_revisao === "boolean"
  );
}

export function ehCard(v: unknown): v is Card {
  return (
    ehCardLista(v) &&
    ehTexto((v as unknown as Record<string, unknown>).descricao) &&
    ehObjeto(v) &&
    Array.isArray(v.checklists) &&
    v.checklists.every(ehChecklist) &&
    (v.historico === undefined || (Array.isArray(v.historico) && v.historico.every(ehEvento)))
  );
}

function ehResumo(v: unknown): v is Resumo {
  return (
    ehObjeto(v) &&
    ehTexto(v.area_id) &&
    typeof v.total === "number" &&
    ehObjeto(v.por_status) &&
    STATUS.every((s) => typeof (v.por_status as Record<string, unknown>)[s] === "number")
  );
}

/** Os filtros na query string, só os que estão em uso (listas repetem a chave). A busca vai aparada; vazia não vai. */
export function parametrosDosFiltros(f: FiltrosQuadro): [string, string][] {
  const q: [string, string][] = [];
  for (const p of new Set(f.prioridades ?? [])) q.push(["prioridade", p]);
  if (f.responsavel) q.push(["responsavel_id", f.responsavel]);
  const busca = (f.busca ?? "").trim().slice(0, 80);
  if (busca) q.push(["busca", busca]);
  for (const e of new Set(f.etiquetas ?? [])) q.push(["etiqueta", e]);
  for (const p of new Set(f.prazos ?? [])) q.push(["prazo", p]);
  if (f.atividade) q.push(["atividade", f.atividade]);
  return q;
}

/** Quantos filtros do painel "Filtrar" estão ligados (a busca rápida fica de fora: ela está à vista na barra). */
export function contarFiltros(f: FiltrosQuadro): number {
  return (
    (f.prioridades?.length ?? 0) + (f.etiquetas?.length ?? 0) + (f.prazos?.length ?? 0) + (f.responsavel ? 1 : 0) + (f.atividade ? 1 : 0)
  );
}

function ehPagina(v: unknown): v is Pagina {
  return ehObjeto(v) && Array.isArray(v.itens) && v.itens.every(ehCardLista) && ehTextoOuNulo(v.proximo_cursor);
}

const ehDataIso = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const ehDataIsoOuNula = (v: unknown): v is string | null => v === null || ehDataIso(v);

export function ehCardCronograma(v: unknown): v is CardCronograma {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.titulo) &&
    ehTexto(v.area_id) &&
    ehTexto(v.area_codigo) &&
    ehStatus(v.status) &&
    ehTexto(v.prioridade) &&
    (v.confidencialidade === "interno" || v.confidencialidade === "restrito") &&
    ehTextoOuNulo(v.responsavel_id) &&
    ehTextoOuNulo(v.responsavel_nome) &&
    ehVersaoDeFotoOuNula(v.responsavel_avatar_versao) &&
    ehDataIsoOuNula(v.prazo_interno) &&
    ehDataIsoOuNula(v.prazo_externo) &&
    ehSituacaoPrazoOuNula(v.situacao_prazo) &&
    ehDataIsoOuNula(v.sla_data) &&
    (v.sla_situacao === null || ehSituacaoOuNula(v.sla_situacao))
  );
}

export function ehFeriado(v: unknown): v is Feriado {
  return (
    ehObjeto(v) &&
    ehDataIso(v.data) &&
    typeof v.natureza === "string" &&
    (NATUREZAS_DE_DIA as readonly string[]).includes(v.natureza) &&
    ehTexto(v.abrangencia) &&
    ehTexto(v.descricao) &&
    ehTexto(v.fonte) &&
    ehTexto(v.fonte_url)
  );
}

function ehRespostaCalendario(v: unknown): v is RespostaCalendario {
  return (
    ehObjeto(v) &&
    ehDataIso(v.hoje) &&
    ehDataIso(v.de) &&
    ehDataIso(v.ate) &&
    Array.isArray(v.itens) &&
    v.itens.every(ehCardCronograma) &&
    typeof v.truncado === "boolean" &&
    Array.isArray(v.feriados) &&
    v.feriados.every(ehFeriado) &&
    typeof v.calendario_confirmado === "boolean" &&
    typeof v.sem_prazo_total === "number"
  );
}

// --- transporte ---------------------------------------------------------------------------------------------------
function codigoDoErro(status: number, corpo: unknown): string {
  if (ehObjeto(corpo) && ehTexto(corpo.detail)) {
    // O BFF devolve códigos fixos em minúsculas com "_"; um texto livre (ex.: "não encontrado") vira o genérico.
    if (/^[a-z_]+$/.test(corpo.detail)) return corpo.detail;
  }
  if (status === 422) return "dados_invalidos"; // validação do esquema (lista de campos), sem repetir o que veio
  return `http_${status}`;
}

/**
 * JSON por padrão. Com `arquivo`, o corpo é o próprio arquivo (sem multipart): `Content-Type` é o que o navegador
 * declarou e o nome vai percent-encoded em `X-Nome-Arquivo` (cabeçalho é ASCII). A API só CONFERE o tipo declarado
 * contra o conteúdo; quem decide é o conteúdo.
 */
function cabecalhos(corpo: unknown, arquivo: File | undefined, semNome: boolean): Record<string, string> {
  if (arquivo !== undefined) {
    return {
      Accept: "application/json",
      "Content-Type": arquivo.type || "application/octet-stream",
      // A foto de perfil não guarda nome de arquivo: o nome nem sai do navegador.
      ...(semNome ? {} : { "X-Nome-Arquivo": encodeURIComponent(arquivo.name) }),
    };
  }
  return corpo === undefined
    ? { Accept: "application/json" }
    : { Accept: "application/json", "Content-Type": "application/json" };
}

export async function pedir<T>(
  buscar: Buscar,
  caminho: string,
  ehValido: (v: unknown) => v is T,
  init: {
    metodo?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    corpo?: unknown;
    arquivo?: File;
    /** Multipart: o navegador define o `Content-Type` com o boundary (nunca o escrevemos à mão). */
    formulario?: FormData;
    semNomeDoArquivo?: boolean;
    /** Cancela o pedido (a tela trocou de área, por exemplo). Cancelado devolve o código "cancelado", que ninguém mostra. */
    signal?: AbortSignal;
  } = {},
): Promise<Resultado<T>> {
  try {
    const r = await buscar(caminho, {
      method: init.metodo ?? "GET",
      credentials: "same-origin",
      cache: "no-store",
      ...(init.signal !== undefined ? { signal: init.signal } : {}),
      headers: init.formulario !== undefined ? { Accept: "application/json" } : cabecalhos(init.corpo, init.arquivo, init.semNomeDoArquivo ?? false),
      ...(init.formulario !== undefined
        ? { body: init.formulario }
        : init.arquivo !== undefined
        ? { body: init.arquivo }
        : init.corpo === undefined
          ? {}
          : { body: JSON.stringify(init.corpo) }),
    });
    const corpo: unknown = await r.json().catch(() => null);
    if (!r.ok) return { ok: false, status: r.status, codigo: codigoDoErro(r.status, corpo) };
    return ehValido(corpo) ? { ok: true, dados: corpo } : { ok: false, status: r.status, codigo: "resposta_invalida" };
  } catch {
    if (init.signal?.aborted) return { ok: false, status: 0, codigo: "cancelado" };
    return { ok: false, status: 0, codigo: "sem_conexao" };
  }
}

const listaDe =
  <T,>(eh: (v: unknown) => v is T) =>
  (v: unknown): v is T[] =>
    Array.isArray(v) && v.every(eh);

const seg = encodeURIComponent;

/**
 * Endereço de um anexo no BFF, na mesma origem (a CSP `img-src 'self'` não muda; nada de blob: nem data:). `arquivo` é o
 * original; `miniatura` é a imagem de até 96 px. `baixar` força o download (Content-Disposition: attachment).
 */
export function urlDoAnexo(cardId: string, anexoId: string, parte: "arquivo" | "miniatura", baixar = false): string {
  const base = `/mesa/cards/${seg(cardId)}/anexos/${seg(anexoId)}/${parte}`;
  return baixar && parte === "arquivo" ? `${base}?baixar=1` : base;
}

export function criarCliente(buscar: Buscar = fetch) {
  return {
    areas: () => pedir(buscar, "/mesa/areas", listaDe(ehArea)),
    membros: (areaId: string) => pedir(buscar, `/mesa/areas/${seg(areaId)}/membros`, listaDe(ehMembro)),
    tipos: (areaId: string) => pedir(buscar, `/mesa/areas/${seg(areaId)}/tipos`, listaDe(ehTipoCard)),
    comentarios: (cardId: string) => pedir(buscar, `/mesa/cards/${seg(cardId)}/comentarios`, listaDe(ehComentario)),
    /** `mencionados` são ids de pessoa (nunca nomes); o servidor limpa a lista em silêncio e nunca a devolve. */
    comentar: (cardId: string, texto: string, mencionados?: string[]) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/comentarios`, ehComentario, {
        metodo: "POST",
        corpo: mencionados && mencionados.length > 0 ? { texto, mencionados } : { texto },
      }),
    seguir: (cardId: string) => pedir(buscar, `/mesa/cards/${seg(cardId)}/seguir`, ehEstadoSeguir),
    definirSeguir: (cardId: string, seguindo: boolean) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/seguir`, ehEstadoSeguir, { metodo: "PUT", corpo: { seguindo } }),
    convites: (cardId: string) => pedir(buscar, `/mesa/cards/${seg(cardId)}/convites`, listaDe(ehConviteCard)),
    elegiveisConvite: (cardId: string) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/convites/elegiveis`, listaDe(ehElegivelConvite)),
    convidar: (cardId: string, alvo: { usuario_id: string } | { handle: string }) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/convites`, ehConviteCard, { metodo: "POST", corpo: alvo }),
    revogarConvite: (cardId: string, usuarioId: string) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/convites/${seg(usuarioId)}`, (v: unknown): v is null => v === null, {
        metodo: "DELETE",
      }),
    mencionaveis: (cardId: string) => pedir(buscar, `/mesa/cards/${seg(cardId)}/mencionaveis`, listaDe(ehMencionavel)),
    links: (cardId: string) => pedir(buscar, `/mesa/cards/${seg(cardId)}/links`, listaDe(ehLinkCard)),
    incluirLink: (cardId: string, link: { titulo: string; url: string }) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/links`, ehLinkCard, { metodo: "POST", corpo: link }),
    removerLink: (cardId: string, linkId: string) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/links/${seg(linkId)}`, (v: unknown): v is null => v === null, {
        metodo: "DELETE",
      }),
    checklists: (cardId: string) => pedir(buscar, `/mesa/cards/${seg(cardId)}/checklists`, listaDe(ehChecklist)),
    criarChecklist: (cardId: string, titulo: string) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/checklists`, ehChecklist, { metodo: "POST", corpo: { titulo } }),
    /** A lista COMPLETA de ids de checklist na ordem nova; devolve os checklists já na ordem gravada. */
    reordenarChecklists: (cardId: string, ids: string[]) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/checklists/ordem`, listaDe(ehChecklist), { metodo: "PUT", corpo: { ids } }),
    renomearChecklist: (checklistId: string, titulo: string) =>
      pedir(buscar, `/mesa/checklists/${seg(checklistId)}`, ehChecklist, { metodo: "PATCH", corpo: { titulo } }),
    removerChecklist: (checklistId: string) =>
      pedir(buscar, `/mesa/checklists/${seg(checklistId)}`, (v: unknown): v is null => v === null, { metodo: "DELETE" }),
    /** Os itens devolvem o checklist inteiro, que é o que a tela redesenha. */
    incluirItem: (checklistId: string, texto: string) =>
      pedir(buscar, `/mesa/checklists/${seg(checklistId)}/itens`, ehChecklist, { metodo: "POST", corpo: { texto } }),
    mudarItem: (itemId: string, mudanca: { texto?: string; feito?: boolean }) =>
      pedir(buscar, `/mesa/checklist-itens/${seg(itemId)}`, ehChecklist, { metodo: "PATCH", corpo: mudanca }),
    removerItem: (itemId: string) =>
      pedir(buscar, `/mesa/checklist-itens/${seg(itemId)}`, (v: unknown): v is null => v === null, { metodo: "DELETE" }),
    anexos: (cardId: string) => pedir(buscar, `/mesa/cards/${seg(cardId)}/anexos`, listaDe(ehAnexo)),
    enviarAnexo: (cardId: string, arquivo: File) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/anexos`, ehAnexo, { metodo: "POST", arquivo }),
    removerAnexo: (cardId: string, anexoId: string) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/anexos/${seg(anexoId)}`, (v: unknown): v is null => v === null, {
        metodo: "DELETE",
      }),
    cards: (
      filtro: {
        areaId: string;
        status: Status | readonly Status[];
        limite?: number;
        cursor?: string | null;
        ordenar?: "recentes" | "posicao";
      } & {
        filtros?: FiltrosQuadro;
      },
    ) => {
      const q = new URLSearchParams({ area_id: filtro.areaId });
      for (const s of typeof filtro.status === "string" ? [filtro.status] : filtro.status) q.append("status", s);
      q.set("limite", String(filtro.limite ?? 20));
      if (filtro.ordenar && filtro.ordenar !== "recentes") q.set("ordenar", filtro.ordenar);
      for (const [k, v] of parametrosDosFiltros(filtro.filtros ?? {})) q.append(k, v);
      if (filtro.cursor) q.set("cursor", filtro.cursor);
      return pedir(buscar, `/mesa/cards?${q.toString()}`, ehPagina);
    },
    /** Os prazos da janela `de`..`ate` (AAAA-MM-DD), os feriados do calendário oficial e o total sem prazo. */
    calendario: (p: PedidoCalendario) => {
      const q = new URLSearchParams({ area_id: p.areaId, de: p.de, ate: p.ate });
      if (p.incluirSla) q.set("incluir_sla", "true");
      if (p.encerrados) q.set("encerrados", "true");
      for (const [k, v] of parametrosDosFiltros(p.filtros ?? {})) q.append(k, v);
      return pedir(buscar, `/mesa/calendario?${q.toString()}`, ehRespostaCalendario);
    },
    /** A gaveta "Sem prazo": abertos sem prazo interno nem externo, paginados como o quadro. */
    semPrazo: (p: { areaId: string; filtros?: FiltrosQuadro; limite?: number; cursor?: string | null }) => {
      const q = new URLSearchParams({ area_id: p.areaId, limite: String(p.limite ?? 50) });
      for (const [k, v] of parametrosDosFiltros(p.filtros ?? {})) q.append(k, v);
      if (p.cursor) q.set("cursor", p.cursor);
      return pedir(buscar, `/mesa/calendario/sem-prazo?${q.toString()}`, ehPagina);
    },
    etiquetas: (areaId: string, inativas = false) =>
      pedir(buscar, `/mesa/areas/${seg(areaId)}/etiquetas${inativas ? "?inativas=true" : ""}`, listaDe(ehEtiqueta)),
    criarEtiqueta: (nova: { area_id: string | null; nome: string; cor: CorEtiqueta }) =>
      pedir(buscar, "/mesa/etiquetas", ehEtiqueta, { metodo: "POST", corpo: nova }),
    mudarEtiqueta: (id: string, mudanca: boolean | { ativa?: boolean; nome?: string; cor?: CorEtiqueta }) =>
      pedir(buscar, `/mesa/etiquetas/${seg(id)}`, ehEtiqueta, {
        metodo: "PATCH",
        corpo: typeof mudanca === "boolean" ? { ativa: mudanca } : mudanca,
      }),
    excluirEtiqueta: (id: string) =>
      pedir(buscar, `/mesa/etiquetas/${seg(id)}`, (v: unknown): v is null => v === null, { metodo: "DELETE" }),
    etiquetasDoCard: (cardId: string) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/etiquetas`, listaDe(ehEtiquetaCard)),
    aplicarEtiqueta: (cardId: string, etiquetaId: string) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/etiquetas`, listaDe(ehEtiquetaCard), {
        metodo: "POST",
        corpo: { etiqueta_id: etiquetaId },
      }),
    removerEtiqueta: (cardId: string, etiquetaId: string) =>
      pedir(buscar, `/mesa/cards/${seg(cardId)}/etiquetas/${seg(etiquetaId)}`, (v: unknown): v is null => v === null, {
        metodo: "DELETE",
      }),
    resumo: (areaId: string, filtros: FiltrosQuadro = {}, signal?: AbortSignal) => {
      const q = new URLSearchParams(parametrosDosFiltros(filtros)).toString();
      const rota =
        areaId === TODAS_AS_AREAS
          ? `/mesa/resumo?${new URLSearchParams([["area_id", TODAS_AS_AREAS], ...new URLSearchParams(q)]).toString()}`
          : `/mesa/areas/${seg(areaId)}/resumo${q ? `?${q}` : ""}`;
      return pedir(buscar, rota, ehResumo, signal ? { signal } : {});
    },
    minhaFila: (cursor?: string | null, atividade?: FaixaDeAtividade | null, paraRevisar = false) => {
      const q = new URLSearchParams({ limite: "50" });
      if (cursor) q.set("cursor", cursor);
      if (atividade) q.set("atividade", atividade);
      if (paraRevisar) q.set("para_revisar", "true");
      return pedir(buscar, `/mesa/minha-fila?${q.toString()}`, ehPagina);
    },
    card: (id: string) => pedir(buscar, `/mesa/cards/${seg(id)}`, ehCard),
    criar: (dados: Record<string, unknown>) => pedir(buscar, "/mesa/cards", ehCard, { metodo: "POST", corpo: dados }),
    editar: (id: string, dados: Record<string, unknown>) =>
      pedir(buscar, `/mesa/cards/${seg(id)}`, ehCard, { metodo: "PATCH", corpo: dados }),
    mover: (
      id: string,
      mov: {
        para: Status;
        versao: number;
        motivo?: string;
        cancelado_motivo?: string;
        excecao_wip?: boolean;
        posicao?: number;
      },
    ) => pedir(buscar, `/mesa/cards/${seg(id)}/mover`, ehCardLista, { metodo: "POST", corpo: mov }),
  };
}

export type ClienteMesa = ReturnType<typeof criarCliente>;
