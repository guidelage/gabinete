import { ExternalLink, TriangleAlert } from "lucide-react";

import { Tooltip } from "../components/ui/Tooltip";
import { cn } from "../lib/cn";
import { dataCurta } from "../mesa/regras";
import type { AlertaFiscal, FonteEvidencia } from "./api";
import { moeda, SELO_DA_FONTE } from "./rotulos";

/** Cada fonte com o seu par fundo+texto das etiquetas do tema: o nome do selo é o sinal, a cor só reforça. */
const COR_DA_FONTE: Record<FonteEvidencia, string> = {
  brasilapi_cnpj: "bg-etiqueta-azul text-sobre-etiqueta-azul",
  pncp: "bg-etiqueta-verde text-sobre-etiqueta-verde",
  querido_diario: "bg-etiqueta-roxo text-sobre-etiqueta-roxo",
  cgu_sancoes: "bg-etiqueta-laranja text-sobre-etiqueta-laranja",
  drive: "bg-etiqueta-amarelo text-sobre-etiqueta-amarelo",
  manual: "bg-etiqueta-cinza text-sobre-etiqueta-cinza",
};

export function SeloFonte({ fonte }: { fonte: FonteEvidencia }) {
  return (
    <span data-fonte={fonte} className={cn("inline-flex shrink-0 items-center rounded-pilula px-2 py-0.5 text-[0.6875rem] font-semibold tracking-wide", COR_DA_FONTE[fonte])}>
      {SELO_DA_FONTE[fonte]}
    </span>
  );
}

/**
 * Sinal automático: um fato objetivo para CONFERIR na fonte oficial, nunca uma acusação. O texto vem do catálogo fechado do
 * servidor; o Tooltip repete a cautela para quem passa o mouse ou foca.
 */
export function SinalDeAlerta({ alerta }: { alerta: AlertaFiscal }) {
  return (
    <Tooltip content="Sinal automático para conferência técnica. Não indica irregularidade.">
      <span
        tabIndex={0}
        data-alerta={alerta.codigo}
        className="inline-flex max-w-full items-center gap-1.5 rounded-campo border border-borda-campo bg-superficie px-2 py-1 text-xs text-texto focus-visible:outline-acento"
      >
        <TriangleAlert aria-hidden="true" focusable="false" size={13} className="shrink-0 text-texto-fraco" />
        <span className="min-w-0">
          {alerta.mensagem}
          {alerta.detalhe ? <span className="text-texto-fraco"> ({alerta.detalhe})</span> : null}
        </span>
      </span>
    </Tooltip>
  );
}

export interface ResumoDeItem {
  fonte: FonteEvidencia;
  titulo: string;
  subtitulo: string | null;
  url_externa: string | null;
  valor_centavos: number | null;
  data_fato: string | null;
  alertas: AlertaFiscal[];
}

/** O corpo comum do resultado de uma consulta e da evidência do dossiê: selo, título, valor, data, link oficial e sinais. */
export function CorpoDoItem({ item, rodape }: { item: ResumoDeItem; rodape?: React.ReactNode }) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <SeloFonte fonte={item.fonte} />
        <span className="min-w-0 text-sm font-semibold text-texto">{item.titulo}</span>
      </div>
      {item.subtitulo !== null && <p className="m-0 mt-1 text-sm text-texto-fraco">{item.subtitulo}</p>}
      <p className="m-0 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-texto-fraco">
        {item.valor_centavos !== null && <span className="font-mono tabular-nums">{moeda(item.valor_centavos)}</span>}
        {item.data_fato !== null && <span className="tabular-nums">{dataCurta(item.data_fato)}</span>}
        {item.url_externa !== null && (
          <a href={item.url_externa} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold">
            Abrir na fonte oficial
            <ExternalLink aria-hidden="true" focusable="false" size={12} />
          </a>
        )}
      </p>
      {item.alertas.length > 0 && (
        <ul aria-label="Sinais para conferência" className="m-0 mt-2 flex list-none flex-wrap gap-1.5 p-0">
          {item.alertas.map((a) => (
            <li key={a.codigo + (a.detalhe ?? "")} className="min-w-0">
              <SinalDeAlerta alerta={a} />
            </li>
          ))}
        </ul>
      )}
      {rodape}
    </div>
  );
}
