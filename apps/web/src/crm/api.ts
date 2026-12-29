// Cliente do CRM30 (PR #59), na mesma origem. Nome, telefone, e-mail e endereço do cidadão chegam já decifrados pela API
// (cifra do ADR 0005 no servidor) e só existem em memória: nada vai para a URL, para o localStorage nem para o log. A
// busca de texto livre viaja em POST (corpo JSON), nunca na query; o id da pessoa é o único dado que entra
// em endereço de navegação (#/crm/pessoa/<uuid>).

import { pedir, type Buscar, type Falha, type Resultado } from "../mesa/api";

export const CATEGORIAS = ["cidadao", "lideranca", "servidor", "entidade", "imprensa", "outro"] as const;
export type Categoria = (typeof CATEGORIAS)[number];
export const ROTULO_CATEGORIA: Record<Categoria, string> = {
  cidadao: "Cidadão",
  lideranca: "Liderança",
  servidor: "Servidor público",
  entidade: "Entidade",
  imprensa: "Imprensa",
  outro: "Outro",
};

export const SITUACOES = ["ativo", "aguardando_retorno", "arquivado"] as const;
/** O que se marca à mão. "Aguardando retorno" sai dos protocolos em aberto, calculado no banco. */
export const SITUACOES_MANUAIS = ["ativo", "arquivado"] as const;
export type Situacao = (typeof SITUACOES)[number];
export const ROTULO_SITUACAO: Record<Situacao, string> = {
  ativo: "Ativo",
  aguardando_retorno: "Aguardando retorno",
  arquivado: "Arquivado",
};

export const SEGMENTOS = [
  "recorrentes",
  "novos_30d",
  "aguardando_retorno",
  "liderancas",
  "sem_interacao_60d",
  "canal_whatsapp_presencial",
] as const;
export type Segmento = (typeof SEGMENTOS)[number];

export interface InfoSegmento {
  rotulo: string;
  descricao: string;
}
export const INFO_SEGMENTO: Record<Segmento, InfoSegmento> = {
  recorrentes: { rotulo: "Recorrentes", descricao: "Cidadãos com 2 ou mais protocolos abertos no gabinete." },
  novos_30d: { rotulo: "Novos (30 dias)", descricao: "Entraram na base nos últimos 30 dias." },
  aguardando_retorno: { rotulo: "Aguardando retorno", descricao: "Têm protocolo aberto e ainda sem resposta entregue." },
  liderancas: { rotulo: "Lideranças e entidades", descricao: "Lideranças comunitárias, associações e entidades." },
  sem_interacao_60d: { rotulo: "Sem interação recente", descricao: "Há mais de 60 dias sem protocolo nem contato." },
  canal_whatsapp_presencial: { rotulo: "Atendimento direto", descricao: "Primeiro contato por WhatsApp ou presencial." },
};

export const ORDENS = ["recente", "protocolos"] as const;
export type Ordem = (typeof ORDENS)[number];
export const ROTULO_ORDEM: Record<Ordem, string> = {
  recente: "Interação mais recente",
  protocolos: "Mais protocolos",
};

export interface ContatoCrm {
  telefone: string | null;
  email: string | null;
  /** Estagiário vê telefone e e-mail mascarados (ADR 0005). */
  mascarado: boolean;
}

export interface EtiquetaCrm {
  id: string;
  nome: string;
}

export interface EtiquetaComTotal extends EtiquetaCrm {
  total: number;
}

export interface PessoaCrm {
  id: string;
  /** Nulo quando a casca ainda não foi hidratada ou quando `cifra_invalida` (as chaves do servidor não abrem a linha). */
  nome: string | null;
  contato: ContatoCrm;
  categoria: Categoria;
  situacao: Situacao;
  municipio_ibge: string | null;
  bairro: string | null;
  origem_principal: string | null;
  etiquetas: EtiquetaCrm[];
  total_protocolos: number;
  ultima_interacao: string | null;
  criado_em: string;
  /** PR #87: a linha existe, mas as chaves de cifra carregadas não a abrem; nome e contato vêm vazios. */
  cifra_invalida?: boolean;
}

