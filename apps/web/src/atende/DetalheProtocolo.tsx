import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  EyeOff,
  Lock,
  MessageSquareText,
  RotateCcw,
  Send,
  ShieldAlert,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Select, Textarea } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { HoldButton } from "../components/ui/hold-button";
import { Input } from "../components/ui/input";
import { LoadingButton, type EstadoAcao } from "../components/ui/loading-button";
import { SegmentedControl, type OpcaoSegmento } from "../components/ui/segmented-control";
import { StepProgress, type EtapaProgresso } from "../components/ui/step-progress";
import { useAvisos } from "../components/ui/toast";
import { ROTULO_PRIORIDADE, ROTULO_STATUS, dataCurta, dataHora } from "../mesa/regras";
import {
  ROTULO_ANDAMENTO,
  ROTULO_CANAL,
  ROTULO_STATUS_ATENDE,
  ROTULO_STATUS_RESPOSTA,
  STATUS_TRIAGEM,
  mensagemErroAtende,
  type AreaDestino,
  type ClienteAtende,
  type ContatoResposta,
  type DemandaDetalhe,
  type PrioridadeEncaminhamento,
  type StatusPublico,
  type StatusTriagem,
} from "./api";
import { MUNICIPIOS_RJ, nomeMunicipioRj } from "./municipios-rj";

type AbaProtocolo = "resumo" | "tramitacao" | "resposta";

const ETAPAS_CICLO: readonly EtapaProgresso[] = [
  { id: "recebida", rotulo: "Recebida" },
  { id: "em_analise", rotulo: "Em análise" },
  { id: "encaminhada", rotulo: "Encaminhada" },
  { id: "respondida", rotulo: "Respondida" },
];

const PRIORIDADES_ENC: readonly PrioridadeEncaminhamento[] = ["baixa", "media", "alta", "urgente"];

function indiceStatus(st: StatusPublico): number {
  const idx = ETAPAS_CICLO.findIndex((e) => e.id === st);
  return idx >= 0 ? idx : 0;
}

function tituloSugeridoEncaminhamento(d: DemandaDetalhe): string {
  const tema = d.tema?.trim();
  return tema ? `Protocolo ${d.protocolo} — ${tema}` : `Protocolo ${d.protocolo} — Demanda de atendimento`;
}

export interface DetalheProtocoloProps {
  cliente: ClienteAtende;
  demandaId: string;
  podeEscrever: boolean;
  exigeMotivoContato: boolean;
  areasDestino?: readonly AreaDestino[];
  aoFechar: () => void;
  aoAtualizar: () => void;
}

/**
 * Gaveta de detalhe, tramitação, encaminhamento seguro ao Flow30 e revisão de resposta do Atende30.
 * Bloco de contato LGPD nasce sempre recolhido e limpa os dados da memória ao fechar ou trocar de demanda.
 */
