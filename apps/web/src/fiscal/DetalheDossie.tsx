import { ExternalLink, FileText, FolderOpen, Plus, Trash2, Download, FileSignature, Columns3 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button, ButtonLink } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Select } from "../components/ui/campos";
import { Separator } from "../components/ui/separator";
import { Tooltip } from "../components/ui/Tooltip";
import { useAvisos } from "../components/ui/toast";
import { criarClienteDrive, type ItemDrive } from "../drive/api-drive";
import { SeletorDrive } from "../drive/SeletorDrive";
import { BotaoEncaminhar } from "../equipe/ModalEncaminhar";
import { dataCurta, mensagemDeErro } from "../mesa/regras";
import { STATUS_DOSSIE, urlExportarDossie, type ClienteFiscal, type DossieCompleto, type StatusDossie } from "./api";
import { EncaminhamentoDialogo, MinutaDialogo } from "./dialogos";
import { CorpoDoItem } from "./pecas";
import { ROTULO_DESTINO, ROTULO_EIXO, ROTULO_ESFERA, ROTULO_PRIORIDADE, ROTULO_STATUS, ROTULO_STATUS_ENC, ROTULO_TIPO_ENC } from "./rotulos";

/**
 * O dossiê aberto: gaveta com as evidências rastreáveis (cada uma com o selo e o link da fonte oficial), os documentos do
 * Drive (a mesma Pasta Raiz do Flow30), os encaminhamentos e as ações (minuta, demanda no Flow30, encaminhar a um colega,
 * baixar). Sinais automáticos são conferência técnica, nunca acusação.
 */
