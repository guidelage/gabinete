import { BadgeCheck, ExternalLink } from "lucide-react";

import { NOME_REDE, type CanalDoCockpit, type Rede } from "./api";
import { BG_REDE, dataBr, ehLinkSeguro } from "./formato";
import { Numero } from "./Numero";

/** Rótulos do que a rede chama de "publicação": vídeos no YouTube e no TikTok, posts no resto. */
const ROTULO_TOTAL: Record<Rede, string> = { instagram: "Posts", tiktok: "Vídeos", youtube: "Vídeos", x: "Posts" };

function Dado({ rotulo, valor }: { rotulo: string; valor: number | null }) {
  if (valor === null) return null;
  return (
    <div className="min-w-0">
      <dt className="text-xs text-texto-fraco">{rotulo}</dt>
      <dd className="m-0 text-base font-semibold tabular-nums">
        <Numero valor={valor} rotulo={rotulo.toLowerCase()} />
      </dd>
    </div>
  );
}

/**
 * Resumo do perfil por rede: o último retrato PÚBLICO que a coleta trouxe (seguidores, seguindo, total de posts ou vídeos,
 * views históricas do canal e curtidas totais). O que a fonte não informou não aparece (nunca vira zero). Sem nenhum
 * retrato, o bloco inteiro some.
 */
export function ResumoPerfis({ canais, rede }: { canais: readonly CanalDoCockpit[]; rede: Rede | "todas" }) {
  const itens = canais.filter((c) => (rede === "todas" || c.rede === rede) && (c.perfil ?? null) !== null);
  if (itens.length === 0) return null;
  return (
    <section aria-labelledby="redes-resumo-perfil-titulo" className="min-w-0 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <h2 id="redes-resumo-perfil-titulo" className="m-0 mb-3 text-lg font-semibold">
        Resumo do perfil por rede
      </h2>
      <ul aria-label="Perfis por rede" className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2 xl:grid-cols-4">
        {itens.map((c) => {
          const p = c.perfil;
          if (p === null || p === undefined) return null;
          return (
            <li key={c.rede} data-perfil={c.rede} className="flex min-w-0 flex-col gap-2 rounded-campo border border-borda-cartao bg-superficie p-3">
              <div className="flex items-center gap-2">
                <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${BG_REDE[c.rede]}`} />
                <h3 className="m-0 min-w-0 truncate text-sm font-semibold">
                  {NOME_REDE[c.rede]}
                  {c.handle !== null && <span className="font-normal text-texto-fraco"> @{c.handle}</span>}
                </h3>
                {p.verificado === true && (
                  <BadgeCheck aria-label="Perfil verificado" role="img" focusable="false" size={14} className="shrink-0 text-link" />
                )}
              </div>
              <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-1.5">
                <Dado rotulo="Seguidores" valor={p.seguidores} />
                <Dado rotulo="Seguindo" valor={p.seguindo} />
                <Dado rotulo={ROTULO_TOTAL[c.rede]} valor={p.total_publicacoes} />
                {c.rede === "youtube" && <Dado rotulo="Views do canal" valor={p.visualizacoes_totais_canal} />}
                {c.rede === "tiktok" && <Dado rotulo="Curtidas totais" valor={p.curtidas_totais_perfil} />}
              </dl>
              {ehLinkSeguro(p.link_externo) && (
                <a href={p.link_externo} target="_blank" rel="noopener noreferrer" className="inline-flex w-fit max-w-full items-center gap-1 truncate text-xs text-link underline">
                  Link do perfil
                  <ExternalLink aria-hidden="true" focusable="false" size={11} />
                  <span className="sr-only">(abre em nova aba)</span>
                </a>
              )}
              <p className="m-0 text-xs text-texto-fraco">Retrato público de {dataBr(`${p.data}T12:00:00-03:00`)}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
