import { MessageSquare } from "lucide-react";
import { useEffect, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { ButtonLink } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { MapaDeCalor } from "../components/ui/mapa-de-calor";
import { PilulasDaSemana } from "../components/ui/micro-graficos";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { hashDaConversa, hashDoCard } from "../rota";
import type { ClienteEquipe, PerfilEquipe } from "./api";
import { PontoDePresenca } from "./PessoasAtividade";
import { horaCompleta, ROTULO_DO_FEED, rotuloDePresenca } from "./tempo";

export interface PerfilPessoaProps {
  cliente: ClienteEquipe;
  pessoaId: string;
  aoFechar: () => void;
}

const TOTAIS: { chave: "criados" | "movidos" | "concluidos" | "notas" | "mensagens"; rotulo: string }[] = [
  { chave: "criados", rotulo: "Cards criados" },
  { chave: "movidos", rotulo: "Movimentações" },
  { chave: "concluidos", rotulo: "Concluídos" },
  { chave: "notas", rotulo: "Comentários" },
  { chave: "mensagens", rotulo: "Mensagens" },
];

/**
 * Perfil da pessoa numa gaveta (`#/equipe/pessoa/<id>`): presença, áreas, heatmap pessoal de 28 dias, totais e a linha do
 * tempo recente. O feed vem do ponto de vista de QUEM PERGUNTA: card que a sessão não vê aparece como "Atividade em
 * demanda restrita", sem título e sem link (o banco já devolve assim; aqui só se mostra).
 */
export function PerfilPessoa({ cliente, pessoaId, aoFechar }: PerfilPessoaProps) {
  const [perfil, setPerfil] = useState<PerfilEquipe | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);

  useEffect(() => {
    let vivo = true;
    setPerfil(null);
    setFalha(null);
    void cliente.pessoa(pessoaId).then((r) => {
      if (!vivo) return;
      if (r.ok) setPerfil(r.dados);
      else setFalha(r);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, pessoaId]);

  const total7 = perfil?.atividade_7d.reduce((s, v) => s + v, 0) ?? 0;
  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      variante="gaveta"
      sobretitulo="Equipe"
      titulo={perfil?.nome ?? "Perfil"}
      tituloVisivel={perfil === null}
    >
      {falha !== null && (
        <Alert variante="perigo">{falha.status === 404 ? "Esta pessoa não está mais na equipe ativa." : mensagemDeErro(falha)}</Alert>
      )}
      {perfil === null && falha === null && (
        <Carregando>
          <Esqueleto className="mb-3 h-16 w-full" />
          <Esqueleto className="mb-3 h-40 w-full" />
          <Esqueleto className="h-32 w-full" />
        </Carregando>
      )}
      {perfil !== null && (
        <div className="space-y-5">
          <header className="flex items-start gap-4">
            <Avatar nome={perfil.nome} usuarioId={perfil.id} versao={perfil.avatar_versao} tamanho="grande" decorativo />
            <div className="min-w-0 flex-1">
              <h3 className="m-0 font-display text-xl font-extrabold tracking-tight text-texto">{perfil.nome}</h3>
              {perfil.handle && <p className="m-0 font-mono text-xs text-texto-fraco">@{perfil.handle}</p>}
              <p className="m-0 mt-1 flex items-center gap-1.5 text-sm text-texto-fraco">
                <PontoDePresenca online={perfil.online} />
                {rotuloDePresenca(perfil)}
              </p>
              <p className="m-0 mt-2 flex flex-wrap gap-1.5">
                {perfil.papeis.map((p) => (
                  <Badge key={p} variante="destaque">
                    {p === "deputado" ? "Deputado" : "Chefia"}
                  </Badge>
                ))}
                {perfil.funcional.map((f) => (
                  <Badge key={f.codigo}>
                    {f.nome} · {f.papel_na_area}
                  </Badge>
                ))}
              </p>
            </div>
          </header>

          {!perfil.eu && (
            <ButtonLink variante="primaria" href={hashDaConversa(perfil.id)}>
              <MessageSquare aria-hidden="true" focusable="false" size={15} />
              Enviar mensagem
            </ButtonLink>
          )}

          <section aria-labelledby="perfil-resumo">
            <h3 id="perfil-resumo" className="etiqueta m-0 mb-2 text-texto-fraco">
              Últimos 28 dias
            </h3>
            <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {TOTAIS.map((t) => (
                <div key={t.chave} className="rounded-campo border border-borda-cartao bg-superficie px-3 py-2">
                  <dt className="text-xs text-texto-fraco">{t.rotulo}</dt>
                  <dd className="m-0 font-display text-xl font-bold tabular-nums">{perfil.totais_28d[t.chave]}</dd>
                </div>
              ))}
              <div className="flex items-center justify-between gap-2 rounded-campo border border-borda-cartao bg-superficie px-3 py-2">
                <div>
                  <dt className="text-xs text-texto-fraco">Entregas na semana</dt>
                  <dd className="m-0 font-display text-xl font-bold tabular-nums">{perfil.entregas_semana}</dd>
                </div>
                <PilulasDaSemana valores={perfil.atividade_7d} rotulo={`${total7} ${total7 === 1 ? "ação" : "ações"} nos últimos 7 dias`} />
              </div>
            </dl>
          </section>

          <section aria-labelledby="perfil-calor">
            <h3 id="perfil-calor" className="etiqueta m-0 mb-2 text-texto-fraco">
              Quando costuma agir
            </h3>
            <MapaDeCalor celulas={perfil.heatmap.celulas} rotulo={`Atividade de ${perfil.nome} nos últimos ${perfil.heatmap.dias} dias`} />
          </section>

          <section aria-labelledby="perfil-feed">
            <h3 id="perfil-feed" className="etiqueta m-0 mb-2 text-texto-fraco">
              Atividade recente nos cards
            </h3>
            {perfil.feed.length === 0 ? (
              <p className="m-0 text-sm text-texto-fraco">Nenhuma atividade registrada nos cards ainda.</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {perfil.feed.map((item, i) => (
                  <li key={`${item.quando}-${i}`} className="flex items-baseline gap-3 border-b border-borda py-2 text-sm last:border-b-0">
                    <time dateTime={item.quando} className="w-24 shrink-0 text-xs text-texto-fraco tabular-nums">
                      {horaCompleta(item.quando)}
                    </time>
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs text-texto-fraco">{ROTULO_DO_FEED[item.tipo]}</span>
                      {item.visivel && item.tarefa_id !== null ? (
                        <a href={hashDoCard(item.tarefa_id)} className="block truncate text-texto underline-offset-2 hover:underline">
                          {item.titulo}
                        </a>
                      ) : (
                        <span data-restrito="true" className="block truncate text-texto-fraco italic">
                          {item.titulo}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Dialog>
  );
}
