import { UserRound } from "lucide-react";
import { useState, type ReactElement } from "react";

import { cn } from "../../lib/cn";
import { iniciais } from "../../mesa/regras";
import { urlDoAvatar } from "../../perfil/api";
import { Dica } from "./Dica";

interface AvatarProps {
  /** Nome completo; sem nome, um ícone neutro ("Sem responsável"). */
  nome: string | null | undefined;
  tamanho?: "pequeno" | "medio" | "grande";
  /** Decorativo quando o nome já está escrito ao lado (o leitor de tela não repete). */
  decorativo?: boolean;
  /** Foto: o id da pessoa e a versão da foto (nulo ou ausente = sem foto, só as iniciais). */
  usuarioId?: string | null | undefined;
  versao?: number | null | undefined;
  className?: string;
}

const MEDIDA = {
  pequeno: "size-6 text-[0.625rem]",
  medio: "size-8 text-xs",
  grande: "size-20 text-2xl",
} as const;
const ICONE = { pequeno: 12, medio: 16, grande: 32 } as const;

/**
 * Círculo com as iniciais; com foto, a foto por cima. `title` com o nome completo; o nome também vai para o leitor de
 * tela (a foto é decorativa: `alt=""`).
 *
 * A foto é `<img src="/pessoas/{id}/avatar?v=N">`, na mesma origem (a CSP `img-src 'self'` não muda; nada de blob: nem
 * data:). A versão `N` está na URL: foto nova é URL nova, então o cache da anterior nunca aparece. As iniciais ficam
 * por baixo enquanto a foto carrega e voltam sozinhas se a foto falhar (404, rede, sessão vencida).
 */
export function Avatar({ nome, tamanho = "pequeno", decorativo = false, usuarioId, versao, className }: AvatarProps) {
  // A URL cuja foto já carregou, e a que falhou: guardar a URL (e não um booleano) faz a troca de versão recomeçar do zero.
  const [carregada, setCarregada] = useState<string | null>(null);
  const [falhou, setFalhou] = useState<string | null>(null);
  const medida = MEDIDA[tamanho];
  // Decorativo tem o nome escrito ao lado: a dica (e o segundo balão sobre ele) só no avatar que fala sozinho.
  const comDica = (no: ReactElement<{ "aria-describedby"?: string }>, texto: string) =>
    decorativo ? no : <Dica content={texto}>{no}</Dica>;
  if (!nome) {
    return comDica(
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-full border border-dashed border-borda-cartao text-texto-fraco",
          medida,
          className,
        )}
      >
        <UserRound aria-hidden="true" focusable="false" size={ICONE[tamanho]} />
        {!decorativo && <span className="sr-only">Sem responsável</span>}
      </span>,
      "Sem responsável",
    );
  }
  const url = usuarioId && versao ? urlDoAvatar(usuarioId, versao) : null;
  const comFoto = url !== null && falhou !== url;
  const pronta = comFoto && carregada === url;
  return comDica(
    <span
      aria-hidden={decorativo ? "true" : undefined}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-avatar bg-avatar font-bold tracking-wide text-sobre-avatar select-none",
        medida,
        className,
      )}
    >
      {/* As iniciais só somem ao fim do fade da foto (a visibilidade muda depois de 120 ms): sem um círculo vazio no meio. */}
      <span
        aria-hidden="true"
        className={cn("transition-[visibility] duration-0 delay-120 motion-reduce:delay-0", pronta && "invisible")}
      >
        {iniciais(nome)}
      </span>
      {comFoto && (
        <img
          key={url}
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setCarregada(url)}
          onError={() => setFalhou(url)}
          className={cn(
            "absolute inset-0 size-full object-cover transition-opacity duration-120 motion-reduce:transition-none",
            pronta ? "opacity-100" : "opacity-0",
          )}
        />
      )}
      {!decorativo && <span className="sr-only">{nome}</span>}
    </span>,
    nome,
  );
}
