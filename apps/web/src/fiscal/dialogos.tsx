import { Copy, Download } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Button, ButtonLink } from "../components/ui/button";
import { Campo, Textarea } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { useAvisos } from "../components/ui/toast";
import { mensagemDeErro } from "../mesa/regras";
import {
  DESTINOS_ENC,
  EIXOS,
  ESFERAS,
  MODELOS_MINUTA,
  PRIORIDADES,
  STATUS_ENC,
  TIPOS_ENC,
  urlExportarDossie,
  type ClienteFiscal,
  type DossieCompleto,
  type DossieDaLista,
  type DestinoEnc,
  type Eixo,
  type Esfera,
  type EvidenciaNova,
  type MinutaGerada,
  type ModeloMinuta,
  type PrioridadeDossie,
  type StatusEnc,
  type TipoEnc,
} from "./api";
import {
  ROTULO_DESTINO,
  ROTULO_EIXO,
  ROTULO_ESFERA,
  ROTULO_MODELO,
  ROTULO_PRIORIDADE,
  ROTULO_STATUS_ENC,
  ROTULO_TIPO_ENC,
} from "./rotulos";

interface Falhou {
  status: number;
  codigo: string;
}

/** Cria um dossiê. Com `evidencia`, o primeiro registro já nasce preenchido (vem de "Salvar em dossiê" na consulta). */
export function NovoDossieDialogo({
  aberto,
  aoFechar,
  cliente,
  evidencia,
  tituloInicial = "",
  podeReservar,
  aoCriar,
}: {
  aberto: boolean;
  aoFechar: () => void;
  cliente: ClienteFiscal;
  evidencia?: EvidenciaNova | undefined;
  tituloInicial?: string;
  podeReservar: boolean;
  aoCriar: (d: DossieCompleto) => void;
}) {
  const id = useId();
  const { avisar } = useAvisos();
  const [titulo, setTitulo] = useState(tituloInicial);
  const [resumo, setResumo] = useState("");
  const [eixo, setEixo] = useState<Eixo>("contratos_os");
  const [esfera, setEsfera] = useState<Esfera>("estadual");
  const [orgao, setOrgao] = useState("");
  const [prioridade, setPrioridade] = useState<PrioridadeDossie>("media");
  const [reservado, setReservado] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [falha, setFalha] = useState<Falhou | null>(null);

  useEffect(() => {
    if (!aberto) return;
    setTitulo(tituloInicial);
    setResumo("");
    setOrgao("");
    setReservado(false);
    setFalha(null);
  }, [aberto, tituloInicial]);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (titulo.trim().length < 3) return setFalha({ status: 0, codigo: "titulo_invalido" });
    setEnviando(true);
    const r = await cliente.criar({
      titulo: titulo.trim(),
      resumo: resumo.trim() === "" ? null : resumo.trim(),
      eixo,
      esfera,
      orgao_alvo: orgao.trim() === "" ? null : orgao.trim(),
      prioridade,
      ...(reservado ? { reservado: true } : {}),
      ...(evidencia !== undefined ? { evidencia } : {}),
    });
    setEnviando(false);
    if (!r.ok) return setFalha(r);
    avisar(`Dossiê ${r.dados.codigo} criado`);
    aoCriar(r.dados);
  }

  return (
    <Dialog
      aberto={aberto}
      aoFechar={aoFechar}
      sobretitulo="Fiscal30"
      titulo="Novo dossiê"
      rodape={
        <div className="flex justify-end gap-2">
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button type="submit" form={`${id}-form`} variante="primaria" disabled={enviando}>
            Criar dossiê
          </Button>
        </div>
      }
    >
      <form id={`${id}-form`} onSubmit={(e) => void enviar(e)} className="px-5 py-4">
        {falha !== null && <Alert variante="perigo">{falha.codigo === "titulo_invalido" ? "Dê um título de ao menos 3 caracteres." : mensagemDeErro(falha)}</Alert>}
        {evidencia !== undefined && (
          <p className="mt-0 mb-4 text-sm text-texto-fraco">
            A primeira evidência será: <strong className="text-texto">{evidencia.titulo}</strong>.
          </p>
        )}
        <Campo id={`${id}-titulo`} rotulo="Título">
          <Input id={`${id}-titulo`} value={titulo} maxLength={200} required onChange={(e) => setTitulo(e.target.value)} />
        </Campo>
        <Campo id={`${id}-resumo`} rotulo="Resumo (opcional)" dica="Descreva o fato a apurar. Não coloque dado pessoal de cidadão.">
          <Textarea id={`${id}-resumo`} value={resumo} maxLength={4000} onChange={(e) => setResumo(e.target.value)} />
        </Campo>
        <div className="grid gap-x-4 sm:grid-cols-2">
          <Campo id={`${id}-eixo`} rotulo="Eixo">
            <Seletor id={`${id}-eixo`} value={eixo} aoMudar={(escolha) => setEixo(escolha as Eixo)}>
              {EIXOS.map((x) => (
                <option key={x} value={x}>
                  {ROTULO_EIXO[x]}
                </option>
              ))}
            </Seletor>
          </Campo>
          <Campo id={`${id}-esfera`} rotulo="Esfera">
            <Seletor id={`${id}-esfera`} value={esfera} aoMudar={(escolha) => setEsfera(escolha as Esfera)}>
              {ESFERAS.map((x) => (
                <option key={x} value={x}>
                  {ROTULO_ESFERA[x]}
                </option>
              ))}
            </Seletor>
          </Campo>
          <Campo id={`${id}-orgao`} rotulo="Órgão-alvo (opcional)">
            <Input id={`${id}-orgao`} value={orgao} maxLength={200} onChange={(e) => setOrgao(e.target.value)} />
          </Campo>
          <Campo id={`${id}-prio`} rotulo="Prioridade">
            <Seletor id={`${id}-prio`} value={prioridade} aoMudar={(escolha) => setPrioridade(escolha as PrioridadeDossie)}>
              {PRIORIDADES.map((x) => (
                <option key={x} value={x}>
                  {ROTULO_PRIORIDADE[x]}
                </option>
              ))}
            </Seletor>
          </Campo>
        </div>
        {podeReservar && (
          <label className="mt-1 inline-flex cursor-pointer items-center gap-2 text-sm text-texto">
            <input type="checkbox" checked={reservado} onChange={(e) => setReservado(e.target.checked)} />
            Reservado (só Chefia e Deputado veem)
          </label>
        )}
      </form>
    </Dialog>
  );
}