export interface PessoaDossie extends PessoaCrm {
  endereco: string | null;
  observacao: string | null;
}

export interface PaginaPessoas {
  itens: PessoaCrm[];
  total: number;
  pagina: number;
  por_pagina: number;
}

export interface AmostraSegmento {
  id: string;
  iniciais: string;
}

export interface ResumoCrm {
  base_total: number;
  novos_30d: number;
  retorno_entregue: number;
  taxa_recorrencia: number;
  protocolos_vinculados: number;
  segmentos: Record<Segmento, number>;
  amostras: Partial<Record<Segmento, AmostraSegmento[]>>;
}

export interface SugestaoPessoa {
  id: string;
  nome: string | null;
  contato: ContatoCrm;
  municipio_ibge: string | null;
  bairro: string | null;
  total_protocolos: number;
  cifra_invalida?: boolean;
}

/** O que o Disk30 precisa para abrir um protocolo já vinculado a uma pessoa (uma `PessoaCrm` também serve). */
export type PessoaParaProtocolo = SugestaoPessoa;

/** Origem do primeiro contato em palavras (os códigos de canal do Disk30). */
export const ROTULO_ORIGEM: Record<string, string> = {
  presencial: "Presencial",
  telefone: "Telefone",
  email: "E-mail",
  formulario: "Formulário",
  whatsapp_business: "WhatsApp",
};
export const rotuloOrigem = (o: string | null): string => (o ? (ROTULO_ORIGEM[o] ?? o) : "Não informada");

export interface ProtocoloDoDossie {
  id: string;
  protocolo: string;
  tema: string | null;
  status_publico: string;
  canal: string;
  municipio_ibge: string | null;
  criada_em: string;
}

export interface CardDoDossie {
  id: string;
  titulo: string;
  status: string;
  area: string | null;
  criado_em: string;
}

// --- Grupos e listas de captação (PR #65) ---------------------------------------------------------------------------
export const ORIGENS_GRUPO = ["audiencia_publica", "evento", "campanha", "territorio", "manual", "outro"] as const;
export type OrigemGrupo = (typeof ORIGENS_GRUPO)[number];
export const ROTULO_ORIGEM_GRUPO: Record<OrigemGrupo, string> = {
  audiencia_publica: "Audiência pública",
  evento: "Evento",
  campanha: "Campanha",
  territorio: "Território",
  manual: "Lista manual",
  outro: "Outro",
};
export interface GrupoCrm {
  id: string;
  nome: string;
  descricao: string | null;
  origem_tipo: OrigemGrupo | string;
  data_evento: string | null;
  cor_token: string;
  criado_em?: string;
  arquivado: boolean;
  total: number;
}
export interface GrupoDaPessoa {
  id: string;
  nome: string;
  origem_tipo: string;
  data_evento: string | null;
  cor_token: string;
  arquivado: boolean;
}
export interface NovoGrupo {
  nome: string;
  descricao?: string | null;
  origem_tipo: OrigemGrupo;
  data_evento?: string | null;
}

export interface Dossie {
  grupos?: GrupoDaPessoa[];
  pode_escrever?: boolean;
  pessoa: PessoaDossie;
  protocolos: ProtocoloDoDossie[];
  cards: CardDoDossie[];
  /** Mesclar exige escrever E ver o contato inteiro (chefia, coordenação e assessoria das duas áreas). */
  pode_mesclar?: boolean;
  /** Outros cadastros com o mesmo nome completo (possíveis duplicatas); só vem para quem pode mesclar. */
  homonimos?: SugestaoPessoa[];
}

// --- mesclagem de cadastros duplicados ------------------------------------------------------------------------------
export type CampoMesclavel = "nome" | "telefone" | "email" | "endereco" | "observacao" | "categoria" | "municipio_ibge" | "bairro";
/** De que lado vem o valor final. "ambas" só vale para a observação. */
export type LadoDoCampo = "principal" | "absorvido" | "ambas";

export interface LadoDaMesclagem {
  pessoa: PessoaDossie;
  /** Volta no pedido: se o cadastro mudar depois da prévia, o servidor recusa. */
  versao: string;
  conversas: number;
  grupos: GrupoDaPessoa[];
}

