import { FileDown, FileUp, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { MUNICIPIOS_RJ } from "../atende/municipios-rj";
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
  type PainelEleitoral,
  type ResumoImportacao,
} from "./eleitoral-api";
import { BarrasDivergentes, BarrasTop, comSinal, MapaDeCalorEleitoral, numero, percentual, TabelaVotoPresenca, Trajetoria } from "./graficos-eleitorais";

const CARTAO = "rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao";
type Nivel = "municipio" | "bairro";
const RIO = "3304557";

function Kpi({ rotulo, valor, detalhe, carregando }: { rotulo: string; valor: string; detalhe: string; carregando: boolean }) {
  return (
    <div className="flex flex-col justify-between gap-3 rounded-painel border border-borda-cartao bg-cartao p-4 text-texto shadow-cartao">
      <span className="flex items-center justify-between gap-2">
        <span className="etiqueta text-texto-fraco">{rotulo}</span>
        <Badge>TSE</Badge>
      </span>
      {carregando ? <Esqueleto className="h-9 w-24" /> : <span className="font-display text-3xl leading-none font-extrabold tabular-nums">{valor}</span>}
      <span className="text-xs text-texto-fraco tabular-nums">{detalhe}</span>
    </div>
  );
}

/** Diálogo de importação do CSV do TSE: instruções, modelo (link direto da API, sem blob:), envio e resumo. */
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
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [resumo, setResumo] = useState<ResumoImportacao | null>(null);
  const [anoApagar, setAnoApagar] = useState("");
  const [confirmando, setConfirmando] = useState(false);
  const entrada = useRef<HTMLInputElement>(null);

  const fechar = () => {
    setArquivo(null);
    setErro(null);
    setResumo(null);
    setConfirmando(false);
    aoFechar();
  };
  const enviar = async () => {
    if (arquivo === null) return;
    setOcupado(true);
    setErro(null);
    const r = await cliente.importar(arquivo);
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemImportacao(r.codigo, r.status));
      return;
    }
    setResumo(r.dados);
    setArquivo(null);
    if (entrada.current) entrada.current.value = "";
    if (r.dados.inseridos + r.dados.atualizados > 0) {
      avisar(`Votação importada: ${numero(r.dados.inseridos)} novas e ${numero(r.dados.atualizados)} atualizadas.`, "sucesso");
      aoImportar();
    }
  };
  const apagar = async () => {
    const ano = Number(anoApagar);
    if (!ano) return;
    setOcupado(true);
    const r = await cliente.apagarAno(ano);
    setOcupado(false);
    setConfirmando(false);
    if (!r.ok) {
      setErro(r.status === 403 ? "Só a chefia e o deputado apagam uma carga." : mensagemDeErro(r));
      return;
    }
    avisar(`Carga de ${ano} apagada (${numero(r.dados.linhas_removidas)} linhas).`, "sucesso");
    setAnoApagar("");
    aoImportar();
  };

  return (
    <Dialog
      aberto={aberto}
      aoFechar={fechar}
      titulo="Importar CSV (TSE)"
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
      <p className="m-0 mb-2 text-sm text-texto-fraco">
        Só votação agregada pública do TSE (total de votos por município ou bairro): nenhum dado de eleitor. Reimportar atualiza os números, sem duplicar.
      </p>
      <ul className="m-0 mb-3 list-disc pl-5 text-sm text-texto">
        <li>
          Colunas obrigatórias: <code>ano_eleicao</code>, <code>municipio</code> (ou <code>municipio_ibge</code>) e <code>votos</code>.
        </li>
        <li>
          Opcionais: <code>bairro</code>, <code>cargo</code> e <code>candidato_nome</code>.
        </li>
        <li>Separador vírgula ou ponto e vírgula; UTF-8 ou Latin-1; até 5 MB e 20 mil linhas. Só os 92 municípios do RJ entram.</li>
      </ul>
      <p className="m-0 mb-4">
        <a href={URL_MODELO_CSV} download className="inline-flex items-center gap-1.5 text-sm text-link underline">
          <FileDown aria-hidden="true" focusable="false" size={15} />
          Baixar modelo CSV
        </a>
      </p>
      {erro !== null && <Alert variante="perigo">{erro}</Alert>}
      <Campo id="eleitoral-arquivo" rotulo="Arquivo .csv (até 5 MB)">
        <input
          ref={entrada}
          id="eleitoral-arquivo"
          type="file"
          accept=".csv,text/csv"
          onChange={(e) => {
            setArquivo(e.target.files?.[0] ?? null);
            setResumo(null);
            setErro(null);
          }}
          className="block w-full cursor-pointer text-sm text-texto file:mr-3 file:cursor-pointer file:rounded-campo file:border file:border-borda-campo file:bg-superficie file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-texto"
        />
      </Campo>
      {resumo !== null && (
        <section aria-label="Resultado da importação" className="mb-4 space-y-2 rounded-painel border border-borda-cartao bg-cartao p-4">
          <p className="m-0 text-sm text-texto tabular-nums">
            <strong>{numero(resumo.inseridos)}</strong> inseridas · <strong>{numero(resumo.atualizados)}</strong> atualizadas ·{" "}
            <strong>{numero(resumo.rejeitadas_total)}</strong> rejeitadas (de {numero(resumo.linhas_lidas)} linhas lidas)
          </p>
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
    csv_invalido: "Não consegui ler o arquivo como CSV.",
    colunas_obrigatorias: "Faltam colunas obrigatórias: ano_eleicao, municipio (ou municipio_ibge) e votos.",
    colunas_demais: "O arquivo tem colunas demais.",
    linhas_demais: "O arquivo passa de 20 mil linhas.",
    arquivo_grande_demais: "O arquivo passa de 5 MB.",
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
  const [nivel, setNivel] = useState<Nivel>("municipio");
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
    const r = await api.painel({ ano, ano_comparacao: comparacao, nivel, municipio_ibge: cidade, candidato });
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
  const nomeCidade = MUNICIPIOS_RJ.find((m) => m.codigo === cidade)?.nome ?? "";
  const unidade = nivel === "bairro" ? "bairros" : "municípios";

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-col gap-3 border-b border-borda pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="etiqueta m-0 text-texto-fraco">Base30 · Território Eleitoral</p>
            <h2 className="m-0 mt-1 font-display text-xl font-extrabold tracking-tight text-texto">Votação do mandato (TSE)</h2>
            <p className="m-0 mt-1 text-sm text-texto-fraco">Só totais públicos por município e bairro: nenhum dado de eleitor.</p>
          </div>
          <Button variante="primaria" onClick={() => setImportando(true)}>
            <FileUp aria-hidden="true" focusable="false" size={16} />
            Importar CSV (TSE)
          </Button>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <SegmentedControl<Nivel>
            rotulo="Nível"
            valor={nivel}
            aoMudar={setNivel}
            opcoes={[
              { valor: "municipio", rotulo: "Municípios do RJ" },
              { valor: "bairro", rotulo: "Bairros" },
            ]}
          />
          {nivel === "bairro" && (
            <div className="w-56">
              <Campo id="eleitoral-cidade" rotulo="Cidade">
                <Select id="eleitoral-cidade" value={cidade} onChange={(e) => setCidade(e.target.value)}>
                  {MUNICIPIOS_RJ.map((m) => (
                    <option key={m.codigo} value={m.codigo}>
                      {m.nome}
                    </option>
                  ))}
                </Select>
              </Campo>
            </div>
          )}
          {anos.length > 0 && (
            <>
              <div className="w-32">
                <Campo id="eleitoral-ano" rotulo="Eleição">
                  <Select id="eleitoral-ano" value={painel?.ano ?? ""} onChange={(e) => setAno(Number(e.target.value))}>
                    {anos.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </Select>
                </Campo>
              </div>
              <div className="w-40">
                <Campo id="eleitoral-comparacao" rotulo="Comparar com">
                  <Select
                    id="eleitoral-comparacao"
                    value={painel?.ano_comparacao ?? ""}
                    onChange={(e) => setComparacao(e.target.value === "" ? null : Number(e.target.value))}
                  >
                    <option value="">Sem comparação</option>
                    {anos
                      .filter((a) => a !== painel?.ano)
                      .map((a) => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                  </Select>
                </Campo>
              </div>
            </>
          )}
          {(painel?.candidatos.length ?? 0) > 1 && (
            <div className="w-56">
              <Campo id="eleitoral-candidato" rotulo="Candidato">
                <Select id="eleitoral-candidato" value={painel?.candidato ?? ""} onChange={(e) => setCandidato(e.target.value)}>
                  {painel?.candidatos.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </Campo>
            </div>
          )}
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
          Nenhuma votação importada ainda{nivel === "bairro" ? " para este recorte" : ""}. Use <strong>Importar CSV (TSE)</strong> para carregar os totais por município.
        </Alert>
      )}

      <section aria-label="Indicadores eleitorais" aria-busy={carregando}>
        <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4">
          <Kpi rotulo="Votos no ano" carregando={primeira} valor={k ? numero(k.total_votos) : "—"} detalhe={painel?.ano ? `Eleição de ${painel.ano}${nivel === "bairro" ? ` · ${nomeCidade}` : ""}` : "Sem votação"} />
          <Kpi rotulo="Maior praça" carregando={primeira} valor={k?.maior_praca?.nome ?? "—"} detalhe={k?.maior_praca ? `${numero(k.maior_praca.votos)} votos · ${percentual(k.maior_praca.pct)}` : "Sem votação"} />
          <Kpi
            rotulo="Crescimento vs. anterior"
            carregando={primeira}
            valor={k?.crescimento ? comSinal(k.crescimento.absoluto) : "—"}
            detalhe={k?.crescimento ? `${percentual(k.crescimento.pct)} sobre ${painel?.ano_comparacao}` : "Sem eleição anterior"}
          />
          <Kpi rotulo="Concentração Top 10" carregando={primeira} valor={k ? percentual(k.concentracao_top10) : "—"} detalhe={k ? `${numero(k.total_pracas)} ${unidade} com voto` : "Sem votação"} />
        </div>
      </section>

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
