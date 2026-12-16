import { Search } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { mensagemDeErro } from "../mesa/regras";
import { FONTES, type ClienteFiscal, type DossieDaLista, type EvidenciaNova, type FonteFiscal, type ItemDeFonte, type RespostaConsulta, type ResultadoDaFonte } from "./api";
import { SalvarEmDossieDialogo } from "./dialogos";
import { CorpoDoItem } from "./pecas";

const ROTULO_FONTE: Record<FonteFiscal, string> = {
  brasilapi_cnpj: "BrasilAPI CNPJ",
  pncp: "PNCP Contratos",
  querido_diario: "Querido Diário RJ",
  cgu_sancoes: "CGU Sanções",
};

const SITUACAO: Record<string, string> = {
  ok: "Com resultado",
  sem_resultado: "Sem registro",
  erro: "Falhou",
  nao_configurado: "Aguardando chave no Cofre",
  nao_aplicavel: "Não se aplica a esta busca",
};

/** O item vira evidência como está: só campos do catálogo (o servidor revalida link, texto e sinais ao salvar). */
export function evidenciaDoItem(i: ItemDeFonte): EvidenciaNova {
  return {
    fonte: i.fonte,
    identificador_externo: i.identificador_externo,
    titulo: i.titulo,
    subtitulo: i.subtitulo,
    url_externa: i.url_externa,
    valor_centavos: i.valor_centavos,
    data_fato: i.data_fato,
    alertas: i.alertas.map((a) => ({ codigo: a.codigo, ...(a.detalhe !== undefined ? { detalhe: a.detalhe } : {}) })),
    dados: i.dados,
  };
}