export interface PreviaMesclagem {
  principal: LadoDaMesclagem;
  absorvido: LadoDaMesclagem;
  /** A união das etiquetas dos dois. */
  etiquetas: string[];
  /** A soma dos protocolos dos dois. */
  protocolos: number;
}

export interface PedidoDeMesclagem {
  origem_id: string;
  versao_principal: string;
  versao_absorvido: string;
  campos: Partial<Record<CampoMesclavel, LadoDoCampo>>;
  /** Telefone ou e-mail descartado continua levando ao principal. Sem pedir, fica livre para outro cadastro. */
  manter_telefone_antigo: boolean;
  manter_email_antigo: boolean;
}

export interface MesclagemFeita {
  pessoa_id: string;
  protocolos: number;
  conversas: number;
  grupos: number;
  etiquetas: number;
}

export interface FiltrosCrm {
  q?: string;
  categoria?: Categoria | "";
  situacao?: Situacao | "";
  segmento?: Segmento | "";
  municipio?: string;
  etiqueta?: string;
  grupo_id?: string;
  ordem?: Ordem;
  pagina?: number;
  por_pagina?: number;
}

export interface NovaPessoaEntrada {
  nome: string;
  telefone?: string | null;
  email?: string | null;
  endereco?: string | null;
  observacao?: string | null;
  categoria: Categoria;
  situacao?: Situacao;
  municipio_ibge?: string | null;
  bairro?: string | null;
  origem_principal?: string | null;
  etiquetas?: string[];
}

export type EdicaoPessoa = Partial<NovaPessoaEntrada>;

// --- formato da resposta ------------------------------------------------------------------------------------------
const ehObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const ehStr = (v: unknown): v is string => typeof v === "string";
const ehStrOuNull = (v: unknown): v is string | null => v === null || typeof v === "string";
const ehNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ehNumOuNull = (v: unknown): v is number | null => v === null || ehNum(v);
const ehLista = (v: unknown, teste: (x: unknown) => boolean): boolean => Array.isArray(v) && v.every(teste);
const dentro = (lista: readonly string[], v: unknown): boolean => typeof v === "string" && lista.includes(v);

