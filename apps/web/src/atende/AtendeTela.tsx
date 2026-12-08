import { ChevronRight, Lock, Plus, Search, UserSearch, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Select } from "../components/ui/campos";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { SegmentedControl, type OpcaoSegmento } from "../components/ui/segmented-control";
import { NomeModulo } from "../components/ui/shell";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import { tempoRelativo } from "../mesa/regras";
import {
  CANAIS_ABERTURA,
  ROTULO_CANAL,
  ROTULO_STATUS_ATENDE,
  mensagemErroAtende,
  type AreaDestino,
  type CanalAbertura,
  type ClienteAtende,
  type DemandaResumo,
  type StatusPublico,
} from "./api";
import { DetalheProtocolo } from "./DetalheProtocolo";
import { nomeMunicipioRj } from "./municipios-rj";
import { NovoProtocolo } from "./NovoProtocolo";

type FiltroStatus = "todas" | StatusPublico;

export interface AtendeTelaProps {
  cliente: ClienteAtende;
  protocoloDoLink: string | null;
  aoFecharProtocoloDoLink: () => void;
  abrirNovoNaCarga?: boolean;
  aoConsumirAbrirNovo?: () => void;
}

const BADGE_STATUS: Record<StatusPublico, "neutro" | "destaque" | "sucesso" | "perigo"> = {
  recebida: "destaque",
  em_analise: "neutro",
  encaminhada: "neutro",
  respondida: "sucesso",
  arquivada: "neutro",
};

/**
 * Tela principal do módulo Disk30 (`#/disk`, alias `#/atende`): fila de triagem, pulso real, busca por protocolo e busca
 * auditada por índice cego de contato (POST, nunca na URL), abertura de novo protocolo e gaveta LGPD.
 */
