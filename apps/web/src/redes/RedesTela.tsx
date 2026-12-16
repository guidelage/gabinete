import { FileUp, Plus, Rss, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Esqueleto } from "../components/ui/esqueleto";
import { MenuExportar } from "../components/ui/menu-exportar";
import { SegmentedControl } from "../components/ui/segmented-control";
import { urlExportarRedes } from "../lib/exportar";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { NOME_REDE, PERIODOS, REDES, type ClienteRedes, type Cockpit, type Periodo, type Rede } from "./api";
import { AbaConcorrentes } from "./AbaConcorrentes";
import { AbaIa } from "./AbaIa";
import { AbaImprensa } from "./AbaImprensa";
import type { ClienteImprensa } from "./imprensa-api";
import { AbaRadar } from "./AbaRadar";
import { AbaVideos } from "./AbaVideos";
import { dataHoraBr } from "./formato";
import { GerirFontesDialogo, GerirPerfisDialogo } from "./GerirMonitoramento";
import { criarClienteGestao } from "./gestao";
import { criarClienteInteligencia, type ClienteInteligencia } from "./inteligencia";
import { ImportarInstagram } from "./ImportarInstagram";
import { criarClienteImportacao, type ClienteImportacao } from "./importar";
import { KpisRedes, type VisaoDoCockpit } from "./KpisRedes";
import { RankingPublicacoes } from "./RankingPublicacoes";
import { RegistrarDialogo } from "./RegistrarDialogo";
import { ResumoPerfis } from "./ResumoPerfis";
import { TabelaRedes } from "./TabelaRedes";

type FiltroRede = Rede | "todas";

/** A visão dos KPIs: o consolidado ("Todas") ou os números de uma rede só, todos vindos da API (nada recalculado). */
export function visaoDoCockpit(cockpit: Cockpit, rede: FiltroRede): VisaoDoCockpit {
  if (rede === "todas") {
    const fonte = cockpit.total.fonte_metricas ?? "diaria";
    return { ...cockpit.total, fonte, seriePublica: cockpit.total.serie_publica ?? [], comDados: cockpit.atualizado_em !== null || fonte === "publicas" };
  }
  const canal = cockpit.canais.find((c) => c.rede === rede);
  if (canal === undefined) return { ...cockpit.total, comDados: false };
  const fonte = canal.fonte_metricas ?? "diaria";
  return { ...canal, fonte, seriePublica: canal.serie_publica ?? [], comDados: canal.ultimo_dia !== null || fonte === "publicas" };
}

/** Estado vazio honesto: sem dado real nenhum número é mostrado (nada é inventado nem de exemplo). */
export const TEXTO_SEM_DADOS_REAIS = "Sem dados reais ainda — importe um CSV ou registre uma coleta";

const ROTULO_PERIODO = (p: Periodo): string => (p === "todos" ? "Todo o histórico" : `${p} dias`);

