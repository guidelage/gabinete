import { ArrowDownRight, ArrowRight, ArrowUpRight, TrendingUp } from "lucide-react";
import { useEffect, useState } from "react";

import { Esqueleto } from "../components/ui/esqueleto";
import { Sparkline } from "../components/ui/sparkline";
import { NOME_REDE, type ClienteRedes, type Cockpit } from "../redes/api";
import { Dica } from "../components/ui/Dica";

const PONTO_DA_REDE = {
  instagram: "bg-serie-instagram",
  tiktok: "bg-serie-tiktok",
  youtube: "bg-serie-youtube",
  x: "bg-serie-x",
} as const;

/** Número compacto pt-BR: 1,2 mil / 3,4 mi. O valor exato vai no `title`. */
export function compacto(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mi`;
  if (Math.abs(n) >= 10_000) return `${Math.round(n / 1000).toLocaleString("pt-BR")} mil`;
  if (Math.abs(n) >= 1000) return `${(n / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
  return n.toLocaleString("pt-BR");
}

/**
 * Cartão "Redes do mandato" da Central: impressões dos últimos 30 dias, somando Instagram, TikTok, YouTube e X, com a
 * variação sobre os 30 dias anteriores e o link para o cockpit. Só números que a equipe registrou: sem métrica, diz isso.
 */
export function CartaoRedes({ cliente }: { cliente: ClienteRedes }) {
  const [cockpit, setCockpit] = useState<Cockpit | null>(null);
  const [falhou, setFalhou] = useState(false);

  useEffect(() => {
    let vivo = true;
    void cliente.cockpit(30).then((r) => {
      if (!vivo) return;
      if (r.ok) setCockpit(r.dados);
      else setFalhou(true);
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  const total = cockpit?.total.atual.impressoes ?? 0;
  const variacao = cockpit?.total.variacao.impressoes ?? null;
  const vazio = cockpit !== null && cockpit.atualizado_em === null;
  return (
    <section aria-labelledby="hub-redes-titulo" className="min-w-0 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 id="hub-redes-titulo" className="m-0 flex items-center gap-2 font-display text-base font-bold tracking-tight text-texto">
          <TrendingUp aria-hidden="true" focusable="false" size={16} className="text-texto-fraco" />
          Redes do mandato
        </h2>
        <span className="text-xs text-texto-fraco">30 dias</span>
      </div>
      {falhou && <p className="m-0 text-sm text-texto-fraco">Não foi possível carregar as redes agora.</p>}
      {cockpit === null && !falhou && <Esqueleto className="h-24 w-full" />}
      {cockpit !== null && vazio && (
        <p className="m-0 text-sm text-texto-fraco">Nenhuma métrica registrada ainda. A equipe de Comunicação lança os números em Redes.</p>
      )}
      {cockpit !== null && !vazio && (
        <>
          <div className="flex items-end justify-between gap-3">
            <div>
              <Dica content={total.toLocaleString("pt-BR")} focavel>
                <p className="m-0 font-display text-3xl leading-none font-extrabold tabular-nums">
                  {compacto(total)}
                </p>
              </Dica>
              <p className="m-0 mt-1 flex items-center gap-1 text-xs text-texto-fraco">
                impressões
                {variacao !== null && (
                  <span className="inline-flex items-center gap-0.5 font-semibold text-texto tabular-nums">
                    {variacao > 0 ? <ArrowUpRight aria-hidden="true" focusable="false" size={12} /> : variacao < 0 ? <ArrowDownRight aria-hidden="true" focusable="false" size={12} /> : <ArrowRight aria-hidden="true" focusable="false" size={12} />}
                    {variacao > 0 ? "+" : ""}
                    {variacao.toLocaleString("pt-BR")}% <span className="sr-only">sobre o período anterior</span>
                  </span>
                )}
              </p>
            </div>
            <Sparkline valores={cockpit.total.serie.map((p) => p.impressoes)} rotulo="Impressões por dia, últimos 30 dias" />
          </div>
          <ul className="m-0 mt-3 grid list-none grid-cols-2 gap-x-4 gap-y-1.5 p-0">
            {cockpit.canais.map((c) => (
              <li key={c.rede} className="flex items-center justify-between gap-2 text-sm">
                <span className="flex items-center gap-1.5 text-texto-fraco">
                  <span aria-hidden="true" className={`size-2 rounded-full ${PONTO_DA_REDE[c.rede]}`} />
                  {NOME_REDE[c.rede]}
                </span>
                <Dica content={c.atual.impressoes.toLocaleString("pt-BR")} focavel>
                  <span className="font-semibold tabular-nums">
                    {compacto(c.atual.impressoes)}
                  </span>
                </Dica>
              </li>
            ))}
          </ul>
        </>
      )}
      <a
        href="#/redes"
        className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-link no-underline underline-offset-2 hover:underline"
      >
        Abrir o cockpit de redes
        <ArrowRight aria-hidden="true" focusable="false" size={14} />
      </a>
    </section>
  );
}
