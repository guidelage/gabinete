import { useEffect, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo, Select, Textarea, descritoPor } from "../components/ui/campos";
import { Combobox } from "../components/ui/combobox";
import { DatePicker } from "../components/ui/date-picker";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import type { Area, Card, ClienteMesa, Falha, Membro, TipoCard } from "./api";
import { ROTULO_ESFORCO, mensagemDeErro } from "./regras";

interface NovoCardProps {
  cliente: ClienteMesa;
  area: Area;
  membros: Membro[];
  /** Coluna de onde veio o "+ Adicionar card" (Backlog ou A fazer). */
  statusInicial?: "backlog" | "a_fazer";
  aoFechar: () => void;
  aoCriar: (card: Card) => void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Erros = Partial<Record<"titulo" | "rotina" | "iniciativa", string>>;

/** Formulário de card novo. A validação aqui só adianta o aviso; quem decide é a API e o banco. */
export function NovoCard({ cliente, area, membros, statusInicial = "backlog", aoFechar, aoCriar }: NovoCardProps) {
  const [titulo, setTitulo] = useState("");
  const [descricao, setDescricao] = useState("");
  const [origem, setOrigem] = useState<"rotina" | "iniciativa">("rotina");
  const [rotina, setRotina] = useState("");
  const [iniciativa, setIniciativa] = useState("");
  const [responsavel, setResponsavel] = useState("");
  const [prioridade, setPrioridade] = useState("media");
  const [tamanho, setTamanho] = useState("M");
  const [prazo, setPrazo] = useState("");
  const [status, setStatus] = useState<string>(statusInicial);
  const [confidencialidade, setConfidencialidade] = useState("interno");
  const [tipos, setTipos] = useState<TipoCard[]>([]);
  const [tipo, setTipo] = useState("");
  const [erros, setErros] = useState<Erros>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const [ocupado, setOcupado] = useState(false);

  // Tipos da área (catálogo). Sem tipo, o card não tem SLA; a política vem do banco, nunca da tela.
  useEffect(() => {
    let vivo = true;
    void cliente.tipos(area.id).then((r) => {
      if (vivo) setTipos(r.ok ? r.dados : []);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, area.id]);
  const escolhido = tipos.find((t) => t.id === tipo);
  const dicaTipo = !escolhido
    ? "Sem tipo, o card não tem SLA."
    : escolhido.primeira_acao_du === null && escolhido.conclusao_du === null
      ? "Este tipo não tem SLA definido."
      : `SLA em dias úteis: ${[
          escolhido.primeira_acao_du !== null ? `1ª ação em ${escolhido.primeira_acao_du}` : null,
          escolhido.conclusao_du !== null ? `conclusão em ${escolhido.conclusao_du}` : null,
        ]
          .filter(Boolean)
          .join(", ")}. Conta pelo calendário oficial; "aguardando terceiro" pausa.`;

  function validar(): Erros {
    const e: Erros = {};
    const t = titulo.trim();
    if (t.length === 0) e.titulo = "Informe o título.";
    else if (t.length > 200) e.titulo = "O título tem no máximo 200 caracteres.";
    if (origem === "rotina" && rotina.trim().length === 0) e.rotina = "Descreva a rotina.";
    if (origem === "iniciativa" && !UUID.test(iniciativa.trim())) e.iniciativa = "Cole o identificador da iniciativa.";
    return e;
  }

  async function aoEnviar(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const e = validar();
    setErros(e);
    if (Object.keys(e).length > 0) {
      // Foco no primeiro campo com erro, pela ordem do formulário (o campo já existe; o aria-invalid vem no render).
      const primeiro = (["titulo", "rotina", "iniciativa"] as const).find((k) => e[k] !== undefined);
      if (primeiro) document.getElementById(`nc-${primeiro}`)?.focus();
      return;
    }
    setOcupado(true);
    setFalha(null);
    const r = await cliente.criar({
      titulo: titulo.trim(),
      descricao,
      area_id: area.id,
      origem,
      ...(origem === "rotina" ? { rotina_descricao: rotina.trim() } : { iniciativa_id: iniciativa.trim() }),
      tipo_demanda_id: tipo || null,
      responsavel_id: responsavel || null,
      prioridade,
      tamanho,
      prazo_interno: prazo || null,
      status,
      confidencialidade,
    });
    setOcupado(false);
    if (!r.ok) {
      setFalha(r);
      return;
    }
    aoCriar(r.dados);
  }

  return (
    <Dialog aberto aoFechar={aoFechar} sobretitulo={area.nome} titulo="Novo card">
      {falha && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
      <form onSubmit={(e) => void aoEnviar(e)} noValidate aria-label="Novo card">
        <Campo id="nc-titulo" rotulo="Título" erro={erros.titulo}>
          <Input
            id="nc-titulo"
            value={titulo}
            maxLength={200}
            required
            aria-invalid={erros.titulo !== undefined}
            aria-describedby={descritoPor("nc-titulo", erros.titulo)}
            onChange={(e) => setTitulo(e.target.value)}
          />
        </Campo>
        <Campo id="nc-descricao" rotulo="Descrição">
          <Textarea id="nc-descricao" value={descricao} maxLength={10000} onChange={(e) => setDescricao(e.target.value)} />
        </Campo>
        <div className="grid gap-x-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Campo id="nc-tipo" rotulo="Tipo" dica={dicaTipo}>
              <Select id="nc-tipo" value={tipo} aria-describedby="nc-tipo-dica" onChange={(e) => setTipo(e.target.value)}>
                <option value="">Sem tipo (sem SLA)</option>
                {tipos.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.nome}
                  </option>
                ))}
              </Select>
            </Campo>
          </div>
          <Campo id="nc-origem" rotulo="Origem">
            <Select id="nc-origem" value={origem} onChange={(e) => setOrigem(e.target.value as "rotina" | "iniciativa")}>
              <option value="rotina">Rotina</option>
              <option value="iniciativa">Iniciativa (GIP)</option>
            </Select>
          </Campo>
          {origem === "rotina" ? (
            <Campo id="nc-rotina" rotulo="Rotina" erro={erros.rotina}>
              <Input
                id="nc-rotina"
                value={rotina}
                maxLength={500}
                aria-invalid={erros.rotina !== undefined}
                aria-describedby={descritoPor("nc-rotina", erros.rotina)}
                onChange={(e) => setRotina(e.target.value)}
              />
            </Campo>
          ) : (
            <Campo
              id="nc-iniciativa"
              rotulo="Identificador da iniciativa"
              erro={erros.iniciativa}
              dica="Enquanto não há tela do GIP, cole o identificador."
            >
              <Input
                id="nc-iniciativa"
                value={iniciativa}
                aria-invalid={erros.iniciativa !== undefined}
                aria-describedby={descritoPor("nc-iniciativa", erros.iniciativa, "dica")}
                onChange={(e) => setIniciativa(e.target.value)}
              />
            </Campo>
          )}
          <Campo id="nc-responsavel" rotulo="Responsável">
            <Combobox
              id="nc-responsavel"
              valor={responsavel}
              buscaPlaceholder="Buscar pessoa…"
              opcoes={[
                { valor: "", rotulo: "Sem responsável", avatar: null },
                ...membros.map((m) => ({ valor: m.id, rotulo: m.nome, avatar: m.nome, avatarId: m.id, avatarVersao: m.avatar_versao })),
              ]}
              aoMudar={setResponsavel}
            />
          </Campo>
          <Campo id="nc-prazo" rotulo="Prazo interno">
            <DatePicker id="nc-prazo" valor={prazo} aoMudar={setPrazo} placeholder="Sem prazo" />
          </Campo>
          <Campo id="nc-prioridade" rotulo="Prioridade">
            <Select id="nc-prioridade" value={prioridade} onChange={(e) => setPrioridade(e.target.value)}>
              <option value="baixa">Baixa</option>
              <option value="media">Média</option>
              <option value="alta">Alta</option>
              <option value="urgente">Urgente</option>
            </Select>
          </Campo>
          <Campo id="nc-tamanho" rotulo="Esforço" dica="Estimativa de trabalho, não o tamanho do card na tela.">
            <Select
              id="nc-tamanho"
              value={tamanho}
              aria-describedby="nc-tamanho-dica"
              onChange={(e) => setTamanho(e.target.value)}
            >
              {(["P", "M", "G"] as const).map((t) => (
                <option key={t} value={t}>
                  {ROTULO_ESFORCO[t]}
                </option>
              ))}
            </Select>
          </Campo>
          <Campo id="nc-status" rotulo="Começa em">
            <Select id="nc-status" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="backlog">Backlog</option>
              <option value="a_fazer">A fazer</option>
            </Select>
          </Campo>
          <Campo
            id="nc-confidencialidade"
            rotulo="Confidencialidade"
            dica="Restrito: só coordenação e assessoria da área, quem criou, o responsável, chefia e deputado."
          >
            <Select
              id="nc-confidencialidade"
              value={confidencialidade}
              aria-describedby="nc-confidencialidade-dica"
              onChange={(e) => setConfidencialidade(e.target.value)}
            >
              <option value="interno">Interno</option>
              <option value="restrito">Restrito</option>
            </Select>
          </Campo>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variante="primaria" disabled={ocupado}>
            Criar card
          </Button>
          <Button onClick={aoFechar}>Cancelar</Button>
        </div>
      </form>
    </Dialog>
  );
}
