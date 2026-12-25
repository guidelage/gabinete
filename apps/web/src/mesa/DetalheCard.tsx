import { MessageSquarePlus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Textarea, descritoPor } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Combobox } from "../components/ui/combobox";
import { DatePicker } from "../components/ui/date-picker";
import { Carregando, Esqueleto, EsqueletoTexto } from "../components/ui/esqueleto";
import { useAvisos } from "../components/ui/toast";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { TextoComMencoes } from "../components/ui/mencao";
import { CampoMencoes } from "../atende/CampoMencoes";
import { Separator } from "../components/ui/separator";
import { cn } from "../lib/cn";
import { BotaoEncaminhar } from "../equipe/ModalEncaminhar";
import type { Area, Card, ClienteMesa, Evento, Falha, Membro, Mencionavel, Prioridade, Status, TipoCard } from "./api";
import { AnexosCard } from "./AnexosCard";
import { ChecklistCard } from "./ChecklistCard";
import { ComentariosCard } from "./ComentariosCard";
import { ConvitesCard } from "./ConvitesCard";
import { DocumentosDrive } from "./DocumentosDrive";
import { MarcarPessoas, convidarMarcadas, marcarPessoa, membroComoMencionavel } from "./MarcarPessoas";
import { EtiquetasCard } from "./EtiquetasCard";
import { LinksCard } from "./LinksCard";
import { PrazosCard } from "./PrazosCard";
import { CampoRevisor } from "./CampoRevisor";
import { CamposPrazoExterno } from "./CamposPrazoExterno";
import { SeguirCard } from "./SeguirCard";
import {
  CLASSE_PRIORIDADE,
  PONTO_PRIORIDADE,
  ROTULO_ACAO,
  proximoPasso,
  ROTULO_PRIORIDADE,
  ROTULO_STATUS,
  TRANSICOES,
  concluivel,
  ehDevolucao,
  dataCurta,
  dataHora,
  mensagemDeErro,
  errosDoPrazoExterno,
} from "./regras";

interface DetalheCardProps {
  cliente: ClienteMesa;
  cardId: string;
  areas: Area[];
  usuarioId: string;
  /** O nome de quem está logado, para o destaque das @menções (a lista de @ não traz a própria pessoa). */
  usuarioNome?: string | undefined;
  usuarioHandle?: string | undefined;
  /**
   * O card foi solto numa coluna e o movimento direto não passou (WIP, versão, regra) ou pede motivo (cancelar):
   * o detalhe abre já seguindo esse movimento, com a saída certa para cada caso.
   */
  intencao?: Status;
  aoFechar: () => void;
  /** Chamado depois de editar ou mover, para a lista de trás se atualizar. */
  aoMudar: () => void;
}

interface Rascunho {
  titulo: string;
  descricao: string;
  responsavel_id: string;
  revisor_id: string;
  prioridade: Prioridade;
  prazo_interno: string;
  tipo_demanda_id: string;
  prazo_externo: string;
  prazo_externo_base_legal: string;
  prazo_externo_url: string;
  confidencialidade: Card["confidencialidade"];
}

function rascunhoDe(card: Card): Rascunho {
  return {
    titulo: card.titulo,
    descricao: card.descricao,
    responsavel_id: card.responsavel_id ?? "",
    revisor_id: card.revisor_id ?? "",
    prioridade: card.prioridade,
    prazo_interno: card.prazo_interno ?? "",
    tipo_demanda_id: card.tipo_demanda_id ?? "",
    prazo_externo: card.prazo_externo ?? "",
    prazo_externo_base_legal: card.prazo_externo_base_legal ?? "",
    prazo_externo_url: card.prazo_externo_url ?? "",
    confidencialidade: card.confidencialidade,
  };
}

/** O que mudou no formulário, no formato do PATCH (só campos alterados; vazio vira null onde a API aceita). */
function alteracoes(card: Card, r: Rascunho): Record<string, unknown> {
  const mudou: Record<string, unknown> = {};
  if (r.titulo.trim() !== card.titulo) mudou.titulo = r.titulo.trim();
  if (r.descricao !== card.descricao) mudou.descricao = r.descricao;
  if ((r.responsavel_id || null) !== card.responsavel_id) mudou.responsavel_id = r.responsavel_id || null;
  if ((r.revisor_id || null) !== (card.revisor_id ?? null)) mudou.revisor_id = r.revisor_id || null;
  if (r.prioridade !== card.prioridade) mudou.prioridade = r.prioridade;
  if ((r.prazo_interno || null) !== card.prazo_interno) mudou.prazo_interno = r.prazo_interno || null;
  if (r.confidencialidade !== card.confidencialidade) mudou.confidencialidade = r.confidencialidade;
  if ((r.tipo_demanda_id || null) !== (card.tipo_demanda_id ?? null)) mudou.tipo_demanda_id = r.tipo_demanda_id || null;
  // Sem data, a base legal e o link saem junto: não fica referência de um prazo que não existe mais.
  const externo = {
    prazo_externo: r.prazo_externo || null,
    prazo_externo_base_legal: r.prazo_externo ? r.prazo_externo_base_legal.trim() || null : null,
    prazo_externo_url: r.prazo_externo ? r.prazo_externo_url.trim() || null : null,
  };
  for (const [campo, valor] of Object.entries(externo)) {
    if (valor !== (card[campo as keyof typeof externo] ?? null)) mudou[campo] = valor;
  }
  return mudou;
}

