import type {
  CardLista,
  CorEtiqueta,
  Falha,
  FaixaDeAtividade,
  Prioridade,
  RelogioSla,
  ResultadoSla,
  SituacaoPrazo,
  SituacaoSla,
  Status,
} from "./api";
import { STATUS } from "./api";
import { hojeBrasilia } from "../lib/datas";

export const ROTULO_STATUS: Record<Status, string> = {
  backlog: "Backlog",
  a_fazer: "A fazer",
  em_andamento: "Em andamento",
  aguardando_terceiro: "Aguardando terceiro",
  em_revisao: "Em revisão",
  concluido: "Concluído",
  cancelado: "Cancelado",
};

export interface Coluna {
  id: string;
  titulo: string;
  status: Status[];
  /** Classe do filete e do ponto de estágio (token --estagio-*). Decorativo: o nome da coluna está escrito. */
  estagio: string;
  pontoEstagio: string;
}

/** As 6 colunas do quadro (o plano, "Status do card"): concluído e cancelado dividem a última. */
export const COLUNAS: Coluna[] = [
  { id: "backlog", titulo: "Backlog", status: ["backlog"], estagio: "border-t-estagio-backlog", pontoEstagio: "bg-estagio-backlog" },
  { id: "a_fazer", titulo: "A fazer", status: ["a_fazer"], estagio: "border-t-estagio-a-fazer", pontoEstagio: "bg-estagio-a-fazer" },
  {
    id: "em_andamento",
    titulo: "Em andamento",
    status: ["em_andamento"],
    estagio: "border-t-estagio-andamento",
    pontoEstagio: "bg-estagio-andamento",
  },
  {
    id: "aguardando_terceiro",
    titulo: "Aguardando terceiro",
    status: ["aguardando_terceiro"],
    estagio: "border-t-estagio-aguardando",
    pontoEstagio: "bg-estagio-aguardando",
  },
  {
    id: "em_revisao",
    titulo: "Em revisão",
    status: ["em_revisao"],
    estagio: "border-t-estagio-revisao",
    pontoEstagio: "bg-estagio-revisao",
  },
  // "Encerrados": cada card da coluna mostra o badge de concluído ou cancelado.
  {
    id: "encerrado",
    titulo: "Encerrados",
    status: ["concluido", "cancelado"],
    estagio: "border-t-estagio-encerrado",
    pontoEstagio: "bg-estagio-encerrado",
  },
];

/** O ponto do estágio (o mesmo do quadro) de cada status: a Tabela e o painel "Sem prazo" do Cronograma o usam. */
export const PONTO_DO_STATUS = Object.fromEntries(COLUNAS.flatMap((c) => c.status.map((st) => [st, c.pontoEstagio]))) as Record<
  Status,
  string
>;

/** As colunas abertas do quadro: entre quaisquer duas delas o card anda livre, para frente ou para trás (migration 0023). */
export const STATUS_ABERTOS: readonly Status[] = ["backlog", "a_fazer", "em_andamento", "aguardando_terceiro", "em_revisao"];
/** De onde um card pode ser concluído: só de quem está sendo feito ou já está em revisão (0023 mantém a regra da 0001). */
const CONCLUEM_DE: readonly Status[] = ["em_andamento", "em_revisao"];

/**
 * Espelho de mesa.transicao_permitida (migrations 0001, 0014 e 0023), só para decidir quais botões e colunas mostrar.
 * Quem decide é o banco: um botão a mais aqui só daria um erro "transicao_invalida" lá. Desde a 0023: toda coluna aberta
 * vai a qualquer outra coluna aberta e a "cancelado" (o motivo continua obrigatório); "concluido" só de em andamento e em
 * revisão; concluído e cancelado são terminais. A regra vem de duas listas, não de 27 pares escritos à mão.
 */
export const TRANSICOES: Record<Status, Status[]> = Object.fromEntries(
  STATUS.map((de) => [
    de,
    STATUS.filter((para) => {
      if (!STATUS_ABERTOS.includes(de) || para === de) return false;
      if (para === "concluido") return CONCLUEM_DE.includes(de);
      return true; // outra coluna aberta ou "cancelado"
    }),
  ]),
) as Record<Status, Status[]>;

