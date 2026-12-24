import { Plus, Trash2 } from "lucide-react";
import { useId, useMemo, useState, type FormEvent } from "react";

import {
  TIPOS_ESCALA,
  type ClienteAgenda,
  type DiaDaEscala,
  type PessoaDaEscala,
  type RegraEscala,
  type RegraNova,
  type TipoEscala,
} from "../agenda/api";
import {
  DIAS_ISO,
  PRAZOS_RAPIDOS,
  ROTULO_ESCALA,
  SELO_ESCALA,
  dataCurta,
  dataDepoisDe,
  diaComSemana,
  textoDaVigencia,
} from "../agenda/regras";
import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Combobox } from "../components/ui/combobox";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { BotaoEncaminhar } from "./ModalEncaminhar";

const MENSAGEM_ESCALA: Record<string, string> = {
  escala_sem_permissao: "Você não pode alterar a escala desta pessoa. Só a chefia, o deputado e a coordenação da área dela.",
  escala_invalida: "Confira os dias, as datas e o prazo (no máximo 366 dias).",
};
const mensagemDaEscala = (f: Pick<Falha, "status" | "codigo">): string => MENSAGEM_ESCALA[f.codigo] ?? mensagemDeErro(f);

/** Selo do tipo: o NOME vem sempre escrito, a cor só reforça (par de etiquetas do tema, 4 paletas × 2 modos). */
export function SeloDoTipo({ tipo, className }: { tipo: TipoEscala; className?: string }) {
  return (
    <span className={cn("inline-flex items-center rounded-pilula px-2 py-0.5 text-[0.6875rem] font-semibold whitespace-nowrap", SELO_ESCALA[tipo], className)}>
      {ROTULO_ESCALA[tipo]}
    </span>
  );
}

/** Os dias da semana como botões ligáveis (ISO: 1 = segunda ... 7 = domingo). */
function SeletorDeDias({ rotulo, valor, aoMudar }: { rotulo: string; valor: readonly number[]; aoMudar: (dias: number[]) => void }) {
  return (
    <div role="group" aria-label={rotulo} className="flex flex-wrap gap-1.5">
      {DIAS_ISO.map((d) => {
        const ligado = valor.includes(d.n);
        return (
          <button
            key={d.n}
            type="button"
            aria-pressed={ligado}
            aria-label={d.longo}
            onClick={() => aoMudar(ligado ? valor.filter((x) => x !== d.n) : [...valor, d.n].sort((a, b) => a - b))}
            className={cn(
              "h-8 min-w-11 cursor-pointer rounded-campo border px-2 text-xs font-semibold transicao active:scale-[0.97]",
              ligado ? "border-primaria bg-primaria text-sobre-primaria" : "border-borda bg-superficie text-texto [@media(any-hover:hover)]:hover:border-texto-fraco",
            )}
          >
            {d.curto}
          </button>
        );
      })}
    </div>
  );
}

const nomesDosDias = (dias: readonly number[]): string => DIAS_ISO.filter((d) => dias.includes(d.n)).map((d) => d.curto).join(", ");

function descricaoDaRegra(r: RegraEscala): string {
  return r.recorrente
    ? `${nomesDosDias(r.dias_semana ?? [])} · ${textoDaVigencia(r.data_fim, r.dias_restantes)}`
    : r.data_inicio === r.data_fim
      ? dataCurta(r.data_inicio)
      : `${dataCurta(r.data_inicio)} a ${dataCurta(r.data_fim)}`;
}

interface LinhaProps {
  regra: RegraEscala;
  pessoa: PessoaDaEscala;
  hoje: string;
  cliente: ClienteAgenda;
  aoMudar: () => void;
}

