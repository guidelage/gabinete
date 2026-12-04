import { Bell, BellRing } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "../components/ui/button";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import type { ClienteMesa, EstadoSeguir } from "./api";
import { mensagemDeErro } from "./regras";

interface SeguirCardProps {
  cliente: Pick<ClienteMesa, "seguir" | "definirSeguir">;
  cardId: string;
}

/**
 * "Seguir" o card (migration 0018): quem segue é avisado dos comentários e das mudanças de status. Ser atribuída ao card
 * ou mencionada avisa sempre, mesmo com o card silenciado. O número é de quantas pessoas seguem E ainda veem o card.
 *
 * Botão de alternância (`aria-pressed`). A mudança aparece na hora e volta atrás, com aviso, se o servidor recusar;
 * enquanto a chamada não termina o botão não aceita outro clique (nada de seguir e deixar de seguir em sequência).
 * Vale em card encerrado: o registro pós-entrega continua acompanhável.
 */
export function SeguirCard({ cliente, cardId }: SeguirCardProps) {
  const { avisar } = useAvisos();
  const [estado, setEstado] = useState<EstadoSeguir | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const base = useId();
  const atual = useRef(cardId);
  atual.current = cardId;

  useEffect(() => {
    let vivo = true;
    setEstado(null);
    void cliente.seguir(cardId).then((r) => {
      // Falhou (rede, sessão): o botão simplesmente não aparece; o resto do card segue funcionando.
      if (vivo && r.ok) setEstado(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, cardId]);

  async function alternar() {
    if (estado === null || ocupado) return;
    const antes = estado;
    const quer = !antes.seguindo;
    setOcupado(true);
    setEstado({ seguindo: quer, total: Math.max(0, antes.total + (quer ? 1 : -1)) });
    const r = await cliente.definirSeguir(cardId, quer);
    setOcupado(false);
    if (atual.current !== cardId) return; // trocou de card no meio: a resposta é de outro
    if (!r.ok) {
      setEstado(antes);
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    setEstado(r.dados);
    avisar(r.dados.seguindo ? "Você está seguindo este card" : "Você deixou de seguir este card");
  }

  if (estado === null) return null;
  const Icone = estado.seguindo ? BellRing : Bell;
  return (
    <section aria-labelledby={`${base}-t`} className="mb-4">
      <h3 id={`${base}-t`} className="etiqueta m-0 mb-2 text-texto-fraco">
        Acompanhar
      </h3>
      <Button
        tamanho="compacto"
        // Sempre secundário: o amarelo fica com o botão principal do card ("Salvar alterações"). O estado ligado se vê
        // pelo ícone (sino tocando), pelo texto "Seguindo" e pela borda forte, não pela cor da marca.
        variante="secundaria"
        className={cn("w-full justify-start", estado.seguindo && "border-texto font-semibold")}
        aria-pressed={estado.seguindo}
        aria-describedby={`${base}-d`}
        aria-busy={ocupado}
        onClick={() => void alternar()}
      >
        <Icone aria-hidden="true" focusable="false" size={16} />
        {estado.seguindo ? "Seguindo" : "Seguir"}
        <span className="tabular-nums">({estado.total})</span>
      </Button>
      <p id={`${base}-d`} className="m-0 mt-1 text-xs text-texto-fraco">
        Quem segue recebe os comentários e as mudanças de status. Atribuição e menção chegam sempre.
      </p>
    </section>
  );
}