/**
 * O próximo passo natural do card (o botão primário do detalhe): começar o que está parado, e concluir o que está andando
 * ou em revisão. Sem permissão de concluir, o andamento vai para a revisão. Encerrado não tem próximo passo. A regra de
 * verdade é do banco (revisão obrigatória, checklist completo): aqui só se escolhe qual botão fica em destaque.
 */
export function proximoPasso(status: Status, podeConcluir: boolean): Status | null {
  switch (status) {
    case "backlog":
    case "a_fazer":
    case "aguardando_terceiro":
      return "em_andamento";
    case "em_andamento":
      return podeConcluir ? "concluido" : "em_revisao";
    case "em_revisao":
      return podeConcluir ? "concluido" : "em_andamento";
    default:
      return null;
  }
}

/** Um tipo com revisão obrigatória só conclui a partir de "Em revisão" (o banco confere; aqui só não se oferece o beco). */
export function concluivel({ status, exige_revisao }: Pick<CardLista, "status" | "exige_revisao">): boolean {
  return !exige_revisao || status === "em_revisao";
}

/** Para onde um card em revisão volta quando é devolvido para ajustes: a API exige o motivo (422 sem ele). */
const DEVOLUCOES: readonly Status[] = ["backlog", "a_fazer", "em_andamento"];
export function ehDevolucao(de: Status, para: Status): boolean {
  return de === "em_revisao" && DEVOLUCOES.includes(para);
}

export const ROTULO_ACAO: Record<Status, string> = {
  backlog: "Voltar ao backlog",
  a_fazer: "Mover para A fazer",
  em_andamento: "Iniciar (em andamento)",
  aguardando_terceiro: "Aguardar terceiro",
  em_revisao: "Enviar para revisão",
  concluido: "Concluir",
  cancelado: "Cancelar card",
};

export const ROTULO_PRIORIDADE: Record<Prioridade, string> = {
  baixa: "Baixa",
  media: "Média",
  alta: "Alta",
  urgente: "Urgente",
};

/** Pílulas coloridas semânticas para todas as 4 prioridades (AA+ nas 4 paletas × 2 modos) com ponto indicador. */
export const CLASSE_PRIORIDADE: Record<Prioridade, string> = {
  urgente: "border-urgente bg-urgente text-sobre-urgente",
  alta: "border-sobre-prioridade-alta/25 bg-prioridade-alta text-sobre-prioridade-alta",
  media: "border-sobre-prioridade-media/25 bg-prioridade-media text-sobre-prioridade-media",
  baixa: "border-sobre-prioridade-baixa/25 bg-prioridade-baixa text-sobre-prioridade-baixa",
};

export const PONTO_PRIORIDADE: Record<Prioridade, string> = {
  urgente: "bg-ponto-prioridade-urgente",
  alta: "bg-ponto-prioridade-alta",
  media: "bg-ponto-prioridade-media",
  baixa: "bg-ponto-prioridade-baixa",
};

export type EstadoPrazo = "vencido" | "proximo" | "concluido" | "normal";

/** "2027-03-01" -> dias desde o hoje de São Paulo (o do servidor), negativo se já passou. */
function diasAte(iso: string, hoje: Date): number {
  const [a, m, d] = iso.slice(0, 10).split("-").map(Number);
  const alvo = Date.UTC(a ?? 0, (m ?? 1) - 1, d ?? 1);
  const [ha, hm, hd] = hojeBrasilia(hoje).split("-").map(Number);
  const base = Date.UTC(ha ?? 0, (hm ?? 1) - 1, hd ?? 1);
  return Math.round((alvo - base) / 86_400_000);
}

/** Cor semântica do prazo: concluído verde; vencido vermelho; hoje até 2 dias, atenção; o resto neutro. */
export function estadoDoPrazo(card: Pick<CardLista, "prazo_interno" | "status">, hoje = new Date()): EstadoPrazo | null {
  return card.prazo_interno ? estadoDaData(card.prazo_interno, card.status, hoje) : null;
}

/** A mesma regra para qualquer das datas do card (interna ou externa). */
function estadoDaData(data: string, status: CardLista["status"], hoje: Date): EstadoPrazo {
  if (status === "concluido") return "concluido";
  if (status === "cancelado") return "normal";
  const dias = diasAte(data, hoje);
  if (dias < 0) return "vencido";
  if (dias <= 2) return "proximo";
  return "normal";
}

