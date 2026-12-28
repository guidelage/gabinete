import { ChevronDown, Copy, ExternalLink, FileText, Info, Pencil, Send, Sparkles, Workflow, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Dica } from "../components/ui/Dica";
import { cn } from "../lib/cn";
import { blocosDaResposta } from "./conversas-util";
import { ROTULO_ESCOPO, type AnexoDaMensagem, type Escopo, type FonteConsulta, type FonteWeb, type FontesDaPesquisa, type MensagemConsulta } from "./api";

export const ENDERECO_ANEXO = (id: string) => `/consulta/conversas/anexos/${encodeURIComponent(id)}`;

/** Anexo já enviado: imagem aparece por URL autenticada da mesma origem (nunca blob:); o resto vira link de download. */
export function ChipDeAnexo({ anexo, aoRemover }: { anexo: AnexoDaMensagem; aoRemover?: () => void }) {
  const imagem = anexo.mime_type.startsWith("image/");
  return (
    <span className="inline-flex max-w-full items-center gap-2 rounded-campo border border-borda-campo bg-superficie px-2 py-1 text-xs text-texto">
      {imagem ? (
        <img src={ENDERECO_ANEXO(anexo.id)} alt="" width={28} height={28} className="size-7 rounded-campo object-cover" />
      ) : (
        <FileText aria-hidden="true" focusable="false" size={15} className="shrink-0 text-texto-fraco" />
      )}
      <a href={`${ENDERECO_ANEXO(anexo.id)}?baixar=true`} className="min-w-0 truncate text-texto no-underline [@media(any-hover:hover)]:hover:underline">
        {anexo.nome}
      </a>
      {aoRemover !== undefined && (
        <button
          type="button"
          aria-label={`Remover o anexo ${anexo.nome}`}
          onClick={aoRemover}
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-texto-fraco active:scale-90 focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:text-perigo"
        >
          ×
        </button>
      )}
    </span>
  );
}

interface Props {
  mensagens: MensagemConsulta[];
  enviando: boolean;
  aviso: string | null;
  /** O que estava marcado em "Fontes" no envio: decide as etapas da espera. */
  fontes: FontesDaPesquisa;
  aoCopiar: (m: MensagemConsulta) => void;
  aoVirarDemanda: (m: MensagemConsulta, encaminhar: boolean) => void;
  /** Salva a edição e reenvia (o servidor apaga o que veio depois). Devolve `true` quando deu certo. */
  aoEditar: (m: MensagemConsulta, texto: string) => Promise<boolean>;
}

/** Aviso do servidor quando a resposta veio num modo mais simples que o pedido (nada disso quebra a conversa). */
export const AVISOS_DE_MODO: Record<string, string> = {
  llm_indisponivel: "A IA não respondeu agora; esta resposta saiu no modo local, só com os seus registros.",
  ia_nao_configurada: "Nenhuma IA conectada ainda: respondi só com a base do gabinete. Conecte uma IA no Cofre de Chaves para usar conhecimento geral ou web.",
  web_indisponivel: "A pesquisa na web está fora do ar agora; respondi sem fontes da web.",
  web_sem_resultados: "A pesquisa na web não achou nada para esta pergunta; respondi sem fontes da web.",
};

/** Etapas mostradas enquanto a resposta não chega, conforme as fontes marcadas. */
export function etapasDaEspera(f: FontesDaPesquisa): string[] {
  return [
    ...(f.gabinete ? ["Consultando registros do gabinete…"] : []),
    ...(f.web ? ["Pesquisando na web…"] : []),
    "Elaborando resposta…",
  ];
}

