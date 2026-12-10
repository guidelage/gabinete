import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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
  // Co-chefia: todo `chefia` (N1) fica diretamente abaixo do Deputado, lado a lado, qualquer que seja o `gestor_id` (o mandato
  // pode ter dois Chefes de Gabinete, cada um com a sua área). O ramo de cada um segue pelos `gestor_id` dos subordinados.
  const deputado = ordenados.find((n) => n.papel === "deputado");
  if (deputado) {
    for (const n of ordenados) {
      if (n.papel !== "chefia" || n.nivel !== "N1" || n.id === deputado.id) continue;
      let acima: string | undefined = deputado.id;
      let laco = false;
      for (let i = 0; acima !== undefined && i <= nos.length; i += 1) {
        if (acima === n.id) {
          laco = true;
          break;
        }
        acima = pai.get(acima);
      }
      if (!laco) pai.set(n.id, deputado.id);
    }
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

export interface OrganogramaProps {
  cliente: ClienteEquipe;
  /** Abre o perfil da pessoa (gaveta com o heatmap e o botão de mensagem). */
  aoAbrirPessoa: (id: string) => void;
}

/**
 * Organograma da equipe (aba da Equipe): a árvore de cima para baixo (Deputado no topo, Chefias lado a lado, depois as
 * Coordenações por área e a Assessoria/Estágio), montada de `gestor_id`. React e CSS (conectores em bordas de pseudo-elementos,
 * sem `<style>` e sem biblioteca). Irmãos ficam na mesma linha; se a árvore passa da largura, o palco rola na horizontal.
 * Filtra por área (mantendo a cadeia de gestores para a árvore não quebrar) e muda a densidade. Cada cartão é um botão que
 * abre o perfil.
 */
export function Organograma({ cliente, aoAbrirPessoa }: OrganogramaProps) {
  const [nos, setNos] = useState<NoOrganograma[] | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [densidade, setDensidade] = useState<Densidade>("compacto");
  const [area, setArea] = useState("");
  const palco = useRef<HTMLDivElement>(null);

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

  // Árvore mais larga que a tela: começa centrada no topo (o Deputado), e a pessoa rola para os lados.
  useEffect(() => {
    const el = palco.current;
    if (el && nos !== null) el.scrollLeft = Math.max(0, (el.scrollWidth - el.clientWidth) / 2);
  }, [nos, densidade, area]);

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
        <div
          ref={palco}
          role="region"
          aria-label="Organograma do gabinete: role para os lados para ver todos os ramos"
          tabIndex={0}
          data-organograma="palco"
          className="overflow-x-auto overscroll-x-contain rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao scroll-smooth motion-reduce:scroll-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foco"
        >
          {raizes.length === 0 && soltas.length === 0 ? (
            <p className="m-0 text-sm text-texto-fraco">Ninguém nesta visão.</p>
          ) : (
            <>
              <div className="mx-auto w-max">
                <ul aria-label="Hierarquia da equipe" data-organograma="arvore" className="m-0 flex list-none justify-center gap-10 p-0">
                  {raizes.map((id) => (
                    <No
                      key={id}
                      id={id}
                      posicao="raiz"
                      densidade={densidade}
                      porId={porId}
                      filhos={arvore.filhos}
                      visiveis={visiveis}
                      pertence={area === "" ? null : pertence}
                      aoAbrirPessoa={aoAbrirPessoa}
                    />
                  ))}
                </ul>
              </div>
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

type Posicao = "raiz" | "unico" | "primeiro" | "meio" | "ultimo";

/**
 * Conectores ortogonais de um filho: um traço horizontal que une os irmãos (meio a meio) e a descida até o cartão. O primeiro
 * só tem a metade da direita, o último só a da esquerda, o do meio as duas, e o filho único só a descida. A "perna" que sai do
 * pai é o `before` da lista de filhos. Tudo é borda de pseudo-elemento: nenhuma regra injetada e nenhum SVG.
 */
const LIGACAO: Record<Posicao, string> = {
  raiz: "",
  unico: "pt-6 before:absolute before:top-0 before:left-1/2 before:h-6 before:border-l before:border-borda-campo before:content-['']",
  primeiro:
    "pt-6 after:absolute after:top-0 after:left-1/2 after:h-6 after:w-1/2 after:rounded-tl-lg after:border-t after:border-l after:border-borda-campo after:content-['']",
  meio: "pt-6 before:absolute before:top-0 before:right-1/2 before:h-6 before:w-1/2 before:border-t before:border-borda-campo before:content-[''] after:absolute after:top-0 after:left-1/2 after:h-6 after:w-1/2 after:border-t after:border-l after:border-borda-campo after:content-['']",
  ultimo:
    "pt-6 before:absolute before:top-0 before:right-[calc(50%-1px)] before:h-6 before:w-1/2 before:rounded-tr-lg before:border-t before:border-r before:border-borda-campo before:content-['']",
};

const posicaoDoFilho = (i: number, total: number): Posicao => (total === 1 ? "unico" : i === 0 ? "primeiro" : i === total - 1 ? "ultimo" : "meio");

interface NoProps {
  id: string;
  posicao: Posicao;
  densidade: Densidade;
  porId: Map<string, NoOrganograma>;
  filhos: Map<string, string[]>;
  visiveis: Set<string> | null;
  pertence: ((id: string) => boolean) | null;
  aoAbrirPessoa: (id: string) => void;
}

function No({ id, posicao, densidade, porId, filhos, visiveis, pertence, aoAbrirPessoa }: NoProps) {
  const no = porId.get(id);
  if (!no) return null;
  const abaixo = (filhos.get(id) ?? []).filter((f) => visiveis === null || visiveis.has(f));
  // Co-chefia: sob o Deputado, duas ou mais chefias de gabinete (N1) ficam lado a lado, cada uma com o seu ramo.
  const coChefia = no.papel === "deputado" && abaixo.filter((f) => porId.get(f)?.papel === "chefia").length >= 2;
  return (
    <li data-no={id} data-nivel={no.nivel} className={cn("relative flex flex-col items-center px-3", LIGACAO[posicao])}>
      <CartaoDoNo no={no} densidade={densidade} destaque={pertence === null ? true : pertence(id)} aoAbrirPessoa={aoAbrirPessoa} />
      {abaixo.length > 0 && (
        <ul
          aria-label={coChefia ? "Chefias de gabinete" : `Equipe de ${no.nome}`}
          data-organograma={coChefia ? "co-chefia" : "equipe"}
          className="relative m-0 flex list-none justify-center p-0 pt-6 before:absolute before:top-0 before:left-1/2 before:h-6 before:border-l before:border-borda-campo before:content-['']"
        >
          {abaixo.map((f, i) => (
            <No
              key={f}
              id={f}
              posicao={posicaoDoFilho(i, abaixo.length)}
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
  const nomesDasAreas = no.areas.map((a) => a.nome).join(" · ");
  return (
    <button
      type="button"
      data-cartao-no={no.id}
      aria-label={`Abrir o perfil de ${no.nome}, ${cargo}${nomesDasAreas ? `, ${nomesDasAreas}` : ""}, ${NOME_DO_NIVEL[no.nivel]}, ${no.online ? "online agora" : "fora do sistema"}`}
      onClick={() => aoAbrirPessoa(no.id)}
      className={cn(
        "flex shrink-0 cursor-pointer items-center gap-3 overflow-hidden rounded-painel border bg-superficie px-3 text-left text-texto transicao",
        "active:scale-[0.99] motion-reduce:active:scale-100 [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:bg-selecao",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foco",
        detalhado ? "h-24 w-72 border-borda-cartao" : "h-[4.5rem] w-64 border-borda-cartao",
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
        {nomesDasAreas && <span data-areas-do-no className="block truncate text-xs text-texto">{nomesDasAreas}</span>}
        {detalhado && no.handle && <span className="block truncate font-mono text-[0.6875rem] text-texto-fraco">@{no.handle}</span>}
        {detalhado && <span className="block truncate text-[0.6875rem] text-texto-fraco">{NOME_DO_NIVEL[no.nivel]}</span>}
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
