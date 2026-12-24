import { useMemo } from "react";

import { cn } from "../../lib/cn";
import type { Mencionavel } from "../../mesa/api";
import { partirPorMencoes } from "../../mesa/mencoes";
import { Avatar } from "./avatar";
import { Dica } from "./Dica";

/** O que a menção precisa saber da pessoa: nome, @handle e como ela quer ser chamada. */
export type PessoaMencao = Pick<Mencionavel, "nome" | "handle"> & { chamado_como?: string | null | undefined };

const normalizar = (s: string) => s.toLocaleLowerCase("pt-BR");

/**
 * A menção como numa rede social: uma pílula com o @handle em destaque (par `etiqueta-azul` / `sobre-etiqueta-azul`, o
 * mesmo das etiquetas, com contraste AA nas 4 paletas e nos 2 modos). O nome completo vai no `title` e para o leitor de tela.
 */
export function MencaoPilula({ texto, nome, className }: { texto: string; nome?: string | undefined; className?: string }) {
  return (
    <Dica content={nome} className="inline">
      <span
        data-mencao
        className={cn(
          "inline-block rounded-full bg-etiqueta-azul px-1.5 font-semibold text-sobre-etiqueta-azul [overflow-wrap:anywhere]",
          className,
        )}
      >
        {texto}
      </span>
    </Dica>
  );
}

/**
 * Texto livre (relato, descrição, comentário) com cada "@handle" (ou "@Nome", nos textos antigos) de uma pessoa conhecida
 * desenhado como pílula. Só enfeite: quem é avisado nunca depende do texto (o servidor recebe os ids). Quebras de linha
 * do texto são preservadas.
 */
export function TextoComMencoes({
  texto,
  pessoas,
  className,
}: {
  texto: string;
  pessoas: readonly PessoaMencao[];
  className?: string;
}) {
  const { alvos, porAlvo } = useMemo(() => {
    const mapa = new Map<string, PessoaMencao>();
    for (const p of pessoas) {
      mapa.set(normalizar(p.nome), p);
      if (p.handle) mapa.set(normalizar(p.handle), p);
    }
    return { alvos: pessoas.flatMap((p) => (p.handle ? [p.nome, p.handle] : [p.nome])), porAlvo: mapa };
  }, [pessoas]);
  return (
    <p className={cn("m-0 text-sm break-words whitespace-pre-wrap", className)}>
      {partirPorMencoes(texto, alvos).map((t, i) => {
        if (!t.mencao) return <span key={i}>{t.texto}</span>;
        const pessoa = porAlvo.get(normalizar(t.texto.slice(1)));
        return <MencaoPilula key={i} texto={t.texto} nome={pessoa?.nome} />;
      })}
    </p>
  );
}

/**
 * Uma linha da lista do "@": foto, nome (em negrito), como a pessoa prefere ser chamada (quando preencheu) e o @handle
 * em destaque, alinhado à direita. Usada nos autocompletes do comentário, do protocolo e do card novo.
 */
export function OpcaoDePessoa({ pessoa }: { pessoa: Mencionavel }) {
  const chamado = pessoa.chamado_como ?? null;
  return (
    <>
      <Avatar nome={pessoa.nome} usuarioId={pessoa.id} versao={pessoa.avatar_versao} decorativo />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{pessoa.nome}</span>
        {chamado !== null && chamado !== "" && (
          <span className="block truncate text-xs text-texto-fraco">Chamada de {chamado}</span>
        )}
      </span>
      {pessoa.handle !== null && (
        <span className="shrink-0 rounded-full bg-etiqueta-azul px-1.5 font-mono text-xs font-semibold text-sobre-etiqueta-azul">
          @{pessoa.handle}
        </span>
      )}
    </>
  );
}
