import { ArrowLeft, Check, CheckCheck, Lock, Mic, Paperclip, PenLine, Send, Sparkles, UserCheck, Volume2, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Combobox, type OpcaoCombobox } from "../components/ui/combobox";
import { Dialog } from "../components/ui/dialog";
import { Textarea } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dica } from "../components/ui/Dica";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import { ModalEncaminhar } from "../equipe/ModalEncaminhar";
import { hashDoProtocolo } from "../rota";
import { comoMencionavel, type PessoaEncaminhamento } from "./api";
import {
  ROTULO_CANAL_CONVERSA,
  ROTULO_ENTREGA,
  ROTULO_STATUS_CONVERSA,
  STATUS_CONVERSA,
  mensagemErroConversa,
  type ClienteConversas,
  type DetalheConversa,
  type MensagemConversa,
  type StatusConversa,
} from "./api-conversas";
import { ConversaAnexo } from "./ConversaAnexos";
import { consultaDeAtalho, filtrarRespostas, GerirRespostasDialogo, PopoverDeRespostas, useClienteRespostas, useRespostasRapidas, type RespostaRapida } from "./RespostasRapidas";
import { CampoMencoes } from "./CampoMencoes";
import { rotuloDaConversa } from "./ConversasLista";
import { primeiroNomeDe, rascunhoDaLeitura, temMencao } from "./rascunho-ia";

const LIMITE_ARQUIVO = 16 * 1024 * 1024;
const TIPOS_ACEITOS = "image/png,image/jpeg,image/webp,application/pdf,audio/ogg,audio/mpeg,audio/wav,audio/mp4,audio/webm";

const hora = (iso: string): string => new Date(iso).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });

function IconeEntrega({ m }: { m: MensagemConversa }) {
  if (m.status_entrega === "lida" || m.status_entrega === "entregue") return <CheckCheck aria-hidden="true" focusable="false" size={13} />;
  if (m.status_entrega === "enviada") return <Check aria-hidden="true" focusable="false" size={13} />;
  return null;
}

/** Uma bolha da linha do tempo: Cidadão (esquerda), Gabinete (direita, com entrega e assinatura) ou Nota interna (faixa amarelo-ouro). */
function Bolha({ m, cliente, podeEscrever, aoMudar }: { m: MensagemConversa; cliente: ClienteConversas; podeEscrever: boolean; aoMudar: () => void }) {
  const anexos = m.anexos.map((a) => <ConversaAnexo key={a.id} anexo={a} cliente={cliente} podeEscrever={podeEscrever} aoMudar={aoMudar} />);
  if (m.direcao === "nota_interna") {
    return (
      <li data-direcao="nota_interna" className="flex justify-center">
        <div className="w-full max-w-[85%] rounded-painel border border-borda-cartao bg-etiqueta-amarelo px-3.5 py-2.5 text-sobre-etiqueta-amarelo">
          <p className="m-0 flex items-center gap-1.5 text-xs font-semibold">
            <Lock aria-hidden="true" focusable="false" size={13} />
            Nota interna — só a equipe vê
          </p>
          {m.texto !== null && <p className="m-0 mt-1 whitespace-pre-wrap break-words text-sm">{m.texto}</p>}
          {anexos.length > 0 && <div className="mt-2 flex flex-col gap-2">{anexos}</div>}
          <p className="m-0 mt-1 text-xs tabular-nums opacity-80">
            {m.autor_nome ?? "Equipe"} · {hora(m.criado_em)}
          </p>
        </div>
      </li>
    );
  }
  const saida = m.direcao === "saida";
  return (
    <li data-direcao={m.direcao} className={cn("flex", saida ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] rounded-painel border px-3.5 py-2.5",
          saida ? "border-borda-campo bg-selecao text-texto" : "border-borda-cartao bg-cartao text-texto",
        )}
      >
        <p className="m-0 mb-1 text-xs font-semibold text-texto-fraco">
          {saida ? (m.autor_nome ?? "Gabinete") : "Cidadão"}
          {m.gerada_com_ia && <span className="ml-1.5 font-normal">· texto com apoio de IA</span>}
        </p>
        {m.texto !== null && <p className="m-0 whitespace-pre-wrap break-words text-sm">{m.texto}</p>}
        {anexos.length > 0 && <div className="mt-2 flex flex-col gap-2">{anexos}</div>}
        <p className="m-0 mt-1 flex items-center justify-end gap-1.5 text-xs tabular-nums text-texto-fraco">
          {m.assinada && (
            <span className="inline-flex items-center gap-1">
              <PenLine aria-hidden="true" focusable="false" size={12} />
              assinada
            </span>
          )}
          {saida && m.status_entrega !== null && (
            <span className={cn("inline-flex items-center gap-1", m.status_entrega === "falha" && "font-semibold text-perigo")}>
              <IconeEntrega m={m} />
              {ROTULO_ENTREGA[m.status_entrega]}
            </span>
          )}
          {hora(m.criado_em)}
        </p>
      </div>
    </li>
  );
}

