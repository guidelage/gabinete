// Regras puras da tela de APIs Públicas (PR #64): transforma o dado já normalizado pelo servidor em cartões de leitura e
// traduz os códigos de erro. Sem React e sem rede; os testes conferem aqui o que a tela mostra.

import { dataBr, lerDataIso } from "../lib/datas";
import type { FonteApi, ResultadoApi } from "./api";

export interface EntradaDeResultado {
  chave: string;
  titulo: string;
  resumo: string;
  /** Página oficial do registro (o servidor só devolve link de portal oficial). */
  url: string | null;
}

const texto = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const juntar = (...partes: unknown[]): string => partes.map(texto).filter((p) => p !== "").join(" · ");
const lista = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : [];

/**
 * O que o PNCP de fato leu (uma página de uma modalidade num período): a API oficial não busca por palavra, então "nada
 * nesta página" não é "não existe". `linha` acompanha todo resultado; `vazio` é o texto de quando nada casou.
 */
export function recorteDoPncp(r: ResultadoApi): { linha: string; vazio: string } | null {
  const d = r.dados;
  if (r.fonte !== "pncp" || typeof d.recorte !== "object" || d.recorte === null) return null;
  const recorte = d.recorte as Record<string, unknown>;
  const dia = (v: unknown): string => {
    const lido = lerDataIso(texto(v));
    return lido === null ? texto(v) : dataBr(lido);
  };
  const numero = (n: number): string => n.toLocaleString("pt-BR");
  const modalidade = texto(recorte.modalidade_nome).toLowerCase();
  const analisados = typeof d.analisados === "number" ? d.analisados : 0;
  const total = typeof d.total_no_periodo === "number" ? d.total_no_periodo : null;
  const correspondencias = typeof d.correspondencias === "number" ? d.correspondencias : 0;
  const mostrados = lista(d.itens).length;
  const linha = [
    `Recorte consultado: ${modalidade} (${texto(recorte.uf) || "todo o país"}), publicações de ${dia(recorte.de)} a ${dia(recorte.ate)}.`,
    total === null
      ? `Analisados ${numero(analisados)} registros (página ${texto(recorte.pagina)}); a fonte não informou o total do período.`
      : `Analisados ${numero(analisados)} de ${numero(total)} registros do período (página ${texto(recorte.pagina)}).`,
    correspondencias > mostrados ? `Mostrando ${numero(mostrados)} de ${numero(correspondencias)} correspondências.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const fora = "outras modalidades ficam fora desta busca.";
  const parcial = `Nada encontrado nos ${numero(analisados)} registros analisados. Isso não quer dizer que não existam contratações: `;
  let vazio: string;
  if (total === null) vazio = `${parcial}pode haver outros registros no período, e ${fora}`;
  else if (analisados < total) vazio = `${parcial}${numero(total - analisados)} registros do período não foram lidos, e ${fora}`;
  else if (total === 0) vazio = `Nenhum registro de ${modalidade} publicado nesse período. Outras modalidades ficam fora desta busca.`;
  else vazio = `Nenhum dos ${numero(total)} registros de ${modalidade} do período cita o termo. Outras modalidades ficam fora desta busca.`;
  return { linha, vazio };
}

export function entradasDoResultado(r: ResultadoApi): EntradaDeResultado[] {
  const d = r.dados;
  switch (r.fonte) {
    case "brasilapi": {
      if ("cnpj" in d) {
        return [
          {
            chave: texto(d.cnpj),
            titulo: texto(d.razao_social) || `CNPJ ${texto(d.cnpj)}`,
            resumo: juntar(
              `CNPJ ${texto(d.cnpj)}`,
              d.situacao,
              d.atividade,
              juntar(d.logradouro, d.bairro, texto(d.municipio) + (d.uf ? `/${texto(d.uf)}` : "")),
              Array.isArray(d.socios) && d.socios.length > 0 ? `Sócios: ${d.socios.map(texto).join(", ")}` : "",
            ),
            url: null,
          },
        ];
      }
      return [
        {
          chave: texto(d.cep),
          titulo: texto(d.logradouro) || `CEP ${texto(d.cep)}`,
          resumo: juntar(`CEP ${texto(d.cep)}`, d.bairro, texto(d.municipio) + (d.uf ? `/${texto(d.uf)}` : "")),
          url: null,
        },
      ];
    }
    case "pncp":
      return lista(d.itens).map((it, i) => ({
        chave: `${i}-${texto(it.url)}`,
        titulo: texto(it.titulo) || "Contratação",
        resumo: juntar(it.orgao, it.municipio, it.uf, it.publicado_em, it.valor ? `R$ ${texto(it.valor)}` : "", it.descricao),
        url: texto(it.url) || null,
      }));
    case "camara":
    case "senado":
      return lista(d.itens).map((it, i) => ({
        chave: `${i}-${texto(it.id)}`,
        titulo: juntar(it.sigla, texto(it.numero) && texto(it.ano) ? `${texto(it.numero)}/${texto(it.ano)}` : "") || "Proposição",
        resumo: texto(it.ementa),
        url: texto(it.url) || null,
      }));
    case "datajud":
      return lista(d.itens).map((it, i) => ({
        chave: `${i}-${texto(it.numero)}`,
        titulo: `Processo ${texto(it.numero)}`,
        resumo: juntar(
          it.tribunal,
          it.classe,
          it.orgao_julgador,
          it.ajuizamento ? `Ajuizado em ${texto(it.ajuizamento).slice(0, 10)}` : "",
          lista(it.ultimos_movimentos)
            .slice(-2)
            .map((m) => texto(m.nome))
            .filter(Boolean)
            .join("; "),
        ),
        url: null,
      }));
  }
}

/** Área onde o card nasce por padrão: dado de empresa, licitação e processo vão à Fiscalização; proposição, ao Legislativo. */
export const AREA_PADRAO_DA_FONTE: Record<FonteApi, "fiscalizacao" | "legislativo"> = {
  brasilapi: "fiscalizacao",
  pncp: "fiscalizacao",
  datajud: "fiscalizacao",
  camara: "legislativo",
  senado: "legislativo",
};

const MENSAGEM: Record<string, string> = {
  cnpj_invalido: "CNPJ inválido. Confira os 14 dígitos e o dígito verificador.",
  cep_invalido: "CEP inválido. Use 8 dígitos.",
  numero_cnj_invalido: "Número de processo inválido. Use o número único do CNJ (20 dígitos).",
  nao_encontrado: "A fonte oficial não tem registro para essa busca.",
  dados_invalidos: "Confira o que foi digitado e tente de novo.",
  fonte_tempo_esgotado: "A fonte oficial demorou demais para responder. Tente de novo em instantes.",
  fonte_fonte_fora_do_ar: "A fonte oficial está fora do ar agora. Tente de novo em instantes.",
  fonte_limite_da_fonte: "A fonte oficial limitou as consultas por agora. Tente mais tarde.",
  fonte_credencial_recusada: "A fonte recusou a credencial configurada neste servidor.",
  fonte_resposta_invalida: "A fonte oficial devolveu uma resposta inesperada.",
  fonte_resposta_grande_demais: "A resposta da fonte oficial passou do limite aceito.",
};

export function mensagemDaApiPublica(codigo: string, padrao: string): string {
  return MENSAGEM[codigo] ?? (codigo.startsWith("fonte_") ? "Não foi possível consultar a fonte oficial agora." : padrao);
}

/** "Copiar resumo": o que vai para a área de transferência (texto simples, sem HTML). */
export function resumoParaCopiar(pergunta: string, resposta: string, fontes: readonly { rotulo: string; href: string }[]): string {
  const base = `Consulta30 — ${pergunta}\n\n${resposta}`;
  return fontes.length === 0 ? base : `${base}\n\nFontes:\n${fontes.map((f) => `- ${f.rotulo} (${f.href})`).join("\n")}`;
}

export const SUGESTOES = [
  "Quais demandas urgentes estão paradas?",
  "O que o Disk30 recebeu de esgoto e saneamento?",
  "Há pautas quentes no Radar esta semana?",
  "Quem está de plantão nesta semana?",
] as const;