export function DetalheDossie({
  dossieId,
  cliente,
  aoFechar,
  aoMudar,
}: {
  dossieId: string;
  cliente: ClienteFiscal;
  aoFechar: () => void;
  /** Avisa a lista (contadores, status) depois de qualquer mudança. */
  aoMudar: () => void;
}) {
  const { avisar } = useAvisos();
  const clienteDrive = useMemo(() => criarClienteDrive(), []);
  const [dossie, setDossie] = useState<DossieCompleto | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [seletor, setSeletor] = useState(false);
  const [registrando, setRegistrando] = useState(false);
  const [minuta, setMinuta] = useState(false);

  const carregar = useCallback(async () => {
    const r = await cliente.detalhar(dossieId);
    if (!r.ok) return setErro(mensagemDeErro(r));
    setErro(null);
    setDossie(r.dados);
  }, [cliente, dossieId]);
  useEffect(() => {
    setDossie(null);
    void carregar();
  }, [carregar]);

  async function depois(r: { ok: boolean } & Partial<{ status: number; codigo: string }>, sucesso?: string) {
    if (!r.ok) return avisar(mensagemDeErro({ status: r.status ?? 0, codigo: r.codigo ?? "" }), "erro");
    if (sucesso !== undefined) avisar(sucesso);
    await carregar();
    aoMudar();
  }
  async function mudarStatus(status: StatusDossie) {
    await depois(await cliente.atualizar(dossieId, { status }), "Situação atualizada");
  }
  async function virarDemanda() {
    const r = await cliente.virarDemanda(dossieId);
    if (r.ok) {
      avisar("Demanda criada no Flow30");
      await carregar();
      aoMudar();
      return;
    }
    avisar(mensagemDeErro(r), "erro");
  }
  async function vincular(item: ItemDrive): Promise<boolean> {
    const r = await cliente.vincularDrive(dossieId, item.id);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return false;
    }
    avisar("Documento vinculado ao dossiê");
    await carregar();
    aoMudar();
    return true;
  }

  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      variante="gaveta"
      sobretitulo={dossie !== null ? `Fiscal30 · ${dossie.codigo}` : "Fiscal30"}
      titulo={dossie?.titulo ?? "Dossiê"}
    >
      <div className="space-y-5 px-5 py-4">
        {erro !== null && <Alert variante="perigo">{erro}</Alert>}
        {dossie === null && erro === null && (
          <Carregando>
            <Esqueleto className="mb-3 h-6 w-2/3" />
            <Esqueleto className="h-40 w-full" />
          </Carregando>
        )}
        {dossie !== null && (
          <>
            <section aria-label="Resumo do dossiê" className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge>{ROTULO_EIXO[dossie.eixo]}</Badge>
                <Badge>{ROTULO_ESFERA[dossie.esfera]}</Badge>
                <Badge variante={dossie.prioridade === "critica" || dossie.prioridade === "alta" ? "destaque" : "neutro"}>
                  Prioridade {ROTULO_PRIORIDADE[dossie.prioridade].toLowerCase()}
                </Badge>
                {dossie.reservado && <Badge variante="perigo">Reservado</Badge>}
              </div>
              {dossie.resumo !== null && <p className="m-0 text-sm whitespace-pre-line text-texto">{dossie.resumo}</p>}
              <p className="m-0 text-xs text-texto-fraco">
                {dossie.orgao_alvo !== null ? `Órgão-alvo: ${dossie.orgao_alvo} · ` : ""}
                Aberto por {dossie.criado_por_nome} em <span className="tabular-nums">{dataCurta(dossie.criado_em)}</span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="fiscal-status" className="etiqueta text-texto-fraco">
                  Situação
                </label>
                <Select id="fiscal-status" className="h-8 w-auto text-sm" value={dossie.status} onChange={(e) => void mudarStatus(e.target.value as StatusDossie)}>
                  {STATUS_DOSSIE.map((s) => (
                    <option key={s} value={s}>
                      {ROTULO_STATUS[s]}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variante="primaria" tamanho="compacto" onClick={() => setMinuta(true)}>
                  <FileSignature aria-hidden="true" focusable="false" size={14} />
                  Gerar minuta
                </Button>
                {dossie.tarefa_id === null ? (
                  <Button variante="secundaria" tamanho="compacto" onClick={() => void virarDemanda()}>
                    <Columns3 aria-hidden="true" focusable="false" size={14} />
                    Virar demanda no Flow30
                  </Button>
                ) : (
                  <ButtonLink href={`#/mesa/card/${dossie.tarefa_id}`} variante="secundaria" tamanho="compacto">
                    <Columns3 aria-hidden="true" focusable="false" size={14} />
                    Abrir demanda no Flow30
                  </ButtonLink>
                )}
                <BotaoEncaminhar tipo="dossie" itemId={dossie.id} rotulo={`${dossie.codigo} · ${dossie.titulo}`} />
                <ButtonLink href={urlExportarDossie(dossie.id)} download variante="secundaria" tamanho="compacto">
                  <Download aria-hidden="true" focusable="false" size={14} />
                  Baixar dossiê (.md)
                </ButtonLink>
              </div>
            </section>

            <Separator />
            <section aria-labelledby="fiscal-evidencias">
              <h3 id="fiscal-evidencias" className="etiqueta m-0 mb-2 text-texto-fraco">
                Evidências <span className="tabular-nums">({dossie.evidencias.length})</span>
              </h3>
              {dossie.evidencias.length === 0 ? (
                <p className="m-0 text-sm text-texto-fraco">Nenhuma evidência ainda. Consulte as fontes e use “Salvar em dossiê”.</p>
              ) : (
                <ul className="m-0 grid list-none gap-2 p-0">
                  {dossie.evidencias.map((e) => (
                    <li key={e.id} className="flex items-start gap-2 rounded-campo border border-borda-cartao bg-superficie p-3">
                      <CorpoDoItem
                        item={{ fonte: e.fonte, titulo: e.titulo, subtitulo: e.subtitulo, url_externa: e.url_externa, valor_centavos: e.valor_centavos, data_fato: e.data_fato, alertas: e.alertas_json }}
                        rodape={<p className="m-0 mt-1 text-[0.6875rem] text-texto-fraco">Coletada em <span className="tabular-nums">{dataCurta(e.coletado_em)}</span></p>}
                      />
                      <Tooltip content="Remover evidência do dossiê">
                        <button
                          type="button"
                          aria-label={`Remover a evidência ${e.titulo}`}
                          onClick={() => void cliente.removerEvidencia(dossie.id, e.id).then((r) => depois(r, "Evidência removida"))}
                          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent text-texto-fraco transicao hover:text-perigo"
                        >
                          <Trash2 aria-hidden="true" focusable="false" size={15} />
                        </button>
                      </Tooltip>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <Separator />
            <section aria-labelledby="fiscal-drive">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 id="fiscal-drive" className="etiqueta m-0 text-texto-fraco">
                  Documentos do Drive
                </h3>
                <Button variante="secundaria" tamanho="compacto" onClick={() => setSeletor(true)}>
                  <FolderOpen aria-hidden="true" focusable="false" size={14} />
                  Vincular do Drive
                </Button>
              </div>
              {dossie.documentos_drive.length === 0 ? (
                <p className="m-0 text-sm text-texto-fraco">Nenhum documento vinculado.</p>
              ) : (
                <ul aria-label="Documentos vinculados" className="m-0 grid list-none gap-1 p-0">
                  {dossie.documentos_drive.map((d) => (
                    <li key={d.id} className="flex items-center gap-2 rounded-campo border border-borda-cartao bg-superficie px-3 py-2 text-sm">
                      <FileText aria-hidden="true" focusable="false" size={16} className="shrink-0 text-texto-fraco" />
                      <a href={d.web_view_link} target="_blank" rel="noopener noreferrer" className="flex min-w-0 flex-1 items-center gap-1.5 font-semibold">
                        <span className="truncate">{d.nome}</span>
                        <ExternalLink aria-hidden="true" focusable="false" size={13} className="shrink-0 text-texto-fraco" />
                      </a>
                      <span className="shrink-0 text-xs tabular-nums text-texto-fraco">{dataCurta(d.vinculado_em)}</span>
                      <Tooltip content="Desvincular (o arquivo continua no Drive)">
                        <button
                          type="button"
                          aria-label={`Desvincular ${d.nome}`}
                          onClick={() => void cliente.desvincularDrive(dossie.id, d.id).then((r) => depois(r))}
                          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent text-texto-fraco transicao hover:text-perigo"
                        >
                          <Trash2 aria-hidden="true" focusable="false" size={15} />
                        </button>
                      </Tooltip>
                    </li>
                  ))}
                </ul>
              )}
              <SeletorDrive aberto={seletor} aoFechar={() => setSeletor(false)} cliente={clienteDrive} titulo="Vincular documento do Drive" rotuloDaAcao="Vincular" aoEscolher={vincular} />
            </section>

            <Separator />
            <section aria-labelledby="fiscal-enc">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 id="fiscal-enc" className="etiqueta m-0 text-texto-fraco">
                  Encaminhamentos <span className="tabular-nums">({dossie.encaminhamentos.length})</span>
                </h3>
                <Button variante="secundaria" tamanho="compacto" onClick={() => setRegistrando(true)}>
                  <Plus aria-hidden="true" focusable="false" size={14} />
                  Registrar encaminhamento
                </Button>
              </div>
              {dossie.encaminhamentos.length === 0 ? (
                <p className="m-0 text-sm text-texto-fraco">Nenhum encaminhamento registrado.</p>
              ) : (
                <ul className="m-0 grid list-none gap-1 p-0">
                  {dossie.encaminhamentos.map((n) => (
                    <li key={n.id} className="flex items-start gap-2 rounded-campo border border-borda-cartao bg-superficie px-3 py-2 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="m-0 font-semibold text-texto">
                          {ROTULO_TIPO_ENC[n.tipo]} → {ROTULO_DESTINO[n.destino]}
                          {n.orgao_detalhe !== null ? ` (${n.orgao_detalhe})` : ""}
                        </p>
                        <p className="m-0 text-xs text-texto-fraco">
                          {ROTULO_STATUS_ENC[n.status]}
                          {n.data_envio !== null && <span className="tabular-nums"> · {dataCurta(n.data_envio)}</span>}
                          {n.numero_protocolo !== null && <span className="tabular-nums"> · protocolo {n.numero_protocolo}</span>}
                        </p>
                        {n.observacao !== null && <p className="m-0 mt-1 text-xs text-texto">{n.observacao}</p>}
                      </div>
                      <Tooltip content="Remover encaminhamento">
                        <button
                          type="button"
                          aria-label={`Remover o encaminhamento ${ROTULO_TIPO_ENC[n.tipo]} para ${ROTULO_DESTINO[n.destino]}`}
                          onClick={() => void cliente.removerEncaminhamento(dossie.id, n.id).then((r) => depois(r, "Encaminhamento removido"))}
                          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent text-texto-fraco transicao hover:text-perigo"
                        >
                          <Trash2 aria-hidden="true" focusable="false" size={15} />
                        </button>
                      </Tooltip>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <EncaminhamentoDialogo
              aberto={registrando}
              aoFechar={() => setRegistrando(false)}
              cliente={cliente}
              dossieId={dossie.id}
              aoSalvar={() => {
                setRegistrando(false);
                void carregar();
                aoMudar();
              }}
            />
            <MinutaDialogo aberto={minuta} aoFechar={() => setMinuta(false)} cliente={cliente} dossieId={dossie.id} />
          </>
        )}
      </div>
    </Dialog>
  );
}
