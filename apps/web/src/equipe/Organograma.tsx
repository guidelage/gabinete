import { useCallback, useEffect, useMemo, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { Select } from "../components/ui/campos";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { SegmentedControl, type OpcaoSegmento } from "../components/ui/segmented-control";
import { cn } from "../lib/cn";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { NOME_PAPEL } from "../rotulos";
import { NIVEIS_DE_CARGO, type ClienteEquipe, type NivelDeCargo, type NoOrganograma } from "./api";
import { PontoDePresenca } from "./PessoasAtividade";

type Densidade = "compacto" | "detalhado";
const DENSIDADES: readonly OpcaoSegmento<Densidade>[] = [
  { valor: "compacto", rotulo: "Compacto" },
  { valor: "detalhado", rotulo: "Detalhado" },
];

/** O texto curto do nível: o cartão mostra "N2" e o leitor de tela lê o nome. */
export const NOME_DO_NIVEL: Record<NivelDeCargo, string> = {
  N1: "Deputado e chefia",
  N2: "Coordenação de área",
  N3: "Assessoria parlamentar",
  N4: "Apoio e estágio",
  ESP_AUDITORIA: "Auditoria",
  ESP_ADMIN: "Administração de identidade",
};
const SIGLA_DO_NIVEL: Record<NivelDeCargo, string> = { N1: "N1", N2: "N2", N3: "N3", N4: "N4", ESP_AUDITORIA: "Aud.", ESP_ADMIN: "Adm." };
const POSICAO = (n: NivelDeCargo): number => NIVEIS_DE_CARGO.indexOf(n);

const ROTULO_PAPEL_FUNCIONAL: Record<string, string> = {
  coordenador: "Coordenação",
  assessor: "Assessoria",
  estagiario: "Estágio",
};
/** O rótulo do cartão quando a pessoa não tem cargo funcional escrito: o papel dela. */
const rotuloDoPapel = (papel: string): string => NOME_PAPEL[papel] ?? ROTULO_PAPEL_FUNCIONAL[papel] ?? papel;

/** O número da versão da foto, tirado de `/pessoas/<id>/avatar?v=N` (o Avatar monta a URL sozinho). */
export function versaoDoAvatar(url: string | null | undefined): number | null {
  const m = url ? /[?&]v=(\d+)/.exec(url) : null;
  const n = m?.[1] ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

export interface ArvoreDoOrganograma {
  /** Raízes da árvore, já ordenadas. */
  raizes: string[];
  filhos: Map<string, string[]>;
  pai: Map<string, string>;
  /** Pessoas sem gestor e sem ninguém abaixo (fora da árvore). */
  soltas: string[];
}

/**
 * Monta a floresta a partir de `gestor_id`, sem confiar nele: gestor que não existe na lista, gestor igual à própria pessoa
 * e qualquer ciclo (A -> B -> A) viram "sem gestor" (o banco também recusa ciclo; isto é só cinto e suspensório). Os
 * vínculos entram um a um e só valem se não fecharem laço.
 */
export function montarArvore(nos: readonly NoOrganograma[]): ArvoreDoOrganograma {
  const porId = new Map(nos.map((n) => [n.id, n]));
  // Por nível; no mesmo nível o deputado vem primeiro, depois a ordem alfabética.
  const ordem = (a: NoOrganograma, b: NoOrganograma) =>
    POSICAO(a.nivel) - POSICAO(b.nivel) ||
    Number(b.papel === "deputado") - Number(a.papel === "deputado") ||
    a.nome.localeCompare(b.nome, "pt-BR");
  const ordenados = [...nos].sort(ordem);
  const pai = new Map<string, string>();
  for (const n of ordenados) {
    const g = n.gestor_id;
    if (!g || g === n.id || !porId.has(g)) continue;
    // Sobe a partir do gestor; se chegar na própria pessoa, o vínculo fecharia um laço.
    let atual: string | undefined = g;
    let laco = false;
    for (let i = 0; atual !== undefined && i <= nos.length; i += 1) {
      if (atual === n.id) {
        laco = true;
        break;
      }
      atual = pai.get(atual);
    }
    if (!laco) pai.set(n.id, g);
  }
  const filhos = new Map<string, string[]>();
  for (const n of ordenados) {
    const g = pai.get(n.id);
    if (g) filhos.set(g, [...(filhos.get(g) ?? []), n.id]);
  }
  const raizes: string[] = [];
  const soltas: string[] = [];
  for (const n of ordenados) {
    if (pai.has(n.id)) continue;
    if (n.nivel === "N1" || (filhos.get(n.id)?.length ?? 0) > 0) raizes.push(n.id);
    else soltas.push(n.id);
  }
  return { raizes, filhos, pai, soltas };
}

// Os cartões têm altura fixa por densidade: assim o cotovelo do conector (SVG) cai sempre no meio do cartão.
const ALTURA = {
  compacto: { cartao: "h-14", cotovelo: "h-[2.25rem]", caixa: "0 0 24 36", caminho: "M1 0 V30 Q1 36 7 36 H24" },
  detalhado: { cartao: "h-24", cotovelo: "h-[3.5rem]", caixa: "0 0 24 56", caminho: "M1 0 V50 Q1 56 7 56 H24" },
} as const;

export interface OrganogramaProps {
  cliente: ClienteEquipe;
  /** Abre o perfil da pessoa (gaveta com o heatmap e o botão de mensagem). */
  aoAbrirPessoa: (id: string) => void;
}

/**
 * Organograma da equipe (aba da Equipe): a árvore Deputado, Chefia, Coordenações por área e Assessoria/Estágio, montada de
 * `gestor_id`. React, CSS e conectores SVG; nenhuma biblioteca. Filtra por área (mantendo a cadeia de gestores para a árvore
 * não quebrar) e muda a densidade. Cada cartão é um botão que abre o perfil.
 */
export function Organograma({ cliente, aoAbrirPessoa }: OrganogramaProps) {
  const [nos, setNos] = useState<NoOrganograma[] | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [densidade, setDensidade] = useState<Densidade>("compacto");
  const [area, setArea] = useState("");

  const carregar = useCallback(async () => {
    const r = await cliente.organograma();
    if (r.ok) {
      setNos(r.dados.nos);
      setFalha(null);
    } else setFalha(r);
  }, [cliente]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const porId = useMemo(() => new Map((nos ?? []).map((n) => [n.id, n])), [nos]);
  const arvore = useMemo(() => montarArvore(nos ?? []), [nos]);
  const areas = useMemo(() => {
    const vistas = new Map<string, string>();
    for (const n of nos ?? []) for (const a of n.areas) vistas.set(a.codigo, a.nome);
    return [...vistas.entries()].sort((x, y) => x[1].localeCompare(y[1], "pt-BR"));
  }, [nos]);

  // Com uma área escolhida, entram as pessoas dela e a cadeia de gestores acima (o resto da árvore some).
  const visiveis = useMemo<Set<string> | null>(() => {
    if (area === "") return null;
    const conjunto = new Set<string>();
    for (const n of nos ?? []) {
      if (!n.areas.some((a) => a.codigo === area)) continue;
      let atual: string | undefined = n.id;
      while (atual !== undefined && !conjunto.has(atual)) {
        conjunto.add(atual);
        atual = arvore.pai.get(atual);
      }
    }
    return conjunto;
  }, [area, nos, arvore]);
  const pertence = (id: string): boolean => {
    const n = porId.get(id);
    return n !== undefined && n.areas.some((a) => a.codigo === area);
  };

  const online = (nos ?? []).filter((n) => n.online).length;
  const raizes = arvore.raizes.filter((id) => visiveis === null || visiveis.has(id));
  const soltas = arvore.soltas.filter((id) => visiveis === null || visiveis.has(id));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m-0 font-display text-base font-bold tracking-tight text-texto">Organograma do gabinete</h2>
          <p className="m-0 mt-0.5 text-sm text-texto-fraco tabular-nums">
            {nos === null ? "Carregando…" : `${nos.length} ${nos.length === 1 ? "pessoa" : "pessoas"} na equipe ativa · ${online} online agora`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="organograma-area">
            Filtrar por área
          </label>
          <Select id="organograma-area" value={area} onChange={(e) => setArea(e.target.value)} className="h-9 w-auto rounded-pilula text-sm">
            <option value="">Todas as áreas</option>
            {areas.map(([codigo, nome]) => (
              <option key={codigo} value={codigo}>
                {nome}
              </option>
            ))}
          </Select>
          <SegmentedControl rotulo="Densidade do organograma" opcoes={DENSIDADES} valor={densidade} aoMudar={setDensidade} />
        </div>
      </div>

      {falha !== null && (
        <Alert
          variante="perigo"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={() => void carregar()}>
              Tentar de novo
            </Button>
          }
        >
          {mensagemDeErro(falha)}
        </Alert>
      )}
      {nos === null && falha === null && (
        <Carregando>
          <Esqueleto className="mb-2 h-14 w-80 max-w-full" />
          <Esqueleto className="mb-2 ml-8 h-14 w-80 max-w-full" />
          <Esqueleto className="ml-16 h-14 w-80 max-w-full" />
        </Carregando>
      )}

      {nos !== null && (
        <div className="overflow-x-auto rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
          {raizes.length === 0 && soltas.length === 0 ? (
            <p className="m-0 text-sm text-texto-fraco">Ninguém nesta visão.</p>
          ) : (
            <>
              <ul aria-label="Hierarquia da equipe" data-organograma="arvore" className="m-0 list-none space-y-2 p-0">
                {raizes.map((id) => (
                  <No
                    key={id}
                    id={id}
                    nivelDaArvore={0}
                    ultimo
                    densidade={densidade}
                    porId={porId}
                    filhos={arvore.filhos}
                    visiveis={visiveis}
                    pertence={area === "" ? null : pertence}
                    aoAbrirPessoa={aoAbrirPessoa}
                  />
                ))}
              </ul>
              {soltas.length > 0 && (
                <section aria-label="Sem gestor definido" className="mt-5 border-t border-borda pt-4">
                  <h3 className="etiqueta m-0 mb-2 text-texto-fraco">Sem gestor definido</h3>
                  <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2 xl:grid-cols-3">
                    {soltas.map((id) => {
                      const n = porId.get(id);
                      return n ? (
                        <li key={id}>
                          <CartaoDoNo no={n} densidade={densidade} destaque={area === "" ? true : pertence(id)} aoAbrirPessoa={aoAbrirPessoa} />
                        </li>
                      ) : null;
                    })}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

interface NoProps {
  id: string;
  nivelDaArvore: number;
  ultimo: boolean;
  densidade: Densidade;
  porId: Map<string, NoOrganograma>;
  filhos: Map<string, string[]>;
  visiveis: Set<string> | null;
  pertence: ((id: string) => boolean) | null;
  aoAbrirPessoa: (id: string) => void;
}

function No({ id, nivelDaArvore, ultimo, densidade, porId, filhos, visiveis, pertence, aoAbrirPessoa }: NoProps) {
  const no = porId.get(id);
  if (!no) return null;
  const abaixo = (filhos.get(id) ?? []).filter((f) => visiveis === null || visiveis.has(f));
  const g = ALTURA[densidade];
  const filho = nivelDaArvore > 0;
  return (
    <li data-no={id} data-nivel={no.nivel} className={cn("relative", filho && "pt-2 pl-6")}>
      {filho && (
        <>
          {/* O tronco continua até o irmão de baixo (e passa pela subárvore deste nó). */}
          {!ultimo && <span aria-hidden="true" className="absolute top-0 left-0 h-full w-px bg-borda-campo" />}
          <svg aria-hidden="true" focusable="false" viewBox={g.caixa} preserveAspectRatio="none" className={cn("absolute top-0 left-0 w-6", g.cotovelo)}>
            <path d={g.caminho} className="fill-none stroke-borda-campo" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          </svg>
        </>
      )}
      <div className="max-w-md">
        <CartaoDoNo no={no} densidade={densidade} destaque={pertence === null ? true : pertence(id)} aoAbrirPessoa={aoAbrirPessoa} />
      </div>
      {abaixo.length > 0 && (
        <ul aria-label={`Equipe de ${no.nome}`} className="m-0 list-none p-0 pl-6">
          {abaixo.map((f, i) => (
            <No
              key={f}
              id={f}
              nivelDaArvore={nivelDaArvore + 1}
              ultimo={i === abaixo.length - 1}
              densidade={densidade}
              porId={porId}
              filhos={filhos}
              visiveis={visiveis}
              pertence={pertence}
              aoAbrirPessoa={aoAbrirPessoa}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function CartaoDoNo({
  no,
  densidade,
  destaque,
  aoAbrirPessoa,
}: {
  no: NoOrganograma;
  densidade: Densidade;
  /** false: a pessoa só aparece porque é gestora de quem está no filtro (borda tracejada, sem perder contraste do texto). */
  destaque: boolean;
  aoAbrirPessoa: (id: string) => void;
}) {
  const cargo = no.titulo_cargo?.trim() || rotuloDoPapel(no.papel);
  const detalhado = densidade === "detalhado";
  return (
    <button
      type="button"
      data-cartao-no={no.id}
      aria-label={`Abrir o perfil de ${no.nome}, ${cargo}, ${NOME_DO_NIVEL[no.nivel]}, ${no.online ? "online agora" : "fora do sistema"}`}
      onClick={() => aoAbrirPessoa(no.id)}
      className={cn(
        "flex w-full cursor-pointer items-center gap-3 overflow-hidden rounded-painel border bg-superficie px-3 text-left text-texto transicao",
        "active:scale-[0.99] motion-reduce:active:scale-100 [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:bg-selecao",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foco",
        detalhado ? "h-24 border-borda-cartao" : "h-14 border-borda-cartao",
        no.nivel === "N1" && "border-borda-campo",
        !destaque && "border-dashed",
      )}
    >
      <Avatar nome={no.nome} usuarioId={no.id} versao={versaoDoAvatar(no.avatar_url)} tamanho="medio" decorativo />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <PontoDePresenca online={no.online} />
          <span className="truncate text-sm font-semibold">{no.nome}</span>
        </span>
        <span className="block truncate text-xs text-texto-fraco">{cargo}</span>
        {detalhado && (
          <>
            {no.handle && <span className="block truncate font-mono text-[0.6875rem] text-texto-fraco">@{no.handle}</span>}
            {no.areas.length > 0 && (
              <span className="mt-0.5 flex flex-wrap gap-1 overflow-hidden">
                {no.areas.slice(0, 3).map((a) => (
                  <span key={a.codigo} className="rounded-pilula border border-borda-cartao bg-trilho px-1.5 text-[0.625rem] text-texto">
                    {a.nome}
                  </span>
                ))}
              </span>
            )}
          </>
        )}
      </span>
      <span
        title={NOME_DO_NIVEL[no.nivel]}
        className="shrink-0 rounded-pilula border border-borda-campo bg-trilho px-2 py-0.5 font-mono text-[0.6875rem] font-semibold tabular-nums text-texto"
      >
        {SIGLA_DO_NIVEL[no.nivel]}
      </span>
    </button>
  );
}
