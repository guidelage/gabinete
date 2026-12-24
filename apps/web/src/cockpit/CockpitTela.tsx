import { BookOpen, Snowflake } from "lucide-react";
import { useId, useMemo, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Campo } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Input } from "../components/ui/input";
import { Interruptor } from "../components/ui/interruptor";
import { Label } from "../components/ui/label";
import { SegmentedControl } from "../components/ui/segmented-control";
import { useAvisos } from "../components/ui/toast";
import { mensagemDeErro } from "../mesa/regras";
import { AbaComparativo, anosDoSeletor } from "./AbaComparativo";
import { AbaDigital } from "./AbaDigital";
import { AbaInstitucional } from "./AbaInstitucional";
import { AbaSnapshotsMetas } from "./AbaSnapshotsMetas";
import { AbaVisaoGeral } from "./AbaVisaoGeral";
import { criarClienteCockpit, RECORTES, ROTULO_RECORTE, type ClienteCockpit, type Recorte } from "./api";
import { anoDeBrasilia } from "./pecas";

type Aba = "visao" | "digital" | "institucional" | "comparativo" | "snapshots";

function CongelarSnapshot({ cliente, anos, anoInicial, recorteInicial, aoFechar, aoCriado }: { cliente: ClienteCockpit; anos: readonly number[]; anoInicial: number; recorteInicial: Recorte; aoFechar: () => void; aoCriado: () => void }) {
  const { avisar } = useAvisos();
  const id = useId();
  // O recorte e o ano valem só para este snapshot: quem congela confirma aqui, sem depender do filtro da tela.
  const [ano, setAno] = useState(anoInicial);
  const [recorte, setRecorte] = useState<Recorte>(recorteInicial);
  const [titulo, setTitulo] = useState(`${ROTULO_RECORTE[recorteInicial]} de ${anoInicial}`);
  const [tituloEditado, setTituloEditado] = useState(false);
  const [comLeitura, setComLeitura] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const tituloValido = titulo.trim().length >= 3 && titulo.trim().length <= 120;

  // Enquanto a pessoa não mexe no título, ele acompanha o período escolhido.
  const trocarPeriodo = (novoAno: number, novoRecorte: Recorte) => {
    setAno(novoAno);
    setRecorte(novoRecorte);
    if (!tituloEditado) setTitulo(`${ROTULO_RECORTE[novoRecorte]} de ${novoAno}`);
  };

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    if (!tituloValido) return setErro("O título precisa ter de 3 a 120 caracteres.");
    setErro(null);
    setEnviando(true);
    void cliente.criarSnapshot({ titulo: titulo.trim(), ano, recorte, com_leitura: comLeitura }).then((r) => {
      setEnviando(false);
      if (!r.ok) return setErro(mensagemDeErro(r));
      avisar("Snapshot congelado.", "sucesso");
      aoCriado();
    });
  };

  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      titulo="Congelar snapshot"
      sobretitulo="Foto imutável do período"
      rodape={
        <div className="flex justify-end gap-2">
          <Button onClick={aoFechar}>Cancelar</Button>
          <Button type="submit" form={`${id}-form`} variante="primaria" disabled={enviando}>
            {enviando ? "Congelando…" : "Congelar snapshot"}
          </Button>
        </div>
      }
    >
      <form id={`${id}-form`} onSubmit={enviar} noValidate>
        {erro !== null && <Alert variante="perigo">{erro}</Alert>}
        <p className="m-0 mb-4 text-sm text-texto-fraco">
          Guarda os números do período escolhido como estão agora. Depois de congelado, o snapshot não muda; só pode ser excluído.
        </p>
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <div>
            <Label htmlFor={`${id}-ano`}>Ano</Label>
            <Seletor id={`${id}-ano`} value={ano} aoMudar={(escolha) => trocarPeriodo(Number(escolha), recorte)} className="w-28">
              {anos.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Seletor>
          </div>
          <div>
            <Label htmlFor={`${id}-recorte`}>Recorte</Label>
            <Seletor id={`${id}-recorte`} value={recorte} aoMudar={(escolha) => trocarPeriodo(ano, escolha as Recorte)} className="w-36">
              {RECORTES.map((r) => (
                <option key={r} value={r}>
                  {ROTULO_RECORTE[r]}
                </option>
              ))}
            </Seletor>
          </div>
        </div>
        <Campo id={`${id}-titulo`} rotulo="Título" dica="De 3 a 120 caracteres.">
          <Input
            id={`${id}-titulo`}
            value={titulo}
            maxLength={120}
            autoComplete="off"
            aria-describedby={`${id}-titulo-dica`}
            onChange={(e) => {
              setTitulo(e.target.value);
              setTituloEditado(true);
            }}
          />
        </Campo>
        <Interruptor checked={comLeitura} onChange={(e) => setComLeitura(e.target.checked)}>
          Incluir a leitura estratégica
        </Interruptor>
      </form>
    </Dialog>
  );
}