interface Props {
  detalhe: DetalheConversa;
  cliente: ClienteConversas;
  pessoas: PessoaEncaminhamento[];
  usuarioId: string;
  /** A assinatura salva em Meu Perfil (nula = ainda não cadastrada). */
  assinatura: string | null;
  /** O provedor de voz (TTS) está configurado neste ambiente? `null` = ainda não se sabe. */
  audioIaConectado: boolean | null;
  aoMudou: () => void;
  aoCarregarAnteriores: () => void;
  aoVoltar: () => void;
}

/**
 * Coluna 2: cabeçalho (contato, canal, responsável por nome ou @, Assumir, status, protocolo, Encaminhar), linha do
 * tempo (Cidadão, Gabinete e Nota interna) e compositor (Responder cidadão | Nota interna). A IA nunca envia sozinha:
 * "Rascunho IA" só preenche o campo e "Áudio IA" só envia depois de um clique explícito na confirmação.
 */
export function ConversaChat({ detalhe, cliente, pessoas, usuarioId, assinatura, audioIaConectado, aoMudou, aoCarregarAnteriores, aoVoltar }: Props) {
  const { avisar } = useAvisos();
  const base = useId();
  const { conversa } = detalhe;
  const [modo, setModo] = useState<"responder" | "nota">("responder");
  const [texto, setTexto] = useState("");
  const [assinar, setAssinar] = useState(false);
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [geradaComIa, setGeradaComIa] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [encaminhando, setEncaminhando] = useState(false);
  const [audioAberto, setAudioAberto] = useState(false);
  const clienteRespostas = useClienteRespostas();
  const [gerindoRespostas, setGerindoRespostas] = useState(false);
  const [indiceResposta, setIndiceResposta] = useState(0);
  const consultaAtalho = modo === "responder" ? consultaDeAtalho(texto) : null;
  const { lista: respostas, recarregar: recarregarRespostas } = useRespostasRapidas(clienteRespostas, consultaAtalho !== null);
  const sugestoes = consultaAtalho !== null && respostas !== null ? filtrarRespostas(respostas.itens, consultaAtalho) : [];
  function inserirResposta(r: RespostaRapida) {
    setTexto(r.conteudo);
    setIndiceResposta(0);
  }
  const assinarBloqueado = assinatura === null || arquivo !== null;
  const dicaAssinar =
    assinatura === null
      ? "Cadastre sua assinatura em Meu Perfil"
      : arquivo !== null
        ? "A assinatura vale só para mensagens de texto"
        : "Assina a resposta com o texto do seu perfil";
  const fim = useRef<HTMLDivElement>(null);
  const entrada = useRef<HTMLInputElement>(null);
  const ultimaMensagem = detalhe.mensagens.at(-1)?.id ?? null;

  // A conversa trocou: o compositor recomeça limpo (rascunho de uma conversa nunca vai para outra).
  useEffect(() => {
    setTexto("");
    setArquivo(null);
    setGeradaComIa(false);
    setAssinar(false);
    setModo("responder");
  }, [conversa.id]);

  useEffect(() => {
    fim.current?.scrollIntoView?.({ block: "end" });
  }, [ultimaMensagem, conversa.id]);

  const mencionaveis = useMemo(() => pessoas.map(comoMencionavel), [pessoas]);
  const opcoesResponsavel = useMemo<OpcaoCombobox[]>(
    () => [
      { valor: "", rotulo: "Sem responsável (fila)", avatar: null },
      ...pessoas.map((p) => ({
        valor: p.id,
        rotulo: p.handle ? `${p.nome} (@${p.handle})` : p.nome,
        avatar: p.nome,
        avatarId: p.id,
        avatarVersao: p.avatar_versao ?? null,
        palavras: `${p.handle ?? ""} @${p.handle ?? ""}`,
      })),
    ],
    [pessoas],
  );

  const podeEscrever = detalhe.pode_escrever;
  const encerrada = conversa.status === "encerrada";
  const primeiroNome = primeiroNomeDe(conversa.nome);
  const podeEnviar =
    podeEscrever &&
    !enviando &&
    (arquivo !== null || texto.trim() !== "") &&
    (modo === "responder" ? !encerrada : arquivo !== null || temMencao(texto));

  async function atribuir(id: string | null) {
    const r = await cliente.atribuir(conversa.id, id);
    if (!r.ok) {
      avisar(mensagemErroConversa(r), "erro");
      return;
    }
    avisar(id === null ? "Conversa devolvida à fila" : id === usuarioId ? "Conversa assumida" : "Responsável atualizado");
    aoMudou();
  }

  async function mudarStatus(s: StatusConversa) {
    const r = await cliente.mudarStatus(conversa.id, s);
    if (!r.ok) {
      avisar(mensagemErroConversa(r), "erro");
      return;
    }
    aoMudou();
  }

  async function enviar() {
    if (!podeEnviar) return;
    setEnviando(true);
    const direcao = modo === "responder" ? "saida" : "nota_interna";
    const r =
      arquivo !== null
        ? await cliente.anexar(conversa.id, arquivo, direcao, texto.trim() === "" ? null : texto.trim())
        : await cliente.enviar(conversa.id, {
            texto: texto.trim(),
            direcao,
            assinar: modo === "responder" && assinar,
            ...(geradaComIa ? { gerada_com_ia: true } : {}),
          });
    setEnviando(false);
    if (!r.ok) {
      avisar(mensagemErroConversa(r), "erro");
      return;
    }
    setTexto("");
    setArquivo(null);
    setGeradaComIa(false);
    if (r.dados.avisados > 0) avisar(`${r.dados.avisados} ${r.dados.avisados === 1 ? "pessoa avisada" : "pessoas avisadas"} no Sininho`);
    else if (modo === "nota") avisar("Nota interna guardada");
    if (r.dados.mensagem.status_entrega === "falha") avisar("A mensagem ficou na conversa, mas o WhatsApp não a entregou.", "erro");
    aoMudou();
  }

  async function rascunho() {
    let leitura = detalhe.leitura_ia;
    if (leitura === null) {
      const r = await cliente.leituraIa(conversa.id);
      if (r.ok) {
        leitura = r.dados;
        aoMudou();
      }
    }
    setModo("responder");
    setTexto(rascunhoDaLeitura(leitura, primeiroNome));
    setGeradaComIa(true);
    avisar("Rascunho pronto: leia, ajuste e envie quando quiser", "info");
  }

  function escolherArquivo(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] ?? null;
    e.target.value = "";
    if (f === null) return;
    if (f.size > LIMITE_ARQUIVO) {
      avisar("O arquivo é grande demais (até 10 MiB; áudio até 16 MiB).", "erro");
      return;
    }
    setArquivo(f);
    setAssinar(false);
  }

  return (
    <section aria-label="Conversa" className="flex min-h-0 min-w-0 flex-1 flex-col rounded-painel border border-borda-cartao bg-superficie">
      <header className="flex flex-col gap-2 border-b border-borda px-4 py-3">
        <div className="flex items-center gap-3">
          <Dica content="Voltar à lista">
            <Button variante="fantasma" tamanho="compacto" onClick={aoVoltar} aria-label="Voltar à lista" className="lg:hidden">
              <ArrowLeft aria-hidden="true" focusable="false" size={16} />
            </Button>
          </Dica>
          <Avatar nome={rotuloDaConversa(conversa)} tamanho="medio" decorativo />
          <div className="min-w-0 flex-1">
            <h2 className="m-0 truncate text-base font-bold">{rotuloDaConversa(conversa)}</h2>
            <p className="m-0 flex flex-wrap items-center gap-1.5 text-xs text-texto-fraco">
              {conversa.nome !== null && conversa.telefone !== null && <span className="tabular-nums">{conversa.telefone}</span>}
              {conversa.mascarado && <Badge>Contato mascarado</Badge>}
              <Badge>{ROTULO_CANAL_CONVERSA[conversa.canal]}</Badge>
            </p>
          </div>
          {detalhe.protocolo !== null && conversa.demanda_id !== null && (
            <Dica content="Abrir o protocolo vinculado">
              <a
                href={hashDoProtocolo(conversa.demanda_id)}
                className="inline-flex items-center rounded-pilula border border-borda-campo bg-superficie px-2.5 py-1 text-xs font-semibold tabular-nums text-texto no-underline hover:bg-selecao"
              >
                Protocolo {detalhe.protocolo}
              </a>
            </Dica>
          )}
          <Dica content="Encaminhar esta conversa a um colega pelo chat">
            <Button variante="secundaria" tamanho="compacto" onClick={() => setEncaminhando(true)} data-encaminhar="conversa">
              <Send aria-hidden="true" focusable="false" size={14} />
              Encaminhar
            </Button>
          </Dica>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-[14rem] flex-1 flex-col gap-1">
            <label htmlFor={`${base}-resp`} className="text-xs font-semibold text-texto-fraco">
              Responsável
            </label>
            <Combobox
              id={`${base}-resp`}
              valor={conversa.responsavel_id ?? ""}
              opcoes={opcoesResponsavel}
              aoMudar={(v) => void atribuir(v === "" ? null : v)}
              placeholder="Sem responsável (fila)"
              buscaPlaceholder="Buscar por nome ou @"
              desabilitado={!podeEscrever}
              ariaLabel="Responsável pela conversa"
            />
          </div>
          {podeEscrever && conversa.responsavel_id !== usuarioId && (
            <Dica content="Ficar com esta conversa">
              <Button variante="secundaria" onClick={() => void atribuir(usuarioId)}>
                <UserCheck aria-hidden="true" focusable="false" size={16} />
                Assumir
              </Button>
            </Dica>
          )}
          <div className="flex flex-col gap-1">
            <label htmlFor={`${base}-status`} className="text-xs font-semibold text-texto-fraco">
              Situação
            </label>
            <Seletor id={`${base}-status`} value={conversa.status} disabled={!podeEscrever} aoMudar={(escolha) => void mudarStatus(escolha as StatusConversa)}>
              {STATUS_CONVERSA.map((s) => (
                <option key={s} value={s}>
                  {ROTULO_STATUS_CONVERSA[s]}
                </option>
              ))}
            </Seletor>
          </div>
        </div>
      </header>

      <div role="log" aria-live="polite" aria-label="Mensagens da conversa" className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {detalhe.tem_mais && (
          <div className="mb-3 flex justify-center">
            <Button variante="fantasma" tamanho="compacto" onClick={aoCarregarAnteriores}>
              Ver mensagens anteriores
            </Button>
          </div>
        )}
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {detalhe.mensagens.map((m) => (
            <Bolha key={m.id} m={m} cliente={cliente} podeEscrever={podeEscrever} aoMudar={aoMudou} />
          ))}
        </ul>
        <div ref={fim} />
      </div>

      <footer className="flex flex-col gap-2 border-t border-borda px-4 py-3">
        {!podeEscrever ? (
          <p className="m-0 text-sm text-texto-fraco">Seu perfil só lê esta conversa. Quem atende no Disk30 responde.</p>
        ) : (
          <>
            <div role="tablist" aria-label="Tipo da mensagem" className="inline-flex w-fit gap-1 rounded-campo border border-borda-campo bg-trilho p-0.5">
              {(
                [
                  ["responder", "Responder cidadão"],
                  ["nota", "Nota interna"],
                ] as const
              ).map(([valor, rotulo]) => (
                <button
                  key={valor}
                  type="button"
                  role="tab"
                  aria-selected={modo === valor}
                  onClick={() => setModo(valor)}
                  className={cn(
                    "cursor-pointer rounded-campo border-0 px-3 py-1 text-sm font-semibold transicao",
                    modo === valor ? "bg-superficie text-texto shadow-cartao" : "bg-transparent text-texto-fraco",
                  )}
                >
                  {valor === "nota" && <Lock aria-hidden="true" focusable="false" size={12} className="mr-1 inline" />}
                  {rotulo}
                </button>
              ))}
            </div>
            {modo === "responder" && encerrada && (
              <Alert variante="neutro">A conversa está encerrada. Mude a situação para reabrir e responder.</Alert>
            )}
            {/* Ctrl+Enter envia (Enter fica livre para a quebra de linha e para escolher uma menção). */}
            <div
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  void enviar();
                }
              }}
            >
              {modo === "nota" ? (
                <CampoMencoes
                  id={`${base}-texto`}
                  valor={texto}
                  maxLength={4096}
                  rows={3}
                  placeholder="Escreva a nota e marque colegas com @"
                  pessoas={mencionaveis}
                  aoMudar={setTexto}
                  aoMarcar={() => undefined}
                  dica="Só a equipe vê. Digite @ e o nome ou o @handle: cada pessoa marcada recebe aviso no Sininho (só o aviso, nunca o texto da nota)."
                />
              ) : (
                <>
                  <label htmlFor={`${base}-texto`} className="sr-only">
                    Mensagem ao cidadão
                  </label>
                  {consultaAtalho !== null && respostas !== null && (
                    <PopoverDeRespostas
                      itens={sugestoes}
                      indice={Math.min(indiceResposta, Math.max(sugestoes.length - 1, 0))}
                      aoEscolher={inserirResposta}
                      aoGerir={() => setGerindoRespostas(true)}
                      podeGerir={respostas.pode_gerir}
                    />
                  )}
                  <Textarea
                    id={`${base}-texto`}
                    rows={3}
                    maxLength={4096}
                    value={texto}
                    placeholder="Escreva a resposta ao cidadão"
                    onChange={(e) => {
                      setTexto(e.target.value);
                      setIndiceResposta(0);
                      if (e.target.value === "") setGeradaComIa(false);
                    }}
                    onKeyDown={(e) => {
                      if (consultaAtalho === null || sugestoes.length === 0) return;
                      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                        e.preventDefault();
                        setIndiceResposta((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + sugestoes.length) % sugestoes.length);
                      } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
                        e.preventDefault();
                        const r = sugestoes[Math.min(indiceResposta, sugestoes.length - 1)];
                        if (r !== undefined) inserirResposta(r);
                      } else if (e.key === "Escape") {
                        e.stopPropagation();
                        setTexto("");
                      }
                    }}
                  />
                </>
              )}
            </div>
            {arquivo !== null && (
              <p className="m-0 flex items-center gap-2 text-sm">
                <Paperclip aria-hidden="true" focusable="false" size={14} />
                <span className="min-w-0 truncate">{arquivo.name}</span>
                <Dica content="Remover o arquivo">
                  <button type="button" aria-label="Remover o arquivo" onClick={() => setArquivo(null)} className="inline-flex size-5 cursor-pointer items-center justify-center rounded-pilula border border-borda-campo bg-superficie text-texto-fraco">
                    <X aria-hidden="true" focusable="false" size={12} />
                  </button>
                </Dica>
              </p>
            )}
            {modo === "responder" && assinar && assinatura !== null && arquivo === null && (
              <p className="m-0 text-xs text-texto-fraco">
                Vai assinada como: <strong className="text-texto">{assinatura}</strong>
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <input ref={entrada} type="file" accept={TIPOS_ACEITOS} onChange={escolherArquivo} className="sr-only" tabIndex={-1} aria-label="Escolher arquivo para anexar" />
              <Dica content="Anexar imagem, PDF ou áudio">
                <Button variante="secundaria" tamanho="compacto" onClick={() => entrada.current?.click()} aria-label="Anexar arquivo">
                  <Paperclip aria-hidden="true" focusable="false" size={14} />
                  Anexo
                </Button>
              </Dica>
              {modo === "responder" && (
                <>
                <span id={`${base}-assinar`} className="sr-only">
                  {dicaAssinar}
                </span>
                <Dica content={dicaAssinar}>
                  <label className={cn("inline-flex cursor-pointer items-center gap-1.5 text-sm", assinarBloqueado && "cursor-not-allowed opacity-60")}>
                    <input
                      type="checkbox"
                      checked={assinar}
                      // Desativado por aria, não por `disabled`: o teclado chega nele e o motivo é lido.
                      aria-disabled={assinarBloqueado || undefined}
                      aria-describedby={`${base}-assinar`}
                      onChange={(e) => !assinarBloqueado && setAssinar(e.target.checked)}
                    />
                    Assinar
                  </label>
                </Dica>
                </>
              )}
              <Dica content="Preenche o campo com um rascunho, sem enviar">
                <Button variante="secundaria" tamanho="compacto" onClick={() => void rascunho()}>
                  <Sparkles aria-hidden="true" focusable="false" size={14} />
                  Rascunho IA
                </Button>
              </Dica>
              <Dica content={audioIaConectado === false ? "Provedor de voz não configurado" : "Transforma o texto em mensagem de voz"}>
                <Button variante="secundaria" tamanho="compacto" onClick={() => setAudioAberto(true)}>
                  <Volume2 aria-hidden="true" focusable="false" size={14} />
                  Áudio IA
                </Button>
              </Dica>
              <Button variante="primaria" className="ml-auto" disabled={!podeEnviar} onClick={() => void enviar()}>
                <Send aria-hidden="true" focusable="false" size={16} />
                {modo === "responder" ? "Enviar" : "Guardar nota"}
              </Button>
            </div>
            {modo === "nota" && texto.trim() !== "" && arquivo === null && !temMencao(texto) && (
              <p role="status" className="m-0 text-xs text-texto-fraco">
                Marque ao menos uma pessoa com @ para guardar a nota.
              </p>
            )}
          </>
        )}
      </footer>

      {encaminhando && <ModalEncaminhar aberto aoFechar={() => setEncaminhando(false)} tipo="conversa" itemId={conversa.id} rotulo="Conversa do Disk30" />}
      {gerindoRespostas && <GerirRespostasDialogo aberto aoFechar={() => setGerindoRespostas(false)} cliente={clienteRespostas} lista={respostas} aoMudar={recarregarRespostas} />}
      {audioAberto && (
        <AudioIaDialog
          cliente={cliente}
          conversaId={conversa.id}
          textoInicial={texto}
          conectado={audioIaConectado}
          aoFechar={() => setAudioAberto(false)}
          aoEnviado={() => {
            setAudioAberto(false);
            setTexto("");
            aoMudou();
          }}
        />
      )}
    </section>
  );
}