export const CLASSE_PRAZO: Record<EstadoPrazo, string> = {
  vencido: "border-perigo bg-perigo-suave text-perigo",
  proximo: "border-destaque bg-destaque text-sobre-destaque",
  concluido: "border-sucesso bg-sucesso-suave text-sucesso",
  normal: "border-borda-cartao bg-transparent text-texto-fraco",
};

export const ROTULO_PRAZO: Record<EstadoPrazo, string> = {
  vencido: "vencido",
  proximo: "vence em breve",
  concluido: "concluído",
  normal: "",
};

// --- SLA (migration 0011): a situação vem pronta do banco; aqui só rótulo e cor ----------------------------------------
/** O selo só aparece quando pede atenção: "no prazo" não desenha nada, para o cartão continuar limpo. */
export const SITUACOES_COM_SELO = ["atencao", "estourado", "pausado"] as const satisfies readonly SituacaoSla[];

export const ROTULO_SITUACAO_SLA: Record<SituacaoSla, string> = {
  no_prazo: "No prazo",
  atencao: "Atenção",
  estourado: "Atrasado",
  pausado: "Pausado",
};

export const CLASSE_SITUACAO_SLA: Record<SituacaoSla, string> = {
  no_prazo: "border-sucesso bg-sucesso-suave text-sucesso",
  atencao: "border-destaque bg-destaque text-sobre-destaque",
  estourado: "border-perigo bg-perigo-suave text-perigo",
  pausado: "border-borda-cartao bg-transparent text-texto-fraco",
};

export const ROTULO_RELOGIO_SLA: Record<RelogioSla, string> = {
  primeira_acao: "1ª ação",
  conclusao: "Conclusão",
};

export const ROTULO_RESULTADO_SLA: Record<ResultadoSla, string> = {
  no_prazo: "cumprida no prazo",
  estourado: "cumprida com atraso",
  cancelado: "encerrada pelo cancelamento",
};

/**
 * O link da base legal só vira <a> se for https de verdade (o banco já exige, a tela confere de novo). Qualquer outra
 * coisa (javascript:, data:, http:, texto solto) volta null e a tela mostra só o texto.
 */
export function urlSegura(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    // Sem credenciais embutidas (https://usuario:senha@host): o banco e a API já recusam, a tela confere de novo.
    return u.protocol === "https:" && u.hostname !== "" && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/** Iniciais para o avatar: primeira letra do primeiro e do último nome ("Chefia Teste" -> "CT"). */
export function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "?";
  const primeira = partes[0]?.[0] ?? "";
  const ultima = partes.length > 1 ? (partes[partes.length - 1]?.[0] ?? "") : "";
  return (primeira + ultima).toUpperCase();
}

/** O que falta para o prazo externo ser aceito (o banco exige base legal e link https; a tela só adianta o aviso). */
export function errosDoPrazoExterno(data: string, base: string, url: string): { base?: string; url?: string } {
  if (!data) return {};
  const link = url.trim();
  return {
    ...(base.trim() ? {} : { base: "Informe a base legal ou a referência." }),
    ...(link.startsWith("https://") && !/[\s\\]/.test(link) && urlSegura(link) !== null
      ? {}
      : { url: "O link precisa começar com https://, sem espaços, usuário nem senha." }),
  };
}

// --- etiquetas e situação de prazo (migration 0015) ----------------------------------------------------------------
/**
 * Par fundo + texto de cada cor (tokens --etiqueta-* e --sobre-etiqueta-*, AA conferido no identidade.test.ts). A borda é
 * o próprio texto a 40%: o fundo suave fica perto do cartão, e a borda desenha a pílula. O nome vai sempre escrito.
 */
export const CLASSE_ETIQUETA: Record<CorEtiqueta, string> = {
  cinza: "border-sobre-etiqueta-cinza/40 bg-etiqueta-cinza text-sobre-etiqueta-cinza",
  azul: "border-sobre-etiqueta-azul/40 bg-etiqueta-azul text-sobre-etiqueta-azul",
  ciano: "border-sobre-etiqueta-ciano/40 bg-etiqueta-ciano text-sobre-etiqueta-ciano",
  verde: "border-sobre-etiqueta-verde/40 bg-etiqueta-verde text-sobre-etiqueta-verde",
  amarelo: "border-sobre-etiqueta-amarelo/40 bg-etiqueta-amarelo text-sobre-etiqueta-amarelo",
  laranja: "border-sobre-etiqueta-laranja/40 bg-etiqueta-laranja text-sobre-etiqueta-laranja",
  vermelho: "border-sobre-etiqueta-vermelho/40 bg-etiqueta-vermelho text-sobre-etiqueta-vermelho",
  roxo: "border-sobre-etiqueta-roxo/40 bg-etiqueta-roxo text-sobre-etiqueta-roxo",
};