/** Uma regra já lançada: renovar (+30/+60/+90 ou data), editar tipo e dias, encerrar e encaminhar pelo chat. */
function LinhaDaRegra({ regra, pessoa, hoje, cliente, aoMudar }: LinhaProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const [editando, setEditando] = useState(false);
  const [tipo, setTipo] = useState<TipoEscala>(regra.tipo);
  const [dias, setDias] = useState<number[]>(regra.dias_semana ?? []);
  const [novaData, setNovaData] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  async function executar(fazer: () => Promise<{ ok: true } | ({ ok: false } & Pick<Falha, "status" | "codigo">)>, ok: string) {
    setOcupado(true);
    setErro(null);
    const r = await fazer();
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDaEscala(r));
      return;
    }
    avisar(ok);
    setEditando(false);
    aoMudar();
  }

  const renovar = (fim: string) => executar(() => cliente.escalaEditar(regra.id, { data_fim: fim }), "Escala renovada");
  // Renova a partir do que for mais tarde entre hoje e o fim atual: nunca para o passado.
  const baseDaRenovacao = regra.data_fim > hoje ? regra.data_fim : hoje;

  return (
    <li className="rounded-campo border border-borda-cartao bg-cartao p-3" data-regra={regra.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-2 text-sm">
          <SeloDoTipo tipo={regra.tipo} />
          <span className="tabular-nums">{descricaoDaRegra(regra)}</span>
        </span>
        <span className="flex flex-wrap items-center gap-1">
          <Button variante="fantasma" tamanho="compacto" disabled={ocupado} onClick={() => setEditando((e) => !e)}>
            {editando ? "Fechar edição" : "Editar"}
          </Button>
          <BotaoEncaminhar tipo="escala" itemId={regra.id} rotulo={`Escala de ${pessoa.nome}`} />
          <Button
            variante="perigo"
            tamanho="compacto"
            disabled={ocupado}
            aria-label={`Encerrar a regra ${ROTULO_ESCALA[regra.tipo]}`}
            onClick={() => void executar(() => cliente.escalaEncerrar(regra.id), "Regra encerrada")}
          >
            <Trash2 aria-hidden="true" focusable="false" size={14} />
            Encerrar
          </Button>
        </span>
      </div>
      {regra.recorrente && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-texto-fraco">Renovar:</span>
          {[30, 60, 90].map((n) => (
            <Button key={n} variante="secundaria" tamanho="compacto" disabled={ocupado} onClick={() => void renovar(dataDepoisDe(baseDaRenovacao, n))}>
              +{n} dias
            </Button>
          ))}
          <label className="sr-only" htmlFor={`${base}-nova`}>
            Nova data final
          </label>
          <Input id={`${base}-nova`} type="date" value={novaData} min={hoje} onChange={(e) => setNovaData(e.target.value)} className="h-8 w-40" />
          <Button variante="secundaria" tamanho="compacto" disabled={ocupado || novaData === ""} onClick={() => void renovar(novaData)}>
            Definir data
          </Button>
        </div>
      )}
      {editando && (
        <div className="mt-3 grid gap-3 border-t border-borda pt-3">
          <Campo id={`${base}-tipo`} rotulo="Tipo">
            <Seletor id={`${base}-tipo`} value={tipo} aoMudar={(escolha) => setTipo(escolha as TipoEscala)}>
              {TIPOS_ESCALA.map((t) => (
                <option key={t} value={t}>
                  {ROTULO_ESCALA[t]}
                </option>
              ))}
            </Seletor>
          </Campo>
          {regra.recorrente && <SeletorDeDias rotulo="Dias da semana" valor={dias} aoMudar={setDias} />}
          <div>
            <Button
              variante="primaria"
              tamanho="compacto"
              disabled={ocupado || (regra.recorrente && dias.length === 0)}
              onClick={() => void executar(() => cliente.escalaEditar(regra.id, { tipo, ...(regra.recorrente ? { dias_semana: dias } : {}) }), "Escala atualizada")}
            >
              Salvar alterações
            </Button>
          </div>
        </div>
      )}
      {erro !== null && (
        <Alert variante="perigo" className="mt-2 mb-0">
          {erro}
        </Alert>
      )}
    </li>
  );
}

interface ConfigurarProps {
  cliente: ClienteAgenda;
  pessoas: readonly PessoaDaEscala[];
  hoje: string;
  /** Já abre com esta pessoa escolhida (clique no selo de vigência ou "Editar escala recorrente"). */
  pessoaId?: string;
  aoFechar: () => void;
  aoMudar: () => void;
}

interface Regime {
  chave: number;
  tipo: TipoEscala;
  dias: number[];
}

/**
 * "Configurar escala": escolhe a pessoa por nome ou @handle, os regimes (Gabinete Ter/Qua/Sex, Home office Seg/Qui…) e o prazo
 * (30, 60, 90 dias, 6 meses ou data final). Lança tudo de uma vez e a pessoa recebe UM aviso só, sem pedir confirmação. Quem já
 * tem regra vigente a vê no alto, para renovar, editar ou encerrar.
 */
