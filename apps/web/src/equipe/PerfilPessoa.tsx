import { ArrowLeft, MessageSquare } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { DIAS_LONGOS, faixaCurta, MapaDeCalor, type CelulaDeCalor } from "../components/ui/mapa-de-calor";
import { PilulasDaSemana } from "../components/ui/micro-graficos";
import type { Falha } from "../mesa/api";
import { cn } from "../lib/cn";
import { mensagemDeErro } from "../mesa/regras";
import { hashDoCard } from "../rota";
import { ROTULO_PAPEL_NA_AREA, type ClienteEquipe, type NoOrganograma, type PerfilEquipe } from "./api";
import { abrirChatCom } from "./ChatFlutuante";
import { rotuloDoPapel } from "./OrganogramaCartao";
import { PontoDePresenca } from "./PessoasAtividade";
import { horaCompleta, ROTULO_DO_FEED, rotuloDePresenca } from "./tempo";

export interface PerfilPessoaProps {
  cliente: ClienteEquipe;
  pessoaId: string;
  aoFechar: () => void;
  /** Abre o perfil de outra pessoa (o gestor ou alguém que ela lidera). Sem isso, os nomes aparecem sem link. */
  aoAbrirPessoa?: (id: string) => void;
  /** Veio de outro perfil (navegação por "Reporta a" ou "Lidera"): mostra "Voltar" para ele. */
  voltarPara?: string;
  aoVoltar?: () => void;
}

