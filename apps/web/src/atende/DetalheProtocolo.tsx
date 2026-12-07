import { Eye, EyeOff, Lock, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Select } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { LoadingButton, type EstadoAcao } from "../components/ui/loading-button";
import { StepProgress, type EtapaProgresso } from "../components/ui/step-progress";
import { useAvisos } from "../components/ui/toast";
import { dataHora } from "../mesa/regras";
import {
  ROTULO_CANAL,
  ROTULO_STATUS_ATENDE,
  STATUS_TRIAGEM,
  mensagemErroAtende,
  type ClienteAtende,
  type ContatoResposta,
  type DemandaDetalhe,
  type StatusPublico,
  type StatusTriagem,
} from "./api";
import { MUNICIPIOS_RJ, nomeMunicipioRj } from "./municipios-rj";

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

export interface DetalheProtocoloProps {
  cliente: ClienteAtende;
  demandaId: string;
  podeEscrever: boolean;
  exigeMotivoContato: boolean;
  aoFechar: () => void;
  aoAtualizar: () => void;
}

/**
 * Gaveta de detalhe e triagem de um protocolo do Atende30.
 * Bloco de contato LGPD nasce sempre recolhido e limpa os dados da memória ao fechar ou trocar de demanda.
 */
export function DetalheProtocolo({
  cliente,
  demandaId,
  podeEscrever,
  exigeMotivoContato,
  aoFechar,
  aoAtualizar,
}: DetalheProtocoloProps) {
  const { avisar } = useAvisos();
  const [demanda, setDemanda] = useState<DemandaDetalhe | null>(null);
  const [erro, setErro] = useState<string | null>(null);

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

  useEffect(() => {
    let vivo = true;
    setDemanda(null);
    setErro(null);
    setContato(null);
    setMotivo("");
    setErroContato(null);

    void cliente.detalhar(demandaId).then((r) => {
      if (!vivo) return;
      if (!r.ok) {
        setErro(mensagemErroAtende(r.codigo, r.status));
        return;
      }
      setDemanda(r.dados);
      const st = r.dados.status_publico;
      setStatusTriagem(st === "em_analise" || st === "arquivada" ? st : "recebida");
      setMunicipio(r.dados.municipio_ibge ?? "");
      setBairro(r.dados.bairro ?? "");
      setTema(r.dados.tema ?? "");
    });

    return () => {
      vivo = false;
      setContato(null);
    };
  }, [cliente, demandaId]);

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
    setDemanda(r.dados);
    setEstadoSalvar("sucesso");
    avisar("Triagem atualizada", "sucesso");
    aoAtualizar();
    setTimeout(() => setEstadoSalvar("ocioso"), 1200);
  }

  const titulo = demanda ? `Protocolo ${demanda.protocolo}` : "Detalhes do protocolo";

  return (
    <Dialog
      aberto
      variante="gaveta"
      sobretitulo="Atende30 · Triagem e LGPD"
      titulo={titulo}
      aoFechar={() => {
        setContato(null);
        aoFechar();
      }}
      rodape={
        podeEscrever && demanda ? (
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
        ) : undefined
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
                <Badge variante={demanda.status_publico === "arquivada" ? "neutro" : "destaque"}>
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
                  dica="Marcar como Respondida exige aprovação humana (em_revisao, PR #49)."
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
        </div>
      )}
    </Dialog>
  );
}
