import { ExternalLink, Video } from "lucide-react";
import { useEffect, useId, useMemo, useState, type FormEvent } from "react";

import { CampoMencoes } from "../atende/CampoMencoes";
import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, descritoPor } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Interruptor } from "../components/ui/interruptor";
import { useAvisos } from "../components/ui/toast";
import { BotaoEncaminhar } from "../equipe/ModalEncaminhar";
import type { Mencionavel } from "../mesa/api";
import { MarcarPessoas } from "../mesa/MarcarPessoas";
import { mensagemDeErro, urlSegura } from "../mesa/regras";
import {
  CATEGORIAS,
  CATEGORIAS_ATIVIDADE,
  type Categoria,
  type CategoriaAtividade,
  type ClienteAgenda,
  type Compromisso,
  type Escopo,
  type EstadoGoogle,
  type PessoaConvidavel,
} from "./api";
import { ROTULO_ATIVIDADE, ROTULO_CATEGORIA, ROTULO_ESCOPO, diaLocal, horaLocal, isoDeBrasilia, somarDias, somarMinutos } from "./regras";

/** O que abre o modal: um compromisso novo (com dia e hora já escolhidos, ou não) ou um existente. */
export type PedidoDoModal =
  | { tipo: "novo"; dia: string; hora?: string; categoria?: Categoria; titulo?: string; convidar?: string[] }
  | { tipo: "ver"; compromisso: Compromisso };

interface Props {
  pedido: PedidoDoModal;
  cliente: ClienteAgenda;
  usuarioId: string;
  /** Estado da conexão Google; nulo enquanto não carregou (o Meet só aparece com a conexão confirmada). */
  google: EstadoGoogle | null;
  aoFechar: () => void;
  /** Gravou, respondeu ou cancelou: quem abriu recarrega a semana. */
  aoMudar: () => void;
}

const RESPOSTA_TEXTO = { pendente: "Aguardando resposta", confirmado: "Confirmou presença", recusado: "Recusou" } as const;

/**
 * Criar, ver, editar, responder e cancelar um compromisso. Quem vê e quem altera é o banco: a tela só habilita o que a API
 * disse (`pode_editar`, `minha_resposta`). O Meet só se oferece com a conexão Google confirmada; falha do Google nunca desfaz
 * o compromisso (a API responde `meet_status`).
 */
