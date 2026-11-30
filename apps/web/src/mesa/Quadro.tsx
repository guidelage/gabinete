import { Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Select } from "../components/ui/campos";
import { Label } from "../components/ui/label";
import type { Area, Card, ClienteMesa, Falha, Membro, Status } from "./api";
import { STATUS } from "./api";
import { DetalheCard } from "./DetalheCard";
import { ItemCard } from "./ItemCard";
import { NovoCard } from "./NovoCard";
import { COLUNAS, mensagemDeErro } from "./regras";

const POR_PAGINA = 20;

interface EstadoStatus {
  itens: Card[];
  cursor: string | null;
  carregando: boolean;
  falha: Falha | null;
}

function vazio(): Record<Status, EstadoStatus> {
  const inicial = (): EstadoStatus => ({ itens: [], cursor: null, carregando: true, falha: null });
  return {
    backlog: inicial(),
    a_fazer: inicial(),
    em_andamento: inicial(),
    aguardando_terceiro: inicial(),
    em_revisao: inicial(),
    concluido: inicial(),
    cancelado: inicial(),
  };
}

interface QuadroProps {
  cliente: ClienteMesa;
  usuarioId: string;
}

/** Visão "Por área": seletor de área, 6 colunas com contagem e "Carregar mais" por coluna (cursor da API). */
export function Quadro({ cliente, usuarioId }: QuadroProps) {
  const [areas, setAreas] = useState<Area[] | null>(null);
  const [falhaAreas, setFalhaAreas] = useState<Falha | null>(null);
  const [areaId, setAreaId] = useState<string>("");
  const [membros, setMembros] = useState<Membro[]>([]);
  const [porStatus, setPorStatus] = useState<Record<Status, EstadoStatus>>(vazio);
  const [aberto, setAberto] = useState<string | null>(null);
  const [criando, setCriando] = useState(false);

  useEffect(() => {
    void cliente.areas().then((r) => {
      if (!r.ok) {
        setFalhaAreas(r);
        return;
      }
      setAreas(r.dados);
      // Abre na área da pessoa; sem área (ex.: deputado), na primeira que ela vê.
      const primeira = r.dados.find((a) => a.ve_cards && a.membro) ?? r.dados.find((a) => a.ve_cards);
      if (primeira) setAreaId(primeira.id);
    });
  }, [cliente]);

  const visiveis = (areas ?? []).filter((a) => a.ve_cards);
  const area = visiveis.find((a) => a.id === areaId);

  const carregarStatus = useCallback(
    async (status: Status, cursor: string | null) => {
      if (!areaId) return;
      setPorStatus((atual) => ({ ...atual, [status]: { ...atual[status], carregando: true, falha: null } }));
      const r = await cliente.cards({ areaId, status, limite: POR_PAGINA, cursor });
      setPorStatus((atual) => {
        const antes = atual[status];
        if (!r.ok) return { ...atual, [status]: { ...antes, carregando: false, falha: r } };
        return {
          ...atual,
          [status]: {
            itens: cursor ? [...antes.itens, ...r.dados.itens] : r.dados.itens,
            cursor: r.dados.proximo_cursor,
            carregando: false,
            falha: null,
          },
        };
      });
    },
    [cliente, areaId],
  );

  const recarregar = useCallback(() => {
    for (const s of STATUS) void carregarStatus(s, null);
  }, [carregarStatus]);

  useEffect(() => {
    if (!areaId) return;
    setPorStatus(vazio());
    recarregar();
    let vivo = true;
    void cliente.membros(areaId).then((r) => {
      if (vivo) setMembros(r.ok ? r.dados : []);
    });
    return () => {
      vivo = false;
    };
  }, [areaId, cliente, recarregar]);

  const nomeDe = (id: string | null) =>
    id === null ? undefined : id === usuarioId ? "Você" : membros.find((m) => m.id === id)?.nome;

  if (falhaAreas) return <Alert variante="perigo">{mensagemDeErro(falhaAreas)}</Alert>;
  if (areas === null) {
    return (
      <p aria-busy="true" className="m-0 text-texto-fraco">
        Carregando…
      </p>
    );
  }
  if (visiveis.length === 0) {
    return (
      <Alert>
        Você não faz parte de nenhuma área da Mesa. Os cards em que você for responsável aparecem em Minha fila.
      </Alert>
    );
  }

  return (
    <section aria-labelledby="t-quadro">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="etiqueta m-0 text-texto-fraco">Mesa</p>
          <h1 id="t-quadro" className="m-0 text-2xl font-bold">
            {area?.nome ?? "Por área"}
          </h1>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-60">
            <Label htmlFor="area">Área</Label>
            <Select id="area" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
              {visiveis.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.nome}
                </option>
              ))}
            </Select>
          </div>
          {area?.pode_escrever && (
            <Button variante="primaria" onClick={() => setCriando(true)}>
              <Plus aria-hidden="true" focusable="false" size={16} />
              Novo card
            </Button>
          )}
        </div>
      </div>

      <div className="grid auto-cols-[minmax(15rem,1fr)] grid-flow-col gap-3 overflow-x-auto pb-2">
        {COLUNAS.map((col) => {
          const estados = col.status.map((s) => porStatus[s]);
          const itens = estados
            .flatMap((e) => e.itens)
            .sort((a, b) => (a.criado_em === b.criado_em ? (a.id < b.id ? 1 : -1) : a.criado_em < b.criado_em ? 1 : -1));
          const haMais = estados.some((e) => e.cursor !== null);
          const carregando = estados.some((e) => e.carregando);
          const falha = estados.find((e) => e.falha)?.falha;
          const idTitulo = `col-${col.id}`;
          return (
            <section
              key={col.id}
              aria-labelledby={idTitulo}
              aria-busy={carregando}
              className="relative flex min-h-40 flex-col rounded-painel border border-borda bg-fundo p-2"
            >
              <h2 id={idTitulo} className="m-0 mb-2 flex items-center justify-between px-1 text-sm font-semibold">
                {col.titulo}
                <span className="etiqueta tabular-nums text-texto-fraco">
                  {itens.length}
                  {haMais ? "+" : ""}
                  <span className="sr-only"> {itens.length === 1 ? "card" : "cards"}{haMais ? " carregados, há mais" : ""}</span>
                </span>
              </h2>
              {falha && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {itens.map((c) => (
                  <li key={c.id}>
                    <ItemCard
                      card={c}
                      nomeResponsavel={nomeDe(c.responsavel_id)}
                      mostrarStatus={col.status.length > 1}
                      aoAbrir={(card) => setAberto(card.id)}
                    />
                  </li>
                ))}
              </ul>
              {!carregando && itens.length === 0 && !falha && (
                <p className="m-0 px-1 text-sm text-texto-fraco">Nenhum card.</p>
              )}
              {haMais && (
                <Button
                  variante="fantasma"
                  tamanho="compacto"
                  className="mt-2"
                  disabled={carregando}
                  onClick={() => {
                    for (const s of col.status) {
                      const cursor = porStatus[s].cursor;
                      if (cursor) void carregarStatus(s, cursor);
                    }
                  }}
                >
                  Carregar mais
                </Button>
              )}
            </section>
          );
        })}
      </div>

      {aberto !== null && (
        <DetalheCard
          cliente={cliente}
          cardId={aberto}
          areas={areas}
          usuarioId={usuarioId}
          aoFechar={() => setAberto(null)}
          aoMudar={recarregar}
        />
      )}
      {criando && area && (
        <NovoCard
          cliente={cliente}
          area={area}
          membros={membros}
          aoFechar={() => setCriando(false)}
          aoCriar={(card) => {
            setCriando(false);
            recarregar();
            setAberto(card.id);
          }}
        />
      )}
    </section>
  );
}