function VisaoGeral({ cliente, importacao }: { cliente: ClienteRedes; importacao?: ClienteImportacao }) {
  const clienteImportacao = useMemo(() => importacao ?? criarClienteImportacao(), [importacao]);
  const [importando, setImportando] = useState(false);
  const [dias, setDias] = useState<Periodo>(30);
  const [rede, setRede] = useState<FiltroRede>("todas");
  const [cockpit, setCockpit] = useState<Cockpit | null>(null);
  const [falha, setFalha] = useState<Pick<Falha, "status" | "codigo"> | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [registrando, setRegistrando] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const sequencia = useRef(0);

  useEffect(() => {
    const controle = new AbortController();
    const minha = ++sequencia.current;
    setCarregando(true);
    void cliente.cockpit(dias, controle.signal).then((r) => {
      // Resposta de um período que já foi trocado nunca sobrescreve o atual (corrida).
      if (controle.signal.aborted || minha !== sequencia.current) return;
      setCarregando(false);
      if (r.ok) {
        setCockpit(r.dados);
        setFalha(null);
      } else setFalha(r);
    });
    return () => controle.abort();
  }, [cliente, dias, tentativa]);

  const recarregar = useCallback(() => setTentativa((n) => n + 1), []);
  const visao = useMemo(() => (cockpit === null ? null : visaoDoCockpit(cockpit, rede)), [cockpit, rede]);
  const semNada = cockpit !== null && cockpit.atualizado_em === null && cockpit.ranking.length === 0;

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="etiqueta m-0 text-texto-fraco">Base30 · Comunicação</p>
          <h1 className="m-0 mt-1.5 font-display text-2xl font-extrabold tracking-tight text-texto sm:text-3xl">Redes do mandato</h1>
          <p className="m-0 mt-1 text-sm text-texto-fraco">
            {cockpit?.atualizado_em ? `Atualizado em ${dataHoraBr(cockpit.atualizado_em)}` : "Instagram, TikTok, YouTube e X, com os números que a equipe registrou."}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <SegmentedControl<`${Periodo}`>
            rotulo="Período"
            valor={`${dias}`}
            aoMudar={(v) => setDias(v === "todos" ? "todos" : (Number(v) as Periodo))}
            opcoes={PERIODOS.map((p) => ({ valor: `${p}` as `${Periodo}`, rotulo: ROTULO_PERIODO(p) }))}
          />
          <MenuExportar
            urls={{
              csv: urlExportarRedes("csv", dias, rede === "todas" ? null : rede),
              pdf: urlExportarRedes("pdf", dias, rede === "todas" ? null : rede),
              pptx: urlExportarRedes("pptx", dias, rede === "todas" ? null : rede),
            }}
          />
          {cockpit?.pode_escrever === true && (
            <Button variante="secundaria" onClick={() => setImportando(true)}>
              <FileUp aria-hidden="true" focusable="false" size={16} />
              Importar CSV (Instagram)
            </Button>
          )}
          {cockpit?.pode_escrever === true && (
            <Button variante="primaria" onClick={() => setRegistrando(true)}>
              <Plus aria-hidden="true" focusable="false" size={16} />
              Registrar métricas / post
            </Button>
          )}
        </div>
      </header>

      <SegmentedControl<FiltroRede>
        rotulo="Filtrar por rede"
        valor={rede}
        aoMudar={setRede}
        opcoes={[{ valor: "todas", rotulo: "Todas" }, ...REDES.map((r) => ({ valor: r, rotulo: NOME_REDE[r] }))]}
      />

      {falha !== null && (
        <Alert variante="perigo" acoes={<Button variante="secundaria" tamanho="compacto" onClick={recarregar}>Tentar de novo</Button>}>
          {mensagemDeErro(falha)}
        </Alert>
      )}

      {cockpit === null || visao === null ? (
        falha === null && (
          <div aria-busy="true" className="space-y-3">
            <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Esqueleto key={i} className="h-32 w-full" />
              ))}
            </div>
            <Esqueleto className="h-64 w-full" />
          </div>
        )
      ) : (
        <div aria-busy={carregando} data-carregando={carregando} className="space-y-5">
          {(semNada || !visao.comDados) && (
            <Alert variante="neutro">
              <span data-vazio-redes>
                {rede === "todas" || semNada ? "" : `${NOME_REDE[rede]}: `}
                {TEXTO_SEM_DADOS_REAIS}
                {cockpit.pode_escrever ? "." : ". Peça à equipe de Comunicação."}
              </span>
            </Alert>
          )}
          <KpisRedes visao={visao} />
          <ResumoPerfis canais={cockpit.canais} rede={rede} />
          <TabelaRedes cockpit={cockpit} />
          <RankingPublicacoes itens={cockpit.ranking} rede={rede} />
        </div>
      )}

      {importando && (
        <ImportarInstagram aberto aoFechar={() => setImportando(false)} cliente={clienteImportacao} aoImportar={recarregar} />
      )}
      <RegistrarDialogo aberto={registrando} aoFechar={() => setRegistrando(false)} cliente={cliente} aoRegistrar={recarregar} />
    </div>
  );
}