export function ModalCompromisso({ pedido, cliente, usuarioId, google, aoFechar, aoMudar }: Props) {
  const base = useId();
  const { avisar } = useAvisos();
  const existente = pedido.tipo === "ver" ? pedido.compromisso : null;
  const [editando, setEditando] = useState(pedido.tipo === "novo");
  const [titulo, setTitulo] = useState(existente?.titulo ?? (pedido.tipo === "novo" ? (pedido.titulo ?? "") : ""));
  const [atividade, setAtividade] = useState<CategoriaAtividade>(existente?.categoria_atividade ?? "agenda_politica");
  const [categoria, setCategoria] = useState<Categoria>(existente?.categoria ?? (pedido.tipo === "novo" ? (pedido.categoria ?? "reuniao") : "reuniao"));
  const [escopo, setEscopo] = useState<Escopo>(existente?.escopo ?? "equipe");
  const diaInicial = existente ? diaLocal(existente.inicio_em) : pedido.tipo === "novo" ? pedido.dia : "";
  const [dia, setDia] = useState(diaInicial);
  const [diaFinal, setDiaFinal] = useState(existente ? diaLocal(new Date(new Date(existente.fim_em).getTime() - 1).toISOString()) : diaInicial);
  const horaInicial = existente ? horaLocal(existente.inicio_em) : pedido.tipo === "novo" ? (pedido.hora ?? "09:00") : "09:00";
  const [inicio, setInicio] = useState(horaInicial);
  const [fim, setFim] = useState(existente ? horaLocal(existente.fim_em) : somarMinutos(horaInicial, 60));
  const [diaInteiro, setDiaInteiro] = useState(existente?.dia_inteiro ?? false);
  const [local, setLocal] = useState(existente?.local_texto ?? "");
  const [descricao, setDescricao] = useState(existente?.descricao ?? "");
  const [convidados, setConvidados] = useState<string[]>(existente?.participantes.map((p) => p.id) ?? (pedido.tipo === "novo" ? (pedido.convidar ?? []) : []));
  const [gerarMeet, setGerarMeet] = useState(false);
  const [pessoas, setPessoas] = useState<PessoaConvidavel[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [confirmandoCancelar, setConfirmandoCancelar] = useState(false);

  useEffect(() => {
    if (!editando) return;
    let vivo = true;
    void cliente.pessoas().then((r) => {
      if (vivo) setPessoas(r.ok ? r.dados.filter((p) => p.id !== usuarioId) : []);
    });
    return () => {
      vivo = false;
    };
  }, [editando, cliente, usuarioId]);

  // Quem se pode marcar (por nome ou @handle) e quem já está marcado; os convidados antigos que a lista não traz mantêm o nome.
  const mencionaveis = useMemo<Mencionavel[]>(
    () => (pessoas ?? []).map((p) => ({ id: p.id, nome: p.nome, handle: p.handle, avatar_versao: p.avatar_versao })),
    [pessoas],
  );
  const marcadas = useMemo<Mencionavel[]>(
    () =>
      convidados.map(
        (id) =>
          mencionaveis.find((m) => m.id === id) ??
          ({ id, nome: existente?.participantes.find((p) => p.id === id)?.nome ?? "Convidado", handle: null, avatar_versao: null } as Mencionavel),
      ),
    [convidados, mencionaveis, existente],
  );

  const ehCriador = existente !== null && existente.criado_por === usuarioId;
  const meetDisponivel = google?.conectado === true && (existente === null || (existente.link_meet === null && ehCriador));
  const idTitulo = `${base}-titulo`;
  const erroTitulo = titulo.trim() === "" && erro !== null ? "Dê um título ao compromisso." : undefined;

  function periodo(): { inicio_em: string; fim_em: string } | null {
    if (dia === "") return null;
    if (diaInteiro) return { inicio_em: isoDeBrasilia(dia, "00:00"), fim_em: isoDeBrasilia(somarDias(diaFinal >= dia ? diaFinal : dia, 1), "00:00") };
    const ultimo = diaFinal >= dia ? diaFinal : dia;
    if (ultimo === dia && fim <= inicio) return null;
    return { inicio_em: isoDeBrasilia(dia, inicio), fim_em: isoDeBrasilia(ultimo, fim) };
  }

  async function salvar(e: FormEvent) {
    e.preventDefault();
    const p = periodo();
    if (titulo.trim() === "") {
      setErro("Dê um título ao compromisso.");
      return;
    }
    if (p === null) {
      setErro("Confira a data e os horários: o fim precisa ser depois do início.");
      return;
    }
    setOcupado(true);
    setErro(null);
    const corpo = {
      titulo: titulo.trim(),
      descricao: descricao.trim() === "" ? null : descricao.trim(),
      categoria,
      categoria_atividade: atividade,
      escopo,
      ...p,
      dia_inteiro: diaInteiro,
      local_texto: local.trim() === "" ? null : local.trim(),
      participantes: convidados,
      gerar_meet: gerarMeet,
    };
    const r = existente ? await cliente.editar(existente.id, corpo) : await cliente.criar(corpo);
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    if (r.dados.meet_status === "falhou") {
      avisar("Compromisso salvo, mas o Google não gerou o link do Meet. Tente de novo em Editar.", "erro");
    } else {
      avisar(existente ? "Compromisso atualizado" : "Compromisso criado");
    }
    aoMudar();
    aoFechar();
  }

  async function responder(resposta: "confirmado" | "recusado") {
    if (!existente) return;
    setOcupado(true);
    setErro(null);
    const r = await cliente.responder(existente.id, resposta);
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    avisar(resposta === "confirmado" ? "Presença confirmada" : "Convite recusado");
    aoMudar();
    aoFechar();
  }

  async function cancelar() {
    if (!existente) return;
    setOcupado(true);
    setErro(null);
    const r = await cliente.cancelar(existente.id);
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    avisar("Compromisso cancelado");
    aoMudar();
    aoFechar();
  }

  const meet = existente !== null ? urlSegura(existente.link_meet) : null;

  // --- visão (somente leitura) -----------------------------------------------------------------------------------------
  if (existente !== null && !editando) {
    return (
      <Dialog
        aberto
        aoFechar={aoFechar}
        sobretitulo={`${ROTULO_ATIVIDADE[existente.categoria_atividade]} · ${ROTULO_CATEGORIA[existente.categoria]} · ${ROTULO_ESCOPO[existente.escopo]}`}
        titulo={existente.titulo}
        rodape={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <BotaoEncaminhar tipo="compromisso" itemId={existente.id} rotulo={existente.titulo} className="mr-auto" />
            {existente.pode_editar && !confirmandoCancelar && (
              <Button variante="perigo" tamanho="compacto" disabled={ocupado} onClick={() => setConfirmandoCancelar(true)}>
                Cancelar compromisso
              </Button>
            )}
            {existente.pode_editar && confirmandoCancelar && (
              <>
                <span className="text-sm text-texto-fraco">Cancelar de vez e avisar a quem foi convidado?</span>
                <Button variante="fantasma" tamanho="compacto" onClick={() => setConfirmandoCancelar(false)}>
                  Manter
                </Button>
                <Button variante="perigo" tamanho="compacto" disabled={ocupado} onClick={() => void cancelar()}>
                  Sim, cancelar
                </Button>
              </>
            )}
            {existente.pode_editar && !confirmandoCancelar && (
              <Button variante="primaria" tamanho="compacto" onClick={() => setEditando(true)}>
                Editar
              </Button>
            )}
          </div>
        }
      >
        <dl className="m-0 grid gap-3 text-sm">
          <div>
            <dt className="etiqueta text-texto-fraco">Quando</dt>
            <dd className="m-0 mt-1 tabular-nums">
              {existente.dia_inteiro
                ? `${dia.split("-").reverse().join("/")}, dia inteiro`
                : `${dia.split("-").reverse().join("/")}, ${horaLocal(existente.inicio_em)} às ${horaLocal(existente.fim_em)}`}
            </dd>
          </div>
          {existente.local_texto !== null && (
            <div>
              <dt className="etiqueta text-texto-fraco">Local</dt>
              <dd className="m-0 mt-1">{existente.local_texto}</dd>
            </div>
          )}
          {meet !== null && (
            <div>
              <dt className="etiqueta text-texto-fraco">Google Meet</dt>
              <dd className="m-0 mt-1">
                <a href={meet} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 font-semibold text-link">
                  <Video aria-hidden="true" focusable="false" size={14} />
                  Entrar na reunião
                  <ExternalLink aria-hidden="true" focusable="false" size={12} />
                  <span className="sr-only">(abre em outra aba)</span>
                </a>
              </dd>
            </div>
          )}
          {existente.descricao !== null && (
            <div>
              <dt className="etiqueta text-texto-fraco">Descrição</dt>
              <dd className="m-0 mt-1 whitespace-pre-wrap">{existente.descricao}</dd>
            </div>
          )}
          <div>
            <dt className="etiqueta text-texto-fraco">Criado por</dt>
            <dd className="m-0 mt-1">{existente.criado_por_nome}</dd>
          </div>
          {existente.participantes.length > 0 && (
            <div>
              <dt className="etiqueta text-texto-fraco">Convidados</dt>
              <dd className="m-0 mt-1">
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                  {existente.participantes.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2">
                      <span>{p.nome}</span>
                      <Badge>{RESPOSTA_TEXTO[p.resposta]}</Badge>
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          )}
        </dl>
        {existente.minha_resposta !== null && (
          <div className="mt-5 rounded-painel border border-borda-cartao bg-cartao p-3">
            <p className="m-0 mb-2 text-sm font-semibold">Você foi convidado(a): {RESPOSTA_TEXTO[existente.minha_resposta].toLowerCase()}.</p>
            <div className="flex flex-wrap gap-2">
              <Button variante="primaria" tamanho="compacto" disabled={ocupado} onClick={() => void responder("confirmado")}>
                Confirmar presença
              </Button>
              <Button variante="secundaria" tamanho="compacto" disabled={ocupado} onClick={() => void responder("recusado")}>
                Recusar
              </Button>
            </div>
          </div>
        )}
        {erro !== null && (
          <Alert variante="perigo" className="mt-3 mb-0">
            {erro}
          </Alert>
        )}
      </Dialog>
    );
  }

  // --- formulário -------------------------------------------------------------------------------------------------------
  const idForm = `${base}-form`;
  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      sobretitulo={existente ? "Editar compromisso" : "Novo compromisso"}
      titulo={existente ? existente.titulo : "Nova reunião"}
      rodape={
        <div className="flex justify-end gap-2">
          <Button variante="fantasma" tamanho="compacto" onClick={aoFechar}>
            Descartar
          </Button>
          <Button type="submit" form={idForm} variante="primaria" tamanho="compacto" disabled={ocupado}>
            {ocupado ? "Salvando…" : existente ? "Salvar alterações" : "Criar compromisso"}
          </Button>
        </div>
      }
    >
      <form id={idForm} onSubmit={(e) => void salvar(e)} noValidate>
        <Campo id={idTitulo} rotulo="Título" erro={erroTitulo}>
          <Input id={idTitulo} value={titulo} maxLength={200} aria-invalid={erroTitulo !== undefined} aria-describedby={descritoPor(idTitulo, erroTitulo)} onChange={(e) => setTitulo(e.target.value)} />
        </Campo>
        <div className="grid gap-x-3 sm:grid-cols-2">
          <Campo id={`${base}-atividade`} rotulo="Categoria">
            <Seletor id={`${base}-atividade`} value={atividade} aoMudar={(escolha) => setAtividade(escolha as CategoriaAtividade)}>
              {CATEGORIAS_ATIVIDADE.map((c) => (
                <option key={c} value={c}>
                  {ROTULO_ATIVIDADE[c]}
                </option>
              ))}
            </Seletor>
          </Campo>
          <Campo id={`${base}-cat`} rotulo="Tipo">
            <Seletor id={`${base}-cat`} value={categoria} aoMudar={(escolha) => setCategoria(escolha as Categoria)}>
              {CATEGORIAS.map((c) => (
                <option key={c} value={c}>
                  {ROTULO_CATEGORIA[c]}
                </option>
              ))}
            </Seletor>
          </Campo>
          <Campo id={`${base}-escopo`} rotulo="Escopo" dica={escopo === "pessoal" ? "Só você e quem for convidado veem." : "Toda a equipe vê."}>
            <Seletor id={`${base}-escopo`} value={escopo} aoMudar={(escolha) => setEscopo(escolha as Escopo)}>
              <option value="equipe">{ROTULO_ESCOPO.equipe}</option>
              <option value="pessoal">{ROTULO_ESCOPO.pessoal}</option>
            </Seletor>
          </Campo>
        </div>
        <div className="grid gap-x-3 sm:grid-cols-3">
          <Campo id={`${base}-dia`} rotulo="Data">
            <Input id={`${base}-dia`} type="date" value={dia} onChange={(e) => setDia(e.target.value)} />
          </Campo>
          {!diaInteiro && (
            <>
              <Campo id={`${base}-ini`} rotulo="Início">
                <Input id={`${base}-ini`} type="time" step={900} value={inicio} onChange={(e) => setInicio(e.target.value)} />
              </Campo>
              <Campo id={`${base}-fim`} rotulo="Fim">
                <Input id={`${base}-fim`} type="time" step={900} value={fim} onChange={(e) => setFim(e.target.value)} />
              </Campo>
            </>
          )}
        </div>
        {diaFinal !== dia && (
          <Campo id={`${base}-diafinal`} rotulo="Data final">
            <Input id={`${base}-diafinal`} type="date" value={diaFinal} onChange={(e) => setDiaFinal(e.target.value)} />
          </Campo>
        )}
        <div className="mb-4">
          <Interruptor checked={diaInteiro} onChange={(e) => setDiaInteiro(e.target.checked)}>
            Dia inteiro
          </Interruptor>
        </div>
        <Campo id={`${base}-local`} rotulo="Local (opcional)">
          <Input id={`${base}-local`} value={local} maxLength={200} onChange={(e) => setLocal(e.target.value)} />
        </Campo>
        <Campo id={`${base}-desc`} rotulo="Descrição (opcional)">
          <CampoMencoes
            id={`${base}-desc`}
            valor={descricao}
            maxLength={2000}
            rows={4}
            pessoas={mencionaveis}
            aoMudar={setDescricao}
            aoMarcar={(p) => setConvidados((atual) => (atual.includes(p.id) || atual.length >= 20 ? atual : [...atual, p.id]))}
            dica="Digite @ para marcar alguém: a pessoa entra nos participantes."
          />
        </Campo>
        <fieldset className="m-0 mb-4 border-0 p-0">
          <legend className="etiqueta mb-1 p-0 text-texto-fraco">Participantes</legend>
          {pessoas === null ? (
            <p className="m-0 text-sm text-texto-fraco">Carregando a equipe…</p>
          ) : (
            <MarcarPessoas id={`${base}-participantes`} pessoas={mencionaveis} marcadas={marcadas} aoMudar={(novas) => setConvidados(novas.map((m) => m.id))} excluir={[usuarioId]} />
          )}
          <p className="mt-1 mb-0 text-xs text-texto-fraco">Busque pelo nome ou pelo @handle. Cada convidado recebe o convite no sininho do Base30. Nenhum e-mail sai do sistema.</p>
        </fieldset>
        {meetDisponivel && (
          <div className="mb-2">
            <Interruptor checked={gerarMeet} onChange={(e) => setGerarMeet(e.target.checked)}>
              Gerar link oficial do Google Meet
            </Interruptor>
            <p className="mt-1 mb-0 text-xs text-texto-fraco">
              Vai ao Google só o título e o horário (sem descrição, local nem convidados).
            </p>
          </div>
        )}
        {erro !== null && (
          <Alert variante="perigo" className="mb-0">
            {erro}
          </Alert>
        )}
      </form>
    </Dialog>
  );
}
