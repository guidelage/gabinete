import { MessageSquare } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";

import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/campos";
import { Carregando, EsqueletoTexto } from "../components/ui/esqueleto";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import type { ClienteMesa, Comentario, Mencionavel } from "./api";
import {
  MAX_MENCOES,
  alvoDaMencao,
  filtrarMencionaveis,
  gatilhoDeMencao,
  idsMencionados,
  inserirMencao,
  partirPorMencoes,
  totalMencionado,
} from "./mencoes";
import { dataHora, mensagemDeErro } from "./regras";

export const MAX_COMENTARIO = 2000;

interface ComentariosCardProps {
  cliente: ClienteMesa;
  cardId: string;
  /** Quem está logado: não aparece na lista de @ (mencionar a si mesma não avisa ninguém) e seu nome também é destacado. */
  usuarioId?: string;
  usuarioNome?: string | undefined;
  /** O @handle de quem está logado: o destaque o reconhece nos comentários de outras pessoas. */
  usuarioHandle?: string | undefined;
  /** Depois de comentar: a lista de trás atualiza a contagem. Não recarrega o card, então o rascunho não se perde. */
  aoMudar: () => void;
}

/**
 * Comentários do card (migrations 0014 e 0018). Comenta quem vê o card, também encerrado. O comentário não se edita nem
 * se apaga. Envia pelo botão ou por Ctrl+Enter (Cmd+Enter no Mac), mesmo com a lista de @ aberta; Enter sozinho quebra a
 * linha (e, com a lista aberta, escolhe a pessoa).
 *
 * @menções: digitar `@` no começo, depois de espaço ou de abre-parêntese abre uma lista abaixo do campo com quem VÊ o card
 * (o servidor só devolve essas pessoas). O campo é um combobox ARIA 1.2 (`aria-activedescendant`, o foco não sai dele):
 * setas movem, Enter ou Tab escolhem, Esc fecha só a lista. O nome pode ter espaço ("@Ana Paula"): a lista continua
 * filtrando enquanto se digita. Quem é avisado nunca sai do texto: vai o id de quem foi escolhido na lista e cujo "@Nome"
 * ainda está escrito na hora de publicar. O servidor limpa a lista e nunca a devolve.
 *
 * O campo fica DENTRO do formulário do card: nada aqui envia o formulário nem mexe no rascunho dele.
 */