export const ABAS_REDES = ["visao", "concorrentes", "videos", "radar", "imprensa", "ia"] as const;
export type AbaRedes = (typeof ABAS_REDES)[number];
const ROTULO_ABA: Record<AbaRedes, string> = {
  visao: "Visão geral",
  concorrentes: "Concorrentes",
  videos: "Vídeos & Roteiros",
  radar: "Radar de pautas",
  imprensa: "Imprensa",
  ia: "Consultar IA",
};

/** O selo da coleta automática: quando foi a última e, sem nenhuma, diz isso (nada de data inventada). */
export function SeloUltimaColeta({ cliente }: { cliente: ClienteInteligencia }) {
  const [estado, setEstado] = useState<"carregando" | "falhou" | string | null>("carregando");
  useEffect(() => {
    const controle = new AbortController();
    void cliente.comparativo("30", controle.signal).then((r) => {
      if (controle.signal.aborted) return;
      setEstado(r.ok ? r.dados.ultima_coleta : "falhou");
    });
    return () => controle.abort();
  }, [cliente]);
  if (estado === "carregando" || estado === "falhou") return null;
  return (
    <p className="m-0 text-sm text-texto-fraco" data-selo-coleta>
      {estado === null ? "Nenhuma coleta automática ainda" : `Última coleta automática: ${dataHoraBr(estado)}`}
    </p>
  );
}

/** Redes do mandato em 6 abas: o cockpit (visão geral) e a Inteligência de Comunicação (PR #60). */
export function RedesTela({
  cliente,
  importacao,
  inteligencia,
  imprensa,
}: {
  cliente: ClienteRedes;
  importacao?: ClienteImportacao;
  inteligencia?: ClienteInteligencia;
  imprensa?: ClienteImprensa;
}) {
  const clienteInteligencia = useMemo(() => inteligencia ?? criarClienteInteligencia(), [inteligencia]);
  const clienteGestao = useMemo(() => criarClienteGestao(), []);
  const [aba, setAba] = useState<AbaRedes>("visao");
  const [gerindo, setGerindo] = useState<"perfis" | "fontes" | null>(null);
  const [versaoGestao, setVersaoGestao] = useState(0);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl<AbaRedes>
          rotulo="Seções de Redes"
          valor={aba}
          aoMudar={setAba}
          opcoes={ABAS_REDES.map((a) => ({ valor: a, rotulo: ROTULO_ABA[a] }))}
        />
        <div className="flex flex-wrap items-center gap-3">
          <SeloUltimaColeta cliente={clienteInteligencia} />
          <Button variante="secundaria" tamanho="compacto" onClick={() => setGerindo("perfis")}>
            <Users aria-hidden="true" focusable="false" size={14} />
            Gerenciar perfis monitorados
          </Button>
          <Button variante="secundaria" tamanho="compacto" onClick={() => setGerindo("fontes")}>
            <Rss aria-hidden="true" focusable="false" size={14} />
            Gerenciar fontes do Radar
          </Button>
        </div>
      </div>
      {aba === "visao" && <VisaoGeral cliente={cliente} {...(importacao !== undefined ? { importacao } : {})} />}
      {aba === "concorrentes" && <AbaConcorrentes key={versaoGestao} cliente={clienteInteligencia} />}
      {aba === "videos" && <AbaVideos cliente={clienteInteligencia} />}
      {aba === "radar" && <AbaRadar key={versaoGestao} cliente={clienteInteligencia} {...(imprensa !== undefined ? { imprensa } : {})} />}
      {aba === "imprensa" && <AbaImprensa {...(imprensa !== undefined ? { cliente: imprensa } : {})} />}
      <GerirPerfisDialogo aberto={gerindo === "perfis"} aoFechar={() => setGerindo(null)} cliente={clienteGestao} aoMudar={() => setVersaoGestao((n) => n + 1)} />
      <GerirFontesDialogo aberto={gerindo === "fontes"} aoFechar={() => setGerindo(null)} cliente={clienteGestao} aoMudar={() => setVersaoGestao((n) => n + 1)} />
      {aba === "ia" && <AbaIa cliente={clienteInteligencia} />}
    </div>
  );
}
