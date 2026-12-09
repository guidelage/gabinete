import { Activity, ChevronRight } from "lucide-react";
import { useMemo } from "react";

import { Avatar } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { MapaDeCalor } from "../components/ui/mapa-de-calor";
import { PilulasDaSemana } from "../components/ui/micro-graficos";
import { cn } from "../lib/cn";
import { hashDaPessoa } from "../rota";
import type { Membro, ResumoEquipe } from "./api";
import { rotuloDePresenca } from "./tempo";

/** O ponto de presença: o texto ao lado diz o estado; a cor só reforça (sucesso = online agora). */
export function PontoDePresenca({ online, className }: { online: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-presenca={online ? "online" : "ausente"}
      className={cn("inline-block size-2 shrink-0 rounded-full", online ? "bg-sucesso" : "bg-borda-campo", className)}
    />
  );
}

export interface PessoasAtividadeProps {
  resumo: ResumoEquipe;
  /** Quem está aberto na gaveta (marca a linha). */
  pessoaAbertaId: string | null;
  agora?: Date;
}

/**
 * Aba "Pessoas & atividade": o pulso do gabinete (online agora, ativos hoje, ações em 28 dias), o heatmap do gabinete e o
 * diretório da equipe. Cada linha é um link para o perfil (`#/equipe/pessoa/<id>`): HTML nativo, Tab e Enter de graça.
 * Só contagens: nada de e-mail, título de card nem texto de mensagem.
 */
export function PessoasAtividade({ resumo, pessoaAbertaId, agora }: PessoasAtividadeProps) {
  const relogio = useMemo(() => agora ?? new Date(), [agora]);
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.9fr_1fr]">
      <section aria-labelledby="equipe-dir-titulo" className="min-w-0 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="equipe-dir-titulo" className="m-0 font-display text-base font-bold tracking-tight text-texto">
            Pessoas
          </h2>
          <p className="m-0 text-sm text-texto-fraco tabular-nums">
            {resumo.online} online agora · {resumo.ativos_hoje}{" "}
            {resumo.ativos_hoje === 1 ? "ativa hoje" : "ativas hoje"}
          </p>
        </div>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {resumo.membros.map((m) => (
            <LinhaDaPessoa key={m.id} membro={m} aberta={m.id === pessoaAbertaId} agora={relogio} />
          ))}
        </ul>
      </section>

      <section aria-labelledby="equipe-calor-titulo" className="min-w-0 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
        <h2 id="equipe-calor-titulo" className="m-0 flex items-center gap-2 font-display text-base font-bold tracking-tight text-texto">
          <Activity aria-hidden="true" focusable="false" size={16} className="text-texto-fraco" />
          Atividade do gabinete
        </h2>
        <p className="m-0 mt-1 mb-3 text-sm text-texto-fraco">
          Ações reais dos últimos {resumo.heatmap.dias} dias, por dia da semana e faixa de 2 horas.
        </p>
        <MapaDeCalor celulas={resumo.heatmap.celulas} rotulo={`Atividade do gabinete nos últimos ${resumo.heatmap.dias} dias`} />
        <p className="m-0 mt-3 text-xs text-texto-fraco tabular-nums">
          {resumo.heatmap.total} {resumo.heatmap.total === 1 ? "ação" : "ações"} no período (cards criados, movidos e
          concluídos, comentários e mensagens).
        </p>
      </section>
    </div>
  );
}

function LinhaDaPessoa({ membro, aberta, agora }: { membro: Membro; aberta: boolean; agora: Date }) {
  const presenca = rotuloDePresenca(membro, agora);
  const total7 = membro.atividade_7d.reduce((s, v) => s + v, 0);
  return (
    <li>
      <a
        href={hashDaPessoa(membro.id)}
        aria-current={aberta ? "true" : undefined}
        data-pessoa={membro.id}
        className={cn(
          "group flex items-center gap-3 rounded-campo border px-3 py-2 text-texto no-underline transicao active:scale-[0.995] motion-reduce:active:scale-100",
          aberta ? "border-foco bg-selecao" : "border-transparent [@media(any-hover:hover)]:hover:bg-selecao",
        )}
      >
        <Avatar nome={membro.nome} usuarioId={membro.id} versao={membro.avatar_versao} tamanho="medio" decorativo />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="truncate text-sm font-semibold">{membro.nome}</span>
            {membro.handle && <span className="font-mono text-xs text-texto-fraco">@{membro.handle}</span>}
          </span>
          <span className="flex items-center gap-1.5 text-xs text-texto-fraco">
            <PontoDePresenca online={membro.online} />
            {presenca}
          </span>
        </span>
        <span className="hidden min-w-0 flex-wrap items-center justify-end gap-1 sm:flex">
          {membro.papeis.map((p) => (
            <Badge key={p} variante="destaque">
              {p === "deputado" ? "Deputado" : "Chefia"}
            </Badge>
          ))}
          {membro.areas.map((a) => (
            <Badge key={a.codigo}>{a.nome}</Badge>
          ))}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5 text-right">
          <span className="font-display text-lg leading-none font-bold tabular-nums">{membro.entregas_semana}</span>
          <span className="text-[0.6875rem] text-texto-fraco">{membro.entregas_semana === 1 ? "entrega na semana" : "entregas na semana"}</span>
        </span>
        <PilulasDaSemana valores={membro.atividade_7d} rotulo={`${total7} ${total7 === 1 ? "ação" : "ações"} nos últimos 7 dias`} className="hidden md:block" />
        <ChevronRight aria-hidden="true" focusable="false" size={15} className="shrink-0 text-texto-fraco transicao [@media(any-hover:hover)]:group-hover:translate-x-0.5" />
        <span className="sr-only">Abrir perfil de {membro.nome}</span>
      </a>
    </li>
  );
}