/** "Salvar em dossiê": escolhe um dossiê existente ou abre o formulário de um novo já com a evidência. */
export function SalvarEmDossieDialogo({
  aberto,
  aoFechar,
  cliente,
  evidencia,
  dossies,
  podeReservar,
  aoSalvar,
}: {
  aberto: boolean;
  aoFechar: () => void;
  cliente: ClienteFiscal;
  evidencia: EvidenciaNova | null;
  dossies: DossieDaLista[];
  podeReservar: boolean;
  aoSalvar: (dossieId: string) => void;
}) {
  const id = useId();
  const { avisar } = useAvisos();
  const [destino, setDestino] = useState("");
  const [novo, setNovo] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [falha, setFalha] = useState<Falhou | null>(null);
  const abertos = dossies.filter((d) => d.status !== "arquivado");

  useEffect(() => {
    if (!aberto) return;
    setDestino(abertos[0]?.id ?? "");
    setNovo(false);
    setFalha(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- só ao abrir
  }, [aberto]);

  if (evidencia === null) return null;
  if (novo) {
    return (
      <NovoDossieDialogo
        aberto
        aoFechar={() => setNovo(false)}
        cliente={cliente}
        evidencia={evidencia}
        tituloInicial={evidencia.titulo.slice(0, 200)}
        podeReservar={podeReservar}
        aoCriar={(d) => {
          setNovo(false);
          aoSalvar(d.id);
        }}
      />
    );
  }

  async function salvar(e: FormEvent) {
    e.preventDefault();
    if (destino === "" || evidencia === null) return;
    setEnviando(true);
    const r = await cliente.adicionarEvidencia(destino, evidencia);
    setEnviando(false);
    if (!r.ok) return setFalha(r);
    avisar("Evidência salva no dossiê");
    aoSalvar(destino);
  }

  return (
    <Dialog
      aberto={aberto}
      aoFechar={aoFechar}
      sobretitulo="Fiscal30"
      titulo="Salvar em dossiê"
      rodape={
        <div className="flex flex-wrap justify-between gap-2">
          <Button variante="secundaria" onClick={() => setNovo(true)}>
            Novo dossiê com esta evidência
          </Button>
          <div className="flex gap-2">
            <Button variante="fantasma" onClick={aoFechar}>
              Cancelar
            </Button>
            <Button type="submit" form={`${id}-form`} variante="primaria" disabled={enviando || destino === ""}>
              Salvar evidência
            </Button>
          </div>
        </div>
      }
    >
      <form id={`${id}-form`} onSubmit={(e) => void salvar(e)} className="px-5 py-4">
        {falha !== null && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
        <p className="mt-0 mb-4 text-sm text-texto">
          <strong>{evidencia.titulo}</strong>
        </p>
        {abertos.length === 0 ? (
          <p className="m-0 text-sm text-texto-fraco">Ainda não há dossiê aberto. Crie um novo com esta evidência.</p>
        ) : (
          <Campo id={`${id}-dossie`} rotulo="Dossiê">
            <Seletor id={`${id}-dossie`} buscavel buscaPlaceholder="Buscar dossiê…" value={destino} aoMudar={(escolha) => setDestino(escolha)}>
              {abertos.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.codigo} · {d.titulo}
                </option>
              ))}
            </Seletor>
          </Campo>
        )}
      </form>
    </Dialog>
  );
}

