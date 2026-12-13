import { ClipboardCopy, FileText, Send, Sparkles, Workflow } from "lucide-react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { blocosDaResposta } from "./conversas-util";
import { ROTULO_ESCOPO, type AnexoDaMensagem, type Escopo, type MensagemConsulta } from "./api";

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
  aoCopiar: (m: MensagemConsulta) => void;
  aoVirarDemanda: (m: MensagemConsulta, encaminhar: boolean) => void;
}

/** Fio da conversa: bolhas do usuário à direita, respostas do Base30 à esquerda com selo de modo, fontes e ações. */
export function Mensagens({ mensagens, enviando, aviso, aoCopiar, aoVirarDemanda }: Props) {
  return (
    <ol aria-label="Mensagens" aria-live="polite" className="m-0 grid list-none gap-8 p-0">
      {mensagens.map((m) =>
        m.papel === "usuario" ? (
          <li key={m.id} className="flex justify-end">
            <div className="grid max-w-[85%] gap-2 rounded-painel border border-borda-cartao bg-selecao px-4 py-2.5">
              <p className="m-0 text-sm break-words whitespace-pre-wrap">{m.conteudo}</p>
              {(m.anexos ?? []).length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {(m.anexos ?? []).map((a) => (
                    <ChipDeAnexo key={a.id} anexo={a} />
                  ))}
                </div>
              )}
            </div>
          </li>
        ) : (
          <li key={m.id} className="flex gap-3">
            <span aria-hidden="true" className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-primaria text-sobre-primaria">
              <Sparkles focusable="false" size={14} />
            </span>
            <article aria-label="Resposta do Base30" className="grid min-w-0 flex-1 gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variante={m.modo === "byok" ? "destaque" : "neutro"}>{m.modo === "byok" ? "BYOK" : "Modo local"}</Badge>
                {(m.escopos ?? [])
                  .filter((e) => !e.acesso)
                  .map((e) => (
                    <Badge key={e.escopo}>Sem acesso: {e.rotulo}</Badge>
                  ))}
              </div>
              <div className="grid gap-3">
                {blocosDaResposta(m.conteudo).map((b, i) => (
                  <section key={i} data-bloco-resposta className="grid gap-1">
                    {b.titulo !== null && <h4 className="m-0 font-display text-sm font-bold text-texto">{b.titulo}</h4>}
                    {b.paragrafos.map((t, k) => (
                      <p key={k} className="m-0 text-sm leading-relaxed break-words text-texto">
                        {t}
                      </p>
                    ))}
                    {b.itens.length > 0 && (
                      <ul className="m-0 grid list-disc gap-0.5 pl-5 text-sm leading-relaxed break-words text-texto marker:text-texto-fraco">
                        {b.itens.map((t, k) => (
                          <li key={k}>{t}</li>
                        ))}
                      </ul>
                    )}
                  </section>
                ))}
              </div>
              {(m.fontes ?? []).length > 0 && (
                <div>
                  <h3 className="m-0 mb-1.5 font-display text-xs font-semibold text-texto-fraco">Fontes</h3>
                  <ul className="m-0 grid list-none gap-1.5 p-0 sm:grid-cols-2">
                    {(m.fontes ?? []).map((f) => (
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
                </div>
              )}
              <div className="flex flex-wrap gap-1.5">
                <Button variante="fantasma" tamanho="compacto" onClick={() => aoCopiar(m)}>
                  <ClipboardCopy aria-hidden="true" focusable="false" size={15} />
                  Copiar
                </Button>
                <Button variante="fantasma" tamanho="compacto" onClick={() => aoVirarDemanda(m, false)}>
                  <Workflow aria-hidden="true" focusable="false" size={15} />
                  Virar demanda no Flow30
                </Button>
                <Button variante="fantasma" tamanho="compacto" onClick={() => aoVirarDemanda(m, true)}>
                  <Send aria-hidden="true" focusable="false" size={15} />
                  Encaminhar
                </Button>
              </div>
            </article>
          </li>
        ),
      )}
      {enviando && (
        <li>
          <Carregando texto="Consultando o gabinete…">
            <Esqueleto className="h-20 w-full" />
          </Carregando>
        </li>
      )}
      {aviso === "llm_indisponivel" && (
        <li>
          <Alert variante="atencao" className="mb-0">
            A IA configurada não respondeu. A última resposta é do modo local, montada só com os seus registros.
          </Alert>
        </li>
      )}
    </ol>
  );
}
