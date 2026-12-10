import { Check, Copy } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo, Select } from "../components/ui/campos";
import { Combobox } from "../components/ui/combobox";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { LoadingButton, type EstadoAcao } from "../components/ui/loading-button";
import {
  CANAIS_ABERTURA,
  ROTULO_CANAL,
  mensagemErroAtende,
  type AreaDestino,
  type CanalAbertura,
  type ClienteAtende,
  type DemandaCriada,
  type OrgaoRj,
  comoMencionavel,
  type PessoaEncaminhamento,
} from "./api";
import type { Mencionavel } from "../mesa/api";
import { CampoMencoes } from "./CampoMencoes";
import { FLOW_VAZIO, FormularioFlow, flowParaApi, type EstadoFlow } from "./FormularioFlow";
import { MUNICIPIOS_RJ } from "./municipios-rj";

const MAX_ENVOLVIDOS = 20;

export interface NovoProtocoloProps {
  cliente: ClienteAtende;
  areasDestino: readonly AreaDestino[];
  aoFechar: () => void;
  aoCriar: (demanda: DemandaCriada) => void;
}

function Bloco({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <fieldset className="m-0 min-w-0 space-y-3 rounded-painel border border-borda-cartao bg-cartao p-4">
      <legend className="etiqueta px-1 text-texto-fraco">{titulo}</legend>
      {children}
    </fieldset>
  );
}

/**
 * "Novo protocolo" do Disk30: um formulário contínuo em quatro blocos (denunciante, local e órgão, demanda e execução
 * no Flow30). Ao salvar, cria o protocolo e o card único do Flow30 numa chamada só e mostra o código de consulta.
 */
