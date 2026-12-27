import { Check, CheckCircle2, Clock, ContactRound, Copy, ExternalLink, Pencil, RotateCcw, Send } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Alert } from "../components/ui/alert";
import { AvisoCifra } from "../components/ui/aviso-cifra";
import { FalhaDeCarga } from "../components/ui/falha-carga";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Textarea } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { TextoComMencoes } from "../components/ui/mencao";
import type { Mencionavel } from "../mesa/api";
import { BotaoEncaminhar } from "../equipe/ModalEncaminhar";
import { CampoMencoes } from "./CampoMencoes";
import { Dialog } from "../components/ui/dialog";
import { FormularioContato, type DadosContato } from "../components/ui/formulario-contato";
import type { ClienteCrm } from "../crm/api";
import { VincularPessoa } from "./VincularPessoa";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { HoldButton } from "../components/ui/hold-button";
import { Input } from "../components/ui/input";
import { LoadingButton, type EstadoAcao } from "../components/ui/loading-button";
import { SegmentedControl, type OpcaoSegmento } from "../components/ui/segmented-control";
import { StepProgress, type EtapaProgresso } from "../components/ui/step-progress";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import { hashDoDossie } from "../rota";
import { CLASSE_PRIORIDADE, PONTO_PRIORIDADE, ROTULO_PRIORIDADE, ROTULO_STATUS, dataCurta, dataHora } from "../mesa/regras";
import {
  ROTULO_ANDAMENTO,
  CANAIS_ENTREGA,
  ROTULO_CANAL,
  ROTULO_CANAL_ENTREGA,
  ROTULO_STATUS_ATENDE,
  ROTULO_STATUS_RESPOSTA,
  STATUS_TRIAGEM,
  mensagemErroAtende,
  type AreaDestino,
  type CanalEntrega,
  type ClienteAtende,
  type DemandaDetalhe,
  comoMencionavel,
  type OrgaoRj,
  type PessoaEncaminhamento,
  type StatusPublico,
  type StatusTriagem,
} from "./api";
import { EscolhaAreas, EscolhaPessoas, FLOW_VAZIO, FormularioFlow, flowParaApi, type EstadoFlow } from "./FormularioFlow";
import { MUNICIPIOS_RJ, nomeMunicipioRj } from "./municipios-rj";

type AbaProtocolo = "resumo" | "tramitacao" | "resposta";

/** Canais que a equipe escolhe no controle rápido ("outro" existe na API, mas não tem botão). */
const CANAIS_BOTAO: readonly CanalEntrega[] = CANAIS_ENTREGA.filter((c) => c !== "outro");

/** "DD/MM HH:MM" no fuso de São Paulo (o selo da entrega). */
export function dataHoraEntrega(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const partes = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const p = (tipo: string) => partes.find((x) => x.type === tipo)?.value ?? "";
  return `${p("day")}/${p("month")} ${p("hour")}:${p("minute")}`;
}


const ETAPAS_CICLO: readonly EtapaProgresso[] = [
  { id: "recebida", rotulo: "Recebida" },
  { id: "em_analise", rotulo: "Em análise" },
  { id: "encaminhada", rotulo: "Encaminhada" },
  { id: "respondida", rotulo: "Respondida" },
];

function indiceStatus(st: StatusPublico): number {
  const idx = ETAPAS_CICLO.findIndex((e) => e.id === st);
  return idx >= 0 ? idx : 0;
}

/** O status já avançou (ou há resposta aprovada): a API não deixa voltar ao início. */
function naoVolta(atual: StatusPublico, comRespostaAprovada: boolean): boolean {
  return comRespostaAprovada || atual === "encaminhada" || atual === "respondida";
}

/** A triagem só avança: quando não volta, resta manter ou arquivar (a API recusa o resto). */
function opcoesDeStatus(atual: StatusPublico, comRespostaAprovada: boolean): readonly StatusPublico[] {
  if (atual === "arquivada") return [atual];
  return naoVolta(atual, comRespostaAprovada) ? [atual, "arquivada"] : STATUS_TRIAGEM;
}

function dicaDoStatus(atual: StatusPublico, comRespostaAprovada: boolean): string {
  if (atual === "arquivada") return "Protocolo arquivado: a triagem não muda mais o status.";
  if (naoVolta(atual, comRespostaAprovada)) return "O status já avançou e não volta. Se for o caso, arquive.";
  return "Marcar como Respondida exige aprovação na aba Resposta.";
}

function tituloSugeridoEncaminhamento(d: DemandaDetalhe): string {
  const tema = d.tema?.trim();
  return tema ? `Protocolo ${d.protocolo} — ${tema}` : `Protocolo ${d.protocolo} — Demanda de atendimento`;
}

