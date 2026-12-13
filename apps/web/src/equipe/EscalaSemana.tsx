import { Plus, Settings2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { TIPOS_ESCALA, type ClienteAgenda, type Compromisso, type EscalaDaSemana, type PessoaDaEscala } from "../agenda/api";
import { PONTO_CATEGORIA, ROTULO_ESCALA, diaComSemana, doDia, frase, textoDaVigencia } from "../agenda/regras";
import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Tooltip } from "../components/ui/Tooltip";
import { cn } from "../lib/cn";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { ModalConfigurarEscala, ModalExcecao, SeloDoTipo } from "./ModalEscala";

interface Props {
  cliente: ClienteAgenda;
  /** Segunda-feira da semana mostrada (a mesma do calendário). */
  inicio: string;
  /** Compromissos da semana (já filtrados por "toda a equipe / só os meus"): aparecem como pontos pequenos na célula. */
  compromissos: readonly Compromisso[];
  aoAbrirCompromisso: (c: Compromisso) => void;
  /** Mudou a escala: o calendário recarrega os indicadores (Folgas e férias). */
  aoMudar: () => void;
}

type Camada = { tipo: "configurar"; pessoaId?: string } | { tipo: "excecao"; pessoaId: string; dia: string };

/**
 * Escala da semana: pessoa × dia, resolvida no banco (exceção pontual vence a regra recorrente). Os 6 tipos do mandato
 * (Gabinete, Home office, Plantão, Evento, Férias, Folga) saem como selos com o NOME escrito. Ao lado do nome, o selo de
 * vigência ("até 11/03 · 90d") fica em destaque quando faltam 14 dias ou menos e leva a Renovar. Clicar numa célula lança uma
 * exceção só para aquele dia; "Configurar escala" lança regimes por dias da semana com prazo.
 */
