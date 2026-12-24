import { ArrowLeft, Building2, Layers, MapPinned, Search, Table2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { nomeMunicipioRj } from "../atende/municipios-rj";
import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Dica } from "../components/ui/Dica";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { SegmentedControl } from "../components/ui/segmented-control";
import { cn } from "../lib/cn";
import { casarBairro, normalizarBairro, particionarBairros } from "./bairros-rio";
import { montarPracas, type PracaRanking } from "./pracas-ranking";
import { CAMADAS, colorir, NEUTRO, type Camada, type EntradaCamada } from "./camadas-mapa";
import { fonteEleitoral, type LinhaPainel, type NivelPainel, type PainelEleitoral, type RecorteExportacao } from "./eleitoral-api";
import { numero, percentual } from "./graficos-eleitorais";
import { GEOMETRIA_BAIRROS_RIO } from "./geometria-bairros-rio";
import { GEOMETRIA_RJ } from "./geometria-rj";
import { DossieEscolas, type BuscarEscolas } from "./DossieEscolas";
import { coordenadaDoRj } from "./projecao";
import { MapaBairrosRio, marcadoresNaCapital } from "./MapaBairrosRio";
import { Chips, LocaisForaDoRecorte, LocaisSemDetalhe, TabelaLocais, type FiltroBairro, type Filtradas } from "./LocaisVotacao";
import { MapaEstadoEleitoral, marcadoresNoEstado } from "./MapaEstadoEleitoral";
import { InspecaoPraca, type Praca } from "./InspecaoPraca";
import { ListaRanking } from "./RankingTerritorial";
import { TabelaComparativa, type LinhaComparativa } from "./TabelaComparativa";
import type { Enquadramento } from "./MapaCoropletico";
import { MAX_PINOS, pontosDasEscolas, recortarEscolas, ROTULO_RECORTE, temCoordenada, type RecortePinos } from "./pinos";
import { caixaDoContorno, type Vista } from "./usePanZoom";

export const RIO = "3304557";
const TOPO_AREAS = 15;
type Foco = "todos" | "top" | "menos" | "alta" | "queda";
const CARTAO = "rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao";

export interface PainelTerritorialProps {
  /** Só o painel dos filtros atuais: `null` enquanto carrega, para nenhum número do filtro anterior ficar na tela. */
  painel: PainelEleitoral | null;
  carregando: boolean;
  nivel: NivelPainel;
  /** Código IBGE do município em foco; vazio = todo o estado (só no nível Local). */
  cidade: string;
  aoNavegar: (nivel: NivelPainel, cidade: string) => void;
  /** Leva a Bases carregadas (estado vazio dos Locais). */
  aoVerBases: () => void;
  /** O que está filtrado aqui, para a exportação sair com o mesmo recorte; `null` = não há lista na tela. */
  aoMudarRecorte?: (recorte: RecorteExportacao | null) => void;
  /** As escolas de um município, para o dossiê do bairro. */
  buscarEscolas?: BuscarEscolas;
}

/**
 * Painel territorial do Eleitoral (TSE): em Município e Bairro, o ranking COMPLETO ao lado do mapa com camadas; em Local, o
 * mapa (quando há coordenada) sobre a tabela de escolas. A praça escolhida num deles é a escolhida em todos e abre o resumo.
 * Os dados vêm todos do `painel`; o que a malha não tem polígono para mostrar fica no ranking e na conferência.
 */
