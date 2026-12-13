import { X } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { MencaoPilula } from "../components/ui/mencao";
import { Input } from "../components/ui/input";
import { marca, type PessoaMarcavel } from "./fluxo";

const sem = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");

interface Props {
  rotulo: string;
  pessoas: readonly PessoaMarcavel[];
  selecionadas: readonly string[];
  max: number;
  aoMudar: (ids: string[]) => void;
  desabilitado?: boolean;
}

/**
 * Marcação de pessoas por @handle ou nome (regra de produto): quem será avisado ou virará responsável aparece SEMPRE com a
 * marca (`@ana`), nunca só por id. A busca aceita "@ana" ou "Ana"; só vão ao servidor os ids.
 */
export function SeletorDePessoas({ rotulo, pessoas, selecionadas, max, aoMudar, desabilitado = false }: Props) {
  const id = useId();
  const [busca, setBusca] = useState("");
  const escolhidas = useMemo(() => selecionadas.map((s) => pessoas.find((p) => p.id === s)).filter((p): p is PessoaMarcavel => p !== undefined), [pessoas, selecionadas]);
  const q = sem(busca.replace(/^@/, "").trim());
  const sugestoes = useMemo(
    () =>
      q === ""
        ? []
        : pessoas.filter((p) => !selecionadas.includes(p.id) && (sem(p.nome).includes(q) || sem(p.handle ?? "").includes(q))).slice(0, 6),
    [pessoas, q, selecionadas],
  );
  const cheio = selecionadas.length >= max;

  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold">
        {rotulo}
      </label>
      {escolhidas.length > 0 && (
        <ul aria-label="Pessoas marcadas" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {escolhidas.map((p) => (
            <li key={p.id} className="inline-flex items-center gap-1">
              <MencaoPilula texto={marca(p)} nome={p.nome} />
              {!desabilitado && (
                <button
                  type="button"
                  aria-label={`Tirar ${marca(p)}`}
                  onClick={() => aoMudar(selecionadas.filter((x) => x !== p.id))}
                  className="inline-flex size-5 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-texto-fraco active:scale-90 [@media(any-hover:hover)]:hover:text-perigo focus-visible:outline-2 focus-visible:outline-foco"
                >
                  <X aria-hidden="true" focusable="false" size={12} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!desabilitado && (
        <>
          <Input
            id={id}
            value={busca}
            disabled={cheio}
            placeholder={cheio ? `Máximo de ${max} pessoas` : "Digite @ ou o nome"}
            autoComplete="off"
            onChange={(e) => setBusca(e.target.value)}
          />
          {sugestoes.length > 0 && (
            <ul aria-label="Sugestões de pessoas" className="m-0 grid list-none gap-0.5 rounded-campo border border-borda-campo bg-superficie p-1">
              {sugestoes.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => {
                      aoMudar([...selecionadas, p.id]);
                      setBusca("");
                    }}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-campo border-0 bg-transparent px-2 py-1.5 text-left text-sm text-texto transicao active:scale-[0.98] [@media(any-hover:hover)]:hover:bg-selecao focus-visible:outline-2 focus-visible:outline-foco"
                  >
                    <span className="truncate font-semibold">{p.nome}</span>
                    {p.handle && <span className="shrink-0 text-xs text-texto-fraco">@{p.handle}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
