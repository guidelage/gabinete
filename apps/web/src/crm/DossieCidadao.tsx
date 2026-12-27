import { Mail, MapPin, Merge, Pencil, Phone, Plus, StickyNote, X } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";

import { nomeMunicipioRj } from "../atende/municipios-rj";
import { ROTULO_CANAL, ROTULO_STATUS_ATENDE, type CanalTodos, type StatusPublico } from "../atende/api";
import { Alert } from "../components/ui/alert";
import { AvisoCifra } from "../components/ui/aviso-cifra";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { FormularioContato, type DadosContato } from "../components/ui/formulario-contato";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { useAvisos } from "../components/ui/toast";
import { dataCurta, ROTULO_STATUS } from "../mesa/regras";
import { hashDoCard, hashDoProtocolo } from "../rota";
import { BotaoEncaminhar } from "../equipe/ModalEncaminhar";
import {
  CATEGORIAS,
  ROTULO_CATEGORIA,
  ROTULO_SITUACAO,
  SITUACOES_MANUAIS,
  mensagemErroCrm,
  rotuloOrigem,
  type Categoria,
  type ClienteCrm,
  type Dossie,
  type GrupoCrm,
  type GrupoDaPessoa,
  type PessoaParaProtocolo,
  type ProtocoloDoDossie,
  type Situacao,
} from "./api";
import { MesclarCadastros } from "./MesclarCadastros";

export interface DossieCidadaoProps {
  cliente: ClienteCrm;
  pessoaId: string;
  aoFechar: () => void;
  aoNovoProtocolo: (pessoa: PessoaParaProtocolo) => void;
  /** false: o protocolo aparece só como informação (sem link para o Disk30, que a pessoa não acessa). */
  podeAbrirProtocolo?: boolean;
  /** Etiqueta, categoria ou situação mudou: a lista e os números atrás da gaveta recarregam. */
  aoAtualizar?: () => void;
}

const MAX_ETIQUETAS = 20;

function Secao({ titulo, children, id }: { titulo: string; children: React.ReactNode; id: string }) {
  return (
    <section aria-labelledby={id} className="rounded-painel border border-borda-cartao bg-cartao p-4">
      <h3 id={id} className="etiqueta m-0 mb-2.5 text-texto-fraco">
        {titulo}
      </h3>
      {children}
    </section>
  );
}

/**
 * Dossiê 360° do cidadão, em gaveta: contato, etiquetas (editáveis), a linha do tempo de todos os protocolos do Disk30 e os
 * cards do Flow30 ligados a ele. O servidor só devolve os cards que a sessão enxerga (nunca um card restrito) e grava um
 * evento `crm.ver` ao abrir. Quem vê o contato mascarado (estagiário) continua vendo mascarado aqui.
 */
