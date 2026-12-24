import { ExternalLink, Link2, Plus, X } from "lucide-react";
import { useEffect, useId, useState, type KeyboardEvent } from "react";

import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import type { ClienteMesa, LinkCard } from "./api";
import { mensagemDeErro, urlSegura } from "./regras";
import { Dica } from "../components/ui/Dica";

export const MAX_TITULO_LINK = 120;
export const MAX_LINKS = 50;

interface LinksCardProps {
  cliente: ClienteMesa;
  cardId: string;
  /** Quem escreve na área inclui e remove; quem só vê, só abre. */
  podeEditar: boolean;
  aoMudar: () => void;
}

/**
 * Links do card (migration 0014): pasta ou documento do Google Drive e outras referências, sem storage de arquivo.
 * Só https, sem credenciais nem espaços (banco, API e esta tela conferem). O domínio aparece ao lado do título, para a
 * pessoa ver para onde vai antes de clicar; abre em nova aba sem dar acesso a esta janela (noopener noreferrer).
 * Os campos ficam DENTRO do formulário do card: Enter inclui o link e não envia o formulário.
 */
export function LinksCard({ cliente, cardId, podeEditar, aoMudar }: LinksCardProps) {
  const base = useId();
  const [lista, setLista] = useState<LinkCard[] | null>(null);
  const [titulo, setTitulo] = useState("");
  const [url, setUrl] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    let vivo = true;
    void cliente.links(cardId).then((r) => {
      if (!vivo) return;
      if (r.ok) setLista(r.dados);
      else setErro(mensagemDeErro(r));
    });
    return () => {
      vivo = false;
    };
  }, [cliente, cardId]);

  async function incluir() {
    if (ocupado) return;
    const t = titulo.trim();
    const u = url.trim();
    if (!t || /\p{Cc}/u.test(t)) {
      setErro("Dê um título ao link.");
      return;
    }
    if (!u.startsWith("https://") || /[\s\\]/u.test(u) || urlSegura(u) === null) {
      setErro("O link precisa começar com https://, ter um endereço e não ter usuário, senha nem espaços.");
      return;
    }
    if ((lista?.length ?? 0) >= MAX_LINKS) {
      setErro(`Este card já tem ${MAX_LINKS} links, o máximo.`);
      return;
    }
    setOcupado(true);
    setErro(null);
    const r = await cliente.incluirLink(cardId, { titulo: t, url: u });
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    setLista((atual) => [...(atual ?? []), r.dados]);
    setTitulo("");
    setUrl("");
    aoMudar();
  }

  async function remover(link: LinkCard) {
    setOcupado(true);
    setErro(null);
    const r = await cliente.removerLink(cardId, link.id);
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    setLista((atual) => (atual ?? []).filter((l) => l.id !== link.id));
    aoMudar();
  }

  function aoTeclar(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      void incluir();
    }
  }

  return (
    <section aria-labelledby={`${base}-t`}>
      <h3 id={`${base}-t`} className="etiqueta m-0 mb-2 flex items-center gap-2 text-texto-fraco">
        Links
        {lista !== null && lista.length > 0 && <span className="tabular-nums">{lista.length}</span>}
      </h3>
      {lista !== null && lista.length === 0 && <p className="m-0 mb-2 text-sm text-texto-fraco">Nenhum link.</p>}
      {lista !== null && lista.length > 0 && (
        <ul className="m-0 mb-3 list-none p-0">
          {lista.map((l) => {
            const href = urlSegura(l.url);
            return (
              <li key={l.id} className="flex items-center gap-2 border-b border-borda py-1.5 last:border-b-0">
                <Link2 aria-hidden="true" focusable="false" size={14} className="shrink-0 text-texto-fraco" />
                <span className="min-w-0 flex-1 text-sm">
                  {href ? (
                    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1">
                      <span className="truncate">{l.titulo}</span>
                      <ExternalLink aria-hidden="true" focusable="false" size={12} />
                      <span className="sr-only"> (abre em nova aba)</span>
                    </a>
                  ) : (
                    <span>{l.titulo}</span>
                  )}{" "}
                  <span className="text-xs text-texto-fraco">{l.dominio}</span>
                </span>
                {podeEditar && (
                  <Dica content="Remover link">
                    <button
                      type="button"
                      aria-label={`Remover link: ${l.titulo}`}
                      disabled={ocupado}
                      onClick={() => void remover(l)}
                      className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-transparent text-texto-fraco transicao hover:border-borda-campo hover:text-perigo"
                    >
                      <X aria-hidden="true" focusable="false" size={14} />
                    </button>
                  </Dica>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {podeEditar && (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]">
          <div>
            <label htmlFor={`${base}-titulo`} className="sr-only">
              Título do link
            </label>
            <Input
              id={`${base}-titulo`}
              value={titulo}
              maxLength={MAX_TITULO_LINK}
              placeholder="Título (ex.: Pasta no Drive)"
              onChange={(e) => setTitulo(e.target.value)}
              onKeyDown={aoTeclar}
            />
          </div>
          <div>
            <label htmlFor={`${base}-url`} className="sr-only">
              Endereço do link (https)
            </label>
            <Input
              id={`${base}-url`}
              type="url"
              inputMode="url"
              value={url}
              maxLength={2000}
              placeholder="https://drive.google.com/…"
              aria-invalid={erro !== null}
              aria-describedby={erro ? `${base}-erro` : undefined}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={aoTeclar}
            />
          </div>
          <Button onClick={() => void incluir()} disabled={ocupado}>
            <Plus aria-hidden="true" focusable="false" size={16} />
            Adicionar link
          </Button>
        </div>
      )}
      {erro && (
        <p id={`${base}-erro`} className="mt-1 mb-0 text-sm text-perigo" role="alert">
          {erro}
        </p>
      )}
    </section>
  );
}
