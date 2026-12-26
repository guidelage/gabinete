// URLs de exportação (CSV, PDF e PPTX do PR #58). Download = navegação na mesma origem (`<a href download>`), o mesmo
// mecanismo dos anexos do card: o BFF responde com `Content-Disposition: attachment` e `Cache-Control: no-store`.
// Nada de blob:, nada de fetch. Texto livre (busca por nome de cidadão) nunca vai na URL.
// Exceção (PR #116): o CSV do CRM30 leva a busca da tela e por isso é um `<form method="post">` (`crm/CrmTela.tsx`).

import type { FiltrosQuadro } from "../mesa/api";
import { parametrosDosFiltros } from "../mesa/api";

type Parametro = string | number | null | undefined | false;

/** `caminho?chave=valor`, só com os parâmetros em uso (vazio, nulo e falso ficam de fora). */
export function urlComQuery(caminho: string, parametros: Record<string, Parametro | readonly string[]>): string {
  const q = new URLSearchParams();
  for (const [chave, valor] of Object.entries(parametros)) {
    if (valor === null || valor === undefined || valor === false || valor === "") continue;
    if (Array.isArray(valor)) for (const v of valor) q.append(chave, String(v));
    else q.append(chave, String(valor));
  }
  const texto = q.toString();
  return texto === "" ? caminho : `${caminho}?${texto}`;
}

/** Flow30: a área e os filtros do painel (prioridade, responsável, etiqueta, prazo, atividade). A busca fica de fora. */
export function urlExportarMesa(areaId: string, filtros: FiltrosQuadro = {}): string {
  const q = new URLSearchParams({ area_id: areaId });
  for (const [k, v] of parametrosDosFiltros({ ...filtros, busca: "" })) q.append(k, v);
  return `/mesa/exportar.csv?${q.toString()}`;
}

export const urlExportarEquipe = (): string => "/equipe/exportar.csv";

export interface FiltrosDisk30 {
  status_publico?: string | null;
  canal?: string | null;
  municipio_ibge?: string | null;
  regiao?: string | null;
  orgao_rj_id?: string | null;
  dias?: string | null;
  retorno?: string | null;
}

/** Disk30: os mesmos filtros da fila e, só quando marcado, `incluir_contato=true` (o padrão do servidor é falso). */
export function urlExportarAtendimento(filtros: FiltrosDisk30, incluirContato: boolean): string {
  return urlComQuery("/atendimento/exportar.csv", {
    status_publico: filtros.status_publico,
    canal: filtros.canal,
    municipio_ibge: filtros.municipio_ibge,
    regiao: filtros.regiao,
    orgao_rj_id: filtros.orgao_rj_id,
    dias: filtros.dias,
    retorno: filtros.retorno,
    incluir_contato: incluirContato ? "true" : "false",
  });
}

export type FormatoExportacao = "csv" | "pdf" | "pptx";

/** Redes: `dias` = 7|30|90|todos; `rede` só quando uma rede está filtrada. */
export function urlExportarRedes(formato: FormatoExportacao, dias: number | "todos", rede: string | null): string {
  const base = formato === "csv" ? "/redes/exportar.csv" : `/redes/relatorio.${formato}`;
  return urlComQuery(base, { dias: String(dias), rede });
}

/** Território: `dias` e os filtros ativos da tela. */
export function urlExportarTerritorio(formato: FormatoExportacao, filtros: FiltrosDisk30): string {
  const base = formato === "csv" ? "/atendimento/territorio/exportar.csv" : `/atendimento/territorio/relatorio.${formato}`;
  return urlComQuery(base, {
    status: filtros.status_publico,
    canal: filtros.canal,
    orgao_rj_id: filtros.orgao_rj_id,
    dias: filtros.dias,
  });
}
