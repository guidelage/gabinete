// Cliente de /equipe (PR #56, migration 0033), na mesma origem. A tela só mostra o que o banco devolveu sob a RLS:
// contagens de atividade, presença, e (no feed) título de card apenas quando quem pergunta o enxerga. Nunca há e-mail.

import { ehVersaoDeFotoOuNula, pedir, type Buscar } from "../mesa/api";

export const EMOJIS = ["ok", "aplauso", "foco", "olho"] as const;
export type Emoji = (typeof EMOJIS)[number];
export const ROTULO_EMOJI: Record<Emoji, string> = { ok: "Ok", aplauso: "Aplauso", foco: "Foco", olho: "De olho" };
export const LIMITE_TEXTO_MENSAGEM = 1000;

export interface AreaDaPessoa {
  codigo: string;
  nome: string;
}

export interface Membro {
  id: string;
  nome: string;
  handle: string | null;
  avatar_versao: number | null;
  ultimo_acesso_em: string | null;
  online: boolean;
  ativo_hoje: boolean;
  entregas_semana: number;
  /** As ações dos últimos 7 dias, do mais antigo para hoje. */
  atividade_7d: number[];
  areas: AreaDaPessoa[];
  papeis: string[];
}

export interface CelulaCalor {
  dia_semana: number;
  faixa: number;
  total: number;
}

export interface Heatmap {
  dias: number;
  celulas: CelulaCalor[];
  maximo: number;
  total: number;
}

export interface ResumoEquipe {
  membros: Membro[];
  online: number;
  ativos_hoje: number;
  heatmap: Heatmap;
}

export interface ItemDoFeed {
  quando: string;
  tipo: "card_criado" | "card_movido" | "card_concluido" | "card_atualizado" | "nota";
  /** Nulo quando a pessoa que pergunta não vê o card: então o título é o rótulo genérico. */
  tarefa_id: string | null;
  titulo: string;
  visivel: boolean;
}

export interface DiaDeAtividade {
  dia: string;
  criados: number;
  movidos: number;
  concluidos: number;
  notas: number;
  mensagens: number;
  total: number;
}

export interface PerfilEquipe extends Membro {
  funcional: { codigo: string; nome: string; papel_na_area: string }[];
  heatmap: Heatmap;
  diario: DiaDeAtividade[];
  totais_28d: Omit<DiaDeAtividade, "dia">;
  feed: ItemDoFeed[];
  eu: boolean;
}

export interface Reacao {
  emoji: Emoji;
  total: number;
  minha: boolean;
}

/** Item interno encaminhado no chat (PR #61). A API resolve a prévia na leitura, sob o acesso de QUEM LÊ: sem acesso, `disponivel`
 * é falso e o título é o aviso fixo (nenhum dado do item). */
export const TIPOS_DE_REFERENCIA = ["card", "protocolo", "cidadao", "pauta", "compromisso", "mural", "escala", "conversa", "dossie"] as const;
export type TipoDeReferencia = (typeof TIPOS_DE_REFERENCIA)[number];

export interface Referencia {
  tipo: TipoDeReferencia;
  id: string;
  disponivel: boolean;
  titulo: string;
  subtitulo: string | null;
  status: string | null;
}

export interface Mensagem {
  id: string;
  autor_id: string;
  autor_nome: string;
  autor_avatar_versao: number | null;
  autor_handle: string | null;
  destinatario_id: string | null;
  area_id: string | null;
  texto: string;
  criado_em: string;
  reacoes: Reacao[];
  /** Item encaminhado (ausente ou `null` em mensagem comum). */
  referencia?: Referencia | null;
}

export interface PaginaMensagens {
  itens: Mensagem[];
  proximo_cursor: string | null;
}

export interface Conversa {
  id: string;
  nome: string;
  avatar_versao: number | null;
  handle: string | null;
  ultima_em: string;
  nao_lidas: number;
}

