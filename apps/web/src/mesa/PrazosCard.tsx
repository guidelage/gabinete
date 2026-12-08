import { ExternalLink } from "lucide-react";

import { cn } from "../lib/cn";
import type { Card } from "./api";
import {
  CLASSE_SITUACAO_SLA,
  ROTULO_RELOGIO_SLA,
  ROTULO_RESULTADO_SLA,
  ROTULO_SITUACAO_SLA,
  dataCurta,
  dataHora,
  urlSegura,
} from "./regras";

const PILULA = "inline-flex items-center rounded-pilula border px-2.5 py-0.5 text-xs font-medium";

/**
 * Bloco "Prazos" do painel lateral do detalhe: o SLA (calculado no banco, migration 0011) e o prazo externo com a base
 * legal. O link da base legal só vira <a> se for https (urlSegura) e abre em nova aba sem dar acesso à janela de cá
 * (rel="noopener noreferrer"). Prazo externo nunca é calculado pelo sistema e não pausa.
 */
export function PrazosCard({ card }: { card: Card }) {
  const temSla = Boolean(card.sla_vence_em || card.sla_primeira_acao_vence_em);
  const link = urlSegura(card.prazo_externo_url);
  return (
    <div className="flex flex-col gap-3 text-sm">
      {temSla ? (
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="font-semibold">Prazo do atendimento</span>
            {card.sla_situacao && card.sla_relogio && (
              <span className={cn(PILULA, CLASSE_SITUACAO_SLA[card.sla_situacao])}>
                {ROTULO_RELOGIO_SLA[card.sla_relogio]}: {ROTULO_SITUACAO_SLA[card.sla_situacao]}
              </span>
            )}
          </div>
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {card.sla_primeira_acao_vence_em && (
              <>
                <dt className="text-texto-fraco">1ª ação</dt>
                <dd className="m-0 tabular-nums">
                  {card.sla_primeira_acao_em
                    ? `feita em ${dataHora(card.sla_primeira_acao_em)}`
                    : `vence em ${dataCurta(card.sla_primeira_acao_vence_em)}`}
                  {card.sla_primeira_acao_resultado && (
                    <span className="block text-texto-fraco">{ROTULO_RESULTADO_SLA[card.sla_primeira_acao_resultado]}</span>
                  )}
                </dd>
              </>
            )}
            {card.sla_vence_em && (
              <>
                <dt className="text-texto-fraco">Conclusão</dt>
                <dd className="m-0 tabular-nums">
                  vence em {dataCurta(card.sla_vence_em)}
                  {(card.sla_pausado_du ?? 0) > 0 && (
                    <span className="block text-texto-fraco">
                      +{card.sla_pausado_du} {card.sla_pausado_du === 1 ? "dia útil" : "dias úteis"} de pausa
                    </span>
                  )}
                  {card.sla_resultado && (
                    <span className="block text-texto-fraco">{ROTULO_RESULTADO_SLA[card.sla_resultado]}</span>
                  )}
                </dd>
              </>
            )}
          </dl>
          {card.sla_observacao && <p className="m-0 mt-1 text-xs text-texto-fraco">{card.sla_observacao}</p>}
          {card.sla_calendario_confirmado === false && (
            <p className="m-0 mt-1 text-xs text-texto-fraco">
              Calendário provisório: o vencimento cai num ano sem o calendário oficial carregado.
            </p>
          )}
        </div>
      ) : (
        <p className="m-0 text-texto-fraco">Sem prazo automático: o card não tem tipo, ou o tipo não define prazo.</p>
      )}

      <div>
        <span className="font-semibold">Prazo externo</span>
        {card.prazo_externo ? (
          <p className="m-0 mt-1">
            <span className="tabular-nums">{dataCurta(card.prazo_externo)}</span>
            {card.prazo_externo_base_legal && (
              <span className="block text-texto-fraco">{card.prazo_externo_base_legal}</span>
            )}
            {link && (
              <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1">
                Ver a base legal
                <ExternalLink aria-hidden="true" focusable="false" size={12} />
                <span className="sr-only"> (abre em nova aba)</span>
              </a>
            )}
          </p>
        ) : (
          <p className="m-0 mt-1 text-texto-fraco">Sem prazo externo.</p>
        )}
      </div>
    </div>
  );
}