export function ModalConfigurarEscala({ cliente, pessoas, hoje, pessoaId = "", aoFechar, aoMudar }: ConfigurarProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const gerenciaveis = useMemo(() => pessoas.filter((p) => p.pode_gerir), [pessoas]);
  const [alvo, setAlvo] = useState(pessoaId);
  const [regimes, setRegimes] = useState<Regime[]>([{ chave: 1, tipo: "gabinete", dias: [] }]);
  const [inicio, setInicio] = useState(hoje);
  const [prazo, setPrazo] = useState<string>("90");
  const [fimPersonalizado, setFimPersonalizado] = useState("");
  const [observacao, setObservacao] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const pessoa = gerenciaveis.find((p) => p.id === alvo) ?? null;
  const dataFim = prazo === "personalizado" ? fimPersonalizado : dataDepoisDe(inicio, PRAZOS_RAPIDOS.find((p) => p.id === prazo)?.dias ?? 90);

  // Um dia da semana pertence a UM regime: marcar em um tira dos outros.
  const mudarDias = (chave: number, dias: number[]) =>
    setRegimes((atual) => atual.map((r) => (r.chave === chave ? { ...r, dias } : { ...r, dias: r.dias.filter((d) => !dias.includes(d)) })));

  async function salvar(e: FormEvent) {
    e.preventDefault();
    if (pessoa === null) return setErro("Escolha a pessoa pelo nome ou @handle.");
    const validos = regimes.filter((r) => r.dias.length > 0);
    if (validos.length === 0) return setErro("Marque os dias da semana de pelo menos um regime.");
    if (dataFim === "" || dataFim < inicio) return setErro("Confira o prazo: a data final precisa ser depois do início.");
    setOcupado(true);
    setErro(null);
    const regras: RegraNova[] = validos.map((r) => ({
      tipo: r.tipo,
      recorrente: true,
      dias_semana: r.dias,
      data_inicio: inicio,
      data_fim: dataFim,
      observacao: observacao.trim() === "" ? null : observacao.trim(),
    }));
    const r = await cliente.escalaCriar(pessoa.id, regras);
    setOcupado(false);
    if (!r.ok) return setErro(mensagemDaEscala(r));
    avisar(`Escala de ${pessoa.nome} lançada`);
    aoMudar();
    aoFechar();
  }

  const idForm = `${base}-form`;
  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      sobretitulo="Escala"
      titulo="Configurar escala"
      rodape={
        <div className="flex justify-end gap-2">
          <Button variante="fantasma" tamanho="compacto" onClick={aoFechar}>
            Fechar
          </Button>
          <Button type="submit" form={idForm} variante="primaria" tamanho="compacto" disabled={ocupado}>
            {ocupado ? "Lançando…" : "Lançar escala"}
          </Button>
        </div>
      }
    >
      <form id={idForm} onSubmit={(e) => void salvar(e)} noValidate>
        <Campo id={`${base}-pessoa`} rotulo="Pessoa">
          <Combobox
            id={`${base}-pessoa`}
            valor={alvo}
            placeholder="Marcar pessoa (nome ou @handle)…"
            buscaPlaceholder="Nome ou @handle…"
            vazio="Ninguém que você possa escalar."
            opcoes={gerenciaveis.map((p) => ({
              valor: p.id,
              rotulo: p.handle ? `${p.nome} @${p.handle}` : p.nome,
              avatar: p.nome,
              avatarId: p.id,
              avatarVersao: p.avatar_versao,
              palavras: p.handle ?? "",
            }))}
            aoMudar={setAlvo}
          />
        </Campo>

        {pessoa !== null && pessoa.regras.length > 0 && (
          <section aria-label={`Escala vigente de ${pessoa.nome}`} className="mb-4">
            <h3 className="etiqueta m-0 mb-2 text-texto-fraco">Escala vigente</h3>
            <ul className="m-0 grid list-none gap-2 p-0">
              {pessoa.regras.map((r) => (
                <LinhaDaRegra key={r.id} regra={r} pessoa={pessoa} hoje={hoje} cliente={cliente} aoMudar={aoMudar} />
              ))}
            </ul>
          </section>
        )}

        <h3 className="etiqueta m-0 mb-2 text-texto-fraco">Novos regimes</h3>
        <ul className="m-0 mb-2 grid list-none gap-2 p-0">
          {regimes.map((r, i) => (
            <li key={r.chave} className="rounded-campo border border-borda-cartao bg-cartao p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <Seletor aria-label={`Tipo do regime ${i + 1}`} value={r.tipo} aoMudar={(escolha) => setRegimes((a) => a.map((x) => (x.chave === r.chave ? { ...x, tipo: escolha as TipoEscala } : x)))} className="w-44">
                  {TIPOS_ESCALA.map((t) => (
                    <option key={t} value={t}>
                      {ROTULO_ESCALA[t]}
                    </option>
                  ))}
                </Seletor>
                {regimes.length > 1 && (
                  <Button variante="fantasma" tamanho="compacto" aria-label={`Tirar o regime ${i + 1}`} onClick={() => setRegimes((a) => a.filter((x) => x.chave !== r.chave))}>
                    <Trash2 aria-hidden="true" focusable="false" size={14} />
                  </Button>
                )}
              </div>
              <SeletorDeDias rotulo={`Dias do regime ${ROTULO_ESCALA[r.tipo]}`} valor={r.dias} aoMudar={(d) => mudarDias(r.chave, d)} />
            </li>
          ))}
        </ul>
        {regimes.length < 6 && (
          <Button variante="fantasma" tamanho="compacto" className="mb-4" onClick={() => setRegimes((a) => [...a, { chave: Math.max(...a.map((x) => x.chave)) + 1, tipo: "home_office", dias: [] }])}>
            <Plus aria-hidden="true" focusable="false" size={14} />
            Adicionar regime
          </Button>
        )}

        <fieldset className="m-0 mb-4 border-0 p-0">
          <legend className="etiqueta mb-2 p-0 text-texto-fraco">Prazo de vigência</legend>
          <div role="group" aria-label="Prazos rápidos" className="mb-2 flex flex-wrap gap-1.5">
            {PRAZOS_RAPIDOS.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={prazo === p.id}
                onClick={() => setPrazo(p.id)}
                className={cn(
                  "h-8 cursor-pointer rounded-pilula border px-3 text-xs font-semibold transicao active:scale-[0.97]",
                  prazo === p.id ? "border-primaria bg-primaria text-sobre-primaria" : "border-borda bg-superficie text-texto",
                )}
              >
                {p.rotulo}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={prazo === "personalizado"}
              onClick={() => setPrazo("personalizado")}
              className={cn(
                "h-8 cursor-pointer rounded-pilula border px-3 text-xs font-semibold transicao active:scale-[0.97]",
                prazo === "personalizado" ? "border-primaria bg-primaria text-sobre-primaria" : "border-borda bg-superficie text-texto",
              )}
            >
              Data final
            </button>
          </div>
          <div className="grid gap-x-3 sm:grid-cols-2">
            <Campo id={`${base}-inicio`} rotulo="Começa em">
              <Input id={`${base}-inicio`} type="date" value={inicio} onChange={(e) => setInicio(e.target.value)} />
            </Campo>
            {prazo === "personalizado" ? (
              <Campo id={`${base}-fim`} rotulo="Termina em">
                <Input id={`${base}-fim`} type="date" value={fimPersonalizado} min={inicio} onChange={(e) => setFimPersonalizado(e.target.value)} />
              </Campo>
            ) : (
              <p className="m-0 self-end pb-3 text-sm text-texto-fraco tabular-nums">Termina em {dataFim === "" ? "—" : dataCurta(dataFim)}</p>
            )}
          </div>
        </fieldset>
        <Campo id={`${base}-obs`} rotulo="Observação (opcional)">
          <Input id={`${base}-obs`} value={observacao} maxLength={200} onChange={(e) => setObservacao(e.target.value)} />
        </Campo>
        <p className="mt-0 mb-2 text-xs text-texto-fraco">A pessoa recebe um único aviso no sininho. Não precisa confirmar.</p>
        {erro !== null && (
          <Alert variante="perigo" className="mb-0">
            {erro}
          </Alert>
        )}
      </form>
    </Dialog>
  );
}

