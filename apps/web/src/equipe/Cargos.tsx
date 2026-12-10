import { useCallback, useEffect, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { cn } from "../lib/cn";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import type { AcessoAoModulo, CatalogoDeCargos, ClienteEquipe, NivelCatalogo } from "./api";
import { NOME_DO_NIVEL } from "./Organograma";

/** Quantas das três barras acendem (só vê, cria e edita, aprova e gere) e o texto que o leitor de tela lê. */
export const ACESSO: Record<AcessoAoModulo, { barras: 0 | 1 | 2 | 3; texto: string }> = {
  nenhum: { barras: 0, texto: "sem acesso" },
  so_ve: { barras: 1, texto: "só vê" },
  cria_edita: { barras: 2, texto: "cria e edita" },
  gere_aprova: { barras: 3, texto: "aprova e gere" },
};

export function BarrasDeAcesso({ acesso }: { acesso: AcessoAoModulo }) {
  const { barras } = ACESSO[acesso];
  return (
    <span aria-hidden="true" data-acesso={acesso} className="inline-flex items-end gap-0.5">
      {[1, 2, 3].map((n) => (
        <span key={n} className={cn("w-1 rounded-sm", n === 1 ? "h-2" : n === 2 ? "h-3" : "h-4", n <= barras ? "bg-texto" : "bg-borda-campo")} />
      ))}
    </span>
  );
}

function Kpi({ rotulo, valor, apoio }: { rotulo: string; valor: number; apoio: string }) {
  return (
    <div className="flex flex-col justify-between rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <span className="etiqueta text-texto-fraco">{rotulo}</span>
      <span className="mt-3 font-display text-3xl leading-none font-extrabold tabular-nums text-texto">{valor.toLocaleString("pt-BR")}</span>
      <span className="mt-2 text-xs text-texto-fraco">{apoio}</span>
    </div>
  );
}

function CartaoDeCargo({ n }: { n: NivelCatalogo }) {
  const especial = n.nivel === "ESP_AUDITORIA" || n.nivel === "ESP_ADMIN";
  return (
    <article data-cargo={n.nivel} className="flex flex-col rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="m-0 flex items-center gap-2">
            <span className="rounded-pilula border border-borda-campo bg-trilho px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-texto">
              {especial ? "Especial" : n.nivel}
            </span>
            <span className="etiqueta text-texto-fraco">{NOME_DO_NIVEL[n.nivel]}</span>
          </p>
          <h3 className="m-0 mt-1.5 font-display text-base font-bold tracking-tight text-texto">{n.nome}</h3>
        </div>
        <p className="m-0 shrink-0 text-right">
          <span className="block font-display text-2xl leading-none font-extrabold tabular-nums text-texto">{n.membros}</span>
          <span className="text-xs text-texto-fraco">{n.membros === 1 ? "pessoa" : "pessoas"}</span>
        </p>
      </header>
      <p className="m-0 mt-2 text-sm text-texto-fraco">{n.descricao}</p>
      <p className="m-0 mt-2 text-sm text-texto">
        <span className="etiqueta mr-1.5 text-texto-fraco">Vê</span>
        {n.escopo}
      </p>
      <ul aria-label={`Acesso por módulo: ${n.nome}`} className="m-0 mt-3 flex list-none flex-wrap gap-1.5 p-0">
        {n.capacidades.map((c) => (
          <li
            key={c.modulo}
            data-modulo={c.modulo}
            className="inline-flex items-center gap-2 rounded-pilula border border-borda-cartao bg-superficie py-1 pr-2.5 pl-3 text-xs text-texto"
          >
            <span className="font-semibold">{c.rotulo}</span>
            <BarrasDeAcesso acesso={c.acesso} />
            <span className="sr-only">: {ACESSO[c.acesso].texto}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}

export interface CargosProps {
  cliente: ClienteEquipe;
}

/**
 * Aba "Cargos": o catálogo dos níveis do gabinete (N1 a N4 e os perfis especiais), com o escopo de cada um, quantas pessoas
 * estão nele e o que cada nível faz em cada módulo (só vê, cria e edita, aprova e gere). A matriz vem do servidor, que a
 * deriva dos papéis e das regras reais do banco: esta tela só mostra, nunca concede nada.
 */
export function Cargos({ cliente }: CargosProps) {
  const [dados, setDados] = useState<CatalogoDeCargos | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);

  const carregar = useCallback(async () => {
    const r = await cliente.cargos();
    if (r.ok) {
      setDados(r.dados);
      setFalha(null);
    } else setFalha(r);
  }, [cliente]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const comuns = dados?.niveis.filter((n) => !n.nivel.startsWith("ESP_")) ?? [];
  const especiais = dados?.niveis.filter((n) => n.nivel.startsWith("ESP_")) ?? [];

  return (
    <div className="space-y-5">
      {falha !== null && (
        <Alert
          variante="perigo"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={() => void carregar()}>
              Tentar de novo
            </Button>
          }
        >
          {mensagemDeErro(falha)}
        </Alert>
      )}
      {dados === null && falha === null && (
        <Carregando>
          <Esqueleto className="mb-3 h-24 w-full" />
          <Esqueleto className="h-64 w-full" />
        </Carregando>
      )}
      {dados !== null && (
        <>
          <section aria-label="Resumo dos cargos" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi rotulo="Cargos ativos" valor={dados.resumo.cargos_ativos} apoio="Níveis com ao menos uma pessoa" />
            <Kpi rotulo="Pessoas ativas" valor={dados.resumo.pessoas_ativas} apoio="Na equipe hoje" />
            <Kpi rotulo="Perfis gestores" valor={dados.resumo.perfis_gestores} apoio="Aprovam e gerem" />
            <Kpi rotulo="Perfis só leitura" valor={dados.resumo.perfis_so_leitura} apoio="Só consultam" />
          </section>

          <p role="note" className="m-0 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-texto-fraco">
            <span className="etiqueta">Como ler as barras</span>
            {(["so_ve", "cria_edita", "gere_aprova"] as const).map((a) => (
              <span key={a} className="inline-flex items-center gap-1.5">
                <BarrasDeAcesso acesso={a} />
                {ACESSO[a].texto}
              </span>
            ))}
          </p>

          <section aria-label="Cargos do gabinete" className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            {comuns.map((n) => (
              <CartaoDeCargo key={n.nivel} n={n} />
            ))}
          </section>

          {especiais.length > 0 && (
            <section aria-label="Perfis especiais" className="space-y-3">
              <h2 className="etiqueta m-0 text-texto-fraco">Perfis especiais</h2>
              <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                {especiais.map((n) => (
                  <CartaoDeCargo key={n.nivel} n={n} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