export type EscopoMensagens = { tipo: "mural" } | { tipo: "area"; areaId: string } | { tipo: "direta"; com: string };

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const ehTexto = (v: unknown): v is string => typeof v === "string";
const ehTextoOuNulo = (v: unknown): v is string | null => v === null || typeof v === "string";
const ehInteiro = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const ehNumeroOuNulo = (v: unknown): v is number | null => v === null || (typeof v === "number" && Number.isFinite(v));
const listaDe =
  <T,>(eh: (v: unknown) => v is T) =>
  (v: unknown): v is T[] =>
    Array.isArray(v) && v.every(eh);

const ehArea = (v: unknown): v is AreaDaPessoa => ehObjeto(v) && ehTexto(v.codigo) && ehTexto(v.nome);

export function ehMembro(v: unknown): v is Membro {
  return (
    ehObjeto(v) &&
    ehTexto(v.id) &&
    ehTexto(v.nome) &&
    ehTextoOuNulo(v.handle) &&
    ehVersaoDeFotoOuNula(v.avatar_versao) &&
    ehTextoOuNulo(v.ultimo_acesso_em) &&
    typeof v.online === "boolean" &&
    typeof v.ativo_hoje === "boolean" &&
    ehInteiro(v.entregas_semana) &&
    Array.isArray(v.atividade_7d) &&
    v.atividade_7d.length === 7 &&
    v.atividade_7d.every(ehInteiro) &&
    Array.isArray(v.areas) &&
    v.areas.every(ehArea) &&
    Array.isArray(v.papeis) &&
    v.papeis.every(ehTexto)
  );
}

const ehCelula = (v: unknown): v is CelulaCalor =>
  ehObjeto(v) &&
  ehInteiro(v.dia_semana) &&
  v.dia_semana <= 6 &&
  ehInteiro(v.faixa) &&
  v.faixa <= 11 &&
  ehInteiro(v.total);

export function ehHeatmap(v: unknown): v is Heatmap {
  return (
    ehObjeto(v) &&
    ehInteiro(v.dias) &&
    Array.isArray(v.celulas) &&
    v.celulas.every(ehCelula) &&
    ehInteiro(v.maximo) &&
    ehInteiro(v.total)
  );
}

export const ehResumoEquipe = (v: unknown): v is ResumoEquipe =>
  ehObjeto(v) &&
  Array.isArray(v.membros) &&
  v.membros.every(ehMembro) &&
  ehInteiro(v.online) &&
  ehInteiro(v.ativos_hoje) &&
  ehHeatmap(v.heatmap);

const TIPOS_FEED = ["card_criado", "card_movido", "card_concluido", "card_atualizado", "nota"];
const ehItemDoFeed = (v: unknown): v is ItemDoFeed =>
  ehObjeto(v) &&
  ehTexto(v.quando) &&
  ehTexto(v.tipo) &&
  TIPOS_FEED.includes(v.tipo) &&
  ehTextoOuNulo(v.tarefa_id) &&
  ehTexto(v.titulo) &&
  typeof v.visivel === "boolean" &&
  // Coerência que o banco garante: card invisível nunca traz id.
  (v.visivel || v.tarefa_id === null);

const ehDia = (v: unknown): v is DiaDeAtividade =>
  ehObjeto(v) &&
  ehTexto(v.dia) &&
  ["criados", "movidos", "concluidos", "notas", "mensagens", "total"].every((k) => ehInteiro(v[k]));

export const ehPerfilEquipe = (v: unknown): v is PerfilEquipe =>
  ehMembro(v) &&
  ehObjeto(v) &&
  Array.isArray(v.funcional) &&
  v.funcional.every((f) => ehObjeto(f) && ehTexto(f.codigo) && ehTexto(f.nome) && ehTexto(f.papel_na_area)) &&
  ehHeatmap(v.heatmap) &&
  Array.isArray(v.diario) &&
  v.diario.every(ehDia) &&
  ehObjeto(v.totais_28d) &&
  ["criados", "movidos", "concluidos", "notas", "mensagens", "total"].every((k) => ehInteiro((v.totais_28d as Record<string, unknown>)[k])) &&
  Array.isArray(v.feed) &&
  v.feed.every(ehItemDoFeed) &&
  typeof v.eu === "boolean";

