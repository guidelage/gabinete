import { Activity, BrainCircuit, CalendarDays, KeyRound, Landmark, MessageSquareText, RadioTower } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { useAvisos } from "../components/ui/toast";
import type { Falha } from "../mesa/api";
import { dataHora, mensagemDeErro } from "../mesa/regras";
import type { ClienteCofre } from "./api-cofre";
import { CofreDialogo } from "./CofreDialogo";
import type { ClienteSaude, Conector, EstadoDaSaude, IdDoConector, PainelDeSaude, TesteDeConector } from "./api-saude";

const ROTULO_ESTADO: Record<EstadoDaSaude, string> = {
  ok: "Saudável",
  atencao: "Atenção",
  erro: "Com erro",
  desligado: "Desligado",
  nao_configurado: "Não configurado",
};
const VARIANTE: Record<EstadoDaSaude, "sucesso" | "destaque" | "perigo" | "neutro"> = {
  ok: "sucesso",
  atencao: "destaque",
  erro: "perigo",
  desligado: "neutro",
  nao_configurado: "neutro",
};
const ICONE: Record<IdDoConector, ReactNode> = {
  google: <CalendarDays aria-hidden="true" focusable="false" size={20} />,
  whatsapp: <MessageSquareText aria-hidden="true" focusable="false" size={20} />,
  redes: <RadioTower aria-hidden="true" focusable="false" size={20} />,
  ia: <BrainCircuit aria-hidden="true" focusable="false" size={20} />,
  apis_publicas: <Landmark aria-hidden="true" focusable="false" size={20} />,
};

export const SinalDeEstado = ({ estado }: { estado: EstadoDaSaude }) => <Badge variante={VARIANTE[estado]}>{ROTULO_ESTADO[estado]}</Badge>;

/**
 * Painel de Saúde das Integrações (PR #64): uma faixa-resumo e um cartão por conector (Google, WhatsApp, coleta de Redes e
 * Radar, IA e áudio, APIs públicas) com o estado REAL lido do servidor. "Testar conexão" (só chefia e deputado) faz um teste
 * de verdade, com a latência de cada sonda. Nada de chave ou segredo na tela: só o nome do que falta configurar.
 */
export function PainelSaude({ cliente, clienteCofre }: { cliente: ClienteSaude; clienteCofre?: ClienteCofre }) {
  const { avisar } = useAvisos();
  const [painel, setPainel] = useState<PainelDeSaude | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [testando, setTestando] = useState<IdDoConector | null>(null);
  const [testes, setTestes] = useState<Partial<Record<IdDoConector, TesteDeConector>>>({});
  const [configurando, setConfigurando] = useState<IdDoConector | null>(null);

  const carregar = useCallback(async () => {
    const r = await cliente.painel();
    if (!r.ok) return setFalha(r);
    setFalha(null);
    setPainel(r.dados);
  }, [cliente]);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function testar(c: Conector) {
    setTestando(c.id);
    const r = await cliente.testar(c.id);
    setTestando(null);
    if (!r.ok) {
      avisar(r.status === 403 ? "Só a chefia e o deputado testam conexões." : mensagemDeErro(r), "erro");
      return;
    }
    setTestes((t) => ({ ...t, [c.id]: r.dados }));
    avisar(`${c.rotulo}: ${ROTULO_ESTADO[r.dados.estado].toLowerCase()}`, r.dados.estado === "erro" ? "erro" : "info");
  }

  return (
    <section aria-label="Saúde das integrações" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 flex items-center gap-2 font-display text-base font-bold">
          <Activity aria-hidden="true" focusable="false" size={18} />
          Saúde das integrações
        </h3>
        <Button variante="fantasma" tamanho="compacto" onClick={() => void carregar()}>
          Atualizar
        </Button>
      </div>
      {falha !== null && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
      {painel === null && falha === null && (
        <Carregando>
          <Esqueleto className="h-32 w-full" />
        </Carregando>
      )}
      {painel !== null && (
        <>
          <p aria-label="Resumo" className="m-0 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-campo border border-borda-cartao bg-superficie px-3 py-2 text-sm tabular-nums">
            <span>
              <strong>{painel.resumo.ok}</strong> saudáveis
            </span>
            <span>
              <strong>{painel.resumo.atencao}</strong> em atenção
            </span>
            <span>
              <strong>{painel.resumo.erro}</strong> com erro
            </span>
            <span className="text-texto-fraco">
              {painel.resumo.desligado + painel.resumo.nao_configurado} desligados ou sem configuração · {painel.resumo.total} conectores
            </span>
          </p>
          <ul aria-label="Conectores" className="m-0 grid list-none gap-4 p-0 md:grid-cols-2">
            {painel.conectores.map((c) => {
              const teste = testes[c.id];
              return (
                <li key={c.id} data-conector={c.id} className="flex flex-col gap-2 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-campo bg-trilho text-texto-fraco">
                        {ICONE[c.id]}
                      </span>
                      <h4 className="m-0 font-display text-base font-bold">{c.rotulo}</h4>
                    </div>
                    <SinalDeEstado estado={c.estado} />
                  </div>
                  <p className="m-0 text-sm text-texto-fraco">{c.detalhe}</p>
                  <ul className="m-0 grid list-none gap-1 p-0">
                    {c.itens.map((i) => (
                      <li key={i.rotulo} className="flex items-start justify-between gap-2 text-sm">
                        <span className="min-w-0">
                          <span className="font-semibold">{i.rotulo}</span>
                          <span className="block text-xs text-texto-fraco">
                            {i.detalhe}
                            {i.ultima ? <span className="tabular-nums"> · {dataHora(i.ultima)}</span> : null}
                          </span>
                        </span>
                        <SinalDeEstado estado={i.estado} />
                      </li>
                    ))}
                  </ul>
                  {teste !== undefined && (
                    <ul aria-label={`Teste de ${c.rotulo}`} className="m-0 grid list-none gap-1 rounded-campo border border-borda-campo bg-superficie p-2 text-xs">
                      {teste.testes.map((t) => (
                        <li key={t.rotulo} className="flex flex-wrap items-center justify-between gap-2">
                          <span>
                            {t.rotulo}: {t.detalhe}
                          </span>
                          <span className="flex items-center gap-1.5 tabular-nums">
                            {t.latencia_ms} ms <SinalDeEstado estado={t.estado} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    {c.pode_testar && (
                      <Button variante="secundaria" tamanho="compacto" className="w-fit" disabled={testando !== null} onClick={() => void testar(c)}>
                        {testando === c.id ? "Testando…" : "Testar conexão"}
                      </Button>
                    )}
                    {clienteCofre !== undefined && painel.pode_gerir && (
                      <Button variante="fantasma" tamanho="compacto" className="w-fit" onClick={() => setConfigurando(c.id)}>
                        <KeyRound aria-hidden="true" focusable="false" size={14} />
                        Configurar chaves
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {clienteCofre !== undefined && (
        <CofreDialogo
          conector={configurando}
          aoFechar={() => setConfigurando(null)}
          aoMudar={() => void carregar()}
          cliente={clienteCofre}
          clienteSaude={cliente}
        />
      )}
    </section>
  );
}
