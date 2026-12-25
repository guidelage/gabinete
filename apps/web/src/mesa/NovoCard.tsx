import { useEffect, useMemo, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo, Textarea, descritoPor } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Combobox } from "../components/ui/combobox";
import { DatePicker } from "../components/ui/date-picker";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { useAvisos } from "../components/ui/toast";
import { CampoMencoes } from "../atende/CampoMencoes";
import { CampoRevisor } from "./CampoRevisor";
import { CamposPrazoExterno } from "./CamposPrazoExterno";
import type { Area, Card, ClienteMesa, Etiqueta, Falha, Membro, Mencionavel, TipoCard } from "./api";
import { EtiquetaPilula } from "./EtiquetaPilula";
import { MarcarPessoas, convidarMarcadas, marcarPessoa, membroComoMencionavel } from "./MarcarPessoas";
import { errosDoPrazoExterno, mensagemDeErro } from "./regras";

interface NovoCardProps {
  cliente: ClienteMesa;
  /** A área do card (visão de uma área). Sem ela, vale `areasDestino`: a pessoa escolhe a área antes de salvar. */
  area?: Area;
  /** Modo "Todas as áreas": as áreas em que a pessoa pode criar card; a escolha é obrigatória e começa vazia. */
  areasDestino?: Area[];
  membros: Membro[];
  /** Coluna de onde veio o "+ Adicionar card" (Backlog ou A fazer). */
  statusInicial?: "backlog" | "a_fazer";
  aoFechar: () => void;
  aoCriar: (card: Card) => void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Erros = Partial<Record<"area" | "titulo" | "iniciativa" | "base" | "url", string>>;

/** Formulário de card novo. A validação aqui só adianta o aviso; quem decide é a API e o banco. */
export function NovoCard({
  cliente,
  area: areaDaTela,
  areasDestino = [],
  membros: membrosDaTela,
  statusInicial = "backlog",
  aoFechar,
  aoCriar,
}: NovoCardProps) {
  const [areaEscolhida, setAreaEscolhida] = useState("");
  const escolhendo = areaDaTela === undefined;
  const area = areaDaTela ?? areasDestino.find((a) => a.id === areaEscolhida);
  const [membrosEscolhidos, setMembrosEscolhidos] = useState<Membro[]>([]);
  const membros = escolhendo ? membrosEscolhidos : membrosDaTela;
  const pessoasMarcaveis = useMemo(() => membros.map(membroComoMencionavel), [membros]);
  const [titulo, setTitulo] = useState("");
  const { avisar } = useAvisos();
  const [descricao, setDescricao] = useState("");
  const [marcadas, setMarcadas] = useState<Mencionavel[]>([]);
  const [origem, setOrigem] = useState<"rotina" | "iniciativa">("rotina");
  const [rotina, setRotina] = useState("");
  const [iniciativa, setIniciativa] = useState("");
  const [responsavel, setResponsavel] = useState("");
  const [revisor, setRevisor] = useState("");
  const [prioridade, setPrioridade] = useState("media");
  const [prazo, setPrazo] = useState("");
  const [externo, setExterno] = useState({ data: "", base: "", url: "" });
  const [status, setStatus] = useState<string>(statusInicial);
  const [confidencialidade, setConfidencialidade] = useState("interno");
  const [tipos, setTipos] = useState<TipoCard[]>([]);
  const [tipo, setTipo] = useState("");
  const [erros, setErros] = useState<Erros>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [maisAberto, setMaisAberto] = useState(false);
  const [etiquetas, setEtiquetas] = useState<Etiqueta[]>([]);
  const [etiquetasMarcadas, setEtiquetasMarcadas] = useState<string[]>([]);
  const [semEtiquetas, setSemEtiquetas] = useState(false);
  const [tentativa, setTentativa] = useState(0);

  // Tipos da área (catálogo). Sem tipo, o card não tem SLA; a política vem do banco, nunca da tela.
  const areaIdAlvo = area?.id;
  useEffect(() => {
    if (areaIdAlvo === undefined) {
      setTipos([]);
      return;
    }
    let vivo = true;
    void cliente.tipos(areaIdAlvo).then((r) => {
      if (vivo) setTipos(r.ok ? r.dados : []);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, areaIdAlvo]);
  useEffect(() => {
    setEtiquetas([]);
    setEtiquetasMarcadas([]);
    setSemEtiquetas(false);
    if (areaIdAlvo === undefined) return;
    let vivo = true;
    cliente
      .etiquetas(areaIdAlvo)
      .then((r) => {
        if (!vivo) return;
        if (r.ok) setEtiquetas(r.dados);
        else setSemEtiquetas(true);
      })
      .catch(() => vivo && setSemEtiquetas(true));
    return () => {
      vivo = false;
    };
  }, [cliente, areaIdAlvo, tentativa]);
  // No modo "Todas as áreas" quem pode ser responsável depende da área escolhida.
  useEffect(() => {
    if (!escolhendo || areaIdAlvo === undefined) {
      setMembrosEscolhidos([]);
      return;
    }
    let vivo = true;
    void cliente.membros(areaIdAlvo).then((r) => {
      if (vivo) setMembrosEscolhidos(r.ok ? r.dados : []);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, escolhendo, areaIdAlvo]);
  function escolherArea(id: string) {
    setAreaEscolhida(id);
    setTipo("");
    setResponsavel("");
    setRevisor("");
    setErros((atuais) => {
      const resto = { ...atuais };
      delete resto.area;
      return resto;
    });
  }
  const escolhido = tipos.find((t) => t.id === tipo);
  const dicaTipo = !escolhido
    ? "Sem tipo, o card não tem prazo automático."
    : escolhido.primeira_acao_du === null && escolhido.conclusao_du === null
      ? "Este tipo não tem prazo automático definido."
      : `Prazo em dias úteis: ${[
          escolhido.primeira_acao_du !== null ? `1ª ação em ${escolhido.primeira_acao_du}` : null,
          escolhido.conclusao_du !== null ? `conclusão em ${escolhido.conclusao_du}` : null,
        ]
          .filter(Boolean)
          .join(", ")}. Conta pelo calendário oficial; "aguardando terceiro" pausa.`;

  // Um campo só: à vista quando o tipo pede revisão, senão dentro de "Mais opções".
  const campoRevisor = (
    <Campo id="nc-revisor" rotulo="Revisor" dica="Quem é avisado quando o card entra em revisão.">
      <CampoRevisor id="nc-revisor" valor={revisor} membros={membros} aoMudar={setRevisor} />
    </Campo>
  );
  const pedeRevisao = escolhido?.exige_revisao === true;

  function validar(): Erros {
    const e: Erros = {};
    if (area === undefined) e.area = "Escolha a área do card.";
    const t = titulo.trim();
    if (t.length === 0) e.titulo = "Informe o título.";
    else if (t.length > 200) e.titulo = "O título tem no máximo 200 caracteres.";
    if (origem === "iniciativa" && !UUID.test(iniciativa.trim())) e.iniciativa = "Cole o identificador da iniciativa.";
    return { ...e, ...errosDoPrazoExterno(externo.data, externo.base, externo.url) };
  }

  async function aoEnviar(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    if (ocupado) return;
    const e = validar();
    setErros(e);
    if (Object.keys(e).length > 0) {
      // Foco no primeiro campo com erro, pela ordem do formulário (o campo já existe; o aria-invalid vem no render).
      const primeiro = (["area", "titulo", "iniciativa", "base", "url"] as const).find((k) => e[k] !== undefined);
      const alvo = primeiro === "base" || primeiro === "url" ? `externo-${primeiro}` : primeiro;
      if (primeiro === "iniciativa" || primeiro === "base" || primeiro === "url") {
        setMaisAberto(true);
        // O campo está dentro do bloco recolhido: só aceita foco depois de o bloco abrir.
        document.getElementById("nc-mais")?.setAttribute("open", "");
      }
      if (alvo) document.getElementById(`nc-${alvo}`)?.focus();
      return;
    }
    if (area === undefined) return; // `validar` já barrou: a área é obrigatória
    setOcupado(true);
    setFalha(null);
    const r = await cliente.criar({
      titulo: titulo.trim(),
      descricao,
      area_id: area.id,
      origem,
      // O banco exige a rotina; quem não quiser descrevê-la leva o nome do tipo.
      ...(origem === "rotina"
        ? { rotina_descricao: rotina.trim() || escolhido?.nome || "Demanda avulsa" }
        : { iniciativa_id: iniciativa.trim() }),
      tipo_demanda_id: tipo || null,
      responsavel_id: responsavel || null,
      ...(revisor ? { revisor_id: revisor } : {}),
      prioridade,
      prazo_interno: prazo || null,
      ...(externo.data
        ? { prazo_externo: externo.data, prazo_externo_base_legal: externo.base.trim(), prazo_externo_url: externo.url.trim() }
        : {}),
      status,
      confidencialidade,
    });
    // Só se reabilita quando o card NÃO nasceu: depois do POST, um segundo clique criaria outro igual.
    if (!r.ok) {
      setOcupado(false);
      setFalha(r);
      return;
    }
    // Quem foi marcado (chips ou "@") recebe o acesso ao card e um aviso no Sininho. Card restrito não aceita convite.
    const convidar = confidencialidade === "interno" ? marcadas.filter((p) => p.id !== responsavel) : [];
    if (convidar.length > 0) {
      const { falhas } = await convidarMarcadas(cliente.convidar, r.dados.id, convidar);
      if (falhas > 0) avisar(`Card criado, mas ${falhas} pessoa(s) marcada(s) não puderam ser avisadas. Use “Dar acesso” no card.`, "erro");
    }
    let semEtiqueta = 0;
    for (const id of etiquetasMarcadas) {
      if (!(await cliente.aplicarEtiqueta(r.dados.id, id)).ok) semEtiqueta += 1;
    }
    if (semEtiqueta > 0) avisar(`Card criado, mas ${semEtiqueta} etiqueta(s) não foram aplicadas. Aplique-as no card.`, "erro");
    aoCriar(r.dados);
  }

  return (
    <Dialog aberto aoFechar={aoFechar} sobretitulo={area?.nome ?? "Todas as áreas"} titulo="Novo card">
      {falha && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
      <form onSubmit={(e) => void aoEnviar(e)} noValidate aria-label="Novo card">
        {escolhendo && (
          <Campo id="nc-area" rotulo="Área" erro={erros.area} dica="Em qual área o card nasce.">
            <Seletor
              id="nc-area"
              value={areaEscolhida}
              required
              aria-invalid={erros.area !== undefined}
              aria-describedby={descritoPor("nc-area", erros.area, "dica")}
              aoMudar={(escolha) => escolherArea(escolha)}
            >
              <option value="">Escolha a área…</option>
              {areasDestino.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.nome}
                </option>
              ))}
            </Seletor>
          </Campo>
        )}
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
        <div className="grid gap-x-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Campo id="nc-tipo" rotulo="Tipo" dica={dicaTipo}>
              <Seletor id="nc-tipo" value={tipo} aria-describedby="nc-tipo-dica" aoMudar={(escolha) => setTipo(escolha)}>
                <option value="">Sem tipo (sem prazo automático)</option>
                {tipos.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.nome}
                  </option>
                ))}
              </Seletor>
            </Campo>
          </div>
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
          {pedeRevisao && <div className="sm:col-span-2">{campoRevisor}</div>}
        </div>
        <details
          id="nc-mais"
          open={maisAberto}
          onToggle={(e) => setMaisAberto(e.currentTarget.open)}
          className="mb-4"
        >
          <summary className="cursor-pointer rounded-campo px-1 py-1 text-sm font-semibold text-texto-fraco hover:text-texto">
            Mais opções
          </summary>
          <div className="mt-3">
          <Campo id="nc-descricao" rotulo="Descrição">
            <CampoMencoes
              id="nc-descricao"
              rows={4}
              maxLength={10000}
              valor={descricao}
              aoMudar={setDescricao}
              pessoas={pessoasMarcaveis}
              aoMarcar={(p) => setMarcadas((atual) => marcarPessoa(atual, p))}
              dica="Digite @ e o nome ou o @handle para marcar mais gente neste card; cada pessoa marcada ganha acesso e recebe aviso no Sininho."
            />
          </Campo>
          {!pedeRevisao && campoRevisor}
          <CamposPrazoExterno id="nc-externo" valor={externo} erros={erros} aoMudar={setExterno} />
          <div className="grid gap-x-4 sm:grid-cols-2">
            <Campo id="nc-origem" rotulo="Origem">
              <Seletor id="nc-origem" value={origem} aoMudar={(escolha) => setOrigem(escolha as "rotina" | "iniciativa")}>
                <option value="rotina">Rotina</option>
                <option value="iniciativa">Iniciativa (GIP)</option>
              </Seletor>
            </Campo>
            {origem === "rotina" ? (
              <Campo id="nc-rotina" rotulo="Rotina (opcional)" dica="Em branco, usa o nome do tipo ou “Demanda avulsa”.">
                <Input
                  id="nc-rotina"
                  value={rotina}
                  maxLength={500}
                  aria-describedby="nc-rotina-dica"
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
            <Campo
              id="nc-marcadas"
              rotulo="Mais pessoas no card"
              dica={
                confidencialidade === "restrito"
                  ? "Card restrito não aceita convite: só quem a regra de restrito já alcança vê o card."
                  : "Quantas quiser (até 20). Elas ganham acesso ao card e recebem aviso no Sininho. Também vale digitar @ na descrição."
              }
            >
              <MarcarPessoas
                id="nc-marcadas"
                pessoas={pessoasMarcaveis}
                marcadas={marcadas}
                aoMudar={setMarcadas}
                excluir={responsavel ? [responsavel] : []}
                desabilitado={confidencialidade === "restrito"}
              />
            </Campo>
            <Campo id="nc-prioridade" rotulo="Prioridade">
              <Seletor id="nc-prioridade" value={prioridade} aoMudar={(escolha) => setPrioridade(escolha)}>
                <option value="baixa">Baixa</option>
                <option value="media">Média</option>
                <option value="alta">Alta</option>
                <option value="urgente">Urgente</option>
              </Seletor>
            </Campo>
            <Campo id="nc-status" rotulo="Começa em">
              <Seletor id="nc-status" value={status} aoMudar={(escolha) => setStatus(escolha)}>
                <option value="backlog">Backlog</option>
                <option value="a_fazer">A fazer</option>
              </Seletor>
            </Campo>
            <Campo
              id="nc-confidencialidade"
              rotulo="Confidencialidade"
              dica="Restrito: só coordenação e assessoria da área, quem criou, o responsável, chefia e deputado."
            >
              <Seletor
                id="nc-confidencialidade"
                value={confidencialidade}
                aria-describedby="nc-confidencialidade-dica"
                aoMudar={(escolha) => setConfidencialidade(escolha)}
              >
                <option value="interno">Interno</option>
                <option value="restrito">Restrito</option>
              </Seletor>
            </Campo>
          </div>
          {semEtiquetas && (
            <p className="m-0 mb-4 flex flex-wrap items-center gap-2 text-sm text-texto-fraco">
              <span role="status">Não foi possível carregar as etiquetas.</span>
              <Button variante="fantasma" tamanho="compacto" onClick={() => setTentativa((n) => n + 1)}>
                Tentar de novo
              </Button>
            </p>
          )}
          {etiquetas.length > 0 && (
            <fieldset className="m-0 mb-4 border-0 p-0">
              <legend className="mb-1.5 p-0 text-sm font-semibold">Etiquetas</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {etiquetas.map((e) => (
                  <label key={e.id} className="inline-flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      className="caixa-marca shrink-0 cursor-pointer"
                      checked={etiquetasMarcadas.includes(e.id)}
                      onChange={() =>
                        setEtiquetasMarcadas((atual) => (atual.includes(e.id) ? atual.filter((x) => x !== e.id) : [...atual, e.id]))
                      }
                    />
                    <EtiquetaPilula etiqueta={e} />
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          </div>
        </details>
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
