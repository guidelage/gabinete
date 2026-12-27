import { ChevronLeft, ChevronRight, Plus, Video } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Dica } from "../components/ui/Dica";
import { cn } from "../lib/cn";
import { DIAS_CURTOS, MESES, igual, lerData, paraIso, semanasDoMes, somarMeses, type Dia } from "../lib/datas";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { Campo } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { CATEGORIAS_ATIVIDADE, type CategoriaAtividade, type ClienteAgenda, type Compromisso, type EstadoGoogle, type FaixaLivre, type SemanaDaAgenda } from "./api";
import { FaixaGoogle } from "./FaixaGoogle";
import { ModalCompromisso, type PedidoDoModal } from "./ModalCompromisso";
import { PONTO_CATEGORIA, ROTULO_ATIVIDADE, ROTULO_CATEGORIA, dataCurta, diaLocal, doDia, frase, horaLocal, intervaloDaSemana, numeroDoDia, semanaCurta, somarDias, diaComSemana } from "./regras";

interface Props {
  cliente: ClienteAgenda;
  usuarioId: string;
}

/** As 22 faixas de meia hora da grade, de 08:00 a 18:30. */
export const HORARIOS = Array.from({ length: 22 }, (_, i) => {
  const minutos = 8 * 60 + i * 30;
  return `${String(Math.floor(minutos / 60)).padStart(2, "0")}:${String(minutos % 60).padStart(2, "0")}`;
});

function segundaDe(dia: string): string {
  const l = lerData(dia);
  if (l === null) return dia;
  const indice = (new Date(l.a, l.m, l.d).getDay() + 6) % 7;
  return somarDias(dia, -indice);
}

/** O compromisso cobre esta faixa de meia hora do dia? (horário de Brasília) */
function cobreFaixa(c: Compromisso, dia: string, hora: string): boolean {
  if (c.dia_inteiro) return false;
  const ini = new Date(`${dia}T${hora}:00-03:00`).getTime();
  const fim = ini + 30 * 60_000;
  return new Date(c.inicio_em).getTime() < fim && new Date(c.fim_em).getTime() > ini;
}

function comecaNaFaixa(c: Compromisso, dia: string, hora: string): boolean {
  if (c.dia_inteiro) return false;
  const ini = new Date(`${dia}T${hora}:00-03:00`).getTime();
  const t = new Date(c.inicio_em).getTime();
  return t >= ini && t < ini + 30 * 60_000;
}

/** Fora das 08:00–19:00 ou de dia inteiro: aparece na faixa "Dia inteiro e fora do horário" no alto da coluna. */
function foraDaGrade(c: Compromisso, dia: string): boolean {
  if (c.dia_inteiro) return true;
  const ini = new Date(`${dia}T08:00:00-03:00`).getTime();
  const fim = new Date(`${dia}T19:00:00-03:00`).getTime();
  return new Date(c.fim_em).getTime() <= ini || new Date(c.inicio_em).getTime() >= fim;
}

