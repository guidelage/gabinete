import { Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Seletor } from "../components/ui/seletor";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { dataCurta, mensagemDeErro } from "../mesa/regras";
import {
  EIXOS,
  ESFERAS,
  STATUS_DOSSIE,
  type ClienteFiscal,
  type DossieDaLista,
  type Eixo,
  type Esfera,
  type ResumoFiscal,
  type StatusDossie,
} from "./api";
import { NovoDossieDialogo } from "./dialogos";
import { ROTULO_EIXO, ROTULO_ESFERA, ROTULO_PRIORIDADE, ROTULO_STATUS } from "./rotulos";

function Kpi({ rotulo, valor, detalhe }: { rotulo: string; valor: number; detalhe?: string }) {
  return (
    <div className="rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <p className="etiqueta m-0 text-texto-fraco">{rotulo}</p>
      <p className="m-0 mt-1 font-mono text-3xl font-bold tabular-nums text-texto">{valor}</p>
      {detalhe !== undefined && <p className="m-0 mt-1 text-xs text-texto-fraco">{detalhe}</p>}
    </div>
  );
}

/**
 * KPIs do quadrimestre (o selo BASE30 marca o número como dado do Base30, e não de uma fonte externa). Os números vêm todos
 * do servidor (sob a RLS); a tela só mostra. É a base do futuro Cockpit Executivo.
 */
function Painel({ resumo }: { resumo: ResumoFiscal }) {
  const q = resumo.quadrimestres.find((x) => x.q === resumo.quadrimestre_atual) ?? resumo.quadrimestres[resumo.quadrimestres.length - 1];
  return (
    <section aria-labelledby="fiscal-kpis" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="fiscal-kpis" className="m-0 font-display text-base font-bold tracking-tight text-texto">
          {q !== undefined ? `Quadrimestre ${q.rotulo}` : "Quadrimestre"} <span className="tabular-nums text-texto-fraco">{resumo.ano}</span>
        </h2>
        <Badge>BASE30</Badge>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi rotulo="Dossiês ativos" valor={resumo.dossies.ativos} detalhe={`${resumo.dossies.total} no total`} />
        <Kpi rotulo="Encaminhamentos" valor={q?.encaminhamentos ?? 0} detalhe="Sem contar rascunhos" />
        <Kpi rotulo="MPRJ e TCE-RJ" valor={(q?.mprj ?? 0) + (q?.tce_rj ?? 0)} detalhe={`${q?.mprj ?? 0} MPRJ · ${q?.tce_rj ?? 0} TCE-RJ`} />
        <Kpi rotulo="Ofícios e requerimentos" valor={q?.oficios_requerimentos ?? 0} detalhe={`${q?.executivo ?? 0} ao Executivo`} />
        <Kpi rotulo="Emplacados" valor={q?.emplacados ?? 0} detalhe="Resultado reconhecido" />
      </div>
    </section>
  );
}