export const ROTULO_COR: Record<CorEtiqueta, string> = {
  cinza: "Cinza",
  azul: "Azul",
  ciano: "Ciano",
  verde: "Verde",
  amarelo: "Amarelo",
  laranja: "Laranja",
  vermelho: "Vermelho",
  roxo: "Roxo",
};

export const ROTULO_SITUACAO_PRAZO: Record<SituacaoPrazo, string> = {
  atrasado: "Atrasado",
  atencao: "Atenção",
  sem_prazo: "Sem prazo",
  em_dia: "Em dia",
};

/** Mesmas cores do prazo do cartão: atrasado vermelho suave, atenção amarelo com texto azul, o resto neutro. */
export const CLASSE_SITUACAO_PRAZO: Record<SituacaoPrazo, string> = {
  atrasado: "border-perigo bg-perigo-suave text-perigo",
  atencao: "border-destaque bg-destaque text-sobre-destaque",
  sem_prazo: "border-borda-cartao bg-transparent text-texto-fraco",
  em_dia: "border-borda-cartao bg-transparent text-texto-fraco",
};

// --- atividade recente (migration 0022) ----------------------------------------------------------------------------
export const ROTULO_ATIVIDADE: Record<FaixaDeAtividade, string> = {
  ativos_24h: "Com atividade nas últimas 24 horas",
  ativos_7d: "Com atividade nos últimos 7 dias",
  parado_7d: "Parados há mais de 7 dias",
  parado_14d: "Parados há mais de 14 dias",
  parado_30d: "Parados há mais de 30 dias",
};

/** "2027-03-01" -> "01/03/2027". Só a data, sem fuso (o prazo interno é uma data). */
export function dataCurta(iso: string | null): string {
  if (!iso) return "";
  const [a, m, d] = iso.slice(0, 10).split("-");
  return a && m && d ? `${d}/${m}/${a}` : "";
}

/** "2026-11-29T21:03:00+00:00" -> "29/11/2026 21:03" no fuso do navegador. */
export function dataHora(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return "";
  const dois = (n: number) => String(n).padStart(2, "0");
  return `${dois(data.getDate())}/${dois(data.getMonth() + 1)}/${data.getFullYear()} ${dois(data.getHours())}:${dois(data.getMinutes())}`;
}

