import { useCallback, useId, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Card } from "../components/ui/card";
import { Label } from "../components/ui/label";
import { Seletor } from "../components/ui/seletor";
import { RECORTES, ROTULO_RECORTE, type ClienteCockpit, type ItemComparativo, type Recorte, type Tendencia } from "./api";
import { useCarga } from "./carga";
import { Esperar, Nota, numero, SeloOrigem, SeloTendencia, SeloTipo, Variacao } from "./pecas";

const ORDEM: Tendencia[] = ["alta", "queda", "estavel", "sem_dado"];

/** Comparativo: Ano A × Ano B no mesmo recorte, agrupado por eixo. Sem registro em um dos lados, a tendência é "s/ dado". */
export function AbaComparativo({ cliente, anos, anoInicial, recorteInicial }: { cliente: ClienteCockpit; anos: readonly number[]; anoInicial: number; recorteInicial: Recorte }) {
  const idA = useId();
  const idB = useId();
  const idR = useId();
  const [anoB, setAnoB] = useState(anoInicial);
  const [anoA, setAnoA] = useState(anos.includes(anoInicial - 1) ? anoInicial - 1 : (anos[0] ?? anoInicial));
  const [recorte, setRecorte] = useState<Recorte>(recorteInicial);
  const igual = anoA === anoB;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor={idA}>Ano A (base)</Label>
          <Seletor id={idA} value={anoA} aoMudar={(escolha) => setAnoA(Number(escolha))} className="w-32">
            {anos.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Seletor>
        </div>
        <div>
          <Label htmlFor={idB}>Ano B (comparado)</Label>
          <Seletor id={idB} value={anoB} aoMudar={(escolha) => setAnoB(Number(escolha))} className="w-32">
            {anos.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Seletor>
        </div>
        <div>
          <Label htmlFor={idR}>Recorte</Label>
          <Seletor id={idR} value={recorte} aoMudar={(escolha) => setRecorte(escolha as Recorte)} className="w-40">
            {RECORTES.map((r) => (
              <option key={r} value={r}>
                {ROTULO_RECORTE[r]}
              </option>
            ))}
          </Seletor>
        </div>
      </div>
      {igual ? (
        <Alert variante="atencao">Escolha dois anos diferentes: comparar um ano com ele mesmo não mostra variação.</Alert>
      ) : (
        <ResultadoComparativo cliente={cliente} anoA={anoA} anoB={anoB} recorte={recorte} />
      )}
    </div>
  );
}

/**
 * A carga mora aqui de propósito: com os dois anos iguais este componente nem é montado, então nenhum pedido sai (a API
 * responderia 422 `anos_iguais` e a tela mostraria um segundo alerta, de erro, além do aviso local).
 */
function ResultadoComparativo({ cliente, anoA, anoB, recorte }: { cliente: ClienteCockpit; anoA: number; anoB: number; recorte: Recorte }) {
  const buscar = useCallback(() => cliente.comparativo(anoA, anoB, recorte), [cliente, anoA, anoB, recorte]);
  const carga = useCarga(buscar);
  return (
    <Esperar carga={carga} linhas={3}>
      {(d) => {
        // O servidor avisa "{ano}: … ainda em andamento": o ano vira "(parcial)" no cabeçalho da coluna e o aviso não se repete em texto.
        const parcial = (ano: number) => d.avisos.some((a) => a.startsWith(`${ano}:`) && a.includes("em andamento"));
        const avisos = d.avisos.filter((a) => !a.includes("em andamento"));
        const colunaDoAno = (ano: number) => (
          <>
            {ano}
            {parcial(ano) && <span className="ml-1 font-normal text-texto-fraco">(parcial)</span>}
          </>
        );
        return (
          <div className="space-y-5">
            <Card titulo={`${d.ano_a} → ${d.ano_b} · ${d.rotulo_recorte}`} sobretitulo="Comparativo" data-resumo="">
              <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 p-0 text-sm">
                {ORDEM.map((t) => (
                  <li key={t} data-contagem={t} className="flex items-center gap-1.5">
                    <SeloTendencia tendencia={t} />
                    <span className="font-display font-extrabold text-texto tabular-nums">{d.contagem[t]}</span>
                  </li>
                ))}
              </ul>
              {avisos.map((a) => (
                <p key={a} className="m-0 mt-2 text-xs text-texto-fraco">
                  {a}
                </p>
              ))}
            </Card>

            <Card data-comparativo="">
              <div className="overflow-x-auto">
                <table aria-label={`Comparativo ${d.ano_a} → ${d.ano_b}`} className="w-full min-w-[34rem] border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-borda text-left text-xs text-texto-fraco">
                      <th scope="col" className="py-2 pr-3 font-semibold">
                        Indicador
                      </th>
                      <th scope="col" className="px-2 py-2 text-right font-semibold tabular-nums">
                        {colunaDoAno(d.ano_a)}
                      </th>
                      <th scope="col" className="px-2 py-2 text-right font-semibold tabular-nums">
                        {colunaDoAno(d.ano_b)}
                      </th>
                      <th scope="col" className="px-2 py-2 text-right font-semibold">
                        Variação
                      </th>
                      <th scope="col" className="py-2 pl-2 font-semibold">
                        Tendência
                      </th>
                    </tr>
                  </thead>
                  {d.eixos.map((eixo) => {
                    const itens: ItemComparativo[] = d.itens.filter((i) => i.eixo === eixo);
                    return (
                      <tbody key={eixo} data-eixo={eixo}>
                        <tr className="bg-trilho/50">
                          <th scope="colgroup" colSpan={5} className="px-2 py-1.5 text-left text-xs font-semibold text-texto">
                            {eixo}
                          </th>
                        </tr>
                        {itens.map((i) => (
                          <tr key={i.chave} data-linha={i.chave} data-tendencia={i.tendencia} className="border-b border-borda last:border-b-0">
                            <th scope="row" className="py-2 pr-3 text-left font-normal text-texto">
                              <span className="flex flex-wrap items-center gap-1.5">
                                {i.rotulo}
                                <SeloOrigem origem={i.origem} chave={i.chave} />
                                <SeloTipo tipo={i.tipo} />
                              </span>
                            </th>
                            <td className="px-2 py-2 text-right text-texto tabular-nums">{numero(i.valor_a)}</td>
                            <td className="px-2 py-2 text-right font-semibold text-texto tabular-nums">{numero(i.valor_b)}</td>
                            <td className="px-2 py-2 text-right">
                              <Variacao valor={i.variacao_pct} className="justify-end" />
                            </td>
                            <td className="py-2 pl-2">
                              <SeloTendencia tendencia={i.tendencia} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    );
                  })}
                </table>
              </div>
              <Nota>{d.nota_metodologica}</Nota>
            </Card>
          </div>
        );
      }}
    </Esperar>
  );
}

/** Anos oferecidos nos seletores: os quatro anteriores ao atual, o atual e o próximo (a legislatura começa em 2027). */
export function anosDoSeletor(anoAtual: number): number[] {
  return Array.from({ length: 6 }, (_, i) => anoAtual - 4 + i).filter((a) => a >= 2020);
}
