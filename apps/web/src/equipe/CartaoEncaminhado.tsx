import { ArrowUpRight } from "lucide-react";

import { cn } from "../lib/cn";
import { hashDoCard, hashDoDossie, hashDoDossieFiscal, hashDoProtocolo, hashDaConversaDisk } from "../rota";
import type { Referencia, TipoDeReferencia } from "./api";

/** Módulo de cada tipo de item: o selo mostra o NOME (a cor só reforça) e usa o par fundo+texto das etiquetas do tema. */
export const MODULO_DA_REFERENCIA: Record<TipoDeReferencia, { nome: string; selo: string }> = {
  card: { nome: "Flow30", selo: "bg-etiqueta-azul text-sobre-etiqueta-azul" },
  protocolo: { nome: "Disk30", selo: "bg-etiqueta-laranja text-sobre-etiqueta-laranja" },
  cidadao: { nome: "CRM30", selo: "bg-etiqueta-verde text-sobre-etiqueta-verde" },
  pauta: { nome: "Radar", selo: "bg-etiqueta-roxo text-sobre-etiqueta-roxo" },
  compromisso: { nome: "Agenda", selo: "bg-etiqueta-amarelo text-sobre-etiqueta-amarelo" },
  mural: { nome: "Mural", selo: "bg-etiqueta-azul text-sobre-etiqueta-azul" },
  escala: { nome: "Escala", selo: "bg-etiqueta-verde text-sobre-etiqueta-verde" },
  conversa: { nome: "Conversa", selo: "bg-etiqueta-laranja text-sobre-etiqueta-laranja" },
  dossie: { nome: "Fiscal30", selo: "bg-etiqueta-roxo text-sobre-etiqueta-roxo" },
};

const ROTULO_STATUS: Record<TipoDeReferencia, Record<string, string>> = {
  card: {
    backlog: "Backlog",
    a_fazer: "A fazer",
    em_andamento: "Em andamento",
    aguardando_terceiro: "Aguardando terceiro",
    em_revisao: "Em revisão",
    concluido: "Concluído",
    cancelado: "Cancelado",
  },
  protocolo: {
    recebida: "Recebida",
    em_analise: "Em análise",
    encaminhada: "Encaminhada",
    respondida: "Respondida",
    arquivada: "Arquivada",
  },
  cidadao: { ativo: "Ativo", aguardando_retorno: "Aguardando retorno", arquivado: "Arquivado" },
  pauta: { nova: "Nova", em_pauta: "Em pauta", virou_card: "Virou card", arquivada: "Arquivada" },
  compromisso: { equipe: "Da equipe", pessoal: "Pessoal" },
  mural: { ativo: "No mural", fixado: "Fixado", arquivado: "Arquivado" },
  escala: { ativa: "Vigente", encerrada: "Encerrada" },
  conversa: { aberta: "Aberta", em_atendimento: "Em atendimento", aguardando_cidadao: "Aguardando cidadão", encerrada: "Encerrada" },
  dossie: { em_apuracao: "Em apuração", diligencia: "Em diligência", encaminhado: "Encaminhado", concluido: "Concluído", arquivado: "Arquivado" },
};

const ROTULO_CATEGORIA_CIDADAO: Record<string, string> = {
  cidadao: "Cidadão",
  lideranca: "Liderança",
  servidor: "Servidor",
  entidade: "Entidade",
  imprensa: "Imprensa",
  outro: "Outro",
};

/** Para onde o "Abrir" leva. Só o id vai ao endereço (nunca título, nome nem contato). */
export function destinoDaReferencia(tipo: TipoDeReferencia, id: string): string {
  switch (tipo) {
    case "card":
      return hashDoCard(id);
    case "protocolo":
      return hashDoProtocolo(id);
    case "cidadao":
      return hashDoDossie(id);
    case "pauta":
      return "#/redes";
    case "compromisso":
      return "#/mural";
    case "mural":
      return "#/mural?aba=mural";
    case "escala":
      return "#/mural?escala=1";
    case "conversa":
      return hashDaConversaDisk(id);
    case "dossie":
      return hashDoDossieFiscal(id);
  }
}

/** O que a linha de baixo do cartão diz: subtítulo (área, tema, categoria, fonte) e status, em português. */
export function resumoDaReferencia(r: Referencia): string {
  const sub = r.subtitulo === null ? null : r.tipo === "cidadao" ? (ROTULO_CATEGORIA_CIDADAO[r.subtitulo] ?? r.subtitulo) : r.subtitulo;
  const status = r.status === null ? null : (ROTULO_STATUS[r.tipo][r.status] ?? r.status);
  return [sub, status].filter((x): x is string => x !== null && x !== "").join(" · ");
}

interface Props {
  referencia: Referencia;
  /** Chamado ao clicar em "Abrir" (por exemplo, para fechar o chat flutuante). A navegação em si é o link. */
  aoAbrir?: () => void;
  className?: string;
}

/**
 * Cartão compacto do item encaminhado, dentro da bolha do chat. A prévia vem resolvida da API sob o acesso de QUEM LÊ: sem
 * acesso, `disponivel` é falso e o cartão mostra só o aviso fixo (sem selo de status nem link para o item).
 */
export function CartaoEncaminhado({ referencia, aoAbrir, className }: Props) {
  const modulo = MODULO_DA_REFERENCIA[referencia.tipo];
  const resumo = resumoDaReferencia(referencia);
  if (!referencia.disponivel) {
    return (
      <div
        data-referencia={referencia.tipo}
        data-disponivel="false"
        className={cn("mb-1 flex items-center gap-2 rounded-campo border border-dashed border-borda-campo bg-trilho px-2.5 py-2", className)}
      >
        <span className={cn("shrink-0 rounded-pilula px-2 py-0.5 text-[0.6875rem] font-semibold", modulo.selo)}>{modulo.nome}</span>
        <span className="min-w-0 text-xs text-texto-fraco">{referencia.titulo}</span>
      </div>
    );
  }
  return (
    <div
      data-referencia={referencia.tipo}
      data-disponivel="true"
      className={cn("mb-1 flex items-center gap-2 rounded-campo border border-borda-cartao bg-cartao px-2.5 py-2", className)}
    >
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className={cn("shrink-0 rounded-pilula px-2 py-0.5 text-[0.6875rem] font-semibold", modulo.selo)}>{modulo.nome}</span>
          <span className="truncate text-sm font-semibold text-texto">{referencia.titulo}</span>
        </span>
        {resumo !== "" && <span className="mt-0.5 block truncate text-xs text-texto-fraco">{resumo}</span>}
      </span>
      <a
        href={destinoDaReferencia(referencia.tipo, referencia.id)}
        onClick={aoAbrir}
        aria-label={`Abrir ${modulo.nome}: ${referencia.titulo}`}
        className="inline-flex shrink-0 items-center gap-1 rounded-pilula border border-borda-campo bg-superficie px-2.5 py-1 text-xs font-semibold text-texto no-underline transicao hover:bg-selecao focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foco"
      >
        Abrir
        <ArrowUpRight aria-hidden="true" focusable="false" size={13} />
      </a>
    </div>
  );
}