const MENSAGEM: Record<string, string> = {
  sem_permissao: "Só a Comunicação, a chefia e o deputado alteram a Imprensa.",
  pauta_ja_registrada: "Esta pauta já foi registrada na Imprensa.",
  municipio_obrigatorio: "Escolha a cidade para ver os bairros.",
  projetos_demais: "Você chegou ao limite de projetos da Consulta30. Apague um que não use mais.",
  conversas_demais: "Você chegou ao limite de conversas da Consulta30. Apague as antigas.",
  conversa_longa_demais: "Esta conversa ficou longa demais. Comece uma nova conversa.",
  anexos_demais: "Esta conversa já tem anexos demais.",
  anexo_ja_enviado: "Este arquivo já foi enviado nesta conversa.",
  grupos_demais: "Você chegou ao limite de grupos do CRM30.",
  grupo_duplicado: "Já existe um grupo com esse nome.",
  lote_invalido: "Escolha de 1 a 500 contatos por vez.",
  versao_desatualizada: "Este card mudou desde que você o abriu. Recarregue para ver a versão atual.",
  limite_wip: "A pessoa responsável já tem 3 cards em andamento, o limite da Mesa.",
  transicao_invalida: "Essa mudança de status não é permitida a partir do status atual.",
  devolver_exige_motivo: "Para devolver um card em revisão, informe o motivo.",
  exige_revisao: "Este tipo de card só pode ser concluído depois de passar por Em revisão.",
  checklist_incompleto: "O checklist de pronto deste tipo de card ainda não está completo.",
  cancelar_exige_motivo: "Para cancelar, informe o motivo.",
  mesmo_status: "O card já está nesse status.",
  status_inicial_invalido: "Um card novo começa em Backlog ou A fazer.",
  responsavel_fora_da_area: "Essa pessoa não pode ser responsável por cards desta área.",
  prazo_externo_sem_base_legal: "Prazo externo só com a base legal e o link da fonte.",
  card_encerrado_sem_troca_de_tipo: "Card encerrado não troca de tipo.",
  origem_invalida: "Confira a origem do card: rotina pede a descrição; iniciativa, o identificador.",
  titulo_invalido: "O título está vazio ou passou do tamanho máximo (200 no card, 120 no link, 80 no checklist).",
  referencia_invalida: "Algum item escolhido não existe mais. Recarregue e tente de novo.",
  nada_a_alterar: "Nenhuma alteração para salvar.",
  campo_nao_anulavel: "Um campo obrigatório ficou vazio.",
  texto_invalido: "O item precisa ter de 1 a 200 caracteres, sem caracteres de controle.",
  limite_de_checklists: "Este card já tem 10 checklists, o máximo.",
  limite_de_itens: "Este checklist já tem 50 itens, o máximo.",
  limite_de_itens_no_card: "Este card já tem 200 itens de checklist no total, o máximo.",
  ordem_invalida: "A ordem não confere com os checklists do card. Recarregue e tente de novo.",
  revisor_nao_elegivel: "Essa pessoa não pode aprovar cards desta área. Escolha outro revisor.",
  tipo_de_outra_area: "Esse tipo de card é de outra área. Escolha um tipo da área do card.",
  comentario_invalido: "O comentário precisa ter texto, com até 2000 caracteres.",
  url_invalida: "O link precisa começar com https://, ter um endereço e não ter usuário, senha nem espaços.",
  limite_de_links: "Este card já tem 50 links, o máximo.",
  mencionados_demais: "Um comentário menciona no máximo 10 pessoas.",
  limite_de_observadores: "Este card já tem 200 pessoas seguindo, o máximo.",
  card_restrito_sem_convite: "Cards restritos não aceitam convite entre áreas.",
  limite_de_convites: "Este card já tem 20 pessoas convidadas, o máximo.",
  convite_a_si_mesmo: "Você já tem acesso a este card.",
  convite_ja_existe: "Essa pessoa já tem acesso a este card.",
  usuario_inativo: "Essa pessoa não está mais ativa na equipe.",
  handle_invalido: "Informe um @handle válido (ex.: @nome.sobrenome) ou escolha alguém da lista.",
  nome_invalido: "O nome da etiqueta precisa ter de 1 a 40 caracteres, sem caracteres de controle.",
  cor_invalida: "Escolha uma das 8 cores da lista.",
  etiqueta_duplicada: "Já existe uma etiqueta com esse nome aqui (maiúsculas e minúsculas contam como iguais).",
  etiqueta_inativa: "Essa etiqueta foi desativada e não marca cards novos.",
  etiqueta_de_outra_area: "Essa etiqueta é de outra área. Use uma da área do card ou do gabinete.",
  limite_de_etiquetas: "Este card já tem 10 etiquetas, o máximo.",
  etiqueta_ja_aplicada: "O card já tem essa etiqueta.",
  // Anexos (0016). Nunca repetem o nome nem o conteúdo do arquivo.
  arquivo_vazio: "O arquivo está vazio.",
  arquivo_grande_demais: "O arquivo passa de 10 MB. Envie um menor.",
  tipo_nao_permitido: "Só entram imagens PNG, JPEG ou WebP e arquivos PDF.",
  tipo_diferente_do_declarado:
    "O conteúdo do arquivo não é do tipo que o nome indica. Salve de novo como PNG, JPEG, WebP ou PDF.",
  imagem_invalida: "Não foi possível ler a imagem. Ela pode estar corrompida.",
  imagem_pixels: "A imagem é grande demais (mais de 40 megapixels). Reduza e envie de novo.",
  imagem_grande_demais: "A imagem, depois de tratada, passa de 10 MB. Reduza e envie de novo.",
  pdf_invalido: "O PDF está incompleto ou corrompido.",
  pdf_protegido: "PDF com senha ou protegido não entra. Envie uma cópia sem proteção.",
  pdf_com_conteudo_ativo: "O PDF tem conteúdo ativo (script ou arquivo embutido) e foi recusado.",
  arquivo_infectado: "O antivírus recusou o arquivo.",
  antivirus_indisponivel: "O antivírus não respondeu e, por segurança, nada foi guardado. Tente de novo em instantes.",
  storage_indisponivel: "O armazenamento de arquivos não respondeu. Tente de novo em instantes.",
  processamento_indisponivel: "Não foi possível tratar o arquivo agora. Tente de novo em instantes.",
  anexos_indisponiveis: "Os anexos não estão ativados neste ambiente.",
  envio_demorou_demais: "O envio demorou demais e foi cortado. Tente de novo.",
  limite_de_anexos: "Este card já tem 20 anexos, o máximo.",
  limite_de_envios: "Você enviou muitos arquivos na última hora (o limite é 60). Tente mais tarde.",
  nome_do_arquivo_invalido: "O nome do arquivo não pôde ser usado. Renomeie e envie de novo.",
  anexo_ilegivel: "Este anexo falhou na verificação de integridade e não foi aberto.",
  dados_invalidos: "Confira os campos do formulário.",
  // Agenda, mural e Google (0041).
  google_indisponivel: "A conexão com o Google não está ativada neste ambiente. A Agenda segue em modo local.",
  google_nao_conectado: "Conecte o Google Calendar em Conexões para gerar o link do Meet.",
  drive_nao_autorizado: "Autorize o acesso ao Drive em Conexões para usar documentos.",
  pasta_raiz_nao_configurada: "A Pasta Raiz do Drive ainda não foi configurada. Peça à chefia em Conexões.",
  google_falhou: "O Google não respondeu agora. Tente de novo em instantes.",
  cofre_indisponivel: "O Cofre precisa da chave de cifra do servidor, que não está ativa neste ambiente.",
  chave_desconhecida: "Essa chave não existe no Cofre.",
  chave_fora_do_conector: "Essa chave não pertence a este conector.",
  nada_a_gravar: "Preencha ao menos um campo para salvar.",
  documentos_demais: "Já há 30 documentos do Drive vinculados, o máximo.",
  documento_ja_vinculado: "Esse documento já está vinculado.",
  sem_acesso_fiscal: "O Fiscal30 é restrito à equipe de Fiscalização, Chefia e Deputado.",
  sem_acesso_cockpit: "O Cockpit é restrito à Chefia e ao Deputado.",
  evidencias_demais: "Este dossiê já tem 200 evidências, o máximo.",
  encaminhamentos_demais: "Este dossiê já tem 100 encaminhamentos, o máximo.",
  dossie_ja_tem_demanda: "Este dossiê já virou uma demanda no Flow30.",
  reserva_so_chefia_e_deputado: "Só Chefia e Deputado marcam um dossiê como reservado.",
  consulta_com_dado_pessoal: "A busca parece ter CPF, e-mail ou telefone. O Fiscal30 consulta só empresas e órgãos públicos.",
  cnpj_invalido: "O CNPJ informado não é válido. Confira os 14 dígitos.",
  consulta_invalida: "Digite ao menos 3 caracteres: um CNPJ, empresa, órgão ou termo.",
  pasta_nao_vinculavel: "Escolha um documento, não uma pasta.",
  pasta_nao_anexavel: "Escolha um documento, não uma pasta.",
  nao_e_pasta: "Esse item não é uma pasta.",
  pasta_invalida: "Pasta inválida.",
  sem_texto: "Não foi possível extrair texto desse documento. Tente um Doc, Planilha, PDF, DOCX ou TXT.",
  link_invalido: "O documento não tem um link válido do Google.",
  arquivo_grande: "O documento passa de 8 MB e não pôde ser lido.",
  ja_em_execucao: "Essa rotina já está rodando. Aguarde terminar.",
  agendador_indisponivel: "O agendador interno não está ativado neste ambiente.",
  so_chefia_e_deputado: "Só a chefia e o deputado fazem isso.",
  atalho_duplicado: "Já existe uma resposta com esse atalho.",
  respostas_demais: "Já existem 200 respostas rápidas, o máximo.",
  fonte_duplicada: "Essa fonte já está cadastrada.",
  fontes_demais: "O Radar já tem 60 fontes, o máximo.",
  so_https: "O endereço precisa começar com https://.",
  host_nao_publico: "Esse endereço não é público. Use o endereço de um site da internet.",
  url_com_credencial: "O endereço não pode ter usuário nem senha.",
  porta_recusada: "O endereço não pode ter porta diferente da padrão.",
  csv_vazio: "O arquivo está vazio.",
  csv_invalido: "Não foi possível ler o CSV. Salve como CSV (separado por vírgula ou ponto e vírgula).",
  cabecalho_invalido: "A primeira linha precisa ter a coluna nome e ao menos telefone ou e-mail.",
  csv_linhas_demais: "O arquivo passa de 2000 linhas. Divida em arquivos menores.",
  csv_sem_linhas: "O arquivo só tem o cabeçalho.",
  corpo_grande_demais: "O arquivo passa de 2 MB. Divida em arquivos menores.",
  status_invalido: "Estado inválido.",
  meet_so_de_quem_criou: "O link do Meet só pode ser gerado por quem criou o compromisso.",
  periodo_invalido: "O fim precisa ser depois do início.",
  dia_fora_da_semana: "Esse dia não está na semana mostrada.",
  compromisso_participante_invalido: "Algum convidado não está mais ativo na equipe.",
  http_401: "Sua sessão terminou. Entre de novo para continuar.",
  http_403: "Você não tem permissão para esta ação.",
  http_404: "Não encontrado, ou você não tem acesso a ele.",
  sem_conexao: "Não foi possível falar com o servidor. Tente de novo em instantes.",
  resposta_invalida: "O servidor respondeu algo inesperado. Tente de novo.",
};

