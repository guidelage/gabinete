import { useEffect, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { mensagemDeErro } from "../mesa/regras";
import type { ClienteFiscal, Conector } from "./api";

/** O estado real de cada fonte: ativo, aguardando a chave gratuita no Cofre, ou planejado para a Fase 2 (sem dado simulado). */
function Estado({ c }: { c: Conector }) {
  if (c.status_disponibilidade === "ativo") return <Badge variante="sucesso">Ativo</Badge>;
  if (c.status_disponibilidade === "aguardando_chave") return <Badge variante="destaque">Aguardando chave gratuita no Cofre</Badge>;
  return <Badge>Fase 2 · Planejado</Badge>;
}

export function AbaFontes({ cliente }: { cliente: ClienteFiscal }) {
  const [itens, setItens] = useState<Conector[] | null>(null);
  const [cautela, setCautela] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    void cliente.conectores().then((r) => {
      if (!vivo) return;
      if (!r.ok) return setErro(mensagemDeErro(r));
      setItens(r.dados.itens);
      setCautela(r.dados.cautela);
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  return (
    <div className="space-y-4">
      {erro !== null && <Alert variante="perigo">{erro}</Alert>}
      {itens === null && erro === null && (
        <Carregando>
          <Esqueleto className="mb-2 h-16 w-full" />
          <Esqueleto className="h-16 w-full" />
        </Carregando>
      )}
      {cautela !== "" && <Alert variante="neutro">{cautela}</Alert>}
      {itens !== null && (
        <ul className="m-0 grid list-none gap-3 p-0 md:grid-cols-2">
          {itens.map((c) => (
            <li key={c.slug} data-conector={c.slug} className="rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="m-0 font-display text-sm font-bold text-texto">{c.nome}</h3>
                <Estado c={c} />
              </div>
              <p className="m-0 mt-2 text-sm text-texto-fraco">{c.escopo}</p>
              {c.status_disponibilidade === "aguardando_chave" && (
                <p className="m-0 mt-2 text-sm">
                  <a href="#/conexoes" className="font-semibold">
                    Cadastrar a chave em Conexões
                  </a>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
