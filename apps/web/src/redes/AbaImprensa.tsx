import { ExternalLink, Pencil, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Textarea } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { MenuAcoes, type AcaoDoMenu } from "../components/ui/menu-acoes";
import { SegmentedControl } from "../components/ui/segmented-control";
import { Dica } from "../components/ui/Dica";
import { useAvisos } from "../components/ui/toast";
import { hojeBrasilia } from "../agenda/regras";
import { mensagemDeErro } from "../mesa/regras";
import { dataBr } from "./formato";
import {
  criarClienteImprensa,
  ehUrlHttps,
  FORMATOS_IMPRENSA,
  QUADRIMESTRES,
  ROTULO_FORMATO_IMPRENSA,
  ROTULO_QUADRIMESTRE,
  ROTULO_TIER,
  ROTULO_TOM,
  TIERS,
  TONS,
  type ClienteImprensa,
  type FormatoImprensa,
  type ListaImprensa,
  type Quadrimestre,
  type ResumoImprensa,
  type Tier,
  type Tom,
  type Veiculacao,
  type VeiculacaoCorpo,
} from "./imprensa-api";

const CARTAO = "rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao";
const FILL_Q: Record<Quadrimestre, string> = { Q1: "fill-calor-medio", Q2: "fill-calor-forte", Q3: "fill-calor-maximo" };
const num = (n: number): string => n.toLocaleString("pt-BR");
type Recorte = "ano" | Quadrimestre;
type Quadro = "formato" | "tier" | "veiculos";

function Kpi({ rotulo, valor, detalhe, carregando }: { rotulo: string; valor: string; detalhe: string; carregando: boolean }) {
  return (
    <div className="flex flex-col justify-between gap-3 rounded-painel border border-borda-cartao bg-cartao p-4 text-texto shadow-cartao">
      <span className="flex items-center justify-between gap-2">
        <span className="etiqueta text-texto-fraco">{rotulo}</span>
        <Badge>BASE30</Badge>
      </span>
      {carregando ? <Esqueleto className="h-9 w-24" /> : <span className="font-display text-2xl leading-tight font-extrabold tabular-nums">{valor}</span>}
      <span className="truncate text-xs text-texto-fraco tabular-nums">{detalhe}</span>
    </div>
  );
}

/** Barras agrupadas por quadrimestre em SVG puro (geometria só por atributos; cor só por classe de token). */
function ComparativoQuadrimestres({ itens, rotulo }: { itens: { id: string; nome: string; valores: Record<Quadrimestre, number> }[]; rotulo: string }) {
  const maximo = Math.max(1, ...itens.flatMap((i) => QUADRIMESTRES.map((q) => i.valores[q])));
  return (
    <div>
      <ul aria-label={rotulo} className="m-0 grid list-none gap-2 p-0">
        {itens.map((i) => (
          <li key={i.id}>
            <Dica content={`${i.nome}: ${QUADRIMESTRES.map((q) => `${q} ${num(i.valores[q])}`).join(" · ")}`} className="block w-full">
              <div tabIndex={0} className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] items-center gap-2 rounded-campo text-sm text-texto">
                <span className="truncate">{i.nome}</span>
                <svg viewBox="0 0 100 15" preserveAspectRatio="none" focusable="false" aria-hidden="true" className="block h-5 w-full">
                  {QUADRIMESTRES.map((q, k) => (
                    <rect key={q} x={0} y={k * 5} width={Math.max(i.valores[q] > 0 ? 1 : 0, (i.valores[q] / maximo) * 100)} height={4} rx={1} className={FILL_Q[q]} />
                  ))}
                </svg>
              </div>
            </Dica>
          </li>
        ))}
      </ul>
      <ul aria-label="Legenda dos quadrimestres" className="m-0 mt-2 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-texto-fraco">
        {QUADRIMESTRES.map((q) => (
          <li key={q} className="inline-flex items-center gap-1.5">
            <svg viewBox="0 0 10 10" width={10} height={10} aria-hidden="true" focusable="false">
              <rect width={10} height={10} rx={2} className={FILL_Q[q]} />
            </svg>
            {ROTULO_QUADRIMESTRE[q]}
          </li>
        ))}
      </ul>
    </div>
  );
}

