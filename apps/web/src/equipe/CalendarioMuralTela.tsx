import { CalendarClock, ChevronLeft, ChevronRight, GraduationCap, Hourglass, Plus, Presentation, Umbrella } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import type { ClienteAgenda, Compromisso, Kpis, SemanaDaAgenda, EstadoGoogle } from "../agenda/api";
import { ModalCompromisso, type PedidoDoModal } from "../agenda/ModalCompromisso";
import { PONTO_CATEGORIA, ROTULO_CATEGORIA, diaComSemana, doDia, frase, horaLocal, intervaloDaSemana, numeroDoDia, semanaCurta, somarDias } from "../agenda/regras";
import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { SegmentedControl } from "../components/ui/segmented-control";
import { Tooltip } from "../components/ui/Tooltip";
import { cn } from "../lib/cn";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { EscalaSemana } from "./EscalaSemana";
import { MuralOficial } from "./MuralOficial";
import type { ClienteMural } from "./mural-api";

interface Props {
  clienteAgenda: ClienteAgenda;
  clienteMural: ClienteMural;
  usuarioId: string;
  /** Aba pedida pelo endereço (padrão: o calendário). */
  abaInicial?: "calendario" | "mural";
}

/** As cinco categorias da legenda; "Externo" agrupa em "Outro" na legenda (o ponto de cor é o mesmo). */
const LEGENDA = ["reuniao", "treinamento", "plantao", "folga", "outro"] as const;

function CartaoKpi({ icone, rotulo, valor, detalhe }: { icone: ReactNode; rotulo: string; valor: string; detalhe: string }) {
  return (
    <li className="flex flex-col gap-1 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <span className="flex items-center gap-2 text-xs text-texto-fraco">
        <span aria-hidden="true" className="inline-flex shrink-0 items-center">
          {icone}
        </span>
        <span className="min-w-0 truncate">{rotulo}</span>
      </span>
      <span className="block font-display text-3xl leading-tight font-extrabold tabular-nums">{valor}</span>
      <span className="block truncate text-xs text-texto-fraco">{detalhe}</span>
    </li>
  );
}

function formatarHoras(h: number): string {
  return `${String(h).replace(".", ",")}h`;
}

function IndicadoresDaSemana({ k }: { k: Kpis }) {
  return (
    <ul aria-label="Indicadores da semana" className="m-0 grid list-none grid-cols-2 gap-3 p-0 lg:grid-cols-5">
      <CartaoKpi icone={<CalendarClock size={16} />} rotulo="Compromissos na semana" valor={String(k.compromissos)} detalhe={`${k.compromissos} reunião(ões)`} />
      <CartaoKpi icone={<Presentation size={16} />} rotulo="Horas de reunião" valor={formatarHoras(k.horas_reuniao)} detalhe="somando as pessoas" />
      <CartaoKpi icone={<GraduationCap size={16} />} rotulo="Treinamentos" valor={String(k.treinamentos)} detalhe="na semana" />
      <CartaoKpi icone={<Umbrella size={16} />} rotulo="Folgas e férias" valor={String(k.folgas_ferias)} detalhe="pessoa(s)-dia na semana" />
      <CartaoKpi icone={<Hourglass size={16} />} rotulo="Aguardando resposta" valor={String(k.aguardando_resposta)} detalhe="esperando sua resposta" />
    </ul>
  );
}

function ChipDoDia({ c, aoAbrir }: { c: Compromisso; aoAbrir: (c: Compromisso) => void }) {
  return (
    <Tooltip content={frase(c)} className="w-full min-w-0">
      <button
        type="button"
        aria-label={frase(c)}
        onClick={() => aoAbrir(c)}
        className={cn(
          "flex w-full cursor-pointer items-start gap-1.5 rounded-campo border border-borda-cartao bg-superficie px-2 py-1 text-left text-xs transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:border-texto-fraco",
          c.minha_resposta === "recusado" && "opacity-60",
        )}
      >
        <span aria-hidden="true" className={cn("mt-1 size-2 shrink-0 rounded-full", PONTO_CATEGORIA[c.categoria])} />
        <span className="min-w-0">
          <span className="block truncate font-semibold">{c.titulo}</span>
          <span className="block tabular-nums text-texto-fraco">{c.dia_inteiro ? "Dia inteiro" : `${horaLocal(c.inicio_em)}–${horaLocal(c.fim_em)}`}</span>
          <span className="block truncate text-texto-fraco">{c.criado_por_nome}</span>
        </span>
      </button>
    </Tooltip>
  );
}

