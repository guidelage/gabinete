import { FileDown, FileUp, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { nomeMunicipioRj } from "../atende/municipios-rj";
import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Select } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { SegmentedControl } from "../components/ui/segmented-control";
import { useAvisos } from "../components/ui/toast";
import { mensagemDeErro } from "../mesa/regras";
import {
  criarClienteEleitoral,
  MOTIVO_REJEICAO,
  URL_MODELO_CSV,
  type ClienteEleitoral,
  type NivelPainel,
  type PainelEleitoral,
  type ResumoArquivo,
} from "./eleitoral-api";
import { PainelTerritorial, RIO } from "./PainelTerritorial";
import { BarrasDivergentes, BarrasTop, comSinal, MapaDeCalorEleitoral, numero, percentual, TabelaVotoPresenca, Trajetoria } from "./graficos-eleitorais";

const CARTAO = "rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao";

function Kpi({ rotulo, valor, detalhe, carregando, filete }: { rotulo: string; valor: string; detalhe: string; carregando: boolean; filete: string }) {
  return (
    <div className={`flex flex-col justify-between gap-3 rounded-painel border border-t-[3px] border-borda-cartao bg-cartao p-4 text-texto shadow-cartao ${filete}`}>
      <span className="flex items-center justify-between gap-2">
        <span className="etiqueta text-texto-fraco">{rotulo}</span>
        <Badge>TSE</Badge>
      </span>
      {carregando ? <Esqueleto className="h-9 w-24" /> : <span className="font-display text-3xl leading-none font-extrabold tabular-nums">{valor}</span>}
      <span className="text-xs text-texto-fraco tabular-nums">{detalhe}</span>
    </div>
  );
}

type ModoImportacao = "planilha" | "tse";

const CAMPO_TEXTO =
  "h-9 w-full rounded-campo border border-borda-campo bg-superficie px-2.5 text-sm text-texto placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco";
const CAMPO_ARQUIVO =
  "block w-full cursor-pointer text-sm text-texto file:mr-3 file:cursor-pointer file:rounded-campo file:border file:border-borda-campo file:bg-superficie file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-texto";