export function ComentariosCard({ cliente, cardId, usuarioId, usuarioNome, usuarioHandle, aoMudar }: ComentariosCardProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const campo = useRef<HTMLTextAreaElement>(null);
  const cursorDepois = useRef<number | null>(null);
  const [lista, setLista] = useState<Comentario[] | null>(null);
  const [texto, setTexto] = useState("");
  const [cursor, setCursor] = useState(0);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [mencionaveis, setMencionaveis] = useState<Mencionavel[]>([]);
  const [escolhidos, setEscolhidos] = useState<Mencionavel[]>([]);
  const [ativo, setAtivo] = useState(0);
  const [fechadoEm, setFechadoEm] = useState<number | null>(null);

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

  // A lista de quem pode ser mencionado vem uma vez por card. Se falhar, comentar continua igual, só sem o autocomplete.
  useEffect(() => {
    let vivo = true;
    setMencionaveis([]);
    setEscolhidos([]);
    void cliente.mencionaveis(cardId).then((r) => {
      if (vivo && r.ok) setMencionaveis(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, cardId]);

  // O que o destaque conhece: nomes (comentários antigos, "@Nome") e handles (os novos) de quem pode ser mencionado, de
  // quem comentou e da própria pessoa (a lista de @ não a traz).
  const alvos = useMemo(
    () => [
      ...mencionaveis.flatMap((p) => (p.handle !== null ? [p.nome, p.handle] : [p.nome])),
      ...(lista ?? []).map((c) => c.autor_nome),
      ...(usuarioNome ? [usuarioNome] : []),
      ...(usuarioHandle ? [usuarioHandle] : []),
    ],
    [mencionaveis, lista, usuarioNome, usuarioHandle],
  );

  const gatilho = gatilhoDeMencao(texto, cursor);
  // No máximo 200 pessoas: filtrar a cada tecla é barato.
  const sugestoes = gatilho !== null ? filtrarMencionaveis(mencionaveis, gatilho.consulta, usuarioId) : [];
  const listaAberta = gatilho !== null && gatilho.inicio !== fechadoEm && sugestoes.length > 0;
  const semResultado =
    gatilho !== null && gatilho.inicio !== fechadoEm && sugestoes.length === 0 && gatilho.consulta !== "" && mencionaveis.length > 0 && !gatilho.consulta.includes(" ");
  const indice = Math.min(ativo, Math.max(sugestoes.length - 1, 0));

  // Depois de escolher, o cursor vai para depois do "@Nome " (o React só atualiza o valor do campo no commit).
  useLayoutEffect(() => {
    const pos = cursorDepois.current;
    const el = campo.current;
    if (pos === null || el === null) return;
    cursorDepois.current = null;
    el.setSelectionRange(pos, pos);
    setCursor(pos);
  }, [texto]);

  function lerCursor(e: SyntheticEvent<HTMLTextAreaElement>) {
    setCursor(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
  }

  function aoMudarTexto(e: ChangeEvent<HTMLTextAreaElement>) {
    const valor = e.target.value;
    const pos = e.target.selectionStart ?? valor.length;
    setTexto(valor);
    setCursor(pos);
    setAtivo(0);
    const g = gatilhoDeMencao(valor, pos);
    if (g === null || g.consulta === "") setFechadoEm(null); // um "@" novo reabre a lista que o Esc fechou
  }

  function escolher(p: Mencionavel | undefined) {
    if (!p || gatilho === null) return;
    const jaConta = escolhidos.some((x) => x.id === p.id) && totalMencionado(texto, [p]) > 0;
    if (!jaConta && totalMencionado(texto, escolhidos) >= MAX_MENCOES) {
      setErro(`Um comentário menciona no máximo ${MAX_MENCOES} pessoas.`);
      setFechadoEm(gatilho.inicio);
      return;
    }
    const novo = inserirMencao(texto, gatilho, cursor, alvoDaMencao(p));
    cursorDepois.current = novo.cursor;
    setErro(null);
    setTexto(novo.texto);
    setEscolhidos((atual) => (atual.some((x) => x.id === p.id) ? atual : [...atual, p]));
    setAtivo(0);
    // O alvo escolhido fica logo depois do "@" (e, no nome, tem espaço): sem isso, a lista reabriria sobre o próprio "@alvo ".
    setFechadoEm(gatilho.inicio);
    campo.current?.focus();
  }

  async function enviar() {
    if (enviando) return;
    if (!texto.trim()) {
      setErro("Escreva o comentário antes de enviar.");
      return;
    }
    setEnviando(true);
    setErro(null);
    const ids = idsMencionados(texto, escolhidos);
    const r = ids.length > 0 ? await cliente.comentar(cardId, texto, ids) : await cliente.comentar(cardId, texto);
    setEnviando(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    setLista((atual) => [...(atual ?? []), r.dados]);
    setTexto("");
    setCursor(0);
    setEscolhidos([]);
    setFechadoEm(null);
    avisar("Comentário publicado");
    aoMudar();
  }

  function aoTeclar(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return; // teclado de IME (acento composto, japonês): Enter e setas são dele
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault(); // nem quebra a linha nem envia o formulário do card
      void enviar();
      return;
    }
    if (!listaAberta) return;
    const n = sugestoes.length;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setAtivo((indice + 1) % n);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setAtivo((indice - 1 + n) % n);
    } else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
      e.preventDefault();
      escolher(sugestoes[indice]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // dentro do <dialog> do card, o Esc fecha só a lista, não a gaveta
      if (gatilho !== null) setFechadoEm(gatilho.inicio);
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
                <p className="m-0 text-sm break-words whitespace-pre-wrap">
                  {partirPorMencoes(c.texto, alvos).map((t, i) =>
                    t.mencao ? (
                      <span key={i} data-mencao className="rounded-campo bg-trilho px-0.5 font-semibold">
                        {t.texto}
                      </span>
                    ) : (
                      <span key={i}>{t.texto}</span>
                    ),
                  )}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}
      <label htmlFor={`${base}-novo`} className="sr-only">
        Novo comentário
      </label>
      <Textarea
        ref={campo}
        id={`${base}-novo`}
        rows={2}
        value={texto}
        maxLength={MAX_COMENTARIO}
        placeholder="Escreva um comentário"
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={listaAberta}
        aria-controls={listaAberta ? `${base}-lista` : undefined}
        aria-activedescendant={listaAberta ? `${base}-op-${indice}` : undefined}
        aria-invalid={erro !== null}
        aria-describedby={`${base}-dica${erro ? ` ${base}-erro` : ""}`}
        onChange={aoMudarTexto}
        onKeyDown={aoTeclar}
        onKeyUp={lerCursor}
        onClick={lerCursor}
        onSelect={lerCursor}
      />
      {listaAberta && (
        <ul
          id={`${base}-lista`}
          role="listbox"
          aria-label="Pessoas que veem este card"
          className="surge-popover m-0 mt-1 max-h-48 list-none overflow-y-auto rounded-painel border border-borda-cartao bg-superficie p-1 text-texto shadow-cartao-alta"
        >
          {sugestoes.map((p, i) => (
            <li
              key={p.id}
              id={`${base}-op-${i}`}
              role="option"
              aria-selected={i === indice}
              // mousedown não tira o foco do campo antes do clique chegar
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => setAtivo(i)}
              onClick={() => escolher(p)}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-campo border border-transparent px-2 py-1.5 text-sm",
                i === indice && "border-borda-campo bg-trilho",
              )}
            >
              <Avatar nome={p.nome} usuarioId={p.id} versao={p.avatar_versao} decorativo />
              <span className="min-w-0 flex-1 truncate">{p.nome}</span>
              {p.handle !== null && <span className="shrink-0 font-mono text-xs text-texto-fraco">@{p.handle}</span>}
            </li>
          ))}
        </ul>
      )}
      {semResultado && <p className="m-0 mt-1 text-sm text-texto-fraco">Ninguém com esse nome ou @handle vê este card.</p>}
      <p role="status" className="sr-only">
        {listaAberta ? `${sugestoes.length} ${sugestoes.length === 1 ? "pessoa" : "pessoas"}. Use as setas e Enter para escolher.` : ""}
      </p>
      <div className="mt-1 flex items-start justify-between gap-2">
        <p id={`${base}-dica`} className="m-0 text-xs text-texto-fraco">
          Ctrl+Enter envia. Digite @ e o nome ou o @handle para avisar quem vê este card. O comentário não pode ser editado depois.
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