/** Mensagem em português para a pessoa. Nunca repete texto técnico do servidor. */
export function mensagemDeErro(f: Pick<Falha, "status" | "codigo">): string {
  return MENSAGEM[f.codigo] ?? MENSAGEM[`http_${f.status}`] ?? "Não foi possível concluir. Tente de novo.";
}

// --- sinal único de prazo e SLA (#40) ------------------------------------------------------------------------------------
/** "2027-03-01" -> "01/03": a data curta do cartão (a completa vai no title e para o leitor de tela). */
export function dataBreve(iso: string | null): string {
  if (!iso) return "";
  const [, m, d] = iso.slice(0, 10).split("-");
  return m && d ? `${d}/${m}` : "";
}

type PartesDoSla = Pick<
  CardLista,
  "sla_situacao" | "sla_relogio" | "sla_vence_em" | "sla_primeira_acao_vence_em"
>;

/** A frase completa do selo de prazo ("Prazo de conclusão: atrasado, vence em 01/03/2027"), ou null se não há o que dizer. */
export function fraseDoSla({ sla_situacao, sla_relogio, sla_vence_em, sla_primeira_acao_vence_em }: PartesDoSla): string | null {
  if (!sla_situacao || !sla_relogio || !(SITUACOES_COM_SELO as readonly string[]).includes(sla_situacao)) return null;
  const vence = sla_relogio === "primeira_acao" ? sla_primeira_acao_vence_em : sla_vence_em;
  const qual = sla_relogio === "primeira_acao" ? "Prazo da 1ª ação" : "Prazo de conclusão";
  return sla_situacao === "pausado"
    ? `${qual} pausado (aguardando terceiro)`
    : `${qual}: ${ROTULO_SITUACAO_SLA[sla_situacao].toLowerCase()}${vence ? `, vence em ${dataCurta(vence)}` : ""}`;
}

