import { Check, ContactRound, Copy, Unlink } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Alert } from "../components/ui/alert";
import { AvisoCifra } from "../components/ui/aviso-cifra";
import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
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
import type { ClienteCrm, PessoaParaProtocolo, SugestaoPessoa } from "../crm/api";
import { hashDoDossie } from "../rota";
import { nomeMunicipioRj } from "./municipios-rj";
import { CampoMencoes } from "./CampoMencoes";
import { FLOW_VAZIO, FormularioFlow, flowParaApi, type EstadoFlow } from "./FormularioFlow";
import { MUNICIPIOS_RJ } from "./municipios-rj";

const MAX_ENVOLVIDOS = 20;

export interface NovoProtocoloProps {
  cliente: ClienteAtende;
  areasDestino: readonly AreaDestino[];
  aoFechar: () => void;
  aoCriar: (demanda: DemandaCriada) => void;
  /** CRM30: com o cliente, o formulário sugere quem já está na base; sem ele, funciona como antes. */
  clienteCrm?: ClienteCrm | undefined;
  /** Abre já vinculado a esta pessoa (atalho "Novo protocolo para este cidadão" do dossiê). */
  pessoaInicial?: PessoaParaProtocolo | null | undefined;
}

const MINIMO_BUSCA = 3;
const ATRASO_BUSCA_MS = 350;

const textoProtocolosAnteriores = (n: number): string => `${n} ${n === 1 ? "protocolo anterior" : "protocolos anteriores"}`;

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
 * no Flow30). Ao salvar, cria o protocolo (e o card único do Flow30, se a pessoa escolher uma área) numa chamada só
 * e mostra o código de consulta.
 */
