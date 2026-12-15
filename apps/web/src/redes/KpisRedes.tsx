import { ArrowDown, ArrowUp, Minus } from "lucide-react";

import { Sparkline } from "../components/ui/sparkline";
import { cn } from "../lib/cn";
import { Tooltip } from "../components/ui/Tooltip";
import type { BlocoDeMetricas, FonteMetricas, PontoDaSerie, PontoPublico, Seguidores } from "./api";
import { compacto, exato, inteiroComSinal, pct, pctComSinal, pontos } from "./formato";

/** O que os 4 KPIs mostram: a soma das redes ("Todas") ou uma rede só. */
export interface VisaoDoCockpit extends BlocoDeMetricas {
  seguidores: Seguidores;
  serie: PontoDaSerie[];
  /** Há algum registro no período para esta visão? Sem registro nada é mostrado como número. */
  comDados: boolean;
  /** `publicas`: não há série privada; os cartões somam as métricas públicas das publicações coletadas. */
  fonte?: FonteMetricas;
  seriePublica?: PontoPublico[];
}

export const ROTULO_FONTE_PUBLICA = "Métricas públicas das publicações coletadas";

const CARTAO =
  "flex flex-col justify-between gap-3 rounded-painel border border-borda-cartao bg-cartao p-4 text-left text-texto shadow-cartao";

interface VariacaoProps {
  /** Variação já calculada (percentual, absoluta ou em pontos). Nula = sem base de comparação. */
  valor: number | null;
  texto: string;
  /** "o período anterior" é o complemento da frase lida pelo leitor de tela. */
  invertido?: boolean;
}

/** Sinal, ícone e texto juntos: a direção nunca depende só da cor. */
export function Variacao({ valor, texto, invertido = false }: VariacaoProps) {
  if (valor === null) {
    return (
      <span className={cn("inline-flex items-center gap-1 text-xs", invertido ? "text-sobre-cartao-invertido-fraco" : "text-texto-fraco")}>
        <Minus aria-hidden="true" focusable="false" size={12} />
        sem período anterior para comparar
      </span>
    );
  }
  const Icone = valor > 0 ? ArrowUp : valor < 0 ? ArrowDown : Minus;
  const direcao = valor > 0 ? "alta" : valor < 0 ? "queda" : "estável";
  const corIcone = invertido ? "text-sobre-cartao-invertido" : valor > 0 ? "text-sucesso" : valor < 0 ? "text-perigo" : "text-texto-fraco";
  return (
    <span
      data-variacao={direcao}
      className={cn("inline-flex items-center gap-1 text-xs font-semibold tabular-nums", invertido ? "text-sobre-cartao-invertido" : "text-texto")}
    >
      <Icone aria-hidden="true" focusable="false" size={12} className={corIcone} />
      <span className="sr-only">{direcao}: </span>
      {texto}
      <span className={cn("font-normal", invertido ? "text-sobre-cartao-invertido-fraco" : "text-texto-fraco")}> vs. período anterior</span>
    </span>
  );
}

const SEM_NUMERO = "—";

/** Valor grande com o número exato no Tooltip e no nome acessível. */
function Valor({ n, rotulo }: { n: number; rotulo: string }) {
  return (
    <Tooltip content={exato(n)}>
      <span aria-label={`${exato(n)} ${rotulo}`} className="font-display text-4xl leading-none font-extrabold tabular-nums">
        {compacto(n)}
      </span>
    </Tooltip>
  );
}