export interface DetalheProtocoloProps {
  cliente: ClienteAtende;
  demandaId: string;
  podeEscrever: boolean;
  /** Aba em que a gaveta abre (a lista abre "resposta" quando o card do Flow30 já foi concluído). */
  abaInicial?: AbaProtocolo;
  areasDestino?: readonly AreaDestino[];
  /** Quem tem acesso ao CRM30 liga o protocolo a uma pessoa da base. */
  clienteCrm?: ClienteCrm | undefined;
  aoFechar: () => void;
  aoAtualizar: () => void;
}

/**
 * Gaveta do protocolo do Disk30: quem pediu (nome, telefone, e-mail e endereço já à vista, para copiar), o card único
 * do Flow30 com quem faz e quem acompanha, a linha do tempo (a última atualização no topo) e a resposta ao cidadão.
 */
export function DetalheProtocolo({
  cliente,
  demandaId,
  podeEscrever,
  abaInicial = "resumo",
  areasDestino = [],
  clienteCrm,
  aoFechar,
  aoAtualizar,
}: DetalheProtocoloProps) {
  const { avisar } = useAvisos();
  const [demanda, setDemanda] = useState<DemandaDetalhe | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aba, setAba] = useState<AbaProtocolo>(abaInicial);
  const [copiado, setCopiado] = useState<string | null>(null);

  // Estado do formulário de triagem
  const [statusTriagem, setStatusTriagem] = useState<StatusPublico>("recebida");
  const [municipio, setMunicipio] = useState("");
  const [bairro, setBairro] = useState("");
  const [tema, setTema] = useState("");
  const [orgaoId, setOrgaoId] = useState("");
  const [orgaos, setOrgaos] = useState<OrgaoRj[]>([]);
  const [falhaOrgaos, setFalhaOrgaos] = useState(false);
  const [tentativaOrgaos, setTentativaOrgaos] = useState(0);
  const [editandoContato, setEditandoContato] = useState(false);
  const [salvandoContato, setSalvandoContato] = useState(false);
  const [estadoSalvar, setEstadoSalvar] = useState<EstadoAcao>("ocioso");
  const [confirmandoArquivo, setConfirmandoArquivo] = useState(false);

  // Execução no Flow30: criar o card (se ainda não existe) ou incluir apoio e pessoas (se já existe)
  const [flow, setFlow] = useState<EstadoFlow>(FLOW_VAZIO);
  const [maisAreas, setMaisAreas] = useState<string[]>([]);
  const [maisPessoas, setMaisPessoas] = useState<string[]>([]);
  const [pessoas, setPessoas] = useState<PessoaEncaminhamento[]>([]);
  const [textoMarcar, setTextoMarcar] = useState("");
  const mencionaveis = useMemo(() => pessoas.map(comoMencionavel), [pessoas]);
  function marcarPessoa(p: Mencionavel) {
    setMaisPessoas((atual) => (atual.includes(p.id) || atual.length >= 20 ? atual : [...atual, p.id]));
  }
  const [estadoEncaminhar, setEstadoEncaminhar] = useState<EstadoAcao>("ocioso");
  const [estadoIncluir, setEstadoIncluir] = useState<EstadoAcao>("ocioso");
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
  const [canalEntrega, setCanalEntrega] = useState<CanalEntrega | null>(null);
  const [entregando, setEntregando] = useState(false);

  const sincronizarEstado = useCallback((d: DemandaDetalhe) => {
    setDemanda(d);
    setStatusTriagem(d.status_publico);
    setMunicipio(d.municipio_ibge ?? "");
    setBairro(d.bairro ?? "");
    setTema(d.tema ?? "");
    setOrgaoId(d.orgao_rj?.id ?? "");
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
    if (!podeEscrever) return;
    let vivo = true;
    void cliente.orgaos().then((r) => {
      if (!vivo) return;
      setFalhaOrgaos(!r.ok);
      if (r.ok) setOrgaos(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, podeEscrever, tentativaOrgaos]);

  useEffect(() => {
    let vivo = true;
    void cliente.pessoas(null).then((r) => {
      if (vivo && r.ok) setPessoas(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  useEffect(() => {
    let vivo = true;
    setDemanda(null);
    setErro(null);
    setAba(abaInicial);
    setFlow(FLOW_VAZIO);
    setMaisAreas([]);
    setMaisPessoas([]);
    setErroEncaminhar(null);
    setNovaNota("");
    setErroNota(null);
    setErroResposta(null);
    setAbrindoDevolucao(false);
    setMotivoDevolucao("");
    setConfirmandoArquivo(false);
    setEditandoContato(false);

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
    };
  }, [cliente, demandaId, abaInicial, sincronizarEstado]);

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

  async function copiar(chave: string, texto: string | null) {
    if (!texto) return;
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(chave);
      setTimeout(() => setCopiado((atual) => (atual === chave ? null : atual)), 1500);
    } catch {
      setCopiado(null);
    }
  }

  async function salvarTriagem(arquivamentoConfirmado = false) {
    if (!demanda) return;
    // Arquivar não tem volta pela triagem: só vai depois da confirmação.
    if (statusTriagem === "arquivada" && demanda.status_publico !== "arquivada" && !arquivamentoConfirmado) {
      setConfirmandoArquivo(true);
      return;
    }
    setConfirmandoArquivo(false);
    setErro(null);
    setEstadoSalvar("enviando");
    const r = await cliente.triar(demanda.id, {
      // Só vai quando a pessoa escolhe outro: salvar bairro ou tema nunca mexe no status.
      ...(statusTriagem !== demanda.status_publico ? { status_publico: statusTriagem as StatusTriagem } : {}),
      municipio_ibge: municipio || null,
      bairro: bairro.trim() || null,
      tema: tema.trim() || null,
      // Só quando muda: regravar um órgão que saiu do catálogo seria recusado.
      ...(orgaoId !== (demanda.orgao_rj?.id ?? "") ? { orgao_rj_id: orgaoId || null } : {}),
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

  /** Contato e vínculo trocam só a demanda: o que está sendo digitado na triagem fica. */
  function atualizarDemanda(d: DemandaDetalhe) {
    setDemanda(d);
    aoAtualizar();
  }

  async function salvarContato(mudou: Partial<DadosContato>) {
    if (!demanda) return;
    setSalvandoContato(true);
    const r = await cliente.editarContato(demanda.id, mudou);
    setSalvandoContato(false);
    if (!r.ok) return avisar(mensagemErroAtende(r.codigo, r.status), "erro");
    setEditandoContato(false);
    atualizarDemanda(r.dados);
    avisar("Contato atualizado", "sucesso");
  }

  async function encaminharParaFlow() {
    if (!demanda) return;
    setErroEncaminhar(null);
    if (!flow.areaId) {
      setErroEncaminhar("Escolha a área principal no Flow30.");
      return;
    }
    setEstadoEncaminhar("enviando");
    const r = await cliente.encaminhar(demanda.id, {
      ...flowParaApi(flow),
      titulo: tituloSugeridoEncaminhamento(demanda),
    });
    if (!r.ok) {
      setEstadoEncaminhar("ocioso");
      setErroEncaminhar(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    sincronizarEstado(r.dados.demanda);
    setFlow(FLOW_VAZIO);
    setEstadoEncaminhar("sucesso");
    avisar("Card criado no Flow30", "sucesso");
    aoAtualizar();
    setTimeout(() => setEstadoEncaminhar("ocioso"), 1200);
  }

  async function incluirNoCard() {
    if (!demanda) return;
    setErroEncaminhar(null);
    if (maisAreas.length === 0 && maisPessoas.length === 0) {
      setErroEncaminhar("Escolha ao menos uma área ou uma pessoa para incluir.");
      return;
    }
    setEstadoIncluir("enviando");
    const r = await cliente.vincularFlow(demanda.id, { areas_apoio_ids: maisAreas, envolvidos_ids: maisPessoas });
    if (!r.ok) {
      setEstadoIncluir("ocioso");
      setErroEncaminhar(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    sincronizarEstado(r.dados);
    setMaisAreas([]);
    setMaisPessoas([]);
    setTextoMarcar("");
    setEstadoIncluir("sucesso");
    avisar("Equipe do card atualizada", "sucesso");
    aoAtualizar();
    setTimeout(() => setEstadoIncluir("ocioso"), 1200);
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

  async function registrarEntrega() {
    if (!demanda || canalEntrega === null) return;
    setErroResposta(null);
    setEntregando(true);
    const r = await cliente.entregarResposta(demanda.id, canalEntrega);
    setEntregando(false);
    if (!r.ok) {
      setErroResposta(mensagemErroAtende(r.codigo, r.status));
      if (r.codigo === "resposta_ja_entregue") await recarregar();
      return;
    }
    sincronizarEstado(r.dados);
    setCanalEntrega(null);
    avisar("Entrega da resposta registrada", "sucesso");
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

  const orgaosDaTriagem = orgaos.filter(
    (o) => o.id === orgaoId || !o.municipio_ibge || !municipio || o.municipio_ibge === municipio,
  );
  const temContato = Boolean(demanda?.contato?.nome || demanda?.contato?.telefone || demanda?.contato?.email);

  const titulo = demanda ? `Protocolo ${demanda.protocolo}` : "Detalhes do protocolo";
  const respostaAprovada = demanda?.respostas.find((r) => r.status === "aprovada") ?? null;
  const jaRespondido = demanda?.status_publico === "respondida" || respostaAprovada !== null;
  // Card cancelado é terminal: não conta como card do protocolo, que pode ganhar outro ou seguir sem.
  const cardAtual = demanda?.card_vinculado ?? null;
  const cardCancelado = cardAtual?.status === "cancelado" ? cardAtual : null;
  const cardVivo = cardCancelado ? null : cardAtual;
  const podeEncaminhar = podeEscrever && demanda !== null && demanda.status_publico !== "arquivada";
  const respostaEmRevisao = demanda?.respostas.find((r) => r.status === "em_revisao") ?? null;
  const respostaRascunho = demanda?.respostas.find((r) => r.status === "rascunho") ?? null;
  const respostasDevolvidas = demanda?.respostas.filter((r) => r.status === "devolvida") ?? [];

  return (
    <Dialog
      aberto
      variante="gaveta"
      sobretitulo="Disk30 · Protocolo"
      titulo={titulo}
      aoFechar={aoFechar}
      rodape={
        podeEscrever && demanda && aba === "resumo" ? (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Button variante="fantasma" onClick={aoFechar}>
                Fechar
              </Button>
              <BotaoEncaminhar tipo="protocolo" itemId={demanda.id} rotulo={demanda.protocolo} />
            </span>
            <LoadingButton
              estado={estadoSalvar}
              rotulo="Salvar triagem"
              rotuloEnviando="Salvando…"
              rotuloSucesso="Salvo"
              onClick={() => void salvarTriagem()}
            />
          </div>
        ) : (
          <div className="flex w-full items-center justify-end gap-2">
            {demanda && <BotaoEncaminhar tipo="protocolo" itemId={demanda.id} rotulo={demanda.protocolo} />}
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
                <TextoComMencoes
                  texto={demanda.relato}
                  pessoas={mencionaveis}
                  className="rounded-painel border border-borda-cartao bg-superficie p-3.5 leading-relaxed text-texto"
                />
              </section>

              {/* Quem pediu: tudo à vista e copiável */}
              <section aria-labelledby="atende-det-denunciante" className="rounded-painel border border-borda-cartao bg-trilho p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 id="atende-det-denunciante" className="m-0 text-sm font-bold text-texto">
                    Denunciante
                  </h3>
                  {demanda.aguardando_dias !== null && (
                    <span className="rounded-pilula border border-borda-cartao bg-superficie px-2.5 py-0.5 text-xs font-semibold tabular-nums text-texto">
                      {demanda.aguardando_dias === 0
                        ? "Aguarda desde hoje"
                        : `Aguarda há ${demanda.aguardando_dias} ${demanda.aguardando_dias === 1 ? "dia" : "dias"}`}
                    </span>
                  )}
                </div>
                {demanda.cifra_invalida === true ? (
                  <div className="mt-2.5 space-y-1.5">
                    <AvisoCifra />
                    <p className="m-0 text-sm text-texto-fraco">
                      As chaves de cifra do servidor não abrem o contato do denunciante deste protocolo. O relato, os
                      andamentos e as respostas seguem disponíveis.
                    </p>
                  </div>
                ) : demanda.contato === null && !demanda.endereco?.logradouro && !demanda.endereco?.cep ? (
                  <p className="m-0 mt-2.5 text-sm text-texto-fraco">Protocolo sem identificação do denunciante.</p>
                ) : (
                  <dl className="m-0 mt-3 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                    {(
                      [
                        ["nome", "Nome", demanda.contato?.nome ?? null, false],
                        ["telefone", "Telefone", demanda.contato?.telefone ?? null, true],
                        ["email", "E-mail", demanda.contato?.email ?? null, true],
                        [
                          "endereco",
                          "Endereço",
                          [demanda.endereco?.logradouro, demanda.endereco?.complemento, demanda.endereco?.bairro, nomeMunicipioRj(demanda.endereco?.municipio_ibge ?? null), demanda.endereco?.cep]
                            .filter(Boolean)
                            .join(", ") || null,
                          false,
                        ],
                      ] as const
                    ).map(([chave, rotulo, valor, mono]) => (
                      <div key={chave} className="min-w-0">
                        <dt className="etiqueta text-texto-fraco">{rotulo}</dt>
                        <dd className="m-0 mt-0.5 flex items-start gap-1.5">
                          <span className={cn("min-w-0 break-words text-texto", mono && "font-mono text-xs tabular-nums")}>
                            {valor ?? "—"}
                          </span>
                          {valor && (
                            <button
                              type="button"
                              aria-label={`Copiar ${rotulo.toLowerCase()}`}
                              onClick={() => void copiar(chave, valor)}
                              className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent text-texto-fraco transicao hover:text-texto"
                            >
                              {copiado === chave ? (
                                <Check aria-hidden="true" focusable="false" size={13} />
                              ) : (
                                <Copy aria-hidden="true" focusable="false" size={13} />
                              )}
                            </button>
                          )}
                        </dd>
                      </div>
                    ))}
                    {demanda.orgao_rj && (
                      <div className="min-w-0 sm:col-span-2">
                        <dt className="etiqueta text-texto-fraco">Órgão</dt>
                        <dd className="m-0 mt-0.5 text-texto">
                          {demanda.orgao_rj.sigla} · {demanda.orgao_rj.nome}
                        </dd>
                      </div>
                    )}
                  </dl>
                )}
                {demanda.contato?.mascarado && (
                  <p className="m-0 mt-2.5 text-xs text-texto-fraco">Telefone e e-mail parciais para o seu perfil.</p>
                )}
                {podeEscrever && demanda.cifra_invalida !== true && (
                  <div className="mt-3">
                    {editandoContato && !demanda.pessoa_id && (
                      <p role="note" className="m-0 mb-3 text-xs text-texto-fraco">
                        Salvar liga este protocolo ao CRM30 (ao cadastro de mesmo telefone ou e-mail, ou a um novo), e o
                        vínculo não se desfaz pela tela.
                        {clienteCrm ? " Se a pessoa já está na base, use antes “Vincular pessoa do CRM30”." : ""}
                      </p>
                    )}
                    {editandoContato ? (
                      <FormularioContato
                        atual={{
                          nome: demanda.contato?.nome ?? null,
                          telefone: demanda.contato?.telefone ?? null,
                          email: demanda.contato?.email ?? null,
                        }}
                        mascarado={demanda.contato?.mascarado === true}
                        salvando={salvandoContato}
                        aoCancelar={() => setEditandoContato(false)}
                        aoSalvar={(mudou) => void salvarContato(mudou)}
                      />
                    ) : (
                      <Button variante="secundaria" tamanho="compacto" onClick={() => setEditandoContato(true)}>
                        <Pencil aria-hidden="true" focusable="false" size={14} />
                        {temContato ? "Editar contato" : "Incluir contato"}
                      </Button>
                    )}
                  </div>
                )}
                {podeEscrever && clienteCrm && !demanda.pessoa_id && demanda.cifra_invalida !== true && (
                  <VincularPessoa
                    key={demanda.id}
                    cliente={cliente}
                    clienteCrm={clienteCrm}
                    demandaId={demanda.id}
                    aoVincular={(d) => {
                      setEditandoContato(false);
                      atualizarDemanda(d);
                      avisar("Protocolo vinculado ao CRM30", "sucesso");
                    }}
                  />
                )}
                {demanda.pessoa_id && (
                  <p className="m-0 mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-borda pt-3 text-sm text-texto">
                    <ContactRound aria-hidden="true" focusable="false" size={15} className="shrink-0 text-texto-fraco" />
                    <span className="tabular-nums">
                      Vinculado ao CRM30
                      {typeof demanda.total_protocolos_cidadao === "number"
                        ? ` · ${demanda.total_protocolos_cidadao} ${demanda.total_protocolos_cidadao === 1 ? "protocolo" : "protocolos"} deste cidadão`
                        : ""}
                    </span>
                    <a
                      href={hashDoDossie(demanda.pessoa_id)}
                      className="font-semibold text-link underline-offset-2 hover:underline"
                    >
                      Abrir o dossiê 360°
                    </a>
                  </p>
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
                      dica={dicaDoStatus(demanda.status_publico, respostaAprovada !== null)}
                    >
                      <Seletor
                        id="atende-triagem-status"
                        value={statusTriagem}
                        aoMudar={(escolha) => setStatusTriagem(escolha as StatusPublico)}
                        disabled={demanda.status_publico === "arquivada"}
                      >
                        {opcoesDeStatus(demanda.status_publico, respostaAprovada !== null).map((st) => (
                          <option key={st} value={st}>
                            {ROTULO_STATUS_ATENDE[st]}
                          </option>
                        ))}
                      </Seletor>
                    </Campo>
                    <Campo id="atende-triagem-mun" rotulo="Município (RJ)">
                      <Seletor
                        id="atende-triagem-mun"
                        buscavel
                        buscaPlaceholder="Buscar município…"
                        value={municipio}
                        aoMudar={(escolha) => setMunicipio(escolha)}
                      >
                        <option value="">Não informado</option>
                        {MUNICIPIOS_RJ.map((m) => (
                          <option key={m.codigo} value={m.codigo}>
                            {m.nome}
                          </option>
                        ))}
                      </Seletor>
                    </Campo>
                    {falhaOrgaos && (
                      <FalhaDeCarga texto="Não foi possível carregar a lista de órgãos." aoTentar={() => setTentativaOrgaos((n) => n + 1)} />
                    )}
                    <Campo id="atende-triagem-orgao" rotulo="Órgão relacionado">
                      <Seletor
                        id="atende-triagem-orgao"
                        buscavel
                        buscaPlaceholder="Buscar órgão…"
                        value={orgaoId}
                        aoMudar={(escolha) => setOrgaoId(escolha)}
                      >
                        <option value="">Não informado</option>
                        {demanda.orgao_rj && !orgaosDaTriagem.some((o) => o.id === demanda.orgao_rj?.id) && (
                          <option value={demanda.orgao_rj.id}>
                            {demanda.orgao_rj.sigla} · {demanda.orgao_rj.nome}
                          </option>
                        )}
                        {orgaosDaTriagem.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.sigla} · {o.nome}
                          </option>
                        ))}
                      </Seletor>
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

              {/* Card único no Flow30 (um protocolo, um card) */}
              <section aria-labelledby="atende-det-flow" className="space-y-3 rounded-painel border border-borda-cartao bg-superficie p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 id="atende-det-flow" className="m-0 text-sm font-bold text-texto">
                    Execução no Flow30
                  </h3>
                  <Badge variante="neutro">1 protocolo · 1 card</Badge>
                </div>

                {cardCancelado && (
                  <div className="space-y-2">
                    <Alert variante="neutro">
                      <strong>O card foi cancelado no Flow30</strong> ({cardCancelado.area_nome}). O histórico fica na
                      Tramitação.{" "}
                      {podeEncaminhar &&
                        (jaRespondido
                          ? "Encaminhe para um novo card ou arquive sem card."
                          : "Encaminhe para um novo card ou siga sem card: responda na aba Resposta ou arquive.")}
                    </Alert>
                    <div className="flex flex-wrap items-center gap-2">
                      {podeEncaminhar && (
                        <>
                          {!jaRespondido && (
                            <Button variante="secundaria" tamanho="compacto" onClick={() => setAba("resposta")}>
                              Responder sem card
                            </Button>
                          )}
                          <Button
                            variante="fantasma"
                            tamanho="compacto"
                            onClick={() => {
                              setStatusTriagem("arquivada");
                              setConfirmandoArquivo(true);
                            }}
                          >
                            Arquivar sem card
                          </Button>
                        </>
                      )}
                      {cardCancelado.pode_abrir && (
                        <a
                          href={`#/mesa/card/${cardCancelado.id}`}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-link underline-offset-2 hover:underline"
                        >
                          Ver o card cancelado
                          <ExternalLink aria-hidden="true" focusable="false" size={12} />
                        </a>
                      )}
                    </div>
                  </div>
                )}

                {cardVivo ? (
                  <>
                    <div className="space-y-2 rounded-campo border border-borda-cartao bg-trilho p-3 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex flex-wrap items-center gap-2">
                          <Badge variante="destaque">
                            {ROTULO_STATUS[cardVivo.status as keyof typeof ROTULO_STATUS] ?? cardVivo.status}
                          </Badge>
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 rounded-pilula border px-2 py-0.5 text-xs font-semibold",
                              CLASSE_PRIORIDADE[cardVivo.prioridade],
                            )}
                          >
                            <span aria-hidden="true" className={cn("size-1.5 rounded-full", PONTO_PRIORIDADE[cardVivo.prioridade])} />
                            {ROTULO_PRIORIDADE[cardVivo.prioridade]}
                          </span>
                          {cardVivo.prazo_conclusao && (
                            <span className="text-xs tabular-nums text-texto-fraco">
                              Prazo {dataCurta(cardVivo.prazo_conclusao)}
                            </span>
                          )}
                        </span>
                        {cardVivo.pode_abrir ? (
                          <a
                            href={`#/mesa/card/${cardVivo.id}`}
                            className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-link underline-offset-2 hover:underline"
                          >
                            Abrir no Flow30
                            <ExternalLink aria-hidden="true" focusable="false" size={12} />
                          </a>
                        ) : (
                          <span className="text-xs text-texto-fraco">Sem acesso ao card</span>
                        )}
                      </div>
                      <dl className="m-0 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                        <div>
                          <dt className="etiqueta text-texto-fraco">Área principal</dt>
                          <dd className="m-0 mt-0.5 text-texto">{cardVivo.area_nome}</dd>
                        </div>
                        <div>
                          <dt className="etiqueta text-texto-fraco">Responsável</dt>
                          <dd className="m-0 mt-0.5 text-texto">{cardVivo.responsavel_nome ?? "Ainda sem responsável"}</dd>
                        </div>
                        <div>
                          <dt className="etiqueta text-texto-fraco">Mais áreas</dt>
                          <dd className="m-0 mt-0.5 text-texto">
                            {cardVivo.areas_apoio.map((a) => a.nome).join(", ") || "—"}
                          </dd>
                        </div>
                        <div className="sm:col-span-3">
                          <dt className="etiqueta text-texto-fraco">Pessoas envolvidas</dt>
                          <dd className="m-0 mt-0.5 text-texto">
                            {cardVivo.envolvidos.map((e) => e.nome).join(", ") || "—"}
                          </dd>
                        </div>
                      </dl>
                    </div>

                    {podeEscrever && (
                      <div className="space-y-3 border-t border-borda pt-3">
                        <p className="m-0 text-xs text-texto-fraco">Incluir mais áreas ou pessoas neste card:</p>
                        {erroEncaminhar && <Alert variante="perigo">{erroEncaminhar}</Alert>}
                        <EscolhaAreas
                          rotulo="Incluir áreas"
                          areas={areasDestino.filter(
                            (a) =>
                              a.id !== cardVivo.area_id &&
                              !cardVivo.areas_apoio.some((x) => x.id === a.id),
                          )}
                          marcadas={maisAreas}
                          aoMudar={setMaisAreas}
                        />
                        <Campo id="atende-marcar-arroba" rotulo="Marcar pessoas com @">
                          <CampoMencoes
                            id="atende-marcar-arroba"
                            rows={1}
                            maxLength={200}
                            valor={textoMarcar}
                            aoMudar={setTextoMarcar}
                            pessoas={mencionaveis.filter(
                              (p) => !cardVivo.envolvidos.some((e) => e.id === p.id),
                            )}
                            aoMarcar={marcarPessoa}
                            placeholder="Digite @ e o nome ou o @handle"
                            dica="Cada pessoa marcada entra em “Incluir pessoas” abaixo; só depois de “Incluir no card” ela é adicionada e recebe aviso no Sininho."
                          />
                        </Campo>
                        <EscolhaPessoas
                          id="atende-incluir-pessoas"
                          rotulo="Incluir pessoas"
                          pessoas={pessoas}
                          escolhidas={maisPessoas}
                          aoMudar={setMaisPessoas}
                          excluir={cardVivo.envolvidos.map((e) => e.id)}
                        />
                        <div className="flex justify-end">
                          <LoadingButton
                            estado={estadoIncluir}
                            variante="secundaria"
                            rotulo="Incluir no card"
                            rotuloEnviando="Incluindo…"
                            rotuloSucesso="Incluído"
                            onClick={() => void incluirNoCard()}
                          />
                        </div>
                      </div>
                    )}
                  </>
                ) : podeEncaminhar ? (
                  <div className="space-y-3">
                    <p className="m-0 text-xs text-texto-fraco">
                      {cardCancelado
                        ? "Crie um novo card, na mesma área ou em outra:"
                        : "Este protocolo ainda não tem card. Crie o card único no Flow30, se precisar de execução:"}
                    </p>
                    {erroEncaminhar && <Alert variante="perigo">{erroEncaminhar}</Alert>}
                    <FormularioFlow
                      cliente={cliente}
                      areas={areasDestino}
                      valor={flow}
                      aoMudar={setFlow}
                      idBase="atende-enc"
                      semArea="Escolha a área"
                    />
                    <div className="flex justify-end">
                      <LoadingButton
                        estado={estadoEncaminhar}
                        variante="primaria"
                        rotulo={cardCancelado ? "Criar novo card no Flow30" : "Criar card no Flow30"}
                        rotuloEnviando="Criando…"
                        rotuloSucesso="Criado"
                        onClick={() => void encaminharParaFlow()}
                      />
                    </div>
                  </div>
                ) : cardCancelado ? null : (
                  <p className="m-0 text-xs text-texto-fraco">Sem card no Flow30.</p>
                )}
              </section>
            </div>
          )}

          {/* ABA 2: TRAMITAÇÃO */}
          {aba === "tramitacao" && (
            <div className="space-y-4">
              {podeEscrever && (
                <section aria-labelledby="atende-nova-nota" className="space-y-2 rounded-painel border border-borda-cartao bg-trilho p-3.5">
                  <h3 id="atende-nova-nota" className="sr-only">
                    Registrar atualização
                  </h3>
                  {erroNota && <Alert variante="perigo">{erroNota}</Alert>}
                  <Textarea
                    id="atende-campo-nota"
                    aria-label="Atualização"
                    rows={2}
                    maxLength={2000}
                    value={novaNota}
                    onChange={(e) => setNovaNota(e.target.value)}
                    placeholder="Registre uma atualização: ofício enviado, retorno do órgão, contato com a pessoa…"
                  />
                  <div className="flex justify-end">
                    <LoadingButton
                      estado={estadoNota}
                      variante="primaria"
                      tamanho="compacto"
                      rotulo="Registrar"
                      rotuloEnviando="Registrando…"
                      rotuloSucesso="Registrada"
                      onClick={() => void registrarNotaInterna()}
                    />
                  </div>
                </section>
              )}

              <section aria-labelledby="atende-linha-tempo">
                <h3 id="atende-linha-tempo" className="etiqueta m-0 mb-3 text-texto-fraco">
                  Linha do tempo
                </h3>
                {demanda.andamentos.length === 0 ? (
                  <p className="m-0 text-xs text-texto-fraco">Nada registrado ainda.</p>
                ) : (
                  <ol className="m-0 list-none p-0">
                    {demanda.andamentos.map((a, i) => (
                      <li key={a.id} className="relative flex gap-3 pb-5 last:pb-0">
                        {i < demanda.andamentos.length - 1 && (
                          <span aria-hidden="true" className="absolute top-3 bottom-0 left-[5px] w-px bg-borda-cartao" />
                        )}
                        <span
                          aria-hidden="true"
                          className={cn(
                            "relative z-10 mt-1 size-[11px] shrink-0 rounded-full border-2",
                            a.tipo.startsWith("flow_")
                              ? "border-estagio-a-fazer bg-superficie"
                              : "border-acento bg-superficie",
                            i === 0 && "bg-acento",
                          )}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                            <span className="text-sm font-semibold text-texto">{ROTULO_ANDAMENTO[a.tipo]}</span>
                            <time dateTime={a.criado_em} className="font-mono text-xs font-medium tabular-nums text-texto">
                              {dataHora(a.criado_em)}
                            </time>
                          </div>
                          {a.ator_nome && <p className="m-0 text-xs text-texto-fraco">Por {a.ator_nome}</p>}
                          {a.nota && (
                            <p className="m-0 mt-1.5 rounded-campo bg-trilho p-2.5 text-xs leading-relaxed whitespace-pre-wrap text-texto">
                              {a.nota}
                            </p>
                          )}
                        </div>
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
                  <p className="m-0 text-xs text-sucesso">Aprovada por {respostaAprovada.revisor_nome ?? "perfil aprovador"}.</p>
                  <div className="flex flex-wrap items-center gap-2 border-t border-borda pt-3">
                    <Button
                      variante="secundaria"
                      tamanho="compacto"
                      onClick={() => void copiar("resposta-aprovada", respostaAprovada.texto)}
                    >
                      {copiado === "resposta-aprovada" ? (
                        <Check aria-hidden="true" focusable="false" size={14} />
                      ) : (
                        <Copy aria-hidden="true" focusable="false" size={14} />
                      )}
                      {copiado === "resposta-aprovada" ? "Copiado!" : "Copiar resposta aprovada"}
                    </Button>
                    {demanda.resposta_entregue_em ? (
                      <Badge variante="sucesso">
                        Entregue via{" "}
                        {ROTULO_CANAL_ENTREGA[demanda.resposta_entregue_canal ?? "outro"]} em{" "}
                        <span className="tabular-nums">{dataHoraEntrega(demanda.resposta_entregue_em)}</span>
                      </Badge>
                    ) : null}
                  </div>
                  {!demanda.resposta_entregue_em && podeEscrever && (
                    <div role="group" aria-label="Registrar entrega ao cidadão" className="space-y-2 rounded-campo border border-borda-cartao bg-superficie p-3">
                      <p className="m-0 text-sm font-semibold text-texto">Registrar entrega ao cidadão</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <div role="group" aria-label="Canal da entrega" className="inline-flex flex-wrap gap-1">
                          {CANAIS_BOTAO.map((c) => (
                            <Button
                              key={c}
                              variante={canalEntrega === c ? "primaria" : "secundaria"}
                              tamanho="compacto"
                              aria-pressed={canalEntrega === c}
                              onClick={() => setCanalEntrega(c)}
                            >
                              {ROTULO_CANAL_ENTREGA[c]}
                            </Button>
                          ))}
                        </div>
                        <Button
                          variante="primaria"
                          tamanho="compacto"
                          disabled={canalEntrega === null || entregando}
                          onClick={() => void registrarEntrega()}
                        >
                          {entregando ? "Registrando…" : "Confirmar entrega"}
                        </Button>
                      </div>
                      <p className="m-0 text-xs text-texto-fraco">
                        Copie a resposta, envie pelo canal escolhido e registre aqui. O sistema não envia a mensagem.
                      </p>
                    </div>
                  )}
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
      {demanda && confirmandoArquivo && (
        <Dialog
          aberto
          aoFechar={() => setConfirmandoArquivo(false)}
          titulo="Arquivar o protocolo?"
          rodape={
            <div className="flex justify-end gap-2">
              <Button onClick={() => setConfirmandoArquivo(false)}>Cancelar</Button>
              <Button variante="perigo" onClick={() => void salvarTriagem(true)}>
                Arquivar protocolo
              </Button>
            </div>
          }
        >
          <p className="m-0 text-sm text-texto">
            O protocolo {demanda.protocolo} passa a Arquivada. O arquivamento não pode ser desfeito pela triagem.
          </p>
        </Dialog>
      )}
    </Dialog>
  );
}
