import { ChevronDown, ChevronRight, Download, FileText, Loader2, Pencil, Sparkles } from "lucide-react";
import { useId, useState } from "react";

import { Button, ButtonLink } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Textarea } from "../components/ui/campos";
import { Tooltip } from "../components/ui/Tooltip";
import { useAvisos } from "../components/ui/toast";
import {
  mensagemErroConversa,
  urlDoAnexoConversa,
  type AnexoConversa,
  type ClienteConversas,
} from "./api-conversas";

/** "1,2 MiB", "340 KiB": o tamanho do arquivo para o cartão do documento. */
export function tamanhoLegivel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
}

const ROTULO_FONTE: Record<string, string> = {
  whisper_local: "Whisper Local",
  gemini: "Gemini",
  openai_whisper: "OpenAI Whisper",
  groq_whisper: "Whisper (registro antigo)",
  manual: "Digitada pela equipe",
};

interface Props {
  anexo: AnexoConversa;
  cliente: ClienteConversas;
  /** Quem atende pode transcrever e corrigir; quem só lê (deputado) vê a transcrição pronta. */
  podeEscrever: boolean;
  /** Chamado quando a transcrição muda (a conversa é recarregada). */
  aoMudar: () => void;
}

/**
 * Um anexo da conversa. Nada de blob:: imagem, PDF e áudio apontam para o endpoint autenticado da API, na mesma origem
 * (CSP `img-src 'self'` e `media-src 'self'`). Imagem abre grande num Dialog; PDF vira cartão com o link direto de
 * download; áudio ganha o player nativo e, logo abaixo, o bloco recolhível de transcrição.
 */
export function ConversaAnexo({ anexo, cliente, podeEscrever, aoMudar }: Props) {
  if (anexo.tipo_midia === "imagem") return <AnexoImagem anexo={anexo} />;
  if (anexo.tipo_midia === "documento") return <AnexoDocumento anexo={anexo} />;
  return <AnexoAudio anexo={anexo} cliente={cliente} podeEscrever={podeEscrever} aoMudar={aoMudar} />;
}

function AnexoImagem({ anexo }: { anexo: AnexoConversa }) {
  const [aberta, setAberta] = useState(false);
  return (
    <>
      <Tooltip content="Ver imagem em tamanho maior">
        <button
          type="button"
          onClick={() => setAberta(true)}
          aria-label={`Abrir imagem ${anexo.nome}`}
          className="block cursor-pointer overflow-hidden rounded-campo border border-borda-cartao bg-trilho p-0"
        >
          <img src={urlDoAnexoConversa(anexo.id)} alt={anexo.nome} loading="lazy" className="block max-h-56 max-w-full object-contain" />
        </button>
      </Tooltip>
      {aberta && (
        <Dialog aberto aoFechar={() => setAberta(false)} titulo={anexo.nome} sobretitulo="Imagem da conversa" tamanho="largo">
          <div className="flex flex-col items-center gap-3">
            <img src={urlDoAnexoConversa(anexo.id)} alt={anexo.nome} className="max-h-[70vh] max-w-full object-contain" />
            <ButtonLink href={urlDoAnexoConversa(anexo.id, true)} variante="secundaria" tamanho="compacto" download>
              <Download aria-hidden="true" focusable="false" size={14} />
              Baixar original
            </ButtonLink>
          </div>
        </Dialog>
      )}
    </>
  );
}

function AnexoDocumento({ anexo }: { anexo: AnexoConversa }) {
  return (
    <div className="flex items-center gap-3 rounded-campo border border-borda-cartao bg-cartao px-3 py-2">
      <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-campo bg-trilho text-texto-fraco">
        <FileText size={18} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-texto">{anexo.nome}</span>
        <span className="block text-xs tabular-nums text-texto-fraco">PDF · {tamanhoLegivel(anexo.tamanho_bytes)}</span>
      </span>
      <Tooltip content="Baixar o arquivo">
        <ButtonLink href={urlDoAnexoConversa(anexo.id, true)} variante="secundaria" tamanho="compacto" download aria-label={`Baixar ${anexo.nome}`}>
          <Download aria-hidden="true" focusable="false" size={14} />
        </ButtonLink>
      </Tooltip>
    </div>
  );
}