function ehContato(v: unknown): v is ContatoCrm {
  return ehObj(v) && ehStrOuNull(v.telefone) && ehStrOuNull(v.email) && typeof v.mascarado === "boolean";
}
/** Ausente (resposta antiga) ou booleano. */
const ehAvisoCifra = (v: unknown): boolean => v === undefined || typeof v === "boolean";
function ehEtiqueta(v: unknown): v is EtiquetaCrm {
  return ehObj(v) && ehStr(v.id) && ehStr(v.nome);
}
export function ehPessoaCrm(v: unknown): v is PessoaCrm {
  return (
    ehObj(v) &&
    ehStr(v.id) &&
    ehStrOuNull(v.nome) &&
    ehAvisoCifra(v.cifra_invalida) &&
    ehContato(v.contato) &&
    dentro(CATEGORIAS, v.categoria) &&
    dentro(SITUACOES, v.situacao) &&
    ehStrOuNull(v.municipio_ibge) &&
    ehStrOuNull(v.bairro) &&
    ehStrOuNull(v.origem_principal) &&
    ehLista(v.etiquetas, ehEtiqueta) &&
    ehNum(v.total_protocolos) &&
    ehStrOuNull(v.ultima_interacao) &&
    ehStr(v.criado_em)
  );
}
function ehPessoaDossie(v: unknown): v is PessoaDossie {
  return ehPessoaCrm(v) && ehStrOuNull((v as unknown as Record<string, unknown>).endereco ?? null) && ehStrOuNull((v as unknown as Record<string, unknown>).observacao ?? null);
}
function ehPagina(v: unknown): v is PaginaPessoas {
  return ehObj(v) && ehLista(v.itens, ehPessoaCrm) && ehNum(v.total) && ehNum(v.pagina) && ehNum(v.por_pagina);
}
export function ehResumoCrm(v: unknown): v is ResumoCrm {
  if (!ehObj(v) || !ehObj(v.segmentos) || !ehObj(v.amostras)) return false;
  const seg = v.segmentos;
  return (
    ehNum(v.base_total) &&
    ehNum(v.novos_30d) &&
    ehNum(v.retorno_entregue) &&
    ehNum(v.taxa_recorrencia) &&
    ehNum(v.protocolos_vinculados) &&
    SEGMENTOS.every((s) => ehNum(seg[s])) &&
    Object.values(v.amostras).every((l) => ehLista(l, (a) => ehObj(a) && ehStr(a.id) && ehStr(a.iniciais)))
  );
}
function ehSugestao(s: unknown): s is SugestaoPessoa {
  return (
    ehObj(s) &&
    ehStr(s.id) &&
    ehStrOuNull(s.nome) &&
    ehAvisoCifra(s.cifra_invalida) &&
    ehContato(s.contato) &&
    ehStrOuNull(s.municipio_ibge) &&
    ehStrOuNull(s.bairro) &&
    ehNum(s.total_protocolos)
  );
}
function ehSugestoes(v: unknown): v is { itens: SugestaoPessoa[]; tem_mais?: boolean } {
  return ehObj(v) && ehLista(v.itens, ehSugestao) && (v.tem_mais === undefined || typeof v.tem_mais === "boolean");
}
function ehDossie(v: unknown): v is Dossie {
  return (
    ehObj(v) &&
    ehPessoaDossie(v.pessoa) &&
    ehLista(v.protocolos, (p) => ehObj(p) && ehStr(p.id) && ehStr(p.protocolo) && ehStrOuNull(p.tema) && ehStr(p.status_publico) && ehStr(p.canal) && ehStrOuNull(p.municipio_ibge) && ehStr(p.criada_em)) &&
    ehLista(v.cards, (c) => ehObj(c) && ehStr(c.id) && ehStr(c.titulo) && ehStr(c.status) && ehStrOuNull(c.area ?? null) && ehStr(c.criado_em)) &&
    (v.homonimos === undefined || ehLista(v.homonimos, ehSugestao))
  );
}
function ehLadoDaMesclagem(v: unknown): v is LadoDaMesclagem {
  return (
    ehObj(v) &&
    ehPessoaDossie(v.pessoa) &&
    ehStr(v.versao) &&
    ehNum(v.conversas) &&
    ehLista(v.grupos, (g) => ehObj(g) && ehStr(g.id) && ehStr(g.nome))
  );
}
function ehPrevia(v: unknown): v is PreviaMesclagem {
  return ehObj(v) && ehLadoDaMesclagem(v.principal) && ehLadoDaMesclagem(v.absorvido) && ehLista(v.etiquetas, ehStr) && ehNum(v.protocolos);
}
function ehMesclagemFeita(v: unknown): v is MesclagemFeita {
  return ehObj(v) && ehStr(v.pessoa_id) && ehNum(v.protocolos) && ehNum(v.conversas) && ehNum(v.grupos) && ehNum(v.etiquetas);
}
function ehGrupo(v: unknown): v is GrupoCrm {
  return ehObj(v) && ehStr(v.id) && ehStr(v.nome) && ehStr(v.origem_tipo) && ehNum(v.total) && typeof v.arquivado === "boolean";
}
function ehGrupos(v: unknown): v is { itens: GrupoCrm[]; pode_escrever: boolean } {
  return ehObj(v) && ehLista(v.itens, ehGrupo) && typeof v.pode_escrever === "boolean";
}
const ehNulo = (v: unknown): v is null => v === null;
function ehAdicao(v: unknown): v is { adicionados: number; pedidos: number } {
  return ehObj(v) && ehNum(v.adicionados) && ehNum(v.pedidos);
}
function ehEtiquetas(v: unknown): v is { itens: EtiquetaComTotal[] } {
  return ehObj(v) && ehLista(v.itens, (e) => ehObj(e) && ehStr(e.id) && ehStr(e.nome) && ehNum(e.total));
}

const seg = encodeURIComponent;