export function EscalaSemana({ cliente, inicio, compromissos, aoAbrirCompromisso, aoMudar }: Props) {
  const [escala, setEscala] = useState<EscalaDaSemana | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [versao, setVersao] = useState(0);
  const [camada, setCamada] = useState<Camada | null>(null);
  const atual = useRef(0);

  useEffect(() => {
    const id = ++atual.current;
    void cliente.escala(inicio).then((r) => {
      if (id !== atual.current) return;
      if (!r.ok) return setFalha(r);
      setFalha(null);
      setEscala(r.dados);
    });
  }, [cliente, inicio, versao]);

  const mudou = useCallback(() => {
    setVersao((v) => v + 1);
    aoMudar();
  }, [aoMudar]);

  const pessoaDaCamada = escala?.pessoas.find((p) => camada !== null && "pessoaId" in camada && p.id === camada.pessoaId) ?? null;

  return (
    <section aria-label="Escala da equipe" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ul aria-label="Legenda da escala" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {TIPOS_ESCALA.map((t) => (
            <li key={t}>
              <SeloDoTipo tipo={t} />
            </li>
          ))}
        </ul>
        {escala?.pode_gerir === true && (
          <Button variante="primaria" tamanho="compacto" onClick={() => setCamada({ tipo: "configurar" })}>
            <Settings2 aria-hidden="true" focusable="false" size={14} />
            Configurar escala
          </Button>
        )}
      </div>

      {falha !== null && (
        <Alert variante="perigo" acoes={<Button variante="secundaria" tamanho="compacto" onClick={() => setVersao((v) => v + 1)}>Tentar novamente</Button>}>
          {mensagemDeErro(falha)}
        </Alert>
      )}
      {escala === null && falha === null && (
        <Carregando>
          <Esqueleto className="h-72 w-full" />
        </Carregando>
      )}

      {escala !== null && (
        <div className="overflow-x-auto rounded-painel border border-borda-cartao bg-cartao shadow-cartao">
          <table className="w-full min-w-[48rem] border-collapse text-xs">
            <caption className="sr-only">Escala da semana: pessoas por dia</caption>
            <thead>
              <tr className="bg-trilho">
                <th scope="col" className="w-48 border-b border-borda px-2 py-2 text-left">
                  Pessoa
                </th>
                {escala.dias.map((d) => (
                  <th key={d} scope="col" className={cn("border-b border-l border-borda px-1 py-2 tabular-nums", d === escala.hoje && "bg-primaria text-sobre-primaria")}>
                    {diaComSemana(d)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {escala.pessoas.map((p) => (
                <LinhaDaPessoa
                  key={p.id}
                  pessoa={p}
                  escala={escala}
                  compromissos={compromissos}
                  aoAbrirCompromisso={aoAbrirCompromisso}
                  aoConfigurar={() => setCamada({ tipo: "configurar", pessoaId: p.id })}
                  aoExcecao={(dia) => setCamada({ tipo: "excecao", pessoaId: p.id, dia })}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {escala !== null && camada?.tipo === "configurar" && (
        <ModalConfigurarEscala
          key={camada.pessoaId ?? "nova"}
          cliente={cliente}
          pessoas={escala.pessoas}
          hoje={escala.hoje}
          {...(camada.pessoaId === undefined ? {} : { pessoaId: camada.pessoaId })}
          aoFechar={() => setCamada(null)}
          aoMudar={mudou}
        />
      )}
      {escala !== null && camada?.tipo === "excecao" && pessoaDaCamada !== null && (
        <ModalExcecao
          key={`${camada.pessoaId}-${camada.dia}`}
          cliente={cliente}
          pessoa={pessoaDaCamada}
          dia={camada.dia}
          celula={pessoaDaCamada.dias.find((d) => d.dia === camada.dia)}
          aoFechar={() => setCamada(null)}
          aoMudar={mudou}
          aoEditarRecorrente={() => setCamada({ tipo: "configurar", pessoaId: camada.pessoaId })}
        />
      )}
    </section>
  );
}

function LinhaDaPessoa({
  pessoa,
  escala,
  compromissos,
  aoAbrirCompromisso,
  aoConfigurar,
  aoExcecao,
}: {
  pessoa: PessoaDaEscala;
  escala: EscalaDaSemana;
  compromissos: readonly Compromisso[];
  aoAbrirCompromisso: (c: Compromisso) => void;
  aoConfigurar: () => void;
  aoExcecao: (dia: string) => void;
}) {
  const v = pessoa.vigencia;
  return (
    <tr>
      <th scope="row" className="border-b border-borda px-2 py-1.5 text-left font-semibold">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Avatar nome={pessoa.nome} usuarioId={pessoa.id} versao={pessoa.avatar_versao} decorativo />
          <span className="min-w-0 truncate">{pessoa.nome}</span>
          {v !== null &&
            (pessoa.pode_gerir ? (
              <Tooltip content={v.vence_em_breve ? "Vence em breve: clique para renovar" : "Clique para editar ou renovar"}>
                <button
                  type="button"
                  onClick={aoConfigurar}
                  aria-label={`${v.vence_em_breve ? "Renovar" : "Editar"} a escala de ${pessoa.nome}, vigente ${textoDaVigencia(v.data_fim, v.dias_restantes)}`}
                  className={cn(
                    "cursor-pointer rounded-pilula border-0 px-2 py-0.5 text-[0.6875rem] font-semibold tabular-nums transicao active:scale-[0.97]",
                    v.vence_em_breve ? "bg-destaque font-bold text-sobre-destaque" : "bg-trilho text-texto-fraco [@media(any-hover:hover)]:hover:text-texto",
                  )}
                >
                  {textoDaVigencia(v.data_fim, v.dias_restantes)}
                  {v.vence_em_breve && " · Renovar"}
                </button>
              </Tooltip>
            ) : (
              <span className="rounded-pilula bg-trilho px-2 py-0.5 text-[0.6875rem] font-semibold tabular-nums text-texto-fraco">
                {textoDaVigencia(v.data_fim, v.dias_restantes)}
              </span>
            ))}
        </span>
      </th>
      {escala.dias.map((d) => {
        const celula = pessoa.dias.find((x) => x.dia === d);
        const meus = doDia(
          compromissos.filter((c) => c.criado_por === pessoa.id || c.participantes.some((q) => q.id === pessoa.id && q.resposta !== "recusado")),
          d,
        );
        return (
          <td key={d} className={cn("border-b border-l border-borda p-1 align-top", d === escala.hoje && "bg-selecao/40")}>
            <div className="grid gap-1">
              {celula?.tipo ? (
                pessoa.pode_gerir ? (
                  <button
                    type="button"
                    aria-label={`${pessoa.nome}: ${ROTULO_ESCALA[celula.tipo]} em ${diaComSemana(d)}${celula.origem === "excecao" ? " (exceção)" : ""}. Lançar exceção`}
                    onClick={() => aoExcecao(d)}
                    className="cursor-pointer border-0 bg-transparent p-0 text-left transicao active:scale-[0.97]"
                  >
                    <SeloDoTipo tipo={celula.tipo} className={cn(celula.origem === "excecao" && "ring-1 ring-texto")} />
                  </button>
                ) : (
                  <SeloDoTipo tipo={celula.tipo} className={cn(celula.origem === "excecao" && "ring-1 ring-texto")} />
                )
              ) : (
                pessoa.pode_gerir && (
                  <button
                    type="button"
                    aria-label={`Escalar ${pessoa.nome} em ${diaComSemana(d)}`}
                    onClick={() => aoExcecao(d)}
                    className="flex h-6 w-full cursor-pointer items-center justify-center rounded-campo border border-dashed border-borda bg-transparent p-0 text-texto-fraco transicao active:scale-[0.97] [@media(any-hover:hover)]:hover:border-primaria [@media(any-hover:hover)]:hover:text-texto"
                  >
                    <Plus aria-hidden="true" focusable="false" size={12} />
                  </button>
                )
              )}
              {meus.map((c) => (
                <Tooltip key={c.id} content={frase(c)} className="w-full min-w-0">
                  <button
                    type="button"
                    aria-label={`${pessoa.nome}: ${frase(c)}`}
                    onClick={() => aoAbrirCompromisso(c)}
                    className="flex w-full cursor-pointer items-center gap-1 truncate rounded-campo border-0 bg-trilho px-1 py-0.5 text-left transicao active:scale-[0.98]"
                  >
                    <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", PONTO_CATEGORIA[c.categoria])} />
                    <span className="truncate">{c.titulo}</span>
                  </button>
                </Tooltip>
              ))}
            </div>
          </td>
        );
      })}
    </tr>
  );
}