/** Espera estilo LLM: orbe que respira, texto da etapa que avança e linhas de brilho no lugar da resposta (só CSS). */
export function PensandoConsulta({ fontes }: { fontes: FontesDaPesquisa }) {
  const etapas = etapasDaEspera(fontes);
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setI((x) => Math.min(x + 1, etapas.length - 1)), 1400);
    return () => window.clearInterval(t);
  }, [etapas.length]);
  const etapa = etapas[Math.min(i, etapas.length - 1)] ?? "Elaborando resposta…";
  return (
    <div role="status" aria-live="polite" data-consulta-pensando className="flex gap-3">
      <span aria-hidden="true" className="relative mt-0.5 inline-flex size-7 shrink-0 items-center justify-center">
        <span className="consulta-halo absolute inset-0 rounded-full bg-primaria" />
        <span className="consulta-orbe relative inline-flex size-7 items-center justify-center rounded-full bg-primaria text-sobre-primaria">
          <Sparkles focusable="false" size={14} />
        </span>
      </span>
      <div className="grid min-w-0 flex-1 gap-2.5 pt-1">
        <p key={etapa} data-etapa className="consulta-etapa m-0 text-sm font-medium text-texto-fraco">
          {etapa}
        </p>
        <div aria-hidden="true" className="grid gap-2">
          <div className="consulta-brilho h-3 w-full" />
          <div className="consulta-brilho h-3 w-11/12" />
          <div className="consulta-brilho h-3 w-2/3" />
        </div>
      </div>
    </div>
  );
}

const contar = (n: number, um: string, muitos: string) => `${n} ${n === 1 ? um : muitos}`;

/** O que o servidor apaga ao salvar a edição: tudo depois da mensagem, com os anexos de cada uma. */
function oQueSeraApagado(depois: readonly MensagemConsulta[]): string {
  const perguntas = depois.filter((m) => m.papel === "usuario").length;
  const anexos = depois.reduce((n, m) => n + (m.anexos?.length ?? 0), 0);
  return (
    `Salvar apaga ${contar(depois.length, "mensagem", "mensagens")} depois desta ` +
    `(${contar(perguntas, "pergunta", "perguntas")} e ${contar(depois.length - perguntas, "resposta", "respostas")}) ` +
    `e ${contar(anexos, "anexo", "anexos")}.`
  );
}

