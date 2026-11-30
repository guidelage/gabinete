import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Select, Textarea, descritoPor } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Separator } from "../components/ui/separator";
import type { Area, Card, ClienteMesa, Falha, Membro, Prioridade, Status, Tamanho } from "./api";
import {
  ROTULO_ACAO,
  ROTULO_PRIORIDADE,
  ROTULO_STATUS,
  TRANSICOES,
  dataCurta,
  dataHora,
  mensagemDeErro,
} from "./regras";

interface DetalheCardProps {
  cliente: ClienteMesa;
  cardId: string;
  areas: Area[];
  usuarioId: string;
  aoFechar: () => void;
  /** Chamado depois de editar ou mover, para a lista de trás se atualizar. */
  aoMudar: () => void;
}

interface Rascunho {
  titulo: string;
  descricao: string;
  responsavel_id: string;
  prioridade: Prioridade;
  tamanho: Tamanho;
  prazo_interno: string;
  confidencialidade: Card["confidencialidade"];
}

function rascunhoDe(card: Card): Rascunho {
  return {
    titulo: card.titulo,
    descricao: card.descricao,
    responsavel_id: card.responsavel_id ?? "",
    prioridade: card.prioridade,
    tamanho: card.tamanho,
    prazo_interno: card.prazo_interno ?? "",
    confidencialidade: card.confidencialidade,
  };
}