/**
 * Depois de um conflito de versão: fica o que a pessoa ALTEROU (em relação à versão que ela abriu) e o resto vem da
 * versão nova. Assim recarregar não desfaz, sem querer, o que outra pessoa salvou nos campos que ela não tocou.
 */
export function mesclarRascunho(abertoAntes: Card, digitado: Rascunho, novo: Card): Rascunho {
  const base = rascunhoDe(abertoAntes);
  const atual = rascunhoDe(novo);
  const chaves = Object.keys(base) as (keyof Rascunho)[];
  return Object.fromEntries(chaves.map((k) => [k, digitado[k] !== base[k] ? digitado[k] : atual[k]])) as unknown as Rascunho;
}

type Pendente = { tipo: "editar"; dados: Record<string, unknown> } | { tipo: "mover"; para: Status };
type Erro = Falha & { pendente?: Pendente };

/** O limite do campo `motivo` na API. */
const MOTIVO_MAXIMO = 500;

/**
 * Detalhe do card num <dialog> nativo largo, em duas colunas (empilhadas no celular):
 * - principal: título, descrição, checklist e histórico;
 * - lateral (painel com fundo próprio): status, mudança de status por botões e as propriedades;
 * - rodapé fixo do diálogo, fora da área que rola: "Salvar alterações" (nunca cobre o conteúdo).
 * Erros de domínio têm saída explícita: versão desatualizada recarrega sem perder o rascunho; limite de WIP oferece
 * a exceção só a quem coordena a área, com o motivo obrigatório (o banco confere e audita de novo).
 */
