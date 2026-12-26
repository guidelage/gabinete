import { X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Campo } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Combobox } from "../components/ui/combobox";
import { Input } from "../components/ui/input";
import { cn } from "../lib/cn";
import { CLASSE_PRIORIDADE, PONTO_PRIORIDADE, ROTULO_PRIORIDADE } from "../mesa/regras";
import type { AreaDestino, ClienteAtende, PessoaEncaminhamento, PrioridadeEncaminhamento } from "./api";

export interface EstadoFlow {
  areaId: string;
  responsavelId: string;
  areasApoio: string[];
  envolvidos: string[];
  prioridade: PrioridadeEncaminhamento;
  prazo: string;
}

export const FLOW_VAZIO: EstadoFlow = {
  areaId: "",
  responsavelId: "",
  areasApoio: [],
  envolvidos: [],
  prioridade: "media",
  prazo: "",
};

const PRIORIDADES: readonly PrioridadeEncaminhamento[] = ["urgente", "alta", "media", "baixa"];

/** Pílulas de prioridade (uma escolhida), com a cor semântica do Flow30 e o nome escrito: a cor nunca é a única pista. */
export function EscolhaPrioridade({
  valor,
  aoMudar,
  idBase,
}: {
  valor: PrioridadeEncaminhamento;
  aoMudar: (p: PrioridadeEncaminhamento) => void;
  idBase: string;
}) {
  return (
    <div role="radiogroup" aria-label="Prioridade" id={idBase} className="flex flex-wrap gap-1.5">
      {PRIORIDADES.map((p) => (
        <button
          key={p}
          type="button"
          role="radio"
          aria-checked={valor === p}
          onClick={() => aoMudar(p)}
          className={cn(
            "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-pilula border px-3 text-sm font-semibold transicao active:scale-[0.97] motion-reduce:active:scale-100",
            valor === p
              ? CLASSE_PRIORIDADE[p]
              : "border-borda-campo bg-superficie text-texto-fraco [@media(any-hover:hover)]:hover:text-texto",
          )}
        >
          <span aria-hidden="true" className={cn("size-2 rounded-full", PONTO_PRIORIDADE[p])} />
          {ROTULO_PRIORIDADE[p]}
        </button>
      ))}
    </div>
  );
}

function Chip({ rotulo, aoRemover }: { rotulo: string; aoRemover: () => void }) {
  return (
    <span className="inline-flex h-8 items-center gap-1 rounded-pilula border border-borda-cartao bg-trilho pr-1 pl-3 text-sm font-medium text-texto">
      {rotulo}
      <button
        type="button"
        aria-label={`Remover ${rotulo}`}
        onClick={aoRemover}
        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-texto-fraco transicao hover:text-texto"
      >
        <X aria-hidden="true" focusable="false" size={13} />
      </button>
    </span>
  );
}

/** Várias áreas: botões de alternar (são poucas), cada um com `aria-pressed`. */
export function EscolhaAreas({
  areas,
  marcadas,
  aoMudar,
  rotulo,
}: {
  areas: readonly AreaDestino[];
  marcadas: string[];
  aoMudar: (ids: string[]) => void;
  rotulo: string;
}) {
  return (
    <div role="group" aria-label={rotulo} className="flex flex-wrap gap-1.5">
      {areas.map((a) => {
        const ativa = marcadas.includes(a.id);
        return (
          <button
            key={a.id}
            type="button"
            aria-pressed={ativa}
            onClick={() => aoMudar(ativa ? marcadas.filter((x) => x !== a.id) : [...marcadas, a.id])}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center rounded-pilula border px-3 text-sm font-medium transicao active:scale-[0.97] motion-reduce:active:scale-100",
              ativa
                ? "border-acento bg-menu-ativo text-sobre-menu"
                : "border-borda-campo bg-superficie text-texto-fraco [@media(any-hover:hover)]:hover:text-texto",
            )}
          >
            {a.nome}
          </button>
        );
      })}
    </div>
  );
}