function FormularioDialogo({
  aberto,
  aoFechar,
  cliente,
  edicao,
  aoSalvar,
}: {
  aberto: boolean;
  aoFechar: () => void;
  cliente: ClienteImprensa;
  edicao: Veiculacao | null;
  aoSalvar: () => void;
}) {
  const { avisar } = useAvisos();
  const [campos, setCampos] = useState({ titulo: "", veiculo: "", formato: "site" as FormatoImprensa, tier: "tier_2" as Tier, tom: "neutro" as Tom, data: "", url: "", observacao: "" });
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => {
    if (!aberto) return;
    setErro(null);
    setCampos(
      edicao
        ? { titulo: edicao.titulo, veiculo: edicao.veiculo, formato: edicao.formato, tier: edicao.tier, tom: edicao.tom, data: edicao.data_publicacao, url: edicao.url ?? "", observacao: edicao.observacao ?? "" }
        : { titulo: "", veiculo: "", formato: "site", tier: "tier_2", tom: "neutro", data: hojeBrasilia(), url: "", observacao: "" },
    );
  }, [aberto, edicao]);
  const mudar = <K extends keyof typeof campos>(k: K, v: (typeof campos)[K]) => setCampos((c) => ({ ...c, [k]: v }));

  const salvar = async () => {
    if (campos.titulo.trim() === "" || campos.veiculo.trim() === "" || campos.data === "") {
      setErro("Preencha título, veículo e data.");
      return;
    }
    if (campos.url.trim() !== "" && !ehUrlHttps(campos.url.trim())) {
      setErro("O link da matéria precisa começar com https://.");
      return;
    }
    const corpo: VeiculacaoCorpo = {
      titulo: campos.titulo.trim(),
      veiculo: campos.veiculo.trim(),
      formato: campos.formato,
      tier: campos.tier,
      tom: campos.tom,
      data_publicacao: campos.data,
      url: campos.url.trim() === "" ? null : campos.url.trim(),
      observacao: campos.observacao.trim() === "" ? null : campos.observacao.trim(),
    };
    setOcupado(true);
    const r = edicao ? await cliente.alterar(edicao.id, corpo) : await cliente.criar(corpo);
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    avisar(edicao ? "Veiculação atualizada." : "Veiculação registrada.", "sucesso");
    aoSalvar();
    aoFechar();
  };

  return (
    <Dialog
      aberto={aberto}
      aoFechar={aoFechar}
      titulo={edicao ? "Editar veiculação" : "Registrar veiculação"}
      sobretitulo="Imprensa"
      rodape={
        <>
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button variante="primaria" disabled={ocupado} onClick={() => void salvar()}>
            {ocupado ? "Salvando…" : "Salvar"}
          </Button>
        </>
      }
    >
      {erro !== null && <Alert variante="perigo">{erro}</Alert>}
      <Campo id="imp-titulo" rotulo="Título da matéria">
        <Input id="imp-titulo" maxLength={300} value={campos.titulo} onChange={(e) => mudar("titulo", e.target.value)} />
      </Campo>
      <Campo id="imp-veiculo" rotulo="Veículo">
        <Input id="imp-veiculo" maxLength={120} value={campos.veiculo} onChange={(e) => mudar("veiculo", e.target.value)} />
      </Campo>
      <div className="grid gap-x-3 sm:grid-cols-3">
        <Campo id="imp-formato" rotulo="Formato">
          <Seletor id="imp-formato" value={campos.formato} aoMudar={(escolha) => mudar("formato", escolha as FormatoImprensa)}>
            {FORMATOS_IMPRENSA.map((f) => (
              <option key={f} value={f}>
                {ROTULO_FORMATO_IMPRENSA[f]}
              </option>
            ))}
          </Seletor>
        </Campo>
        <Campo id="imp-tier" rotulo="Tier">
          <Seletor id="imp-tier" value={campos.tier} aoMudar={(escolha) => mudar("tier", escolha as Tier)}>
            {TIERS.map((t) => (
              <option key={t} value={t}>
                {ROTULO_TIER[t]}
              </option>
            ))}
          </Seletor>
        </Campo>
        <Campo id="imp-tom" rotulo="Tom">
          <Seletor id="imp-tom" value={campos.tom} aoMudar={(escolha) => mudar("tom", escolha as Tom)}>
            {TONS.map((t) => (
              <option key={t} value={t}>
                {ROTULO_TOM[t]}
              </option>
            ))}
          </Seletor>
        </Campo>
      </div>
      <Campo id="imp-data" rotulo="Data de publicação">
        <Input id="imp-data" type="date" value={campos.data} onChange={(e) => mudar("data", e.target.value)} />
      </Campo>
      <Campo id="imp-url" rotulo="Link da matéria (https)" dica="Opcional. Só links https://.">
        <Input id="imp-url" inputMode="url" autoComplete="off" value={campos.url} onChange={(e) => mudar("url", e.target.value)} />
      </Campo>
      <Campo id="imp-obs" rotulo="Observação">
        <Textarea id="imp-obs" maxLength={2000} value={campos.observacao} onChange={(e) => mudar("observacao", e.target.value)} />
      </Campo>
    </Dialog>
  );
}

