import { MessageSquare } from "lucide-react";
import { useEffect, useId, useState, type KeyboardEvent } from "react";

import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/campos";
import { Carregando, EsqueletoTexto } from "../components/ui/esqueleto";
import { useAvisos } from "../components/ui/toast";
import type { ClienteMesa, Comentario } from "./api";
import { dataHora, mensagemDeErro } from "./regras";

export const MAX_COMENTARIO = 2000;

interface ComentariosCardProps {
  cliente: ClienteMesa;
  cardId: string;
  /** Depois de comentar: a lista de trás atualiza a contagem. Não recarrega o card, então o rascunho não se perde. */
  aoMudar: () => void;
}

/**
 * Comentários do card (migration 0014). Comenta quem vê o card, também encerrado (registro pós-entrega). O comentário
 * não se edita nem se apaga. Envia pelo botão ou por Ctrl+Enter (Cmd+Enter no Mac); Enter sozinho quebra a linha.
 * O campo fica DENTRO do formulário do card: nada aqui envia o formulário nem mexe no rascunho dele.
 */
export function ComentariosCard({ cliente, cardId, aoMudar }: ComentariosCardProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const [lista, setLista] = useState<Comentario[] | null>(null);
  const [texto, setTexto] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    let vivo = true;
    void cliente.comentarios(cardId).then((r) => {
      if (!vivo) return;
      if (r.ok) setLista(r.dados);
      else setErro(mensagemDeErro(r));
    });
    return () => {
      vivo = false;
    };
  }, [cliente, cardId]);

  async function enviar() {
    if (enviando) return;
    if (!texto.trim()) {
      setErro("Escreva o comentário antes de enviar.");
      return;
    }
    setEnviando(true);
    setErro(null);
    const r = await cliente.comentar(cardId, texto);
    setEnviando(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    setLista((atual) => [...(atual ?? []), r.dados]);
    setTexto("");
    avisar("Comentário publicado");
    aoMudar();
  }

  function aoTeclar(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault(); // nem quebra a linha nem envia o formulário do card
      void enviar();
    }
  }

  return (
    <section aria-labelledby={`${base}-t`}>
      <h3 id={`${base}-t`} className="etiqueta m-0 mb-2 flex items-center gap-2 text-texto-fraco">
        Comentários
        {lista !== null && lista.length > 0 && <span className="tabular-nums">{lista.length}</span>}
      </h3>
      {lista === null && !erro && (
        <Carregando className="mb-2">
          <EsqueletoTexto linhas={2} />
        </Carregando>
      )}
      {lista !== null && lista.length === 0 && <p className="m-0 mb-2 text-sm text-texto-fraco">Nenhum comentário.</p>}
      {lista !== null && lista.length > 0 && (
        <ol className="m-0 mb-3 flex list-none flex-col gap-3 p-0">
          {lista.map((c) => (
            <li key={c.id} className="flex gap-3">
              <Avatar nome={c.autor_nome} usuarioId={c.autor_id} versao={c.autor_avatar_versao} decorativo />
              <div className="min-w-0 flex-1">
                <p className="m-0 text-sm">
                  <strong className="font-semibold">{c.autor_nome}</strong>{" "}
                  <span className="text-xs text-texto-fraco tabular-nums">{dataHora(c.criado_em)}</span>
                </p>
                <p className="m-0 text-sm break-words whitespace-pre-wrap">{c.texto}</p>
              </div>
            </li>
          ))}
        </ol>
      )}
      <label htmlFor={`${base}-novo`} className="sr-only">
        Novo comentário
      </label>
      <Textarea
        id={`${base}-novo`}
        rows={2}
        value={texto}
        maxLength={MAX_COMENTARIO}
        placeholder="Escreva um comentário"
        aria-invalid={erro !== null}
        aria-describedby={`${base}-dica${erro ? ` ${base}-erro` : ""}`}
        onChange={(e) => setTexto(e.target.value)}
        onKeyDown={aoTeclar}
      />
      <div className="mt-1 flex items-start justify-between gap-2">
        <p id={`${base}-dica`} className="m-0 text-xs text-texto-fraco">
          Ctrl+Enter envia. O comentário não pode ser editado depois.
        </p>
        <Button tamanho="compacto" onClick={() => void enviar()} disabled={enviando}>
          <MessageSquare aria-hidden="true" focusable="false" size={16} />
          {enviando ? "Enviando…" : "Comentar"}
        </Button>
      </div>
      {erro && (
        <p id={`${base}-erro`} className="mt-1 mb-0 text-sm text-perigo" role="alert">
          {erro}
        </p>
      )}
    </section>
  );
}