const ehReacao = (v: unknown): v is Reacao =>
  ehObjeto(v) &&
  ehTexto(v.emoji) &&
  (EMOJIS as readonly string[]).includes(v.emoji) &&
  ehInteiro(v.total) &&
  typeof v.minha === "boolean";

export const ehReferencia = (v: unknown): v is Referencia =>
  ehObjeto(v) &&
  typeof v.tipo === "string" &&
  (TIPOS_DE_REFERENCIA as readonly string[]).includes(v.tipo) &&
  ehTexto(v.id) &&
  typeof v.disponivel === "boolean" &&
  ehTexto(v.titulo) &&
  ehTextoOuNulo(v.subtitulo ?? null) &&
  ehTextoOuNulo(v.status ?? null);

export const ehMensagem = (v: unknown): v is Mensagem =>
  ehObjeto(v) &&
  ehTexto(v.id) &&
  ehTexto(v.autor_id) &&
  ehTexto(v.autor_nome) &&
  ehVersaoDeFotoOuNula(v.autor_avatar_versao) &&
  ehTextoOuNulo(v.autor_handle) &&
  ehTextoOuNulo(v.destinatario_id) &&
  ehTextoOuNulo(v.area_id) &&
  ehTexto(v.texto) &&
  ehTexto(v.criado_em) &&
  Array.isArray(v.reacoes) &&
  v.reacoes.every(ehReacao) &&
  (v.referencia === undefined || v.referencia === null || ehReferencia(v.referencia));

const ehPagina = (v: unknown): v is PaginaMensagens =>
  ehObjeto(v) && Array.isArray(v.itens) && v.itens.every(ehMensagem) && ehTextoOuNulo(v.proximo_cursor);

const ehConversa = (v: unknown): v is Conversa =>
  ehObjeto(v) &&
  ehTexto(v.id) &&
  ehTexto(v.nome) &&
  ehVersaoDeFotoOuNula(v.avatar_versao) &&
  ehTextoOuNulo(v.handle) &&
  ehTexto(v.ultima_em) &&
  ehInteiro(v.nao_lidas);

const ehResultadoReacao = (v: unknown): v is { ativa: boolean; reacoes: Reacao[] } =>
  ehObjeto(v) && typeof v.ativa === "boolean" && Array.isArray(v.reacoes) && v.reacoes.every(ehReacao);

const ehMarcadas = (v: unknown): v is { marcadas: number } => ehObjeto(v) && ehInteiro(v.marcadas);

// --- Gestão da equipe (migration 0034): só chefia e deputado; o banco decide e recusa o resto ------------------------------

export const PAPEIS_NA_AREA = ["coordenador", "assessor", "estagiario"] as const;
export type PapelNaArea = (typeof PAPEIS_NA_AREA)[number];
export const ROTULO_PAPEL_NA_AREA: Record<PapelNaArea, string> = {
  coordenador: "Coordenação",
  assessor: "Assessoria",
  estagiario: "Estágio",
};
export type PapelGlobalGestao = "chefia" | "deputado";

export interface AreaDoMembro {
  codigo: string;
  nome: string;
  papel_na_area: PapelNaArea;
  ativo: boolean;
}

/** Uma pessoa na lista da Gestão (ativa ou não). `protegido`: só o deputado mexe nela (tem papel global). */
export interface MembroGestao {
  id: string;
  nome: string;
  email: string;
  handle: string | null;
  ativo: boolean;
  criado_em: string;
  desativado_em: string | null;
  papeis: PapelGlobalGestao[];
  protegido: boolean;
  areas: AreaDoMembro[];
  /** Cargo funcional que aparece no organograma (migration 0038); ausente em servidor antigo. */
  titulo_cargo?: string | null;
  /** Quem a pessoa reporta no organograma (nulo = sem gestor). */
  gestor_id?: string | null;
}