export type NivelDeAlerta = "perigo" | "atencao";

/** De onde vem a data que o sinal mostra: o prazo legal (externo), o interno ou o relógio do SLA. */
export type OrigemDoPrazo = "externo" | "interno" | "sla";

/** Os prazos e o SLA fundidos num sinal só: o que o cartão, a tabela e a fila desenham. */
export interface SinalDePrazo {
  /** `perigo` (atrasado ou SLA estourado), `atencao` (vence em breve ou SLA em atenção) ou nenhum (só informa). */
  nivel: NivelDeAlerta | null;
  origem: OrigemDoPrazo | null;
  /** A data da origem (AAAA-MM-DD); null só quando não há o que datar (SLA pausado sem prazo digitado). */
  data: string | null;
  /** Visível: "01/03" (interno), "Legal 01/03" (externo) ou "Atrasado 01/03" (SLA). */
  texto: string;
  /** A frase completa, para a dica e o leitor de tela: o prazo mostrado primeiro, sem esconder os outros. */
  frase: string;
  /** O relógio do SLA está parado (aguardando terceiro). */
  pausado: boolean;
}

type PartesDoPrazo = Pick<
  CardLista,
  "prazo_interno" | "prazo_externo" | "prazo_externo_base_legal" | "status" | "situacao_prazo"