export function DetalheProtocolo({
  cliente,
  demandaId,
  podeEscrever,
  exigeMotivoContato,
  areasDestino = [],
  aoFechar,
  aoAtualizar,
}: DetalheProtocoloProps) {
  const { avisar } = useAvisos();
  const [demanda, setDemanda] = useState<DemandaDetalhe | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aba, setAba] = useState<AbaProtocolo>("resumo");

  // Estado do formulário de triagem
  const [statusTriagem, setStatusTriagem] = useState<StatusTriagem>("recebida");
  const [municipio, setMunicipio] = useState("");
  const [bairro, setBairro] = useState("");
  const [tema, setTema] = useState("");
  const [estadoSalvar, setEstadoSalvar] = useState<EstadoAcao>("ocioso");

  // Estado LGPD do contato (nasce sempre oculto e é limpo ao desmontar/trocar demandaId)
  const [contato, setContato] = useState<ContatoResposta | null>(null);
  const [motivo, setMotivo] = useState("");
  const [erroContato, setErroContato] = useState<string | null>(null);
  const [carregandoContato, setCarregandoContato] = useState(false);

  // Estado da ponte segura com Flow30 (Encaminhar)
  const [areaDestinoId, setAreaDestinoId] = useState("");
  const [tituloCard, setTituloCard] = useState("");
  const [descCard, setDescCard] = useState("");
  const [prioridadeCard, setPrioridadeCard] = useState<PrioridadeEncaminhamento>("media");
  const [prazoCard, setPrazoCard] = useState("");
  const [estadoEncaminhar, setEstadoEncaminhar] = useState<EstadoAcao>("ocioso");
  const [erroEncaminhar, setErroEncaminhar] = useState<string | null>(null);

  // Estado da aba Tramitação (nota interna)
  const [novaNota, setNovaNota] = useState("");
  const [estadoNota, setEstadoNota] = useState<EstadoAcao>("ocioso");
  const [erroNota, setErroNota] = useState<string | null>(null);

  // Estado da aba Resposta (rascunho, envio para revisão, devolução e aprovação)
  const [textoResposta, setTextoResposta] = useState("");
  const [estadoRascunho, setEstadoRascunho] = useState<EstadoAcao>("ocioso");
  const [enviandoRevisao, setEnviandoRevisao] = useState(false);
  const [aprovando, setAprovando] = useState(false);
  const [abrindoDevolucao, setAbrindoDevolucao] = useState(false);
  const [motivoDevolucao, setMotivoDevolucao] = useState("");
  const [devolvendo, setDevolvendo] = useState(false);
  const [erroResposta, setErroResposta] = useState<string | null>(null);

  const sincronizarEstado = useCallback((d: DemandaDetalhe) => {
    setDemanda(d);
    const st = d.status_publico;
    setStatusTriagem(st === "em_analise" || st === "arquivada" ? st : "recebida");
    setMunicipio(d.municipio_ibge ?? "");
    setBairro(d.bairro ?? "");
    setTema(d.tema ?? "");
    setTituloCard((atual) => (atual.trim() ? atual : tituloSugeridoEncaminhamento(d)));
    const rascunhoAtual = d.respostas.find((r) => r.status === "rascunho");
    setTextoResposta(rascunhoAtual ? rascunhoAtual.texto : "");
  }, []);

  const recarregar = useCallback(async () => {
    const r = await cliente.detalhar(demandaId);
    if (!r.ok) {
      setErro(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    sincronizarEstado(r.dados);
  }, [cliente, demandaId, sincronizarEstado]);

  useEffect(() => {
    if (!areaDestinoId && areasDestino.length > 0) {
      const primeira = areasDestino[0];
      if (primeira) setAreaDestinoId(primeira.id);
    }
  }, [areaDestinoId, areasDestino]);

  useEffect(() => {
    let vivo = true;
    setDemanda(null);
    setErro(null);
    setAba("resumo");
    setContato(null);
    setMotivo("");
    setErroContato(null);
    setTituloCard("");
    setDescCard("");
    setPrazoCard("");
    setErroEncaminhar(null);
    setNovaNota("");
    setErroNota(null);
    setErroResposta(null);
    setAbrindoDevolucao(false);
    setMotivoDevolucao("");

    void cliente.detalhar(demandaId).then((r) => {
      if (!vivo) return;
      if (!r.ok) {
        setErro(mensagemErroAtende(r.codigo, r.status));
        return;
      }
      sincronizarEstado(r.dados);
    });

    return () => {
      vivo = false;
      setContato(null);
    };
  }, [cliente, demandaId, sincronizarEstado]);

  const opcoesAba = useMemo<OpcaoSegmento<AbaProtocolo>[]>(
    () => [
      { valor: "resumo", rotulo: "Resumo & Triagem" },
      {
        valor: "tramitacao",
        rotulo: "Tramitação",
        ...(demanda ? { contador: demanda.andamentos.length } : {}),
      },
      {
        valor: "resposta",
        rotulo: "Resposta",
        ...(demanda ? { contador: demanda.respostas.length } : {}),
      },
    ],
    [demanda],
  );

  async function revelarContato() {
    setErroContato(null);
    if (exigeMotivoContato && motivo.trim().length < 5) {
      setErroContato("Informe um motivo com pelo menos 5 caracteres para registrar na auditoria.");
      return;
    }
    setCarregandoContato(true);
    const r = await cliente.verContato(demandaId, exigeMotivoContato ? motivo.trim() : undefined);
    setCarregandoContato(false);
    if (!r.ok) {
      setErroContato(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    setContato(r.dados);
  }

  async function salvarTriagem() {
    if (!demanda) return;
    setErro(null);
    setEstadoSalvar("enviando");
    const r = await cliente.triar(demanda.id, {
      status_publico: statusTriagem,
      municipio_ibge: municipio || null,
      bairro: bairro.trim() || null,
      tema: tema.trim() || null,
    });
    if (!r.ok) {
      setEstadoSalvar("ocioso");
      setErro(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    sincronizarEstado(r.dados);
    setEstadoSalvar("sucesso");
    avisar("Triagem atualizada", "sucesso");
    aoAtualizar();
    setTimeout(() => setEstadoSalvar("ocioso"), 1200);
  }

  async function encaminharParaFlow() {
    if (!demanda) return;
    setErroEncaminhar(null);
    if (!areaDestinoId) {
      setErroEncaminhar("Selecione a área de destino no Flow30.");
      return;
    }
    if (!tituloCard.trim()) {
      setErroEncaminhar("Informe um título operacional sem dados pessoais.");
      return;
    }
    setEstadoEncaminhar("enviando");
    const r = await cliente.encaminhar(demanda.id, {
      area_id: areaDestinoId,
      titulo: tituloCard.trim(),
      descricao_operacional: descCard.trim(),
      prioridade: prioridadeCard,
      prazo_conclusao: prazoCard || null,
    });
    if (!r.ok) {
      setEstadoEncaminhar("ocioso");
      setErroEncaminhar(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    sincronizarEstado(r.dados.demanda);
    setDescCard("");
    setPrazoCard("");
    setEstadoEncaminhar("sucesso");
    avisar("Card restrito criado no Flow30", "sucesso");
    aoAtualizar();
    setTimeout(() => setEstadoEncaminhar("ocioso"), 1200);
  }

  async function registrarNotaInterna() {
    if (!demanda) return;
    setErroNota(null);
    const texto = novaNota.trim();
    if (!texto) {
      setErroNota("Escreva uma nota interna antes de registrar.");
      return;
    }
    setEstadoNota("enviando");
    const r = await cliente.adicionarAndamento(demanda.id, texto);
    if (!r.ok) {
      setEstadoNota("ocioso");
      setErroNota(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    setNovaNota("");
    setEstadoNota("sucesso");
    await recarregar();
    avisar("Nota registrada na tramitação", "sucesso");
    setTimeout(() => setEstadoNota("ocioso"), 1200);
  }

  async function salvarRascunho(): Promise<string | null> {
    if (!demanda) return null;
    setErroResposta(null);
    const texto = textoResposta.trim();
    if (!texto) {
      setErroResposta("Escreva o texto da resposta ao cidadão antes de salvar.");
      return null;
    }
    setEstadoRascunho("enviando");
    const r = await cliente.salvarRascunho(demanda.id, texto);
    if (!r.ok) {
      setEstadoRascunho("ocioso");
      setErroResposta(mensagemErroAtende(r.codigo, r.status));
      return null;
    }
    setEstadoRascunho("sucesso");
    await recarregar();
    avisar("Rascunho salvo", "sucesso");
    setTimeout(() => setEstadoRascunho("ocioso"), 1200);
    return r.dados.id;
  }

  async function enviarParaRevisao() {
    if (!demanda) return;
    setErroResposta(null);
    const rascunhoAtual = demanda.respostas.find((r) => r.status === "rascunho");
    const textoLimpo = textoResposta.trim();
    if (!textoLimpo) {
      setErroResposta("Escreva o texto da resposta antes de enviar para revisão.");
      return;
    }
    setEnviandoRevisao(true);
    let alvoId = rascunhoAtual?.id ?? null;
    if (!alvoId || rascunhoAtual?.texto !== textoLimpo) {
      const salvo = await cliente.salvarRascunho(demanda.id, textoLimpo);
      if (!salvo.ok) {
        setEnviandoRevisao(false);
        setErroResposta(mensagemErroAtende(salvo.codigo, salvo.status));
        return;
      }
      alvoId = salvo.dados.id;
    }
    const env = await cliente.enviarRevisao(demanda.id, alvoId);
    setEnviandoRevisao(false);
    if (!env.ok) {
      setErroResposta(mensagemErroAtende(env.codigo, env.status));
      return;
    }
    await recarregar();
    avisar("Resposta enviada para revisão", "sucesso");
    aoAtualizar();
  }

  async function aprovarResposta(respostaId: string) {
    if (!demanda) return;
    setErroResposta(null);
    setAprovando(true);
    const r = await cliente.revisarResposta(demanda.id, respostaId, { decisao: "aprovar" });
    setAprovando(false);
    if (!r.ok) {
      setErroResposta(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    await recarregar();
    avisar("Resposta aprovada — demanda marcada como respondida", "sucesso");
    aoAtualizar();
  }

  async function devolverResposta(respostaId: string) {
    if (!demanda) return;
    setErroResposta(null);
    const mot = motivoDevolucao.trim();
    if (mot.length < 5) {
      setErroResposta("Informe o motivo da devolução com pelo menos 5 caracteres.");
      return;
    }
    setDevolvendo(true);
    const r = await cliente.revisarResposta(demanda.id, respostaId, {
      decisao: "devolver",
      motivo_devolucao: mot,
    });
    setDevolvendo(false);
    if (!r.ok) {
      setErroResposta(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    setAbrindoDevolucao(false);
    setMotivoDevolucao("");
    await recarregar();
    avisar("Resposta devolvida para ajustes", "sucesso");
    aoAtualizar();
  }

  const titulo = demanda ? `Protocolo ${demanda.protocolo}` : "Detalhes do protocolo";
  const respostaAprovada = demanda?.respostas.find((r) => r.status === "aprovada") ?? null;
  const respostaEmRevisao = demanda?.respostas.find((r) => r.status === "em_revisao") ?? null;
  const respostaRascunho = demanda?.respostas.find((r) => r.status === "rascunho") ?? null;
  const respostasDevolvidas = demanda?.respostas.filter((r) => r.status === "devolvida") ?? [];

  return (
    <Dialog
      aberto
      variante="gaveta"
      sobretitulo="Atende30 · Tramitação e LGPD"
      titulo={titulo}
      aoFechar={() => {
        setContato(null);
        aoFechar();
      }}
      rodape={
        podeEscrever && demanda && aba === "resumo" ? (
          <div className="flex w-full items-center justify-between gap-2">
            <Button variante="fantasma" onClick={aoFechar}>
              Fechar
            </Button>
            <LoadingButton
              estado={estadoSalvar}
              rotulo="Salvar triagem"
              rotuloEnviando="Salvando…"
              rotuloSucesso="Salvo"
              onClick={() => void salvarTriagem()}
            />
          </div>
        ) : (
          <div className="flex w-full items-center justify-end">
            <Button variante="fantasma" onClick={aoFechar}>
              Fechar
            </Button>
          </div>
        )
      }
    >
      {erro && <Alert variante="perigo">{erro}</Alert>}
      {demanda === null && !erro && (
        <Carregando className="space-y-3">
          <Esqueleto className="h-6 w-48" />
          <Esqueleto className="h-24 w-full" />
          <Esqueleto className="h-32 w-full" />
        </Carregando>
      )}
      {demanda && (
        <div className="space-y-5">
          {/* Trilha de status público */}
          <div className="rounded-painel border border-borda-cartao bg-trilho p-3.5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Badge
                  variante={
                    demanda.status_publico === "respondida"
                      ? "sucesso"
                      : demanda.status_publico === "arquivada"
                        ? "neutro"
                        : "destaque"
                  }
                >
                  {ROTULO_STATUS_ATENDE[demanda.status_publico]}
                </Badge>
                <span className="text-xs text-texto-fraco">Canal: {ROTULO_CANAL[demanda.canal]}</span>
              </div>
              <span className="font-mono text-xs tabular-nums text-texto-fraco">
                Aberto em {dataHora(demanda.criada_em)}
              </span>
            </div>
            {demanda.status_publico !== "arquivada" && (
              <StepProgress etapas={ETAPAS_CICLO} atual={indiceStatus(demanda.status_publico)} />
            )}
          </div>

          {/* 3 sub-abas: Resumo & Triagem | Tramitação | Resposta */}
          <SegmentedControl rotulo="Seções do protocolo" opcoes={opcoesAba} valor={aba} aoMudar={setAba} />

          {/* ABA 1: RESUMO & TRIAGEM */}
          {aba === "resumo" && (
            <div className="space-y-5">
              {/* Relato */}
              <section aria-labelledby="atende-det-relato">
                <h3 id="atende-det-relato" className="etiqueta m-0 mb-1.5 text-texto-fraco">
                  Relato
                </h3>
                <p className="m-0 rounded-painel border border-borda-cartao bg-superficie p-3.5 text-sm leading-relaxed whitespace-pre-wrap text-texto">
                  {demanda.relato}
                </p>
              </section>

              {/* Bloco LGPD — Contato do cidadão (sempre recolhido por padrão) */}
              <section
                aria-labelledby="atende-det-contato"
                className="rounded-painel border border-borda-cartao bg-trilho p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Lock aria-hidden="true" focusable="false" size={15} className="text-texto" />
                    <h3 id="atende-det-contato" className="m-0 text-sm font-bold text-texto">
                      Contato do cidadão (LGPD)
                    </h3>
                  </div>
                  {contato && (
                    <Button variante="fantasma" tamanho="compacto" onClick={() => setContato(null)}>
                      <EyeOff aria-hidden="true" focusable="false" size={14} />
                      Ocultar
                    </Button>
                  )}
                </div>

                {erroContato && (
                  <div className="mt-2.5">
                    <Alert variante="perigo">{erroContato}</Alert>
                  </div>
                )}

                {contato === null ? (
                  <div className="mt-2.5 space-y-3">
                    <p className="m-0 text-xs text-texto-fraco">
                      Contato protegido por LGPD — toda leitura fica registrada na trilha de auditoria imutável.
                    </p>
                    {exigeMotivoContato && (
                      <Campo
                        id="atende-motivo-contato"
                        rotulo="Motivo da leitura (obrigatório para chefia/deputado)"
                        dica="Mínimo de 5 caracteres. Não inclua dados pessoais no motivo."
                      >
                        <Input
                          id="atende-motivo-contato"
                          maxLength={300}
                          value={motivo}
                          onChange={(e) => setMotivo(e.target.value)}
                          placeholder="Ex.: Retorno institucional solicitado pela chefia"
                        />
                      </Campo>
                    )}
                    <Button
                      variante="secundaria"
                      tamanho="compacto"
                      disabled={carregandoContato}
                      onClick={() => void revelarContato()}
                    >
                      <Eye aria-hidden="true" focusable="false" size={14} />
                      {carregandoContato ? "Verificando auditoria…" : "Ver contato"}
                    </Button>
                  </div>
                ) : !contato.encontrado ? (
                  <p className="m-0 mt-2.5 text-xs text-texto-fraco">
                    Nenhum dado de contato vinculado a este protocolo (demanda sem identificação).
                  </p>
                ) : (
                  <div className="mt-3 space-y-2 rounded-campo border border-borda-cartao bg-superficie p-3 text-sm">
                    {contato.mascarado && (
                      <p className="m-0 flex items-center gap-1.5 text-xs font-medium text-texto-fraco">
                        <ShieldAlert aria-hidden="true" focusable="false" size={14} />
                        Contato mascarado para o perfil estagiário (ADR 0005).
                      </p>
                    )}
                    <dl className="m-0 grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <div>
                        <dt className="etiqueta text-texto-fraco">Nome</dt>
                        <dd className="m-0 mt-0.5 font-medium text-texto">{contato.nome ?? "—"}</dd>
                      </div>
                      <div>
                        <dt className="etiqueta text-texto-fraco">Telefone</dt>
                        <dd className="m-0 mt-0.5 font-mono text-xs tabular-nums text-texto">
                          {contato.telefone ?? "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="etiqueta text-texto-fraco">E-mail</dt>
                        <dd className="m-0 mt-0.5 break-all font-mono text-xs text-texto">{contato.email ?? "—"}</dd>
                      </div>
                    </dl>
                  </div>
                )}
              </section>

              {/* Classificação e triagem */}
              <section aria-labelledby="atende-det-triagem" className="space-y-3">
                <h3 id="atende-det-triagem" className="etiqueta m-0 text-texto-fraco">
                  Triagem
                </h3>
                {podeEscrever ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Campo
                      id="atende-triagem-status"
                      rotulo="Status de triagem"
                      dica="Marcar como Respondida exige aprovação na aba Resposta."
                    >
                      <Select
                        id="atende-triagem-status"
                        value={statusTriagem}
                        onChange={(e) => setStatusTriagem(e.target.value as StatusTriagem)}
                      >
                        {STATUS_TRIAGEM.map((st) => (
                          <option key={st} value={st}>
                            {ROTULO_STATUS_ATENDE[st]}
                          </option>
                        ))}
                      </Select>
                    </Campo>
                    <Campo id="atende-triagem-mun" rotulo="Município (RJ)">
                      <Select
                        id="atende-triagem-mun"
                        value={municipio}
                        onChange={(e) => setMunicipio(e.target.value)}
                      >
                        <option value="">Não informado</option>
                        {MUNICIPIOS_RJ.map((m) => (
                          <option key={m.codigo} value={m.codigo}>
                            {m.nome}
                          </option>
                        ))}
                      </Select>
                    </Campo>
                    <Campo id="atende-triagem-bairro" rotulo="Bairro">
                      <Input
                        id="atende-triagem-bairro"
                        maxLength={120}
                        value={bairro}
                        onChange={(e) => setBairro(e.target.value)}
                      />
                    </Campo>
                    <Campo id="atende-triagem-tema" rotulo="Tema">
                      <Input
                        id="atende-triagem-tema"
                        maxLength={120}
                        value={tema}
                        onChange={(e) => setTema(e.target.value)}
                      />
                    </Campo>
                  </div>
                ) : (
                  <dl className="m-0 grid grid-cols-1 gap-2 rounded-painel border border-borda-cartao bg-superficie p-3.5 text-sm sm:grid-cols-3">
                    <div>
                      <dt className="etiqueta text-texto-fraco">Município</dt>
                      <dd className="m-0 mt-0.5 text-texto">{nomeMunicipioRj(demanda.municipio_ibge) ?? "—"}</dd>
                    </div>
                    <div>
                      <dt className="etiqueta text-texto-fraco">Bairro</dt>
                      <dd className="m-0 mt-0.5 text-texto">{demanda.bairro ?? "—"}</dd>
                    </div>
                    <div>
                      <dt className="etiqueta text-texto-fraco">Tema</dt>
                      <dd className="m-0 mt-0.5 text-texto">{demanda.tema ?? "—"}</dd>
                    </div>
                  </dl>
                )}
              </section>

              {/* Ponte Segura com o Flow30 */}
              <section
                aria-labelledby="atende-det-encaminhar"
                className="space-y-3 rounded-painel border border-borda-cartao bg-superficie p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 id="atende-det-encaminhar" className="m-0 text-sm font-bold text-texto">
                    Encaminhar para Flow30
                  </h3>
                  <Badge variante="neutro">Card restrito · Zero PII</Badge>
                </div>

                {demanda.cards_vinculados.length > 0 && (
                  <ul className="m-0 list-none space-y-2 p-0">
                    {demanda.cards_vinculados.map((card) => (
                      <li
                        key={card.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-campo border border-borda-cartao bg-trilho px-3 py-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="m-0 truncate font-semibold text-texto">{card.titulo}</p>
                          <p className="m-0 mt-0.5 text-texto-fraco">
                            {card.area_nome} ·{" "}
                            {ROTULO_STATUS[card.status as keyof typeof ROTULO_STATUS] ?? card.status}
                            {card.prazo_conclusao ? ` · Prazo ${dataCurta(card.prazo_conclusao)}` : ""}
                          </p>
                        </div>
                        {card.pode_abrir ? (
                          <a
                            href={`#/mesa/card/${card.id}`}
                            className="inline-flex shrink-0 items-center gap-1 font-semibold text-link underline-offset-2 hover:underline"
                          >
                            Abrir no Flow30
                            <ExternalLink aria-hidden="true" focusable="false" size={12} />
                          </a>
                        ) : (
                          <span className="shrink-0 text-texto-fraco">Acesso restrito</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}

                {podeEscrever && demanda.status_publico !== "arquivada" && (
                  <div className="space-y-3 border-t border-borda pt-3">
                    <p className="m-0 text-xs text-texto-fraco">
                      O card nasce automaticamente como <strong>restrito</strong> no backlog da área escolhida. Nunca
                      inclua nome, telefone ou e-mail do cidadão no título ou resumo operacional.
                    </p>
                    {erroEncaminhar && <Alert variante="perigo">{erroEncaminhar}</Alert>}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Campo id="atende-enc-area" rotulo="Área de destino">
                        <Select
                          id="atende-enc-area"
                          value={areaDestinoId}
                          onChange={(e) => setAreaDestinoId(e.target.value)}
                        >
                          {areasDestino.length === 0 && <option value="">Nenhuma área disponível</option>}
                          {areasDestino.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.nome}
                            </option>
                          ))}
                        </Select>
                      </Campo>
                      <Campo id="atende-enc-prioridade" rotulo="Prioridade">
                        <Select
                          id="atende-enc-prioridade"
                          value={prioridadeCard}
                          onChange={(e) => setPrioridadeCard(e.target.value as PrioridadeEncaminhamento)}
                        >
                          {PRIORIDADES_ENC.map((p) => (
                            <option key={p} value={p}>
                              {ROTULO_PRIORIDADE[p]}
                            </option>
                          ))}
                        </Select>
                      </Campo>
                    </div>
                    <Campo id="atende-enc-titulo" rotulo="Título operacional (sem PII)">
                      <Input
                        id="atende-enc-titulo"
                        maxLength={200}
                        value={tituloCard}
                        onChange={(e) => setTituloCard(e.target.value)}
                      />
                    </Campo>
                    <Campo id="atende-enc-desc" rotulo="Resumo operacional (opcional, sem PII)">
                      <Textarea
                        id="atende-enc-desc"
                        rows={3}
                        maxLength={4000}
                        value={descCard}
                        onChange={(e) => setDescCard(e.target.value)}
                        placeholder="Descreva a providência técnica necessária sem dados pessoais do cidadão."
                      />
                    </Campo>
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <div className="w-44">
                        <Campo id="atende-enc-prazo" rotulo="Prazo interno (opcional)">
                          <Input
                            id="atende-enc-prazo"
                            type="date"
                            value={prazoCard}
                            onChange={(e) => setPrazoCard(e.target.value)}
                          />
                        </Campo>
                      </div>
                      <LoadingButton
                        estado={estadoEncaminhar}
                        variante="secundaria"
                        rotulo="Encaminhar para Flow30"
                        rotuloEnviando="Encaminhando…"
                        rotuloSucesso="Encaminhado"
                        onClick={() => void encaminharParaFlow()}
                      />
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* ABA 2: TRAMITAÇÃO */}
          {aba === "tramitacao" && (
            <div className="space-y-4">
              {podeEscrever && (
                <section aria-labelledby="atende-nova-nota" className="space-y-2.5 rounded-painel border border-borda-cartao bg-trilho p-4">
                  <h3 id="atende-nova-nota" className="m-0 text-sm font-bold text-texto">
                    Registrar nota interna
                  </h3>
                  {erroNota && <Alert variante="perigo">{erroNota}</Alert>}
                  <Campo id="atende-campo-nota" rotulo="Nota operacional" dica="Visível apenas para a equipe autorizada. Não inclua PII desnecessária.">
                    <Textarea
                      id="atende-campo-nota"
                      rows={3}
                      maxLength={2000}
                      value={novaNota}
                      onChange={(e) => setNovaNota(e.target.value)}
                      placeholder="Ex.: Ofício encaminhado ao órgão responsável; aguardando protocolo externo."
                    />
                  </Campo>
                  <div className="flex justify-end">
                    <LoadingButton
                      estado={estadoNota}
                      variante="primaria"
                      tamanho="compacto"
                      rotulo="Registrar nota"
                      rotuloEnviando="Registrando…"
                      rotuloSucesso="Registrada"
                      onClick={() => void registrarNotaInterna()}
                    />
                  </div>
                </section>
              )}

              <section aria-labelledby="atende-linha-tempo" className="space-y-2">
                <h3 id="atende-linha-tempo" className="etiqueta m-0 text-texto-fraco">
                  Linha do tempo imutável
                </h3>
                {demanda.andamentos.length === 0 ? (
                  <p className="m-0 text-xs text-texto-fraco">Nenhum andamento registrado ainda.</p>
                ) : (
                  <ol className="m-0 list-none space-y-2.5 p-0">
                    {demanda.andamentos.map((a) => (
                      <li
                        key={a.id}
                        className="rounded-painel border border-borda-cartao bg-superficie p-3 text-sm"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-texto">
                            <MessageSquareText aria-hidden="true" focusable="false" size={14} className="text-texto-fraco" />
                            {ROTULO_ANDAMENTO[a.tipo]}
                          </span>
                          <span className="font-mono text-xs tabular-nums text-texto-fraco">
                            {dataHora(a.criado_em)}
                          </span>
                        </div>
                        {a.ator_nome && (
                          <p className="m-0 mt-0.5 text-xs text-texto-fraco">Por {a.ator_nome}</p>
                        )}
                        {a.nota && (
                          <p className="m-0 mt-2 rounded-campo bg-trilho p-2.5 text-xs leading-relaxed whitespace-pre-wrap text-texto">
                            {a.nota}
                          </p>
                        )}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>
          )}

          {/* ABA 3: RESPOSTA (PORTÃO em_revisao) */}
          {aba === "resposta" && (
            <div className="space-y-4">
              {erroResposta && <Alert variante="perigo">{erroResposta}</Alert>}

              {/* Caso 1: Resposta já aprovada */}
              {respostaAprovada && (
                <section aria-labelledby="atende-resp-aprovada" className="space-y-3 rounded-painel border border-sucesso bg-sucesso-suave p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 aria-hidden="true" focusable="false" size={16} className="text-sucesso" />
                      <h3 id="atende-resp-aprovada" className="m-0 text-sm font-bold text-sucesso">
                        Resposta aprovada (v{respostaAprovada.versao})
                      </h3>
                    </div>
                    {respostaAprovada.aprovada_em && (
                      <span className="font-mono text-xs tabular-nums text-sucesso">
                        {dataHora(respostaAprovada.aprovada_em)}
                      </span>
                    )}
                  </div>
                  <p className="m-0 rounded-campo border border-borda-cartao bg-superficie p-3 text-sm leading-relaxed whitespace-pre-wrap text-texto">
                    {respostaAprovada.texto}
                  </p>
                  <p className="m-0 text-xs text-sucesso">
                    Aprovada por {respostaAprovada.revisor_nome ?? "perfil aprovador"}.{" "}
                    <strong>Resposta aprovada (envio externo entra no próximo marco)</strong>.
                  </p>
                </section>
              )}

              {/* Caso 2: Resposta em revisão (portão humano) */}
              {!respostaAprovada && respostaEmRevisao && (
                <section aria-labelledby="atende-resp-revisao" className="space-y-3 rounded-painel border border-borda-cartao bg-trilho p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Clock aria-hidden="true" focusable="false" size={15} className="text-texto" />
                      <h3 id="atende-resp-revisao" className="m-0 text-sm font-bold text-texto">
                        Em revisão · Versão {respostaEmRevisao.versao}
                      </h3>
                    </div>
                    <Badge variante="destaque">{ROTULO_STATUS_RESPOSTA.em_revisao}</Badge>
                  </div>
                  <p className="m-0 text-xs text-texto-fraco">
                    Redigida por {respostaEmRevisao.autor_nome ?? "equipe"} em {dataHora(respostaEmRevisao.atualizada_em)}.
                  </p>
                  <p className="m-0 rounded-campo border border-borda-cartao bg-superficie p-3 text-sm leading-relaxed whitespace-pre-wrap text-texto">
                    {respostaEmRevisao.texto}
                  </p>

                  {demanda.pode_aprovar ? (
                    <div className="space-y-3 border-t border-borda pt-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <HoldButton
                          rotulo="Segure para aprovar resposta"
                          rotuloSegurando="Segurando para aprovar…"
                          rotuloConfirmado="Resposta aprovada"
                          ocupado={aprovando}
                          disabled={devolvendo}
                          onConfirm={() => void aprovarResposta(respostaEmRevisao.id)}
                        />
                        <Button
                          variante="secundaria"
                          disabled={aprovando || devolvendo}
                          onClick={() => setAbrindoDevolucao((v) => !v)}
                        >
                          <RotateCcw aria-hidden="true" focusable="false" size={14} />
                          Devolver com ajustes
                        </Button>
                      </div>

                      {abrindoDevolucao && (
                        <div className="space-y-2.5 rounded-campo border border-borda-cartao bg-superficie p-3">
                          <Campo
                            id="atende-motivo-devolucao"
                            rotulo="Motivo da devolução"
                            dica="Mínimo de 5 caracteres. A equipe abrirá uma nova versão a partir deste retorno."
                          >
                            <Textarea
                              id="atende-motivo-devolucao"
                              rows={3}
                              maxLength={2000}
                              value={motivoDevolucao}
                              onChange={(e) => setMotivoDevolucao(e.target.value)}
                              placeholder="Ex.: Incluir número do ofício protocolado e prazo estimado."
                            />
                          </Campo>
                          <div className="flex justify-end gap-2">
                            <Button
                              variante="fantasma"
                              tamanho="compacto"
                              onClick={() => {
                                setAbrindoDevolucao(false);
                                setMotivoDevolucao("");
                              }}
                            >
                              Cancelar
                            </Button>
                            <Button
                              variante="perigo"
                              tamanho="compacto"
                              disabled={devolvendo}
                              onClick={() => void devolverResposta(respostaEmRevisao.id)}
                            >
                              {devolvendo ? "Devolvendo…" : "Confirmar devolução"}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <Alert variante="neutro">
                      Aguardando aprovação de perfil aprovador (chefia, deputado ou coordenador do atendimento).
                    </Alert>
                  )}
                </section>
              )}

              {/* Caso 3: Editor de rascunho */}
              {!respostaAprovada && !respostaEmRevisao && (
                <section aria-labelledby="atende-resp-editor" className="space-y-3 rounded-painel border border-borda-cartao bg-superficie p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 id="atende-resp-editor" className="m-0 text-sm font-bold text-texto">
                      {respostaRascunho ? `Rascunho (v${respostaRascunho.versao})` : "Nova resposta ao cidadão"}
                    </h3>
                    {respostaRascunho && <Badge variante="neutro">{ROTULO_STATUS_RESPOSTA.rascunho}</Badge>}
                  </div>
                  {podeEscrever ? (
                    <>
                      <Campo
                        id="atende-campo-resposta"
                        rotulo="Texto da resposta institucional"
                        dica="Toda resposta precisa passar por revisão humana antes de marcar a demanda como respondida."
                      >
                        <Textarea
                          id="atende-campo-resposta"
                          rows={5}
                          maxLength={8000}
                          value={textoResposta}
                          onChange={(e) => setTextoResposta(e.target.value)}
                          placeholder="Redija a resposta institucional para o cidadão…"
                        />
                      </Campo>
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <LoadingButton
                          estado={estadoRascunho}
                          variante="secundaria"
                          rotulo="Salvar rascunho"
                          rotuloEnviando="Salvando…"
                          rotuloSucesso="Salvo"
                          disabled={enviandoRevisao}
                          onClick={() => void salvarRascunho()}
                        />
                        <Button
                          variante="primaria"
                          disabled={enviandoRevisao || !textoResposta.trim()}
                          onClick={() => void enviarParaRevisao()}
                        >
                          <Send aria-hidden="true" focusable="false" size={14} />
                          {enviandoRevisao ? "Enviando…" : "Enviar para revisão"}
                        </Button>
                      </div>
                    </>
                  ) : (
                    <p className="m-0 text-xs text-texto-fraco">
                      Nenhum rascunho de resposta registrado até o momento.
                    </p>
                  )}
                </section>
              )}

              {/* Histórico recolhível de versões devolvidas */}
              {respostasDevolvidas.length > 0 && (
                <details className="rounded-painel border border-borda-cartao bg-trilho p-3.5">
                  <summary className="cursor-pointer text-xs font-semibold text-texto">
                    Histórico de versões devolvidas ({respostasDevolvidas.length})
                  </summary>
                  <ul className="m-0 mt-3 list-none space-y-2.5 p-0">
                    {respostasDevolvidas.map((rev) => (
                      <li
                        key={rev.id}
                        className="space-y-1.5 rounded-campo border border-borda-cartao bg-superficie p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-texto">
                            Versão {rev.versao} · Devolvida por {rev.revisor_nome ?? "aprovador"}
                          </span>
                          <span className="font-mono tabular-nums text-texto-fraco">
                            {dataHora(rev.atualizada_em)}
                          </span>
                        </div>
                        {rev.motivo_devolucao && (
                          <p className="m-0 rounded-campo border border-perigo bg-perigo-suave p-2 text-perigo">
                            <strong>Motivo:</strong> {rev.motivo_devolucao}
                          </p>
                        )}
                        <p className="m-0 whitespace-pre-wrap text-texto-fraco">{rev.texto}</p>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