/** Os filtros viram a query (só os que estão em uso). O texto da busca é a única parte livre. */
export function corpoBuscaCrm(f: FiltrosCrm): Record<string, string | number> {
  const bruto: Record<string, string | number | null | undefined> = {
    q: f.q?.trim() || null,
    categoria: f.categoria || null,
    situacao: f.situacao || null,
    segmento: f.segmento || null,
    municipio: f.municipio || null,
    etiqueta: f.etiqueta || null,
    grupo_id: f.grupo_id || null,
    ordem: f.ordem && f.ordem !== "recente" ? f.ordem : null,
    pagina: f.pagina && f.pagina > 1 ? f.pagina : null,
    por_pagina: f.por_pagina ?? null,
  };
  return Object.fromEntries(Object.entries(bruto).filter(([, v]) => v !== null && v !== undefined)) as Record<
    string,
    string | number
  >;
}

/**
 * Campos do `<form method="post">` da exportação: o mesmo recorte da lista, sem paginação. É formulário porque a busca
 * textual é dado pessoal (não entra em URL) e o navegador baixa o anexo sozinho, sem a tela montar o arquivo.
 */
export function corpoExportacaoCrm(f: FiltrosCrm, incluirContato: boolean): Record<string, string | boolean> {
  const { pagina: _p, por_pagina: _pp, ...recorte } = corpoBuscaCrm(f);
  return { ...(recorte as Record<string, string>), incluir_contato: incluirContato };
}

/** Falha do cadastro; no 409 de duplicidade traz o id da pessoa que já está na base (para abrir o dossiê dela). */
export type FalhaCadastro = Falha & { existente_id?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O id existente no corpo do 409: `pessoa_id`, `existente_id` ou `id`, na raiz ou dentro de `detail`. Só UUID vale. */
function idDoCorpoDuplicado(corpo: unknown): string | undefined {
  const alvos = [corpo, ehObj(corpo) ? corpo.detail : undefined];
  for (const a of alvos) {
    if (!ehObj(a)) continue;
    for (const chave of ["pessoa_id", "existente_id", "id"]) {
      const v = a[chave];
      if (ehStr(v) && UUID.test(v)) return v.toLowerCase();
    }
  }
  return undefined;
}

async function criarPessoa(buscar: Buscar, corpo: NovaPessoaEntrada): Promise<Resultado<PessoaDossie> | FalhaCadastro> {
  try {
    const r = await buscar("/crm/pessoas", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
    });
    const dados: unknown = await r.json().catch(() => null);
    if (!r.ok) {
      const detalhe = ehObj(dados) ? dados.detail : undefined;
      const codigo = ehStr(detalhe) && /^[a-z_]+$/.test(detalhe) ? detalhe : r.status === 422 ? "dados_invalidos" : `http_${r.status}`;
      const existente = r.status === 409 ? idDoCorpoDuplicado(dados) : undefined;
      return { ok: false, status: r.status, codigo, ...(existente ? { existente_id: existente } : {}) };
    }
    return ehPessoaDossie(dados) ? { ok: true, dados } : { ok: false, status: r.status, codigo: "resposta_invalida" };
  } catch {
    return { ok: false, status: 0, codigo: "sem_conexao" };
  }
}