function MiniCalendario({ referencia, selecionado, hoje, aoEscolher }: { referencia: Dia; selecionado: string; hoje: string; aoEscolher: (dia: string) => void }) {
  const [mes, setMes] = useState<Dia>({ a: referencia.a, m: referencia.m, d: 1 });
  useEffect(() => setMes({ a: referencia.a, m: referencia.m, d: 1 }), [referencia.a, referencia.m]);
  const semanas = semanasDoMes(mes);
  // O cartão acompanha a paleta e o modo (Costenaro Marinho, Floresta, Grafite, NOVO × claro e escuro): fundo `primaria`, texto
  // `sobre-primaria` (par com contraste AA no identidade.test.ts) e o dia escolhido com o par INVERTIDO, que nunca some no fundo.
  const seta = "size-7 cursor-pointer rounded-pilula border-0 bg-sobre-primaria/15 p-0 text-sobre-primaria transicao active:scale-[0.95] [@media(any-hover:hover)]:hover:bg-sobre-primaria/25";
  return (
    <section aria-label="Calendário do mês" className="rounded-painel bg-primaria p-4 text-sobre-primaria shadow-cartao">
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="m-0 font-display text-base font-extrabold capitalize tabular-nums">
          {MESES[mes.m]} de {mes.a}
        </p>
        <div className="flex items-center gap-1.5">
          <Dica content="Mês anterior" side="bottom">
            <button type="button" aria-label="Mês anterior" className={seta} onClick={() => setMes(somarMeses(mes, -1))}>
              <ChevronLeft aria-hidden="true" focusable="false" size={16} className="mx-auto" />
            </button>
          </Dica>
          <Dica content="Próximo mês" side="bottom">
            <button type="button" aria-label="Próximo mês" className={seta} onClick={() => setMes(somarMeses(mes, 1))}>
              <ChevronRight aria-hidden="true" focusable="false" size={16} className="mx-auto" />
            </button>
          </Dica>
        </div>
      </div>
      <div role="grid" aria-label={`${MESES[mes.m]} de ${mes.a}`} className="grid grid-cols-7 gap-1 text-center text-xs">
        {DIAS_CURTOS.map((d, i) => (
          <span key={i} aria-hidden="true" className="py-1 font-semibold opacity-75">
            {d}
          </span>
        ))}
        {semanas.flat().map((d) => {
          const iso = paraIso(d);
          const doMes = d.m === mes.m;
          return (
            <button
              key={iso}
              type="button"
              aria-label={`Ir para ${iso.split("-").reverse().join("/")}`}
              aria-current={iso === hoje ? "date" : undefined}
              aria-pressed={iso === selecionado}
              onClick={() => aoEscolher(iso)}
              className={cn(
                "mx-auto size-8 cursor-pointer rounded-pilula border-0 p-0 text-xs tabular-nums transicao active:scale-[0.95]",
                iso === selecionado ? "bg-sobre-primaria font-extrabold text-primaria" : cn("bg-sobre-primaria/10 text-sobre-primaria", !doMes && "opacity-60"),
                iso === hoje && iso !== selecionado && "ring-1 ring-sobre-primaria",
                iso !== selecionado && "[@media(any-hover:hover)]:hover:bg-sobre-primaria/25",
              )}
            >
              {d.d}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function Chip({ c, aoAbrir }: { c: Compromisso; aoAbrir: (c: Compromisso) => void }) {
  return (
    <Dica content={`${frase(c)} · ${ROTULO_ATIVIDADE[c.categoria_atividade]}`} className="w-full min-w-0">
      <button
        type="button"
        aria-label={frase(c)}
        onClick={(e) => {
          e.stopPropagation();
          aoAbrir(c);
        }}
        className={cn(
          "flex w-full cursor-pointer items-center gap-1 truncate rounded-campo border border-borda-cartao bg-superficie px-1.5 py-0.5 text-left text-xs font-semibold text-texto transicao active:scale-[0.98]",
          c.minha_resposta === "pendente" && "border-dashed",
          c.minha_resposta === "recusado" && "opacity-60 line-through",
          "[@media(any-hover:hover)]:hover:border-texto-fraco",
        )}
      >
        <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", PONTO_CATEGORIA[c.categoria])} />
        <span className="truncate">{c.titulo}</span>
        {c.link_meet !== null && <Video aria-hidden="true" focusable="false" size={11} className="shrink-0 text-texto-fraco" />}
      </button>
    </Dica>
  );
}

/**
 * Agenda da equipe (migration 0041): grade semanal de 08:00 às 18:30 em faixas de meia hora, com os compromissos que a
 * pessoa vê (da equipe, os dela e os que a convidaram). Clicar numa faixa livre ou numa pílula de "Horários disponíveis"
 * abre o modal já naquele dia e hora. A conexão com o Google (Meet) é opcional: sem ela, tudo funciona em modo local.
 */
export function AgendaTela({ cliente, usuarioId }: Props) {
  const [inicio, setInicio] = useState<string | null>(null);
  const [dia, setDia] = useState<string | null>(null);
  const [semana, setSemana] = useState<SemanaDaAgenda | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [google, setGoogle] = useState<EstadoGoogle | null>(null);
  const [pedido, setPedido] = useState<PedidoDoModal | null>(null);
  const [versao, setVersao] = useState(0);
  const [filtroAtividade, setFiltroAtividade] = useState<CategoriaAtividade | "">("");
  const pedidoAtual = useRef(0);

  useEffect(() => {
    let vivo = true;
    void cliente.googleStatus().then((r) => {
      if (vivo && r.ok) setGoogle(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  useEffect(() => {
    const id = ++pedidoAtual.current;
    void cliente.semana(inicio ?? undefined, dia ?? undefined).then((r) => {
      if (id !== pedidoAtual.current) return; // chegou uma resposta mais nova
      if (!r.ok) {
        setFalha(r);
        return;
      }
      setFalha(null);
      setSemana(r.dados);
    });
  }, [cliente, inicio, dia, versao]);

  const recarregar = useCallback(() => setVersao((v) => v + 1), []);
  const hoje = semana?.hoje ?? "";
  const diaEscolhido = semana?.horarios.dia ?? dia ?? "";

  const irPara = (novo: string) => {
    setInicio(segundaDe(novo));
    setDia(novo);
  };
  const mudarSemana = (n: number) => {
    const base = semana?.inicio ?? inicio;
    if (base === null || base === undefined) return;
    const novoInicio = somarDias(base, 7 * n);
    setInicio(novoInicio);
    setDia(novoInicio);
  };

  const referencia = useMemo<Dia>(() => lerData(diaEscolhido || hoje) ?? { a: 2027, m: 0, d: 1 }, [diaEscolhido, hoje]);
  const faixasLivres: FaixaLivre[] = semana?.horarios.faixas.filter((f) => f.livre) ?? [];
  const doDiaEscolhido = semana ? doDia(semana.compromissos.filter((c) => c.meu && (filtroAtividade === "" || c.categoria_atividade === filtroAtividade)), diaEscolhido) : [];
  const resumoAtividades = useMemo(() => {
    const contagem = Object.fromEntries(CATEGORIAS_ATIVIDADE.map((c) => [c, 0])) as Record<CategoriaAtividade, number>;
    for (const c of semana?.compromissos ?? []) contagem[c.categoria_atividade] += 1;
    return contagem;
  }, [semana]);
  const comAtividade = CATEGORIAS_ATIVIDADE.filter((c) => resumoAtividades[c] > 0);
  const semanaVisivel = useMemo(
    () => (semana === null ? null : filtroAtividade === "" ? semana : { ...semana, compromissos: semana.compromissos.filter((c) => c.categoria_atividade === filtroAtividade) }),
    [semana, filtroAtividade],
  );

  return (
    <div className="grid gap-4">
      <FaixaGoogle estado={google} />
      {falha !== null && (
        <Alert variante="perigo" acoes={<Button variante="secundaria" tamanho="compacto" onClick={recarregar}>Tentar novamente</Button>}>
          {mensagemDeErro(falha)}
        </Alert>
      )}

      {semana === null && falha === null && (
        <Carregando>
          <Esqueleto className="h-96 w-full" />
        </Carregando>
      )}

      {semana !== null && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <section aria-label="Semana" className="min-w-0 rounded-painel border border-borda-cartao bg-cartao shadow-cartao">
            <header className="flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="min-w-0">
                <h2 className="m-0 font-display text-lg font-extrabold tabular-nums" aria-live="polite">
                  {intervaloDaSemana(semana.inicio, semana.fim)}
                </h2>
                <p className="m-0 mt-1 text-sm text-texto-fraco">Clique em um horário livre para agendar ou em um compromisso para ver detalhes e link Meet.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variante="secundaria" tamanho="compacto" aria-label="Semana anterior" onClick={() => mudarSemana(-1)}>
                  <ChevronLeft aria-hidden="true" focusable="false" size={16} />
                </Button>
                <Button variante="secundaria" tamanho="compacto" onClick={() => (hoje === "" ? (setInicio(null), setDia(null)) : irPara(hoje))}>
                  Hoje
                </Button>
                <Button variante="secundaria" tamanho="compacto" aria-label="Próxima semana" onClick={() => mudarSemana(1)}>
                  <ChevronRight aria-hidden="true" focusable="false" size={16} />
                </Button>
                <div className="w-full sm:w-52 max-sm:[&>div]:mb-0">
                  <Campo id="agenda-filtro-atividade" rotulo="Filtrar por categoria">
                    <Seletor id="agenda-filtro-atividade" value={filtroAtividade} aoMudar={(escolha) => setFiltroAtividade(escolha as CategoriaAtividade | "")}>
                      <option value="">Todas as categorias</option>
                      {CATEGORIAS_ATIVIDADE.map((c) => (
                        <option key={c} value={c}>
                          {ROTULO_ATIVIDADE[c]}
                        </option>
                      ))}
                    </Seletor>
                  </Campo>
                </div>
                <Button variante="primaria" tamanho="compacto" className="w-full sm:w-auto" onClick={() => setPedido({ tipo: "novo", dia: diaEscolhido || hoje })}>
                  <Plus aria-hidden="true" focusable="false" size={16} />
                  Nova reunião
                </Button>
              </div>
            </header>
            {comAtividade.length > 0 && (
              <ul aria-label="Atividades da semana por categoria" className="m-0 flex list-none flex-wrap gap-1.5 border-t border-borda px-4 py-2.5 text-xs">
                {comAtividade.map((c) => (
                  <li key={c} data-atividade={c} className="inline-flex items-center gap-1.5 rounded-pilula border border-borda-cartao bg-superficie px-2.5 py-0.5 text-texto">
                    {ROTULO_ATIVIDADE[c]}
                    <span className="font-semibold tabular-nums">{resumoAtividades[c]}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="relative overflow-x-auto border-t border-borda">
              <div className="grid min-w-[44rem] grid-cols-[3.25rem_repeat(7,minmax(0,1fr))]">
                <div aria-hidden="true" className="border-b border-borda bg-trilho" />
                {semana.dias.map((d) => (
                  <div
                    key={d}
                    data-dia-atual={d === hoje ? "true" : undefined}
                    className={cn("border-b border-l border-borda px-1 py-2 text-center", d === hoje ? "bg-primaria text-sobre-primaria" : "bg-trilho")}
                  >
                    <p className="m-0 text-xs font-semibold tabular-nums" aria-label={diaComSemana(d)}>
                      <span aria-hidden="true" className={cn("capitalize", d !== hoje && "text-texto-fraco")}>
                        {semanaCurta(d)} ·{" "}
                      </span>
                      <span aria-hidden="true">{numeroDoDia(d)}</span>
                      {d === hoje && <span className="sr-only"> (hoje)</span>}
                    </p>
                    <div className="mt-1 grid gap-0.5">
                      {doDia(semanaVisivel?.compromissos ?? [], d)
                        .filter((c) => foraDaGrade(c, d))
                        .map((c) => (
                          <Chip key={c.id} c={c} aoAbrir={(x) => setPedido({ tipo: "ver", compromisso: x })} />
                        ))}
                    </div>
                  </div>
                ))}
                {HORARIOS.map((h) => (
                  <FaixaDaGrade key={h} hora={h} semana={semanaVisivel ?? semana} hoje={hoje} aoCriar={(d, hh) => setPedido({ tipo: "novo", dia: d, hora: hh })} aoAbrir={(c) => setPedido({ tipo: "ver", compromisso: c })} />
                ))}
              </div>
            </div>
          </section>

          <aside className="grid content-start gap-4">
            <MiniCalendario referencia={referencia} selecionado={diaEscolhido} hoje={hoje} aoEscolher={irPara} />
            <section aria-labelledby="agenda-livres" className="rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
              <h2 id="agenda-livres" className="m-0 font-display text-base font-extrabold">
                Horários disponíveis ({dataCurta(diaEscolhido)})
              </h2>
              <p className="m-0 mt-0.5 mb-3 text-xs tabular-nums text-texto-fraco">
                {faixasLivres.length} {faixasLivres.length === 1 ? "livre" : "livres"} · {HORARIOS.length - faixasLivres.length} {HORARIOS.length - faixasLivres.length === 1 ? "ocupado" : "ocupados"}
              </p>
              {faixasLivres.length === 0 ? (
                <p className="m-0 text-sm text-texto-fraco">Sem horário livre neste dia.</p>
              ) : (
                <ul className="m-0 grid list-none grid-cols-4 gap-1.5 p-0">
                  {faixasLivres.map((f) => (
                    <li key={f.hora}>
                      <button
                        type="button"
                        onClick={() => setPedido({ tipo: "novo", dia: diaEscolhido, hora: f.hora })}
                        className="h-8 w-full cursor-pointer rounded-campo border border-borda bg-superficie text-xs font-semibold tabular-nums text-texto transicao active:scale-[0.97] [@media(any-hover:hover)]:hover:border-primaria [@media(any-hover:hover)]:hover:bg-trilho"
                      >
                        {f.hora}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section aria-labelledby="agenda-resumo" className="rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
              <h2 id="agenda-resumo" className="m-0 font-display text-base font-extrabold">
                Dia {dataCurta(diaEscolhido)}
              </h2>
              <p className="m-0 mt-0.5 mb-3 text-xs tabular-nums text-texto-fraco">
                {doDiaEscolhido.length} {doDiaEscolhido.length === 1 ? "compromisso seu" : "compromissos seus"}
              </p>
              {doDiaEscolhido.length === 0 ? (
                <p className="m-0 rounded-campo border border-dashed border-borda-campo/70 px-3 py-6 text-center text-sm text-texto-fraco">
                  Dia livre. Clique em um horário disponível para agendar.
                </p>
              ) : (
                <ul className="m-0 grid list-none gap-1.5 p-0">
                  {doDiaEscolhido.map((c) => (
                    <li key={c.id} className="flex items-center gap-2 rounded-campo bg-trilho/60 px-2 py-1.5 text-xs">
                      <span className="w-24 shrink-0 font-mono tabular-nums text-texto-fraco">
                        {c.dia_inteiro ? "Dia inteiro" : `${horaLocal(c.inicio_em)}–${horaLocal(c.fim_em)}`}
                      </span>
                      <span className="min-w-0 truncate">{c.titulo}</span>
                      <span className="ml-auto shrink-0 text-texto-fraco">{ROTULO_ATIVIDADE[c.categoria_atividade]}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>
        </div>
      )}

      {semana !== null && (
        <ul aria-label="Legenda das categorias" className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-texto-fraco">
          {(["reuniao", "treinamento", "plantao", "folga", "externo", "outro"] as const).map((c) => (
            <li key={c} className="flex items-center gap-1.5">
              <span aria-hidden="true" className={cn("size-2 rounded-full", PONTO_CATEGORIA[c])} />
              {ROTULO_CATEGORIA[c]}
            </li>
          ))}
        </ul>
      )}

      {pedido !== null && (
        <ModalCompromisso
          key={pedido.tipo === "ver" ? pedido.compromisso.id : `${pedido.dia}-${pedido.hora ?? ""}`}
          pedido={pedido}
          cliente={cliente}
          usuarioId={usuarioId}
          google={google}
          aoFechar={() => setPedido(null)}
          aoMudar={recarregar}
        />
      )}
    </div>
  );
}

function FaixaDaGrade({
  hora,
  semana,
  hoje,
  aoCriar,
  aoAbrir,
}: {
  hora: string;
  semana: SemanaDaAgenda;
  hoje: string;
  aoCriar: (dia: string, hora: string) => void;
  aoAbrir: (c: Compromisso) => void;
}) {
  return (
    <>
      <div className="border-b border-borda px-1 py-1 text-right font-mono text-[0.6875rem] tabular-nums text-texto-fraco">{hora.endsWith(":00") ? hora : ""}</div>
      {semana.dias.map((d) => {
        const doDiaTodos = semana.compromissos.filter((c) => !foraDaGrade(c, d) && diaLocal(c.inicio_em) <= d);
        const cobrindo = doDiaTodos.filter((c) => cobreFaixa(c, d, hora));
        const comecando = cobrindo.filter((c) => comecaNaFaixa(c, d, hora));
        const ocupada = cobrindo.length > 0;
        return (
          <div
            key={d}
            className={cn("relative min-h-9 border-b border-l border-borda", d === hoje && "bg-selecao/40", ocupada && !comecando.length && "bg-trilho/70")}
          >
            <button
              type="button"
              aria-label={`Criar compromisso em ${diaComSemana(d)} às ${hora}`}
              onClick={() => aoCriar(d, hora)}
              className="absolute inset-0 cursor-pointer border-0 bg-transparent opacity-0 transicao hover:opacity-100 focus-visible:opacity-100"
            >
              <Plus aria-hidden="true" focusable="false" size={12} className="mx-auto text-texto-fraco" />
            </button>
            <div className="relative grid gap-0.5 p-0.5">
              {comecando.map((c) => (
                <Chip key={c.id} c={c} aoAbrir={aoAbrir} />
              ))}
            </div>
          </div>
        );
      })}
    </>
  );
}