interface ExcecaoProps {
  cliente: ClienteAgenda;
  pessoa: PessoaDaEscala;
  dia: string;
  celula: DiaDaEscala | undefined;
  aoFechar: () => void;
  aoMudar: () => void;
  /** Abre o "Configurar escala" já nesta pessoa (a escala recorrente dela). */
  aoEditarRecorrente: () => void;
}

/** Clique numa célula: lança uma EXCEÇÃO para aquele dia (ou período curto), que vale sobre a escala recorrente. */
export function ModalExcecao({ cliente, pessoa, dia, celula, aoFechar, aoMudar, aoEditarRecorrente }: ExcecaoProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const [tipo, setTipo] = useState<TipoEscala>("folga");
  const [ate, setAte] = useState("");
  const [observacao, setObservacao] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const temRecorrente = pessoa.regras.some((r) => r.recorrente);

  async function lancar(e: FormEvent) {
    e.preventDefault();
    if (ate !== "" && ate < dia) return setErro("A data final não pode ser antes do dia escolhido.");
    setOcupado(true);
    setErro(null);
    const r = await cliente.escalaCriar(pessoa.id, [
      { tipo, recorrente: false, data_inicio: dia, data_fim: ate === "" ? dia : ate, observacao: observacao.trim() === "" ? null : observacao.trim() },
    ]);
    setOcupado(false);
    if (!r.ok) return setErro(mensagemDaEscala(r));
    avisar(`Exceção lançada para ${pessoa.nome}`);
    aoMudar();
    aoFechar();
  }

  async function removerExcecao() {
    if (celula?.regra_id == null) return;
    setOcupado(true);
    setErro(null);
    const r = await cliente.escalaEncerrar(celula.regra_id);
    setOcupado(false);
    if (!r.ok) return setErro(mensagemDaEscala(r));
    avisar("Exceção removida");
    aoMudar();
    aoFechar();
  }

  const idForm = `${base}-form`;
  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      sobretitulo={`${pessoa.nome} · ${diaComSemana(dia)}`}
      titulo="Exceção na escala"
      rodape={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {temRecorrente && (
            <Button variante="fantasma" tamanho="compacto" className="mr-auto" onClick={aoEditarRecorrente}>
              Editar escala recorrente
            </Button>
          )}
          <Button variante="fantasma" tamanho="compacto" onClick={aoFechar}>
            Fechar
          </Button>
          <Button type="submit" form={idForm} variante="primaria" tamanho="compacto" disabled={ocupado}>
            {ocupado ? "Lançando…" : "Lançar exceção"}
          </Button>
        </div>
      }
    >
      <p className="mt-0 mb-3 flex flex-wrap items-center gap-2 text-sm text-texto-fraco">
        Neste dia:
        {celula?.tipo ? <SeloDoTipo tipo={celula.tipo} /> : <span>sem escala</span>}
        {celula?.origem === "recorrente" && <span>(da escala recorrente)</span>}
        {celula?.origem === "excecao" && <span>(exceção)</span>}
      </p>
      <form id={idForm} onSubmit={(e) => void lancar(e)} noValidate>
        <Campo id={`${base}-tipo`} rotulo="Tipo" dica="A exceção vale sobre a escala recorrente neste dia, sem apagá-la.">
          <Seletor id={`${base}-tipo`} value={tipo} aoMudar={(escolha) => setTipo(escolha as TipoEscala)}>
            {TIPOS_ESCALA.map((t) => (
              <option key={t} value={t}>
                {ROTULO_ESCALA[t]}
              </option>
            ))}
          </Seletor>
        </Campo>
        <Campo id={`${base}-ate`} rotulo="Até (opcional, para um período como Férias)">
          <Input id={`${base}-ate`} type="date" value={ate} min={dia} onChange={(e) => setAte(e.target.value)} />
        </Campo>
        <Campo id={`${base}-obs`} rotulo="Observação (opcional)">
          <Input id={`${base}-obs`} value={observacao} maxLength={200} onChange={(e) => setObservacao(e.target.value)} />
        </Campo>
        {erro !== null && (
          <Alert variante="perigo" className="mb-2">
            {erro}
          </Alert>
        )}
      </form>
      {celula?.origem === "excecao" && (
        <Button variante="perigo" tamanho="compacto" disabled={ocupado} onClick={() => void removerExcecao()}>
          <Trash2 aria-hidden="true" focusable="false" size={14} />
          Remover esta exceção (o período inteiro)
        </Button>
      )}
    </Dialog>
  );
}