export function AbaDossies({
  cliente,
  podeReservar,
  aoAbrir,
  versao,
  aoMudar,
}: {
  cliente: ClienteFiscal;
  podeReservar: boolean;
  aoAbrir: (id: string) => void;
  /** Muda quando algo fora desta aba alterou os dossiês (a lista recarrega). */
  versao: number;
  aoMudar: () => void;
}) {
  const [busca, setBusca] = useState("");
  const [status, setStatus] = useState<StatusDossie | "">("");
  const [eixo, setEixo] = useState<Eixo | "">("");
  const [esfera, setEsfera] = useState<Esfera | "">("");
  const [itens, setItens] = useState<DossieDaLista[] | null>(null);
  const [resumo, setResumo] = useState<ResumoFiscal | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [criando, setCriando] = useState(false);
  const sequencia = useRef(0);

  const carregar = useCallback(async () => {
    const n = ++sequencia.current;
    const [lista, res] = await Promise.all([cliente.listar({ busca, status, eixo, esfera }), cliente.resumo()]);
    if (n !== sequencia.current) return;
    if (!lista.ok) return setErro(mensagemDeErro(lista));
    setErro(null);
    setItens(lista.dados.itens);
    if (res.ok) setResumo(res.dados);
  }, [cliente, busca, status, eixo, esfera]);
  useEffect(() => {
    const t = window.setTimeout(() => void carregar(), busca === "" ? 0 : 250);
    return () => window.clearTimeout(t);
  }, [carregar, versao, busca]);

  return (
    <div className="space-y-5">
      {resumo !== null && <Painel resumo={resumo} />}
      <section aria-labelledby="fiscal-lista" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id="fiscal-lista" className="m-0 font-display text-base font-bold tracking-tight text-texto">
            Dossiês
          </h2>
          <Button variante="primaria" onClick={() => setCriando(true)}>
            + Novo dossiê
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-texto-fraco" />
            <Input aria-label="Buscar dossiê" placeholder="Buscar por código, título ou órgão" value={busca} maxLength={100} onChange={(e) => setBusca(e.target.value)} className="pl-9" />
          </div>
          <Seletor aria-label="Filtrar por situação" className="w-auto" value={status} aoMudar={(escolha) => setStatus(escolha as StatusDossie | "")}>
            <option value="">Todas as situações</option>
            {STATUS_DOSSIE.map((s) => (
              <option key={s} value={s}>
                {ROTULO_STATUS[s]}
              </option>
            ))}
          </Seletor>
          <Seletor aria-label="Filtrar por eixo" className="w-auto" value={eixo} aoMudar={(escolha) => setEixo(escolha as Eixo | "")}>
            <option value="">Todos os eixos</option>
            {EIXOS.map((x) => (
              <option key={x} value={x}>
                {ROTULO_EIXO[x]}
              </option>
            ))}
          </Seletor>
          <Seletor aria-label="Filtrar por esfera" className="w-auto" value={esfera} aoMudar={(escolha) => setEsfera(escolha as Esfera | "")}>
            <option value="">Todas as esferas</option>
            {ESFERAS.map((x) => (
              <option key={x} value={x}>
                {ROTULO_ESFERA[x]}
              </option>
            ))}
          </Seletor>
        </div>
        {erro !== null && <Alert variante="perigo">{erro}</Alert>}
        {itens === null && erro === null && (
          <Carregando>
            <Esqueleto className="mb-2 h-16 w-full" />
            <Esqueleto className="h-16 w-full" />
          </Carregando>
        )}
        {itens !== null && itens.length === 0 && (
          <p className="m-0 rounded-painel border border-dashed border-borda-campo p-6 text-center text-sm text-texto-fraco">
            Nenhum dossiê por aqui. Consulte as fontes públicas e salve a primeira evidência, ou crie um dossiê em branco.
          </p>
        )}
        {itens !== null && itens.length > 0 && (
          <ul className="m-0 grid list-none gap-2 p-0">
            {itens.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  onClick={() => aoAbrir(d.id)}
                  className="flex w-full cursor-pointer flex-col gap-1.5 rounded-painel border border-borda-cartao bg-cartao p-3 text-left text-texto shadow-cartao transicao focus-visible:outline-acento active:scale-[0.995] [@media(any-hover:hover)]:hover:border-texto-fraco"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold tabular-nums text-texto-fraco">{d.codigo}</span>
                    <span className="min-w-0 flex-1 text-sm font-semibold">{d.titulo}</span>
                    <Badge>{ROTULO_STATUS[d.status]}</Badge>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-texto-fraco">
                    <span>{ROTULO_EIXO[d.eixo]}</span>
                    <span>{ROTULO_ESFERA[d.esfera]}</span>
                    {d.orgao_alvo !== null && <span>{d.orgao_alvo}</span>}
                    <span>Prioridade {ROTULO_PRIORIDADE[d.prioridade].toLowerCase()}</span>
                    {d.reservado && <span className="font-semibold text-perigo">Reservado</span>}
                    <span className="tabular-nums">
                      {d.n_evidencias} evidências · {d.n_com_alertas} com sinais · {d.n_encaminhamentos} encaminhamentos
                    </span>
                    <span className="tabular-nums">Atualizado em {dataCurta(d.atualizado_em)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <NovoDossieDialogo
        aberto={criando}
        aoFechar={() => setCriando(false)}
        cliente={cliente}
        podeReservar={podeReservar}
        aoCriar={(d) => {
          setCriando(false);
          aoMudar();
          aoAbrir(d.id);
        }}
      />
    </div>
  );
}
