import { Play, Timer } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Interruptor } from "../components/ui/interruptor";
import { Seletor } from "../components/ui/seletor";
import { useAvisos } from "../components/ui/toast";
import type { Falha } from "../mesa/api";
import { dataHora, mensagemDeErro } from "../mesa/regras";
import type { Agendamentos, ClienteCofre, IdDaRotina, Rotina, StatusDaRotina } from "./api-cofre";

const ROTULO: Record<IdDaRotina, { nome: string; descricao: string }> = {
  coleta_redes: { nome: "Coleta YouTube", descricao: "Canal e até 50 vídeos recentes pela API oficial e gratuita do YouTube (chave do Cofre). Padrão diário: custa poucas unidades da cota de 10.000 por dia." },
  coleta_redes_apify: { nome: "Coleta Redes Sociais (Apify)", descricao: "Instagram, TikTok e X pelo Apify (token do Cofre). Padrão semanal, para preservar o crédito gratuito de US$ 5 por mês." },
  radar_rss: { nome: "Radar de pautas", descricao: "Lê os feeds RSS cadastrados em Redes > Radar e grava as pautas com nota de relevância." },
  automacoes_avaliar: { nome: "Gatilhos das automações", descricao: "Avalia card parado, pauta quente e escala vencendo." },
};
const STATUS: Record<StatusDaRotina, { rotulo: string; variante: "sucesso" | "destaque" | "perigo" | "neutro" }> = {
  executando: { rotulo: "Executando", variante: "neutro" },
  ok: { rotulo: "Executou", variante: "sucesso" },
  parcial: { rotulo: "Parcial", variante: "destaque" },
  erro: { rotulo: "Com erro", variante: "perigo" },
  ignorado: { rotulo: "Sem o que fazer", variante: "neutro" },
};
const INTERVALOS: readonly { minutos: number; rotulo: string }[] = [
  { minutos: 15, rotulo: "A cada 15 minutos" },
  { minutos: 60, rotulo: "A cada hora" },
  { minutos: 360, rotulo: "A cada 6 horas" },
  { minutos: 720, rotulo: "A cada 12 horas" },
  { minutos: 1440, rotulo: "Uma vez por dia" },
  { minutos: 10080, rotulo: "Uma vez por semana" },
];

/**
 * Agendador automático (PR #66, ADR 0018): liga, pausa e muda a frequência das rotinas que antes dependiam de cron
 * externo, e roda uma delas agora. Só a chefia e o deputado veem (o servidor responde 403 aos demais e o painel some). O
 * relógio é o worker; esta tela só mostra o estado real: última execução, resultado e próxima.
 */
export function AgendadorPainel({ cliente }: { cliente: ClienteCofre }) {
  const { avisar } = useAvisos();
  const [dados, setDados] = useState<Agendamentos | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [ocupada, setOcupada] = useState<IdDaRotina | null>(null);

  const carregar = useCallback(async () => {
    const r = await cliente.agendamentos();
    if (!r.ok) return setFalha(r);
    setFalha(null);
    setDados(r.dados);
  }, [cliente]);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function alterar(r: Rotina, alteracao: { ativo?: boolean; intervalo_minutos?: number }) {
    setOcupada(r.rotina);
    const res = await cliente.atualizarRotina(r.rotina, alteracao);
    setOcupada(null);
    if (!res.ok) return avisar(mensagemDeErro(res), "erro");
    await carregar();
  }
  async function executar(r: Rotina) {
    setOcupada(r.rotina);
    const res = await cliente.executarAgora(r.rotina);
    setOcupada(null);
    if (!res.ok) return avisar(mensagemDeErro(res), "erro");
    avisar(`${ROTULO[r.rotina].nome}: ${res.dados.resumo || STATUS[res.dados.status].rotulo.toLowerCase()}`, res.dados.status === "erro" ? "erro" : "info");
    await carregar();
  }

  // Quem não é da gestão recebe 403: sem alarde, o painel simplesmente não existe para essa pessoa.
  if (falha !== null && falha.status === 403) return null;
  return (
    <section aria-label="Agendador automático" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 flex items-center gap-2 font-display text-base font-bold">
          <Timer aria-hidden="true" focusable="false" size={18} />
          Agendador automático
        </h3>
        <Button variante="fantasma" tamanho="compacto" onClick={() => void carregar()}>
          Atualizar
        </Button>
      </div>
      {falha !== null && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
      {dados === null && falha === null && (
        <Carregando>
          <Esqueleto className="h-28 w-full" />
        </Carregando>
      )}
      {dados !== null && !dados.relogio_configurado && (
        <Alert variante="atencao">O relógio do agendador não está ativado neste ambiente (falta o token interno). Você ainda pode usar “Executar agora”.</Alert>
      )}
      {dados !== null && (
        <ul aria-label="Rotinas" className="m-0 grid list-none gap-3 p-0 md:grid-cols-2 xl:grid-cols-4">
          {dados.itens.map((r) => {
            const info = ROTULO[r.rotina];
            const status = r.em_execucao ? STATUS.executando : r.ultimo_status !== null ? STATUS[r.ultimo_status] : null;
            const campo = `agendador-${r.rotina}`;
            return (
              <li key={r.rotina} data-rotina={r.rotina} className="flex flex-col gap-2 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
                <div className="flex items-start justify-between gap-2">
                  <h4 className="m-0 font-display text-base font-bold">{info.nome}</h4>
                  {status !== null && <Badge variante={status.variante}>{status.rotulo}</Badge>}
                </div>
                <p className="m-0 text-sm text-texto-fraco">{info.descricao}</p>
                <Interruptor checked={r.ativo} disabled={ocupada !== null} onChange={(e) => void alterar(r, { ativo: e.target.checked })}>
                  {r.ativo ? "Ligada" : "Pausada"}
                </Interruptor>
                <label htmlFor={campo} className="sr-only">
                  Frequência de {info.nome}
                </label>
                <Seletor id={campo} value={r.intervalo_minutos} disabled={ocupada !== null} aoMudar={(escolha) => void alterar(r, { intervalo_minutos: Number(escolha) })}>
                  {INTERVALOS.some((i) => i.minutos === r.intervalo_minutos) ? null : <option value={r.intervalo_minutos}>{`A cada ${r.intervalo_minutos} minutos`}</option>}
                  {INTERVALOS.map((i) => (
                    <option key={i.minutos} value={i.minutos}>
                      {i.rotulo}
                    </option>
                  ))}
                </Seletor>
                <dl className="m-0 grid gap-0.5 text-xs text-texto-fraco">
                  <div>
                    <dt className="inline">Última: </dt>
                    <dd className="m-0 inline tabular-nums">{r.ultima_execucao_em !== null ? dataHora(r.ultima_execucao_em) : "nunca"}</dd>
                  </div>
                  {r.ultimo_resumo !== null && r.ultimo_resumo !== "" && <div>{r.ultimo_resumo}</div>}
                  <div>
                    <dt className="inline">Próxima: </dt>
                    <dd className="m-0 inline tabular-nums">{r.ativo && r.proxima_execucao_em !== null ? dataHora(r.proxima_execucao_em) : "pausada"}</dd>
                  </div>
                </dl>
                <Button variante="secundaria" tamanho="compacto" className="w-fit" disabled={ocupada !== null || r.em_execucao} onClick={() => void executar(r)}>
                  <Play aria-hidden="true" focusable="false" size={14} />
                  {ocupada === r.rotina ? "Executando…" : "Executar agora"}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
