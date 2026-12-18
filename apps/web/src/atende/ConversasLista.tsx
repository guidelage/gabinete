import { ClipboardList, FlaskConical, Search, X } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { Avatar } from "../components/ui/avatar";
import { AvisoCifra } from "../components/ui/aviso-cifra";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Select } from "../components/ui/campos";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { SegmentedControl, type OpcaoSegmento } from "../components/ui/segmented-control";
import { Tooltip } from "../components/ui/Tooltip";
import { cn } from "../lib/cn";
import { tempoRelativo } from "../mesa/regras";
import {
  ROTULO_CANAL_CONVERSA,
  ROTULO_STATUS_CONVERSA,
  STATUS_CONVERSA,
  type AbaConversas,
  type Contadores,
  type ConversaResumo,
  type StatusConversa,
} from "./api-conversas";

/** O nome que a lista mostra: o do cadastro; sem nome, o contato (já mascarado pela API para quem é estagiário). */
export function rotuloDaConversa(c: Pick<ConversaResumo, "nome" | "telefone">): string {
  return c.nome ?? c.telefone ?? "Contato sem nome";
}

interface Props {
  itens: ConversaResumo[] | null;
  contadores: Contadores | null;
  aba: AbaConversas;
  aoMudarAba: (aba: AbaConversas) => void;
  status: StatusConversa | "";
  aoMudarStatus: (s: StatusConversa | "") => void;
  /** Busca por POST (o texto nunca vai para a URL). `null` limpa. */
  aoBuscar: (texto: string | null) => void;
  buscaAplicada: string;
  erro: string | null;
  selecionada: string | null;
  aoSelecionar: (id: string) => void;
  simuladorDisponivel: boolean;
  aoSimular: () => void;
  className?: string;
}

/**
 * Coluna 1: as pílulas Minhas | Fila | Todas (contadores em `tabular-nums`), a busca (POST), o filtro de status e os
 * cartões de conversa. O botão "Simular entrada" só existe quando o backend diz que o simulador está disponível (dev).
 */
export function ConversasLista({
  itens,
  contadores,
  aba,
  aoMudarAba,
  status,
  aoMudarStatus,
  aoBuscar,
  buscaAplicada,
  erro,
  selecionada,
  aoSelecionar,
  simuladorDisponivel,
  aoSimular,
  className,
}: Props) {
  const idBusca = useId();
  const idStatus = useId();
  const [busca, setBusca] = useState("");

  const opcoes: OpcaoSegmento<AbaConversas>[] = [
    { valor: "minhas", rotulo: "Minhas", ...(contadores ? { contador: contadores.minhas } : {}) },
    { valor: "fila", rotulo: "Fila", ...(contadores ? { contador: contadores.fila } : {}) },
    { valor: "todas", rotulo: "Todas", ...(contadores ? { contador: contadores.todas } : {}) },
  ];

  function enviar(e: FormEvent) {
    e.preventDefault();
    const t = busca.trim();
    aoBuscar(t.length >= 2 ? t : null);
  }

  return (
    <section aria-label="Lista de conversas" className={cn("flex min-h-0 flex-col gap-3", className)}>
      <div className="flex items-center justify-between gap-2">
        <SegmentedControl rotulo="Conversas por visão" opcoes={opcoes} valor={aba} aoMudar={aoMudarAba} />
      </div>

      <form onSubmit={enviar} role="search" className="flex flex-col gap-2">
        <label htmlFor={idBusca} className="sr-only">
          Buscar conversa por nome ou telefone
        </label>
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <Search aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-texto-fraco" />
            <Input
              id={idBusca}
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Nome ou telefone"
              autoComplete="off"
              className="pl-9"
            />
          </div>
          <Button type="submit" variante="secundaria" tamanho="compacto">
            Buscar
          </Button>
        </div>
        {buscaAplicada !== "" && (
          <p className="m-0 flex items-center gap-2 text-xs text-texto-fraco">
            Busca ativa
            <Tooltip content="Limpar a busca">
              <button
                type="button"
                aria-label="Limpar a busca"
                onClick={() => {
                  setBusca("");
                  aoBuscar(null);
                }}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-pilula border border-borda-campo bg-superficie text-texto-fraco"
              >
                <X aria-hidden="true" focusable="false" size={12} />
              </button>
            </Tooltip>
          </p>
        )}
        <label htmlFor={idStatus} className="sr-only">
          Filtrar por situação
        </label>
        <Select id={idStatus} value={status} onChange={(e) => aoMudarStatus(e.target.value as StatusConversa | "")}>
          <option value="">Todas as situações</option>
          {STATUS_CONVERSA.map((s) => (
            <option key={s} value={s}>
              {ROTULO_STATUS_CONVERSA[s]}
            </option>
          ))}
        </Select>
      </form>

      {simuladorDisponivel && (
        <Tooltip content="Finge uma mensagem do cidadão para testar (só em desenvolvimento)">
          <Button variante="fantasma" tamanho="compacto" onClick={aoSimular} className="w-fit">
            <FlaskConical aria-hidden="true" focusable="false" size={14} />
            Simular entrada
          </Button>
        </Tooltip>
      )}

      {erro !== null && (
        <p role="alert" className="m-0 text-sm text-perigo">
          {erro}
        </p>
      )}
      {itens === null && erro === null && (
        <Carregando>
          <Esqueleto className="h-16 w-full" />
          <Esqueleto className="mt-2 h-16 w-full" />
        </Carregando>
      )}
      {itens !== null && itens.length === 0 && (
        <p className="m-0 rounded-campo border border-dashed border-borda-campo p-4 text-sm text-texto-fraco">
          {buscaAplicada !== "" ? "Nenhuma conversa com essa busca." : "Nenhuma conversa por aqui."}
        </p>
      )}
      {itens !== null && itens.length > 0 && (
        <ul aria-label="Conversas" className="m-0 flex min-h-0 list-none flex-col gap-1.5 overflow-y-auto p-0">
          {itens.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                // PR #87: a conversa cujo contato as chaves não abrem não tem o que mostrar (o servidor recusa abrir).
                disabled={c.cifra_invalida === true}
                onClick={() => aoSelecionar(c.id)}
                aria-current={selecionada === c.id ? "true" : undefined}
                className={cn(
                  "flex w-full cursor-pointer items-start gap-3 rounded-painel border bg-cartao px-3 py-2.5 text-left transicao disabled:cursor-not-allowed",
                  selecionada === c.id ? "border-borda-campo bg-selecao" : "border-borda-cartao [@media(any-hover:hover)]:hover:enabled:bg-selecao",
                )}
              >
                <Avatar nome={c.cifra_invalida ? "?" : rotuloDaConversa(c)} tamanho="medio" decorativo />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className={cn("truncate text-sm", c.nao_lidas > 0 ? "font-bold text-texto" : "font-semibold text-texto")}>
                      {c.cifra_invalida ? <AvisoCifra /> : rotuloDaConversa(c)}
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-texto-fraco">{tempoRelativo(c.ultima_mensagem_em)}</span>
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-1.5">
                    <Badge>{ROTULO_CANAL_CONVERSA[c.canal]}</Badge>
                    <span className="text-xs text-texto-fraco">{ROTULO_STATUS_CONVERSA[c.status]}</span>
                    {c.demanda_id !== null && <ClipboardList aria-label="Tem protocolo" focusable="false" size={12} className="text-texto-fraco" />}
                    {c.nao_lidas > 0 && (
                      <Badge variante="destaque" className="ml-auto" aria-label={`${c.nao_lidas} não lidas`}>
                        {c.nao_lidas}
                      </Badge>
                    )}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