function CalendarioDaEquipe({ cliente, usuarioId }: { cliente: ClienteAgenda; usuarioId: string }) {
  const [inicio, setInicio] = useState<string | null>(null);
  const [semana, setSemana] = useState<SemanaDaAgenda | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [google, setGoogle] = useState<EstadoGoogle | null>(null);
  const [visao, setVisao] = useState<"semana" | "escala">(window.location.hash.includes("escala=1") ? "escala" : "semana");
  const [quem, setQuem] = useState<"todos" | "meus">("todos");
  const [pedido, setPedido] = useState<PedidoDoModal | null>(null);
  const [versao, setVersao] = useState(0);
  const atual = useRef(0);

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
    const id = ++atual.current;
    void cliente.semana(inicio ?? undefined).then((r) => {
      if (id !== atual.current) return;
      if (!r.ok) {
        setFalha(r);
        return;
      }
      setFalha(null);
      setSemana(r.dados);
    });
  }, [cliente, inicio, versao]);

  const recarregar = useCallback(() => setVersao((v) => v + 1), []);
  const mudar = (n: number) => {
    if (semana !== null) setInicio(somarDias(semana.inicio, 7 * n));
  };
  const visiveis = semana === null ? [] : semana.compromissos.filter((c) => quem === "todos" || c.meu);
  const visivel: SemanaDaAgenda | null = semana === null ? null : { ...semana, compromissos: visiveis };

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button variante="fantasma" tamanho="compacto" aria-label="Semana anterior" onClick={() => mudar(-1)} disabled={semana === null}>
            <ChevronLeft aria-hidden="true" focusable="false" size={16} />
          </Button>
          <Button variante="fantasma" tamanho="compacto" onClick={() => setInicio(null)}>
            Hoje
          </Button>
          <Button variante="fantasma" tamanho="compacto" aria-label="Próxima semana" onClick={() => mudar(1)} disabled={semana === null}>
            <ChevronRight aria-hidden="true" focusable="false" size={16} />
          </Button>
          {semana !== null && (
            <h2 className="m-0 ml-1 font-display text-lg font-extrabold tabular-nums" aria-live="polite">
              {intervaloDaSemana(semana.inicio, semana.fim)}
            </h2>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            rotulo="Visão do calendário"
            opcoes={[
              { valor: "semana", rotulo: "Semana" },
              { valor: "escala", rotulo: "Escala" },
            ]}
            valor={visao}
            aoMudar={setVisao}
          />
          <SegmentedControl
            rotulo="De quem"
            opcoes={[
              { valor: "todos", rotulo: "Toda a equipe" },
              { valor: "meus", rotulo: "Só os meus" },
            ]}
            valor={quem}
            aoMudar={setQuem}
          />
          <Button variante="primaria" onClick={() => setPedido({ tipo: "novo", dia: semana?.hoje ?? "" })} disabled={semana === null}>
            <Plus aria-hidden="true" focusable="false" size={16} />
            Marcar
          </Button>
        </div>
      </header>

      {falha !== null && (
        <Alert variante="perigo" acoes={<Button variante="secundaria" tamanho="compacto" onClick={recarregar}>Tentar novamente</Button>}>
          {mensagemDeErro(falha)}
        </Alert>
      )}
      {semana === null && falha === null && (
        <Carregando>
          <Esqueleto className="mb-3 h-16 w-full" />
          <Esqueleto className="h-72 w-full" />
        </Carregando>
      )}

      {semana !== null && visivel !== null && (
        <>
          <IndicadoresDaSemana k={quem === "meus" ? semana.kpis_meus : semana.kpis} />
          {visao === "semana" && (
            <ul aria-label="Legenda das categorias" className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-texto-fraco">
              {LEGENDA.map((c) => (
                <li key={c} className="flex items-center gap-1.5">
                  <span aria-hidden="true" className={cn("size-2 rounded-full", PONTO_CATEGORIA[c])} />
                  {ROTULO_CATEGORIA[c]}
                </li>
              ))}
            </ul>
          )}
          {visao === "escala" ? (
            <EscalaSemana cliente={cliente} inicio={semana.inicio} compromissos={visiveis} aoAbrirCompromisso={(c) => setPedido({ tipo: "ver", compromisso: c })} aoMudar={recarregar} />
          ) : (
            <div className="grid gap-2 overflow-x-auto md:grid-cols-7">
              {semana.dias.map((d) => {
                const hojeAqui = d === semana.hoje;
                const fimDeSemana = ["sáb", "dom"].includes(semanaCurta(d));
                return (
                  <section
                    key={d}
                    aria-label={diaComSemana(d)}
                    data-dia-atual={hojeAqui ? "true" : undefined}
                    className={cn(
                      "flex min-h-[380px] min-w-36 cursor-pointer flex-col gap-1.5 rounded-painel border p-2 shadow-cartao",
                      fimDeSemana ? "bg-trilho/60" : "bg-cartao",
                      hojeAqui ? "border-primaria" : "border-borda-cartao",
                    )}
                    onClick={(e) => {
                      if (e.target === e.currentTarget) setPedido({ tipo: "novo", dia: d });
                    }}
                  >
                    <h3 className="m-0 flex items-center gap-2 border-b border-borda pb-2 text-xs font-semibold text-texto-fraco tabular-nums" aria-label={`${diaComSemana(d)}${hojeAqui ? " (hoje)" : ""}`}>
                      <span aria-hidden="true" className="uppercase">{semanaCurta(d)}</span>
                      <span
                        aria-hidden="true"
                        className={cn(
                          "inline-flex min-w-6 items-center justify-center rounded-pilula px-1.5 py-0.5 font-display text-base font-extrabold",
                          hojeAqui ? "bg-primaria text-sobre-primaria" : "text-texto",
                        )}
                      >
                        {numeroDoDia(d)}
                      </span>
                    </h3>
                    {doDia(visiveis, d).map((c) => (
                      <ChipDoDia key={c.id} c={c} aoAbrir={(x) => setPedido({ tipo: "ver", compromisso: x })} />
                    ))}
                  </section>
                );
              })}
            </div>
          )}
        </>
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

/**
 * Calendário & Mural da equipe: o calendário da semana (5 indicadores, semana ou escala, toda a equipe ou só os meus) e o
 * Mural oficial com confirmação de leitura. Os dois leem do banco sob a RLS; a tela só habilita o que a API disse.
 */
export function CalendarioMuralTela({ clienteAgenda, clienteMural, usuarioId, abaInicial = window.location.hash.includes("aba=mural") ? "mural" : "calendario" }: Props) {
  const [aba, setAba] = useState<"calendario" | "mural">(abaInicial);
  return (
    <div className="grid justify-items-start gap-4 [&>*:not([role=tablist])]:w-full">
      <SegmentedControl
        className="w-fit"
        rotulo="Calendário ou mural"
        opcoes={[
          { valor: "calendario", rotulo: "Calendário da equipe" },
          { valor: "mural", rotulo: "Mural" },
        ]}
        valor={aba}
        aoMudar={setAba}
      />
      {aba === "calendario" ? <CalendarioDaEquipe cliente={clienteAgenda} usuarioId={usuarioId} /> : <MuralOficial cliente={clienteMural} />}
    </div>
  );
}