export function NovoProtocolo({ cliente, areasDestino, aoFechar, aoCriar }: NovoProtocoloProps) {
  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [email, setEmail] = useState("");
  const [municipio, setMunicipio] = useState("3304557"); // Rio de Janeiro como padrão editável
  const [bairro, setBairro] = useState("");
  const [cep, setCep] = useState("");
  const [logradouro, setLogradouro] = useState("");
  const [complemento, setComplemento] = useState("");
  const [orgaoId, setOrgaoId] = useState("");
  const [orgaos, setOrgaos] = useState<OrgaoRj[]>([]);
  const [canal, setCanal] = useState<CanalAbertura>("presencial");
  const [tema, setTema] = useState("");
  const [relato, setRelato] = useState("");
  const [flow, setFlow] = useState<EstadoFlow>(FLOW_VAZIO);
  const [erro, setErro] = useState<string | null>(null);
  const [estadoEnvio, setEstadoEnvio] = useState<EstadoAcao>("ocioso");
  const [criada, setCriada] = useState<DemandaCriada | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [pessoas, setPessoas] = useState<PessoaEncaminhamento[]>([]);

  useEffect(() => {
    let vivo = true;
    void cliente.orgaos().then((r) => {
      if (vivo && r.ok) setOrgaos(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  // Membros ativos para o "@" do relato (só id, nome e @handle).
  useEffect(() => {
    let vivo = true;
    void cliente.pessoas(null).then((r) => {
      if (vivo && r.ok) setPessoas(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  const mencionaveis = useMemo<Mencionavel[]>(
    () => pessoas.map(comoMencionavel),
    [pessoas],
  );

  // Cada pessoa marcada com "@" entra nos envolvidos do card (sem repetir, até 20, como a API aceita).
  function marcar(p: Mencionavel) {
    setFlow((f) =>
      f.envolvidos.includes(p.id) || f.envolvidos.length >= MAX_ENVOLVIDOS ? f : { ...f, envolvidos: [...f.envolvidos, p.id] },
    );
  }

  // Só aparecem os órgãos do município escolhido, mais os que valem para o estado todo (estado, União, concessionárias).
  const orgaosDoMunicipio = useMemo(
    () => orgaos.filter((o) => !o.municipio_ibge || !municipio || o.municipio_ibge === municipio),
    [orgaos, municipio],
  );

  // Trocou de município: o órgão escolhido some se não pertencer mais à lista.
  useEffect(() => {
    if (orgaoId && !orgaosDoMunicipio.some((o) => o.id === orgaoId)) setOrgaoId("");
  }, [orgaoId, orgaosDoMunicipio]);

  // A área principal começa na primeira disponível (o usuário troca).
  useEffect(() => {
    const primeira = areasDestino[0];
    if (!flow.areaId && primeira) setFlow((f) => ({ ...f, areaId: primeira.id }));
  }, [areasDestino, flow.areaId]);

  async function salvar() {
    setErro(null);
    if (!relato.trim()) {
      setErro("Descreva o relato da demanda antes de salvar.");
      return;
    }
    const temContato = Boolean(nome.trim() || telefone.trim() || email.trim());
    const temEndereco = Boolean(cep.trim() || logradouro.trim() || complemento.trim());
    setEstadoEnvio("enviando");
    const r = await cliente.criar({
      canal,
      municipio_ibge: municipio || null,
      bairro: bairro.trim() || null,
      tema: tema.trim() || null,
      relato: relato.trim(),
      contato: temContato
        ? { nome: nome.trim() || null, telefone: telefone.trim() || null, email: email.trim() || null }
        : null,
      endereco: temEndereco
        ? { cep: cep.trim() || null, logradouro: logradouro.trim() || null, complemento: complemento.trim() || null }
        : null,
      orgao_rj_id: orgaoId || null,
      flow: flow.areaId ? flowParaApi(flow) : null,
    });
    if (!r.ok) {
      setEstadoEnvio("ocioso");
      setErro(mensagemErroAtende(r.codigo, r.status));
      return;
    }
    setEstadoEnvio("sucesso");
    setCriada(r.dados);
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

  const rodape = criada ? (
    <div className="flex w-full justify-end">
      <Button variante="primaria" onClick={aoFechar}>
        Concluir
      </Button>
    </div>
  ) : (
    <div className="flex w-full items-center justify-between gap-2">
      <Button variante="fantasma" onClick={aoFechar} disabled={estadoEnvio === "enviando"}>
        Cancelar
      </Button>
      <LoadingButton
        estado={estadoEnvio}
        rotulo="Abrir protocolo"
        rotuloEnviando="Abrindo…"
        rotuloSucesso="Aberto"
        onClick={() => void salvar()}
      />
    </div>
  );

  return (
    <Dialog
      aberto
      sobretitulo="Disk30 · Atendimento"
      titulo="Novo protocolo"
      tamanho="largo"
      aoFechar={aoFechar}
      rodape={rodape}
    >
      {criada ? (
        <div className="space-y-4">
          <Alert variante="sucesso">
            Protocolo aberto
            {criada.card_vinculado ? ` e card criado no Flow30 (${criada.card_vinculado.area_nome})` : ""}. Anote o
            código de consulta: ele aparece <strong>uma única vez</strong>.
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
      ) : (
        <div className="space-y-4">
          {erro && <Alert variante="perigo">{erro}</Alert>}

          <Bloco titulo="Denunciante">
            <Campo id="disk-nome" rotulo="Nome">
              <Input id="disk-nome" maxLength={200} value={nome} onChange={(e) => setNome(e.target.value)} />
            </Campo>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Campo id="disk-tel" rotulo="Telefone com DDD">
                <Input
                  id="disk-tel"
                  maxLength={40}
                  value={telefone}
                  onChange={(e) => setTelefone(e.target.value)}
                  placeholder="(21) 99999-9999"
                />
              </Campo>
              <Campo id="disk-email" rotulo="E-mail">
                <Input
                  id="disk-email"
                  type="email"
                  maxLength={254}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Campo>
            </div>
          </Bloco>

          <Bloco titulo="Local e órgão">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Campo id="disk-municipio" rotulo="Município (RJ)">
                <Select id="disk-municipio" value={municipio} onChange={(e) => setMunicipio(e.target.value)}>
                  <option value="">Não informado</option>
                  {MUNICIPIOS_RJ.map((m) => (
                    <option key={m.codigo} value={m.codigo}>
                      {m.nome}
                    </option>
                  ))}
                </Select>
              </Campo>
              <Campo id="disk-bairro" rotulo="Bairro">
                <Input id="disk-bairro" maxLength={120} value={bairro} onChange={(e) => setBairro(e.target.value)} />
              </Campo>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[10rem_1fr_12rem]">
              <Campo id="disk-cep" rotulo="CEP">
                <Input
                  id="disk-cep"
                  inputMode="numeric"
                  maxLength={9}
                  value={cep}
                  onChange={(e) => setCep(e.target.value)}
                  placeholder="00000-000"
                />
              </Campo>
              <Campo id="disk-logradouro" rotulo="Endereço">
                <Input
                  id="disk-logradouro"
                  maxLength={200}
                  value={logradouro}
                  onChange={(e) => setLogradouro(e.target.value)}
                  placeholder="Rua, número"
                />
              </Campo>
              <Campo id="disk-complemento" rotulo="Complemento">
                <Input
                  id="disk-complemento"
                  maxLength={120}
                  value={complemento}
                  onChange={(e) => setComplemento(e.target.value)}
                />
              </Campo>
            </div>
            <Campo id="disk-orgao" rotulo="Órgão">
              <Combobox
                id="disk-orgao"
                valor={orgaoId}
                placeholder="Nenhum órgão"
                buscaPlaceholder="Buscar pelo nome ou sigla…"
                opcoes={[
                  { valor: "", rotulo: "Nenhum órgão" },
                  ...orgaosDoMunicipio.map((o) => ({ valor: o.id, rotulo: `${o.sigla} · ${o.nome}` })),
                ]}
                aoMudar={setOrgaoId}
              />
            </Campo>
          </Bloco>

          <Bloco titulo="Demanda">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Campo id="disk-canal" rotulo="Canal">
                <Select id="disk-canal" value={canal} onChange={(e) => setCanal(e.target.value as CanalAbertura)}>
                  {CANAIS_ABERTURA.map((c) => (
                    <option key={c} value={c}>
                      {ROTULO_CANAL[c]}
                    </option>
                  ))}
                </Select>
              </Campo>
              <Campo id="disk-tema" rotulo="Tema">
                <Input
                  id="disk-tema"
                  maxLength={120}
                  value={tema}
                  onChange={(e) => setTema(e.target.value)}
                  placeholder="Ex.: Saúde, Educação, Mobilidade"
                />
              </Campo>
            </div>
            <Campo id="disk-relato" rotulo="Relato">
              <CampoMencoes
                id="disk-relato"
                rows={4}
                maxLength={4000}
                valor={relato}
                aoMudar={setRelato}
                pessoas={mencionaveis}
                aoMarcar={marcar}
                placeholder="O que a pessoa pede ou relata"
              />
            </Campo>
          </Bloco>

          {areasDestino.length > 0 && (
            <Bloco titulo="Execução no Flow30">
              <FormularioFlow cliente={cliente} areas={areasDestino} valor={flow} aoMudar={setFlow} idBase="disk-flow" />
            </Bloco>
          )}
        </div>
      )}
    </Dialog>
  );
}