export function KpisRedes({ visao }: { visao: VisaoDoCockpit }) {
  const { atual, variacao, engajamento, engajamento_anterior, seguidores, serie, comDados, fonte = "diaria", seriePublica = [] } = visao;
  const publicas = fonte === "publicas";
  const impressoes = serie.map((p) => p.impressoes);
  const dEngaj = engajamento !== null && engajamento_anterior !== null ? Math.round((engajamento - engajamento_anterior) * 10) / 10 : null;
  return (
    <>
      <section aria-label="Indicadores das redes" className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4">
        <div
          data-cartao="invertido"
          className="flex flex-col justify-between gap-3 rounded-painel border border-borda-cartao-invertido bg-cartao-invertido p-4 text-left text-sobre-cartao-invertido shadow-cartao-alta"
        >
          <span className="etiqueta text-sobre-cartao-invertido-fraco">{publicas ? "Visualizações (públicas)" : "Impressões totais"}</span>
          <span className="flex items-end justify-between gap-2">
            {comDados ? (
              <Valor n={publicas ? atual.visualizacoes : atual.impressoes} rotulo={publicas ? "visualizações públicas" : "impressões"} />
            ) : (
              <span aria-label="Sem impressões registradas" className="font-display text-4xl leading-none font-extrabold tabular-nums">{SEM_NUMERO}</span>
            )}
            {comDados && (
              <Sparkline
                valores={publicas ? seriePublica.map((p) => p.visualizacoes) : impressoes}
                tom="invertido"
                rotulo={publicas ? "Visualizações públicas por dia no período" : "Impressões por dia no período"}
              />
            )}
          </span>
          {comDados ? (
            <Variacao
              invertido
              valor={publicas ? variacao.visualizacoes : variacao.impressoes}
              texto={(publicas ? variacao.visualizacoes : variacao.impressoes) === null ? "" : pctComSinal((publicas ? variacao.visualizacoes : variacao.impressoes) ?? 0)}
            />
          ) : (
            <span className="text-xs text-sobre-cartao-invertido-fraco">Sem registro no período</span>
          )}
        </div>

        <div className={CARTAO}>
          <span className="etiqueta text-texto-fraco">{publicas ? "Interações (públicas)" : "Alcance total"}</span>
          {comDados ? (
            <Valor n={publicas ? atual.interacoes : atual.alcance} rotulo={publicas ? "interações públicas" : "de alcance"} />
          ) : (
            <span aria-label="Sem alcance registrado" className="font-display text-4xl leading-none font-extrabold tabular-nums">{SEM_NUMERO}</span>
          )}
          {comDados ? (
            <Variacao
              valor={publicas ? variacao.interacoes : variacao.alcance}
              texto={(publicas ? variacao.interacoes : variacao.alcance) === null ? "" : pctComSinal((publicas ? variacao.interacoes : variacao.alcance) ?? 0)}
            />
          ) : (
            <span className="text-xs text-texto-fraco">Sem registro no período</span>
          )}
        </div>

        <div className={CARTAO}>
          <span className="etiqueta text-texto-fraco">Seguidores acumulados</span>
          {seguidores.atual !== null ? (
            <Valor n={seguidores.atual} rotulo="seguidores" />
          ) : (
            <span aria-label="Sem seguidores registrados" className="font-display text-4xl leading-none font-extrabold tabular-nums">{SEM_NUMERO}</span>
          )}
          {seguidores.atual === null ? (
            <span className="text-xs text-texto-fraco">Sem registro no período</span>
          ) : (
            <Variacao
              valor={seguidores.variacao}
              texto={seguidores.variacao === null ? "" : `${inteiroComSinal(seguidores.variacao)}${seguidores.variacao_pct === null ? "" : ` (${pctComSinal(seguidores.variacao_pct)})`}`}
            />
          )}
        </div>

        <div className={CARTAO}>
          <span className="etiqueta text-texto-fraco">Engajamento médio</span>
          <span
            aria-label={engajamento !== null ? `${pct(engajamento)} de engajamento` : "Sem engajamento calculável"}
            className="font-display text-4xl leading-none font-extrabold tabular-nums"
          >
            {engajamento !== null ? pct(engajamento) : SEM_NUMERO}
          </span>
          {engajamento !== null ? (
            <Variacao valor={dEngaj} texto={dEngaj === null ? "" : pontos(dEngaj)} />
          ) : (
            <span className="text-xs text-texto-fraco">{publicas ? "Interações sobre visualizações" : "Interações sobre alcance"}</span>
          )}
        </div>
      </section>
      {(publicas || fonte === "mista") && (
        <p data-fonte-publica className="m-0 text-xs text-texto-fraco">
          {publicas
            ? `${ROTULO_FONTE_PUBLICA}: sem série diária privada (Meta Insights, YouTube Studio ou CSV), os cartões somam as visualizações e as interações das publicações do período. Impressões e alcance seguem sem registro.`
            : `Redes sem série diária privada entram só com as ${ROTULO_FONTE_PUBLICA.toLowerCase()}; o engajamento da soma não é calculado.`}
        </p>
      )}
    </>
  );
}