/** Bolha do usuário com edição no próprio lugar: Enter salva (depois de confirmar), Shift+Enter quebra a linha, Esc cancela. */
function BolhaDoUsuario({ m, depois, bloqueada, aoEditar }: { m: MensagemConsulta; depois: readonly MensagemConsulta[]; bloqueada: boolean; aoEditar: Props["aoEditar"] }) {
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState(m.conteudo);
  const [salvando, setSalvando] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const campo = useRef<HTMLTextAreaElement>(null);
  const persistida = !m.id.startsWith("local-");
  const mudou = texto.trim() !== m.conteudo.trim();
  const pode = mudou && texto.trim().length >= 2 && !salvando && !bloqueada;
  /** Outro envio desta conversa está no ar: o servidor recusaria a edição, então a tela diz e não deixa confirmar. */
  const esperandoEnvio = bloqueada && !salvando;

  useEffect(() => {
    if (editando) campo.current?.focus();
  }, [editando]);

  const cancelar = () => {
    setEditando(false);
    setTexto(m.conteudo);
  };
  /** Sem mudança, só fecha: reenviar o mesmo texto apagaria o que veio depois à toa. */
  const pedirConfirmacao = () => {
    if (!mudou) cancelar();
    else if (pode) setConfirmando(true);
  };
  const salvar = async () => {
    if (!pode) return;
    setConfirmando(false);
    setSalvando(true);
    const deu = await aoEditar(m, texto.trim());
    setSalvando(false);
    if (deu) setEditando(false);
  };

  return (
    <li className="group flex items-start justify-end gap-1.5" data-mensagem-usuario={m.id}>
      {persistida && !editando && (
        <Dica content="Editar e reenviar esta mensagem">
          <button
            type="button"
            aria-label="Editar mensagem"
            disabled={bloqueada}
            onClick={() => setEditando(true)}
            className="mt-1.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent text-texto-fraco transicao active:scale-90 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:bg-trilho/70 [@media(any-hover:hover)]:hover:text-texto"
          >
            <Pencil aria-hidden="true" focusable="false" size={14} />
          </button>
        </Dica>
      )}
      <div className={`grid min-w-0 grid-cols-1 gap-2 rounded-painel border border-borda-cartao bg-selecao px-4 py-2.5 ${editando ? "w-full max-w-[85%]" : "max-w-[85%]"}`}>
        {editando ? (
          <form
            aria-label="Editar mensagem"
            onSubmit={(e) => {
              e.preventDefault();
              pedirConfirmacao();
            }}
            className="grid gap-2"
          >
            <label htmlFor={`edit-${m.id}`} className="sr-only">
              Texto da mensagem
            </label>
            <textarea
              id={`edit-${m.id}`}
              ref={campo}
              value={texto}
              rows={2}
              maxLength={4000}
              onChange={(e) => setTexto(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelar();
                } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  pedirConfirmacao();
                }
              }}
              className="field-sizing-content max-h-48 min-h-14 w-full resize-none rounded-campo border border-borda-campo bg-superficie px-2 py-1.5 text-sm text-texto focus-visible:outline-2 focus-visible:outline-foco"
            />
            <p className="m-0 text-xs text-texto-fraco">O que vem depois desta mensagem será apagado e uma nova resposta será gerada.</p>
            {esperandoEnvio && (
              <p role="status" className="m-0 text-xs text-texto">
                Há um envio em andamento nesta conversa: espere a resposta para salvar a edição.
              </p>
            )}
            <div className="flex justify-end gap-1.5">
              <Button variante="fantasma" tamanho="compacto" onClick={cancelar}>
                Cancelar
              </Button>
              <Button type="submit" variante="primaria" tamanho="compacto" disabled={!pode}>
                Salvar e reenviar
              </Button>
            </div>
          </form>
        ) : (
          <p className="m-0 text-sm break-words whitespace-pre-wrap">{m.conteudo}</p>
        )}
        {!editando && (m.anexos ?? []).length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {(m.anexos ?? []).map((a) => (
              <ChipDeAnexo key={a.id} anexo={a} />
            ))}
          </div>
        )}
      </div>
      {confirmando && (
        <Dialog
          aberto
          aoFechar={() => setConfirmando(false)}
          titulo="Apagar o que vem depois?"
          rodape={
            <>
              <Button variante="fantasma" onClick={() => setConfirmando(false)}>
                Voltar
              </Button>
              <Button variante="perigo" disabled={!pode} onClick={() => void salvar()}>
                Apagar e reenviar
              </Button>
            </>
          }
        >
          <p className="m-0 text-sm">{oQueSeraApagado(depois)} Uma nova resposta será gerada. Isso não pode ser desfeito.</p>
        </Dialog>
      )}
    </li>
  );
}

/** Pílula que mostra/esconde uma lista de fontes. Recolhida por padrão; ao abrir, os cartões entram subindo. */
function PilulaDeFontes({ rotulo, total, tipo, children }: { rotulo: string; total: number; tipo: "gabinete" | "web"; children: ReactNode }) {
  const [aberta, setAberta] = useState(false);
  const id = useId();
  return (
    <div className="contents">
      <button
        type="button"
        aria-expanded={aberta}
        aria-controls={id}
        data-pilula-fontes={tipo}
        onClick={() => setAberta((v) => !v)}
        className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-borda-campo bg-superficie px-2.5 text-xs font-medium text-texto-fraco transicao active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:text-texto"
      >
        {rotulo} <span className="tabular-nums">({total})</span>
        <ChevronDown aria-hidden="true" focusable="false" size={13} className={cn("transicao", aberta && "rotate-180")} />
      </button>
      {aberta && (
        <div id={id} data-fontes-abertas={tipo} className="consulta-abre min-w-0 basis-full">
          {children}
        </div>
      )}
    </div>
  );
}