> &
  PartesDoSla;

/**
 * A data mostrada é a mais próxima entre o prazo externo, o interno e o SLA que pede atenção (empate: o legal, depois o
 * interno). A cor considera todos. Card encerrado só mostra a data, sem cor (o status já diz que acabou).
 */
export function sinalDePrazo(card: PartesDoPrazo, hoje = new Date()): SinalDePrazo | null {
  const encerrado = card.status === "concluido" || card.status === "cancelado";
  const sla = encerrado ? null : fraseDoSla(card);
  const situacaoSla = sla ? card.sla_situacao : null;
  const pausado = situacaoSla === "pausado";

  const digitados = [
    { origem: "externo" as const, data: card.prazo_externo, rotulo: "Prazo externo" },
    { origem: "interno" as const, data: card.prazo_interno, rotulo: "Prazo" },
  ].flatMap(({ origem, data, rotulo }) => {
    if (!data) return [];
    const estado = estadoDaData(data, card.status, hoje);
    const base = origem === "externo" && card.prazo_externo_base_legal ? `. Base legal: ${card.prazo_externo_base_legal}` : "";
    const sufixo = ROTULO_PRAZO[estado] ? ` (${ROTULO_PRAZO[estado]})` : "";
    const texto = origem === "externo" ? `Legal ${dataBreve(data)}` : dataBreve(data);
    return [{ origem: origem as OrigemDoPrazo, data, estado, texto, frase: `${rotulo} ${dataCurta(data)}${sufixo}${base}` }];
  });

  const vence = card.sla_relogio === "primeira_acao" ? card.sla_primeira_acao_vence_em : card.sla_vence_em;
  const doSla =
    sla && situacaoSla && !pausado && vence
      ? [{ origem: "sla" as OrigemDoPrazo, data: vence, estado: null, texto: `${ROTULO_SITUACAO_SLA[situacaoSla]} ${dataBreve(vence)}`, frase: sla }]
      : [];
  // `sort` é estável: no empate vale a ordem da lista (externo, interno, SLA).
  const candidatos = [...digitados, ...doSla].sort((a, b) => a.data.localeCompare(b.data));
  const mostrado = candidatos[0];

  const vencido = digitados.some((d) => d.estado === "vencido");
  const proximo = digitados.some((d) => d.estado === "proximo");
  const nivel: NivelDeAlerta | null = encerrado
    ? null
    : vencido || situacaoSla === "estourado" || card.situacao_prazo === "atrasado"
      ? "perigo"
      : proximo || situacaoSla === "atencao" || card.situacao_prazo === "atencao"
        ? "atencao"
        : null;

  const texto = mostrado?.texto ?? (pausado ? ROTULO_SITUACAO_SLA.pausado : "");
  if (!texto) return null;
  const frases = candidatos.map((c) => c.frase);
  if (sla && doSla.length === 0) frases.push(sla);
  return {
    nivel,
    origem: mostrado?.origem ?? null,
    data: mostrado?.data ?? null,
    texto,
    frase: frases.join(". ") || texto,
    pausado: pausado && nivel === null,
  };
}

// --- tempo relativo para a Tabela (#40) -------------------------------------------------------------------------------
/** O prazo em palavras: "hoje", "amanhã", "ontem", "em 3 dias", "há 5 dias". */
export function prazoRelativo(iso: string | null, hoje = new Date()): string {
  if (!iso) return "";
  const dias = diasAte(iso, hoje);
  if (dias === 0) return "hoje";
  if (dias === 1) return "amanhã";
  if (dias === -1) return "ontem";
  return dias > 0 ? `em ${dias} dias` : `há ${-dias} dias`;
}

/** A última atividade em palavras: "agora", "há 5 min", "há 3 h", "há 2 dias"; passada uma semana, a data. */
export function tempoRelativo(iso: string, agora = new Date()): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return "";
  const minutos = Math.floor((agora.getTime() - data.getTime()) / 60_000);
  if (minutos < 1) return "agora";
  if (minutos < 60) return `há ${minutos} min`;
  if (minutos < 1440) return `há ${Math.floor(minutos / 60)} h`;
  const dias = Math.floor(minutos / 1440);
  if (dias < 7) return `há ${dias} ${dias === 1 ? "dia" : "dias"}`;
  return dataCurta(iso);
}