export function AtendeTela({
  cliente,
  protocoloDoLink,
  aoFecharProtocoloDoLink,
  abrirNovoNaCarga = false,
  aoConsumirAbrirNovo,
}: AtendeTelaProps) {
  const { avisar } = useAvisos();
  const idBuscaContato = useId();

  const [itens, setItens] = useState<DemandaResumo[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [porStatus, setPorStatus] = useState<Record<string, number>>({});
  const [podeEscrever, setPodeEscrever] = useState(false);
  const [exigeMotivoContato, setExigeMotivoContato] = useState(false);
  const [areasDestino, setAreasDestino] = useState<AreaDestino[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);

  // Filtros da fila (apenas em memória — nunca vão para localStorage)
  const [statusFiltro, setStatusFiltro] = useState<FiltroStatus>("todas");
  const [canalFiltro, setCanalFiltro] = useState<CanalAbertura | "">("");
  const [protocoloInput, setProtocoloInput] = useState("");
  const [protocoloAplicado, setProtocoloAplicado] = useState<string | null>(null);

  // Busca por índice cego (POST /atendimento/busca-contato)
  const [painelContatoAberto, setPainelContatoAberto] = useState(false);
  const [tipoBuscaContato, setTipoBuscaContato] = useState<"telefone" | "email">("telefone");
  const [valorBuscaContato, setValorBuscaContato] = useState("");
  const [resultadosContato, setResultadosContato] = useState<DemandaResumo[] | null>(null);
  const [erroBuscaContato, setErroBuscaContato] = useState<string | null>(null);
  const [buscandoContato, setBuscandoContato] = useState(false);

  // Modais e gaveta
  const [criando, setCriando] = useState(false);
  const [abertoId, setAbertoId] = useState<string | null>(null);
  const pedido = useRef(0);

  const carregar = useCallback(
    async (continuar: string | null) => {
      const meu = ++pedido.current;
      setCarregando(true);
      const r = await cliente.listar({
        status_publico: statusFiltro === "todas" ? null : statusFiltro,
        canal: canalFiltro || null,
        protocolo: protocoloAplicado,
        cursor: continuar,
      });
      if (meu !== pedido.current) return;
      setCarregando(false);
      if (!r.ok) {
        setErro(mensagemErroAtende(r.codigo, r.status));
        return;
      }
      setErro(null);
      setItens((atual) => (continuar && atual ? [...atual, ...r.dados.itens] : r.dados.itens));
      setCursor(r.dados.proximo_cursor);
      setPorStatus(r.dados.por_status);
      setPodeEscrever(r.dados.pode_escrever);
      setExigeMotivoContato(r.dados.exige_motivo_contato);
      if (r.dados.areas_destino) setAreasDestino(r.dados.areas_destino);
    },
    [cliente, statusFiltro, canalFiltro, protocoloAplicado],
  );

  useEffect(() => {
    void carregar(null);
  }, [carregar]);

  useEffect(() => {
    if (abrirNovoNaCarga && podeEscrever) {
      setCriando(true);
      aoConsumirAbrirNovo?.();
    }
  }, [abrirNovoNaCarga, podeEscrever, aoConsumirAbrirNovo]);

  const totalGeral = useMemo(
    () => Object.values(porStatus).reduce((acc, n) => acc + n, 0),
    [porStatus],
  );

  const opcoesSegmento = useMemo<OpcaoSegmento<FiltroStatus>[]>(
    () => [
      { valor: "todas", rotulo: "Todas", contador: totalGeral },
      { valor: "recebida", rotulo: "Recebidas", contador: porStatus.recebida ?? 0 },
      { valor: "em_analise", rotulo: "Em análise", contador: porStatus.em_analise ?? 0 },
      { valor: "encaminhada", rotulo: "Encaminhadas", contador: porStatus.encaminhada ?? 0 },
      { valor: "arquivada", rotulo: "Arquivadas", contador: porStatus.arquivada ?? 0 },
    ],
    [porStatus, totalGeral],
  );

  async function executarBuscaContato() {
    setErroBuscaContato(null);
    const val = valorBuscaContato.trim();
    if (!val) {
      setErroBuscaContato(tipoBuscaContato === "telefone" ? "Informe um telefone com DDD." : "Informe um e-mail.");
      return;
    }
    setBuscandoContato(true);
    const r = await cliente.buscarPorContato(
      tipoBuscaContato === "telefone" ? { telefone: val } : { email: val },
    );
    setBuscandoContato(false);
    if (!r.ok) {
      setErroBuscaContato(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    setResultadosContato(r.dados);
    setPainelContatoAberto(false);
  }

  function limparBuscaContato() {
    setResultadosContato(null);
    setValorBuscaContato("");
    setErroBuscaContato(null);
  }

  const listaExibida = resultadosContato !== null ? resultadosContato : (itens ?? []);
  const demandaAberta = abertoId ?? protocoloDoLink;

  return (
    <div className="space-y-5 pb-4">
      {/* Cabeçalho editorial */}
      <header className="flex flex-col gap-3 border-b border-borda pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="etiqueta m-0 text-texto-fraco">Módulo 02 · Atendimento ao cidadão</p>
          <h1 className="m-0 mt-1 font-display text-2xl font-extrabold tracking-tight text-texto">
            <NomeModulo base="Disk" tom="texto" ativo />
          </h1>
          <p className="m-0 mt-1 text-sm text-texto-fraco">
            Fila de protocolos, triagem e proteção de dados pessoais sob LGPD.
          </p>
        </div>
        {podeEscrever && (
          <div className="flex shrink-0 items-center gap-2">
            <Button variante="primaria" onClick={() => setCriando(true)}>
              <Plus aria-hidden="true" focusable="false" size={16} />
              Novo protocolo
            </Button>
          </div>
        )}
      </header>

      {/* Pulso real do atendimento */}
      <section aria-label="Pulso do atendimento">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            { id: "recebida" as const, rotulo: "Recebidas", filete: "border-t-destaque" },
            { id: "em_analise" as const, rotulo: "Em análise", filete: "border-t-estagio-a-fazer" },
            { id: "encaminhada" as const, rotulo: "Encaminhadas", filete: "border-t-estagio-revisao" },
            { id: "respondida" as const, rotulo: "Respondidas", filete: "border-t-sucesso" },
          ].map((k) => (
            <button
              key={k.id}
              type="button"
              onClick={() => {
                limparBuscaContato();
                setStatusFiltro(statusFiltro === k.id ? "todas" : k.id);
              }}
              className={cn(
                "flex cursor-pointer flex-col justify-between rounded-painel border border-t-[3px] border-borda-cartao bg-cartao p-3.5 text-left text-texto shadow-cartao transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:-translate-y-px [@media(any-hover:hover)]:hover:border-texto-fraco motion-reduce:active:scale-100",
                k.filete,
                statusFiltro === k.id && "bg-selecao",
              )}
            >
              <span className="etiqueta text-texto-fraco">{k.rotulo}</span>
              <span className="mt-2 font-display text-2xl leading-none font-extrabold tabular-nums">
                {itens === null && !erro ? "…" : (porStatus[k.id] ?? 0)}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Barra de filtros + SegmentedControl + Busca segura por contato */}
      <section aria-label="Filtros da fila" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            rotulo="Filtrar por status"
            opcoes={opcoesSegmento}
            valor={statusFiltro}
            aoMudar={(novo) => {
              limparBuscaContato();
              setStatusFiltro(novo);
            }}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Filtrar por canal"
              value={canalFiltro}
              onChange={(e) => {
                limparBuscaContato();
                setCanalFiltro(e.target.value as CanalAbertura | "");
              }}
              className="h-9 w-36 text-xs"
            >
              <option value="">Todos os canais</option>
              {CANAIS_ABERTURA.map((c) => (
                <option key={c} value={c}>
                  {ROTULO_CANAL[c]}
                </option>
              ))}
            </Select>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                limparBuscaContato();
                setProtocoloAplicado(protocoloInput.trim() || null);
              }}
              className="flex items-center gap-1"
            >
              <Input
                aria-label="Buscar por número de protocolo"
                placeholder="Protocolo (AAAA-NNNNNN)"
                value={protocoloInput}
                onChange={(e) => setProtocoloInput(e.target.value)}
                className="h-9 w-48 font-mono text-xs"
              />
              <Button type="submit" variante="secundaria" tamanho="compacto" aria-label="Aplicar busca por protocolo">
                <Search aria-hidden="true" focusable="false" size={14} />
              </Button>
              {protocoloAplicado && (
                <Button
                  variante="fantasma"
                  tamanho="compacto"
                  aria-label="Limpar filtro de protocolo"
                  onClick={() => {
                    setProtocoloInput("");
                    setProtocoloAplicado(null);
                  }}
                >
                  <X aria-hidden="true" focusable="false" size={14} />
                </Button>
              )}
            </form>

            <Button
              variante="secundaria"
              tamanho="compacto"
              aria-expanded={painelContatoAberto}
              aria-controls={idBuscaContato}
              onClick={() => setPainelContatoAberto((v) => !v)}
            >
              <UserSearch aria-hidden="true" focusable="false" size={14} />
              Buscar por contato
            </Button>
          </div>
        </div>

        {/* Painel de busca por índice cego (POST — nunca na URL, auditado) */}
        {painelContatoAberto && (
          <div
            id={idBuscaContato}
            className="surge-popover rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao"
          >
            <div className="mb-3 flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                <Lock aria-hidden="true" focusable="false" size={15} className="mt-0.5 shrink-0 text-texto" />
                <div>
                  <p className="m-0 text-sm font-semibold text-texto">Busca exata por índice cego (LGPD)</p>
                  <p className="m-0 text-xs text-texto-fraco">
                    Enviada via POST e registrada na auditoria sem guardar o dado pesquisado.
                  </p>
                </div>
              </div>
              <Button variante="fantasma" tamanho="compacto" aria-label="Fechar busca por contato" onClick={() => setPainelContatoAberto(false)}>
                <X aria-hidden="true" focusable="false" size={14} />
              </Button>
            </div>
            {erroBuscaContato && (
              <div className="mb-3">
                <Alert variante="perigo">{erroBuscaContato}</Alert>
              </div>
            )}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="sm:w-36">
                <Campo id="atende-busca-tipo" rotulo="Campo">
                  <Select
                    id="atende-busca-tipo"
                    value={tipoBuscaContato}
                    onChange={(e) => setTipoBuscaContato(e.target.value as "telefone" | "email")}
                  >
                    <option value="telefone">Telefone</option>
                    <option value="email">E-mail</option>
                  </Select>
                </Campo>
              </div>
              <div className="min-w-0 flex-1">
                <Campo
                  id="atende-busca-valor"
                  rotulo={tipoBuscaContato === "telefone" ? "Telefone com DDD" : "E-mail"}
                >
                  <Input
                    id="atende-busca-valor"
                    type={tipoBuscaContato === "email" ? "email" : "text"}
                    value={valorBuscaContato}
                    onChange={(e) => setValorBuscaContato(e.target.value)}
                    placeholder={tipoBuscaContato === "telefone" ? "(21) 99999-9999" : "cidadao@exemplo.invalid"}
                  />
                </Campo>
              </div>
              <Button variante="primaria" disabled={buscandoContato} onClick={() => void executarBuscaContato()}>
                {buscandoContato ? "Buscando…" : "Buscar"}
              </Button>
            </div>
          </div>
        )}

        {resultadosContato !== null && (
          <Alert
            variante="neutro"
            acoes={
              <Button variante="fantasma" tamanho="compacto" onClick={limparBuscaContato}>
                Voltar à fila
              </Button>
            }
          >
            Resultado da busca por índice cego: <strong className="tabular-nums">{resultadosContato.length}</strong>{" "}
            {resultadosContato.length === 1 ? "protocolo encontrado" : "protocolos encontrados"}.
          </Alert>
        )}
      </section>

      {erro && (
        <Alert
          variante="perigo"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={() => void carregar(null)}>
              Tentar de novo
            </Button>
          }
        >
          {erro}
        </Alert>
      )}

      {/* Lista de protocolos */}
      <section aria-label="Fila de protocolos" aria-busy={carregando}>
        {itens === null && !erro && (
          <Carregando className="overflow-hidden rounded-painel border border-borda-cartao bg-cartao">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="flex items-center gap-4 border-b border-borda px-4 py-3 last:border-b-0">
                <div className="flex-1">
                  <Esqueleto className="mb-2 h-4 w-40" />
                  <Esqueleto className="h-3 w-2/3" />
                </div>
                <Esqueleto className="h-5 w-20" />
              </div>
            ))}
          </Carregando>
        )}

        {itens !== null && listaExibida.length === 0 && !erro && (
          <div className="flex flex-col items-start justify-between gap-3 rounded-painel border border-borda-cartao bg-cartao p-5 shadow-cartao sm:flex-row sm:items-center">
            <div>
              <p className="m-0 text-sm font-semibold text-texto">Nenhum protocolo nesta visualização</p>
              <p className="m-0 mt-0.5 text-xs text-texto-fraco">
                Ajuste os filtros ou registre um novo atendimento ao cidadão.
              </p>
            </div>
            {podeEscrever && (
              <Button variante="primaria" tamanho="compacto" onClick={() => setCriando(true)}>
                <Plus aria-hidden="true" focusable="false" size={14} />
                Novo protocolo
              </Button>
            )}
          </div>
        )}

        {itens !== null && listaExibida.length > 0 && (
          <ul className="m-0 list-none overflow-hidden rounded-painel border border-borda-cartao bg-cartao p-0 shadow-cartao">
            {listaExibida.map((d) => {
              const mun = nomeMunicipioRj(d.municipio_ibge);
              const local = [d.bairro, mun].filter(Boolean).join(" · ");
              return (
                <li key={d.id} className="border-b border-borda last:border-b-0">
                  <button
                    type="button"
                    onClick={() => setAbertoId(d.id)}
                    className="group flex w-full cursor-pointer items-center justify-between gap-3 border-0 bg-transparent px-4 py-3 text-left text-texto transicao active:scale-[0.995] [@media(any-hover:hover)]:hover:bg-selecao motion-reduce:active:scale-100"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold tabular-nums text-texto">{d.protocolo}</span>
                        {d.tema && (
                          <span className="rounded-campo border border-borda-cartao bg-trilho px-1.5 py-0 text-xs font-medium text-texto">
                            {d.tema}
                          </span>
                        )}
                        <span className="text-xs text-texto-fraco">{ROTULO_CANAL[d.canal]}</span>
                        {local && (
                          <>
                            <span aria-hidden="true" className="text-xs text-texto-fraco">·</span>
                            <span className="text-xs text-texto-fraco">{local}</span>
                          </>
                        )}
                      </span>
                      <span className="mt-1 block truncate text-sm text-texto-fraco">{d.relato_resumo}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2.5">
                      <Badge variante={BADGE_STATUS[d.status_publico]}>
                        {ROTULO_STATUS_ATENDE[d.status_publico]}
                      </Badge>
                      <span className="hidden text-xs tabular-nums text-texto-fraco sm:inline">
                        {tempoRelativo(d.criada_em)}
                      </span>
                      <ChevronRight
                        aria-hidden="true"
                        focusable="false"
                        size={16}
                        className="text-texto-fraco transicao [@media(any-hover:hover)]:group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
                      />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {resultadosContato === null && cursor && (
          <Button className="mt-3" variante="fantasma" disabled={carregando} onClick={() => void carregar(cursor)}>
            Carregar mais
          </Button>
        )}
      </section>

      {criando && podeEscrever && (
        <NovoProtocolo
          cliente={cliente}
          aoFechar={() => setCriando(false)}
          aoCriar={() => {
            avisar("Protocolo gerado", "sucesso");
            void carregar(null);
          }}
        />
      )}

      {demandaAberta && (
        <DetalheProtocolo
          cliente={cliente}
          demandaId={demandaAberta}
          podeEscrever={podeEscrever}
          exigeMotivoContato={exigeMotivoContato}
          areasDestino={areasDestino}
          aoFechar={() => {
            setAbertoId(null);
            if (protocoloDoLink) aoFecharProtocoloDoLink();
          }}
          aoAtualizar={() => void carregar(null)}
        />
      )}
    </div>
  );
}
