import { Copy, ExternalLink, SquareKanban } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Esqueleto } from "../components/ui/esqueleto";
import { useAvisos } from "../components/ui/toast";
import { hashDoCard } from "../rota";
import { BotaoEncaminhar } from "../equipe/ModalEncaminhar";
import { dataBr, dataHoraBr, ehLinkSeguro, mensagemInteligencia } from "./formato";
import { CATEGORIAS_PAUTA, NOME_CATEGORIA, type CategoriaPauta, type ClienteInteligencia, type ListaPautas, type Pauta } from "./inteligencia";

export const TEXTO_SEM_PAUTAS = "Nenhuma pauta captada ainda. O radar enche com a coleta automática (feeds RSS públicos).";
const NOME_STATUS = { nova: "Nova", em_pauta: "Em pauta", virou_card: "Virou demanda", arquivada: "Arquivada" } as const;

/** Texto pronto para colar no WhatsApp (a pessoa cola e envia; o sistema não envia nada). */
export function resumoParaWhatsapp(p: Pauta): string {
  const linhas = [`*${p.titulo}*`];
  if (p.resumo !== null && p.resumo !== "") linhas.push(p.resumo);
  linhas.push(`Fonte: ${p.fonte_nome}`);
  if (ehLinkSeguro(p.fonte_url)) linhas.push(p.fonte_url);
  return linhas.join("\n");
}

