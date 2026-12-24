import { ArrowLeft, Building2, Layers, MapPin, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { MUNICIPIOS_RJ, nomeMunicipioRj } from "../atende/municipios-rj";
import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { SegmentedControl } from "../components/ui/segmented-control";
import { cn } from "../lib/cn";
import { casarBairro, normalizarBairro, particionarBairros } from "./bairros-rio";
import { CAMADAS, colorir, NEUTRO, type Camada, type EntradaCamada } from "./camadas-mapa";
import type { LinhaPainel, NivelPainel, PainelEleitoral } from "./eleitoral-api";
import { numero, percentual } from "./graficos-eleitorais";
import { coordenadaDoRj } from "./projecao";
import { MapaBairrosRio, marcadoresNaCapital } from "./MapaBairrosRio";
import { LocaisForaDoRecorte, LocaisSemDetalhe, TabelaLocais } from "./LocaisVotacao";
import { MapaEstadoEleitoral, marcadoresNoEstado } from "./MapaEstadoEleitoral";
import { ListaRanking, type ItemRanking } from "./RankingTerritorial";

export const RIO = "3304557";
const PAGINA_LOCAIS = 12;
const MAX_MARCADORES = 60;
const CARTAO = "rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao";

/** O que os seletores mostram: as opções da última resposta e o que a pessoa escolheu. */
export interface Seletores {
  anos_disponiveis: number[];
  candidatos: string[];
  ano?: number | undefined;
  ano_comparacao?: number | null | undefined;
  candidato?: string | undefined;
}

export interface PainelTerritorialProps {
  /** Só o painel dos filtros atuais: `null` enquanto carrega, para nenhum número do filtro anterior ficar na tela. */
  painel: PainelEleitoral | null;
  /** Opções e escolhas dos seletores, que continuam na tela enquanto o painel carrega. */
  seletores: Seletores | null;
  carregando: boolean;
  nivel: NivelPainel;
  /** Código IBGE do município em foco; vazio = todo o estado (só no nível Local). */
  cidade: string;
  aoNavegar: (nivel: NivelPainel, cidade: string) => void;
  aoMudarAno: (ano: number) => void;
  aoMudarComparacao: (ano: number | null) => void;
  aoMudarCandidato: (nome: string) => void;
  /** Abre o diálogo de importação (estado vazio dos Locais). */
  aoImportar: () => void;
}

const ordinal = (n: number | null | undefined) => (n == null ? null : `${n}º lugar`);

function Resumo({ rotulo, valor, filete }: { rotulo: string; valor: string; filete: string }) {
  return (
    <div className={cn("rounded-campo border border-borda-cartao border-t-[3px] bg-superficie px-2.5 py-2", filete)}>
      <span className="etiqueta block text-texto-fraco">{rotulo}</span>
      <span className="block font-display text-lg leading-tight font-extrabold text-texto tabular-nums">{valor}</span>
    </div>
  );
}

/**
 * Painel territorial do Eleitoral (TSE): à esquerda candidato, eleição, comparação, o alternador Município | Bairro | Local, a
 * busca e o ranking COMPLETO; à direita o mapa interativo (Estado, bairros da Capital ou locais de votação) com camadas.
 * Os dados vêm todos do `painel` (nada é calculado fora do que o servidor devolve); o que a malha não tem polígono para
 * mostrar fica no ranking e na conferência, para a soma bater com o total.
 */
export function PainelTerritorial({ painel, seletores, carregando, nivel, cidade, aoNavegar, aoMudarAno, aoMudarComparacao, aoMudarCandidato, aoImportar }: PainelTerritorialProps) {
  const [camada, setCamada] = useState<Camada>("votos");
  const [busca, setBusca] = useState("");
  const [selecionado, setSelecionado] = useState<string | null>(null);
  const [localAtivo, setLocalAtivo] = useState<string | null>(null);
  const [pagina, setPagina] = useState(1);

  useEffect(() => {
    setSelecionado(null);
    setLocalAtivo(null);
    setBusca("");
    setPagina(1);
  }, [nivel, cidade]);

  const linhas: readonly LinhaPainel[] = useMemo(() => painel?.linhas ?? [], [painel]);
  const comparando = painel?.ano_comparacao != null;
  const rec = painel?.reconciliacao;
  const nomeCidade = nomeMunicipioRj(cidade) ?? "";
  const capital = cidade === RIO;
  const anos = seletores?.anos_disponiveis ?? [];
  const pronto = painel !== null && !painel.vazio;

  const presenca = useMemo(() => new Map((painel?.cruzamento?.linhas ?? []).map((l) => [l.chave, { leads: l.leads, demandas: l.demandas, classe: l.classe }])), [painel]);
  const temPresenca = nivel === "municipio" && presenca.size > 0;
  const disponivel = (c: Camada) => (c === "votos" ? true : c === "delta" ? comparando && nivel !== "local" : temPresenca);
  const camadaEfetiva: Camada = disponivel(camada) ? camada : "votos";

  const particao = useMemo(() => (nivel === "bairro" ? particionarBairros(linhas) : null), [nivel, linhas]);

  // Entradas de cor por área (município ou bairro).
  const entradas = useMemo<EntradaCamada[]>(() => {
    if (nivel === "municipio") {
      const porId = new Map<string, EntradaCamada>();
      for (const [id, p] of presenca) porId.set(id, { id, votos: 0, delta: null, leads: p.leads, demandas: p.demandas, classe: p.classe });
      for (const l of linhas) {
        const p = presenca.get(l.chave);
        porId.set(l.chave, { id: l.chave, votos: l.votos, delta: l.delta_votos, leads: p?.leads ?? 0, demandas: p?.demandas ?? 0, classe: p?.classe ?? null });
      }
      return [...porId.values()];
    }
    if (particao) return [...particao.noMapa.values()].map((b) => ({ id: b.geo.codigo, votos: b.votos, delta: b.delta_votos, leads: 0, demandas: 0, classe: null }));
    return [];
  }, [nivel, linhas, presenca, particao]);
  const cores = useMemo(() => (nivel === "local" ? NEUTRO : colorir(camadaEfetiva, entradas)), [nivel, camadaEfetiva, entradas]);

  // Ranking (município e bairro) e locais.
  const itensRanking = useMemo<ItemRanking[]>(
    () =>
      linhas.map((l, i) => {
        if (nivel === "bairro") {
          const geo = casarBairro(l.nome);
          return { id: geo?.codigo ?? null, posicao: i + 1, linha: l, semPoligono: geo === null };
        }
        return { id: l.chave, posicao: i + 1, linha: l, semPoligono: false };
      }),
    [linhas, nivel],
  );
  const consulta = normalizarBairro(busca);
  const filtrados = useMemo(
    () => (consulta === "" ? itensRanking : itensRanking.filter((i) => normalizarBairro(`${i.linha.nome} ${i.linha.bairro ?? ""} ${i.linha.endereco ?? ""}`).includes(consulta))),
    [itensRanking, consulta],
  );
  const maximo = linhas.reduce((m, l) => Math.max(m, l.votos), 0);

  const locaisFiltrados = nivel === "local" ? filtrados : [];
  const totalPaginas = Math.max(1, Math.ceil(locaisFiltrados.length / PAGINA_LOCAIS));
  const paginaAtual = Math.min(pagina, totalPaginas);
  const locaisDaPagina = locaisFiltrados.slice((paginaAtual - 1) * PAGINA_LOCAIS, paginaAtual * PAGINA_LOCAIS);
  const ativo = nivel === "local" ? linhas.find((l) => l.chave === localAtivo) : undefined;

  // Locais: base sem escola (planilha) e recorte sem escola são vazios diferentes; escola sem coordenada = tabela ampla;
  // com coordenada = mapa.
  const locaisCadastrados = rec?.locais_com_voto ?? linhas.length;
  const locaisComCoordenada = rec?.locais_com_coordenada ?? linhas.filter((l) => coordenadaDoRj(l.latitude, l.longitude) !== null).length;
  const locaisNaBase = rec?.locais_na_base ?? locaisCadastrados;
  const casoLocal: "sem_locais" | "fora_do_recorte" | "sem_coordenadas" | "mapa" =
    nivel !== "local" || !pronto
      ? "mapa"
      : locaisNaBase === 0
        ? "sem_locais"
        : locaisCadastrados === 0
          ? "fora_do_recorte"
          : locaisComCoordenada === 0
            ? "sem_coordenadas"
            : "mapa";

  const marcadores = useMemo(() => {
    if (nivel !== "local") return [];
    const comCoordenada = linhas.flatMap((l) => {
      const c = coordenadaDoRj(l.latitude, l.longitude);
      return c ? [{ id: l.chave, lat: c[0], lon: c[1], rotulo: `${l.nome}: ${numero(l.votos)} votos`, linhas: [l.nome, `${numero(l.votos)} votos`, l.bairro ?? ""].filter(Boolean) }] : [];
    });
    const topo = comCoordenada.slice(0, MAX_MARCADORES);
    return capital ? marcadoresNaCapital(topo) : marcadoresNoEstado(topo);
  }, [nivel, linhas, capital]);

  function abrirLocal(id: string) {
    setLocalAtivo(id);
    const indice = locaisFiltrados.findIndex((i) => i.linha.chave === id);
    if (indice >= 0) setPagina(Math.floor(indice / PAGINA_LOCAIS) + 1);
  }

  const fonte = pronto ? `Fonte: TSE · eleição ${painel.ano}${painel.ano_comparacao ? ` (comparada com ${painel.ano_comparacao})` : ""} · ${painel.candidato ?? ""}` : "Fonte: TSE";
  const rodape =
    nivel === "local"
      ? `${fonte} · ${marcadores.length} de ${numero(linhas.length)} locais com coordenada no recorte`
      : camadaEfetiva === "delta"
        ? `${fonte} · variação de votos`
        : camadaEfetiva === "disk30"
          ? `Fonte: Disk30/Flow30 · demandas por município (só contagem) · ${fonte.replace("Fonte: ", "votos: ")}`
          : camadaEfetiva === "crm30"
            ? `Fonte: CRM30 · contatos por município (só contagem) · ${fonte.replace("Fonte: ", "votos: ")}`
            : camadaEfetiva === "cruzamento"
              ? `${fonte} × presença do gabinete (medianas do estado)`
              : fonte;

  const voltarEstado = (
    <Button variante="secundaria" tamanho="compacto" onClick={() => aoNavegar("municipio", cidade || RIO)}>
      <ArrowLeft aria-hidden="true" focusable="false" size={14} />
      Voltar para Estado do RJ
    </Button>
  );
  const selecionadoNome = selecionado && nivel === "municipio" ? nomeMunicipioRj(selecionado) : null;
  const acoesEstado = selecionadoNome ? (
    <>
      <span className="inline-flex h-8 items-center gap-1.5 rounded-campo border border-borda-cartao bg-superficie px-2.5 text-xs font-semibold text-texto">
        <MapPin aria-hidden="true" focusable="false" size={13} />
        {selecionadoNome}
      </span>
      <Button variante="primaria" tamanho="compacto" onClick={() => aoNavegar("bairro", selecionado as string)}>
        {selecionado === RIO ? "Abrir bairros da Capital" : "Ver bairros e locais"}
      </Button>
      <Button variante="secundaria" tamanho="compacto" onClick={() => aoNavegar("local", selecionado as string)}>
        <Building2 aria-hidden="true" focusable="false" size={14} />
        Locais de votação
      </Button>
    </>
  ) : undefined;

  const selecionarNoRanking = (id: string) => setSelecionado((atual) => (atual === id ? null : id));

  return (
    <section aria-label="Mapa territorial" aria-busy={carregando} className={cn("grid gap-4", casoLocal === "mapa" && "lg:grid-cols-[minmax(20rem,26rem)_minmax(0,1fr)]")}>
      <div className={cn(CARTAO, "min-w-0 lg:order-1", casoLocal === "mapa" ? "flex flex-col gap-3" : "grid gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end")}>
        <div className="grid grid-cols-2 gap-2">
          {anos.length > 0 && (
            <>
              <Campo id="eleitoral-ano" rotulo="Eleição">
                <Seletor id="eleitoral-ano" value={seletores?.ano ?? ""} aoMudar={(escolha) => aoMudarAno(Number(escolha))}>
                  {anos.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </Seletor>
              </Campo>
              <Campo id="eleitoral-comparacao" rotulo="Comparar com">
                <Seletor id="eleitoral-comparacao" value={seletores?.ano_comparacao ?? ""} aoMudar={(escolha) => aoMudarComparacao(escolha === "" ? null : Number(escolha))}>
                  <option value="">Sem comparação</option>
                  {anos
                    .filter((a) => a !== seletores?.ano)
                    .map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                </Seletor>
              </Campo>
            </>
          )}
        </div>
        {(seletores?.candidatos.length ?? 0) > 1 && (
          <Campo id="eleitoral-candidato" rotulo="Candidato">
            <Seletor id="eleitoral-candidato" buscavel buscaPlaceholder="Buscar candidato…" value={seletores?.candidato ?? ""} aoMudar={(escolha) => aoMudarCandidato(escolha)}>
              {seletores?.candidatos.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Seletor>
          </Campo>
        )}

        {carregando && <Esqueleto className="h-14 w-full" />}
        {rec && (
          <div className="grid grid-cols-3 gap-2" aria-label="Resumo da votação">
            <Resumo rotulo="Votos" valor={numero(rec.total_votos)} filete="border-t-marca-azul" />
            <Resumo rotulo="Municípios" valor={numero(rec.municipios_com_voto)} filete="border-t-marca-verde" />
            <Resumo rotulo="Locais" valor={numero(rec.locais_com_voto)} filete="border-t-marca-ouro" />
          </div>
        )}

        <SegmentedControl<NivelPainel>
          rotulo="Nível do mapa"
          valor={nivel}
          aoMudar={(n) => aoNavegar(n, n === "bairro" ? cidade || RIO : cidade)}
          opcoes={[
            { valor: "municipio", rotulo: "Município" },
            { valor: "bairro", rotulo: "Bairro" },
            { valor: "local", rotulo: "Local" },
          ]}
        />
        {nivel !== "municipio" && (
          <Campo id="eleitoral-cidade" rotulo="Cidade">
            <Seletor id="eleitoral-cidade" buscavel buscaPlaceholder="Buscar município…" value={cidade} aoMudar={(escolha) => aoNavegar(nivel, escolha)}>
              {nivel === "local" && <option value="">Todo o estado</option>}
              {MUNICIPIOS_RJ.map((m) => (
                <option key={m.codigo} value={m.codigo}>
                  {m.nome}
                </option>
              ))}
            </Seletor>
          </Campo>
        )}

        {casoLocal === "mapa" && (
          <>
        <label className="relative block">
          <span className="sr-only">Buscar no ranking</span>
          <Search aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-texto-fraco" />
          <input
            type="search"
            value={busca}
            onChange={(e) => {
              setBusca(e.target.value);
              setPagina(1);
            }}
            placeholder={nivel === "local" ? "Buscar colégio, endereço ou bairro" : nivel === "bairro" ? "Buscar bairro" : "Buscar município"}
            className="h-9 w-full rounded-campo border border-borda-campo bg-superficie pr-2 pl-8 text-sm text-texto placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
          />
        </label>

        {carregando ? (
          <Esqueleto className="h-64 w-full" />
        ) : nivel === "local" ? (
          <ListaLocais
            itens={locaisDaPagina}
            total={locaisFiltrados.length}
            carregados={linhas.length}
            totalNoServidor={painel?.paginacao?.total ?? linhas.length}
            pagina={paginaAtual}
            totalPaginas={totalPaginas}
            aoPagina={setPagina}
            ativoId={localAtivo}
            aoAbrir={abrirLocal}
          />
        ) : (
          <ListaRanking
            itens={filtrados}
            maximo={maximo}
            selecionadoId={selecionado}
            aoSelecionar={selecionarNoRanking}
            rotulo={nivel === "bairro" ? `Ranking de bairros de ${nomeCidade}` : "Ranking de municípios"}
          />
        )}
          </>
        )}
      </div>

      <div className={cn(CARTAO, "min-w-0 lg:order-2")}>
        {carregando ? (
          <Carregando>
            <Esqueleto className="h-96 w-full" />
          </Carregando>
        ) : (
          <>
        {casoLocal === "sem_locais" && (
          <LocaisSemDetalhe aoVerBairro={() => aoNavegar("bairro", cidade || RIO)} aoVerMunicipio={() => aoNavegar("municipio", cidade)} aoImportar={aoImportar} />
        )}
        {casoLocal === "fora_do_recorte" && (
          <LocaisForaDoRecorte cidade={nomeCidade} votos={rec?.total_votos ?? 0} aoVerEstado={() => aoNavegar("local", "")} aoVerMunicipio={() => aoNavegar("municipio", cidade)} />
        )}
        {casoLocal === "sem_coordenadas" && <TabelaLocais linhas={linhas} totalNoServidor={painel?.paginacao?.total ?? linhas.length} />}
        {casoLocal === "mapa" && nivel !== "local" && (
          <div role="group" aria-label="Camada do mapa" className="mb-3 flex flex-wrap items-center gap-1.5">
            <Layers aria-hidden="true" focusable="false" size={15} className="text-texto-fraco" />
            {CAMADAS.map((c) => (
              <button
                key={c.valor}
                type="button"
                aria-pressed={camadaEfetiva === c.valor}
                disabled={!disponivel(c.valor)}
                data-camada-botao={c.valor}
                onClick={() => setCamada(c.valor)}
                className={cn(
                  "h-8 cursor-pointer rounded-campo border px-2.5 text-xs font-semibold text-texto transicao active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-foco",
                  camadaEfetiva === c.valor ? "border-marca-ouro bg-marca-azul text-sobre-menu" : "border-borda-campo bg-superficie [@media(any-hover:hover)]:enabled:hover:border-texto",
                )}
              >
                {c.valor === "delta" && painel?.ano_comparacao && painel.ano ? `Delta ${painel.ano_comparacao}×${painel.ano}` : c.rotulo}
              </button>
            ))}
          </div>
        )}

        {casoLocal === "mapa" && nivel === "municipio" && (
          <MapaEstadoEleitoral
            linhas={linhas}
            cores={cores}
            presenca={presenca}
            selecionadoId={selecionado}
            aoSelecionar={setSelecionado}
            rodape={rodape}
            acoes={acoesEstado}
          />
        )}
        {casoLocal === "mapa" && nivel === "bairro" && capital && particao && (
          <MapaBairrosRio
            bairros={particao.noMapa}
            cores={cores}
            selecionadoId={selecionado}
            aoSelecionar={setSelecionado}
            rodape={rodape}
            acoes={
              <>
                {voltarEstado}
                <Button variante="secundaria" tamanho="compacto" onClick={() => aoNavegar("local", RIO)}>
                  <Building2 aria-hidden="true" focusable="false" size={14} />
                  Locais de votação
                </Button>
              </>
            }
          />
        )}
        {casoLocal === "mapa" && nivel === "bairro" && !capital && (
          <div data-sem-malha className="grid gap-3">
            <Alert variante="neutro">
              A malha vetorial de bairros cobre só a Capital. Para <strong>{nomeCidade}</strong>, o ranking de bairros está ao lado.
            </Alert>
            <div className="flex flex-wrap gap-1.5">
              {voltarEstado}
              <Button variante="secundaria" tamanho="compacto" onClick={() => aoNavegar("local", cidade)}>
                <Building2 aria-hidden="true" focusable="false" size={14} />
                Locais de votação
              </Button>
            </div>
          </div>
        )}
        {casoLocal === "mapa" && nivel === "local" &&
          (capital ? (
            <MapaBairrosRio
              bairros={new Map()}
              cores={cores}
              selecionadoId={null}
              aoSelecionar={() => undefined}
              rodape={rodape}
              marcadores={marcadores}
              marcadorAtivoId={localAtivo}
              aoAbrirMarcador={abrirLocal}
              acoes={voltarEstado}
            />
          ) : (
            <MapaEstadoEleitoral
              linhas={[]}
              cores={cores}
              presenca={new Map()}
              selecionadoId={null}
              aoSelecionar={() => undefined}
              rodape={rodape}
              marcadores={marcadores}
              marcadorAtivoId={localAtivo}
              aoAbrirMarcador={abrirLocal}
              acoes={voltarEstado}
            />
          ))}

        {casoLocal === "mapa" && ativo && <DetalheLocal l={ativo} />}
        {pronto && casoLocal === "mapa" && <Conferencia nivel={nivel} painel={painel} linhas={linhas} particao={particao} nomeCidade={nomeCidade} />}
          </>
        )}
      </div>
    </section>
  );
}

function ListaLocais({
  itens,
  total,
  carregados,
  totalNoServidor,
  pagina,
  totalPaginas,
  aoPagina,
  ativoId,
  aoAbrir,
}: {
  itens: readonly ItemRanking[];
  total: number;
  carregados: number;
  totalNoServidor: number;
  pagina: number;
  totalPaginas: number;
  aoPagina: (p: number) => void;
  ativoId: string | null;
  aoAbrir: (id: string) => void;
}) {
  if (total === 0) return <p className="m-0 py-3 text-sm text-texto-fraco">Nenhum local de votação para esse recorte.</p>;
  return (
    <div className="grid gap-2">
      <ol aria-label="Maiores locais de votação" className="m-0 list-none p-0">
        {itens.map(({ linha: l }) => (
          <li key={l.chave} className="border-b border-borda last:border-b-0">
            <button
              type="button"
              aria-pressed={ativoId === l.chave}
              data-local={l.chave}
              onClick={() => aoAbrir(l.chave)}
              className={cn(
                "grid w-full cursor-pointer gap-0.5 rounded-campo border-l-[3px] px-2 py-2 text-left transicao focus-visible:outline-2 focus-visible:outline-foco",
                ativoId === l.chave ? "border-l-marca-ouro bg-selecao" : "border-l-transparent [@media(any-hover:hover)]:hover:bg-selecao",
              )}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate text-sm font-semibold text-texto">{l.nm_local_votacao || l.nome}</span>
                <span className="shrink-0 text-sm font-semibold text-texto tabular-nums">{numero(l.votos)}</span>
              </span>
              <span className="truncate text-xs text-texto-fraco">{[l.endereco, l.bairro].filter(Boolean).join(" · ")}</span>
              <span className="flex flex-wrap gap-x-2 text-xs text-texto-fraco tabular-nums">
                {l.nr_zona != null && <span>Zona {l.nr_zona}</span>}
                {l.eleitores_aptos != null && <span>{numero(l.eleitores_aptos)} aptos</span>}
                {l.percentual_eleitorado != null && <span>{percentual(l.percentual_eleitorado)} do colégio</span>}
              </span>
            </button>
          </li>
        ))}
      </ol>
      <nav aria-label="Páginas dos locais" className="flex items-center justify-between gap-2 text-xs text-texto-fraco tabular-nums">
        <Button variante="secundaria" tamanho="compacto" disabled={pagina <= 1} onClick={() => aoPagina(pagina - 1)}>
          Anterior
        </Button>
        <span>
          Página {pagina} de {totalPaginas} · {numero(total)} locais
        </span>
        <Button variante="secundaria" tamanho="compacto" disabled={pagina >= totalPaginas} onClick={() => aoPagina(pagina + 1)}>
          Próxima
        </Button>
      </nav>
      {totalNoServidor > carregados && (
        <p className="m-0 text-xs text-texto-fraco tabular-nums">
          Mostrando os {numero(carregados)} maiores de {numero(totalNoServidor)} locais.
        </p>
      )}
    </div>
  );
}

function DetalheLocal({ l }: { l: LinhaPainel }) {
  return (
    <section aria-label="Detalhe do colégio" className="mt-3 rounded-campo border border-borda-cartao border-t-[3px] border-t-marca-ouro bg-superficie p-3">
      <h3 className="m-0 font-display text-base font-extrabold text-texto">{l.nm_local_votacao || l.nome}</h3>
      <p className="m-0 mt-0.5 text-sm text-texto-fraco">{[l.endereco, l.bairro, l.municipio].filter(Boolean).join(" · ")}</p>
      <dl className="m-0 mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm tabular-nums sm:grid-cols-3 lg:grid-cols-5">
        {[
          ["Votos", numero(l.votos)],
          ["Zona", l.nr_zona != null ? String(l.nr_zona) : "—"],
          ["Bairro", l.bairro || "—"],
          ["Eleitores aptos", l.eleitores_aptos != null ? numero(l.eleitores_aptos) : "—"],
          ["% do eleitorado", percentual(l.percentual_eleitorado ?? null)],
        ].map(([rotulo, valor]) => (
          <div key={rotulo}>
            <dt className="etiqueta text-texto-fraco">{rotulo}</dt>
            <dd className="m-0 font-semibold text-texto">{valor}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** A soma exibida tem de bater com o total; o que não tem polígono e o que está "sem bairro" ficam explícitos. */
function Conferencia({
  nivel,
  painel,
  linhas,
  particao,
  nomeCidade,
}: {
  nivel: NivelPainel;
  painel: PainelEleitoral;
  linhas: readonly LinhaPainel[];
  particao: ReturnType<typeof particionarBairros> | null;
  nomeCidade: string;
}) {
  const rec = painel.reconciliacao;
  if (!rec) return null;
  const soma = linhas.reduce((s, l) => s + l.votos, 0);
  if (nivel === "local") {
    return (
      <p data-conferencia className="m-0 mt-3 text-xs text-texto-fraco tabular-nums">
        {numero(rec.locais_com_voto)} locais com voto no recorte; a soma por local pode ficar abaixo do total do município (votos fora de local cadastrado).
      </p>
    );
  }
  const totalRegistros = painel.paginacao?.total ?? linhas.length;
  const parcial = totalRegistros > linhas.length;
  const semDetalhe = nivel === "bairro" && !rec.tem_detalhe_bairro;
  // Carga só municipal não tem bairro para somar: zero aqui não é divergência.
  const divergente = !parcial && !semDetalhe && soma !== rec.total_votos;
  return (
    <div data-conferencia className="mt-3 grid gap-2 text-xs text-texto-fraco tabular-nums">
      {nivel === "bairro" && semDetalhe && (
        <Alert variante="neutro">
          <strong>Carga apenas municipal:</strong> {nomeCidade || "este município"} foi importado só com o total do município, sem abertura por bairro. Não é “Sem bairro”: faltou a carga por bairro.
        </Alert>
      )}
      {nivel === "bairro" && !semDetalhe && rec.votos_sem_bairro > 0 && (
        <p data-sem-bairro className="m-0">
          <strong className="text-texto">{numero(rec.votos_sem_bairro)}</strong> votos registrados como “Sem bairro” (sem endereço de bairro na fonte).
        </p>
      )}
      {nivel === "bairro" && particao && particao.semPoligono.length > 0 && (
        <div data-sem-poligono-chip className="rounded-campo border border-borda-cartao bg-superficie p-2">
          <p className="m-0 font-semibold text-texto">
            Votos em sub-bairros / sem polígono mapeado: <span className="tabular-nums">{numero(particao.votosSemPoligono)}</span>
          </p>
          <p className="m-0 mt-1">{particao.semPoligono.map((l) => `${l.nome} (${numero(l.votos)})`).join(" · ")}</p>
        </div>
      )}
      {nivel === "municipio" && rec.municipios_sem_detalhe_bairro > 0 && (
        <p data-sem-detalhe className="m-0">
          {numero(rec.municipios_sem_detalhe_bairro)} {rec.municipios_sem_detalhe_bairro === 1 ? "município tem" : "municípios têm"} só carga municipal (sem abertura por bairro).
        </p>
      )}
      {parcial && (
        <p data-lista-parcial className="m-0">
          Exibindo <strong className="text-texto">{numero(linhas.length)}</strong> de {numero(totalRegistros)} registros — total conferido no servidor:{" "}
          <strong className="text-texto">{numero(rec.total_votos)}</strong> votos.
        </p>
      )}
      {divergente || rec.municipios_divergentes > 0 ? (
        <Alert variante="perigo">
          {[
            divergente ? `A soma exibida (${numero(soma)}) difere do total conferido (${numero(rec.total_votos)})` : "",
            rec.municipios_divergentes > 0 ? `${numero(rec.municipios_divergentes)} município(s) com soma dos bairros diferente da linha do município` : "",
          ]
            .filter(Boolean)
            .join("; ")}
          . Revise a carga.
        </Alert>
      ) : parcial || semDetalhe ? null : (
        <p data-soma-confere className="m-0">
          Conferência: {nivel === "bairro" && particao ? `${numero(particao.votosNoMapa)} no mapa + ${numero(particao.votosSemPoligono)} sem polígono = ` : ""}
          <strong className="text-texto">{numero(soma)}</strong> votos, igual ao total de {numero(rec.total_votos)}.
        </p>
      )}
    </div>
  );
}
