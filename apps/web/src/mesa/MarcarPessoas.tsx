import { X } from "lucide-react";

import { Avatar } from "../components/ui/avatar";
import { Combobox } from "../components/ui/combobox";
import type { Mencionavel, Resultado } from "./api";

export const MAX_MARCADAS = 20;

interface MarcarPessoasProps {
  id: string;
  /** Quem a equipe pode marcar neste card. */
  pessoas: readonly Mencionavel[];
  marcadas: readonly Mencionavel[];
  aoMudar: (marcadas: Mencionavel[]) => void;
  /** Quem não entra na lista (o responsável, a própria pessoa). */
  excluir?: readonly string[];
  desabilitado?: boolean;
}

/** Junta uma pessoa às marcadas (sem repetir, até 20). Também é o que o "@" da descrição chama. */
export function marcarPessoa(marcadas: readonly Mencionavel[], p: Mencionavel): Mencionavel[] {
  return marcadas.some((x) => x.id === p.id) || marcadas.length >= MAX_MARCADAS ? [...marcadas] : [...marcadas, p];
}

/**
 * Várias pessoas num card: um seletor pesquisável (por nome ou @handle) que acrescenta uma por vez e a lista das já
 * marcadas, cada uma com o botão de tirar. A mesma lista recebe quem for marcado digitando "@" na descrição.
 */
export function MarcarPessoas({ id, pessoas, marcadas, aoMudar, excluir = [], desabilitado = false }: MarcarPessoasProps) {
  const livres = pessoas.filter((p) => !marcadas.some((m) => m.id === p.id) && !excluir.includes(p.id));
  return (
    <div>
      <Combobox
        id={id}
        valor=""
        placeholder={marcadas.length >= MAX_MARCADAS ? "Limite de 20 pessoas" : "Marcar pessoa…"}
        buscaPlaceholder="Nome ou @handle…"
        vazio="Ninguém mais para marcar."
        desabilitado={desabilitado || marcadas.length >= MAX_MARCADAS}
        opcoes={livres.map((p) => ({
          valor: p.id,
          rotulo: p.handle ? `${p.nome} @${p.handle}` : p.nome,
          avatar: p.nome,
          avatarId: p.id,
          avatarVersao: p.avatar_versao,
          palavras: `${p.handle ?? ""} ${p.chamado_como ?? ""}`,
        }))}
        aoMudar={(v) => {
          const p = livres.find((x) => x.id === v);
          if (p) aoMudar(marcarPessoa(marcadas, p));
        }}
      />
      {marcadas.length > 0 && (
        <ul aria-label="Pessoas marcadas" className="m-0 mt-2 flex list-none flex-wrap gap-1.5 p-0">
          {marcadas.map((p) => (
            <li
              key={p.id}
              className="inline-flex items-center gap-1.5 rounded-full border border-borda-cartao bg-etiqueta-azul py-0.5 pr-1 pl-1 text-xs text-sobre-etiqueta-azul"
            >
              <Avatar nome={p.nome} usuarioId={p.id} versao={p.avatar_versao} decorativo />
              <span className="font-semibold">{p.nome}</span>
              {p.handle && <span className="font-mono">@{p.handle}</span>}
              <button
                type="button"
                disabled={desabilitado}
                aria-label={`Tirar ${p.nome}`}
                onClick={() => aoMudar(marcadas.filter((m) => m.id !== p.id))}
                className="inline-flex size-5 items-center justify-center rounded-full hover:bg-trilho focus-visible:outline-2 focus-visible:outline-foco"
              >
                <X aria-hidden="true" focusable="false" size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** O membro da área no formato da lista do "@". */
export const membroComoMencionavel = (m: {
  id: string;
  nome: string;
  avatar_versao: number | null;
  handle?: string | null | undefined;
}): Mencionavel => ({ id: m.id, nome: m.nome, avatar_versao: m.avatar_versao, handle: m.handle ?? null });

/**
 * Concede o acesso (convite) a cada pessoa marcada, uma de cada vez. Cada convite avisa a pessoa no Sininho. Devolve
 * quantas falharam (card restrito, pessoa que já tem acesso ou que a API não enxerga): o card em si já foi salvo.
 */
export async function convidarMarcadas(
  convidar: (cardId: string, alvo: { usuario_id: string }) => Promise<Resultado<unknown>>,
  cardId: string,
  marcadas: readonly Mencionavel[],
): Promise<{ feitos: number; falhas: number }> {
  let feitos = 0;
  let falhas = 0;
  for (const p of marcadas) {
    const r = await convidar(cardId, { usuario_id: p.id });
    // 409: a pessoa já foi convidada antes, o que também resolve.
    if (r.ok || r.status === 409) feitos += 1;
    else falhas += 1;
  }
  return { feitos, falhas };
}
