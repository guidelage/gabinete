import { X } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { Seletor } from "../components/ui/seletor";
import type { ClienteMesa, Etiqueta, EtiquetaCard } from "./api";
import { EtiquetaPilula } from "./EtiquetaPilula";
import { mensagemDeErro } from "./regras";
import { Dica } from "../components/ui/Dica";

export const MAX_ETIQUETAS_POR_CARD = 10;

interface EtiquetasCardProps {
  cliente: ClienteMesa;
  cardId: string;
  areaId: string;
  /** As do card, como vieram no detalhe (a tela troca a lista inteira a cada marcação, sem recarregar o card). */
  iniciais: EtiquetaCard[];
  /** Quem escreve na área aplica e remove; quem só vê, só lê. */
  podeEditar: boolean;
  aoMudar: () => void;
}

/**
 * Etiquetas do card (migration 0015). Aplicar é um `Seletor` com as etiquetas ATIVAS da área e do gabinete que o
 * card ainda não tem: escolher já aplica. Remover é um botão por etiqueta ("Remover etiqueta: …"), também para a
 * desativada (que continua no card até alguém tirar). Grava em tabela própria: não toca no rascunho do card.
 */
export function EtiquetasCard({ cliente, cardId, areaId, iniciais, podeEditar, aoMudar }: EtiquetasCardProps) {
  const base = useId();
  const [lista, setLista] = useState<EtiquetaCard[]>(iniciais);
  const [catalogo, setCatalogo] = useState<Etiqueta[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    if (!podeEditar) return;
    let vivo = true;
    void cliente.etiquetas(areaId).then((r) => {
      if (vivo && r.ok) setCatalogo(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, areaId, podeEditar]);

  const disponiveis = catalogo.filter((e) => e.ativa && !lista.some((x) => x.id === e.id));
  const cheio = lista.length >= MAX_ETIQUETAS_POR_CARD;

  async function aplicar(etiquetaId: string) {
    if (!etiquetaId || ocupado) return;
    setOcupado(true);
    setErro(null);
    const r = await cliente.aplicarEtiqueta(cardId, etiquetaId);
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    setLista(r.dados);
    aoMudar();
  }

  async function remover(e: EtiquetaCard) {
    setOcupado(true);
    setErro(null);
    const r = await cliente.removerEtiqueta(cardId, e.id);
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    setLista((atual) => atual.filter((x) => x.id !== e.id));
    aoMudar();
  }

  return (
    <section aria-labelledby={`${base}-t`}>
      <h3 id={`${base}-t`} className="etiqueta m-0 mb-2 text-texto-fraco">
        Etiquetas
      </h3>
      {lista.length === 0 && <p className="m-0 mb-2 text-sm text-texto-fraco">Nenhuma etiqueta.</p>}
      {lista.length > 0 && (
        <ul className="m-0 mb-2 flex list-none flex-wrap gap-1.5 p-0">
          {lista.map((e) => (
            <li key={e.id} className="min-w-0">
              <EtiquetaPilula etiqueta={e} className={podeEditar ? "pr-0.5" : undefined}>
                {podeEditar && (
                  <Dica content="Remover etiqueta">
                    <button
                      type="button"
                      aria-label={`Remover etiqueta: ${e.nome}`}
                      disabled={ocupado}
                      onClick={() => void remover(e)}
                      className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent text-current transicao hover:bg-superficie"
                    >
                      <X aria-hidden="true" focusable="false" size={12} />
                    </button>
                  </Dica>
                )}
              </EtiquetaPilula>
            </li>
          ))}
        </ul>
      )}
      {podeEditar && (
        <div className="max-w-xs">
          <label htmlFor={`${base}-nova`} className="sr-only">
            Adicionar etiqueta
          </label>
          <Seletor
            id={`${base}-nova`}
            value=""
            disabled={ocupado || cheio || disponiveis.length === 0}
            aria-describedby={erro ? `${base}-erro` : undefined}
            className="h-9 text-sm"
            aoMudar={(escolha) => void aplicar(escolha)}
          >
            <option value="">
              {cheio
                ? `Máximo de ${MAX_ETIQUETAS_POR_CARD} etiquetas`
                : disponiveis.length === 0
                  ? "Nenhuma etiqueta para adicionar"
                  : "Adicionar etiqueta…"}
            </option>
            {disponiveis.map((e) => (
              <option key={e.id} value={e.id}>
                {e.nome}
                {e.area_id === null ? " (gabinete)" : ""}
              </option>
            ))}
          </Seletor>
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