/** O horário de pico (faixa de 2 h) e o dia mais ativo, calculados dos números do heatmap. Sem atividade: nenhum dos dois. */
export function ritmoDoHeatmap(celulas: readonly CelulaDeCalor[]): { faixa: number | null; dia: number | null } {
  const porFaixa = new Map<number, number>();
  const porDia = new Map<number, number>();
  for (const c of celulas) {
    porFaixa.set(c.faixa, (porFaixa.get(c.faixa) ?? 0) + c.total);
    porDia.set(c.dia_semana, (porDia.get(c.dia_semana) ?? 0) + c.total);
  }
  // No empate vence o mais cedo (faixa e dia em ordem crescente), para o resultado nunca depender da ordem da lista.
  const maior = (m: Map<number, number>): number | null => {
    let melhor: number | null = null;
    for (const [k, v] of [...m.entries()].sort((a, b) => a[0] - b[0])) if (v > 0 && (melhor === null || v > (m.get(melhor) ?? 0))) melhor = k;
    return melhor;
  };
  return { faixa: maior(porFaixa), dia: maior(porDia) };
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
export function PerfilPessoa({ cliente, pessoaId, aoFechar, aoAbrirPessoa, voltarPara, aoVoltar }: PerfilPessoaProps) {
  const [perfil, setPerfil] = useState<PerfilEquipe | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  // Cargo, gestor e subordinados vêm do organograma (leitura liberada a toda a equipe). Se não carregar, o cartão some só essa parte.
  const [equipe, setEquipe] = useState<readonly NoOrganograma[] | null>(null);

  const titulo = useRef<HTMLHeadingElement>(null);
  const primeiraCarga = useRef(true);

  // Ao trocar de pessoa o conteúdo anterior fica na tela (esmaecido) até o novo chegar: a gaveta não é desmontada e o layout não pula.
  useEffect(() => {
    let vivo = true;
    setFalha(null);
    void cliente.pessoa(pessoaId).then((r) => {
      if (!vivo) return;
      if (r.ok) {
        setPerfil(r.dados);
        // Depois da primeira abertura, quem navegou por um vínculo tem o foco levado ao nome da nova pessoa.
        if (!primeiraCarga.current) window.setTimeout(() => titulo.current?.focus(), 0);
        primeiraCarga.current = false;
      } else {
        setPerfil(null);
        setFalha(r);
      }
    });
    return () => {
      vivo = false;
    };
  }, [cliente, pessoaId]);

  // O organograma é lido uma vez por gaveta aberta: navegar entre pessoas só recalcula cargo, gestor e subordinados.
  useEffect(() => {
    let vivo = true;
    void cliente.organograma().then((r) => {
      if (vivo && r.ok) setEquipe(r.dados.nos);
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  const nomeDeQuemVoltar = voltarPara ? (equipe?.find((n) => n.id === voltarPara)?.nome ?? null) : null;

  const vinculos = useMemo(() => {
    const eu = equipe?.find((n) => n.id === pessoaId);
    if (!equipe || !eu) return null;
    const gestor = eu.gestor_id ? (equipe.find((n) => n.id === eu.gestor_id) ?? null) : null;
    const lidera = equipe.filter((n) => n.gestor_id === eu.id).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
    return { cargo: eu.titulo_cargo?.trim() || rotuloDoPapel(eu.papel), gestor, lidera };
  }, [equipe, pessoaId]);

  const enviarMensagem = () => {
    if (perfil === null) return;
    // A gaveta é modal e cobre o chat: fecha primeiro, depois abre a conversa.
    aoFechar();
    abrirChatCom(perfil.id);
  };
  const total7 = perfil?.atividade_7d.reduce((s, v) => s + v, 0) ?? 0;
  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      variante="gaveta"
      larguraDaGaveta="media"
      sobretitulo="Equipe"
      titulo={perfil?.nome ?? "Perfil"}
      tituloVisivel={perfil === null}
    >
      {aoVoltar && (
        <Button variante="secundaria" tamanho="compacto" className="mb-3" data-acao-perfil="voltar" onClick={aoVoltar}>
          <ArrowLeft aria-hidden="true" focusable="false" size={14} />
          {nomeDeQuemVoltar ? `Voltar a ${nomeDeQuemVoltar}` : "Voltar"}
        </Button>
      )}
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
        <div aria-busy={perfil.id !== pessoaId} className={cn("space-y-5 transicao", perfil.id !== pessoaId && "opacity-60")}>
          <header className="flex items-start gap-4">
            <Avatar nome={perfil.nome} usuarioId={perfil.id} versao={perfil.avatar_versao} tamanho="grande" decorativo />
            <div className="min-w-0 flex-1">
              <h3 ref={titulo} tabIndex={-1} className="m-0 font-display text-xl font-extrabold tracking-tight text-texto focus-visible:outline-2 focus-visible:outline-foco">
                {perfil.nome}
              </h3>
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
                    {f.nome} · {(ROTULO_PAPEL_NA_AREA as Record<string, string>)[f.papel_na_area] ?? f.papel_na_area}
                  </Badge>
                ))}
              </p>
            </div>
            {!perfil.eu && (
              <Button variante="primaria" tamanho="compacto" className="shrink-0" data-acao-perfil="mensagem" onClick={enviarMensagem}>
                <MessageSquare aria-hidden="true" focusable="false" size={15} />
                Enviar mensagem
              </Button>
            )}
          </header>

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

          <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-[auto_1fr]">
            <section aria-labelledby="perfil-calor" className="min-w-0">
              <h3 id="perfil-calor" className="etiqueta m-0 mb-2 text-texto-fraco">
                Quando costuma agir
              </h3>
              <MapaDeCalor celulas={perfil.heatmap.celulas} rotulo={`Atividade de ${perfil.nome} nos últimos ${perfil.heatmap.dias} dias`} />
            </section>
            <RitmoEVinculos
              perfil={perfil}
              vinculos={vinculos}
              {...(aoAbrirPessoa ? { aoAbrirPessoa } : {})}
            />
          </div>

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

interface RitmoEVinculosProps {
  perfil: PerfilEquipe;
  vinculos: { cargo: string; gestor: NoOrganograma | null; lidera: NoOrganograma[] } | null;
  aoAbrirPessoa?: (id: string) => void;
}

/**
 * "Ritmo & Vínculos": ao lado do heatmap, só com dado real. O horário de pico e o dia mais ativo saem dos números do próprio
 * heatmap; cargo, gestor direto e subordinados diretos saem do organograma. Nada é inventado: sem atividade, diz isso.
 */
function RitmoEVinculos({ perfil, vinculos, aoAbrirPessoa }: RitmoEVinculosProps) {
  const { faixa, dia } = ritmoDoHeatmap(perfil.heatmap.celulas);
  const semAtividade = faixa === null || dia === null;
  const nomeDe = (n: NoOrganograma) =>
    aoAbrirPessoa ? (
      <button
        type="button"
        data-abrir-pessoa={n.id}
        onClick={() => aoAbrirPessoa(n.id)}
        className="cursor-pointer border-0 bg-transparent p-0 text-left text-sm font-semibold text-texto underline decoration-borda-campo underline-offset-2 [@media(any-hover:hover)]:hover:decoration-texto focus-visible:outline-2 focus-visible:outline-foco"
      >
        {n.nome}
      </button>
    ) : (
      <span className="text-sm font-semibold text-texto">{n.nome}</span>
    );
  return (
    <section aria-labelledby="perfil-ritmo" data-ritmo-vinculos="" className="min-w-0 rounded-painel border border-borda-cartao bg-superficie p-4">
      <h3 id="perfil-ritmo" className="etiqueta m-0 mb-3 text-texto-fraco">
        Ritmo &amp; Vínculos
      </h3>
      <dl className="m-0 space-y-2.5">
        <div>
          <dt className="text-xs text-texto-fraco">Horário de pico</dt>
          <dd data-ritmo="pico" className="m-0 font-display text-base font-bold tabular-nums text-texto">
            {semAtividade ? <span className="text-sm font-normal text-texto-fraco">Sem atividade registrada</span> : faixaCurta(faixa)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-texto-fraco">Dia mais ativo</dt>
          <dd data-ritmo="dia" className="m-0 font-display text-base font-bold text-texto">
            {semAtividade ? <span className="text-sm font-normal text-texto-fraco">Sem atividade registrada</span> : DIAS_LONGOS[dia]}
          </dd>
        </div>
        {vinculos !== null && (
          <>
            <div>
              <dt className="text-xs text-texto-fraco">Cargo funcional</dt>
              <dd data-vinculo="cargo" className="m-0 text-sm font-semibold text-texto">
                {vinculos.cargo}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-texto-fraco">Reporta a</dt>
              <dd data-vinculo="gestor" className="m-0">
                {vinculos.gestor ? nomeDe(vinculos.gestor) : <span className="text-sm text-texto-fraco">Sem gestor definido</span>}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-texto-fraco">Lidera</dt>
              <dd data-vinculo="lidera" className="m-0 text-sm">
                {vinculos.lidera.length === 0 ? (
                  <span className="text-texto-fraco">Ninguém diretamente</span>
                ) : (
                  <>
                    <span className="tabular-nums text-texto-fraco">
                      {vinculos.lidera.length} {vinculos.lidera.length === 1 ? "pessoa" : "pessoas"}:{" "}
                    </span>
                    {vinculos.lidera.slice(0, 4).map((n, i) => (
                      <span key={n.id}>
                        {i > 0 && ", "}
                        {nomeDe(n)}
                      </span>
                    ))}
                    {vinculos.lidera.length > 4 && <span className="text-texto-fraco"> e mais {vinculos.lidera.length - 4}</span>}
                  </>
                )}
              </dd>
            </div>
          </>
        )}
      </dl>
    </section>
  );
}