export function criarClienteCrm(buscar: Buscar = fetch) {
  return {
    resumo: () => pedir(buscar, "/crm/resumo", ehResumoCrm),
    // POST: nome, telefone e e-mail digitados na busca nunca vão para a URL nem para o log de acesso.
    listar: (filtros: FiltrosCrm = {}) =>
      pedir(buscar, "/crm/pessoas/buscar", ehPagina, { metodo: "POST", corpo: corpoBuscaCrm(filtros) }),
    /** Autocomplete do "Novo protocolo" (3 caracteres ou mais). */
    sugerir: (q: string) => pedir(buscar, "/crm/pessoas/sugerir", ehSugestoes, { metodo: "POST", corpo: { q: q.trim() } }),
    dossie: (id: string) => pedir(buscar, `/crm/pessoas/${seg(id)}`, ehDossie),
    /** Os dois cadastros lado a lado, sem gravar: `principalId` fica, `origemId` é absorvido. */
    previaMesclagem: (principalId: string, origemId: string) =>
      pedir(buscar, `/crm/pessoas/${seg(principalId)}/mesclagem/${seg(origemId)}`, ehPrevia),
    mesclar: (principalId: string, corpo: PedidoDeMesclagem) =>
      pedir(buscar, `/crm/pessoas/${seg(principalId)}/mesclagem`, ehMesclagemFeita, { metodo: "POST", corpo }),
    criar: (corpo: NovaPessoaEntrada) => criarPessoa(buscar, corpo),
    editar: (id: string, corpo: EdicaoPessoa) =>
      pedir(buscar, `/crm/pessoas/${seg(id)}`, ehPessoaDossie, { metodo: "PATCH", corpo }),
    grupos: () => pedir(buscar, "/crm/grupos", ehGrupos),
    criarGrupo: (corpo: NovoGrupo) => pedir(buscar, "/crm/grupos", ehGrupo, { metodo: "POST", corpo }),
    editarGrupo: (id: string, corpo: Partial<NovoGrupo> & { arquivado?: boolean }) =>
      pedir(buscar, `/crm/grupos/${seg(id)}`, ehGrupo, { metodo: "PATCH", corpo }),
    apagarGrupo: (id: string) =>
      pedir(buscar, `/crm/grupos/${seg(id)}`, (v): v is { membros_desvinculados: number } => ehObj(v) && ehNum(v.membros_desvinculados), { metodo: "DELETE" }),
    membrosDoGrupo: (id: string, pagina = 1) => pedir(buscar, `/crm/grupos/${seg(id)}/membros?pagina=${String(pagina)}&por_pagina=50`, ehPagina),
    adicionarAoGrupo: (id: string, pessoaIds: string[], origemNota?: string) =>
      pedir(buscar, `/crm/grupos/${seg(id)}/membros`, ehAdicao, {
        metodo: "POST",
        corpo: { pessoa_ids: pessoaIds, ...(origemNota !== undefined && origemNota !== "" ? { origem_nota: origemNota } : {}) },
      }),
    /** CSV cru no corpo (text/csv), sem multipart: o servidor lê, neutraliza fórmulas e cifra cada contato (PR #66). */
    importarCsv: (id: string, arquivo: File) =>
      pedir(buscar, `/crm/grupos/${seg(id)}/importar-csv`, ehImportacao, {
        metodo: "POST",
        arquivo: new File([arquivo], "contatos.csv", { type: "text/csv" }),
        semNomeDoArquivo: true,
      }),
    /**
     * Importar CSV geral (PR #68): sem `grupo_id` nem `novo_grupo_nome`, só entra na base; com um deles, também vai para o
     * grupo existente ou para um grupo criado na hora. Os dois juntos o servidor recusa (`grupo_ambiguo`).
     */
    importarCsvGeral: (destino: { grupo_id?: string; novo_grupo_nome?: string }, arquivo: File) => {
      const q = new URLSearchParams();
      if (destino.grupo_id !== undefined) q.set("grupo_id", destino.grupo_id);
      if (destino.novo_grupo_nome !== undefined) q.set("novo_grupo_nome", destino.novo_grupo_nome);
      const texto = q.toString();
      return pedir(buscar, `/crm/importar-csv${texto === "" ? "" : `?${texto}`}`, ehImportacao, {
        metodo: "POST",
        arquivo: new File([arquivo], "contatos.csv", { type: "text/csv" }),
        semNomeDoArquivo: true,
      });
    },
    removerDoGrupo: (id: string, pessoaId: string) => pedir(buscar, `/crm/grupos/${seg(id)}/membros/${seg(pessoaId)}`, ehNulo, { metodo: "DELETE" }),
    etiquetas: () => pedir(buscar, "/crm/etiquetas", ehEtiquetas),
  };
}

export type ClienteCrm = ReturnType<typeof criarClienteCrm>;