function GrupoDaFonte({ r, aoSalvar }: { r: ResultadoDaFonte; aoSalvar: (i: ItemDeFonte) => void }) {
  return (
    <section aria-label={ROTULO_FONTE[r.fonte]} data-fonte-resultado={r.fonte} className="rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 font-display text-sm font-bold text-texto">{ROTULO_FONTE[r.fonte]}</h3>
        <span className="flex items-center gap-2 text-xs text-texto-fraco">
          {r.total !== null && r.total > r.itens.length && <span className="tabular-nums">{r.itens.length} de {r.total}</span>}
          <Badge variante={r.estado === "erro" ? "perigo" : r.estado === "ok" ? "sucesso" : "neutro"}>{SITUACAO[r.estado] ?? r.estado}</Badge>
        </span>
      </div>
      {r.estado === "nao_configurado" && (
        <p className="m-0 text-sm text-texto-fraco">
          Esta fonte precisa de uma chave gratuita. Cadastre-a no Cofre em <a href="#/conexoes">Conexões</a>.
        </p>
      )}
      {r.mensagem !== null && r.estado !== "nao_configurado" && <p className="m-0 text-sm text-texto-fraco">{r.mensagem}</p>}
      {r.estado === "sem_resultado" && r.mensagem === null && <p className="m-0 text-sm text-texto-fraco">A fonte não tem registro para esta busca.</p>}
      {r.itens.length > 0 && (
        <ul className="m-0 grid list-none gap-2 p-0">
          {r.itens.map((i, n) => (
            <li key={`${i.identificador_externo ?? i.titulo}-${n}`} className="flex flex-wrap items-start gap-2 rounded-campo border border-borda bg-superficie p-3">
              <CorpoDoItem item={i} />
              <Button variante="secundaria" tamanho="compacto" onClick={() => aoSalvar(i)}>
                Salvar em dossiê
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Consulta unificada: um CNPJ, empresa, órgão ou termo nas quatro fontes públicas, em paralelo. A busca vai em corpo de POST
 * (nunca na URL) e o servidor recusa CPF, e-mail e telefone. Cada fonte devolve o seu estado: uma lenta ou sem chave não
 * derruba as outras.
 */
export function AbaConsultar({
  cliente,
  dossies,
  podeReservar,
  aoSalvo,
}: {
  cliente: ClienteFiscal;
  dossies: DossieDaLista[];
  podeReservar: boolean;
  aoSalvo: (dossieId: string) => void;
}) {
  const id = useId();
  const [texto, setTexto] = useState("");
  const [ativas, setAtivas] = useState<FonteFiscal[]>([...FONTES]);
  const [consultando, setConsultando] = useState(false);
  const [resposta, setResposta] = useState<RespostaConsulta | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState<EvidenciaNova | null>(null);

  async function consultar(e: FormEvent) {
    e.preventDefault();
    if (texto.trim().length < 3 || ativas.length === 0) return;
    setConsultando(true);
    setErro(null);
    const r = await cliente.consultar({ consulta: texto.trim(), fontes: ativas });
    setConsultando(false);
    if (!r.ok) {
      setResposta(null);
      return setErro(mensagemDeErro(r));
    }
    setResposta(r.dados);
  }
  const alternar = (f: FonteFiscal) => setAtivas((a) => (a.includes(f) ? a.filter((x) => x !== f) : [...a, f]));

  return (
    <div className="space-y-4">
      <form onSubmit={(e) => void consultar(e)} className="space-y-3 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
        <label htmlFor={`${id}-q`} className="etiqueta block text-texto-fraco">
          Consulta
        </label>
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-64 flex-1">
            <Search aria-hidden="true" focusable="false" size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-texto-fraco" />
            <Input id={`${id}-q`} value={texto} maxLength={120} placeholder="Digite um CNPJ, órgão, empresa ou termo..." onChange={(e) => setTexto(e.target.value)} className="pl-9" />
          </div>
          <Button type="submit" variante="primaria" disabled={consultando || texto.trim().length < 3 || ativas.length === 0}>
            {consultando ? "Consultando…" : "Consultar fontes"}
          </Button>
        </div>
        <fieldset className="m-0 flex flex-wrap items-center gap-2 border-0 p-0">
          <legend className="etiqueta mb-1 p-0 text-texto-fraco">Fontes</legend>
          {FONTES.map((f) => {
            const marcada = ativas.includes(f);
            return (
              <label
                key={f}
                className={`inline-flex cursor-pointer items-center gap-2 rounded-pilula border px-3 py-1 text-xs font-semibold transicao ${marcada ? "border-acento bg-selecao text-texto" : "border-borda-campo bg-superficie text-texto-fraco"}`}
              >
                <input type="checkbox" checked={marcada} onChange={() => alternar(f)} className="size-3.5" />
                {ROTULO_FONTE[f]}
              </label>
            );
          })}
        </fieldset>
        <p className="m-0 text-xs text-texto-fraco">Só dado público de empresas e órgãos. Não digite CPF, e-mail ou telefone de pessoas.</p>
      </form>

      {erro !== null && <Alert variante="perigo">{erro}</Alert>}
      {consultando && (
        <Carregando texto="Consultando as fontes…">
          <Esqueleto className="mb-2 h-24 w-full" />
          <Esqueleto className="h-24 w-full" />
        </Carregando>
      )}
      {resposta !== null && !consultando && (
        <>
          <Alert variante="neutro">{resposta.cautela}</Alert>
          <div className="grid gap-3">
            {resposta.resultados.map((r) => (
              <GrupoDaFonte key={r.fonte} r={r} aoSalvar={(i) => setSalvando(evidenciaDoItem(i))} />
            ))}
          </div>
        </>
      )}
      <SalvarEmDossieDialogo
        aberto={salvando !== null}
        aoFechar={() => setSalvando(null)}
        cliente={cliente}
        evidencia={salvando}
        dossies={dossies}
        podeReservar={podeReservar}
        aoSalvar={(dossieId) => {
          setSalvando(null);
          aoSalvo(dossieId);
        }}
      />
    </div>
  );
}
