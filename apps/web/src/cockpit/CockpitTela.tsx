import { Snowflake } from "lucide-react";
import { useId, useMemo, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Campo, Select } from "../components/ui/campos";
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

function CongelarSnapshot({ cliente, ano, recorte, aoFechar, aoCriado }: { cliente: ClienteCockpit; ano: number; recorte: Recorte; aoFechar: () => void; aoCriado: () => void }) {
  const { avisar } = useAvisos();
  const id = useId();
  const [titulo, setTitulo] = useState(`${ROTULO_RECORTE[recorte]} de ${ano}`);
  const [comLeitura, setComLeitura] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const tituloValido = titulo.trim().length >= 3 && titulo.trim().length <= 120;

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
          Guarda os números de <span className="font-semibold tabular-nums">{ROTULO_RECORTE[recorte]} de {ano}</span> como estão agora. Depois de congelado, o snapshot não muda; só pode ser excluído.
        </p>
        <Campo id={`${id}-titulo`} rotulo="Título" dica="De 3 a 120 caracteres.">
          <Input id={`${id}-titulo`} value={titulo} maxLength={120} autoComplete="off" aria-describedby={`${id}-titulo-dica`} onChange={(e) => setTitulo(e.target.value)} />
        </Campo>
        <Interruptor checked={comLeitura} onChange={(e) => setComLeitura(e.target.checked)}>
          Incluir a leitura estratégica
        </Interruptor>
      </form>
    </Dialog>
  );
}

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
  const [versao, setVersao] = useState(0);

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-col gap-4 border-b border-borda pb-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <p className="etiqueta m-0 text-texto-fraco">Visão executiva do mandato</p>
            <h1 className="m-0 mt-1 font-display text-2xl font-extrabold tracking-tight text-texto">Cockpit de Gestão do Mandato</h1>
            <p className="m-0 mt-1 flex flex-wrap items-center gap-2 text-sm text-texto-fraco">
              <Badge variante="sucesso">Base30 · tempo real</Badge>
              Só números agregados: nenhum dado de cidadão passa por aqui.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <Label htmlFor={idAno}>Ano</Label>
              <Select id={idAno} value={ano} onChange={(e) => setAno(Number(e.target.value))} className="w-28">
                {anos.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor={idRecorte}>Recorte</Label>
              <Select id={idRecorte} value={recorte} onChange={(e) => setRecorte(e.target.value as Recorte)} className="w-36">
                {RECORTES.map((r) => (
                  <option key={r} value={r}>
                    {ROTULO_RECORTE[r]}
                  </option>
                ))}
              </Select>
            </div>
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
      {aba === "snapshots" && <AbaSnapshotsMetas cliente={api} ano={ano} versao={versao} />}

      {congelando && (
        <CongelarSnapshot
          cliente={api}
          ano={ano}
          recorte={recorte}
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