function FontesDaResposta({ fontes, web }: { fontes: FonteConsulta[]; web: FonteWeb[] }) {
  const seguras = web.filter((f) => /^https:\/\/\S+$/.test(f.url));
  if (fontes.length === 0 && seguras.length === 0) return null;
  return (
    <div className="flex flex-wrap items-start gap-1.5" data-fontes-resposta>
      {fontes.length > 0 && (
        <PilulaDeFontes rotulo="Fontes do gabinete" total={fontes.length} tipo="gabinete">
          <ul className="m-0 grid grid-cols-1 list-none gap-1.5 p-0 sm:grid-cols-2">
            {fontes.map((f) => (
              <li key={f.href + f.rotulo}>
                <a
                  href={f.href}
                  className="flex items-center justify-between gap-2 rounded-campo border border-borda-campo bg-superficie px-3 py-2 text-sm text-texto no-underline transicao active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:border-texto-fraco"
                >
                  <span className="min-w-0 truncate">{f.rotulo}</span>
                  <span className="shrink-0 text-xs text-texto-fraco">{ROTULO_ESCOPO[f.escopo as Escopo] ?? f.escopo}</span>
                </a>
              </li>
            ))}
          </ul>
        </PilulaDeFontes>
      )}
      {seguras.length > 0 && (
        <PilulaDeFontes rotulo="Fontes da web" total={seguras.length} tipo="web">
          <ol data-fontes-web className="m-0 grid grid-cols-1 list-none gap-1.5 p-0">
            {seguras.map((f, i) => (
              <li key={f.url}>
                <a
                  href={f.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="grid grid-cols-1 gap-0.5 rounded-campo border border-borda-campo bg-superficie px-3 py-2 text-sm text-texto no-underline transicao active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:border-texto-fraco"
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate font-medium">
                      <span className="mr-1.5 text-texto-fraco tabular-nums">[{i + 1}]</span>
                      {f.titulo}
                    </span>
                    <ExternalLink aria-hidden="true" focusable="false" size={13} className="shrink-0 text-texto-fraco" />
                  </span>
                  <span className="text-xs text-texto-fraco">{f.dominio}</span>
                  {f.trecho !== "" && <span className="line-clamp-2 text-xs break-words text-texto-fraco">{f.trecho}</span>}
                </a>
              </li>
            ))}
          </ol>
        </PilulaDeFontes>
      )}
    </div>
  );
}

/** Botão fantasma só de ícone (Copiar, Virar demanda, Encaminhar), com dica e nome acessível. */
function AcaoFantasma({ rotulo, Icone, aoClicar }: { rotulo: string; Icone: LucideIcon; aoClicar: () => void }) {
  return (
    <Dica content={rotulo}>
      <button
        type="button"
        aria-label={rotulo}
        onClick={aoClicar}
        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent text-texto-fraco transicao active:scale-90 focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:bg-trilho/70 [@media(any-hover:hover)]:hover:text-texto"
      >
        <Icone aria-hidden="true" focusable="false" size={15} />
      </button>
    </Dica>
  );
}

/** A resposta caiu para o modo local quando a pessoa tinha pedido IA ou web (a pergunta guarda o modo pedido). */
function caiuParaLocal(m: MensagemConsulta, pergunta: MensagemConsulta | undefined): boolean {
  return m.modo === "local" && pergunta?.modo_pesquisa !== undefined && pergunta.modo_pesquisa !== null && pergunta.modo_pesquisa !== "gabinete";
}

/** Fio da conversa: bolhas do usuário à direita; respostas à esquerda em texto corrido, fontes recolhidas e ações leves. */
export function Mensagens({ mensagens, enviando, aviso, fontes, aoCopiar, aoVirarDemanda, aoEditar }: Props) {
  return (
    <ol aria-label="Mensagens" aria-live="polite" className="m-0 grid grid-cols-1 list-none gap-8 p-0">
      {mensagens.map((m, idx) => {
        if (m.papel === "usuario") return <BolhaDoUsuario key={m.id} m={m} depois={mensagens.slice(idx + 1)} bloqueada={enviando} aoEditar={aoEditar} />;
        const pergunta = mensagens
          .slice(0, idx)
          .reverse()
          .find((x) => x.papel === "usuario");
        const caiu = caiuParaLocal(m, pergunta);
        const semAcesso = (m.escopos ?? []).filter((e) => !e.acesso).map((e) => e.rotulo);
        const origem = (m.modo === "byok" ? "IA conectada" : "Modo local (sem IA externa)") + (semAcesso.length > 0 ? ` · sem acesso a ${semAcesso.join(", ")}` : "");
        return (
          <li key={m.id} className="flex gap-3">
            <Dica content={origem}>
              <span
                role="img"
                tabIndex={0}
                aria-label={`Origem da resposta: ${origem}`}
                data-origem={m.modo === "byok" ? "ia" : "local"}
                className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-primaria text-sobre-primaria focus-visible:outline-2 focus-visible:outline-foco"
              >
                <Sparkles aria-hidden="true" focusable="false" size={14} />
              </span>
            </Dica>
            <article aria-label="Resposta do Base30" className="grid min-w-0 flex-1 grid-cols-1 gap-3">
              {caiu && (
                <span data-caiu-modo-local className="w-fit rounded-full bg-trilho px-2 py-0.5 text-[11px] font-medium text-texto-fraco">
                  Modo local
                </span>
              )}
              <div className="grid grid-cols-1 gap-3">
                {blocosDaResposta(m.conteudo).map((b, i) => (
                  <section key={i} data-bloco-resposta className="grid grid-cols-1 gap-1">
                    {b.titulo !== null && <h4 className="m-0 font-display text-sm font-bold break-words text-texto">{b.titulo}</h4>}
                    {b.paragrafos.map((t, k) => (
                      <p key={k} className="m-0 text-sm leading-relaxed break-words text-texto">
                        {t}
                      </p>
                    ))}
                    {b.itens.length > 0 && (
                      <ul className="m-0 grid min-w-0 grid-cols-1 list-disc gap-0.5 pl-5 text-sm leading-relaxed break-words text-texto marker:text-texto-fraco">
                        {b.itens.map((t, k) => (
                          <li key={k}>{t}</li>
                        ))}
                      </ul>
                    )}
                  </section>
                ))}
              </div>
              <FontesDaResposta fontes={m.fontes ?? []} web={m.fontes_web ?? []} />
              <div role="group" aria-label="Ações da resposta" data-acoes-resposta className="-ml-1.5 flex items-center gap-0.5">
                <AcaoFantasma rotulo="Copiar resposta" Icone={Copy} aoClicar={() => aoCopiar(m)} />
                <AcaoFantasma rotulo="Virar demanda no Flow30" Icone={Workflow} aoClicar={() => aoVirarDemanda(m, false)} />
                <AcaoFantasma rotulo="Encaminhar resposta" Icone={Send} aoClicar={() => aoVirarDemanda(m, true)} />
              </div>
            </article>
          </li>
        );
      })}
      {enviando && (
        <li>
          <PensandoConsulta fontes={fontes} />
        </li>
      )}
      {aviso !== null && AVISOS_DE_MODO[aviso] !== undefined && (
        <li>
          <p role="note" className="m-0 flex items-start gap-1.5 pl-10 text-xs text-texto-fraco">
            <Info aria-hidden="true" focusable="false" size={13} className="mt-px shrink-0" />
            <span data-aviso-modo={aviso}>{AVISOS_DE_MODO[aviso]}</span>
          </p>
        </li>
      )}
    </ol>
  );
}
