import { useCallback, useEffect, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import type { Area, Card, ClienteMesa, Falha } from "./api";
import { DetalheCard } from "./DetalheCard";
import { ItemCard } from "./ItemCard";
import { mensagemDeErro } from "./regras";

interface MinhaFilaProps {
  cliente: ClienteMesa;
  usuarioId: string;
}

/** Os cards abertos em que a pessoa é responsável (GET /mesa/minha-fila), com o status de cada um. */
export function MinhaFila({ cliente, usuarioId }: MinhaFilaProps) {
  const [itens, setItens] = useState<Card[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [areas, setAreas] = useState<Area[]>([]);
  const [aberto, setAberto] = useState<string | null>(null);

  const carregar = useCallback(
    async (continuar: string | null) => {
      setCarregando(true);
      const r = await cliente.minhaFila(continuar);
      setCarregando(false);
      if (!r.ok) {
        setFalha(r);
        return;
      }
      setFalha(null);
      setItens((atual) => (continuar && atual ? [...atual, ...r.dados.itens] : r.dados.itens));
      setCursor(r.dados.proximo_cursor);
    },
    [cliente],
  );

  useEffect(() => {
    void carregar(null);
    void cliente.areas().then((r) => {
      if (r.ok) setAreas(r.dados);
    });
  }, [carregar, cliente]);

  return (
    <section aria-labelledby="t-fila" aria-busy={carregando}>
      <p className="etiqueta m-0 text-texto-fraco">Mesa</p>
      <h1 id="t-fila" className="m-0 mb-6 text-2xl font-bold">
        Minha fila{" "}
        {itens !== null && (
          <span className="etiqueta tabular-nums text-texto-fraco">
            {itens.length}
            {cursor ? "+" : ""}
          </span>
        )}
      </h1>
      {falha && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
      {itens !== null && itens.length === 0 && !falha && (
        <Alert>Nenhum card aberto com você como responsável.</Alert>
      )}
      {itens !== null && itens.length > 0 && (
        <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2 lg:grid-cols-3">
          {itens.map((c) => (
            <li key={c.id}>
              <ItemCard card={c} nomeResponsavel="Você" mostrarStatus aoAbrir={(card) => setAberto(card.id)} />
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <Button className="mt-4" variante="fantasma" disabled={carregando} onClick={() => void carregar(cursor)}>
          Carregar mais
        </Button>
      )}
      {aberto !== null && (
        <DetalheCard
          cliente={cliente}
          cardId={aberto}
          areas={areas}
          usuarioId={usuarioId}
          aoFechar={() => setAberto(null)}
          aoMudar={() => void carregar(null)}
        />
      )}
    </section>
  );
}