function CartaoDePauta({ p, podeEscrever, cliente, aoMudar }: { p: Pauta; podeEscrever: boolean; cliente: ClienteInteligencia; aoMudar: () => void }) {
  const { avisar } = useAvisos();
  const [ocupado, setOcupado] = useState(false);

  const status = async (novo: "nova" | "em_pauta" | "arquivada") => {
    setOcupado(true);
    const r = await cliente.statusPauta(p.id, novo);
    setOcupado(false);
    if (!r.ok) return avisar(mensagemInteligencia(r), "erro");
    aoMudar();
  };
  const virar = async () => {
    setOcupado(true);
    const r = await cliente.virarDemanda(p.id);
    setOcupado(false);
    if (!r.ok) return avisar(mensagemInteligencia(r), "erro");
    avisar("Demanda criada no Flow30 (Comunicação, backlog).", "sucesso");
    aoMudar();
  };
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(resumoParaWhatsapp(p));
      avisar("Resumo copiado. Cole no WhatsApp.", "sucesso");
    } catch {
      avisar("Não foi possível copiar.", "erro");
    }
  };

  return (
    <li className="list-none rounded-painel border border-borda bg-superficie p-4" data-pauta={p.id} data-status={p.status}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-texto-fraco">
        <Badge>{NOME_CATEGORIA[p.categoria]}</Badge>
        <Badge variante={p.status === "virou_card" ? "sucesso" : "neutro"}>{NOME_STATUS[p.status]}</Badge>
        <span>{p.fonte_nome}</span>
        {p.publicado_em !== null && <span className="tabular-nums">· {dataBr(p.publicado_em)}</span>}
        <span className="ml-auto tabular-nums" title="Relevância de 0 a 100">Relevância {p.relevancia_score}</span>
      </div>
      <h3 className="m-0 mt-2 text-base font-semibold text-texto">{p.titulo}</h3>
      {p.resumo !== null && p.resumo !== "" && <p className="m-0 mt-1 text-sm text-texto-fraco">{p.resumo}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {ehLinkSeguro(p.fonte_url) && (
          <a href={p.fonte_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-link underline">
            Ler a matéria <ExternalLink aria-hidden="true" focusable="false" size={14} />
          </a>
        )}
        <BotaoEncaminhar tipo="pauta" itemId={p.id} rotulo={p.titulo} />
        <Button variante="secundaria" tamanho="compacto" onClick={() => void copiar()}>
          <Copy aria-hidden="true" focusable="false" size={14} />
          Copiar resumo para WhatsApp
        </Button>
        {podeEscrever && p.status !== "virou_card" && (
          <Button variante="primaria" tamanho="compacto" disabled={ocupado} onClick={() => void virar()}>
            <SquareKanban aria-hidden="true" focusable="false" size={14} />
            Virar demanda no Flow30
          </Button>
        )}
        {p.status === "virou_card" && p.tarefa_id !== null && (
          <a href={hashDoCard(p.tarefa_id)} className="text-sm text-link underline">
            Abrir a demanda
          </a>
        )}
        {podeEscrever && p.status === "nova" && (
          <Button variante="fantasma" tamanho="compacto" disabled={ocupado} onClick={() => void status("em_pauta")}>Marcar em pauta</Button>
        )}
        {podeEscrever && (p.status === "nova" || p.status === "em_pauta") && (
          <Button variante="fantasma" tamanho="compacto" disabled={ocupado} onClick={() => void status("arquivada")}>Arquivar</Button>
        )}
        {podeEscrever && p.status === "arquivada" && (
          <Button variante="fantasma" tamanho="compacto" disabled={ocupado} onClick={() => void status("nova")}>Reabrir</Button>
        )}
      </div>
    </li>
  );
}

export function AbaRadar({ cliente }: { cliente: ClienteInteligencia }) {
  const [categoria, setCategoria] = useState<CategoriaPauta | "todas">("todas");
  const [lista, setLista] = useState<ListaPautas | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const sequencia = useRef(0);

  useEffect(() => {
    const controle = new AbortController();
    const minha = ++sequencia.current;
    void cliente.pautas(categoria, controle.signal).then((r) => {
      if (controle.signal.aborted || minha !== sequencia.current) return;
      if (!r.ok) return setFalha(mensagemInteligencia(r));
      setFalha(null);
      setLista(r.dados);
    });
    return () => controle.abort();
  }, [cliente, categoria, tentativa]);

  const recarregar = useCallback(() => setTentativa((n) => n + 1), []);

  return (
    <div className="space-y-5" data-aba="radar">
      <header>
        <h2 className="m-0 font-display text-xl font-bold text-texto">Radar de pautas</h2>
        <p className="m-0 mt-1 text-sm text-texto-fraco">
          {lista?.ultima_coleta ? `Última captação: ${dataHoraBr(lista.ultima_coleta)} · pautas dos últimos 7 dias` : "Pautas captadas de feeds RSS públicos (G1 Rio, Agência Brasil, Google Notícias, Google Trends)."}
        </p>
      </header>

      <div role="group" aria-label="Filtrar por categoria" className="flex flex-wrap gap-2">
        {(["todas", ...CATEGORIAS_PAUTA] as const).map((c) => {
          const ativo = c === categoria;
          return (
            <button
              key={c}
              type="button"
              aria-pressed={ativo}
              onClick={() => setCategoria(c)}
              className={`etiqueta rounded-pilula border px-3 py-1 transicao ${ativo ? "border-primaria bg-primaria text-sobre-primaria" : "border-borda-campo bg-superficie text-texto"}`}
            >
              {c === "todas" ? "Todas" : NOME_CATEGORIA[c]}
            </button>
          );
        })}
      </div>

      {falha !== null && (
        <Alert variante="perigo" acoes={<Button variante="secundaria" tamanho="compacto" onClick={recarregar}>Tentar de novo</Button>}>
          {falha}
        </Alert>
      )}
      {lista === null && falha === null && <Esqueleto className="h-40 w-full" />}
      {lista !== null &&
        (lista.itens.length === 0 ? (
          <Alert variante="neutro">
            <span data-vazio-radar>{categoria === "todas" ? TEXTO_SEM_PAUTAS : "Nenhuma pauta nesta categoria."}</span>
          </Alert>
        ) : (
          <ul className="m-0 space-y-3 p-0">
            {lista.itens.map((p) => (
              <CartaoDePauta key={p.id} p={p} podeEscrever={lista.pode_escrever} cliente={cliente} aoMudar={recarregar} />
            ))}
          </ul>
        ))}
    </div>
  );
}
