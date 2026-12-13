import { Bot, MessageSquareText, QrCode, RefreshCw, Wrench } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import { urlDoQrWhatsapp, mensagemErroConversa, type ClienteConversas, type StatusWhatsapp } from "../atende/api-conversas";
import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Tooltip } from "../components/ui/Tooltip";
import { useAvisos } from "../components/ui/toast";

function Cartao({ icone, titulo, estado, children }: { icone: ReactNode; titulo: string; estado: ReactNode; children: ReactNode }) {
  return (
    <li className="flex flex-col gap-3 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-campo bg-trilho text-texto-fraco">
            {icone}
          </span>
          <h3 className="m-0 font-display text-base font-bold">{titulo}</h3>
        </div>
        {estado}
      </div>
      {children}
    </li>
  );
}

const ROTULO_MODO: Record<StatusWhatsapp["modo"], string> = {
  desligado: "Desligado",
  oficial: "WhatsApp Oficial",
  gateway_qr: "Gateway QR (estilo ZapFlow)",
  simulador: "Simulador local",
};

const ROTULO_FONTE: Record<string, string> = {
  whisper_local: "Whisper Local (open-source no servidor)",
  gemini: "Gemini Free / OpenAI-compatível",
  openai_whisper: "OpenAI Whisper (compatível)",
  groq_whisper: "Whisper (registro antigo)",
};

function situacao(s: StatusWhatsapp): { texto: string; variante: "sucesso" | "neutro" } {
  if (s.modo === "desligado") return { texto: "Desligado", variante: "neutro" };
  if (s.modo === "simulador") return { texto: "Modo local", variante: "neutro" };
  if (s.conectado === true) return { texto: "Conectado", variante: "sucesso" };
  return { texto: s.modo === "gateway_qr" ? "Aguardando QR" : "Desconectado", variante: "neutro" };
}

/**
 * Os cartões do Disk30 Conversas em `#/conexoes`: o WhatsApp (modo real vindo do servidor, sessão, QR Code do gateway) e
 * "IA & Áudio" (transcrição e leitura). Nenhuma chave aparece: só o nome das variáveis de ambiente que faltam. O QR Code
 * é um `<img>` do endpoint autenticado da API (mesma origem), nunca blob:.
 */
