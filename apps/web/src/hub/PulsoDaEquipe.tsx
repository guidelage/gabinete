import { MessagesSquare, Users } from "lucide-react";
import { useEffect, useState } from "react";

import { Avatar } from "../components/ui/avatar";
import { Button, ButtonLink } from "../components/ui/button";
import { Esqueleto } from "../components/ui/esqueleto";
import { MapaDeCalor } from "../components/ui/mapa-de-calor";
import { PilulasDaSemana } from "../components/ui/micro-graficos";
import type { ClienteEquipe, ResumoEquipe } from "../equipe/api";
import { PontoDePresenca } from "../equipe/PessoasAtividade";
import { horaOuDia } from "../equipe/tempo";
import { hashDaPessoa, hashDoMural } from "../rota";

const LIMITE_PESSOAS = 6;

/**
 * "Pulso da equipe" da Central: quem esteve ativo hoje (avatar, nome, último horário, mini-indicador de atividade), o
 * heatmap compacto do gabinete e atalhos para o chat interno e para a equipe inteira. Dados reais de `/equipe/resumo`;
 * falha ou carregamento nunca viram número inventado.
 */
export function PulsoDaEquipe({ cliente, agora, aoAbrirChat }: { cliente: ClienteEquipe; agora: Date; aoAbrirChat?: (() => void) | undefined }) {
  const [resumo, setResumo] = useState<ResumoEquipe | null>(null);
  const [falhou, setFalhou] = useState(false);

  useEffect(() => {
    let vivo = true;
    void cliente.resumo().then((r) => {
      if (!vivo) return;
      if (r.ok) setResumo(r.dados);
      else setFalhou(true);
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  const ativos = (resumo?.membros ?? []).filter((m) => m.ativo_hoje || m.online).slice(0, LIMITE_PESSOAS);
  return (
    <section aria-labelledby="hub-pulso-titulo" className="min-w-0 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="hub-pulso-titulo" className="m-0 font-display text-base font-bold tracking-tight text-texto">
          Pulso da equipe
        </h2>
        <p className="m-0 text-sm text-texto-fraco tabular-nums">
          {resumo === null ? "" : `${resumo.online} online agora · ${resumo.ativos_hoje} ${resumo.ativos_hoje === 1 ? "ativa hoje" : "ativas hoje"}`}
        </p>
      </div>
      {falhou && <p className="m-0 text-sm text-texto-fraco">Não foi possível carregar a equipe agora.</p>}
      {resumo === null && !falhou && (
        <div aria-busy="true" className="grid gap-3 sm:grid-cols-[1.4fr_1fr]">
          <Esqueleto className="h-28 w-full" />
          <Esqueleto className="h-28 w-full" />
        </div>
      )}
      {resumo !== null && (
        <div className="grid gap-4 sm:grid-cols-[1.4fr_1fr]">
          {ativos.length === 0 ? (
            <p className="m-0 text-sm text-texto-fraco">Ninguém acessou o sistema hoje ainda.</p>
          ) : (
            <ul aria-label="Quem esteve ativo hoje" className="m-0 flex list-none flex-col gap-1 p-0">
              {ativos.map((m) => {
                const total7 = m.atividade_7d.reduce((s, v) => s + v, 0);
                return (
                  <li key={m.id}>
                    <a
                      href={hashDaPessoa(m.id)}
                      className="flex items-center gap-2.5 rounded-campo px-2 py-1.5 text-texto no-underline transicao [@media(any-hover:hover)]:hover:bg-selecao"
                    >
                      <Avatar nome={m.nome} usuarioId={m.id} versao={m.avatar_versao} decorativo />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{m.nome}</span>
                        <span className="flex items-center gap-1.5 text-xs text-texto-fraco tabular-nums">
                          <PontoDePresenca online={m.online} />
                          {m.online ? "Online agora" : `Último acesso ${horaOuDia(m.ultimo_acesso_em, agora)}`}
                        </span>
                      </span>
                      <PilulasDaSemana valores={m.atividade_7d} rotulo={`${total7} ${total7 === 1 ? "ação" : "ações"} nos últimos 7 dias`} className="scale-75" />
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
          <div>
            <MapaDeCalor compacto celulas={resumo.heatmap.celulas} rotulo={`Atividade do gabinete nos últimos ${resumo.heatmap.dias} dias`} />
            <p className="m-0 mt-1.5 text-xs text-texto-fraco">Atividade do gabinete, {resumo.heatmap.dias} dias</p>
          </div>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-borda pt-3">
        {aoAbrirChat ? (
          <Button variante="secundaria" tamanho="compacto" onClick={aoAbrirChat}>
            <MessagesSquare aria-hidden="true" focusable="false" size={14} />
            Abrir o chat interno
          </Button>
        ) : (
          <ButtonLink variante="secundaria" tamanho="compacto" href={hashDoMural()}>
            <MessagesSquare aria-hidden="true" focusable="false" size={14} />
            Abrir o chat interno
          </ButtonLink>
        )}
        <ButtonLink variante="fantasma" tamanho="compacto" href="#/equipe">
          <Users aria-hidden="true" focusable="false" size={14} />
          Ver toda a equipe
        </ButtonLink>
      </div>
    </section>
  );
}