/** "+ Registrar encaminhamento": ofício, representação etc. Alimenta os totais por quadrimestre do futuro Cockpit. */
export function EncaminhamentoDialogo({
  aberto,
  aoFechar,
  cliente,
  dossieId,
  aoSalvar,
}: {
  aberto: boolean;
  aoFechar: () => void;
  cliente: ClienteFiscal;
  dossieId: string;
  aoSalvar: () => void;
}) {
  const id = useId();
  const { avisar } = useAvisos();
  const [tipo, setTipo] = useState<TipoEnc>("oficio");
  const [destino, setDestino] = useState<DestinoEnc>("mprj");
  const [status, setStatus] = useState<StatusEnc>("rascunho");
  const [detalhe, setDetalhe] = useState("");
  const [protocolo, setProtocolo] = useState("");
  const [data, setData] = useState("");
  const [obs, setObs] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [falha, setFalha] = useState<Falhou | null>(null);

  useEffect(() => {
    if (!aberto) return;
    setDetalhe("");
    setProtocolo("");
    setData("");
    setObs("");
    setFalha(null);
  }, [aberto]);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setEnviando(true);
    const r = await cliente.registrarEncaminhamento(dossieId, {
      tipo,
      destino,
      status,
      ...(detalhe.trim() !== "" ? { orgao_detalhe: detalhe.trim() } : {}),
      ...(protocolo.trim() !== "" ? { numero_protocolo: protocolo.trim() } : {}),
      ...(data !== "" ? { data_envio: data } : {}),
      ...(obs.trim() !== "" ? { observacao: obs.trim() } : {}),
    });
    setEnviando(false);
    if (!r.ok) return setFalha(r);
    avisar("Encaminhamento registrado");
    aoSalvar();
  }

  return (
    <Dialog
      aberto={aberto}
      aoFechar={aoFechar}
      sobretitulo="Fiscal30"
      titulo="Registrar encaminhamento"
      rodape={
        <div className="flex justify-end gap-2">
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button type="submit" form={`${id}-form`} variante="primaria" disabled={enviando}>
            Registrar
          </Button>
        </div>
      }
    >
      <form id={`${id}-form`} onSubmit={(e) => void salvar(e)} className="px-5 py-4">
        {falha !== null && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
        <div className="grid gap-x-4 sm:grid-cols-2">
          <Campo id={`${id}-tipo`} rotulo="Tipo">
            <Seletor id={`${id}-tipo`} value={tipo} aoMudar={(escolha) => setTipo(escolha as TipoEnc)}>
              {TIPOS_ENC.map((x) => (
                <option key={x} value={x}>
                  {ROTULO_TIPO_ENC[x]}
                </option>
              ))}
            </Seletor>
          </Campo>
          <Campo id={`${id}-destino`} rotulo="Destino">
            <Seletor id={`${id}-destino`} value={destino} aoMudar={(escolha) => setDestino(escolha as DestinoEnc)}>
              {DESTINOS_ENC.map((x) => (
                <option key={x} value={x}>
                  {ROTULO_DESTINO[x]}
                </option>
              ))}
            </Seletor>
          </Campo>
          <Campo id={`${id}-status`} rotulo="Situação">
            <Seletor id={`${id}-status`} value={status} aoMudar={(escolha) => setStatus(escolha as StatusEnc)}>
              {STATUS_ENC.map((x) => (
                <option key={x} value={x}>
                  {ROTULO_STATUS_ENC[x]}
                </option>
              ))}
            </Seletor>
          </Campo>
          <Campo id={`${id}-data`} rotulo="Data de envio (opcional)">
            <Input id={`${id}-data`} type="date" value={data} onChange={(e) => setData(e.target.value)} />
          </Campo>
          <Campo id={`${id}-detalhe`} rotulo="Órgão ou setor (opcional)">
            <Input id={`${id}-detalhe`} value={detalhe} maxLength={200} onChange={(e) => setDetalhe(e.target.value)} />
          </Campo>
          <Campo id={`${id}-protocolo`} rotulo="Nº do protocolo (opcional)">
            <Input id={`${id}-protocolo`} value={protocolo} maxLength={80} onChange={(e) => setProtocolo(e.target.value)} />
          </Campo>
        </div>
        <Campo id={`${id}-obs`} rotulo="Observação (opcional)">
          <Textarea id={`${id}-obs`} value={obs} maxLength={2000} onChange={(e) => setObs(e.target.value)} />
        </Campo>
      </form>
    </Dialog>
  );
}