export function CartoesWhatsapp({ cliente }: { cliente: ClienteConversas }) {
  const { avisar } = useAvisos();
  const [status, setStatus] = useState<StatusWhatsapp | null>(null);
  const [oculto, setOculto] = useState(false);
  const [qrAberto, setQrAberto] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [qrFalhou, setQrFalhou] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  const carregar = useCallback(async () => {
    const r = await cliente.statusWhatsapp();
    if (!r.ok) {
      // Quem não é do Disk30 não vê estes cartões (a API devolve 404): nada a mostrar, nada a explicar.
      if (r.status === 404 || r.status === 403) setOculto(true);
      return;
    }
    setStatus(r.dados);
  }, [cliente]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  // Com o QR aberto: confere a sessão a cada 5 s e fecha sozinho quando o celular conecta.
  useEffect(() => {
    if (!qrAberto) return;
    const id = window.setInterval(() => void carregar(), 5000);
    return () => window.clearInterval(id);
  }, [qrAberto, carregar]);

  useEffect(() => {
    if (qrAberto && status?.conectado === true) {
      setQrAberto(false);
      avisar("WhatsApp conectado");
    }
  }, [qrAberto, status, avisar]);

  async function provisionar() {
    setOcupado(true);
    const r = await cliente.provisionarWhatsapp();
    setOcupado(false);
    if (!r.ok) {
      avisar(r.codigo === "gateway_qr_nao_configurado" ? "Falta o segredo do webhook no servidor (GABINETE_WHATSAPP_WEBHOOK_SECRET)." : r.codigo === "gateway_indisponivel" ? "O gateway não respondeu. Confira se ele está no ar." : mensagemErroConversa(r), "erro");
      return;
    }
    avisar(r.dados.instancia_criada ? "Instância criada e webhook configurado. Agora leia o QR Code." : "Webhook reconfigurado.");
    void carregar();
  }

  async function desconectar() {
    setOcupado(true);
    const r = await cliente.desconectarWhatsapp();
    setOcupado(false);
    setConfirmando(false);
    if (!r.ok) {
      avisar(mensagemErroConversa(r), "erro");
      return;
    }
    avisar("WhatsApp desconectado");
    void carregar();
  }

  if (oculto || status === null) return null;
  const s = situacao(status);
  const variaveis = status.modo === "desligado" || status.conectado !== true ? Object.entries(status.variaveis_por_modo) : [];
  return (
    <>
      <Cartao icone={<MessageSquareText size={20} />} titulo="WhatsApp (Disk30)" estado={<Badge variante={s.variante}>{s.texto}</Badge>}>
        <p className="m-0 text-sm">
          Modo: <strong>{ROTULO_MODO[status.modo]}</strong>
        </p>
        <p className="m-0 text-sm text-texto-fraco">{status.detalhe}</p>
        <div className="flex flex-wrap items-center gap-2">
          {status.pode_conectar_qr && status.conectado !== true && (
            <Button
              variante="primaria"
              tamanho="compacto"
              onClick={() => {
                setQrFalhou(false);
                setTentativa((t) => t + 1);
                setQrAberto(true);
              }}
            >
              <QrCode aria-hidden="true" focusable="false" size={14} />
              Conectar via QR Code
            </Button>
          )}
          {status.modo === "gateway_qr" && status.pode_gerenciar && status.conectado !== true && (
            <Tooltip content="Cria a instância no gateway e aponta o webhook, sem copiar comando">
              <Button variante="secundaria" tamanho="compacto" disabled={ocupado} onClick={() => void provisionar()}>
                <Wrench aria-hidden="true" focusable="false" size={14} />
                Configurar instância automaticamente
              </Button>
            </Tooltip>
          )}
          {status.pode_gerenciar && status.modo === "gateway_qr" && status.conectado === true &&
            (!confirmando ? (
              <Button variante="perigo" tamanho="compacto" onClick={() => setConfirmando(true)}>
                Desconectar
              </Button>
            ) : (
              <>
                <span className="text-sm text-texto-fraco">Encerrar a sessão do WhatsApp neste gateway?</span>
                <Button variante="fantasma" tamanho="compacto" onClick={() => setConfirmando(false)}>
                  Manter
                </Button>
                <Button variante="perigo" tamanho="compacto" disabled={ocupado} onClick={() => void desconectar()}>
                  Sim, desconectar
                </Button>
              </>
            ))}
        </div>
        {variaveis.length > 0 && status.pode_gerenciar && (
          <details className="rounded-campo border border-borda-cartao bg-superficie px-3 py-2 text-sm">
            <summary className="cursor-pointer font-semibold">Variáveis do ambiente para ligar</summary>
            <div className="mt-2 flex flex-col gap-2 text-xs text-texto-fraco">
              <p className="m-0">
                Defina no arquivo de ambiente do servidor (nunca no navegador) e reinicie a API. Segredos com pelo menos 16 caracteres.
              </p>
              {variaveis.map(([modo, nomes]) => (
                <div key={modo}>
                  <p className="m-0 font-semibold text-texto">{ROTULO_MODO[modo as StatusWhatsapp["modo"]] ?? modo}</p>
                  <ul className="m-0 mt-1 list-none p-0">
                    {nomes.map((n) => (
                      <li key={n}>
                        <code className="font-mono">{n}</code>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </details>
        )}
        {status.modo !== "desligado" && status.modo !== "simulador" && (
          <p className="m-0 text-xs text-texto-fraco">Atendimento humano 1:1 e reativo: o cidadão escreve primeiro. Sem disparo em massa.</p>
        )}
      </Cartao>

      <Cartao
        icone={<Bot size={20} />}
        titulo="IA & Áudio"
        estado={<Badge variante={status.ia.leitura.modo === "byok" ? "sucesso" : "neutro"}>{status.ia.leitura.modo === "byok" ? "BYOK" : "Modo local"}</Badge>}
      >
        <dl className="m-0 flex flex-col gap-1.5 text-sm">
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-texto-fraco">Leitura da IA</dt>
            <dd className="m-0 font-semibold">{status.ia.leitura.modo === "byok" ? "BYOK conectado" : "Modo Local (custo zero)"}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-texto-fraco">Transcrição de áudio</dt>
            <dd className="m-0 font-semibold">
              {status.ia.transcricao.conectada ? (ROTULO_FONTE[status.ia.transcricao.fonte ?? ""] ?? "Conectada") : "Manual (sem provedor)"}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-texto-fraco">Áudio IA (voz)</dt>
            <dd className="m-0 font-semibold">{status.ia.audio_ia.conectada ? "Conectado" : "Não configurado"}</dd>
          </div>
        </dl>
        <p className="m-0 text-sm text-texto-fraco">
          {status.ia.leitura.modo === "local"
            ? "A leitura da IA funciona localmente, sem custo e sem enviar nada para fora, mesmo sem chave externa."
            : "A leitura usa o seu provedor, e só recebe o texto depois de tirar CPF, telefone e e-mail."}{" "}
          A IA nunca responde ao cidadão sozinha.
        </p>
        {status.pode_gerenciar && (
          <details className="rounded-campo border border-borda-cartao bg-superficie px-3 py-2 text-sm">
            <summary className="cursor-pointer font-semibold">Chaves opcionais (BYOK: Gemini Free / OpenAI-compatível)</summary>
            <ul className="m-0 mt-2 list-none p-0 text-xs text-texto-fraco">
              <li>
                <code className="font-mono">GABINETE_WHISPER_LOCAL_URL</code> (Whisper Local, sem custo, no servidor) ou{" "}
                <code className="font-mono">GABINETE_GEMINI_API_KEY</code> (Gemini Free) e <code className="font-mono">GABINETE_OPENAI_API_KEY</code>: transcrição e leitura
              </li>
              <li>
                <code className="font-mono">GABINETE_IA_CONVERSAS_URL</code>, <code className="font-mono">_CHAVE</code> e <code className="font-mono">_MODELO</code>: leitura
              </li>
              <li>
                <code className="font-mono">GABINETE_IA_AUDIO_URL</code>, <code className="font-mono">_CHAVE</code> e <code className="font-mono">_MODELO</code>: voz
              </li>
            </ul>
          </details>
        )}
      </Cartao>

      {qrAberto && (
        <Dialog
          aberto
          aoFechar={() => setQrAberto(false)}
          titulo="Conectar o WhatsApp"
          sobretitulo="Gateway QR"
          rodape={
            <>
              <Tooltip content="Gera outro QR Code">
                <Button
                  variante="secundaria"
                  onClick={() => {
                    setQrFalhou(false);
                    setTentativa((t) => t + 1);
                  }}
                >
                  <RefreshCw aria-hidden="true" focusable="false" size={16} />
                  Atualizar QR
                </Button>
              </Tooltip>
              <Button variante="fantasma" onClick={() => setQrAberto(false)}>
                Fechar
              </Button>
            </>
          }
        >
          <div className="flex flex-col items-center gap-3">
            <p className="m-0 text-sm text-texto-fraco">
              No celular: WhatsApp &gt; Aparelhos conectados &gt; Conectar um aparelho, e aponte para o código. Use o número do gabinete, nunca um número pessoal.
            </p>
            {qrFalhou ? (
              <Alert variante="neutro">O QR Code não está disponível agora (o gateway pode estar fora do ar ou já conectado). Toque em Atualizar QR.</Alert>
            ) : (
              <img
                src={urlDoQrWhatsapp(tentativa)}
                alt="QR Code para conectar o WhatsApp do gabinete"
                width={256}
                height={256}
                onError={() => setQrFalhou(true)}
                className="size-64 rounded-campo border border-borda-cartao bg-white object-contain"
              />
            )}
            <p className="m-0 text-xs text-texto-fraco">O código expira em instantes; a tela confere a conexão sozinha.</p>
          </div>
        </Dialog>
      )}
    </>
  );
}