/**
 * Como ler os números: o texto que antes se repetia em rodapés de cada bloco mora aqui, uma vez. As frases seguem as notas do
 * servidor (`cockpit/montagem.py`): nada novo é afirmado aqui.
 */
const METODOLOGIA: readonly { titulo: string; texto: string }[] = [
  { titulo: "Fluxo × estoque", texto: "Fluxo é o que foi produzido no período; estoque é a base acumulada (seguidores, contatos). Os dois não se somam." },
  {
    titulo: "Base somada (heterogênea)",
    texto: "Soma seguidores e inscritos de redes diferentes com contatos cadastrados no CRM30. Uma mesma pessoa pode estar em mais de um canal, então o total não é número de pessoas únicas.",
  },
  { titulo: "Sem dado (—) × zero (0)", texto: "Mês ou período sem coleta ou registro aparece como — (sem dado); o Cockpit nunca estima nem preenche com zero. O 0 é um registro real de nada ocorrido." },
  { titulo: "Período em andamento", texto: "Os valores são parciais e não há variação contra o período anterior, que já está fechado." },
  { titulo: "Só números agregados", texto: "Nenhum dado de cidadão passa por aqui: só contagens e rótulos de categoria, e a leitura estratégica usa apenas esses números." },
];

function Metodologia({ aoFechar }: { aoFechar: () => void }) {
  return (
    <Dialog aberto aoFechar={aoFechar} titulo="Como ler os números" sobretitulo="Metodologia">
      <dl data-metodologia="" className="m-0 space-y-3">
        {METODOLOGIA.map((m) => (
          <div key={m.titulo}>
            <dt className="text-sm font-semibold text-texto">{m.titulo}</dt>
            <dd className="m-0 mt-0.5 text-sm leading-relaxed text-texto-fraco">{m.texto}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

/** Cada filtro só aparece na aba em que atua: Recorte na Visão Geral; Ano nas abas de ano único; o Comparativo tem os seus. */
const FILTROS: Record<Aba, { ano: boolean; recorte: boolean }> = {
  visao: { ano: true, recorte: true },
  digital: { ano: true, recorte: false },
  institucional: { ano: true, recorte: false },
  comparativo: { ano: false, recorte: false },
  snapshots: { ano: true, recorte: false },
};

/**
 * Cockpit Executivo (#/cockpit): números agregados do mandato (Flow30, Disk30, CRM30, Agenda, Redes, Imprensa, Território e
 * Fiscal30), só para Chefia e Deputado. Cada indicador leva o selo da fonte e a separação entre fluxo e estoque.
 */
export function CockpitTela({ cliente, anoAtual }: { cliente?: ClienteCockpit; anoAtual?: number }) {
  const api = useMemo(() => cliente ?? criarClienteCockpit(), [cliente]);
  const hoje = useMemo(() => anoAtual ?? anoDeBrasilia(), [anoAtual]);
  const anos = useMemo(() => anosDoSeletor(hoje), [hoje]);
  const idAno = useId();
  const idRecorte = useId();
  const [aba, setAba] = useState<Aba>("visao");
  const [ano, setAno] = useState(hoje);
  const [recorte, setRecorte] = useState<Recorte>("ANUAL");
  const [congelando, setCongelando] = useState(false);
  const [metodologia, setMetodologia] = useState(false);
  const [versao, setVersao] = useState(0);
  const filtros = FILTROS[aba];
  // Um único aviso de período parcial, no cabeçalho (antes, cada cartão repetia "período em andamento").
  const periodoAberto = ano === hoje ? `${ano} em andamento` : ano > hoje ? `${ano} ainda não começou` : null;

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-col gap-4 border-b border-borda pb-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <p className="etiqueta m-0 text-texto-fraco">Visão executiva do mandato</p>
            <h1 className="m-0 mt-1 font-display text-2xl font-extrabold tracking-tight text-texto">Cockpit de Gestão do Mandato</h1>
            <p className="m-0 mt-1.5 flex flex-wrap items-center gap-2 text-sm text-texto-fraco">
              <Badge variante="sucesso">Base30 · tempo real</Badge>
              {periodoAberto !== null && aba !== "comparativo" && (
                <Badge data-periodo-aberto="" className="tabular-nums">
                  {periodoAberto}
                </Badge>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            {filtros.ano && (
              <div>
                <Label htmlFor={idAno}>Ano</Label>
                <Seletor id={idAno} value={ano} aoMudar={(escolha) => setAno(Number(escolha))} className="w-28">
                  {anos.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </Seletor>
              </div>
            )}
            {filtros.recorte && (
              <div>
                <Label htmlFor={idRecorte}>Recorte</Label>
                <Seletor id={idRecorte} value={recorte} aoMudar={(escolha) => setRecorte(escolha as Recorte)} className="w-36">
                  {RECORTES.map((r) => (
                    <option key={r} value={r}>
                      {ROTULO_RECORTE[r]}
                    </option>
                  ))}
                </Seletor>
              </div>
            )}
            <Button variante="secundaria" onClick={() => setMetodologia(true)}>
              <BookOpen aria-hidden="true" focusable="false" size={16} />
              Metodologia
            </Button>
            <Button variante="primaria" onClick={() => setCongelando(true)}>
              <Snowflake aria-hidden="true" focusable="false" size={16} />
              Congelar snapshot
            </Button>
          </div>
        </div>
        <SegmentedControl<Aba>
          rotulo="Seções do Cockpit"
          valor={aba}
          aoMudar={setAba}
          className="w-fit"
          opcoes={[
            { valor: "visao", rotulo: "Visão Geral" },
            { valor: "digital", rotulo: "Digital" },
            { valor: "institucional", rotulo: "Institucional" },
            { valor: "comparativo", rotulo: "Comparativo" },
            { valor: "snapshots", rotulo: "Snapshots & Metas" },
          ]}
        />
      </header>

      {aba === "visao" && <AbaVisaoGeral cliente={api} ano={ano} recorte={recorte} />}
      {aba === "digital" && <AbaDigital cliente={api} ano={ano} />}
      {aba === "institucional" && <AbaInstitucional cliente={api} ano={ano} />}
      {aba === "comparativo" && <AbaComparativo cliente={api} anos={anos} anoInicial={ano} recorteInicial={recorte} />}
      {aba === "snapshots" && <AbaSnapshotsMetas cliente={api} ano={ano} versao={versao} aoCongelar={() => setCongelando(true)} />}

      {metodologia && <Metodologia aoFechar={() => setMetodologia(false)} />}
      {congelando && (
        <CongelarSnapshot
          cliente={api}
          anos={anos}
          anoInicial={ano}
          recorteInicial={recorte}
          aoFechar={() => setCongelando(false)}
          aoCriado={() => {
            setCongelando(false);
            setVersao((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}