const ehPapelNaArea = (v: unknown): v is PapelNaArea => typeof v === "string" && (PAPEIS_NA_AREA as readonly string[]).includes(v);
const ehAreaDoMembro = (v: unknown): v is AreaDoMembro =>
  ehObjeto(v) && ehTexto(v.codigo) && ehTexto(v.nome) && ehPapelNaArea(v.papel_na_area) && typeof v.ativo === "boolean";

export const ehMembroGestao = (v: unknown): v is MembroGestao =>
  ehObjeto(v) &&
  ehTexto(v.id) &&
  ehTexto(v.nome) &&
  ehTexto(v.email) &&
  ehTextoOuNulo(v.handle) &&
  typeof v.ativo === "boolean" &&
  ehTexto(v.criado_em) &&
  ehTextoOuNulo(v.desativado_em) &&
  Array.isArray(v.papeis) &&
  v.papeis.every((p) => p === "chefia" || p === "deputado") &&
  typeof v.protegido === "boolean" &&
  Array.isArray(v.areas) &&
  v.areas.every(ehAreaDoMembro) &&
  (v.titulo_cargo === undefined || ehTextoOuNulo(v.titulo_cargo)) &&
  (v.gestor_id === undefined || ehTextoOuNulo(v.gestor_id));

export interface AreaParaGestao {
  codigo: string;
  papel_na_area: PapelNaArea;
}
export interface NovoMembro {
  nome: string;
  email: string;
  handle?: string;
  papel_global?: PapelGlobalGestao;
  areas: AreaParaGestao[];
  titulo_cargo?: string | null;
  gestor_id?: string | null;
}
export interface EdicaoDeMembro {
  papel_global?: PapelGlobalGestao | "nenhum";
  /** O conjunto COMPLETO de áreas desejado (o que faltar é retirado). */
  areas?: AreaParaGestao[];
  titulo_cargo?: string | null;
  gestor_id?: string | null;
}

// --- Cargos e organograma (PR #59) ------------------------------------------------------------------------------------

export const NIVEIS_DE_CARGO = ["N1", "N2", "N3", "N4", "ESP_AUDITORIA", "ESP_ADMIN"] as const;
export type NivelDeCargo = (typeof NIVEIS_DE_CARGO)[number];
export const ACESSOS = ["nenhum", "so_ve", "cria_edita", "gere_aprova"] as const;
export type AcessoAoModulo = (typeof ACESSOS)[number];

export interface Capacidade {
  modulo: string;
  rotulo: string;
  acesso: AcessoAoModulo;
}

export interface NivelCatalogo {
  nivel: NivelDeCargo;
  nome: string;
  descricao: string;
  /** O que o nível enxerga (escopo de visualização), em palavras. */
  escopo: string;
  membros: number;
  capacidades: Capacidade[];
}

export interface ResumoDeCargos {
  cargos_ativos: number;
  pessoas_ativas: number;
  perfis_gestores: number;
  perfis_so_leitura: number;
}

export interface CatalogoDeCargos {
  resumo: ResumoDeCargos;
  niveis: NivelCatalogo[];
}

export interface NoOrganograma {
  id: string;
  nome: string;
  handle: string | null;
  avatar_url: string | null;
  online: boolean;
  papel: string;
  nivel: NivelDeCargo;
  titulo_cargo: string | null;
  areas: AreaDaPessoa[];
  gestor_id: string | null;
  /** Posição entre irmãos do mesmo gestor (0 = sem ordem definida). */
  ordem_organograma: number;
  /** Posição livre no quadro (canto superior esquerdo do cartão, em pixels do canvas); `null` = layout automático. */
  organograma_x: number | null;
  organograma_y: number | null;
  /** A sessão pode mover esta pessoa (chefia/deputado, com as travas do banco). A decisão real é do banco. */
  pode_mover: boolean;
}

