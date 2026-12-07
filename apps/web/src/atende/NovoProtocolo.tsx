import { ArrowLeft, ArrowRight, Check, Copy, Lock } from "lucide-react";
import { useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo, Select, Textarea } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { LoadingButton, type EstadoAcao } from "../components/ui/loading-button";
import { StepProgress, type EtapaProgresso } from "../components/ui/step-progress";
import {
  CANAIS_ABERTURA,
  ROTULO_CANAL,
  mensagemErroAtende,
  type CanalAbertura,
  type ClienteAtende,
  type DemandaCriada,
} from "./api";
import { MUNICIPIOS_RJ } from "./municipios-rj";

const ETAPAS: readonly EtapaProgresso[] = [
  { id: "relato", rotulo: "Relato e origem" },
  { id: "contato", rotulo: "Contato (LGPD)" },
  { id: "protocolo", rotulo: "Protocolo" },
];

export interface NovoProtocoloProps {
  cliente: ClienteAtende;
  aoFechar: () => void;
  aoCriar: (demanda: DemandaCriada) => void;
}

/**
 * Modal "Novo protocolo" do Atende30 em 3 etapas com StepProgress e LoadingButton.
 * Na etapa 3, exibe o código de consulta uma única vez com botão de cópia.
 */
export function NovoProtocolo({ cliente, aoFechar, aoCriar }: NovoProtocoloProps) {
  const [etapa, setEtapa] = useState(0);
  const [canal, setCanal] = useState<CanalAbertura>("presencial");
  const [municipio, setMunicipio] = useState("3304557"); // Rio de Janeiro como padrão editável
  const [bairro, setBairro] = useState("");
  const [tema, setTema] = useState("");
  const [relato, setRelato] = useState("");
  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [email, setEmail] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [estadoEnvio, setEstadoEnvio] = useState<EstadoAcao>("ocioso");
  const [criada, setCriada] = useState<DemandaCriada | null>(null);
  const [copiado, setCopiado] = useState(false);

  function avancarParaContato() {
    if (!relato.trim()) {
      setErro("Descreva o relato da demanda antes de continuar.");
      return;
    }
    setErro(null);
    setEtapa(1);
  }

  async function salvarProtocolo() {
    setErro(null);
    const temContato = Boolean(nome.trim() || telefone.trim() || email.trim());
    setEstadoEnvio("enviando");
    const r = await cliente.criar({
      canal,
      municipio_ibge: municipio || null,
      bairro: bairro.trim() || null,
      tema: tema.trim() || null,
      relato: relato.trim(),
      contato: temContato
        ? {
            nome: nome.trim() || null,
            telefone: telefone.trim() || null,
            email: email.trim() || null,
          }
        : null,
    });
    if (!r.ok) {
      setEstadoEnvio("ocioso");
      setErro(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    setEstadoEnvio("sucesso");
    setCriada(r.dados);
    setEtapa(2);
    aoCriar(r.dados);
  }

  async function copiarCodigo() {
    if (!criada) return;
    try {
      await navigator.clipboard.writeText(`Protocolo ${criada.protocolo} · Código ${criada.codigo_consulta}`);
      setCopiado(true);
    } catch {
      setCopiado(false);
    }
  }

  const rodape =
    etapa === 0 ? (
      <div className="flex w-full items-center justify-between gap-2">
        <Button variante="fantasma" onClick={aoFechar}>
          Cancelar
        </Button>
        <Button variante="primaria" onClick={avancarParaContato}>
          Continuar
          <ArrowRight aria-hidden="true" focusable="false" size={15} />
        </Button>
      </div>
    ) : etapa === 1 ? (
      <div className="flex w-full items-center justify-between gap-2">
        <Button variante="secundaria" onClick={() => setEtapa(0)} disabled={estadoEnvio === "enviando"}>
          <ArrowLeft aria-hidden="true" focusable="false" size={15} />
          Voltar
        </Button>
        <LoadingButton
          estado={estadoEnvio}
          rotulo="Gerar protocolo"
          rotuloEnviando="Gerando…"
          rotuloSucesso="Gerado"
          onClick={() => void salvarProtocolo()}
        />
      </div>
    ) : (
      <div className="flex w-full justify-end">
        <Button variante="primaria" onClick={aoFechar}>
          Concluir
        </Button>
      </div>
    );

  return (
    <Dialog
      aberto
      sobretitulo="Atende30 · Atendimento"
      titulo="Novo protocolo"
      tamanho="largo"
      aoFechar={aoFechar}
      rodape={rodape}
    >
      <div className="space-y-4">
        <StepProgress etapas={ETAPAS} atual={etapa} />
        {erro && <Alert variante="perigo">{erro}</Alert>}

        {etapa === 0 && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Campo id="atende-canal" rotulo="Canal de entrada">
                <Select
                  id="atende-canal"
                  value={canal}
                  onChange={(e) => setCanal(e.target.value as CanalAbertura)}
                >
                  {CANAIS_ABERTURA.map((c) => (
                    <option key={c} value={c}>
                      {ROTULO_CANAL[c]}
                    </option>
                  ))}
                </Select>
              </Campo>
              <Campo id="atende-municipio" rotulo="Município (RJ)">
                <Select
                  id="atende-municipio"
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
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Campo id="atende-bairro" rotulo="Bairro">
                <Input
                  id="atende-bairro"
                  maxLength={120}
                  value={bairro}
                  onChange={(e) => setBairro(e.target.value)}
                  placeholder="Ex.: Tijuca"
                />
              </Campo>
              <Campo id="atende-tema" rotulo="Tema">
                <Input
                  id="atende-tema"
                  maxLength={120}
                  value={tema}
                  onChange={(e) => setTema(e.target.value)}
                  placeholder="Ex.: Saúde, Educação, Mobilidade"
                />
              </Campo>
            </div>
            <Campo
              id="atende-relato"
              rotulo="Relato da demanda"
              dica="Evite colar telefone ou e-mail no relato: os dados de contato ficam cifrados na próxima etapa."
            >
              <Textarea
                id="atende-relato"
                rows={4}
                maxLength={4000}
                value={relato}
                onChange={(e) => setRelato(e.target.value)}
                placeholder="Descreva objetivamente a demanda do cidadão…"
              />
            </Campo>
          </div>
        )}

        {etapa === 1 && (
          <div className="space-y-3">
            <div className="flex items-start gap-2.5 rounded-painel border border-borda-cartao bg-trilho p-3 text-xs text-texto-fraco">
              <Lock aria-hidden="true" focusable="false" size={15} className="mt-0.5 shrink-0 text-texto" />
              <p className="m-0">
                <strong className="font-semibold text-texto">Proteção LGPD (ADR 0005):</strong> nome, telefone e e-mail
                são cifrados com chave exclusiva por protocolo (AES-256-GCM) e só podem ser revelados com registro na
                trilha de auditoria. Etapa opcional para demandas anônimas.
              </p>
            </div>
            <Campo id="atende-nome" rotulo="Nome do cidadão (opcional)">
              <Input
                id="atende-nome"
                maxLength={200}
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                placeholder="Nome completo"
              />
            </Campo>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Campo id="atende-tel" rotulo="Telefone com DDD (opcional)" dica="Ex.: (21) 99999-9999">
                <Input
                  id="atende-tel"
                  maxLength={40}
                  value={telefone}
                  onChange={(e) => setTelefone(e.target.value)}
                  placeholder="(21) 99999-9999"
                />
              </Campo>
              <Campo id="atende-email" rotulo="E-mail (opcional)">
                <Input
                  id="atende-email"
                  type="email"
                  maxLength={254}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="cidadao@exemplo.invalid"
                />
              </Campo>
            </div>
          </div>
        )}

        {etapa === 2 && criada && (
          <div className="space-y-4">
            <Alert variante="sucesso">
              Protocolo registrado com sucesso. Anote o código de consulta abaixo — por segurança, ele é exibido{" "}
              <strong>uma única vez</strong>.
            </Alert>
            <div className="grid grid-cols-1 gap-3 rounded-painel border border-borda-cartao bg-trilho p-4 sm:grid-cols-2">
              <div>
                <p className="etiqueta m-0 text-texto-fraco">Protocolo</p>
                <p className="m-0 mt-1 font-mono text-xl font-bold tabular-nums text-texto">{criada.protocolo}</p>
              </div>
              <div>
                <p className="etiqueta m-0 text-texto-fraco">Código de consulta (uso único)</p>
                <p className="m-0 mt-1 font-mono text-xl font-bold tabular-nums text-texto">{criada.codigo_consulta}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button variante="secundaria" tamanho="compacto" onClick={() => void copiarCodigo()}>
                {copiado ? (
                  <>
                    <Check aria-hidden="true" focusable="false" size={14} />
                    Copiado
                  </>
                ) : (
                  <>
                    <Copy aria-hidden="true" focusable="false" size={14} />
                    Copiar protocolo e código
                  </>
                )}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