/** Imprensa (clipping): KPIs do ano ou do quadrimestre, comparativos, quadro agrupado e a lista pesquisável. */
export function AbaImprensa({ cliente }: { cliente?: ClienteImprensa }) {
  const api = useMemo(() => cliente ?? criarClienteImprensa(), [cliente]);
  const { avisar } = useAvisos();
  const anoAtual = new Date().getFullYear();
  const [ano, setAno] = useState(anoAtual);
  const [recorte, setRecorte] = useState<Recorte>("ano");
  const [quadro, setQuadro] = useState<Quadro>("formato");
  const [busca, setBusca] = useState("");
  const [fFormato, setFFormato] = useState<FormatoImprensa | "">("");
  const [fTier, setFTier] = useState<Tier | "">("");
  const [resumo, setResumo] = useState<ResumoImprensa | null>(null);
  const [lista, setLista] = useState<ListaImprensa | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [editando, setEditando] = useState<Veiculacao | "novo" | null>(null);
  const [apagando, setApagando] = useState<Veiculacao | null>(null);
  const pedido = useRef(0);
  const quadrimestre = recorte === "ano" ? null : recorte;

  const carregar = useCallback(async () => {
    const meu = ++pedido.current;
    const [r, l] = await Promise.all([
      api.resumo(ano, quadrimestre),
      api.listar({ busca: busca.trim(), ano, quadrimestre, formato: fFormato || null, tier: fTier || null }),
    ]);
    if (meu !== pedido.current) return;
    if (!r.ok) return setFalha(mensagemDeErro(r));
    if (!l.ok) return setFalha(mensagemDeErro(l));
    setFalha(null);
    setResumo(r.dados);
    setLista(l.dados);
  }, [api, ano, quadrimestre, busca, fFormato, fTier]);
  useEffect(() => {
    const t = window.setTimeout(() => void carregar(), busca === "" ? 0 : 250);
    return () => window.clearTimeout(t);
  }, [carregar, tentativa, busca]);

  const recarregar = () => setTentativa((n) => n + 1);
  const confirmarApagar = async () => {
    if (apagando === null) return;
    const r = await api.apagar(apagando.id);
    setApagando(null);
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    avisar("Veiculação apagada.", "sucesso");
    recarregar();
  };

  const primeira = resumo === null && falha === null;
  const pode = lista?.pode_escrever === true;
  const anos = Array.from({ length: 6 }, (_, i) => anoAtual - i);
  const rotuloRecorte = quadrimestre ? ROTULO_QUADRIMESTRE[quadrimestre] : `Ano ${ano}`;

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="etiqueta m-0 text-texto-fraco">Base30 · Comunicação</p>
          <h2 className="m-0 mt-1 font-display text-xl font-extrabold tracking-tight text-texto">Imprensa do mandato</h2>
          <p className="m-0 mt-1 text-sm text-texto-fraco">Clipping por formato, tier e veículo, pronto para o relatório quadrimestral.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-28">
            <Campo id="imp-ano" rotulo="Ano">
              <Seletor id="imp-ano" value={ano} aoMudar={(escolha) => setAno(Number(escolha))}>
                {anos.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </Seletor>
            </Campo>
          </div>
          <SegmentedControl<Recorte>
            className="mb-4"
            rotulo="Recorte do período"
            valor={recorte}
            aoMudar={setRecorte}
            opcoes={[{ valor: "ano", rotulo: "Ano todo" }, ...QUADRIMESTRES.map((q) => ({ valor: q, rotulo: q }))]}
          />
          {pode && (
            <Button className="mb-4" variante="primaria" onClick={() => setEditando("novo")}>
              <Plus aria-hidden="true" focusable="false" size={16} />
              Registrar veiculação
            </Button>
          )}
        </div>
      </header>

      {falha !== null && (
        <Alert variante="perigo" acoes={<Button variante="secundaria" tamanho="compacto" onClick={recarregar}>Tentar de novo</Button>}>
          {falha}
        </Alert>
      )}

      <section aria-label="Indicadores da imprensa">
        <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4">
          <Kpi rotulo="Total de veiculações" carregando={primeira} valor={resumo ? num(resumo.total) : "—"} detalhe={rotuloRecorte} />
          <Kpi rotulo="Veiculações Tier 1" carregando={primeira} valor={resumo ? num(resumo.tier_1) : "—"} detalhe={rotuloRecorte} />
          <Kpi rotulo="Maior formato" carregando={primeira} valor={resumo?.maior_formato?.rotulo ?? "—"} detalhe={resumo?.maior_formato ? `${num(resumo.maior_formato.total)} veiculações` : "Sem veiculações"} />
          <Kpi rotulo="Principal veículo" carregando={primeira} valor={resumo?.principal_veiculo?.veiculo ?? "—"} detalhe={resumo?.principal_veiculo ? `${num(resumo.principal_veiculo.total)} veiculações` : "Sem veiculações"} />
        </div>
      </section>

      {resumo !== null && (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <section aria-label="Comparativo por formato" className={CARTAO}>
              <h3 className="m-0 mb-3 font-display text-base font-extrabold text-texto">Formato por quadrimestre</h3>
              <ComparativoQuadrimestres
                rotulo="Veiculações por formato em cada quadrimestre"
                itens={resumo.formato_por_quadrimestre.map((f) => ({ id: f.codigo, nome: f.rotulo, valores: { Q1: f.Q1, Q2: f.Q2, Q3: f.Q3 } }))}
              />
            </section>
            <section aria-label="Veículos de referência por quadrimestre" className={CARTAO}>
              <h3 className="m-0 mb-3 font-display text-base font-extrabold text-texto">Veículos de referência</h3>
              {resumo.veiculos.length === 0 ? (
                <p className="m-0 text-sm text-texto-fraco">Nenhuma veiculação neste recorte.</p>
              ) : (
                <ComparativoQuadrimestres
                  rotulo="Veiculações por veículo em cada quadrimestre"
                  itens={resumo.veiculos.slice(0, 6).map((v) => ({ id: v.veiculo, nome: v.veiculo, valores: { Q1: v.Q1, Q2: v.Q2, Q3: v.Q3 } }))}
                />
              )}
            </section>
          </div>

          <section aria-label="Quadro completo" className={CARTAO}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="m-0 font-display text-base font-extrabold text-texto">Quadro completo</h3>
              <SegmentedControl<Quadro>
                rotulo="Agrupar por"
                valor={quadro}
                aoMudar={setQuadro}
                opcoes={[
                  { valor: "formato", rotulo: "Por formato" },
                  { valor: "tier", rotulo: "Por Tier" },
                  { valor: "veiculos", rotulo: "Veículos de referência" },
                ]}
              />
            </div>
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">Veiculações agrupadas, {rotuloRecorte}</caption>
              <thead>
                <tr className="border-b border-borda text-left text-xs text-texto-fraco">
                  <th scope="col" className="py-2 pr-3 font-semibold">{quadro === "formato" ? "Formato" : quadro === "tier" ? "Tier" : "Veículo"}</th>
                  <th scope="col" className="py-2 pl-3 text-right font-semibold">Veiculações</th>
                  {quadro === "veiculos" && <th scope="col" className="py-2 pl-3 text-right font-semibold">Tier 1</th>}
                </tr>
              </thead>
              <tbody>
                {(quadro === "formato" ? resumo.por_formato.map((x) => ({ k: x.codigo, n: x.rotulo, t: x.total, t1: 0 })) : quadro === "tier" ? resumo.por_tier.map((x) => ({ k: x.codigo, n: x.rotulo, t: x.total, t1: 0 })) : resumo.veiculos.map((x) => ({ k: x.veiculo, n: x.veiculo, t: x.total, t1: x.tier_1 }))).map((l) => (
                  <tr key={l.k} className="border-b border-borda last:border-b-0">
                    <th scope="row" className="py-2 pr-3 text-left font-medium text-texto">{l.n}</th>
                    <td className="py-2 pl-3 text-right tabular-nums">{num(l.t)}</td>
                    {quadro === "veiculos" && <td className="py-2 pl-3 text-right tabular-nums">{num(l.t1)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}

      <section aria-label="Veiculações" className={CARTAO}>
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <div className="min-w-48 flex-1">
            <Campo id="imp-busca" rotulo="Buscar por título ou veículo">
              <Input id="imp-busca" type="search" value={busca} onChange={(e) => setBusca(e.target.value)} />
            </Campo>
          </div>
          <div className="w-36">
            <Campo id="imp-f-formato" rotulo="Formato">
              <Seletor id="imp-f-formato" value={fFormato} aoMudar={(escolha) => setFFormato(escolha as FormatoImprensa | "")}>
                <option value="">Todos</option>
                {FORMATOS_IMPRENSA.map((f) => (
                  <option key={f} value={f}>
                    {ROTULO_FORMATO_IMPRENSA[f]}
                  </option>
                ))}
              </Seletor>
            </Campo>
          </div>
          <div className="w-32">
            <Campo id="imp-f-tier" rotulo="Tier">
              <Seletor id="imp-f-tier" value={fTier} aoMudar={(escolha) => setFTier(escolha as Tier | "")}>
                <option value="">Todos</option>
                {TIERS.map((t) => (
                  <option key={t} value={t}>
                    {ROTULO_TIER[t]}
                  </option>
                ))}
              </Seletor>
            </Campo>
          </div>
        </div>
        {lista !== null && lista.itens.length === 0 && (
          <p className="m-0 text-sm text-texto-fraco">Nenhuma veiculação com esses filtros{pode ? ". Use Registrar veiculação." : "."}</p>
        )}
        <ul className="m-0 list-none p-0">
          {lista?.itens.map((v) => {
            const acoes: AcaoDoMenu[] = pode
              ? [
                  { rotulo: "Editar", Icone: Pencil, aoEscolher: () => setEditando(v) },
                  { rotulo: "Apagar", Icone: Trash2, aoEscolher: () => setApagando(v), perigo: true },
                ]
              : [];
            return (
              <li key={v.id} data-veiculacao={v.id} className="flex flex-wrap items-start gap-3 border-b border-borda py-3 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <p className="m-0 text-sm font-semibold text-texto">{v.titulo}</p>
                  <p className="m-0 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-texto-fraco">
                    <span>{v.veiculo}</span>
                    <span className="tabular-nums">· {dataBr(v.data_publicacao)}</span>
                    <Badge>{ROTULO_FORMATO_IMPRENSA[v.formato]}</Badge>
                    <Badge variante={v.tier === "tier_1" ? "destaque" : "neutro"}>{ROTULO_TIER[v.tier]}</Badge>
                    <Badge variante={v.tom === "positivo" ? "sucesso" : "neutro"}>{ROTULO_TOM[v.tom]}</Badge>
                  </p>
                  {ehUrlHttps(v.url) && (
                    <a href={v.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-sm text-link underline">
                      Ler matéria <ExternalLink aria-hidden="true" focusable="false" size={14} />
                    </a>
                  )}
                </div>
                {acoes.length > 0 && <MenuAcoes rotulo={`Mais ações da veiculação: ${v.titulo}`} acoes={acoes} />}
              </li>
            );
          })}
        </ul>
      </section>

      <FormularioDialogo aberto={editando !== null} aoFechar={() => setEditando(null)} cliente={api} edicao={editando === "novo" ? null : editando} aoSalvar={recarregar} />
      <Dialog
        aberto={apagando !== null}
        aoFechar={() => setApagando(null)}
        titulo="Apagar veiculação?"
        sobretitulo="Imprensa"
        rodape={
          <>
            <Button variante="fantasma" onClick={() => setApagando(null)}>
              Cancelar
            </Button>
            <Button variante="perigo" onClick={() => void confirmarApagar()}>
              Apagar veiculação
            </Button>
          </>
        }
      >
        <p className="m-0 text-sm text-texto">“{apagando?.titulo}” sai do clipping e dos totais. A trilha de auditoria guarda só o registro da remoção.</p>
      </Dialog>
    </div>
  );
}