export interface ArvoreOrganograma {
  nos: NoOrganograma[];
  pode_editar: boolean;
}

export interface MovimentoOrganograma {
  /** Presente: muda o gestor (`null` solta em "Sem gestor definido"). Ausente: o gestor não muda. */
  gestor_id?: string | null;
  /** Lista ordenada de quem fica sob o gestor final, incluindo a própria pessoa. */
  irmaos?: string[];
  /** Posição livre no quadro: os dois juntos; `null` nos dois devolve a pessoa ao layout automático (bandeja, se solta). */
  organograma_x?: number | null;
  organograma_y?: number | null;
}

/** Um item do lote do "Auto-organizar": `x` e `y` nulos limpam a posição (layout automático). */
export interface PosicaoDoNo {
  id: string;
  x: number | null;
  y: number | null;
}

export interface DestinatarioEncaminhar {
  id: string;
  nome: string;
  handle: string | null;
  avatar_url: string | null;
  nivel: string;
  titulo_cargo: string | null;
}

export interface EncaminhamentoNovo {
  ref_tipo: TipoDeReferencia;
  ref_id: string;
  destinatario_id?: string;
  area_id?: string;
  comentario?: string;
}

const ehNivel = (v: unknown): v is NivelDeCargo => typeof v === "string" && (NIVEIS_DE_CARGO as readonly string[]).includes(v);
const ehCapacidade = (v: unknown): v is Capacidade =>
  ehObjeto(v) && ehTexto(v.modulo) && ehTexto(v.rotulo) && typeof v.acesso === "string" && (ACESSOS as readonly string[]).includes(v.acesso);

export const ehCatalogoDeCargos = (v: unknown): v is CatalogoDeCargos =>
  ehObjeto(v) &&
  ehObjeto(v.resumo) &&
  ehInteiro(v.resumo.cargos_ativos) &&
  ehInteiro(v.resumo.pessoas_ativas) &&
  ehInteiro(v.resumo.perfis_gestores) &&
  ehInteiro(v.resumo.perfis_so_leitura) &&
  Array.isArray(v.niveis) &&
  v.niveis.every(
    (n) =>
      ehObjeto(n) &&
      ehNivel(n.nivel) &&
      ehTexto(n.nome) &&
      ehTexto(n.descricao) &&
      ehTexto(n.escopo) &&
      ehInteiro(n.membros) &&
      Array.isArray(n.capacidades) &&
      n.capacidades.every(ehCapacidade),
  );

const ehNo = (v: unknown): v is NoOrganograma =>
  ehObjeto(v) &&
  ehTexto(v.id) &&
  ehTexto(v.nome) &&
  ehTextoOuNulo(v.handle) &&
  (v.avatar_url === undefined || ehTextoOuNulo(v.avatar_url)) &&
  typeof v.online === "boolean" &&
  ehTexto(v.papel) &&
  ehNivel(v.nivel) &&
  ehTextoOuNulo(v.titulo_cargo ?? null) &&
  Array.isArray(v.areas) &&
  v.areas.every(ehArea) &&
  ehTextoOuNulo(v.gestor_id ?? null) &&
  ehInteiro(v.ordem_organograma) &&
  ehNumeroOuNulo(v.organograma_x ?? null) &&
  ehNumeroOuNulo(v.organograma_y ?? null) &&
  typeof v.pode_mover === "boolean";

const ehOrganograma = (v: unknown): v is ArvoreOrganograma =>
  ehObjeto(v) && Array.isArray(v.nos) && v.nos.every(ehNo) && typeof v.pode_editar === "boolean";

const ehDestinatario = (v: unknown): v is DestinatarioEncaminhar =>
  ehObjeto(v) &&
  ehTexto(v.id) &&
  ehTexto(v.nome) &&
  ehTextoOuNulo(v.handle) &&
  ehTextoOuNulo(v.avatar_url ?? null) &&
  ehTexto(v.nivel) &&
  ehTextoOuNulo(v.titulo_cargo ?? null);