export function DossieCidadao({ cliente, pessoaId, aoFechar, aoNovoProtocolo, podeAbrirProtocolo = true, aoAtualizar }: DossieCidadaoProps) {
  const { avisar } = useAvisos();
  const idBase = useId();
  const [dossie, setDossie] = useState<Dossie | null>(null);
  const [erro, setErro] = useState<{ status: number; texto: string } | null>(null);
  const [novaEtiqueta, setNovaEtiqueta] = useState("");
  const [sugestoes, setSugestoes] = useState<string[]>([]);
  const [salvando, setSalvando] = useState(false);
  const [editandoContato, setEditandoContato] = useState(false);
  const [escolhendoGrupo, setEscolhendoGrupo] = useState(false);
  const [gruposDaBase, setGruposDaBase] = useState<GrupoCrm[]>([]);
  const [grupoEscolhido, setGrupoEscolhido] = useState("");
  const [mesclando, setMesclando] = useState<{ candidatoId: string | null } | null>(null);

  const carregar = useCallback(async () => {
    const r = await cliente.dossie(pessoaId);
    if (r.ok) {
      setDossie(r.dados);
      setErro(null);
    } else setErro({ status: r.status, texto: mensagemErroCrm(r.codigo, r.status) });
  }, [cliente, pessoaId]);

  useEffect(() => {
    setDossie(null);
    setEditandoContato(false);
    setMesclando(null);
    void carregar();
  }, [carregar]);

  // As etiquetas que a base já usa, para sugerir enquanto se digita (não é dado de cidadão).
  useEffect(() => {
    let vivo = true;
    void cliente.etiquetas().then((r) => {
      if (vivo && r.ok) setSugestoes(r.dados.itens.map((e) => e.nome));
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  const pessoa = dossie?.pessoa ?? null;

  async function abrirEscolhaDeGrupo() {
    const r = await cliente.grupos();
    if (!r.ok) return avisar(mensagemErroCrm(r.codigo, r.status), "erro");
    const jaTem = new Set((dossie?.grupos ?? []).map((g) => g.id));
    setGruposDaBase(r.dados.itens.filter((g) => !g.arquivado && !jaTem.has(g.id)));
    setGrupoEscolhido("");
    setEscolhendoGrupo(true);
  }
  async function colocarNoGrupo() {
    if (!pessoa || grupoEscolhido === "") return;
    const r = await cliente.adicionarAoGrupo(grupoEscolhido, [pessoa.id]);
    if (!r.ok) return avisar(mensagemErroCrm(r.codigo, r.status), "erro");
    setEscolhendoGrupo(false);
    avisar("Adicionado ao grupo", "sucesso");
    void carregar();
    aoAtualizar?.();
  }
  async function tirarDoGrupo(g: GrupoDaPessoa) {
    if (!pessoa) return;
    const r = await cliente.removerDoGrupo(g.id, pessoa.id);
    if (!r.ok) return avisar(mensagemErroCrm(r.codigo, r.status), "erro");
    avisar("Removido do grupo", "sucesso");
    void carregar();
    aoAtualizar?.();
  }

  /** Salva uma mudança e troca o dossiê pelo que o servidor devolveu (a verdade fica no banco). */
  async function mudar(corpo: Parameters<ClienteCrm["editar"]>[1], sucesso: string): Promise<boolean> {
    if (!pessoa || salvando) return false;
    setSalvando(true);
    const r = await cliente.editar(pessoa.id, corpo);
    setSalvando(false);
    if (!r.ok) {
      avisar(mensagemErroCrm(r.codigo, r.status), "erro");
      return false;
    }
    setDossie((d) => (d ? { ...d, pessoa: r.dados } : d));
    avisar(sucesso, "sucesso");
    aoAtualizar?.();
    return true;
  }

  async function salvarContato(mudou: Partial<DadosContato>) {
    // Nome nunca fica vazio no cadastro.
    if (mudou.nome === null) return avisar("O cadastro precisa de um nome.", "erro");
    const { nome, ...resto } = mudou;
    if (await mudar({ ...resto, ...(nome ? { nome } : {}) }, "Contato atualizado")) setEditandoContato(false);
  }

  function adicionarEtiqueta(e: FormEvent) {
    e.preventDefault();
    const nome = novaEtiqueta.trim();
    if (!pessoa || nome === "") return;
    if (pessoa.etiquetas.some((x) => x.nome.toLowerCase() === nome.toLowerCase())) {
      setNovaEtiqueta("");
      return;
    }
    if (pessoa.etiquetas.length >= MAX_ETIQUETAS) {
      avisar(`Use no máximo ${MAX_ETIQUETAS} etiquetas por pessoa.`, "erro");
      return;
    }
    setNovaEtiqueta("");
    void mudar({ etiquetas: [...pessoa.etiquetas.map((x) => x.nome), nome] }, "Etiqueta adicionada");
  }

  function removerEtiqueta(nome: string) {
    if (!pessoa) return;
    void mudar({ etiquetas: pessoa.etiquetas.filter((x) => x.nome !== nome).map((x) => x.nome) }, "Etiqueta removida");
  }

  const local = pessoa ? [pessoa.bairro, nomeMunicipioRj(pessoa.municipio_ibge)].filter(Boolean).join(" · ") : "";
  // PR #87: as chaves do servidor não abrem esta pessoa. O dossiê abre (protocolos e cards são legíveis), mas editar
  // recifraria a partir de campos vazios: o servidor recusa e a tela nem oferece.
  const ilegivel = pessoa?.cifra_invalida === true;
  const bloqueado = salvando || ilegivel;
  const semAcesso = erro?.status === 403;
  // Quem não vê o contato inteiro não recebe a ação nem o aviso; contato que não abre não se mescla.
  const podeMesclar = dossie?.pode_mesclar === true && !ilegivel;
  const homonimos = podeMesclar ? (dossie?.homonimos ?? []) : [];

  return (
    <>
    <Dialog
      aberto
      aoFechar={aoFechar}
      variante="gaveta"
      sobretitulo="CRM30 · Dossiê 360°"
      titulo={pessoa?.nome ?? "Dossiê do cidadão"}
      rodape={
        pessoa ? (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Button variante="fantasma" onClick={aoFechar}>
                Fechar
              </Button>
              <BotaoEncaminhar tipo="cidadao" itemId={pessoa.id} />
            </span>
            <Button variante="primaria" onClick={() => aoNovoProtocolo(pessoa)}>
              <Plus aria-hidden="true" focusable="false" size={16} />
              Novo protocolo para este cidadão
            </Button>
          </div>
        ) : undefined
      }
    >
      {erro && (
        <Alert
          variante={semAcesso ? "neutro" : "perigo"}
          {...(semAcesso
            ? {}
            : {
                acoes: (
                  <Button variante="secundaria" tamanho="compacto" onClick={() => void carregar()}>
                    Tentar de novo
                  </Button>
                ),
              })}
        >
          {semAcesso ? "Você não tem acesso ao dossiê deste cidadão." : erro.texto}
        </Alert>
      )}
      {dossie === null && !erro && (
        <Carregando>
          <Esqueleto className="mb-3 h-16 w-full" />
          <Esqueleto className="mb-3 h-32 w-full" />
          <Esqueleto className="h-40 w-full" />
        </Carregando>
      )}

      {dossie && pessoa && (
        <div className="space-y-4">
          {ilegivel && (
            <Alert variante="perigo">
              As chaves de cifra do servidor não abrem os dados desta pessoa. Protocolos e cards seguem visíveis; a edição
              fica bloqueada para não apagar o que ainda se recupera com a chave certa.
            </Alert>
          )}
          {homonimos.length > 0 && (
            <Alert className="mb-0 border-l-4 border-l-destaque">
              <p className="m-0 font-semibold">
                {homonimos.length === 1 ? "Há outro cadastro com o mesmo nome." : `Há ${homonimos.length} outros cadastros com o mesmo nome.`}{" "}
                Pode ser a mesma pessoa.
              </p>
              <ul className="m-0 mt-2 list-none space-y-2 p-0">
                {homonimos.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span id={`${idBase}-h-${h.id}`} className="min-w-0 break-all text-texto-fraco tabular-nums">
                      {[h.contato.telefone ?? h.contato.email ?? "Sem contato", h.bairro, nomeMunicipioRj(h.municipio_ibge)].filter(Boolean).join(" · ")}
                      {" · "}
                      {h.total_protocolos} {h.total_protocolos === 1 ? "protocolo" : "protocolos"}
                    </span>
                    <Button
                      variante="secundaria"
                      tamanho="compacto"
                      aria-describedby={`${idBase}-h-${h.id}`}
                      onClick={() => setMesclando({ candidatoId: h.id })}
                    >
                      Comparar e mesclar
                    </Button>
                  </li>
                ))}
              </ul>
            </Alert>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {ilegivel && <AvisoCifra />}
            <Badge>{ROTULO_CATEGORIA[pessoa.categoria]}</Badge>
            <Badge variante={pessoa.situacao === "ativo" ? "sucesso" : pessoa.situacao === "aguardando_retorno" ? "destaque" : "neutro"}>
              {ROTULO_SITUACAO[pessoa.situacao]}
            </Badge>
            <span className="text-xs text-texto-fraco tabular-nums">
              {pessoa.total_protocolos} {pessoa.total_protocolos === 1 ? "protocolo" : "protocolos"} · na base desde {dataCurta(pessoa.criado_em)} ·
              origem: {rotuloOrigem(pessoa.origem_principal)}
            </span>
          </div>

          <Secao id={`${idBase}-contato`} titulo="Contato">
            {editandoContato ? (
              <FormularioContato
                atual={{ nome: pessoa.nome, telefone: pessoa.contato.telefone, email: pessoa.contato.email, endereco: pessoa.endereco ?? null }}
                mascarado={pessoa.contato.mascarado}
                comEndereco
                salvando={salvando}
                aoCancelar={() => setEditandoContato(false)}
                aoSalvar={(mudou) => void salvarContato(mudou)}
              />
            ) : (
              <>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm text-texto">
              <li className="flex items-center gap-2">
                <Phone aria-hidden="true" focusable="false" size={14} className="shrink-0 text-texto-fraco" />
                <span className="sr-only">Telefone: </span>
                <span className="tabular-nums">{pessoa.contato.telefone ?? "Não informado"}</span>
              </li>
              <li className="flex items-center gap-2">
                <Mail aria-hidden="true" focusable="false" size={14} className="shrink-0 text-texto-fraco" />
                <span className="sr-only">E-mail: </span>
                <span className="min-w-0 break-all">{pessoa.contato.email ?? "Não informado"}</span>
              </li>
              <li className="flex items-start gap-2">
                <MapPin aria-hidden="true" focusable="false" size={14} className="mt-0.5 shrink-0 text-texto-fraco" />
                <span className="sr-only">Endereço: </span>
                <span className="min-w-0">{[pessoa.endereco, local].filter(Boolean).join(" · ") || "Não informado"}</span>
              </li>
              {pessoa.observacao && (
                <li className="flex items-start gap-2">
                  <StickyNote aria-hidden="true" focusable="false" size={14} className="mt-0.5 shrink-0 text-texto-fraco" />
                  <span className="sr-only">Observação: </span>
                  <span className="min-w-0 whitespace-pre-wrap">{pessoa.observacao}</span>
                </li>
              )}
            </ul>
            {pessoa.contato.mascarado && (
              <p role="note" className="m-0 mt-2.5 text-xs text-texto-fraco">
                Telefone e e-mail aparecem mascarados para o seu perfil (ADR 0005).
              </p>
            )}
            {dossie.pode_escrever !== false && !ilegivel && (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variante="secundaria" tamanho="compacto" onClick={() => setEditandoContato(true)}>
                  <Pencil aria-hidden="true" focusable="false" size={14} />
                  Editar contato
                </Button>
                {podeMesclar && (
                  <Button variante="secundaria" tamanho="compacto" onClick={() => setMesclando({ candidatoId: null })}>
                    <Merge aria-hidden="true" focusable="false" size={14} />
                    Mesclar com outro cadastro
                  </Button>
                )}
              </div>
            )}
              </>
            )}
          </Secao>

          <Secao id={`${idBase}-classificacao`} titulo="Classificação">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-sm text-texto">
                <span className="mb-1 block text-xs text-texto-fraco">Categoria</span>
                <Seletor
                  value={pessoa.categoria}
                  disabled={bloqueado}
                  aoMudar={(escolha) => void mudar({ categoria: escolha as Categoria }, "Categoria atualizada")}
                  className="h-9 text-sm"
                >
                  {CATEGORIAS.map((c) => (
                    <option key={c} value={c}>
                      {ROTULO_CATEGORIA[c]}
                    </option>
                  ))}
                </Seletor>
              </label>
              <label className="block text-sm text-texto">
                <span className="mb-1 block text-xs text-texto-fraco">Situação</span>
                <Seletor
                  value={pessoa.situacao === "arquivado" ? "arquivado" : "ativo"}
                  disabled={bloqueado}
                  aoMudar={(escolha) => void mudar({ situacao: escolha as Situacao }, "Situação atualizada")}
                  className="h-9 text-sm"
                >
                  {SITUACOES_MANUAIS.map((s) => (
                    <option key={s} value={s}>
                      {ROTULO_SITUACAO[s]}
                    </option>
                  ))}
                </Seletor>
              </label>
            </div>
            <p className="m-0 mt-2 text-xs text-texto-fraco">“Aguardando retorno” aparece sozinho enquanto houver protocolo sem resposta.</p>
          </Secao>

          <Secao id={`${idBase}-etiquetas`} titulo="Etiquetas">
            <ul aria-label="Etiquetas da pessoa" className="m-0 mb-2.5 flex list-none flex-wrap gap-1.5 p-0">
              {pessoa.etiquetas.length === 0 && <li className="text-sm text-texto-fraco">Nenhuma etiqueta ainda.</li>}
              {pessoa.etiquetas.map((e) => (
                <li
                  key={e.id}
                  className="inline-flex items-center gap-1 rounded-pilula border border-borda-campo bg-trilho py-0.5 pr-1 pl-2.5 text-xs font-semibold text-texto"
                >
                  {e.nome}
                  <button
                    type="button"
                    aria-label={`Remover a etiqueta ${e.nome}`}
                    disabled={bloqueado}
                    onClick={() => removerEtiqueta(e.nome)}
                    className="inline-flex size-5 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-texto-fraco transicao hover:text-texto disabled:cursor-not-allowed"
                  >
                    <X aria-hidden="true" focusable="false" size={12} />
                  </button>
                </li>
              ))}
            </ul>
            <form onSubmit={adicionarEtiqueta} className="flex items-center gap-2">
              <Input
                aria-label="Nova etiqueta"
                list={`${idBase}-lista`}
                value={novaEtiqueta}
                maxLength={40}
                autoComplete="off"
                placeholder="Ex.: Liderança comunitária, Zona Oeste, Saúde"
                onChange={(e) => setNovaEtiqueta(e.target.value)}
                className="h-9 text-sm"
              />
              <datalist id={`${idBase}-lista`}>
                {sugestoes.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
              <Button type="submit" variante="secundaria" tamanho="compacto" disabled={bloqueado || novaEtiqueta.trim() === ""}>
                Adicionar
              </Button>
            </form>
          </Secao>

          <Secao id={`${idBase}-grupos`} titulo="Grupos">
            <ul aria-label="Grupos da pessoa" className="m-0 mb-2.5 flex list-none flex-wrap gap-1.5 p-0">
              {(dossie.grupos ?? []).length === 0 && <li className="text-sm text-texto-fraco">Não está em nenhum grupo.</li>}
              {(dossie.grupos ?? []).map((g) => (
                <li key={g.id}>
                  <Badge className="gap-1.5">
                    {g.nome}
                    {dossie.pode_escrever !== false && (
                      <button
                        type="button"
                        aria-label={`Tirar do grupo ${g.nome}`}
                        onClick={() => void tirarDoGrupo(g)}
                        className="inline-flex cursor-pointer border-0 bg-transparent p-0 text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:text-perigo"
                      >
                        <X aria-hidden="true" focusable="false" size={12} />
                      </button>
                    )}
                  </Badge>
                </li>
              ))}
            </ul>
            {dossie.pode_escrever !== false && (
              <Button variante="secundaria" tamanho="compacto" onClick={() => void abrirEscolhaDeGrupo()}>
                <Plus aria-hidden="true" focusable="false" size={14} />
                Adicionar a um grupo
              </Button>
            )}
          </Secao>

          <Secao id={`${idBase}-protocolos`} titulo={`Protocolos no Disk30 (${dossie.protocolos.length})`}>
            {dossie.protocolos.length === 0 ? (
              <p className="m-0 text-sm text-texto-fraco">Este cidadão ainda não tem protocolo.</p>
            ) : (
              <ol aria-label="Linha do tempo dos protocolos" className="m-0 list-none space-y-2 p-0">
                {dossie.protocolos.map((p) => (
                  <li key={p.id}>
                    {podeAbrirProtocolo ? (
                      <a href={hashDoProtocolo(p.id)} data-protocolo={p.id} className={CLASSE_PROTOCOLO + " no-underline transicao [@media(any-hover:hover)]:hover:bg-selecao"}>
                        <CorpoDoProtocolo p={p} />
                      </a>
                    ) : (
                      <div data-protocolo={p.id} data-estatico="true" className={CLASSE_PROTOCOLO}>
                        <CorpoDoProtocolo p={p} />
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </Secao>

          <Secao id={`${idBase}-cards`} titulo={`Cards no Flow30 (${dossie.cards.length})`}>
            {dossie.cards.length === 0 ? (
              <p className="m-0 text-sm text-texto-fraco">Nenhum card visível para você está ligado a este cidadão.</p>
            ) : (
              <ul aria-label="Cards do Flow30" className="m-0 list-none space-y-2 p-0">
                {dossie.cards.map((c) => (
                  <li key={c.id}>
                    <a
                      href={hashDoCard(c.id)}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-campo border border-borda-cartao bg-superficie px-3 py-2 text-texto no-underline transicao [@media(any-hover:hover)]:hover:bg-selecao"
                    >
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold">{c.titulo}</span>
                      <Badge>{ROTULO_STATUS[c.status as keyof typeof ROTULO_STATUS] ?? c.status}</Badge>
                      <span className="w-full text-xs text-texto-fraco tabular-nums">
                        {c.area ? `${c.area} · ` : ""}
                        {dataCurta(c.criado_em)}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </Secao>
        </div>
      )}
    </Dialog>
      {mesclando && pessoa && (
        <MesclarCadastros
          cliente={cliente}
          pessoaId={pessoa.id}
          candidatoId={mesclando.candidatoId}
          aoFechar={() => setMesclando(null)}
          aoMesclar={() => {
            setMesclando(null);
            // O servidor leva o id absorvido ao principal: recarregar basta, mesmo com o sentido invertido.
            void carregar();
            aoAtualizar?.();
          }}
        />
      )}
      {escolhendoGrupo && (
        <Dialog aberto aoFechar={() => setEscolhendoGrupo(false)} titulo="Adicionar a um grupo">
          {gruposDaBase.length === 0 ? (
            <p className="mt-0 text-sm text-texto-fraco">Não há grupo disponível. Crie um em “Grupos e Listas”.</p>
          ) : (
            <>
              <label htmlFor={`${idBase}-grupo`} className="mb-1 block text-sm font-semibold">
                Grupo
              </label>
              <Seletor id={`${idBase}-grupo`} buscavel buscaPlaceholder="Buscar grupo…" value={grupoEscolhido} aoMudar={(escolha) => setGrupoEscolhido(escolha)}>
                <option value="">Escolha um grupo</option>
                {gruposDaBase.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.nome}
                  </option>
                ))}
              </Seletor>
            </>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <Button variante="fantasma" onClick={() => setEscolhendoGrupo(false)}>
              Cancelar
            </Button>
            <Button variante="primaria" disabled={grupoEscolhido === ""} onClick={() => void colocarNoGrupo()}>
              Adicionar
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

const CLASSE_PROTOCOLO = "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-campo border border-borda-cartao bg-superficie px-3 py-2 text-texto";

function CorpoDoProtocolo({ p }: { p: ProtocoloDoDossie }) {
  return (
    <>
      <span className="font-mono text-sm font-bold tabular-nums">{p.protocolo}</span>
      <span className="min-w-0 flex-1 truncate text-sm">{p.tema ?? "Sem tema"}</span>
      <Badge>{ROTULO_STATUS_ATENDE[p.status_publico as StatusPublico] ?? p.status_publico}</Badge>
      <span className="w-full text-xs text-texto-fraco tabular-nums">
        {dataCurta(p.criada_em)} · {ROTULO_CANAL[p.canal as CanalTodos] ?? p.canal}
        {nomeMunicipioRj(p.municipio_ibge) ? ` · ${nomeMunicipioRj(p.municipio_ibge)}` : ""}
      </span>
    </>
  );
}
