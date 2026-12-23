import { FileUp, LineChart, MapPinned, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { nomeMunicipioRj } from "../atende/municipios-rj";
import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { SegmentedControl } from "../components/ui/segmented-control";
import { useAvisos } from "../components/ui/toast";
import { Tooltip } from "../components/ui/Tooltip";
import { mensagemDeErro } from "../mesa/regras";
import { BasesCarregadas } from "./BasesCarregadas";
import {
  criarClienteEleitoral,
  type Base,
  type ClienteEleitoral,
  type NivelPainel,
  type PainelEleitoral,
} from "./eleitoral-api";
import { BarrasDivergentes, comSinal, MapaDeCalorEleitoral, numero, percentual, TabelaVotoPresenca, Trajetoria } from "./graficos-eleitorais";
import { ImportarDialogo } from "./ImportarDialogo";
import { mensagemImportacao } from "./importacao-regras";
import { PainelTerritorial, RIO } from "./PainelTerritorial";

const CARTAO = "rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao";

/** Valor textual longo (nome de escola) vira 2 linhas no máximo, com o texto inteiro na dica (hover e foco). */
const LIMITE_TEXTO_CURTO = 14;

function Kpi({ rotulo, valor, detalhe, carregando, filete }: { rotulo: string; valor: string; detalhe: string; carregando: boolean; filete: string }) {
  const longo = valor.length > LIMITE_TEXTO_CURTO && /\D/.test(valor.replace(/[.\s]/g, ""));
  return (
    <div className={`flex flex-col justify-between gap-3 rounded-painel border border-t-[3px] border-borda-cartao bg-cartao p-4 text-texto shadow-cartao ${filete}`}>
      <span className="flex items-center justify-between gap-2">
        <span className="etiqueta text-texto-fraco">{rotulo}</span>
        <Badge>TSE</Badge>
      </span>
      {carregando ? (
        <Esqueleto className="h-9 w-24" />
      ) : longo ? (
        <Tooltip content={valor} className="block min-w-0">
          <span
            tabIndex={0}
            data-valor-longo
            className="line-clamp-2 min-h-[2.5rem] rounded-campo font-display text-base leading-snug font-extrabold break-words focus-visible:outline-2 focus-visible:outline-foco"
          >
            {valor}
          </span>
        </Tooltip>
      ) : (
        <span className="font-display text-3xl leading-none font-extrabold tabular-nums">{valor}</span>
      )}
      <span className="text-xs text-texto-fraco tabular-nums">{detalhe}</span>
    </div>
  );
}

type SubAba = "mapa" | "presenca" | "evolucao" | "bases";
const MAX_PAGINAS_LOCAIS = 10; // 5.000 locais: cobre qualquer estado; o servidor entrega 500 por página
const LIMITE_PAGINA = 500;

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
  const [comparacao, setComparacao] = useState<number | null>(null);
  const [candidato, setCandidato] = useState<string | null>(null);
  const [painel, setPainel] = useState<PainelEleitoral | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [importando, setImportando] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [bases, setBases] = useState<Base[] | null>(null);
  const [erroBases, setErroBases] = useState<string | null>(null);
  const pedido = useRef(0);

  const carregar = useCallback(async () => {
    const meu = ++pedido.current;
    setCarregando(true);
    const filtros = { ano, ano_comparacao: comparacao, nivel, municipio_ibge: cidade || null, candidato, limite: LIMITE_PAGINA } as const;
    const r = await api.painel(filtros);
    if (meu !== pedido.current) return;
    if (!r.ok) {
      setCarregando(false);
      setFalha(r.status === 403 ? "Só chefia, deputado, Mobilização e Articulação veem a votação." : mensagemDeErro(r));
      return;
    }
    let dados = r.dados;
    // Os locais vêm em páginas de 500: a tabela e a soma precisam de todos, não só dos 500 maiores.
    if (nivel === "local" && dados.linhas && dados.paginacao && dados.paginacao.total > dados.linhas.length) {
      const todas = [...dados.linhas];
      const paginas = Math.min(MAX_PAGINAS_LOCAIS, Math.ceil(dados.paginacao.total / LIMITE_PAGINA));
      for (let p = 2; p <= paginas; p += 1) {
        const mais = await api.painel({ ...filtros, pagina: p });
        if (meu !== pedido.current) return;
        if (!mais.ok || !mais.dados.linhas) break;
        todas.push(...mais.dados.linhas);
      }
      dados = { ...dados, linhas: todas };
    }
    setCarregando(false);
    setFalha(null);
    setPainel(dados);
  }, [api, ano, comparacao, nivel, cidade, candidato]);
  useEffect(() => {
    void carregar();
  }, [carregar, tentativa]);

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
    const r = await api.apagarBase(b.ano, b.candidato);
    if (!r.ok) return mensagemImportacao(r.codigo, r.status);
    avisar(`Base de ${b.candidato} (${b.ano}) apagada: ${numero(r.dados.linhas_removidas)} linhas.`, "sucesso");
    recarregar();
    return null;
  };

  const primeira = painel === null && falha === null;
  const k = painel?.kpis;
  const rec = painel?.reconciliacao;
  const nomeCidade = cidade ? (nomeMunicipioRj(cidade) ?? "") : "";
  const unidade = nivel === "bairro" ? "bairros" : nivel === "local" ? "locais" : "municípios";
  const candidatosCadastrados = useMemo(() => [...new Set([...(bases ?? []).map((b) => b.candidato), ...(painel?.candidatos ?? [])])].sort((a, b) => a.localeCompare(b, "pt-BR")), [bases, painel]);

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

  const importar = () => setImportando(true);
  const temVotacao = painel !== null && !painel.vazio;
  const doisAnos = (painel?.anos_disponiveis.length ?? 0) >= 2;

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-col gap-3 border-b border-borda pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="etiqueta m-0 text-texto-fraco">Base30 · Território Eleitoral</p>
            <h2 className="m-0 mt-1 font-display text-xl font-extrabold tracking-tight text-texto">Votação do mandato (TSE)</h2>
            <p className="m-0 mt-1 text-sm text-texto-fraco">Só totais públicos por município, bairro e local de votação: nenhum dado de eleitor.</p>
          </div>
          <Button variante="primaria" onClick={importar}>
            <FileUp aria-hidden="true" focusable="false" size={16} />
            Importar votação
          </Button>
        </div>
        <SegmentedControl<SubAba>
          rotulo="Seções do Eleitoral"
          valor={aba}
          aoMudar={setAba}
          opcoes={[
            { valor: "mapa", rotulo: "Mapa & Ranking" },
            { valor: "presenca", rotulo: "Voto × Presença" },
            { valor: "evolucao", rotulo: "Evolução" },
            { valor: "bases", rotulo: "Bases carregadas", ...(bases !== null ? { contador: bases.length } : {}) },
          ]}
        />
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
            <Alert variante="neutro">
              Nenhuma votação importada ainda{nivel !== "municipio" ? " para este recorte" : ""}. Use <strong>Importar votação</strong> para carregar a planilha consolidada ou o arquivo do TSE.
            </Alert>
          )}
          <section aria-label="Indicadores eleitorais" aria-busy={carregando}>
            <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4">
              <Kpi filete="border-t-marca-azul" rotulo="Votos no ano" carregando={primeira} valor={totalVotos !== undefined ? numero(totalVotos) : "—"} detalhe={detalheVotos} />
              <Kpi filete="border-t-marca-verde" rotulo="Maior praça" carregando={primeira} valor={k?.maior_praca?.nome ?? "—"} detalhe={k?.maior_praca ? `${numero(k.maior_praca.votos)} votos · ${percentual(k.maior_praca.pct)}` : "Sem votação"} />
              <Kpi
                filete="border-t-marca-ouro"
                rotulo="Crescimento vs. anterior"
                carregando={primeira}
                valor={k?.crescimento ? comSinal(k.crescimento.absoluto) : "—"}
                detalhe={
                  k?.crescimento
                    ? `${percentual(k.crescimento.pct)} sobre ${painel?.ano_comparacao}`
                    : painel?.comparacao_sem_abertura
                      ? `Sem abertura por ${painel.nivel === "local" ? "local" : "bairro"} para comparar`
                      : "Sem eleição anterior"
                }
              />
              <Kpi filete="border-t-marca-azul" rotulo="Concentração Top 10" carregando={primeira} valor={k ? percentual(k.concentracao_top10) : "—"} detalhe={k ? `${numero(k.total_pracas)} ${unidade} com voto` : "Sem votação"} />
            </div>
          </section>

          {(painel?.vazio !== true || nivel !== "municipio") && falha === null && (
            <PainelTerritorial
              painel={painel?.nivel === nivel ? painel : null}
              carregando={carregando}
              nivel={nivel}
              cidade={cidade}
              aoNavegar={(n, c) => {
                setNivel(n);
                setCidade(n === "municipio" ? cidade : c);
              }}
              aoMudarAno={setAno}
              aoMudarComparacao={setComparacao}
              aoMudarCandidato={setCandidato}
              aoImportar={importar}
            />
          )}
          {primeira && (
            <Carregando>
              <Esqueleto className="h-64 w-full" />
            </Carregando>
          )}
        </>
      )}

      {aba === "presenca" &&
        (primeira ? (
          <Carregando>
            <Esqueleto className="h-48 w-full" />
          </Carregando>
        ) : painel?.cruzamento ? (
          <PresencaTabela linhas={painel.cruzamento.linhas} />
        ) : temVotacao ? (
          <EstadoVazio
            titulo="Voto × Presença do Gabinete"
            acao={
              <Button
                variante="primaria"
                tamanho="compacto"
                onClick={() => {
                  setNivel("municipio");
                }}
              >
                <MapPinned aria-hidden="true" focusable="false" size={14} />
                Ver por município
              </Button>
            }
          >
            O cruzamento com o CRM30 e o Disk30/Flow30 é por município. Volte ao nível Município para ver a tabela.
          </EstadoVazio>
        ) : (
          <EstadoVazio titulo="Voto × Presença do Gabinete" acao={<Button variante="primaria" tamanho="compacto" onClick={importar}>Importar votação</Button>}>
            Sem votação importada não há o que cruzar com o CRM30 e o Disk30/Flow30.
          </EstadoVazio>
        ))}

      {aba === "evolucao" &&
        (primeira ? (
          <Carregando>
            <Esqueleto className="h-48 w-full" />
          </Carregando>
        ) : temVotacao && doisAnos && painel.trajetoria && painel.mapa_de_calor ? (
          <div className="space-y-4">
            {painel.ano_comparacao != null && painel.crescimento && painel.crescimento.altas.length + painel.crescimento.quedas.length > 0 && (
              <section aria-label="Crescimento absoluto" className={CARTAO}>
                <h3 className="m-0 mb-1 font-display text-base font-extrabold text-texto">Crescimento absoluto</h3>
                <p className="m-0 mb-3 text-xs text-texto-fraco">{painel.ano_comparacao} → {painel.ano}: maiores altas e quedas.</p>
                <BarrasDivergentes altas={painel.crescimento.altas} quedas={painel.crescimento.quedas} rotulo="Variação de votos por praça" />
              </section>
            )}
            <section aria-label="Trajetória das top 6 praças" className={CARTAO}>
              <h3 className="m-0 mb-3 font-display text-base font-extrabold text-texto">Trajetória das top 6 praças</h3>
              <Trajetoria anos={painel.trajetoria.anos} linhas={painel.trajetoria.linhas} rotulo="Votos das seis maiores praças ao longo das eleições importadas" />
            </section>
            <section aria-label="Mapa de calor" className={CARTAO}>
              <h3 className="m-0 mb-3 font-display text-base font-extrabold text-texto">Mapa de calor (praça × ano)</h3>
              <MapaDeCalorEleitoral anos={painel.mapa_de_calor.anos} linhas={painel.mapa_de_calor.linhas} rotulo="Votos por praça e por eleição, com faixa de intensidade" />
            </section>
          </div>
        ) : (
          <EstadoVazio
            titulo="Evolução entre eleições"
            acao={
              <Button variante="primaria" tamanho="compacto" onClick={importar}>
                <LineChart aria-hidden="true" focusable="false" size={14} />
                Importar outra eleição
              </Button>
            }
          >
            {temVotacao
              ? "A evolução compara pelo menos duas eleições do mesmo candidato. Importe outro ano (planilha consolidada ou votacao_secao do TSE) para ver o crescimento, a trajetória e o mapa de calor."
              : "Sem votação importada ainda. Importe pelo menos duas eleições para acompanhar a evolução."}
          </EstadoVazio>
        ))}

      {aba === "bases" && (
        <BasesCarregadas bases={bases} carregando={bases === null} erro={erroBases} aoApagar={apagarBase} aoImportar={importar} aoTentarDeNovo={recarregar} />
      )}

      <ImportarDialogo aberto={importando} aoFechar={() => setImportando(false)} cliente={api} candidatosCadastrados={candidatosCadastrados} aoImportar={recarregar} />
    </div>
  );
}

/** Voto × Presença com busca por município e ordenação (votos, leads, demandas). */
function PresencaTabela({ linhas }: { linhas: NonNullable<PainelEleitoral["cruzamento"]>["linhas"] }) {
  const [busca, setBusca] = useState("");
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