export function DetalheCard({ cliente, cardId, areas, usuarioId, usuarioNome, usuarioHandle, intencao, aoFechar, aoMudar }: DetalheCardProps) {
  const { avisar } = useAvisos();
  const [card, setCard] = useState<Card | null>(null);
  const [falhaCarga, setFalhaCarga] = useState<Falha | null>(null);
  const [membros, setMembros] = useState<Membro[]>([]);
  // Quem foi marcado digitando "@" na descrição (ou no seletor): ao salvar, ganha acesso ao card e aviso no Sininho.
  const [marcadas, setMarcadas] = useState<Mencionavel[]>([]);
  const pessoasMarcaveis = useMemo(() => membros.map(membroComoMencionavel), [membros]);
  const [rascunho, setRascunho] = useState<Rascunho | null>(null);
  const [erro, setErro] = useState<Erro | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [comMotivo, setComMotivo] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [cancelando, setCancelando] = useState(false);
  const [motivoCancelamento, setMotivoCancelamento] = useState("");
  const [motivoExcecao, setMotivoExcecao] = useState("");
  /** Destino da devolução em preenchimento (card em revisão voltando): nulo com o bloco fechado. */
  const [devolverPara, setDevolverPara] = useState<Status | null>(null);
  const [motivoDevolucao, setMotivoDevolucao] = useState("");
  const [motivoLongo, setMotivoLongo] = useState(false);
  const [erroTitulo, setErroTitulo] = useState<string | undefined>(undefined);
  const [errosExterno, setErrosExterno] = useState<{ base?: string; url?: string }>({});
  const [tipos, setTipos] = useState<TipoCard[]>([]);
  const cardAtual = useRef<Card | null>(null);
  const intencaoFeita = useRef(false);
  const [outrasAbertas, setOutrasAbertas] = useState(false);
  const retorno = useRef<HTMLDivElement>(null);

  // O aviso fica no alto do painel; quem clicou lá embaixo (status, salvar) precisa vê-lo. Rola até ele e, se for
  // erro, leva o foco junto (o leitor de tela já anuncia pelo role, mas o teclado continua de onde o erro está).
  useEffect(() => {
    const el = retorno.current;
    if (!el || (!erro && !aviso)) return;
    el.scrollIntoView?.({ block: "nearest" });
    if (erro) el.focus({ preventScroll: true });
  }, [erro, aviso]);

  const area = card ? areas.find((a) => a.id === card.area_id) : undefined;
  const podeEscrever = area?.pode_escrever ?? false;
  const encerrado = card !== null && TRANSICOES[card.status].length === 0;
  const editavel = podeEscrever && !encerrado;
  const nomeDoTipo = card?.tipo_demanda_id
    ? (tipos.find((t) => t.id === card.tipo_demanda_id)?.nome ?? "Tipo atual")
    : null;
  // Só a coordenação tira a revisão obrigatória (o banco recusa de novo): para os demais, a opção nem aparece.
  const travaRevisao = Boolean(card?.exige_revisao) && !area?.coordena;

  function dicaDoTipo(atual: Card, escolhido: string): string | undefined {
    const revisa = tipos.find((t) => t.id === escolhido)?.exige_revisao ?? (escolhido === atual.tipo_demanda_id && atual.exige_revisao);
    const frases = [
      escolhido !== (atual.tipo_demanda_id ?? "")
        ? "Ao salvar, o prazo automático é recalculado desde a criação do card; o prazo interno não muda."
        : null,
      revisa ? "Este tipo só conclui depois de “Em revisão”." : null,
      travaRevisao ? "Só a coordenação tira a revisão obrigatória." : null,
    ].filter(Boolean);
    return frases.length ? frases.join(" ") : undefined;
  }

  /** Troca a versão do card na tela e mantém o que a pessoa alterou no formulário e ainda não salvou. */
  const aplicarVersaoNova = useCallback((novo: Card, manterRascunho: boolean) => {
    const anterior = cardAtual.current;
    cardAtual.current = novo;
    setCard(novo);
    setRascunho((atual) =>
      manterRascunho && atual && anterior ? mesclarRascunho(anterior, atual, novo) : rascunhoDe(novo),
    );
  }, []);

  /** Recarrega o card. Com `manterRascunho`, guarda o que a pessoa alterou e pega o resto da versão nova. */
  const carregar = useCallback(
    async (manterRascunho = false) => {
      const r = await cliente.card(cardId);
      if (!r.ok) {
        setFalhaCarga(r);
        return;
      }
      setFalhaCarga(null);
      aplicarVersaoNova(r.dados, manterRascunho);
    },
    [cliente, cardId, aplicarVersaoNova],
  );

  useEffect(() => {
    void carregar();
  }, [carregar]);

  useEffect(() => {
    if (!card) return;
    let vivo = true;
    void cliente.membros(card.area_id).then((r) => {
      if (vivo) setMembros(r.ok ? r.dados : []);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, card?.area_id]); // busca de novo só quando a área do card muda

  useEffect(() => {
    if (!card) return;
    let vivo = true;
    void cliente.tipos(card.area_id).then((r) => {
      if (vivo) setTipos(r.ok ? r.dados : []);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, card?.area_id]); // o catálogo é da área do card

  /** Para o avatar: as iniciais são as do nome de verdade, mesmo quando o texto diz "Você". */
  const nomeCompleto = (id: string) => membros.find((m) => m.id === id)?.nome ?? nome(id);

  const nome = (id: string | null) => {
    if (id === null) return "Sem responsável";
    if (id === usuarioId) return "Você";
    return membros.find((m) => m.id === id)?.nome ?? "Pessoa da equipe";
  };
  /** O nome de quem fez, como a pessoa o mostra hoje (vem no evento); "Você" para a própria pessoa. */
  const nomeDoEvento = (ev: Evento) => (ev.quem === usuarioId ? "Você" : (ev.quem_nome ?? nome(ev.quem)));
  /** O responsável do card: o nome vem no próprio card (a pessoa pode já não estar na lista de membros). */
  const nomeDoResponsavel = (c: Card) =>
    c.responsavel_id === null ? "Sem responsável" : c.responsavel_id === usuarioId ? "Você" : (c.responsavel_nome ?? nome(c.responsavel_id));

  /** O revisor do card; sem um definido, a coordenação da área. */
  const nomeDoRevisor = (c: Card) =>
    !c.revisor_id ? "Coordenação da área" : c.revisor_id === usuarioId ? "Você" : (c.revisor_nome ?? nome(c.revisor_id));

  // Segue o movimento que veio do arrastar e soltar, uma vez só, quando o card carrega.
  useEffect(() => {
    if (!card || !intencao || intencaoFeita.current) return;
    intencaoFeita.current = true;
    if (intencao === "cancelado") setCancelando(true);
    else if (ehDevolucao(card.status, intencao)) setDevolverPara(intencao);
    else if (intencao !== card.status) void mover(intencao);
    // `mover` muda a cada render e fica de fora das dependências de propósito: o ref garante uma execução só.
  }, [card, intencao]);

  async function salvar(dados: Record<string, unknown>, excecaoWip = false): Promise<boolean> {
    if (!card) return false;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    const r = await cliente.editar(card.id, { ...dados, versao: card.versao, ...(excecaoWip ? { excecao_wip: true } : {}) });
    setOcupado(false);
    if (!r.ok) {
      setErro({ ...r, pendente: { tipo: "editar", dados } });
      return false;
    }
    // Só os campos enviados viraram base nova; o resto do que a pessoa digitou continua no formulário.
    aplicarVersaoNova(r.dados, true);
    setAviso("Alterações salvas.");
    avisar("Alterações salvas");
    aoMudar();
    return true;
  }

  async function mover(para: Status, excecaoWip = false) {
    if (!card) return;
    // Na devolução o motivo é o dela; se ainda vier a exceção ao limite, os dois vão juntos para o histórico.
    const motivos = ehDevolucao(card.status, para)
      ? [motivoDevolucao, excecaoWip ? motivoExcecao : ""]
      : [excecaoWip ? motivoExcecao : motivo];
    const motivoFinal = motivos.map((m) => m.trim()).filter(Boolean).join(" | ");
    // Nada é cortado em silêncio: passou do limite, não envia, e o aviso do erro anterior continua com os dois campos.
    setMotivoLongo(motivoFinal.length > MOTIVO_MAXIMO);
    if (motivoFinal.length > MOTIVO_MAXIMO) return;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    const r = await cliente.mover(card.id, {
      para,
      versao: card.versao,
      ...(motivoFinal ? { motivo: motivoFinal } : {}),
      ...(para === "cancelado" ? { cancelado_motivo: motivoCancelamento.trim() } : {}),
      ...(excecaoWip ? { excecao_wip: true } : {}),
    });
    setOcupado(false);
    if (!r.ok) {
      setErro({ ...r, pendente: { tipo: "mover", para } });
      return;
    }
    await carregar(true);
    setMotivo("");
    setComMotivo(false);
    setCancelando(false);
    setMotivoCancelamento("");
    setMotivoExcecao("");
    setDevolverPara(null);
    setMotivoDevolucao("");
    setAviso(`Status: ${ROTULO_STATUS[r.dados.status]}.`);
    avisar(`Card movido para ${ROTULO_STATUS[r.dados.status]}`);
    aoMudar();
  }

  function aoSalvar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!card || !rascunho) return;
    const titulo = rascunho.titulo.trim();
    if (titulo.length === 0 || titulo.length > 200) {
      setErroTitulo("O título precisa ter de 1 a 200 caracteres.");
      document.getElementById("ed-titulo")?.focus();
      return;
    }
    setErroTitulo(undefined);
    const faltas = errosDoPrazoExterno(rascunho.prazo_externo, rascunho.prazo_externo_base_legal, rascunho.prazo_externo_url);
    setErrosExterno(faltas);
    if (faltas.base || faltas.url) {
      document.getElementById(`ed-externo-${faltas.base ? "base" : "url"}`)?.focus();
      return;
    }
    const dados = alteracoes(card, rascunho);
    if (Object.keys(dados).length === 0 && marcadas.length === 0) {
      setAviso("Nenhuma alteração para salvar.");
      return;
    }
    void salvarEConvidar(dados);
  }

  async function salvarEConvidar(dados: Record<string, unknown>) {
    if (!card) return;
    const ok = Object.keys(dados).length === 0 ? true : await salvar(dados);
    if (!ok || marcadas.length === 0) return;
    const alvo = card.confidencialidade === "interno" ? marcadas.filter((p) => p.id !== usuarioId) : [];
    setMarcadas([]);
    if (alvo.length === 0) return;
    const { feitos, falhas } = await convidarMarcadas(cliente.convidar, card.id, alvo);
    if (feitos > 0) avisar(`${feitos} pessoa(s) marcada(s) receberam acesso e aviso`);
    if (falhas > 0) avisar(`${falhas} pessoa(s) marcada(s) não puderam ser avisadas. Use “Dar acesso” ao lado.`, "erro");
  }

  function repetirComExcecao() {
    const p = erro?.pendente;
    if (!p) return;
    if (p.tipo === "editar") void salvar(p.dados, true);
    else void mover(p.para, true);
  }

  const excecaoPorMovimento = erro?.codigo === "limite_wip" && erro.pendente?.tipo === "mover";

  const acoesDoErro = () => {
    if (!erro) return undefined;
    if (erro.codigo === "versao_desatualizada") {
      return (
        <Button tamanho="compacto" onClick={() => void carregar(true).then(() => setErro(null))}>
          Recarregar card
        </Button>
      );
    }
    if (erro.codigo === "limite_wip" && area?.coordena) {
      return (
        // Painel neutro dentro do aviso amarelo: o rótulo e o campo ficam sobre --superficie (contraste medido), e o
        // amarelo carrega só texto azul-marinho.
        <div className="w-full rounded-campo border border-borda bg-superficie p-3 text-texto">
          {excecaoPorMovimento && (
            // A exceção ao limite pede a justificativa: ela vai para o histórico do card, junto com a auditoria.
            <Campo id="motivo-excecao" rotulo="Motivo da exceção (obrigatório)">
              <Textarea
                id="motivo-excecao"
                rows={2}
                value={motivoExcecao}
                maxLength={500}
                required
                onChange={(e) => setMotivoExcecao(e.target.value)}
              />
            </Campo>
          )}
          {motivoLongo && (
            <p role="alert" className="m-0 mb-2 text-sm font-semibold">
              O motivo da devolução e o da exceção, juntos, passam de {MOTIVO_MAXIMO} caracteres. Encurte um deles.
            </p>
          )}
          <Button
            tamanho="compacto"
            variante="primaria"
            onClick={repetirComExcecao}
            disabled={ocupado || (excecaoPorMovimento && motivoExcecao.trim().length === 0)}
          >
            Confirmar exceção ao limite (fica registrada)
          </Button>
        </div>
      );
    }
    return undefined;
  };

  const textoDoErro = (f: Erro) => {
    if (f.codigo === "versao_desatualizada" && rascunho && card && Object.keys(alteracoes(card, rascunho)).length) {
      return `${mensagemDeErro(f)} O que você digitou continua no formulário.`;
    }
    if (f.codigo === "limite_wip") {
      return area?.coordena
        ? `${mensagemDeErro(f)} Como você coordena a área, pode confirmar uma exceção; ela fica registrada na auditoria.`
        : `${mensagemDeErro(f)} Só a coordenação da área pode abrir uma exceção.`;
    }
    return mensagemDeErro(f);
  };

  const titulo = card?.titulo ?? (falhaCarga ? "Card" : "Carregando…");

  return (
    <Dialog
      aberto
      variante="gaveta"
      tamanho="largo"
      aoFechar={aoFechar}
      sobretitulo={card ? [area?.nome ?? card.area_codigo, nomeDoTipo, ROTULO_STATUS[card.status]].filter(Boolean).join(" · ") : "Card"}
      titulo={titulo}
      // Editando, o título aparece uma vez só: no cabeçalho editável da coluna principal.
      tituloVisivel={!(card && rascunho && editavel)}
      rodape={
        card && rascunho && editavel ? (
          <>
            <Button onClick={aoFechar}>Fechar</Button>
            <Button type="submit" form="form-card" variante="primaria" disabled={ocupado}>
              Salvar alterações
            </Button>
          </>
        ) : undefined
      }
    >
      {falhaCarga && <Alert variante="perigo">{mensagemDeErro(falhaCarga)}</Alert>}
      {!card && !falhaCarga && (
        <Carregando>
          <Esqueleto className="mb-4 h-8 w-2/3" />
          <EsqueletoTexto linhas={4} className="mb-6" />
          <Esqueleto className="mb-2 h-4 w-1/4" />
          <Esqueleto className="h-24 w-full" />
        </Carregando>
      )}
      {card && rascunho && (
        <form id="form-card" onSubmit={aoSalvar} noValidate aria-label="Card">
          <div ref={retorno} tabIndex={-1} className="outline-none">
            {erro && (
              <Alert variante={erro.codigo === "limite_wip" ? "atencao" : "perigo"} acoes={acoesDoErro()}>
                {textoDoErro(erro)}
              </Alert>
            )}
            {aviso && <Alert variante="sucesso">{aviso}</Alert>}
          </div>

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
            {/* Coluna principal */}
            <div className="min-w-0">
              {card.demanda_id && areas.some((a) => a.codigo === "atendimento") && (
                <div className="mb-3">
                  <a
                    href={`#/disk/protocolo/${card.demanda_id}`}
                    className="inline-flex items-center gap-1.5 rounded-campo border border-borda-cartao bg-trilho px-2.5 py-0.5 text-xs font-semibold text-link no-underline transicao hover:border-foco"
                  >
                    Origem: Protocolo
                  </a>
                </div>
              )}
              {editavel ? (
                <>
                  {/* Título como cabeçalho limpo: a borda só aparece no hover e no foco (o rótulo fica para o leitor). */}
                  <div className="mb-4">
                    <label htmlFor="ed-titulo" className="sr-only">
                      Título
                    </label>
                    <Input
                      id="ed-titulo"
                      value={rascunho.titulo}
                      maxLength={200}
                      className="-mx-2 h-auto w-[calc(100%+1rem)] border-transparent bg-transparent px-2 py-1 text-xl font-bold hover:border-borda-campo focus:border-foco"
                      aria-invalid={erroTitulo !== undefined}
                      aria-describedby={descritoPor("ed-titulo", erroTitulo)}
                      onChange={(e) => setRascunho({ ...rascunho, titulo: e.target.value })}
                    />
                    {erroTitulo && (
                      <p id="ed-titulo-erro" className="mt-1 mb-0 text-sm text-perigo">
                        {erroTitulo}
                      </p>
                    )}
                  </div>
                  <Campo id="ed-descricao" rotulo="Descrição">
                    <CampoMencoes
                      id="ed-descricao"
                      rows={5}
                      maxLength={10000}
                      valor={rascunho.descricao}
                      aoMudar={(d) => setRascunho({ ...rascunho, descricao: d })}
                      pessoas={pessoasMarcaveis}
                      aoMarcar={(p) => setMarcadas((atual) => marcarPessoa(atual, p))}
                      dica="Digite @ e o nome ou o @handle para marcar mais gente; ao salvar, cada pessoa marcada ganha acesso e recebe aviso no Sininho."
                    />
                  </Campo>
                  {card.confidencialidade === "interno" && (
                    <Campo id="ed-marcadas" rotulo="Marcar mais pessoas">
                      <MarcarPessoas
                        id="ed-marcadas"
                        pessoas={pessoasMarcaveis}
                        marcadas={marcadas}
                        aoMudar={setMarcadas}
                        excluir={usuarioId ? [usuarioId] : []}
                      />
                    </Campo>
                  )}
                </>
              ) : (
                <div className="mb-4">
                  <p className="etiqueta m-0 mb-1 text-texto-fraco">Descrição</p>
                  {card.descricao ? (
                    <TextoComMencoes texto={card.descricao} pessoas={pessoasMarcaveis} className="text-base" />
                  ) : (
                    <p className="m-0">Sem descrição.</p>
                  )}
                </div>
              )}

              {/* Checklists, etiquetas, links, anexos e comentários gravam em tabelas próprias: não trocam a versão do card
                  nem tocam no rascunho. Valem também em card encerrado (registro pós-entrega), como links e anexos. */}
              <ChecklistCard
                cliente={cliente}
                cardId={card.id}
                iniciais={card.checklists}
                podeEditar={podeEscrever}
                aoMudar={aoMudar}
              />

              <Separator />
              <EtiquetasCard
                cliente={cliente}
                cardId={card.id}
                areaId={card.area_id}
                iniciais={card.etiquetas}
                podeEditar={podeEscrever}
                aoMudar={aoMudar}
              />
              <Separator />
              <LinksCard cliente={cliente} cardId={card.id} podeEditar={podeEscrever} aoMudar={aoMudar} />
              <Separator />
              <AnexosCard
                cliente={cliente}
                cardId={card.id}
                podeEditar={podeEscrever}
                restrito={card.confidencialidade === "restrito"}
                aoMudar={aoMudar}
              />
              <DocumentosDrive cardId={card.id} podeEditar={podeEscrever} aoMudar={aoMudar} />
              <Separator />
              <ComentariosCard
                cliente={cliente}
                cardId={card.id}
                usuarioId={usuarioId}
                usuarioNome={usuarioNome}
                usuarioHandle={usuarioHandle}
                aoMudar={aoMudar}
              />

              <Separator />
              <section aria-labelledby="t-historico">
                <h3 id="t-historico" className="etiqueta m-0 mb-2 text-texto-fraco">
                  Histórico
                </h3>
                {/* Linha do tempo: um ponto com as iniciais de quem fez, ligado ao próximo por uma linha vertical. */}
                <ol className="m-0 list-none p-0 text-sm">
                  {(card.historico ?? []).map((ev, i, todos) => (
                    <li key={`${ev.quando}-${i}`} className="relative flex gap-3 pb-4 last:pb-0">
                      {i < todos.length - 1 && (
                        <span aria-hidden="true" className="absolute top-7 bottom-0 left-3 w-px -translate-x-1/2 bg-borda" />
                      )}
                      <Avatar
                        nome={ev.quem === null ? null : (ev.quem_nome ?? nomeCompleto(ev.quem))}
                        usuarioId={ev.quem}
                        versao={ev.quem_avatar_versao}
                        decorativo
                        className="relative"
                      />
                      <div className="min-w-0 pt-0.5">
                        <p className="m-0">
                          {ev.de === null ? "Criado em " : `${ROTULO_STATUS[ev.de]} → `}
                          <strong className="font-semibold">{ROTULO_STATUS[ev.para]}</strong>, {ev.quem === null ? "pelo sistema" : `por ${nomeDoEvento(ev)}`}
                        </p>
                        <p className="m-0 text-xs text-texto-fraco tabular-nums">{dataHora(ev.quando)}</p>
                        {ev.motivo && <p className="m-0 mt-1 text-texto-fraco">Motivo: {ev.motivo}</p>}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            </div>

            {/* Coluna lateral */}
            <aside
              aria-label="Status e propriedades"
              className="min-w-0 self-start rounded-painel border border-borda bg-trilho p-4"
            >
              {/* Seguir vale também para card encerrado e para quem só lê (não grava o card, só o próprio acompanhamento). */}
              <SeguirCard cliente={cliente} cardId={card.id} />
              <div className="mt-2">
                <BotaoEncaminhar tipo="card" itemId={card.id} rotulo={card.titulo} />
              </div>
              <Separator />
              {podeEscrever && (
                <>
                  <ConvitesCard cliente={cliente} cardId={card.id} confidencialidade={card.confidencialidade} />
                  <Separator />
                </>
              )}
              <section aria-labelledby="t-status" className="mb-4">
                <h3 id="t-status" className="etiqueta m-0 mb-2 text-texto-fraco">
                  Status
                </h3>
                <p className="m-0 mb-3">
                  <Badge variante={card.status === "concluido" ? "sucesso" : "neutro"}>{ROTULO_STATUS[card.status]}</Badge>
                </p>
                {card.status === "em_revisao" && (
                  <p data-revisor="" className="m-0 mb-3 text-sm text-texto-fraco">
                    Aguarda revisão de: <span className="font-semibold text-texto">{nomeDoRevisor(card)}</span>
                  </p>
                )}
                {card.status === "cancelado" && card.cancelado_motivo && (
                  <p className="m-0 mb-3 text-sm">Motivo do cancelamento: {card.cancelado_motivo}</p>
                )}
                {editavel && (
                  <>
                    {(() => {
                      const podeConcluir = Boolean(area?.pode_concluir) && concluivel(card);
                      const emRevisao = card.status === "em_revisao";
                      const permitidas = TRANSICOES[card.status].filter((s) => s !== "concluido" || podeConcluir);
                      const proximo = proximoPasso(card.status, podeConcluir);
                      // Em revisão há dois botões próprios (aprovar e devolver), e não um "próximo passo" genérico.
                      const principal = !emRevisao && proximo !== null && permitidas.includes(proximo) ? proximo : null;
                      const outras = permitidas.filter(
                        (s) => s !== principal && !(emRevisao && (s === "concluido" || s === "em_andamento")),
                      );
                      return (
                        <>
                          {principal !== null && (
                            <Button
                              variante="primaria"
                              tamanho="compacto"
                              className="w-full justify-center"
                              onClick={() => void mover(principal)}
                              disabled={ocupado}
                            >
                              {ROTULO_ACAO[principal]}
                            </Button>
                          )}
                          {permitidas.includes("em_revisao") && (
                            <p data-aviso-de-revisao="" className="m-0 mt-2 text-xs text-texto-fraco">
                              {card.revisor_id === usuarioId
                                ? "Você é quem revisa este card."
                                : `Ao enviar para revisão, o aviso vai para: ${nomeDoRevisor(card)}.`}
                            </p>
                          )}
                          {emRevisao && (
                            <div className="flex flex-col gap-2">
                              {podeConcluir && (
                                <Button
                                  variante="aprovar"
                                  tamanho="compacto"
                                  className="w-full justify-center"
                                  onClick={() => void mover("concluido")}
                                  disabled={ocupado}
                                >
                                  Aprovar e concluir
                                </Button>
                              )}
                              <Button
                                variante="secundaria"
                                tamanho="compacto"
                                className="w-full justify-center"
                                aria-expanded={devolverPara !== null}
                                onClick={() => setDevolverPara((v) => (v === null ? "em_andamento" : null))}
                                disabled={ocupado}
                              >
                                Devolver para ajustes
                              </Button>
                              {devolverPara !== null && (
                                <div className="rounded-campo border border-borda p-3">
                                  <Campo id="motivo-devolucao" rotulo="Motivo da devolução (obrigatório)">
                                    <Textarea
                                      id="motivo-devolucao"
                                      value={motivoDevolucao}
                                      maxLength={500}
                                      required
                                      autoFocus
                                      onChange={(e) => setMotivoDevolucao(e.target.value)}
                                    />
                                  </Campo>
                                  <p className="m-0 mb-2 text-xs text-texto-fraco">
                                    Volta para {ROTULO_STATUS[devolverPara]}. O motivo fica no histórico do card.
                                  </p>
                                  <Button
                                    tamanho="compacto"
                                    disabled={ocupado || motivoDevolucao.trim().length === 0}
                                    onClick={() => void mover(devolverPara)}
                                  >
                                    Confirmar devolução
                                  </Button>
                                </div>
                              )}
                            </div>
                          )}
                          {outras.length > 0 && (
                            // Os mesmos botões de sempre, só recolhidos: teclado e leitor de tela chegam a todos.
                            <details
                              open={outrasAbertas || cancelando}
                              onToggle={(e) => setOutrasAbertas(e.currentTarget.open)}
                              className="mt-2"
                            >
                              <summary className="cursor-pointer rounded-campo px-1 py-1 text-sm font-semibold text-texto-fraco hover:text-texto">
                                Outras mudanças de status
                              </summary>
                              <div className="mt-2 flex flex-col gap-2">
                                {outras.map((s) =>
                                  s === "cancelado" ? (
                                    <Button
                                      key={s}
                                      variante="perigo"
                                      tamanho="compacto"
                                      className="justify-start"
                                      aria-expanded={cancelando}
                                      onClick={() => setCancelando((v) => !v)}
                                      disabled={ocupado}
                                    >
                                      {ROTULO_ACAO[s]}
                                    </Button>
                                  ) : (
                                    <Button
                                      key={s}
                                      variante="secundaria"
                                      tamanho="compacto"
                                      className="justify-start"
                                      onClick={() => (ehDevolucao(card.status, s) ? setDevolverPara(s) : void mover(s))}
                                      disabled={ocupado}
                                    >
                                      {ROTULO_ACAO[s]}
                                    </Button>
                                  ),
                                )}
                              </div>
                            </details>
                          )}
                        </>
                      );
                    })()}
                    {cancelando ? (
                      <div className="mt-3 rounded-campo border border-borda p-3">
                        <Campo id="motivo-cancelamento" rotulo="Motivo do cancelamento">
                          <Textarea
                            id="motivo-cancelamento"
                            value={motivoCancelamento}
                            maxLength={500}
                            required
                            onChange={(e) => setMotivoCancelamento(e.target.value)}
                          />
                        </Campo>
                        <Button
                          variante="perigo"
                          tamanho="compacto"
                          disabled={ocupado || motivoCancelamento.trim().length === 0}
                          onClick={() => void mover("cancelado")}
                        >
                          Confirmar cancelamento
                        </Button>
                      </div>
                    ) : comMotivo ? (
                      <div className="mt-3">
                        <Campo id="motivo" rotulo="Motivo da próxima mudança (opcional)">
                          <Input id="motivo" value={motivo} maxLength={500} onChange={(e) => setMotivo(e.target.value)} />
                        </Campo>
                      </div>
                    ) : (
                      <Button variante="fantasma" tamanho="compacto" className="mt-2" onClick={() => setComMotivo(true)}>
                        <MessageSquarePlus aria-hidden="true" focusable="false" size={16} />
                        Adicionar motivo
                      </Button>
                    )}
                  </>
                )}
              </section>

              <Separator />
              <section aria-labelledby="t-prazos" className="mb-4">
                <h3 id="t-prazos" className="etiqueta m-0 mb-2 text-texto-fraco">
                  Prazos
                </h3>
                <PrazosCard card={card} />
              </section>

              <Separator />
              <section aria-labelledby="t-propriedades">
                <h3 id="t-propriedades" className="etiqueta m-0 mb-2 text-texto-fraco">
                  Propriedades
                </h3>
                {editavel ? (
                  <>
                    <Campo id="ed-tipo" rotulo="Tipo" dica={dicaDoTipo(card, rascunho.tipo_demanda_id)}>
                      <Seletor
                        id="ed-tipo"
                        value={rascunho.tipo_demanda_id}
                        aria-describedby="ed-tipo-dica"
                        aoMudar={(escolha) => setRascunho({ ...rascunho, tipo_demanda_id: escolha })}
                      >
                        {!travaRevisao && <option value="">Sem tipo (sem prazo automático)</option>}
                        {card.tipo_demanda_id && !tipos.some((t) => t.id === card.tipo_demanda_id) && (
                          <option value={card.tipo_demanda_id}>Tipo atual</option>
                        )}
                        {tipos
                          .filter((t) => !travaRevisao || t.exige_revisao)
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.nome}
                            </option>
                          ))}
                      </Seletor>
                    </Campo>
                    <Campo id="ed-responsavel" rotulo="Responsável">
                      <Combobox
                        id="ed-responsavel"
                        valor={rascunho.responsavel_id}
                        buscaPlaceholder="Buscar pessoa…"
                        opcoes={[
                          { valor: "", rotulo: "Sem responsável", avatar: null },
                          ...(card.responsavel_id !== null && !membros.some((m) => m.id === card.responsavel_id)
                            ? [
                                {
                                  valor: card.responsavel_id,
                                  rotulo: nomeDoResponsavel(card),
                                  avatar: card.responsavel_nome ?? nome(card.responsavel_id),
                                  avatarId: card.responsavel_id,
                                  avatarVersao: card.responsavel_avatar_versao,
                                },
                              ]
                            : []),
                          ...membros.map((m) => ({ valor: m.id, rotulo: m.nome, avatar: m.nome, avatarId: m.id, avatarVersao: m.avatar_versao })),
                        ]}
                        aoMudar={(v) => setRascunho({ ...rascunho, responsavel_id: v })}
                      />
                    </Campo>
                    <Campo id="ed-revisor" rotulo="Revisor" dica="Quem é avisado quando o card entra em revisão.">
                      <CampoRevisor
                        id="ed-revisor"
                        valor={rascunho.revisor_id}
                        membros={membros}
                        atual={card.revisor_id ? { id: card.revisor_id, nome: card.revisor_nome ?? nome(card.revisor_id) } : undefined}
                        aoMudar={(v) => setRascunho({ ...rascunho, revisor_id: v })}
                      />
                    </Campo>
                    <Campo id="ed-prioridade" rotulo="Prioridade">
                      <Seletor
                        id="ed-prioridade"
                        value={rascunho.prioridade}
                        aoMudar={(escolha) => setRascunho({ ...rascunho, prioridade: escolha as Prioridade })}
                      >
                        <option value="baixa">Baixa</option>
                        <option value="media">Média</option>
                        <option value="alta">Alta</option>
                        <option value="urgente">Urgente</option>
                      </Seletor>
                    </Campo>
                    <Campo id="ed-prazo" rotulo="Prazo interno">
                      <DatePicker
                        id="ed-prazo"
                        valor={rascunho.prazo_interno}
                        aoMudar={(v) => setRascunho({ ...rascunho, prazo_interno: v })}
                        placeholder="Sem prazo"
                      />
                    </Campo>
                    <CamposPrazoExterno
                      id="ed-externo"
                      valor={{
                        data: rascunho.prazo_externo,
                        base: rascunho.prazo_externo_base_legal,
                        url: rascunho.prazo_externo_url,
                      }}
                      erros={errosExterno}
                      aoMudar={(v) =>
                        setRascunho({ ...rascunho, prazo_externo: v.data, prazo_externo_base_legal: v.base, prazo_externo_url: v.url })
                      }
                    />
                    {area?.coordena && (
                      <Campo
                        id="ed-confidencialidade"
                        rotulo="Confidencialidade"
                        dica="Só a coordenação da área muda. Restrito sai das áreas com quem o card foi compartilhado e dos estagiários."
                      >
                        <Seletor
                          id="ed-confidencialidade"
                          value={rascunho.confidencialidade}
                          aria-describedby="ed-confidencialidade-dica"
                          aoMudar={(escolha) =>
                            setRascunho({ ...rascunho, confidencialidade: escolha as Card["confidencialidade"] })
                          }
                        >
                          <option value="interno">Interno</option>
                          <option value="restrito">Restrito</option>
                        </Seletor>
                      </Campo>
                    )}
                  </>
                ) : (
                  <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                    <dt className="text-texto-fraco">Tipo</dt>
                    <dd className="m-0">{nomeDoTipo ?? "Sem tipo"}</dd>
                    <dt className="text-texto-fraco">Responsável</dt>
                    <dd className="m-0">{nomeDoResponsavel(card)}</dd>
                    <dt className="text-texto-fraco">Revisor</dt>
                    <dd className="m-0">{nomeDoRevisor(card)}</dd>
                    <dt className="text-texto-fraco">Prioridade</dt>
                    <dd className="m-0">
                      <span
                        className={cn("etiqueta inline-flex items-center gap-1.5 rounded-pilula border px-2.5 py-0.5", CLASSE_PRIORIDADE[card.prioridade])}
                      >
                        <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", PONTO_PRIORIDADE[card.prioridade])} />
                        {ROTULO_PRIORIDADE[card.prioridade]}
                      </span>
                    </dd>
                    <dt className="text-texto-fraco">Prazo interno</dt>
                    <dd className="m-0 tabular-nums">{card.prazo_interno ? dataCurta(card.prazo_interno) : "Sem prazo"}</dd>
                  </dl>
                )}
                <dl className="m-0 mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-texto-fraco">Área</dt>
                  <dd className="m-0">{area?.nome ?? card.area_codigo}</dd>
                  {!area?.coordena && (
                    <>
                      <dt className="text-texto-fraco">Confidencialidade</dt>
                      <dd className="m-0">
                        <Badge>{card.confidencialidade === "restrito" ? "Restrito" : "Interno"}</Badge>
                      </dd>
                    </>
                  )}
                  <dt className="text-texto-fraco">Versão</dt>
                  <dd className="m-0 tabular-nums">{card.versao}</dd>
                </dl>
              </section>

            </aside>
          </div>
        </form>
      )}
    </Dialog>
  );
}