/** Diálogo de importação v2: planilha consolidada (.xlsx/.csv) ou arquivo bruto do TSE (+ locais de votação), por multipart. */
function ImportarDialogo({
  aberto,
  aoFechar,
  cliente,
  anos,
  aoImportar,
}: {
  aberto: boolean;
  aoFechar: () => void;
  cliente: ClienteEleitoral;
  anos: number[];
  aoImportar: () => void;
}) {
  const { avisar } = useAvisos();
  const [modo, setModo] = useState<ModoImportacao>("planilha");
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [locais, setLocais] = useState<File | null>(null);
  const [cargo, setCargo] = useState("");
  const [ano, setAno] = useState("");
  const [candidato, setCandidato] = useState("");
  const [numeroCand, setNumeroCand] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [resumo, setResumo] = useState<ResumoArquivo | null>(null);
  const [anoApagar, setAnoApagar] = useState("");
  const [confirmando, setConfirmando] = useState(false);
  const entrada = useRef<HTMLInputElement>(null);
  const entradaLocais = useRef<HTMLInputElement>(null);

  const limpar = () => {
    setArquivo(null);
    setLocais(null);
    if (entrada.current) entrada.current.value = "";
    if (entradaLocais.current) entradaLocais.current.value = "";
  };
  const fechar = () => {
    limpar();
    setErro(null);
    setResumo(null);
    setConfirmando(false);
    aoFechar();
  };
  const enviar = async () => {
    if (arquivo === null) return;
    setOcupado(true);
    setErro(null);
    const r = await cliente.importarArquivo({
      arquivo,
      ...(modo === "tse" && locais ? { locais_votacao: locais } : {}),
      cargo,
      ano,
      candidato,
      ...(modo === "tse" ? { numero: numeroCand } : {}),
    });
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemImportacao(r.codigo, r.status));
      return;
    }
    setResumo(r.dados);
    limpar();
    if (r.dados.inseridos + r.dados.atualizados + r.dados.locais_inseridos + r.dados.locais_atualizados > 0) {
      avisar(`Votação importada: ${numero(r.dados.inseridos)} novas e ${numero(r.dados.atualizados)} atualizadas.`, "sucesso");
      aoImportar();
    }
  };
  const apagar = async () => {
    const alvo = Number(anoApagar);
    if (!alvo) return;
    setOcupado(true);
    const r = await cliente.apagarAno(alvo);
    setOcupado(false);
    setConfirmando(false);
    if (!r.ok) {
      setErro(r.status === 403 ? "Só a chefia e o deputado apagam uma carga." : mensagemDeErro(r));
      return;
    }
    avisar(`Carga de ${alvo} apagada (${numero(r.dados.linhas_removidas)} linhas).`, "sucesso");
    setAnoApagar("");
    aoImportar();
  };
  const escolher = (set: (f: File | null) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    set(e.target.files?.[0] ?? null);
    setResumo(null);
    setErro(null);
  };

  return (
    <Dialog
      aberto={aberto}
      aoFechar={fechar}
      titulo="Importar votação (TSE)"
      sobretitulo="Território Eleitoral"
      tamanho="largo"
      rodape={
        <>
          <Button variante="fantasma" onClick={fechar}>
            Fechar
          </Button>
          <Button variante="primaria" disabled={arquivo === null || ocupado} onClick={() => void enviar()}>
            {ocupado && arquivo !== null ? "Importando…" : "Importar"}
          </Button>
        </>
      }
    >
      <p className="m-0 mb-3 text-sm text-texto-fraco">
        Só votação agregada pública do TSE (total de votos por município, bairro ou local de votação): nenhum dado de eleitor. Reimportar atualiza os números, sem duplicar.
      </p>
      <div className="mb-3">
        <SegmentedControl<ModoImportacao>
          rotulo="Tipo de arquivo"
          valor={modo}
          aoMudar={(m) => {
            setModo(m);
            limpar();
            setErro(null);
            setResumo(null);
          }}
          opcoes={[
            { valor: "planilha", rotulo: "Planilha consolidada" },
            { valor: "tse", rotulo: "Arquivo bruto do TSE" },
          ]}
        />
      </div>
      {modo === "planilha" ? (
        <>
          <ul className="m-0 mb-3 list-disc pl-5 text-sm text-texto">
            <li>
              Planilha <code>.xlsx</code> ou <code>.csv</code> consolidada, como <code>votos-costenaro-2026.xlsx</code>: <code>Bairro | Município | Candidato (AAAA)</code>.
            </li>
            <li>
              O CSV do modelo antigo (<code>ano_eleicao</code>, <code>municipio</code>, <code>votos</code>) também vale. Só os 92 municípios do RJ entram.
            </li>
          </ul>
          <p className="m-0 mb-4">
            <a href={URL_MODELO_CSV} download className="inline-flex items-center gap-1.5 text-sm text-link underline">
              <FileDown aria-hidden="true" focusable="false" size={15} />
              Baixar modelo CSV
            </a>
          </p>
        </>
      ) : (
        <Alert variante="atencao">Suba o .zip original direto do TSE, sem abrir no Excel (o Excel trunca após 1 milhão de linhas).</Alert>
      )}
      {erro !== null && <Alert variante="perigo">{erro}</Alert>}
      <Campo id="eleitoral-arquivo" rotulo={modo === "planilha" ? "Planilha (.xlsx ou .csv)" : "Votação por seção (votacao_secao_AAAA_RJ.zip ou .csv)"}>
        <input
          ref={entrada}
          id="eleitoral-arquivo"
          type="file"
          accept={modo === "planilha" ? ".xlsx,.csv,text/csv" : ".zip,.csv,application/zip,text/csv"}
          onChange={escolher(setArquivo)}
          className={CAMPO_ARQUIVO}
        />
      </Campo>
      {modo === "tse" && (
        <Campo id="eleitoral-locais" rotulo="Locais de votação (opcional: eleitorado_local_votacao.zip ou .csv)">
          <input
            ref={entradaLocais}
            id="eleitoral-locais"
            type="file"
            accept=".zip,.csv,application/zip,text/csv"
            onChange={escolher(setLocais)}
            className={CAMPO_ARQUIVO}
          />
        </Campo>
      )}
      <div className="grid gap-x-3 sm:grid-cols-2">
        <Campo id="eleitoral-imp-cargo" rotulo="Cargo (opcional)">
          <input id="eleitoral-imp-cargo" value={cargo} onChange={(e) => setCargo(e.target.value)} placeholder="Deputado Estadual" maxLength={60} className={CAMPO_TEXTO} />
        </Campo>
        <Campo id="eleitoral-imp-ano" rotulo="Ano da eleição (opcional)">
          <input id="eleitoral-imp-ano" inputMode="numeric" value={ano} onChange={(e) => setAno(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="2026" className={CAMPO_TEXTO} />
        </Campo>
        <Campo id="eleitoral-imp-candidato" rotulo={modo === "tse" ? "Nome do candidato (NM_VOTAVEL, opcional)" : "Candidato (opcional)"}>
          <input id="eleitoral-imp-candidato" value={candidato} onChange={(e) => setCandidato(e.target.value)} maxLength={120} className={CAMPO_TEXTO} />
        </Campo>
        {modo === "tse" && (
          <Campo id="eleitoral-imp-numero" rotulo="Número do candidato (NR_VOTAVEL, opcional)">
            <input id="eleitoral-imp-numero" inputMode="numeric" value={numeroCand} onChange={(e) => setNumeroCand(e.target.value.replace(/\D/g, "").slice(0, 9))} className={CAMPO_TEXTO} />
          </Campo>
        )}
      </div>
      {resumo !== null && (
        <section aria-label="Resultado da importação" className="mb-4 space-y-2 rounded-painel border border-borda-cartao bg-cartao p-4">
          <p className="m-0 text-sm font-semibold text-texto">Importação concluída ({resumo.formato})</p>
          <p className="m-0 text-sm text-texto tabular-nums">
            <strong>{numero(resumo.inseridos)}</strong> inseridas · <strong>{numero(resumo.atualizados)}</strong> atualizadas ·{" "}
            <strong>{numero(resumo.rejeitadas_total)}</strong> rejeitadas (de {numero(resumo.linhas_lidas)} linhas lidas)
          </p>
          <p className="m-0 text-sm text-texto tabular-nums">
            <strong>{numero(resumo.municipios)}</strong> municípios · <strong>{numero(resumo.bairros)}</strong> bairros · <strong>{numero(resumo.locais)}</strong> locais de votação
            {resumo.anos.length > 0 ? ` · eleição ${resumo.anos.join(", ")}` : ""}
          </p>
          {resumo.candidatos.length > 0 && <p className="m-0 text-xs text-texto-fraco">Candidatos: {resumo.candidatos.join(", ")}</p>}
          {resumo.rejeitadas_total > 0 && (
            <p className="m-0 text-xs text-texto-fraco tabular-nums">
              Linhas rejeitadas: {numero(resumo.rejeitadas_total)}
              {resumo.rejeitadas.length < resumo.rejeitadas_total ? ` (as primeiras ${numero(resumo.rejeitadas.length)} abaixo)` : ""}.
            </p>
          )}
          {resumo.rejeitadas.length > 0 && (
            <ul className="m-0 max-h-40 list-disc overflow-y-auto pl-5 text-xs text-texto-fraco">
              {resumo.rejeitadas.map((r) => (
                <li key={`${r.linha}-${r.motivo}`}>
                  Linha {r.linha}: {MOTIVO_REJEICAO[r.motivo] ?? r.motivo}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {anos.length > 0 && (
        <section aria-label="Corrigir uma carga" className="border-t border-borda pt-3">
          <h3 className="m-0 mb-1 text-sm font-semibold text-texto">Corrigir uma carga errada</h3>
          <p className="m-0 mb-2 text-xs text-texto-fraco">Apaga todas as linhas de um ano (só chefia e deputado). Depois é só importar de novo.</p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-40">
              <Campo id="eleitoral-apagar-ano" rotulo="Ano da carga">
                <Select id="eleitoral-apagar-ano" value={anoApagar} onChange={(e) => { setAnoApagar(e.target.value); setConfirmando(false); }}>
                  <option value="">Escolha</option>
                  {anos.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </Select>
              </Campo>
            </div>
            <div className="mb-4">
              <Button variante="perigo" tamanho="compacto" disabled={anoApagar === "" || ocupado} onClick={() => (confirmando ? void apagar() : setConfirmando(true))}>
                <Trash2 aria-hidden="true" focusable="false" size={14} />
                {confirmando ? `Confirmar: apagar ${anoApagar}` : "Apagar este ano"}
              </Button>
            </div>
          </div>
        </section>
      )}
    </Dialog>
  );
}

function mensagemImportacao(codigo: string, status: number): string {
  const textos: Record<string, string> = {
    arquivo_vazio: "O arquivo está vazio.",
    arquivo_ausente: "Escolha o arquivo principal.",
    multipart_invalido: "O envio veio malformado. Tente de novo.",
    csv_invalido: "Não consegui ler o arquivo.",
    colunas_obrigatorias: "Faltam colunas obrigatórias: ano_eleicao, municipio (ou municipio_ibge) e votos.",
    colunas_demais: "O arquivo tem colunas demais.",
    linhas_demais: "O arquivo tem linhas demais para uma importação.",
    arquivo_grande_demais: "O arquivo passa do limite de tamanho.",
    cargo_invalido: "Cargo inválido: use, por exemplo, Deputado Estadual.",
    ano_invalido: "Ano inválido.",
    numero_invalido: "Número do candidato inválido.",
    candidato_invalido: "Nome do candidato longo demais.",
    envio_demorou_demais: "O envio demorou demais. Tente de novo com uma conexão melhor.",
  };
  if (status === 403) return "Só chefia, deputado e a Articulação Política importam votação.";
  return textos[codigo] ?? mensagemDeErro({ status, codigo });
}

/**
 * Aba "Eleitoral (TSE)" do Território: painel de votação agregada pública por município (ou bairro, dentro de uma
 * cidade), comparando duas eleições, e o cruzamento vivo com o CRM30 e o Disk30/Flow30 (só contagens).
 */
export function AbaEleitoral({ cliente }: { cliente?: ClienteEleitoral }) {
  const api = useMemo(() => cliente ?? criarClienteEleitoral(), [cliente]);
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
  const pedido = useRef(0);

  const carregar = useCallback(async () => {
    const meu = ++pedido.current;
    setCarregando(true);
    const r = await api.painel({ ano, ano_comparacao: comparacao, nivel, municipio_ibge: cidade || null, candidato, limite: 500 });
    if (meu !== pedido.current) return;
    setCarregando(false);
    if (!r.ok) {
      setFalha(r.status === 403 ? "Só chefia, deputado, Mobilização e Articulação veem a votação." : mensagemDeErro(r));
      return;
    }
    setFalha(null);
    setPainel(r.dados);
  }, [api, ano, comparacao, nivel, cidade, candidato]);
  useEffect(() => {
    void carregar();
  }, [carregar, tentativa]);

  const primeira = painel === null && falha === null;
  const k = painel?.kpis;
  const anos = painel?.anos_disponiveis ?? [];
  const nomeCidade = cidade ? (nomeMunicipioRj(cidade) ?? "") : "o estado";
  const unidade = nivel === "bairro" ? "bairros" : nivel === "local" ? "locais" : "municípios";

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-col gap-3 border-b border-borda pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="etiqueta m-0 text-texto-fraco">Base30 · Território Eleitoral</p>
            <h2 className="m-0 mt-1 font-display text-xl font-extrabold tracking-tight text-texto">Votação do mandato (TSE)</h2>
            <p className="m-0 mt-1 text-sm text-texto-fraco">Só totais públicos por município, bairro e local de votação: nenhum dado de eleitor.</p>
          </div>
          <Button variante="primaria" onClick={() => setImportando(true)}>
            <FileUp aria-hidden="true" focusable="false" size={16} />
            Importar votação
          </Button>
        </div>
      </header>

      {falha !== null && (
        <Alert
          variante="perigo"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={() => setTentativa((n) => n + 1)}>
              Tentar de novo
            </Button>
          }
        >
          {falha}
        </Alert>
      )}

      {painel?.vazio === true && (
        <Alert variante="neutro">
          Nenhuma votação importada ainda{nivel !== "municipio" ? " para este recorte" : ""}. Use <strong>Importar votação</strong> para carregar a planilha consolidada ou o arquivo do TSE.
        </Alert>
      )}

      <section aria-label="Indicadores eleitorais" aria-busy={carregando}>
        <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4">
          <Kpi filete="border-t-marca-azul" rotulo="Votos no ano" carregando={primeira} valor={k ? numero(k.total_votos) : "—"} detalhe={painel?.ano ? `Eleição de ${painel.ano}${nivel !== "municipio" && cidade ? ` · ${nomeCidade}` : ""}` : "Sem votação"} />
          <Kpi filete="border-t-marca-verde" rotulo="Maior praça" carregando={primeira} valor={k?.maior_praca?.nome ?? "—"} detalhe={k?.maior_praca ? `${numero(k.maior_praca.votos)} votos · ${percentual(k.maior_praca.pct)}` : "Sem votação"} />
          <Kpi
            filete="border-t-marca-ouro"
            rotulo="Crescimento vs. anterior"
            carregando={primeira}
            valor={k?.crescimento ? comSinal(k.crescimento.absoluto) : "—"}
            detalhe={k?.crescimento ? `${percentual(k.crescimento.pct)} sobre ${painel?.ano_comparacao}` : "Sem eleição anterior"}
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
        />
      )}

      {primeira && (
        <Carregando>
          <Esqueleto className="h-64 w-full" />
        </Carregando>
      )}

      {painel !== null && !painel.vazio && painel.top10 && painel.crescimento && painel.trajetoria && painel.mapa_de_calor && (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <section aria-label="Top 10 praças" className={CARTAO}>
              <h3 className="m-0 mb-3 font-display text-base font-extrabold text-texto">Top 10 praças</h3>
              <BarrasTop itens={painel.top10} rotulo={`Top 10 ${unidade} por votos`} />
            </section>
            <section aria-label="Crescimento absoluto" className={CARTAO}>
              <h3 className="m-0 mb-1 font-display text-base font-extrabold text-texto">Crescimento absoluto</h3>
              <p className="m-0 mb-3 text-xs text-texto-fraco">{painel.ano_comparacao ? `${painel.ano_comparacao} → ${painel.ano}: maiores altas e quedas.` : "Escolha uma eleição para comparar."}</p>
              {painel.crescimento.altas.length + painel.crescimento.quedas.length === 0 ? (
                <p className="m-0 text-sm text-texto-fraco">Sem variação a mostrar.</p>
              ) : (
                <BarrasDivergentes altas={painel.crescimento.altas} quedas={painel.crescimento.quedas} rotulo="Variação de votos por praça" />
              )}
            </section>
          </div>
          <section aria-label="Trajetória das top 6 praças" className={CARTAO}>
            <h3 className="m-0 mb-3 font-display text-base font-extrabold text-texto">Trajetória das top 6 praças</h3>
            <Trajetoria anos={painel.trajetoria.anos} linhas={painel.trajetoria.linhas} rotulo="Votos das seis maiores praças ao longo das eleições importadas" />
          </section>
          <section aria-label="Mapa de calor" className={CARTAO}>
            <h3 className="m-0 mb-3 font-display text-base font-extrabold text-texto">Mapa de calor (praça × ano)</h3>
            <MapaDeCalorEleitoral anos={painel.mapa_de_calor.anos} linhas={painel.mapa_de_calor.linhas} rotulo="Votos por praça e por eleição, com faixa de intensidade" />
          </section>
          {painel.cruzamento && (
            <section aria-label="Voto × Presença do Gabinete" className={CARTAO}>
              <h3 className="m-0 mb-1 font-display text-base font-extrabold text-texto">Voto × Presença do Gabinete</h3>
              <p className="m-0 mb-3 text-xs text-texto-fraco">
                Votos TSE cruzados com leads do CRM30 e demandas do Disk30/Flow30 por município. A leitura usa as medianas do estado: nada é inventado.
              </p>
              <TabelaVotoPresenca linhas={painel.cruzamento.linhas} />
            </section>
          )}
        </>
      )}

      <ImportarDialogo aberto={importando} aoFechar={() => setImportando(false)} cliente={api} anos={anos} aoImportar={() => setTentativa((n) => n + 1)} />
    </div>
  );
}