/** O que mudou no formulário, no formato do PATCH (só campos alterados; vazio vira null onde a API aceita). */
function alteracoes(card: Card, r: Rascunho): Record<string, unknown> {
  const mudou: Record<string, unknown> = {};
  if (r.titulo.trim() !== card.titulo) mudou.titulo = r.titulo.trim();
  if (r.descricao !== card.descricao) mudou.descricao = r.descricao;
  if ((r.responsavel_id || null) !== card.responsavel_id) mudou.responsavel_id = r.responsavel_id || null;
  if (r.prioridade !== card.prioridade) mudou.prioridade = r.prioridade;
  if (r.tamanho !== card.tamanho) mudou.tamanho = r.tamanho;
  if ((r.prazo_interno || null) !== card.prazo_interno) mudou.prazo_interno = r.prazo_interno || null;
  if (r.confidencialidade !== card.confidencialidade) mudou.confidencialidade = r.confidencialidade;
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

/**
 * Detalhe do card num <dialog> nativo: dados, histórico, edição dos campos permitidos e mudança de status por botões.
 * Erros de domínio têm saída explícita: versão desatualizada recarrega sem perder o rascunho; limite de WIP oferece
 * a exceção só a quem coordena a área (o banco confere e audita de novo).
 */
export function DetalheCard({ cliente, cardId, areas, usuarioId, aoFechar, aoMudar }: DetalheCardProps) {
  const [card, setCard] = useState<Card | null>(null);
  const [falhaCarga, setFalhaCarga] = useState<Falha | null>(null);
  const [membros, setMembros] = useState<Membro[]>([]);
  const [rascunho, setRascunho] = useState<Rascunho | null>(null);
  const [erro, setErro] = useState<Erro | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [cancelando, setCancelando] = useState(false);
  const [motivoCancelamento, setMotivoCancelamento] = useState("");
  const [erroTitulo, setErroTitulo] = useState<string | undefined>(undefined);
  const cardAtual = useRef<Card | null>(null);
  const retorno = useRef<HTMLDivElement>(null);

  // O aviso fica no topo do painel; quem clicou lá embaixo (status, salvar) precisa vê-lo. Rola até ele e, se for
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

  /** Recarrega o card. Com `manterRascunho`, guarda o que a pessoa alterou e pega o resto da versão nova. */
  const carregar = useCallback(
    async (manterRascunho = false) => {
      const r = await cliente.card(cardId);
      if (!r.ok) {
        setFalhaCarga(r);
        return;
      }
      setFalhaCarga(null);
      const anterior = cardAtual.current;
      cardAtual.current = r.dados;
      setCard(r.dados);
      setRascunho((atual) =>
        manterRascunho && atual && anterior ? mesclarRascunho(anterior, atual, r.dados) : rascunhoDe(r.dados),
      );
    },
    [cliente, cardId],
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

  const nome = (id: string | null) => {
    if (id === null) return "Ninguém";
    if (id === usuarioId) return "Você";
    return membros.find((m) => m.id === id)?.nome ?? "Pessoa da equipe";
  };

  async function salvar(dados: Record<string, unknown>, excecaoWip = false) {
    if (!card) return;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    const r = await cliente.editar(card.id, { ...dados, versao: card.versao, ...(excecaoWip ? { excecao_wip: true } : {}) });
    setOcupado(false);
    if (!r.ok) {
      setErro({ ...r, pendente: { tipo: "editar", dados } });
      return;
    }
    cardAtual.current = r.dados;
    setCard(r.dados);
    setRascunho(rascunhoDe(r.dados));
    setAviso("Alterações salvas.");
    aoMudar();
  }

  async function mover(para: Status, excecaoWip = false) {
    if (!card) return;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    const r = await cliente.mover(card.id, {
      para,
      versao: card.versao,
      ...(motivo.trim() ? { motivo: motivo.trim() } : {}),
      ...(para === "cancelado" ? { cancelado_motivo: motivoCancelamento.trim() } : {}),
      ...(excecaoWip ? { excecao_wip: true } : {}),
    });
    setOcupado(false);
    if (!r.ok) {
      setErro({ ...r, pendente: { tipo: "mover", para } });
      return;
    }
    await carregar();
    setMotivo("");
    setCancelando(false);
    setMotivoCancelamento("");
    setAviso(`Status: ${ROTULO_STATUS[r.dados.status]}.`);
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
    const dados = alteracoes(card, rascunho);
    if (Object.keys(dados).length === 0) {
      setAviso("Nenhuma alteração para salvar.");
      return;
    }
    void salvar(dados);
  }

  function repetirComExcecao() {
    const p = erro?.pendente;
    if (!p) return;
    if (p.tipo === "editar") void salvar(p.dados, true);
    else void mover(p.para, true);
  }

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
        <Button tamanho="compacto" variante="primaria" onClick={repetirComExcecao} disabled={ocupado}>
          Confirmar exceção ao limite (fica registrada)
        </Button>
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
    <Dialog aberto aoFechar={aoFechar} sobretitulo={card ? ROTULO_STATUS[card.status] : "Card"} titulo={titulo}>
      {falhaCarga && <Alert variante="perigo">{mensagemDeErro(falhaCarga)}</Alert>}
      {!card && !falhaCarga && (
        <p aria-busy="true" className="m-0 text-texto-fraco">
          Carregando…
        </p>
      )}
      {card && rascunho && (
        <>
          <div ref={retorno} tabIndex={-1} className="outline-none">
            {erro && (
              <Alert variante={erro.codigo === "limite_wip" ? "atencao" : "perigo"} acoes={acoesDoErro()}>
                {textoDoErro(erro)}
              </Alert>
            )}
            {aviso && <Alert variante="sucesso">{aviso}</Alert>}
          </div>

          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-texto-fraco">Área</dt>
            <dd className="m-0">{area?.nome ?? card.area_codigo}</dd>
            <dt className="text-texto-fraco">Responsável</dt>
            <dd className="m-0">{nome(card.responsavel_id)}</dd>
            <dt className="text-texto-fraco">Prioridade</dt>
            <dd className="m-0">{ROTULO_PRIORIDADE[card.prioridade]}</dd>
            <dt className="text-texto-fraco">Prazo interno</dt>
            <dd className="m-0 tabular-nums">{card.prazo_interno ? dataCurta(card.prazo_interno) : "Sem prazo"}</dd>
            <dt className="text-texto-fraco">Confidencialidade</dt>
            <dd className="m-0">
              <Badge>{card.confidencialidade === "restrito" ? "Restrito" : "Interno"}</Badge>
            </dd>
            <dt className="text-texto-fraco">Versão</dt>
            <dd className="m-0 tabular-nums">{card.versao}</dd>
          </dl>
          {card.status === "cancelado" && card.cancelado_motivo && (
            <p className="mt-3 mb-0 text-sm">Motivo do cancelamento: {card.cancelado_motivo}</p>
          )}

          {podeEscrever && !encerrado && (
            <>
              <Separator />
              <section aria-labelledby="t-status">
                <h3 id="t-status" className="etiqueta m-0 mb-2 text-texto-fraco">
                  Mudar status
                </h3>
                <Campo id="motivo" rotulo="Motivo da mudança (opcional)">
                  <Input id="motivo" value={motivo} maxLength={500} onChange={(e) => setMotivo(e.target.value)} />
                </Campo>
                <div className="flex flex-wrap gap-2">
                  {TRANSICOES[card.status]
                    .filter((s) => s !== "concluido" || area?.pode_concluir)
                    .map((s) =>
                      s === "cancelado" ? (
                        <Button
                          key={s}
                          variante="perigo"
                          tamanho="compacto"
                          aria-expanded={cancelando}
                          onClick={() => setCancelando((v) => !v)}
                          disabled={ocupado}
                        >
                          {ROTULO_ACAO[s]}
                        </Button>
                      ) : (
                        <Button key={s} tamanho="compacto" onClick={() => void mover(s)} disabled={ocupado}>
                          {ROTULO_ACAO[s]}
                        </Button>
                      ),
                    )}
                </div>
                {cancelando && (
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
                )}
              </section>

              <Separator />
              <form aria-labelledby="t-editar" onSubmit={aoSalvar} noValidate>
                <h3 id="t-editar" className="etiqueta m-0 mb-2 text-texto-fraco">
                  Editar
                </h3>
                <Campo id="ed-titulo" rotulo="Título" erro={erroTitulo}>
                  <Input
                    id="ed-titulo"
                    value={rascunho.titulo}
                    maxLength={200}
                    aria-invalid={erroTitulo !== undefined}
                    aria-describedby={descritoPor("ed-titulo", erroTitulo)}
                    onChange={(e) => setRascunho({ ...rascunho, titulo: e.target.value })}
                  />
                </Campo>
                <Campo id="ed-descricao" rotulo="Descrição">
                  <Textarea
                    id="ed-descricao"
                    value={rascunho.descricao}
                    maxLength={10000}
                    onChange={(e) => setRascunho({ ...rascunho, descricao: e.target.value })}
                  />
                </Campo>
                <div className="grid gap-x-4 sm:grid-cols-2">
                  <Campo id="ed-responsavel" rotulo="Responsável">
                    <Select
                      id="ed-responsavel"
                      value={rascunho.responsavel_id}
                      onChange={(e) => setRascunho({ ...rascunho, responsavel_id: e.target.value })}
                    >
                      <option value="">Sem responsável</option>
                      {card.responsavel_id !== null && !membros.some((m) => m.id === card.responsavel_id) && (
                        <option value={card.responsavel_id}>{nome(card.responsavel_id)}</option>
                      )}
                      {membros.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.nome}
                        </option>
                      ))}
                    </Select>
                  </Campo>
                  <Campo id="ed-prazo" rotulo="Prazo interno">
                    <Input
                      id="ed-prazo"
                      type="date"
                      value={rascunho.prazo_interno}
                      onChange={(e) => setRascunho({ ...rascunho, prazo_interno: e.target.value })}
                    />
                  </Campo>
                  <Campo id="ed-prioridade" rotulo="Prioridade">
                    <Select
                      id="ed-prioridade"
                      value={rascunho.prioridade}
                      onChange={(e) => setRascunho({ ...rascunho, prioridade: e.target.value as Prioridade })}
                    >
                      <option value="baixa">Baixa</option>
                      <option value="media">Média</option>
                      <option value="alta">Alta</option>
                    </Select>
                  </Campo>
                  <Campo id="ed-tamanho" rotulo="Tamanho">
                    <Select
                      id="ed-tamanho"
                      value={rascunho.tamanho}
                      onChange={(e) => setRascunho({ ...rascunho, tamanho: e.target.value as Tamanho })}
                    >
                      <option value="P">P</option>
                      <option value="M">M</option>
                      <option value="G">G</option>
                    </Select>
                  </Campo>
                </div>
                {area?.coordena && (
                  <Campo
                    id="ed-confidencialidade"
                    rotulo="Confidencialidade"
                    dica="Só a coordenação da área muda. Restrito sai das áreas com quem o card foi compartilhado e dos estagiários."
                  >
                    <Select
                      id="ed-confidencialidade"
                      value={rascunho.confidencialidade}
                      aria-describedby="ed-confidencialidade-dica"
                      onChange={(e) =>
                        setRascunho({ ...rascunho, confidencialidade: e.target.value as Card["confidencialidade"] })
                      }
                    >
                      <option value="interno">Interno</option>
                      <option value="restrito">Restrito</option>
                    </Select>
                  </Campo>
                )}
                <Button type="submit" variante="primaria" disabled={ocupado}>
                  Salvar alterações
                </Button>
              </form>
            </>
          )}

          <Separator />
          <section aria-labelledby="t-historico">
            <h3 id="t-historico" className="etiqueta m-0 mb-2 text-texto-fraco">
              Histórico
            </h3>
            <ol className="m-0 list-none p-0 text-sm">
              {(card.historico ?? []).map((ev, i) => (
                <li key={`${ev.quando}-${i}`} className="border-b border-borda py-2 last:border-b-0">
                  <span className="tabular-nums text-texto-fraco">{dataHora(ev.quando)}</span>{" "}
                  {ev.de === null ? "Criado em " : `${ROTULO_STATUS[ev.de]} → `}
                  <strong className="font-semibold">{ROTULO_STATUS[ev.para]}</strong>, por {nome(ev.quem)}
                  {ev.motivo && <span className="block text-texto-fraco">Motivo: {ev.motivo}</span>}
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
    </Dialog>
  );
}