export function NovoProtocolo({ cliente, areasDestino, aoFechar, aoCriar, clienteCrm, pessoaInicial = null }: NovoProtocoloProps) {
  const [vinculada, setVinculada] = useState<PessoaParaProtocolo | null>(pessoaInicial);
  const [nome, setNome] = useState(pessoaInicial?.nome ?? "");
  const [telefone, setTelefone] = useState(pessoaInicial?.contato.telefone ?? "");
  const [email, setEmail] = useState(pessoaInicial?.contato.email ?? "");
  // Sem município presumido: só o que a pessoa informar ou o que já está no cadastro dela (o mapa de Território
  // conta isto).
  const [municipio, setMunicipio] = useState(pessoaInicial?.municipio_ibge ?? "");
  const [bairro, setBairro] = useState(pessoaInicial?.bairro ?? "");
  const [sugestoes, setSugestoes] = useState<SugestaoPessoa[]>([]);
  const [textoSugestao, setTextoSugestao] = useState("");
  const pedidoSugestao = useRef(0);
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

  // Cidadão já na base: depois de uma pausa na digitação, pergunta ao CRM30 (3 caracteres ou mais, só sem vínculo).
  useEffect(() => {
    const texto = textoSugestao.trim();
    if (!clienteCrm || vinculada !== null || texto.length < MINIMO_BUSCA) {
      setSugestoes([]);
      return;
    }
    const meu = ++pedidoSugestao.current;
    const espera = window.setTimeout(() => {
      void clienteCrm.sugerir(texto).then((r) => {
        if (meu !== pedidoSugestao.current) return;
        setSugestoes(r.ok ? r.dados.itens.slice(0, 5) : []);
      });
    }, ATRASO_BUSCA_MS);
    return () => window.clearTimeout(espera);
  }, [clienteCrm, vinculada, textoSugestao]);

  function vincular(p: SugestaoPessoa) {
    setVinculada(p);
    setNome(p.nome ?? "");
    setTelefone(p.contato.telefone ?? "");
    setEmail(p.contato.email ?? "");
    if (p.municipio_ibge) setMunicipio(p.municipio_ibge);
    setBairro(p.bairro ?? "");
    setSugestoes([]);
    setTextoSugestao("");
  }

  // Outra pessoa: some o vínculo e os campos (o contato pode estar mascarado) voltam em branco.
  function desvincular() {
    setVinculada(null);
    setNome("");
    setTelefone("");
    setEmail("");
    setMunicipio("");
    setBairro("");
    setTextoSugestao("");
  }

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

  async function salvar() {
    setErro(null);
    if (!relato.trim()) {
      setErro("Descreva o relato da demanda antes de salvar.");
      return;
    }
    const temContato = vinculada === null && Boolean(nome.trim() || telefone.trim() || email.trim());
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
      ...(vinculada !== null ? { pessoa_id: vinculada.id } : {}),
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
          {criada.pessoa_id && (
            <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-texto">
              <ContactRound aria-hidden="true" focusable="false" size={15} className="text-texto-fraco" />
              <span className="tabular-nums">
                Vinculado ao CRM30
                {typeof criada.total_protocolos_cidadao === "number"
                  ? ` · ${criada.total_protocolos_cidadao} ${criada.total_protocolos_cidadao === 1 ? "protocolo" : "protocolos"} deste cidadão`
                  : ""}
              </span>
              <a href={hashDoDossie(criada.pessoa_id)} className="font-semibold text-link underline-offset-2 hover:underline">
                Abrir o dossiê 360°
              </a>
            </p>
          )}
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
            {vinculada !== null && (
              <div
                data-vinculo="crm30"
                className="flex flex-wrap items-center justify-between gap-2 rounded-campo border border-borda-campo bg-trilho px-3 py-2"
              >
                <p className="m-0 flex items-center gap-2 text-sm font-semibold text-texto">
                  <ContactRound aria-hidden="true" focusable="false" size={15} className="shrink-0 text-texto-fraco" />
                  <span className="tabular-nums">Vinculado ao CRM30 · {textoProtocolosAnteriores(vinculada.total_protocolos)}</span>
                </p>
                <p className="order-last m-0 w-full text-xs text-texto-fraco">
                  O contato do cadastro é copiado para o protocolo.
                </p>
                <Button variante="fantasma" tamanho="compacto" onClick={desvincular}>
                  <Unlink aria-hidden="true" focusable="false" size={13} />
                  Desvincular
                </Button>
              </div>
            )}
            <Campo id="disk-nome" rotulo="Nome">
              <Input
                id="disk-nome"
                maxLength={200}
                value={nome}
                readOnly={vinculada !== null}
                autoComplete="off"
                onChange={(e) => {
                  setNome(e.target.value);
                  setTextoSugestao(e.target.value);
                }}
              />
            </Campo>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Campo id="disk-tel" rotulo="Telefone com DDD">
                <Input
                  id="disk-tel"
                  maxLength={40}
                  value={telefone}
                  readOnly={vinculada !== null}
                  autoComplete="off"
                  onChange={(e) => {
                    setTelefone(e.target.value);
                    setTextoSugestao(e.target.value);
                  }}
                  placeholder="(21) 99999-9999"
                />
              </Campo>
              <Campo id="disk-email" rotulo="E-mail">
                <Input
                  id="disk-email"
                  type="email"
                  maxLength={254}
                  value={email}
                  readOnly={vinculada !== null}
                  autoComplete="off"
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setTextoSugestao(e.target.value);
                  }}
                />
              </Campo>
            </div>
            {vinculada === null && sugestoes.length > 0 && (
              <div role="region" aria-label="Cidadão já na base" className="rounded-campo border border-borda-campo bg-superficie p-2">
                <p className="m-0 px-1 pb-1.5 text-sm font-semibold text-texto">Cidadão já na base — reutilizar dados?</p>
                <ul className="m-0 list-none space-y-1 p-0">
                  {sugestoes.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        data-sugestao={p.id}
                        disabled={p.cifra_invalida === true}
                        onClick={() => vincular(p)}
                        className="flex w-full cursor-pointer flex-wrap items-center gap-x-3 gap-y-0.5 rounded-campo border border-borda-cartao bg-cartao px-3 py-2 text-left text-texto transicao disabled:cursor-not-allowed disabled:opacity-80 [@media(any-hover:hover)]:hover:enabled:bg-selecao"
                      >
                        <span className="min-w-0 flex-1 truncate text-sm font-semibold">
                          {p.cifra_invalida ? <AvisoCifra /> : (p.nome ?? "Sem nome")}
                        </span>
                        <span className="text-xs text-texto-fraco tabular-nums">{textoProtocolosAnteriores(p.total_protocolos)}</span>
                        <span className="w-full truncate text-xs text-texto-fraco tabular-nums">
                          {[p.contato.telefone, p.contato.email, [p.bairro, nomeMunicipioRj(p.municipio_ibge)].filter(Boolean).join(", ")]
                            .filter(Boolean)
                            .join(" · ") || "Sem contato cadastrado"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Bloco>

          <Bloco titulo="Local e órgão">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Campo id="disk-municipio" rotulo="Município (RJ)">
                <Seletor id="disk-municipio" buscavel buscaPlaceholder="Buscar município…" value={municipio} aoMudar={(escolha) => setMunicipio(escolha)}>
                  <option value="">Não informado</option>
                  {MUNICIPIOS_RJ.map((m) => (
                    <option key={m.codigo} value={m.codigo}>
                      {m.nome}
                    </option>
                  ))}
                </Seletor>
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
                <Seletor id="disk-canal" value={canal} aoMudar={(escolha) => setCanal(escolha as CanalAbertura)}>
                  {CANAIS_ABERTURA.map((c) => (
                    <option key={c} value={c}>
                      {ROTULO_CANAL[c]}
                    </option>
                  ))}
                </Seletor>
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
                {...(flow.areaId ? {} : { dica: "Sem card, o @ fica só no texto do relato e ninguém é avisado." })}
              />
            </Campo>
          </Bloco>

          {areasDestino.length > 0 && (
            <Bloco titulo="Execução no Flow30">
              <FormularioFlow
                cliente={cliente}
                areas={areasDestino}
                valor={flow}
                aoMudar={setFlow}
                idBase="disk-flow"
                semArea="Registrar sem criar card"
              />
              {!flow.areaId && (
                <p role="status" className="m-0 text-xs text-texto-fraco">
                  O protocolo fica no Disk30 e dá para encaminhar depois, no detalhe. Marcações com @ no relato não
                  são salvas sem card: inclua as pessoas ao encaminhar para uma área.
                </p>
              )}
            </Bloco>
          )}
        </div>
      )}
    </Dialog>
  );
}
