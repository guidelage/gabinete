import { Database, MapPinned, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { nomeMunicipioRj } from "../atende/municipios-rj";
import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { SegmentedControl } from "../components/ui/segmented-control";
import { useAvisos } from "../components/ui/toast";
import { Dica } from "../components/ui/Dica";
import { mensagemDeErro } from "../mesa/regras";
import { BarraEleitoral } from "./BarraEleitoral";
import { BasesCarregadas } from "./BasesCarregadas";
import {
  criarClienteEleitoral,
  fonteEleitoral,
  type Base,
  type ClienteEleitoral,
  type FiltrosPainel,
  type LinhaPainel,
  type NivelPainel,
  type PainelEleitoral,
  type RecorteExportacao,
  type VisaoExportacao,
  urlExportarEleitoral,
} from "./eleitoral-api";
import { EvolucaoEleitoral } from "./EvolucaoEleitoral";
import { comSinal, numero, percentual, TabelaVotoPresenca } from "./graficos-eleitorais";
import { mensagemApagarBase } from "./bases-regras";
import { ExportarEleitoral } from "./ExportarEleitoral";
import { PainelTerritorial, RIO } from "./PainelTerritorial";

const CARTAO = "rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao";

/** Valor textual longo (nome de escola) vira 2 linhas no máximo, com o texto inteiro na dica (hover e foco). */
const LIMITE_TEXTO_CURTO = 14;

function Kpi({ rotulo, valor, detalhe, carregando, filete }: { rotulo: string; valor: string; detalhe: string; carregando: boolean; filete: string }) {
  const longo = valor.length > LIMITE_TEXTO_CURTO && /\D/.test(valor.replace(/[.\s]/g, ""));
  return (
    <div className={`flex flex-col justify-between gap-3 rounded-painel border border-t-[3px] border-borda-cartao bg-cartao p-4 text-texto shadow-cartao ${filete}`}>
      <span className="etiqueta text-texto-fraco">{rotulo}</span>
      {carregando ? (
        <Esqueleto className="h-9 w-24" />
      ) : longo ? (
        <Dica content={valor} className="block min-w-0">
          <span
            tabIndex={0}
            data-valor-longo
            className="line-clamp-2 min-h-[2.5rem] rounded-campo font-display text-base leading-snug font-extrabold break-words focus-visible:outline-2 focus-visible:outline-foco"
          >
            {valor}
          </span>
        </Dica>
      ) : (
        <span className="font-display text-3xl leading-none font-extrabold tabular-nums">{valor}</span>
      )}
      <span className="text-xs text-texto-fraco tabular-nums">{carregando ? "Carregando…" : detalhe}</span>
    </div>
  );
}

type SubAba = "mapa" | "presenca" | "evolucao" | "bases";
const MAX_PAGINAS_LOCAIS = 10; // 5.000 locais: cobre qualquer estado; o servidor entrega 500 por página
const LIMITE_PAGINA = 500;

/**
 * O painel dos filtros pedidos. No nível Local a API entrega 500 por página, e a tabela e a soma precisam de todos, não só
 * dos 500 maiores. `sinal` abortado (os filtros mudaram) interrompe as páginas que faltam.
 */
async function buscarPainel(api: ClienteEleitoral, filtros: FiltrosPainel, sinal: AbortSignal): Promise<{ painel: PainelEleitoral | null; falha: string | null }> {
  const r = await api.painel(filtros, sinal);
  if (!r.ok) return { painel: null, falha: r.status === 403 ? "Só chefia, deputado, Mobilização e Articulação veem a votação." : mensagemDeErro(r) };
  const dados = r.dados;
  if (filtros.nivel !== "local" || !dados.linhas || !dados.paginacao || dados.paginacao.total <= dados.linhas.length) return { painel: dados, falha: null };
  const todas = [...dados.linhas];
  const paginas = Math.min(MAX_PAGINAS_LOCAIS, Math.ceil(dados.paginacao.total / LIMITE_PAGINA));
  for (let p = 2; p <= paginas && !sinal.aborted; p += 1) {
    const mais = await api.painel({ ...filtros, pagina: p }, sinal);
    // Página que falhou não vira lista menor com cara de completa: sem todas as escolas, a tela mostra o erro.
    if (!mais.ok || !mais.dados.linhas) {
      const motivo = mais.ok ? "A resposta do servidor veio incompleta." : mensagemDeErro(mais);
      return { painel: null, falha: `Não foi possível carregar todos os locais de votação. ${motivo}` };
    }
    todas.push(...mais.dados.linhas);
  }
  return { painel: { ...dados, linhas: todas }, falha: null };
}

function EstadoVazio({ titulo, children, acao }: { titulo: string; children: React.ReactNode; acao?: React.ReactNode }) {
  return (
    <section aria-label={titulo} className={`${CARTAO} grid gap-2`}>
      <h3 className="m-0 font-display text-base font-extrabold text-texto">{titulo}</h3>
      <p className="m-0 max-w-prose text-sm text-texto-fraco">{children}</p>
      {acao !== undefined && <div className="flex flex-wrap gap-2">{acao}</div>}
    </section>
  );
}

/**
 * Aba "Eleitoral (TSE)" do Território, em quatro seções: Mapa & Ranking, Voto × Presença, Evolução e Bases carregadas. Só totais
 * públicos do TSE e contagens do CRM30 e do Disk30/Flow30. Nada de card vazio: seção sem dado explica o que falta.
 */
export function AbaEleitoral({ cliente }: { cliente?: ClienteEleitoral }) {
  const api = useMemo(() => cliente ?? criarClienteEleitoral(), [cliente]);
  const { avisar } = useAvisos();
  const [aba, setAba] = useState<SubAba>("mapa");
  const [nivel, setNivel] = useState<NivelPainel>("municipio");
  const [cidade, setCidade] = useState(RIO);
  const [ano, setAno] = useState<number | null>(null);
  // `null` = a eleição anterior (padrão do servidor); "nenhuma" = a pessoa desligou a comparação.
  const [comparacao, setComparacao] = useState<number | "nenhuma" | null>(null);
  const [candidato, setCandidato] = useState<string | null>(null);
  const [resposta, setResposta] = useState<{ chave: string; painel: PainelEleitoral | null; falha: string | null } | null>(null);
  const [ultimo, setUltimo] = useState<PainelEleitoral | null>(null); // só para os seletores não sumirem enquanto carrega
  // `null` = a visão ativa não está montada (ou ainda não disse o que filtrou): não há o que exportar.
  const [recorteExportacao, setRecorteExportacao] = useState<RecorteExportacao | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [bases, setBases] = useState<Base[] | null>(null);
  const [erroBases, setErroBases] = useState<string | null>(null);

  const filtros = useMemo<FiltrosPainel>(
    () => ({
      ano,
      ano_comparacao: typeof comparacao === "number" ? comparacao : null,
      comparar: comparacao !== "nenhuma",
      nivel,
      municipio_ibge: nivel === "municipio" ? null : cidade || null,
      candidato,
      limite: LIMITE_PAGINA,
    }),
    [ano, comparacao, nivel, cidade, candidato],
  );
  // A resposta só vale para os filtros que a pediram: trocou um filtro, a tela volta a "carregando" no mesmo instante.
  const chave = `${tentativa}:${JSON.stringify(filtros)}`;
  const atual = resposta?.chave === chave ? resposta : null;
  const carregando = atual === null;
  const painel = atual?.painel ?? null;
  const falha = atual?.falha ?? null;

  useEffect(() => {
    const controle = new AbortController();
    void buscarPainel(api, filtros, controle.signal).then((r) => {
      if (controle.signal.aborted) return;
      setResposta({ chave, ...r });
      if (r.painel) setUltimo(r.painel);
    });
    return () => controle.abort();
  }, [api, filtros, chave]);

  // Dossiê do bairro: as escolas do município com a mesma eleição, comparação e candidato da tela. A lista completa fica em
  // memória por município até um desses filtros (ou as bases) mudar; falha e busca interrompida não são guardadas.
  const buscarEscolas = useMemo(() => {
    const guardadas = new Map<string, readonly LinhaPainel[]>();
    const base = {
      ano,
      ano_comparacao: typeof comparacao === "number" ? comparacao : null,
      comparar: comparacao !== "nenhuma",
      nivel: "local" as const,
      candidato,
      limite: LIMITE_PAGINA,
    };
    return async (municipio: string, sinal: AbortSignal) => {
      const prontas = guardadas.get(municipio);
      if (prontas) return prontas;
      const r = await buscarPainel(api, { ...base, municipio_ibge: municipio }, sinal);
      if (!r.painel) return null;
      const linhas = r.painel.linhas ?? [];
      if (!sinal.aborted) guardadas.set(municipio, linhas);
      return linhas;
    };
    // `tentativa` não entra na consulta: só esvazia o que foi guardado (bases recarregadas).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, ano, comparacao, candidato, tentativa]);

  const carregarBases = useCallback(async () => {
    const r = await api.bases();
    if (!r.ok) {
      setErroBases(r.status === 403 ? "Só chefia, deputado, Mobilização e Articulação veem as bases." : mensagemDeErro(r));
      return;
    }
    setErroBases(null);
    setBases(r.dados.bases);
  }, [api]);
  useEffect(() => {
    void carregarBases();
  }, [carregarBases, tentativa]);

  const recarregar = () => setTentativa((n) => n + 1);
  const apagarBase = async (b: Base): Promise<string | null> => {
    const r = await api.apagarBase(b.ano, b.candidato, b.cargo);
    if (!r.ok) return mensagemApagarBase(r.codigo, r.status);
    avisar(`Base de ${b.candidato} (${b.ano}, ${b.cargo.replace(/_/g, " ")}) apagada: ${numero(r.dados.linhas_removidas)} linhas.`, "sucesso");
    recarregar();
    return null;
  };

  const comparacaoMostrada = comparacao === "nenhuma" ? null : (comparacao ?? ultimo?.ano_comparacao ?? null);
  const seletores =
    painel ??
    (ultimo && {
      ...ultimo,
      ano: ano ?? ultimo.ano,
      ano_comparacao: comparacaoMostrada,
      candidato: candidato ?? ultimo.candidato,
    });
  const k = painel?.kpis;
  const rec = painel?.reconciliacao;
  const nomeCidade = cidade ? (nomeMunicipioRj(cidade) ?? "") : "";
  const unidade = nivel === "bairro" ? "bairros" : nivel === "local" ? "locais" : "municípios";

  // O KPI principal é SEMPRE o total real do recorte; o nível Local só acrescenta quanto disso está em locais cadastrados.
  const totalVotos = rec?.total_votos ?? k?.total_votos;
  const noLocal = painel?.nivel === "local";
  const onde = cidade ? "no município" : "no estado";
  const detalheVotos = !painel?.ano
    ? "Sem votação"
    : noLocal && rec && k
      ? rec.locais_com_voto === 0
        ? `${numero(rec.total_votos)} ${onde} · 0 em locais cadastrados`
        : `${numero(k.total_votos)} em ${numero(rec.locais_com_voto)} locais`
      : `Eleição de ${painel.ano}${nivel !== "municipio" && nomeCidade ? ` · ${nomeCidade}` : ""}`;
  const soEm = painel?.comparacao_so_em?.join(", ");
  const detalheCrescimento = k?.crescimento
    ? `${percentual(k.crescimento.pct)} sobre ${painel?.ano_comparacao}${soEm ? ` · comparando só ${soEm}` : ""}`
    : comparacao === "nenhuma"
      ? "Sem comparação"
      : painel?.sem_disputa_em
        ? `Sem disputa em ${painel.sem_disputa_em}`
        : painel?.comparacao_sem_abertura
          ? `Sem abertura por ${painel.nivel === "local" ? "local" : "bairro"} para comparar`
          : "Sem eleição anterior";
  const naoCarregou = falha !== null ? "Não carregou" : null;

  // O recorte é da visão que o informou: trocar de seção, nível ou cidade o descarta, e a nova visão informa o seu.
  const mudarAba = (nova: SubAba) => {
    if (nova !== aba) setRecorteExportacao(null);
    setAba(nova);
  };
  const irParaBases = () => mudarAba("bases");
  const abrirBases = (
    <Button variante="secundaria" tamanho="compacto" onClick={irParaBases}>
      <Database aria-hidden="true" focusable="false" size={14} />
      Abrir Bases carregadas
    </Button>
  );
  const fonte = fonteEleitoral(painel);
  const navegar = (n: NivelPainel, c: string) => {
    const novaCidade = n === "municipio" ? cidade : c;
    if (n !== nivel || novaCidade !== cidade) setRecorteExportacao(null);
    setNivel(n);
    setCidade(novaCidade);
  };
  const temVotacao = painel !== null && !painel.vazio;
  const visaoExportada: VisaoExportacao | null = aba === "mapa" ? nivel : aba === "presenca" ? "voto_presenca" : null;
  const urlDeExportacao =
    visaoExportada !== null && recorteExportacao !== null && painel !== null && !painel.vazio
      ? (formato: "xlsx" | "csv") => urlExportarEleitoral(formato, visaoExportada, painel, cidade, recorteExportacao)
      : null;
  const doisAnos = (painel?.anos_disponiveis.length ?? 0) >= 2;

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-col gap-3 border-b border-borda pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="m-0 font-display text-xl font-extrabold tracking-tight text-texto">Votação do mandato (TSE)</h2>
            <p className="m-0 mt-1 text-sm text-texto-fraco">Só totais públicos por município, bairro e local de votação: nenhum dado de eleitor.</p>
          </div>
          {visaoExportada !== null && <ExportarEleitoral cliente={api} urlDe={urlDeExportacao} />}
        </div>
        <SegmentedControl<SubAba>
          rotulo="Seções do Eleitoral"
          valor={aba}
          aoMudar={mudarAba}
          opcoes={[
            { valor: "mapa", rotulo: "Mapa & Ranking" },
            { valor: "presenca", rotulo: "Voto × Presença" },
            { valor: "evolucao", rotulo: "Evolução" },
            { valor: "bases", rotulo: "Bases carregadas", ...(bases !== null ? { contador: bases.length } : {}) },
          ]}
        />
        {aba !== "bases" && (
          <BarraEleitoral
            seletores={seletores}
            nivel={nivel}
            cidade={cidade}
            cidadePadrao={RIO}
            aoNavegar={navegar}
            aoMudarAno={setAno}
            aoMudarComparacao={(a) => setComparacao(a ?? "nenhuma")}
            aoMudarCandidato={setCandidato}
          />
        )}
      </header>

      {falha !== null && aba !== "bases" && (
        <Alert
          variante="perigo"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={recarregar}>
              Tentar de novo
            </Button>
          }
        >
          {falha}
        </Alert>
      )}

      {aba === "mapa" && (
        <>
          {painel?.vazio === true && (
            <Alert variante="neutro" acoes={abrirBases}>
              Nenhuma votação carregada ainda{nivel !== "municipio" ? " para este recorte" : ""}. A equipe técnica faz a carga dos arquivos do TSE; o inventário está em <strong>Bases carregadas</strong>.
            </Alert>
          )}
          <section aria-label="Indicadores eleitorais" aria-busy={carregando}>
            <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4">
              <Kpi filete="border-t-marca-azul" rotulo="Votos no ano" carregando={carregando} valor={totalVotos !== undefined ? numero(totalVotos) : "—"} detalhe={naoCarregou ?? detalheVotos} />
              <Kpi filete="border-t-marca-verde" rotulo="Maior praça" carregando={carregando} valor={k?.maior_praca?.nome ?? "—"} detalhe={naoCarregou ?? (k?.maior_praca ? `${numero(k.maior_praca.votos)} votos · ${percentual(k.maior_praca.pct)}` : "Sem votação")} />
              <Kpi filete="border-t-marca-ouro" rotulo="Crescimento vs. anterior" carregando={carregando} valor={k?.crescimento ? comSinal(k.crescimento.absoluto) : "—"} detalhe={naoCarregou ?? detalheCrescimento} />
              <Kpi filete="border-t-marca-azul" rotulo="Concentração Top 10" carregando={carregando} valor={k ? percentual(k.concentracao_top10) : "—"} detalhe={naoCarregou ?? (k ? `${numero(k.total_pracas)} ${unidade} com voto` : "Sem votação")} />
            </div>
          </section>

          {(painel?.vazio !== true || nivel !== "municipio") && falha === null && (
            <PainelTerritorial
              painel={painel}
              carregando={carregando}
              nivel={nivel}
              cidade={cidade}
              aoNavegar={navegar}
              aoVerBases={irParaBases}
              aoMudarRecorte={setRecorteExportacao}
              buscarEscolas={buscarEscolas}
            />
          )}
        </>
      )}

      {aba === "presenca" &&
        (carregando ? (
          <Carregando>
            <Esqueleto className="h-48 w-full" />
          </Carregando>
        ) : falha !== null ? null : painel?.cruzamento ? (
          <>
            <PresencaTabela linhas={painel.cruzamento.linhas} aoMudarRecorte={setRecorteExportacao} />
            <p data-fonte className="m-0 text-xs text-texto-fraco tabular-nums">
              {fonte} · CRM30 e Disk30/Flow30: contagens atuais por município
            </p>
          </>
        ) : temVotacao ? (
          <EstadoVazio
            titulo="Voto × Presença do Gabinete"
            acao={
              <Button
                variante="primaria"
                tamanho="compacto"
                onClick={() => navegar("municipio", cidade)}
              >
                <MapPinned aria-hidden="true" focusable="false" size={14} />
                Ver por município
              </Button>
            }
          >
            O cruzamento com o CRM30 e o Disk30/Flow30 é por município. Volte ao nível Município para ver a tabela.
          </EstadoVazio>
        ) : (
          <EstadoVazio titulo="Voto × Presença do Gabinete" acao={abrirBases}>
            Sem votação carregada não há o que cruzar com o CRM30 e o Disk30/Flow30.
          </EstadoVazio>
        ))}

      {aba === "evolucao" &&
        (carregando ? (
          <Carregando>
            <Esqueleto className="h-48 w-full" />
          </Carregando>
        ) : falha !== null ? null : temVotacao && doisAnos && painel.trajetoria && painel.mapa_de_calor ? (
          <>
            <EvolucaoEleitoral api={api} painel={painel} />
            <p data-fonte className="m-0 text-xs text-texto-fraco tabular-nums">
              {fonte}
            </p>
          </>
        ) : (
          <EstadoVazio titulo="Evolução entre eleições" acao={abrirBases}>
            {temVotacao
              ? "A evolução compara pelo menos duas eleições do mesmo candidato. Quando a equipe técnica carregar outro ano, aparecem o crescimento, a trajetória e o mapa de calor."
              : "Sem votação carregada ainda. A evolução aparece com pelo menos duas eleições."}
          </EstadoVazio>
        ))}

      {aba === "bases" && (
        <BasesCarregadas bases={bases} carregando={bases === null} erro={erroBases} aoApagar={apagarBase} aoTentarDeNovo={recarregar} />
      )}

    </div>
  );
}

/** Voto × Presença com busca por município e ordenação (votos, leads, demandas). */
function PresencaTabela({ linhas, aoMudarRecorte }: { linhas: NonNullable<PainelEleitoral["cruzamento"]>["linhas"]; aoMudarRecorte: (r: RecorteExportacao) => void }) {
  const [busca, setBusca] = useState("");
  useEffect(() => aoMudarRecorte({ busca }), [busca, aoMudarRecorte]);
  const [ordem, setOrdem] = useState<"votos" | "leads" | "demandas" | "nome">("votos");
  const filtradas = useMemo(() => {
    const q = busca.trim().toLocaleLowerCase("pt-BR");
    const base = q === "" ? [...linhas] : linhas.filter((l) => l.nome.toLocaleLowerCase("pt-BR").includes(q));
    return base.sort((a, b) => (ordem === "nome" ? a.nome.localeCompare(b.nome, "pt-BR") : b[ordem] - a[ordem]));
  }, [linhas, busca, ordem]);
  return (
    <section aria-label="Voto × Presença do Gabinete" className={CARTAO}>
      <h3 className="m-0 mb-1 font-display text-base font-extrabold text-texto">Voto × Presença do Gabinete</h3>
      <p className="m-0 mb-3 text-xs text-texto-fraco">
        Votos TSE cruzados com leads do CRM30 e demandas do Disk30/Flow30 por município. A leitura usa as medianas do estado: nada é inventado.
      </p>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <label className="relative block min-w-[14rem] flex-1">
          <span className="sr-only">Buscar município</span>
          <Search aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-texto-fraco" />
          <input
            type="search"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar município"
            className="h-9 w-full rounded-campo border border-borda-campo bg-superficie pr-2 pl-8 text-sm text-texto placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
          />
        </label>
        <SegmentedControl<"votos" | "leads" | "demandas" | "nome">
          rotulo="Ordenar por"
          valor={ordem}
          aoMudar={setOrdem}
          opcoes={[
            { valor: "votos", rotulo: "Votos" },
            { valor: "leads", rotulo: "Leads" },
            { valor: "demandas", rotulo: "Demandas" },
            { valor: "nome", rotulo: "A–Z" },
          ]}
        />
      </div>
      {filtradas.length === 0 ? <p className="m-0 text-sm text-texto-fraco">Nenhum município para essa busca.</p> : <TabelaVotoPresenca linhas={filtradas} />}
    </section>
  );
}
