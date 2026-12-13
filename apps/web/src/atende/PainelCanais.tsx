import { FlaskConical, Globe, Mail, MessageCircle, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { tempoRelativo } from "../mesa/regras";
import { hashDoProtocolo } from "../rota";
import {
  CANAIS_AUTOMATICOS,
  ROTULO_CANAL,
  mensagemErroCanais,
  type CanalAutomatico,
  type CanalSituacao,
  type ClienteAtende,
  type PainelCanaisDados,
} from "./api";

export interface PainelCanaisProps {
  cliente: ClienteAtende;
  /** Chamado depois de uma entrada simulada (o Disk30 recarrega a fila). */
  aoSimular?: () => void;
}

const NOME_CANAL: Record<CanalAutomatico, string> = {
  formulario: "Formulário Web",
  email: "E-mail",
  whatsapp_business: "WhatsApp Oficial",
};

const ICONE_CANAL: Record<CanalAutomatico, LucideIcon> = {
  formulario: Globe,
  email: Mail,
  whatsapp_business: MessageCircle,
};

const MAX_ULTIMAS_POR_CANAL = 3;

function Contador({ rotulo, valor }: { rotulo: string; valor: number }) {
  return (
    <div className="rounded-campo border border-borda-cartao bg-trilho px-2.5 py-2">
      <dt className="etiqueta text-texto-fraco">{rotulo}</dt>
      <dd className="m-0 mt-1 font-display text-2xl leading-none font-extrabold text-texto tabular-nums">{valor}</dd>
    </div>
  );
}

/**
 * Aba "Canais" do Disk30: os três canais de entrada automática (Formulário Web, E-mail e WhatsApp Oficial) com o selo
 * (Ativo ou Aguardando configuração), os contadores, a última entrada e as últimas entradas com link para o protocolo.
 * Em ambiente de desenvolvimento (`ambiente_dev`), cada cartão tem "Testar entrada", que cria uma demanda de mentira
 * (o servidor responde 404 fora de dev). Nenhum dado de cidadão aparece aqui: só protocolo, canal e hora.
 */
export function PainelCanais({ cliente, aoSimular }: PainelCanaisProps) {
  const [dados, setDados] = useState<PainelCanaisDados | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [simulando, setSimulando] = useState<CanalAutomatico | null>(null);
  const [resultado, setResultado] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);
  const pedido = useRef(0);

  const carregar = useCallback(async () => {
    const meu = ++pedido.current;
    const r = await cliente.canais();
    if (meu !== pedido.current) return;
    if (!r.ok) {
      setErro(mensagemErroCanais(r.status));
      return;
    }
    setErro(null);
    setDados(r.dados);
  }, [cliente]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function testar(canal: CanalAutomatico) {
    setSimulando(canal);
    setResultado(null);
    const r = await cliente.simularEntrada(canal);
    setSimulando(null);
    if (!r.ok) {
      setResultado({ tipo: "erro", texto: mensagemErroCanais(r.status) });
      return;
    }
    setResultado({ tipo: "ok", texto: `Entrada simulada em ${NOME_CANAL[canal]}: protocolo ${r.dados.protocolo}.` });
    await carregar();
    aoSimular?.();
  }

  const porCanal = new Map<CanalAutomatico, CanalSituacao>((dados?.canais ?? []).map((c) => [c.canal, c]));

  return (
    <section aria-label="Canais de entrada" className="space-y-3">
      <p className="m-0 text-sm text-texto-fraco">
        As demandas que entram sozinhas, sem digitação: formulário, e-mail e WhatsApp oficial. Cada canal só recebe depois de
        configurado.{" "}
        <a
          href="#/conexoes"
          className="whitespace-nowrap text-texto-fraco underline focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:text-texto"
        >
          Gerenciar conexão WhatsApp
        </a>
      </p>

      {erro && (
        <Alert
          variante="perigo"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={() => void carregar()}>
              Tentar de novo
            </Button>
          }
        >
          {erro}
        </Alert>
      )}

      {resultado && (
        <Alert variante={resultado.tipo === "ok" ? "sucesso" : "perigo"}>{resultado.texto}</Alert>
      )}

      {dados === null && !erro && (
        <Carregando className="grid gap-3 lg:grid-cols-3">
          {CANAIS_AUTOMATICOS.map((c) => (
            <div key={c} className="rounded-painel border border-borda-cartao bg-cartao p-4">
              <Esqueleto className="mb-3 h-5 w-32" />
              <Esqueleto className="h-16 w-full" />
            </div>
          ))}
        </Carregando>
      )}

      {dados !== null && (
        <ul className="m-0 grid list-none gap-3 p-0 lg:grid-cols-3">
          {CANAIS_AUTOMATICOS.map((canal) => {
            const s = porCanal.get(canal);
            const Icone = ICONE_CANAL[canal];
            const ativo = s?.ativo === true;
            const ultimas = dados.ultimas.filter((u) => u.canal === canal).slice(0, MAX_ULTIMAS_POR_CANAL);
            return (
              <li
                key={canal}
                data-canal={canal}
                className={`flex flex-col gap-3 rounded-painel border border-t-[3px] border-borda-cartao bg-cartao p-4 shadow-cartao ${ativo ? "border-t-sucesso" : "border-t-estagio-backlog"}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <h3 className="m-0 flex items-center gap-2 font-display text-base font-extrabold text-texto">
                    <Icone aria-hidden="true" focusable="false" size={18} />
                    {NOME_CANAL[canal]}
                  </h3>
                  <Badge variante={ativo ? "sucesso" : "neutro"}>{ativo ? "Ativo" : "Aguardando configuração"}</Badge>
                </div>

                <dl className="m-0 grid grid-cols-3 gap-2">
                  <Contador rotulo="Aguardando" valor={s?.aguardando ?? 0} />
                  <Contador rotulo="Em andamento" valor={s?.em_andamento ?? 0} />
                  <Contador rotulo="Concluídas hoje" valor={s?.concluidas_hoje ?? 0} />
                </dl>

                <p className="m-0 text-xs text-texto-fraco">
                  Última entrada:{" "}
                  <strong className="font-semibold text-texto">
                    {s?.ultima_entrada_em ? tempoRelativo(s.ultima_entrada_em) : "nenhuma ainda"}
                  </strong>
                </p>

                <div>
                  <p className="etiqueta m-0 mb-1 text-texto-fraco">Últimas entradas automáticas</p>
                  {ultimas.length === 0 ? (
                    <p className="m-0 text-xs text-texto-fraco">Nenhuma entrada automática neste canal.</p>
                  ) : (
                    <ul className="m-0 list-none p-0">
                      {ultimas.map((u) => (
                        <li key={u.demanda_id} className="flex items-center justify-between gap-2 border-b border-borda py-1.5 text-xs last:border-b-0">
                          <a
                            href={hashDoProtocolo(u.demanda_id)}
                            aria-label={`Abrir protocolo ${u.protocolo}`}
                            className="rounded-campo font-mono font-bold text-link tabular-nums underline-offset-2 hover:underline"
                          >
                            {u.protocolo}
                          </a>
                          <span className="text-texto-fraco">
                            {ROTULO_CANAL[u.canal]} · {tempoRelativo(u.recebida_em)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {dados.ambiente_dev && (
                  <Button
                    variante="fantasma"
                    tamanho="compacto"
                    disabled={simulando !== null}
                    aria-label={`Testar entrada ${NOME_CANAL[canal]}`}
                    onClick={() => void testar(canal)}
                    className="mt-auto self-start"
                  >
                    <FlaskConical aria-hidden="true" focusable="false" size={14} />
                    {simulando === canal ? "Simulando…" : "Testar entrada"}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