export interface ResultadoImportacao {
  importados: number;
  atualizados: number;
  ja_no_grupo: number;
  ignorados: number;
  motivos: Record<string, number>;
  linhas: number;
  vinculados_agora: number;
  /** Só na importação geral (PR #68): quantos já estavam na base, com ou sem grupo. */
  ja_existiam?: number;
  grupo_id?: string | null;
  grupo_criado?: boolean;
}
const ehImportacao = (v: unknown): v is ResultadoImportacao =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as ResultadoImportacao).importados === "number" &&
  typeof (v as ResultadoImportacao).ignorados === "number" &&
  typeof (v as ResultadoImportacao).motivos === "object";

const ERROS_CRM: Record<string, string> = {
  csv_vazio: "O arquivo está vazio.",
  grupo_ambiguo: "Escolha um grupo existente OU um nome de grupo novo, não os dois.",
  csv_invalido: "Não foi possível ler o CSV. Salve como CSV (vírgula ou ponto e vírgula).",
  cabecalho_invalido: "A primeira linha precisa ter a coluna nome e ao menos telefone ou e-mail.",
  csv_linhas_demais: "O arquivo passa de 2000 linhas. Divida em arquivos menores.",
  csv_sem_linhas: "O arquivo só tem o cabeçalho.",
  corpo_grande_demais: "O arquivo passa de 2 MB. Divida em arquivos menores.",
  telefone_invalido: "Informe um telefone brasileiro válido com DDD (ex.: (21) 99999-9999).",
  email_invalido: "Informe um endereço de e-mail válido.",
  nome_invalido: "Informe o nome (até 200 caracteres).",
  contato_duplicado: "Já existe uma pessoa na base com este telefone ou e-mail.",
  duplicado: "Já existe uma pessoa na base com este telefone ou e-mail.",
  cifra_indisponivel: "Os dados pessoais não estão disponíveis neste ambiente.",
  cifra_invalida: "Não foi possível abrir os dados desta pessoa.",
  nada_a_alterar: "Nenhuma alteração para salvar.",
  contato_mascarado: "Digite o telefone ou o e-mail por inteiro: valor parcial não é salvo.",
  contato_protegido: "Este telefone ou e-mail já está cadastrado e seu perfil não altera nem apaga. Nada foi salvo.",
  contato_invalido: "Confira os dados (telefone com DDD e e-mail válido).",
  contato_ilegivel: "Não foi possível abrir o contato deste cadastro agora, então nada foi alterado.",
  etiqueta_invalida: "Confira as etiquetas (até 40 caracteres cada).",
  grupo_duplicado: "Já existe um grupo com esse nome.",
  grupos_demais: "Você chegou ao limite de grupos do CRM30.",
  lote_invalido: "Escolha de 1 a 500 contatos por vez.",
  mesma_pessoa: "Escolha dois cadastros diferentes para mesclar.",
  ja_mesclado: "Um destes cadastros já foi mesclado em outro. Feche e abra o dossiê de novo.",
  cadastro_alterado: "Um dos cadastros mudou depois da comparação. Recarregue para conferir os dados atuais.",
  etiquetas_demais: "Juntos, os dois cadastros passam de 20 etiquetas. Remova algumas antes de mesclar.",
  observacao_longa: "As duas observações juntas passam de 2000 caracteres. Escolha uma delas.",
  campo_invalido: "Só a observação pode juntar os dois valores.",
};

export function mensagemErroCrm(codigo: string, status: number): string {
  if (ERROS_CRM[codigo]) return ERROS_CRM[codigo];
  if (status === 401) return "Sua sessão terminou. Entre de novo para continuar.";
  if (status === 403) return "Você não tem permissão para esta ação no CRM30.";
  if (status === 404) return "Pessoa não encontrada.";
  if (status === 409) return "Já existe uma pessoa na base com este telefone ou e-mail.";
  return "Não foi possível concluir a operação. Tente de novo.";
}

/** 409 de duplicidade: o servidor devolve o id da pessoa que já existe no corpo? Só o status é garantido. */
export const ehDuplicidade = (status: number, codigo: string): boolean =>
  status === 409 || codigo === "contato_duplicado" || codigo === "duplicado";