/**
 * "Gerar minuta": a pessoa escolhe o modelo, o servidor monta o texto (IA com dado público do dossiê, ou o modelo local) e o
 * texto fica NA TELA: copiar é um clique (área de transferência). O download baixa o modelo estruturado local por uma rota da
 * API (anexo), sem URL de objeto no navegador. A minuta é um rascunho: a equipe revisa antes de qualquer envio.
 */
export function MinutaDialogo({
  aberto,
  aoFechar,
  cliente,
  dossieId,
}: {
  aberto: boolean;
  aoFechar: () => void;
  cliente: ClienteFiscal;
  dossieId: string;
}) {
  const id = useId();
  const { avisar } = useAvisos();
  const [modelo, setModelo] = useState<ModeloMinuta>("dossie_tecnico");
  const [gerando, setGerando] = useState(false);
  const [minuta, setMinuta] = useState<MinutaGerada | null>(null);
  const [falha, setFalha] = useState<Falhou | null>(null);

  useEffect(() => {
    if (!aberto) return;
    setMinuta(null);
    setFalha(null);
  }, [aberto]);

  async function gerar() {
    setGerando(true);
    setFalha(null);
    const r = await cliente.gerarMinuta(dossieId, modelo);
    setGerando(false);
    if (!r.ok) return setFalha(r);
    setMinuta(r.dados);
  }
  async function copiar() {
    if (minuta === null) return;
    try {
      await navigator.clipboard.writeText(minuta.texto);
      avisar("Minuta copiada");
    } catch {
      avisar("Não foi possível copiar. Selecione o texto e use Ctrl+C.", "erro");
    }
  }

  return (
    <Dialog aberto={aberto} aoFechar={aoFechar} sobretitulo="Fiscal30" titulo="Gerar minuta" tamanho="largo">
      <div className="px-5 py-4">
        {falha !== null && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1">
            <label htmlFor={`${id}-modelo`} className="etiqueta mb-1 block text-texto-fraco">
              Modelo
            </label>
            <Seletor id={`${id}-modelo`} value={modelo} aoMudar={(escolha) => setModelo(escolha as ModeloMinuta)}>
              {MODELOS_MINUTA.map((m) => (
                <option key={m} value={m}>
                  {ROTULO_MODELO[m]}
                </option>
              ))}
            </Seletor>
          </div>
          <Button variante="primaria" onClick={() => void gerar()} disabled={gerando}>
            {gerando ? "Gerando…" : "Gerar minuta"}
          </Button>
        </div>
        {minuta !== null && (
          <section aria-label="Minuta gerada" className="mt-4">
            {minuta.aviso !== null && (
              <Alert variante="neutro">
                {minuta.aviso === "ia_desligada"
                  ? "A IA não está conectada: esta é a minuta estruturada local."
                  : "A IA não respondeu agora: esta é a minuta estruturada local."}
              </Alert>
            )}
            <p className="m-0 mb-2 text-xs text-texto-fraco">
              {minuta.nome_modelo} · {minuta.origem === "ia" ? "redigida com IA a partir dos dados públicos do dossiê" : "modelo estruturado"}. Rascunho: revise antes de enviar.
            </p>
            <Textarea readOnly rows={14} value={minuta.texto} aria-label="Texto da minuta" className="font-mono text-sm" />
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variante="secundaria" onClick={() => void copiar()}>
                <Copy aria-hidden="true" focusable="false" size={16} />
                Copiar texto
              </Button>
              <ButtonLink href={urlExportarDossie(dossieId, modelo)} download variante="secundaria">
                <Download aria-hidden="true" focusable="false" size={16} />
                Baixar modelo estruturado (.md)
              </ButtonLink>
            </div>
          </section>
        )}
      </div>
    </Dialog>
  );
}