export function PainelTerritorial({ painel, carregando, nivel, cidade, aoNavegar, aoVerBases, aoMudarRecorte, buscarEscolas }: PainelTerritorialProps) {
  const [camada, setCamada] = useState<Camada>("votos");
  const [busca, setBusca] = useState("");
  const [forma, setForma] = useState<"mapa" | "tabela">("mapa");
  const [recorteLocal, setRecorteLocal] = useState<RecorteExportacao | null>(null);
  const [selecionado, setSelecionado] = useState<string | null>(null);
  const [localAtivo, setLocalAtivo] = useState<string | null>(null);
  // O filtro de "Ver escolas" mora aqui: apagado, não volta quando a tabela é remontada por um novo carregamento.
  const [filtroBairro, setFiltroBairro] = useState<FiltroBairro | null>(null);
  const filtroPendente = useRef<FiltroBairro | null>(null);
  const resumoDaTabela = useRef<HTMLDivElement>(null);
  // Nível Local: as escolas que passam pela tabela e o recorte de pinos (`null` = automático).
  const [filtradas, setFiltradas] = useState<Filtradas | null>(null);
  const [recorteEscolhido, setRecorteEscolhido] = useState<RecortePinos | null>(null);
  const escolaPendente = useRef<string | null>(null);
  const topoDoMapa = useRef<HTMLDivElement>(null);
  // Pedido de rolagem até o mapa: consumido assim que atendido, para trocar ano ou forma de ver nunca mover a página.
  const [rolar, setRolar] = useState(false);
  // "Localizar na tabela": a escola que a tabela deve trazer para a tela, até ela atender.
  const [localizar, setLocalizar] = useState<string | null>(null);
  const atenderLocalizar = useCallback(() => setLocalizar(null), []);
  // Município e Bairro: foco tático do mapa e a praça que "Ver no mapa" mandou enquadrar.
  const [foco, setFoco] = useState<Foco>("todos");
  const [enquadrada, setEnquadrada] = useState<string | null>(null);
  // Na tabela o resumo fica acima das linhas: escolher uma lá embaixo traz o resumo para a tela (só se estiver fora dela).
  useEffect(() => {
    if (forma === "tabela" && selecionado !== null) resumoDaTabela.current?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selecionado]);

  useEffect(() => {
    setSelecionado(null);
    setLocalAtivo(escolaPendente.current);
    if (escolaPendente.current !== null) setRolar(true);
    setLocalizar(null);
    escolaPendente.current = null;
    setFiltradas(null);
    setRecorteEscolhido(null);
    setEnquadrada(null);
    setFoco("todos");
    setBusca("");
    setRecorteLocal(null);
    setFiltroBairro(filtroPendente.current);
    filtroPendente.current = null;
  }, [nivel, cidade]);

  const linhas: readonly LinhaPainel[] = useMemo(() => painel?.linhas ?? [], [painel]);
  const comparando = painel?.ano_comparacao != null;
  const rec = painel?.reconciliacao;
  // Filtrar um bairro ou uma zona muda o que se quer ver: o recorte volta ao automático.
  const zonaFiltrada = filtradas?.zona ?? "";
  useEffect(() => setRecorteEscolhido(null), [filtroBairro, zonaFiltrada]);
  const nomeCidade = nomeMunicipioRj(cidade) ?? "";
  const capital = cidade === RIO;
  const pronto = painel !== null && !painel.vazio;

  const presenca = useMemo(() => new Map((painel?.cruzamento?.linhas ?? []).map((l) => [l.chave, { leads: l.leads, demandas: l.demandas, classe: l.classe }])), [painel]);
  const temPresenca = nivel === "municipio" && presenca.size > 0;
  // O ano escolhido ou o comparado sem abertura neste nível: não há variação a pintar (o mapa ficaria todo cinza).
  const semAbertura = painel?.comparacao_sem_abertura === true;
  const anosQueFaltam = (painel?.anos_sem_abertura ?? []).filter((a) => a === painel?.ano || a === painel?.ano_comparacao);
  const faltaAbertura = anosQueFaltam.length > 0 ? `${anosQueFaltam.join(" e ")} sem dados por bairro` : "Sem dados por bairro";
  let motivoSemDelta: string | undefined;
  if (semAbertura) {
    const arquivos = anosQueFaltam.map((a) => `eleitorado_local_votacao_${a}.zip`).join(" e ");
    const semVoto = rec?.total_votos === 0 && painel?.ano !== undefined && !anosQueFaltam.includes(painel.ano);
    motivoSemDelta = `${faltaAbertura}${arquivos ? ` — falta carregar ${arquivos}` : ""} para comparar${semVoto ? ` (nenhum voto em ${nomeCidade} em ${painel.ano})` : ""}`;
  }
  const disponivel = (c: Camada) => (c === "votos" ? true : c === "delta" ? comparando && !semAbertura && nivel !== "local" : temPresenca);
  const camadaEfetiva: Camada = disponivel(camada) ? camada : "votos";

  // A malha de bairros é só da Capital: fora dela o bairro é a própria linha, sem homônimo renomeado.
  const zeradas = useMemo(() => painel?.zeradas ?? [], [painel]);
  const particao = useMemo(() => (nivel === "bairro" && capital ? particionarBairros(linhas, zeradas) : null), [nivel, capital, linhas, zeradas]);

  // Para a tabela: as praças que zeraram entram como linha, senão a coluna do ano anterior não fecha.
  const todas = useMemo<LinhaPainel[]>(
    () => [
      ...linhas,
      ...zeradas.map((z) => ({ ...z, votos: 0, pct: null, percentual_local: null, colocacao_local: null, delta_votos: -z.votos_comparacao, delta_percentual: -100 })),
    ],
    [linhas, zeradas],
  );
  const comparativas = useMemo<LinhaComparativa[]>(
    () =>
      todas.map((l) => {
        const geo = nivel === "bairro" && capital ? casarBairro(l.nome) : null;
        return { id: nivel === "bairro" ? (geo?.codigo ?? `sem:${l.chave}`) : l.chave, linha: l, foraDaMalha: nivel === "bairro" && capital && geo === null };
      }),
    [todas, nivel, capital],
  );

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

  // Ranking (município e bairro). Bairro sem polígono tem id próprio: abre o resumo sem pintar nada no mapa.
  const pracas = useMemo(() => montarPracas(linhas, todas.slice(linhas.length), nivel, capital), [linhas, todas, nivel, capital]);
  const itensRanking = useMemo(() => pracas.filter((p) => p.comVoto), [pracas]);
  // Trocou eleição, comparação ou candidato e o bairro sem polígono sumiu: a seleção vai junto.
  useEffect(() => {
    if (painel && selecionado?.startsWith("sem:") && !todas.some((l) => `sem:${l.chave}` === selecionado)) setSelecionado(null);
  }, [painel, todas, selecionado]);
  const consulta = normalizarBairro(busca);
  const maximo = pracas.reduce((m, p) => Math.max(m, p.linha.votos), 0);
  const temDelta = comparando && !semAbertura;
  const focoEfetivo: Foco = !temDelta && (foco === "alta" || foco === "queda") ? "todos" : foco;
  const emFoco = useMemo<PracaRanking[] | null>(() => {
    const delta = (p: PracaRanking) => p.linha.delta_votos ?? 0;
    if (focoEfetivo === "todos") return null;
    if (focoEfetivo === "alta") return pracas.filter((p) => delta(p) > 0).sort((a, b) => delta(b) - delta(a)).slice(0, TOPO_AREAS);
    if (focoEfetivo === "queda") return pracas.filter((p) => delta(p) < 0).sort((a, b) => delta(a) - delta(b));
    if (focoEfetivo === "menos") return [...pracas].sort((a, b) => a.linha.votos - b.linha.votos).slice(0, TOPO_AREAS);
    return itensRanking.slice(0, TOPO_AREAS);
  }, [pracas, itensRanking, focoEfetivo]);
  const destaque = useMemo(() => (emFoco ? new Set(emFoco.map((p) => p.id)) : null), [emFoco]);
  // A busca olha todas as praças do recorte: o foco ativo nunca esconde o que a pessoa digitou.
  const naLista = useMemo(() => (consulta === "" ? (emFoco ?? itensRanking) : pracas.filter((p) => p.termos.includes(consulta))), [pracas, itensRanking, emFoco, consulta]);

  const caixaDaArea = (id: string): Vista | null => {
    const g = nivel === "municipio" ? GEOMETRIA_RJ.find((x) => x.codigo === id) : capital ? GEOMETRIA_BAIRROS_RIO.find((x) => x.codigo === id) : undefined;
    return g ? caixaDoContorno(g.d) : null;
  };
  const enquadrarArea: Enquadramento | null = (() => {
    const caixa = enquadrada !== null && enquadrada === selecionado ? caixaDaArea(enquadrada) : null;
    return caixa ? { chave: `area:${enquadrada}`, caixa } : null;
  })();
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

  const recortePinos: RecortePinos = recorteEscolhido ?? (filtroBairro || zonaFiltrada !== "" ? "todas" : "mais");
  const recorteEfetivoDosPinos: RecortePinos = !comparando && (recortePinos === "alta" || recortePinos === "queda") ? "mais" : recortePinos;
  const pinos = useMemo(() => {
    if (nivel !== "local") return { marcadores: [], comCoordenada: 0, fora: false };
    const base = (filtradas?.linhas ?? []).filter(temCoordenada);
    const escolhidas = recortarEscolas(base, recorteEfetivoDosPinos);
    // A escola escolhida aparece mesmo fora do recorte (ou do filtro).
    const extra = localAtivo !== null && !escolhidas.some((l) => l.chave === localAtivo) ? linhas.find((l) => l.chave === localAtivo && temCoordenada(l)) : undefined;
    const pontos = pontosDasEscolas(extra ? [...escolhidas, extra] : escolhidas, recorteEfetivoDosPinos, {
      ano: painel?.ano,
      comparado: painel?.comparacao_sem_abertura ? null : (painel?.ano_comparacao ?? null),
    });
    const marcadores = capital ? marcadoresNaCapital(pontos) : marcadoresNoEstado(pontos);
    // A escolhida pode cair fora da malha na projeção: só conta se virou pino.
    return { marcadores, comCoordenada: base.length, fora: extra !== undefined && marcadores.some((m) => m.id === extra.chave) };
  }, [nivel, filtradas, recorteEfetivoDosPinos, localAtivo, linhas, painel, capital]);
  const marcadores = pinos.marcadores;
  // Nos Locais: a escola escolhida manda no zoom; sem ela, o bairro filtrado (polígono ou, fora da Capital, os pinos dele).
  const enquadrarEscolas: Enquadramento | null = (() => {
    const pino = marcadores.find((m) => m.id === localAtivo);
    if (pino) return { chave: `escola:${pino.id}`, caixa: { x: pino.x - 70, y: pino.y - 40, w: 140, h: 80 } };
    if (!filtroBairro) return null;
    const poligono = capital && filtroBairro.codigo ? GEOMETRIA_BAIRROS_RIO.find((g) => g.codigo === filtroBairro.codigo) : undefined;
    let caixa = poligono ? caixaDoContorno(poligono.d) : null;
    if (!caixa && marcadores.length > 0) {
      const xs = marcadores.map((m) => m.x);
      const ys = marcadores.map((m) => m.y);
      caixa = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    }
    return caixa ? { chave: `bairro:${filtroBairro.rotulo}`, caixa } : null;
  })();

  // Nos Locais só há o que exportar com a tabela de escolas na tela (sem carregar e sem os estados vazios).
  const tabelaDeLocais = !carregando && pronto && (casoLocal === "mapa" || casoLocal === "sem_coordenadas");
  useEffect(() => {
    aoMudarRecorte?.(nivel !== "local" ? { busca } : tabelaDeLocais ? recorteLocal : null);
  }, [nivel, cidade, busca, recorteLocal, tabelaDeLocais, aoMudarRecorte]);

  useEffect(() => {
    if (!rolar || carregando) return;
    topoDoMapa.current?.scrollIntoView?.({ block: "start" });
    setRolar(false);
  }, [rolar, carregando, forma]);

  const fonte = fonteEleitoral(pronto ? painel : null);
  const rodape =
    nivel === "local"
      ? `${fonte} · Mostrando ${numero(marcadores.length - (pinos.fora ? 1 : 0))} de ${numero(pinos.comCoordenada)} escolas com coordenadas (filtro: ${[
          ROTULO_RECORTE[recorteEfetivoDosPinos],
          filtroBairro ? `bairro ${filtroBairro.rotulo}` : "",
          zonaFiltrada ? `zona ${zonaFiltrada}` : "",
          filtradas?.busca ? "busca" : "",
          filtradas && filtradas.recorte !== "todas" ? { alta: "em alta", queda: "em queda", novas: "novas", todas: "" }[filtradas.recorte] : "",
        ]
          .filter(Boolean)
          .join(" · ")})${pinos.fora ? " + a escola selecionada" : ""}`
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

  const selecionarNoRanking = (id: string) => setSelecionado((atualId) => (atualId === id ? null : id));
  const verEscolas = (codigo: string, filtro: FiltroBairro | null = null) => {
    filtroPendente.current = filtro;
    aoNavegar("local", codigo);
  };
  const semDisputa = (ano: number, ibge: string) => {
    const onde = painel?.municipios_em_disputa?.[String(ano)];
    return onde !== undefined && !onde.includes(ibge);
  };
  const motivoSemComparacao = (l: LinhaPainel | undefined, ibge: string): string | null => {
    if (l) return l.sem_disputa_em ? `Sem disputa em ${l.sem_disputa_em}` : semAbertura ? faltaAbertura : null;
    const { ano, ano_comparacao: comparado } = painel ?? {};
    if (ano !== undefined && semDisputa(ano, ibge)) return `Sem disputa em ${ano}`;
    if (ano !== undefined && painel?.anos_sem_abertura?.includes(ano)) return "Sem abertura por bairro";
    if (comparado != null && semDisputa(comparado, ibge)) return `Sem disputa em ${comparado}`;
    return semAbertura ? faltaAbertura : null;
  };
  /** Praça sem linha no recorte: "—" quando não se sabe (sem disputa ou sem abertura); senão é zero de verdade. */
  const semLinha = (ibge: string, anterior: number) => {
    const { ano, ano_comparacao: comparado } = painel ?? {};
    const desconhecido = ano !== undefined && (semDisputa(ano, ibge) || painel?.anos_sem_abertura?.includes(ano) === true);
    const compara = !desconhecido && comparado != null && !semAbertura && !semDisputa(comparado, ibge);
    return {
      votos: desconhecido ? null : 0,
      votosComparacao: compara ? anterior : null,
      delta: compara ? 0 - anterior : null,
      deltaPct: compara && anterior > 0 ? -100 : null,
      semComparacao: motivoSemComparacao(undefined, ibge),
    };
  };

  /** A praça escolhida, com o que se sabe dela neste nível. */
  let praca: Praca | null = null;
  let atalhos: React.ReactNode = null;
  let dossie: React.ReactNode = null;
  if (ativo) {
    atalhos = (
      <Button variante="secundaria" tamanho="compacto" onClick={() => setLocalizar(ativo.chave)}>
        <Table2 aria-hidden="true" focusable="false" size={14} />
        Localizar na tabela
      </Button>
    );
    praca = {
      nome: ativo.nm_local_votacao || ativo.nome,
      local: [ativo.endereco, ativo.bairro, ativo.municipio].filter(Boolean).join(" · "),
      votos: ativo.votos,
      votosComparacao: ativo.votos_comparacao,
      delta: ativo.delta_votos,
      deltaPct: ativo.delta_percentual,
      semComparacao: motivoSemComparacao(ativo, ""),
      percentualLocal: ativo.percentual_local,
      colocacao: ativo.colocacao_local,
      extras: [
        ["Zona", ativo.nr_zona != null ? String(ativo.nr_zona) : "—"],
        ["Eleitores aptos", ativo.eleitores_aptos != null ? numero(ativo.eleitores_aptos) : "—"],
        ["% do eleitorado", percentual(ativo.percentual_eleitorado ?? null)],
      ],
    };
  } else if (selecionado !== null && nivel === "municipio") {
    const l = linhas.find((x) => x.chave === selecionado);
    const p = presenca.get(selecionado);
    praca = {
      nome: nomeMunicipioRj(selecionado) ?? l?.nome ?? selecionado,
      ...(l
        ? { votos: l.votos, votosComparacao: l.votos_comparacao, delta: l.delta_votos, deltaPct: l.delta_percentual, semComparacao: motivoSemComparacao(l, selecionado) }
        : semLinha(selecionado, zeradas.find((z) => z.chave === selecionado)?.votos_comparacao ?? 0)),
      percentualLocal: l?.percentual_local,
      colocacao: l?.colocacao_local,
      presenca: { leads: p?.leads ?? 0, demandas: p?.demandas ?? 0 },
    };
    atalhos = (
      <>
        {forma === "tabela" && (
          <Button variante="primaria" tamanho="compacto" onClick={() => verNoMapa(selecionado)}>
            <MapPinned aria-hidden="true" focusable="false" size={14} />
            Ver no mapa
          </Button>
        )}
        <Button variante={forma === "tabela" ? "secundaria" : "primaria"} tamanho="compacto" onClick={() => aoNavegar("bairro", selecionado)}>
          Abrir bairros
        </Button>
        <Button variante="secundaria" tamanho="compacto" onClick={() => verEscolas(selecionado)}>
          <Building2 aria-hidden="true" focusable="false" size={14} />
          Ver escolas
        </Button>
      </>
    );
  } else if (selecionado !== null && nivel === "bairro") {
    const poligono = particao?.noMapa.get(selecionado);
    const l = selecionado.startsWith("sem:") ? todas.find((x) => `sem:${x.chave}` === selecionado) : (poligono?.linha ?? undefined);
    const nome = poligono?.geo.nome ?? l?.nome ?? GEOMETRIA_BAIRROS_RIO.find((g) => g.codigo === selecionado)?.nome;
    // Id de bairro sem polígono que já não existe nas linhas: sem cartão, e nunca o id interno como título.
    if (nome !== undefined) {
      const antes = poligono ? poligono.votos_comparacao : (l?.votos_comparacao ?? null);
      const delta = poligono ? poligono.delta_votos : (l?.delta_votos ?? null);
      const semVotoAgora = zeradas.filter((z) => casarBairro(z.nome)?.codigo === selecionado).reduce((s, z) => s + z.votos_comparacao, 0);
      const votosDaPraca = poligono?.votos ?? l?.votos;
      const posicao = itensRanking.find((i) => i.id === selecionado)?.posicao;
      praca = {
        extras: [
          ...(posicao !== undefined ? [["Posição entre os bairros", `${posicao}º de ${numero(itensRanking.length)}`] as const] : []),
          ...(votosDaPraca !== undefined && rec && rec.total_votos > 0 ? [["% da cidade", percentual((votosDaPraca / rec.total_votos) * 100)] as const] : []),
        ],
        nome,
        local: nomeCidade,
        ...(poligono || l
          ? {
              votos: poligono?.votos ?? l?.votos ?? 0,
              votosComparacao: antes,
              delta,
              deltaPct: delta !== null && antes ? (delta / antes) * 100 : null,
              semComparacao: motivoSemComparacao(l ?? poligono?.linhas[0], cidade),
            }
          : semLinha(cidade, semVotoAgora)),
        percentualLocal: l?.percentual_local,
        colocacao: l?.colocacao_local,
      };
      const filtro: FiltroBairro = { rotulo: nome, codigo: capital ? (casarBairro(nome)?.codigo ?? null) : null, grafias: poligono?.linhas.map((x) => x.nome) ?? [nome] };
      atalhos = (
        <>
          {forma === "tabela" && caixaDaArea(selecionado) !== null && (
            <Button variante="primaria" tamanho="compacto" onClick={() => verNoMapa(selecionado)}>
              <MapPinned aria-hidden="true" focusable="false" size={14} />
              Ver no mapa
            </Button>
          )}
          <Button variante="secundaria" tamanho="compacto" onClick={() => verEscolas(cidade, filtro)}>
            <Building2 aria-hidden="true" focusable="false" size={14} />
            Ver todas as escolas no mapa
          </Button>
        </>
      );
      dossie = buscarEscolas ? (
        <DossieEscolas
          buscar={buscarEscolas}
          cidade={cidade}
          filtro={filtro}
          aoEscolher={(chave) => {
            escolaPendente.current = chave;
            verEscolas(cidade, filtro);
          }}
        />
      ) : null;
    }
  }

  const verNoMapa = (id: string) => {
    setEnquadrada(id);
    setForma("mapa");
    setRolar(true);
  };

  const fecharPraca = () => {
    setSelecionado(null);
    setLocalAtivo(null);
  };
  const inspecao = (
    <InspecaoPraca praca={praca} ano={painel?.ano} anoComparacao={semAbertura ? null : painel?.ano_comparacao} atalhos={atalhos} aoFechar={fecharPraca}>
      {dossie}
    </InspecaoPraca>
  );
  const selecionadoNoMapa = selecionado?.startsWith("sem:") ? null : selecionado;
  const comMapa = casoLocal === "mapa";

  if (nivel === "local") {
    return (
      <section aria-label="Mapa territorial" aria-busy={carregando} className={cn(CARTAO, "min-w-0")}>
        {carregando ? (
          <Carregando>
            <Esqueleto className="h-96 w-full" />
          </Carregando>
        ) : casoLocal === "sem_locais" ? (
          <LocaisSemDetalhe aoVerBairro={() => aoNavegar("bairro", cidade || RIO)} aoVerMunicipio={() => aoNavegar("municipio", cidade)} aoVerBases={aoVerBases} />
        ) : casoLocal === "fora_do_recorte" ? (
          <LocaisForaDoRecorte cidade={nomeCidade} votos={rec?.total_votos ?? 0} aoVerEstado={() => aoNavegar("local", "")} aoVerMunicipio={() => aoNavegar("municipio", cidade)} />
        ) : (
          <>
            <div ref={topoDoMapa} className="scroll-mt-20">
            {inspecao}
            {comMapa && (
              <div className="mb-2.5">
                <Chips<RecortePinos>
                  rotulo="Pinos"
                  valor={recorteEfetivoDosPinos}
                  aoMudar={setRecorteEscolhido}
                  opcoes={(["mais", "menos", ...(comparando && !semAbertura ? (["alta", "queda"] as const) : []), "todas"] as const).map((r) => [r, ROTULO_RECORTE[r]] as const)}
                />
                {recorteEfetivoDosPinos === "todas" && pinos.comCoordenada > MAX_PINOS && (
                  <p className="m-0 mt-1 text-xs text-texto-fraco tabular-nums">O mapa desenha até {MAX_PINOS} pinos; a tabela traz todas.</p>
                )}
              </div>
            )}
            {comMapa &&
              (capital ? (
                <MapaBairrosRio
                  className="mb-4"
                  bairros={new Map()}
                  cores={cores}
                  selecionadoId={null}
                  aoSelecionar={() => undefined}
                  rodape={rodape}
                  marcadores={marcadores}
                  marcadorAtivoId={localAtivo}
                  aoAbrirMarcador={setLocalAtivo}
                  acoes={voltarEstado}
                  referencia
                  enquadrar={enquadrarEscolas}
                  legendaPinos={<LegendaPinos recorte={recorteEfetivoDosPinos} />}
                  contornoId={filtroBairro?.codigo ?? null}
                />
              ) : (
                <MapaEstadoEleitoral
                  className="mb-4"
                  linhas={[]}
                  cores={cores}
                  presenca={new Map()}
                  selecionadoId={null}
                  aoSelecionar={() => undefined}
                  rodape={rodape}
                  marcadores={marcadores}
                  marcadorAtivoId={localAtivo}
                  aoAbrirMarcador={setLocalAtivo}
                  acoes={voltarEstado}
                  referencia
                  enquadrar={enquadrarEscolas}
                  legendaPinos={<LegendaPinos recorte={recorteEfetivoDosPinos} />}
                />
              ))}
            </div>
            <TabelaLocais
              aoMudarFiltradas={setFiltradas}
              linhas={linhas}
              totalNoServidor={painel?.paginacao?.total ?? linhas.length}
              ano={painel?.ano}
              anoComparacao={painel?.comparacao_sem_abertura ? null : (painel?.ano_comparacao ?? null)}
              semCoordenadas={casoLocal === "sem_coordenadas"}
              mostrarMunicipio={cidade === ""}
              ativoId={localAtivo}
              aoAbrir={(id) => {
                setLocalAtivo((atualId) => (atualId === id ? null : id));
                if (localAtivo !== id) setRolar(true);
              }}
              filtroBairro={filtroBairro}
              aoRemoverBairro={() => setFiltroBairro(null)}
              aoMudarRecorte={setRecorteLocal}
              localizar={localizar}
              aoLocalizar={atenderLocalizar}
            />
            {!comMapa && <p data-fonte className="m-0 mt-3 text-xs text-texto-fraco tabular-nums">{fonte}</p>}
            {pronto && <Conferencia nivel={nivel} painel={painel} linhas={linhas} particao={particao} nomeCidade={nomeCidade} />}
          </>
        )}
      </section>
    );
  }

  const alternador = (
    <SegmentedControl<"mapa" | "tabela">
      rotulo="Forma de ver"
      valor={forma}
      aoMudar={setForma}
      className="justify-self-start"
      opcoes={[
        { valor: "mapa", rotulo: "Mapa" },
        { valor: "tabela", rotulo: "Tabela comparativa" },
      ]}
    />
  );
  const anoComparado = semAbertura ? null : (painel?.ano_comparacao ?? null);

  if (forma === "tabela") {
    return (
      <div className="grid min-w-0 gap-3">
        {alternador}
        <section aria-label="Tabela comparativa" aria-busy={carregando} className={cn(CARTAO, "min-w-0")}>
          {carregando ? (
            <Carregando>
              <Esqueleto className="h-96 w-full" />
            </Carregando>
          ) : (
            <>
              {/* `scroll-mt`: o topo fixo do app não cobre o resumo quando a página rola até ele. */}
              <div ref={resumoDaTabela} className="scroll-mt-20">
                {inspecao}
              </div>
              {nivel === "bairro" && (
                <div className="mb-3 flex flex-wrap gap-1.5">
                  {voltarEstado}
                  <Button variante="secundaria" tamanho="compacto" onClick={() => verEscolas(cidade)}>
                    <Building2 aria-hidden="true" focusable="false" size={14} />
                    Locais de votação
                  </Button>
                </div>
              )}
              <TabelaComparativa
                itens={comparativas}
                unidade={nivel === "bairro" ? "Bairro" : "Município"}
                ano={painel?.ano}
                anoComparacao={anoComparado}
                aviso={
                  semAbertura && painel?.ano_comparacao
                    ? `${faltaAbertura}. As colunas ${painel.ano_comparacao}, Δ e Δ % acendem sozinhas quando a equipe técnica carregar a base de locais dessa eleição.`
                    : null
                }
                total={rec?.total_votos ?? linhas.reduce((s, l) => s + l.votos, 0)}
                busca={busca}
                aoBuscar={setBusca}
                selecionadoId={selecionado}
                aoSelecionar={selecionarNoRanking}
              />
              <p data-fonte className="m-0 mt-3 text-xs text-texto-fraco tabular-nums">
                {fonteEleitoral(pronto ? painel : null)}
              </p>
              {pronto && <Conferencia nivel={nivel} painel={painel} linhas={linhas} particao={particao} nomeCidade={nomeCidade} />}
            </>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="grid min-w-0 gap-3">
    {alternador}
    <section aria-label="Mapa territorial" aria-busy={carregando} className="grid gap-4 lg:grid-cols-[minmax(20rem,26rem)_minmax(0,1fr)]">
      <div className={cn(CARTAO, "flex min-w-0 flex-col gap-3")}>
        <label className="relative block">
          <span className="sr-only">Buscar no ranking</span>
          <Search aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-texto-fraco" />
          <input
            type="search"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder={nivel === "bairro" ? "Buscar bairro" : "Buscar município"}
            className="h-9 w-full rounded-campo border border-borda-campo bg-superficie pr-2 pl-8 text-sm text-texto placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
          />
        </label>
        {nivel === "bairro" && semAbertura && painel?.ano_comparacao && (
          <p data-sem-comparado className="m-0 text-xs text-texto-fraco tabular-nums">
            Sem dados de bairro em {anosQueFaltam.join(" e ")}
          </p>
        )}
        {consulta !== "" && focoEfetivo !== "todos" && (
          <p data-busca-em-todas role="status" className="m-0 text-xs text-texto-fraco">
            A busca considera todas as praças, não só o foco.
          </p>
        )}
        {carregando ? (
          <Esqueleto className="h-64 w-full" />
        ) : (
          <ListaRanking
            comAbsoluto={nivel === "bairro"}
            itens={naLista}
            maximo={maximo}
            selecionadoId={selecionado}
            aoSelecionar={selecionarNoRanking}
            rotulo={nivel === "bairro" ? `Ranking de bairros de ${nomeCidade}` : "Ranking de municípios"}
          />
        )}
      </div>

      <div className={cn(CARTAO, "min-w-0")}>
        {carregando ? (
          <Carregando>
            <Esqueleto className="h-96 w-full" />
          </Carregando>
        ) : (
          <>
            <div ref={topoDoMapa} className="scroll-mt-20">{inspecao}</div>
            {praca === null && <p className="m-0 mb-2 text-xs text-texto-fraco">Clique numa área do mapa ou na lista para ver o resumo.</p>}
            <div className="mb-2">
              <Chips<Foco>
                rotulo="Foco"
                valor={focoEfetivo}
                aoMudar={setFoco}
                opcoes={[
                  ["todos", "Todos"],
                  ["top", `Top ${TOPO_AREAS} mais votados`],
                  ["menos", "Menos votados"],
                  ...(temDelta ? ([["alta", "Maior alta"], ["queda", "Em queda"]] as const) : []),
                ]}
              />
            </div>
            <div role="group" aria-label="Camada do mapa" className="mb-3 flex flex-wrap items-center gap-1.5">
              <Layers aria-hidden="true" focusable="false" size={15} className="text-texto-fraco" />
              {CAMADAS.map((c) => {
                const botao = (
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
                );
                return c.valor === "delta" && motivoSemDelta !== undefined ? (
                  <Dica key={c.valor} content={motivoSemDelta} focavel>
                    {botao}
                  </Dica>
                ) : (
                  botao
                );
              })}
            </div>

            {nivel === "municipio" && (
              <MapaEstadoEleitoral linhas={linhas} cores={cores} presenca={presenca} selecionadoId={selecionado} aoSelecionar={setSelecionado} rodape={rodape} destaque={destaque} enquadrar={enquadrarArea} />
            )}
            {nivel === "bairro" && capital && particao && (
              <MapaBairrosRio
                bairros={particao.noMapa}
                cores={cores}
                selecionadoId={selecionadoNoMapa}
                aoSelecionar={setSelecionado}
                rodape={rodape}
                destaque={destaque}
                enquadrar={enquadrarArea}
                acoes={
                  <>
                    {voltarEstado}
                    <Button variante="secundaria" tamanho="compacto" onClick={() => verEscolas(RIO)}>
                      <Building2 aria-hidden="true" focusable="false" size={14} />
                      Locais de votação
                    </Button>
                  </>
                }
              />
            )}
            {nivel === "bairro" && !capital && (
              <div data-sem-malha className="grid gap-3">
                <Alert variante="neutro">
                  A malha vetorial de bairros cobre só a Capital. Para <strong>{nomeCidade}</strong>, o ranking de bairros está ao lado.
                </Alert>
                <div className="flex flex-wrap gap-1.5">
                  {voltarEstado}
                  <Button variante="secundaria" tamanho="compacto" onClick={() => verEscolas(cidade)}>
                    <Building2 aria-hidden="true" focusable="false" size={14} />
                    Locais de votação
                  </Button>
                </div>
                <p data-fonte className="m-0 text-xs text-texto-fraco tabular-nums">
                  {fonte}
                </p>
              </div>
            )}
            {pronto && <Conferencia nivel={nivel} painel={painel} linhas={linhas} particao={particao} nomeCidade={nomeCidade} />}
          </>
        )}
      </div>
    </section>
    </div>
  );
}

const AMOSTRAS: Record<"votos" | "delta", readonly (readonly ["votos" | "alta" | "queda" | "selecionada", string])[]> = {
  votos: [["votos", "Tamanho = votos"], ["selecionada", "Escola selecionada"]],
  delta: [["alta", "Cresceu"], ["queda", "Caiu"], ["selecionada", "Escola selecionada"]],
};

/** Legenda compacta dos pinos (a malha de fundo é só referência). */
function LegendaPinos({ recorte }: { recorte: RecortePinos }) {
  const itens = AMOSTRAS[recorte === "alta" || recorte === "queda" ? "delta" : "votos"].filter(([tom]) => !(recorte === "alta" && tom === "queda") && !(recorte === "queda" && tom === "alta"));
  return (
    <ul aria-label="Legenda dos pinos" data-legenda-pinos className="m-0 mt-2 flex list-none flex-wrap items-center gap-3 p-0 text-xs text-texto">
      {itens.map(([tom, texto]) => (
        <li key={tom} className="inline-flex items-center gap-1.5">
          <svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" className="size-4 shrink-0">
            <circle cx="8" cy="8" r="5.5" data-tom={tom} className={tom === "selecionada" ? "fill-marca-ouro stroke-marca-azul" : "mapa-amostra-pino"} strokeWidth={tom === "selecionada" ? 2.5 : 1} />
          </svg>
          {texto}
        </li>
      ))}
    </ul>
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