function AnexoAudio({ anexo, cliente, podeEscrever, aoMudar }: Props) {
  const { avisar } = useAvisos();
  const base = useId();
  const [aberta, setAberta] = useState(anexo.transcricao_status === "pronta");
  const [ocupado, setOcupado] = useState(false);
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState(anexo.transcricao ?? "");

  async function transcrever() {
    setOcupado(true);
    const r = await cliente.transcrever(anexo.id);
    setOcupado(false);
    if (!r.ok) {
      avisar(mensagemErroConversa(r), "erro");
      return;
    }
    if (r.dados.status === "indisponivel") {
      avisar("Transcrição automática indisponível neste ambiente. Digite a transcrição à mão.", "info");
      setEditando(true);
    } else {
      avisar("Transcrição pronta");
    }
    setAberta(true);
    aoMudar();
  }

  async function salvar() {
    const limpo = texto.trim();
    if (limpo === "") return;
    setOcupado(true);
    const r = await cliente.transcricaoManual(anexo.id, limpo);
    setOcupado(false);
    if (!r.ok) {
      avisar(mensagemErroConversa(r), "erro");
      return;
    }
    setEditando(false);
    avisar("Transcrição salva");
    aoMudar();
  }

  const pronta = anexo.transcricao_status === "pronta" && anexo.transcricao !== null;
  return (
    <div className="flex w-full max-w-sm flex-col gap-2">
      {/* O player aponta para o endpoint autenticado da API (mesma origem); sem blob: e sem data:. */}
      <audio controls preload="none" src={urlDoAnexoConversa(anexo.id)} aria-label={`Áudio ${anexo.nome}`} className="w-full" />
      <div className="rounded-campo border border-borda-cartao bg-cartao">
        <button
          type="button"
          onClick={() => setAberta((v) => !v)}
          aria-expanded={aberta}
          aria-controls={`${base}-transcricao`}
          className="flex w-full cursor-pointer items-center gap-1.5 rounded-campo border-0 bg-transparent px-2.5 py-1.5 text-left text-xs font-semibold text-texto"
        >
          {aberta ? <ChevronDown aria-hidden="true" focusable="false" size={14} /> : <ChevronRight aria-hidden="true" focusable="false" size={14} />}
          Transcrição
          <span className="ml-auto font-normal text-texto-fraco">
            {pronta ? (anexo.transcricao_fonte !== null ? (ROTULO_FONTE[anexo.transcricao_fonte] ?? anexo.transcricao_fonte) : "Pronta") : anexo.transcricao_status === "indisponivel" ? "Indisponível" : "Pendente"}
          </span>
        </button>
        {aberta && (
          <div id={`${base}-transcricao`} className="flex flex-col gap-2 border-t border-borda px-2.5 py-2">
            {editando ? (
              <>
                <label htmlFor={`${base}-campo`} className="sr-only">
                  Transcrição do áudio
                </label>
                <Textarea id={`${base}-campo`} rows={4} maxLength={4000} value={texto} onChange={(e) => setTexto(e.target.value)} />
                <div className="flex justify-end gap-2">
                  <Button variante="fantasma" tamanho="compacto" onClick={() => { setEditando(false); setTexto(anexo.transcricao ?? ""); }}>
                    Cancelar
                  </Button>
                  <Button variante="primaria" tamanho="compacto" disabled={ocupado || texto.trim() === ""} onClick={() => void salvar()}>
                    Salvar transcrição
                  </Button>
                </div>
              </>
            ) : pronta ? (
              <p className="m-0 whitespace-pre-wrap text-sm text-texto">{anexo.transcricao}</p>
            ) : (
              <p className="m-0 text-xs text-texto-fraco">
                {anexo.transcricao_status === "indisponivel"
                  ? "A transcrição automática não está disponível. Digite o que o áudio diz."
                  : "Ainda sem transcrição."}
              </p>
            )}
            {podeEscrever && !editando && (
              <div className="flex flex-wrap gap-2">
                {!pronta && (
                  <Tooltip content="Transcrever com o provedor configurado">
                    <Button variante="secundaria" tamanho="compacto" disabled={ocupado} onClick={() => void transcrever()}>
                      {ocupado ? <Loader2 aria-hidden="true" focusable="false" size={14} className="animate-spin" /> : <Sparkles aria-hidden="true" focusable="false" size={14} />}
                      Transcrever
                    </Button>
                  </Tooltip>
                )}
                <Tooltip content={pronta ? "Corrigir a transcrição" : "Digitar a transcrição"}>
                  <Button variante="fantasma" tamanho="compacto" onClick={() => { setTexto(anexo.transcricao ?? ""); setEditando(true); }}>
                    <Pencil aria-hidden="true" focusable="false" size={14} />
                    {pronta ? "Editar" : "Digitar"}
                  </Button>
                </Tooltip>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
