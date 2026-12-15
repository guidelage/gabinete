import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { NOME_REDE, type PublicacaoDoRanking } from "./api";
import { comentariosAmostra, dataHoraBr, duracao, ehLinkSeguro, exato, metaBool, metaLista, metaNumero, metaTexto, pct, rotuloFormato } from "./formato";

function Item({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div className="rounded-campo border border-borda-cartao bg-cartao p-3">
      <dt className="etiqueta text-texto-fraco">{rotulo}</dt>
      <dd className="m-0 mt-1 text-lg font-semibold tabular-nums">{children}</dd>
    </div>
  );
}

const Linha = ({ rotulo, valor }: { rotulo: string; valor: ReactNode }) => (
  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-borda-cartao py-1.5 text-sm last:border-b-0">
    <dt className="text-texto-fraco">{rotulo}</dt>
    <dd className="m-0 min-w-0 text-right">{valor}</dd>
  </div>
);

/**
 * Detalhes de uma publicação das "Melhores publicações": todos os campos públicos que a coleta trouxe, só em texto. Link
 * externo e miniatura só se forem `https://` (a CSP não deixa carregar imagem de fora, então a miniatura vira link).
 * Campo que a fonte não informou fica de fora (nunca vira zero). Texto de terceiros nunca é HTML nem instrução.
 */
export function DetalhePublicacaoDialogo({ publicacao: p, aoFechar }: { publicacao: PublicacaoDoRanking | null; aoFechar: () => void }) {
  const meta = p?.metadados_json;
  const comentarios = comentariosAmostra(meta);
  const marcados = metaLista(meta, "marcados");
  const taxa = p?.taxa_engajamento ?? null;
  return (
    <Dialog
      aberto={p !== null}
      aoFechar={aoFechar}
      titulo="Detalhes da publicação"
      sobretitulo={p !== null ? `${NOME_REDE[p.rede]} · ${rotuloFormato(p)}` : undefined}
      tamanho="largo"
      rodape={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {p !== null && ehLinkSeguro(p.url_externa) && (
            <a
              href={p.url_externa}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-link underline"
            >
              Abrir publicação
              <ExternalLink aria-hidden="true" focusable="false" size={14} />
              <span className="sr-only">(abre em nova aba)</span>
            </a>
          )}
          <Button variante="secundaria" onClick={aoFechar}>
            Fechar
          </Button>
        </div>
      }
    >
      {p !== null && (
        <div data-detalhe-publicacao={p.id} className="space-y-4">
          <p className="m-0 text-sm text-texto-fraco">Publicado em {dataHoraBr(p.publicado_em)}</p>
          <section aria-label="Legenda completa" className="space-y-1">
            <h3 className="m-0 text-sm font-semibold">Legenda completa</h3>
            <p className="m-0 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-sm">{p.descricao_completa ?? p.titulo}</p>
          </section>

          <dl aria-label="Métricas detalhadas" className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {p.visualizacoes != null && <Item rotulo="Visualizações">{exato(p.visualizacoes)}</Item>}
            <Item rotulo="Curtidas">{exato(p.curtidas)}</Item>
            <Item rotulo="Comentários">{exato(p.comentarios)}</Item>
            {p.compartilhamentos > 0 && <Item rotulo="Compartilhamentos">{exato(p.compartilhamentos)}</Item>}
            {p.salvamentos > 0 && <Item rotulo="Salvos">{exato(p.salvamentos)}</Item>}
            {p.impressoes > 0 && <Item rotulo="Impressões">{exato(p.impressoes)}</Item>}
            {p.alcance > 0 && <Item rotulo="Alcance">{exato(p.alcance)}</Item>}
            <Item rotulo="Interações">{exato(p.interacoes)}</Item>
            {taxa !== null ? (
              <Item rotulo="Taxa de engajamento">{pct(taxa)}</Item>
            ) : (
              p.engajamento !== null && <Item rotulo="Engajamento (sobre o alcance)">{pct(p.engajamento)}</Item>
            )}
            {p.duracao_segundos != null && <Item rotulo="Duração">{duracao(p.duracao_segundos)}</Item>}
          </dl>
          {taxa !== null && <p className="m-0 text-xs text-texto-fraco">Taxa de engajamento = (curtidas + comentários) ÷ visualizações.</p>}

          {(p.hashtags ?? []).length > 0 && (
            <section aria-label="Hashtags" className="space-y-1">
              <h3 className="m-0 text-sm font-semibold">Hashtags</h3>
              <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                {(p.hashtags ?? []).map((h) => (
                  <li key={h}>
                    <Badge>#{h}</Badge>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <dl aria-label="Outros dados" className="m-0 rounded-campo border border-borda-cartao bg-cartao px-3">
            {metaTexto(meta, "categoria") !== null && <Linha rotulo="Categoria" valor={metaTexto(meta, "categoria")} />}
            {metaBool(meta, "ao_vivo") === true && <Linha rotulo="Transmissão" valor="Foi ao vivo" />}
            {metaBool(meta, "fixado") === true && <Linha rotulo="Fixado no perfil" valor="Sim" />}
            {metaTexto(meta, "musica") !== null && <Linha rotulo="Áudio" valor={metaTexto(meta, "musica")} />}
            {metaTexto(meta, "local") !== null && <Linha rotulo="Localização" valor={metaTexto(meta, "local")} />}
            {marcados.length > 0 && <Linha rotulo="Collabs e marcados" valor={marcados.map((m) => `@${m}`).join(", ")} />}
            {metaTexto(meta, "tipo_x") !== null && <Linha rotulo="Tipo no X" valor={metaTexto(meta, "tipo_x")} />}
            {metaNumero(meta, "quotes") !== null && <Linha rotulo="Citações (quotes)" valor={<span className="tabular-nums">{exato(metaNumero(meta, "quotes") ?? 0)}</span>} />}
            {metaNumero(meta, "bookmarks") !== null && <Linha rotulo="Itens salvos (bookmarks)" valor={<span className="tabular-nums">{exato(metaNumero(meta, "bookmarks") ?? 0)}</span>} />}
            {metaTexto(meta, "idioma") !== null && <Linha rotulo="Idioma" valor={metaTexto(meta, "idioma")} />}
            {ehLinkSeguro(p.thumbnail_url ?? null) && (
              <Linha
                rotulo="Miniatura"
                valor={
                  <a href={p.thumbnail_url ?? undefined} target="_blank" rel="noopener noreferrer" className="text-link underline">
                    Abrir miniatura
                    <span className="sr-only"> (abre em nova aba)</span>
                  </a>
                }
              />
            )}
          </dl>

          {comentarios.length > 0 && (
            <section aria-label="Amostra de comentários públicos" className="space-y-1">
              <h3 className="m-0 text-sm font-semibold">Amostra de comentários públicos</h3>
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {comentarios.map((c, i) => (
                  <li key={i} className="rounded-campo border border-borda-cartao bg-cartao p-2 text-sm">
                    <p className="m-0 whitespace-pre-wrap break-words">{c.texto}</p>
                    {c.curtidas !== null && <p className="m-0 mt-0.5 text-xs tabular-nums text-texto-fraco">{exato(c.curtidas)} curtidas</p>}
                  </li>
                ))}
              </ul>
              <p className="m-0 text-xs text-texto-fraco">Só o texto público, sem nome nem foto de quem comentou.</p>
            </section>
          )}
        </div>
      )}
    </Dialog>
  );
}