function AudioIaDialog({
  cliente,
  conversaId,
  textoInicial,
  conectado,
  aoFechar,
  aoEnviado,
}: {
  cliente: ClienteConversas;
  conversaId: string;
  textoInicial: string;
  conectado: boolean | null;
  aoFechar: () => void;
  aoEnviado: () => void;
}) {
  const { avisar } = useAvisos();
  const base = useId();
  const [texto, setTexto] = useState(textoInicial);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function gerar(direcao: "saida" | "nota_interna") {
    setOcupado(true);
    setErro(null);
    // O áudio volta como bytes e segue direto para o anexo da conversa (sem blob:); depois toca no player da linha do tempo.
    const audio = await cliente.audioIa(conversaId, texto.trim());
    if (!audio.ok) {
      setOcupado(false);
      setErro(mensagemErroConversa(audio));
      return;
    }
    const r = await cliente.anexar(conversaId, audio.dados, direcao, null);
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemErroConversa(r));
      return;
    }
    avisar(direcao === "saida" ? "Mensagem de voz enviada" : "Áudio guardado como nota interna");
    aoEnviado();
  }

  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      titulo="Áudio IA"
      sobretitulo="Texto em mensagem de voz"
      rodape={
        <>
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Dica content="Guarda o áudio na conversa só para a equipe ouvir antes">
            <Button variante="secundaria" disabled={ocupado || conectado === false || texto.trim() === ""} onClick={() => void gerar("nota_interna")}>
              <Mic aria-hidden="true" focusable="false" size={16} />
              Guardar como nota interna
            </Button>
          </Dica>
          <Dica content="Gera a voz e envia ao cidadão">
            <Button variante="primaria" disabled={ocupado || conectado === false || texto.trim() === ""} onClick={() => void gerar("saida")}>
              <Send aria-hidden="true" focusable="false" size={16} />
              Enviar ao cidadão
            </Button>
          </Dica>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {conectado === false && (
          <Alert variante="neutro">
            O provedor de voz (TTS) não está configurado neste ambiente. Configure a chave em Conexões para usar o Áudio IA; enquanto isso, responda por texto.
          </Alert>
        )}
        {erro !== null && <Alert variante="perigo">{erro}</Alert>}
        <label htmlFor={`${base}-t`} className="text-sm font-semibold">
          Texto que será falado
        </label>
        <Textarea id={`${base}-t`} rows={5} maxLength={1500} value={texto} onChange={(e) => setTexto(e.target.value)} />
        <p className="m-0 text-xs text-texto-fraco">
          Só este texto vai ao provedor de voz, nunca o contato nem o histórico. A IA não responde sozinha: o envio depende deste clique.
        </p>
      </div>
    </Dialog>
  );
}