const ehDestinatarios = (v: unknown): v is { itens: DestinatarioEncaminhar[] } =>
  ehObjeto(v) && Array.isArray(v.itens) && v.itens.every(ehDestinatario);

const seg = encodeURIComponent;

export function criarClienteEquipe(buscar: Buscar = fetch) {
  return {
    resumo: () => pedir(buscar, "/equipe/resumo", ehResumoEquipe),
    pessoa: (id: string) => pedir(buscar, `/equipe/pessoas/${seg(id)}`, ehPerfilEquipe),
    mensagens: (escopo: EscopoMensagens, opcoes: { cursor?: string | null; limite?: number } = {}) => {
      const q = new URLSearchParams({ escopo: escopo.tipo, limite: String(opcoes.limite ?? 30) });
      if (escopo.tipo === "area") q.set("area_id", escopo.areaId);
      if (escopo.tipo === "direta") q.set("com", escopo.com);
      if (opcoes.cursor) q.set("cursor", opcoes.cursor);
      return pedir(buscar, `/equipe/mensagens?${q.toString()}`, ehPagina);
    },
    conversas: () => pedir(buscar, "/equipe/conversas", listaDe(ehConversa)),
    enviar: (corpo: { texto: string; destinatario_id?: string; area_id?: string }) =>
      pedir(buscar, "/equipe/mensagens", ehMensagem, { metodo: "POST", corpo }),
    reagir: (mensagemId: string, emoji: Emoji) =>
      pedir(buscar, `/equipe/mensagens/${seg(mensagemId)}/reacao`, ehResultadoReacao, { metodo: "POST", corpo: { emoji } }),
    marcarConversaLida: (com: string) =>
      pedir(buscar, "/equipe/mensagens/lidas", ehMarcadas, { metodo: "POST", corpo: { com } }),
    cargos: () => pedir(buscar, "/equipe/cargos", ehCatalogoDeCargos),
    organograma: () => pedir(buscar, "/equipe/organograma", ehOrganograma),
    moverNoOrganograma: (id: string, corpo: MovimentoOrganograma) =>
      pedir(buscar, `/equipe/organograma/nos/${seg(id)}`, ehOrganograma, { metodo: "PATCH", corpo }),
    posicionarOrganograma: (itens: PosicaoDoNo[]) =>
      pedir(buscar, "/equipe/organograma/posicoes", ehOrganograma, { metodo: "PATCH", corpo: { itens } }),
    encaminhar: (corpo: EncaminhamentoNovo) => pedir(buscar, "/equipe/encaminhar", ehMensagem, { metodo: "POST", corpo }),
    destinatariosDoEncaminhamento: (tipo: TipoDeReferencia, id: string, q = "") => {
      const params = new URLSearchParams({ ref_tipo: tipo, ref_id: id });
      if (q.trim()) params.set("q", q.trim());
      return pedir(buscar, `/equipe/encaminhar/destinatarios?${params.toString()}`, ehDestinatarios);
    },
    gestaoListar: () => pedir(buscar, "/equipe/gestao/membros", listaDe(ehMembroGestao)),
    gestaoCriar: (corpo: NovoMembro) => pedir(buscar, "/equipe/gestao/membros", ehMembroGestao, { metodo: "POST", corpo }),
    gestaoEditar: (id: string, corpo: EdicaoDeMembro) =>
      pedir(buscar, `/equipe/gestao/membros/${seg(id)}`, ehMembroGestao, { metodo: "PATCH", corpo }),
    gestaoDefinirAtivo: (id: string, ativo: boolean) =>
      pedir(buscar, `/equipe/gestao/membros/${seg(id)}/ativo`, ehMembroGestao, { metodo: "POST", corpo: { ativo } }),
  };
}

export type ClienteEquipe = ReturnType<typeof criarClienteEquipe>;