/** Várias pessoas: um seletor com busca para adicionar e chips para remover. */
export function EscolhaPessoas({
  id,
  pessoas,
  escolhidas,
  aoMudar,
  rotulo,
  excluir = [],
}: {
  id: string;
  pessoas: readonly PessoaEncaminhamento[];
  escolhidas: string[];
  aoMudar: (ids: string[]) => void;
  rotulo: string;
  excluir?: string[];
}) {
  const nomes = useMemo(() => new Map(pessoas.map((p) => [p.id, p.nome])), [pessoas]);
  const disponiveis = pessoas.filter((p) => !escolhidas.includes(p.id) && !excluir.includes(p.id));
  return (
    <div className="space-y-2">
      <Combobox
        id={id}
        valor=""
        ariaLabel={rotulo}
        placeholder="Adicionar pessoa…"
        buscaPlaceholder="Buscar pessoa…"
        opcoes={disponiveis.map((p) => ({ valor: p.id, rotulo: p.nome }))}
        aoMudar={(v) => v && aoMudar([...escolhidas, v])}
      />
      {escolhidas.length > 0 && (
        <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label={`${rotulo} escolhidas`}>
          {escolhidas.map((pid) => (
            <li key={pid}>
              <Chip rotulo={nomes.get(pid) ?? "Pessoa"} aoRemover={() => aoMudar(escolhidas.filter((x) => x !== pid))} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface FormularioFlowProps {
  cliente: ClienteAtende;
  areas: readonly AreaDestino[];
  valor: EstadoFlow;
  aoMudar: (v: EstadoFlow) => void;
  idBase: string;
  /** O que o seletor mostra sem área: o card é opcional e nenhuma área vem pré-escolhida. */
  semArea: string;
}

/**
 * Execução no Flow30 (vínculo 1:1): área principal, responsável opcional, mais áreas, mais pessoas, prioridade e
 * prazo. A lista de pessoas vem do Disk30 (só id e nome) e o responsável precisa ser da área escolhida.
 */
export function FormularioFlow({ cliente, areas, valor, aoMudar, idBase, semArea }: FormularioFlowProps) {
  const [pessoas, setPessoas] = useState<PessoaEncaminhamento[]>([]);

  useEffect(() => {
    let vivo = true;
    void cliente.pessoas(valor.areaId || null).then((r) => {
      if (vivo && r.ok) setPessoas(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, valor.areaId]);

  const set = (parcial: Partial<EstadoFlow>) => aoMudar({ ...valor, ...parcial });
  const responsaveis = pessoas.filter((p) => p.pode_responsavel);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Campo id={`${idBase}-area`} rotulo="Área principal">
          <Seletor
            id={`${idBase}-area`}
            value={valor.areaId}
            aoMudar={(escolha) =>
              set({
                areaId: escolha,
                responsavelId: "",
                areasApoio: valor.areasApoio.filter((a) => a !== escolha),
              })
            }
          >
            <option value="">{semArea}</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.nome}
              </option>
            ))}
          </Seletor>
        </Campo>
        {valor.areaId && (
        <Campo id={`${idBase}-resp`} rotulo="Pessoa responsável (opcional)">
          <Seletor
            id={`${idBase}-resp`}
            value={valor.responsavelId}
            aoMudar={(escolha) => set({ responsavelId: escolha })}
          >
            <option value="">Ainda sem responsável</option>
            {responsaveis.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nome}
              </option>
            ))}
          </Seletor>
        </Campo>
        )}
      </div>
      {valor.areaId && (
      <>
      <div className="space-y-1.5">
        <span className="etiqueta text-texto-fraco">Mais áreas envolvidas</span>
        <EscolhaAreas
          areas={areas.filter((a) => a.id !== valor.areaId)}
          marcadas={valor.areasApoio}
          aoMudar={(ids) => set({ areasApoio: ids })}
          rotulo="Mais áreas envolvidas"
        />
      </div>
      <div className="space-y-1.5">
        <span className="etiqueta text-texto-fraco">Mais pessoas envolvidas</span>
        <EscolhaPessoas
          id={`${idBase}-pessoas`}
          pessoas={pessoas}
          escolhidas={valor.envolvidos}
          aoMudar={(ids) => set({ envolvidos: ids })}
          rotulo="Mais pessoas envolvidas"
        />
      </div>
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto]">
        <div className="space-y-1.5">
          <span className="etiqueta text-texto-fraco">Prioridade</span>
          <EscolhaPrioridade idBase={`${idBase}-prio`} valor={valor.prioridade} aoMudar={(p) => set({ prioridade: p })} />
        </div>
        <div className="sm:w-44">
          <Campo id={`${idBase}-prazo`} rotulo="Prazo (opcional)">
            <Input id={`${idBase}-prazo`} type="date" value={valor.prazo} onChange={(e) => set({ prazo: e.target.value })} />
          </Campo>
        </div>
      </div>
      </>
      )}
    </div>
  );
}

/** O que a API recebe do formulário (ids vazios saem como nulos). */
export function flowParaApi(f: EstadoFlow) {
  return {
    area_id: f.areaId,
    responsavel_id: f.responsavelId || null,
    areas_apoio_ids: f.areasApoio,
    envolvidos_ids: f.envolvidos,
    prioridade: f.prioridade,
    prazo_conclusao: f.prazo || null,
  };
}
