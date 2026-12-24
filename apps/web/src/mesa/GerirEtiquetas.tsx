import { Check, ChevronDown, EyeOff, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Carregando, EsqueletoTexto } from "../components/ui/esqueleto";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import { CORES_ETIQUETA, type Area, type ClienteMesa, type CorEtiqueta, type Etiqueta } from "./api";
import { CLASSE_ETIQUETA, ROTULO_COR, mensagemDeErro } from "./regras";
import { Dica } from "../components/ui/Dica";

export const MAX_NOME_ETIQUETA = 40;

const MOLA_LISTA = { type: "spring" as const, stiffness: 460, damping: 34, mass: 0.65 };

/** Fundo tonal ultrafino + bolinha nítida usando os mesmos tokens semânticos das 8 cores. */
const SWATCH_COR: Record<CorEtiqueta, string> = {
  cinza: "bg-sobre-etiqueta-cinza",
  azul: "bg-sobre-etiqueta-azul",
  ciano: "bg-sobre-etiqueta-ciano",
  verde: "bg-sobre-etiqueta-verde",
  amarelo: "bg-sobre-etiqueta-amarelo",
  laranja: "bg-sobre-etiqueta-laranja",
  vermelho: "bg-sobre-etiqueta-vermelho",
  roxo: "bg-sobre-etiqueta-roxo",
};

interface GerirEtiquetasProps {
  cliente: ClienteMesa;
  area: Area;
  aoFechar: () => void;
  /** Avisa o quadro para recarregar o catálogo do filtro (e os cartões, que mostram as etiquetas). */
  aoMudar: () => void;
}

/** O mesmo que a API e o banco conferem: NFC, aparado, 1 a 40 caracteres, sem caractere de controle. */
export function nomeDeEtiquetaValido(bruto: string): string | null {
  const nome = bruto.normalize("NFC").trim();
  if (nome.length < 1 || nome.length > MAX_NOME_ETIQUETA || /\p{Cc}/u.test(nome)) return null;
  return nome;
}

interface SeletorCorProps {
  cor: CorEtiqueta;
  aoEscolher: (cor: CorEtiqueta) => void;
  rotulo: string;
  alinhamento?: "esquerda" | "direita";
}

/** Bolinha clicável de cor que abre um popover compacto com os 8 swatches circulares da paleta fechada. */
function SeletorCor({ cor, aoEscolher, rotulo, alinhamento = "esquerda" }: SeletorCorProps) {
  const [aberto, setAberto] = useState(false);
  const caixaRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!aberto) return;
    const aoClicarFora = (e: MouseEvent) => {
      if (caixaRef.current && e.target instanceof Node && !caixaRef.current.contains(e.target)) {
        setAberto(false);
      }
    };
    const aoTeclar = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setAberto(false);
      }
    };
    document.addEventListener("mousedown", aoClicarFora);
    document.addEventListener("keydown", aoTeclar, true);
    return () => {
      document.removeEventListener("mousedown", aoClicarFora);
      document.removeEventListener("keydown", aoTeclar, true);
    };
  }, [aberto]);

  return (
    <div ref={caixaRef} className="relative shrink-0">
      <Dica content={`Cor: ${ROTULO_COR[cor]}`}>
        <button
          type="button"
          aria-label={`${rotulo}: ${ROTULO_COR[cor]}`}
          aria-expanded={aberto}
          aria-controls={`${id}-cores`}
          onClick={() => setAberto((v) => !v)}
          className={cn(
            "inline-flex size-7 cursor-pointer items-center justify-center rounded-campo border border-borda bg-trilho/60 transicao active:scale-[0.95]",
            "[@media(any-hover:hover)]:hover:border-borda-campo [@media(any-hover:hover)]:hover:bg-trilho",
          )}
        >
          <span aria-hidden="true" className={cn("size-3 rounded-full ring-1 ring-borda-campo/30", SWATCH_COR[cor])} />
        </button>
      </Dica>
      {aberto && (
        <div
          id={`${id}-cores`}
          role="radiogroup"
          aria-label={rotulo}
          className={cn(
            "surge-popover absolute top-[calc(100%+6px)] z-30 grid grid-cols-4 gap-1.5 rounded-painel border border-borda-cartao bg-superficie p-2 shadow-cartao-alta",
            alinhamento === "esquerda" ? "left-0 origin-top-left" : "right-0 origin-top-right",
          )}
        >
          {CORES_ETIQUETA.map((c) => {
            const marcada = cor === c;
            return (
              <Dica key={c} content={ROTULO_COR[c]}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={marcada}
                  aria-label={ROTULO_COR[c]}
                  onClick={() => {
                    aoEscolher(c);
                    setAberto(false);
                  }}
                  className={cn(
                    "inline-flex size-7 cursor-pointer items-center justify-center rounded-full border-0 transicao active:scale-[0.92]",
                    SWATCH_COR[c],
                    marcada ? "ring-2 ring-foco ring-offset-2 ring-offset-superficie" : "opacity-85 [@media(any-hover:hover)]:hover:scale-110 [@media(any-hover:hover)]:hover:opacity-100",
                  )}
                >
                  {marcada && <Check aria-hidden="true" focusable="false" size={12} className="text-superficie" />}
                </button>
              </Dica>
            );
          })}
        </div>
      )}
    </div>
  );
}

const ACAO_ICONE =
  "inline-flex size-7 cursor-pointer items-center justify-center rounded-campo border border-transparent bg-transparent text-texto-fraco transicao active:scale-[0.95] [@media(any-hover:hover)]:hover:border-borda [@media(any-hover:hover)]:hover:bg-superficie [@media(any-hover:hover)]:hover:text-texto disabled:cursor-not-allowed disabled:opacity-40";

/**
 * Gerir etiquetas (migrations 0015 e 0026 — redesign Apple/Linear no PR #46):
 * - Barra de criação inline de 1 linha no topo (bolinha de cor + input direto + escopo segmentado + "Criar").
 * - Lista minimalista de etiquetas ativas com hover-reveal de ícones compactos, edição inline na própria linha
 *   (lápis ou duplo clique, Enter salva, Esc cancela) e confirmação de exclusão na própria linha.
 * - Etiquetas desativadas recolhidas numa gaveta discreta no rodapé ("Desativadas (N) ▾").
 */
export function GerirEtiquetas({ cliente, area, aoFechar, aoMudar }: GerirEtiquetasProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const reduzido = Boolean(useReducedMotion());

  const [lista, setLista] = useState<Etiqueta[] | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [nome, setNome] = useState("");
  const [cor, setCor] = useState<CorEtiqueta>("azul");
  const [escopo, setEscopo] = useState<"area" | "gabinete">(area.gere_etiquetas ? "area" : "gabinete");
  const [erroNome, setErroNome] = useState<string | undefined>(undefined);
  const [vibrarErro, setVibrarErro] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [anuncio, setAnuncio] = useState("");
  const [editando, setEditando] = useState<{ id: string; nome: string; cor: CorEtiqueta } | null>(null);
  const [erroEdicao, setErroEdicao] = useState<string | undefined>(undefined);
  const [excluindoId, setExcluindoId] = useState<string | null>(null);
  const [desativadasAbertas, setDesativadasAbertas] = useState(false);

  const carregar = useCallback(async () => {
    const r = await cliente.etiquetas(area.id, true);
    if (r.ok) setLista(r.dados);
    else setFalha(mensagemDeErro(r));
  }, [cliente, area.id]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  function acionarErroNome(msg: string) {
    setErroNome(msg);
    setVibrarErro(false);
    requestAnimationFrame(() => setVibrarErro(true));
    document.getElementById(`${base}-nome`)?.focus();
  }

  async function criar(e: FormEvent) {
    e.preventDefault();
    if (ocupado) return;
    const valido = nomeDeEtiquetaValido(nome);
    if (valido === null) {
      acionarErroNome(`Dê um nome de 1 a ${MAX_NOME_ETIQUETA} caracteres.`);
      return;
    }
    setErroNome(undefined);
    setVibrarErro(false);
    setFalha(null);
    setOcupado(true);
    const r = await cliente.criarEtiqueta({ area_id: escopo === "area" ? area.id : null, nome: valido, cor });
    setOcupado(false);
    if (!r.ok) {
      if (r.codigo === "etiqueta_duplicada" || r.codigo === "nome_invalido") acionarErroNome(mensagemDeErro(r));
      else setFalha(mensagemDeErro(r));
      return;
    }
    setNome("");
    setAnuncio(`Etiqueta "${r.dados.nome}" criada.`);
    avisar("Etiqueta criada");
    await carregar();
    aoMudar();
  }

  async function salvarEdicao(etq: Etiqueta, e: FormEvent) {
    e.preventDefault();
    if (ocupado || !editando || editando.id !== etq.id) return;
    const valido = nomeDeEtiquetaValido(editando.nome);
    if (valido === null) {
      setErroEdicao(`Dê um nome de 1 a ${MAX_NOME_ETIQUETA} caracteres.`);
      return;
    }
    if (valido === etq.nome && editando.cor === etq.cor) {
      setEditando(null);
      setErroEdicao(undefined);
      return;
    }
    setErroEdicao(undefined);
    setFalha(null);
    setOcupado(true);
    const r = await cliente.mudarEtiqueta(etq.id, { nome: valido, cor: editando.cor });
    setOcupado(false);
    if (!r.ok) {
      if (r.codigo === "etiqueta_duplicada" || r.codigo === "nome_invalido") setErroEdicao(mensagemDeErro(r));
      else setFalha(mensagemDeErro(r));
      return;
    }
    setEditando(null);
    setAnuncio(`Etiqueta "${r.dados.nome}" atualizada.`);
    avisar("Etiqueta atualizada");
    await carregar();
    aoMudar();
  }

  async function alternar(etq: Etiqueta) {
    setFalha(null);
    setOcupado(true);
    const r = await cliente.mudarEtiqueta(etq.id, !etq.ativa);
    setOcupado(false);
    if (!r.ok) {
      setFalha(mensagemDeErro(r));
      return;
    }
    setAnuncio(`Etiqueta "${etq.nome}" ${r.dados.ativa ? "reativada" : "desativada"}.`);
    avisar(r.dados.ativa ? "Etiqueta reativada" : "Etiqueta desativada");
    await carregar();
    aoMudar();
  }

  async function excluir(etq: Etiqueta) {
    setFalha(null);
    setOcupado(true);
    const r = await cliente.excluirEtiqueta(etq.id);
    setOcupado(false);
    if (!r.ok) {
      setFalha(mensagemDeErro(r));
      return;
    }
    setExcluindoId(null);
    setAnuncio(`Etiqueta "${etq.nome}" excluída.`);
    avisar("Etiqueta excluída");
    await carregar();
    aoMudar();
  }

  function aoTeclarNaEdicao(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setEditando(null);
      setErroEdicao(undefined);
    }
  }

  const ativas = (lista ?? []).filter((e) => e.ativa);
  const desativadas = (lista ?? []).filter((e) => !e.ativa);
  const doGabineteAtivas = ativas.filter((e) => e.area_id === null);
  const daAreaAtivas = ativas.filter((e) => e.area_id !== null);
  const escolheEscopo = area.gere_etiquetas && area.gere_etiquetas_gabinete;
  const temTexto = nome.trim().length > 0;

  function renderLinha(e: Etiqueta, inativa = false) {
    const emEdicao = editando?.id === e.id;
    const confirmandoExclusao = excluindoId === e.id;

    return (
      <motion.li
        key={e.id}
        layout={reduzido ? false : "position"}
        initial={reduzido ? false : { opacity: 0, y: -4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={reduzido ? { opacity: 0 } : { opacity: 0, height: 0 }}
        transition={reduzido ? { duration: 0.01 } : MOLA_LISTA}
        className={cn(
          "group rounded-campo px-2.5 py-1.5 transicao",
          !emEdicao && !confirmandoExclusao && "[@media(any-hover:hover)]:hover:bg-trilho/70",
          inativa && "opacity-75",
        )}
      >
        {emEdicao ? (
          <form onSubmit={(ev) => void salvarEdicao(e, ev)} noValidate className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2 rounded-campo border border-foco bg-superficie px-2 py-1 ring-2 ring-foco/15">
              <SeletorCor
                cor={editando.cor}
                aoEscolher={(novaCor) => setEditando({ ...editando, cor: novaCor })}
                rotulo="Cor da etiqueta"
              />
              <label htmlFor={`${base}-ed-${e.id}`} className="sr-only">
                Novo nome da etiqueta
              </label>
              <input
                id={`${base}-ed-${e.id}`}
                type="text"
                autoFocus
                value={editando.nome}
                maxLength={MAX_NOME_ETIQUETA}
                aria-invalid={erroEdicao !== undefined}
                onKeyDown={aoTeclarNaEdicao}
                onChange={(ev) => {
                  setEditando({ ...editando, nome: ev.target.value });
                  if (erroEdicao) setErroEdicao(undefined);
                }}
                className="min-w-0 flex-1 border-0 bg-transparent text-sm text-texto outline-none"
              />
              <Dica content="Salvar (Enter)">
                <button
                  type="submit"
                  disabled={ocupado}
                  aria-label="Salvar"
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-campo border border-primaria bg-primaria px-2 text-xs font-semibold text-sobre-primaria transicao active:scale-[0.97] disabled:opacity-50"
                >
                  <Check aria-hidden="true" focusable="false" size={13} />
                  Salvar
                </button>
              </Dica>
              <Dica content="Cancelar (Esc)">
                <button
                  type="button"
                  disabled={ocupado}
                  aria-label="Cancelar edição"
                  onClick={() => {
                    setEditando(null);
                    setErroEdicao(undefined);
                  }}
                  className={ACAO_ICONE}
                >
                  <X aria-hidden="true" focusable="false" size={14} />
                </button>
              </Dica>
            </div>
            {erroEdicao && (
              <p role="alert" className="erro-vibra m-0 pl-1 text-xs font-medium text-perigo">
                {erroEdicao}
              </p>
            )}
          </form>
        ) : (
          <>
            <div
              className="flex min-h-8 items-center gap-2.5"
              onDoubleClick={() => {
                if (!e.pode_gerir || ocupado) return;
                setExcluindoId(null);
                setErroEdicao(undefined);
                setEditando({ id: e.id, nome: e.nome, cor: e.cor });
              }}
            >
              <span
                className={cn(
                  "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-campo border-transparent px-2 py-0.5 text-sm font-medium",
                  CLASSE_ETIQUETA[e.cor],
                  "!border-0",
                )}
              >
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-current" />
                <span className="truncate">{e.nome}</span>
              </span>
              {inativa && (
                <span className="text-[0.6875rem] text-texto-fraco">
                  {e.area_id === null ? "Gabinete" : area.nome}
                </span>
              )}

              <span className="ml-auto flex shrink-0 items-center gap-2">
                {e.em_uso > 0 ? (
                  <span className="text-xs text-texto-fraco tabular-nums">
                    {e.em_uso} {e.em_uso === 1 ? "card" : "cards"}
                  </span>
                ) : (
                  <span aria-hidden="true" className="text-xs text-texto-fraco/45 tabular-nums">
                    —
                  </span>
                )}

                {e.pode_gerir && (
                  <span
                    className={cn(
                      "inline-flex items-center gap-0.5 transicao",
                      "opacity-0 group-focus-within:opacity-100 [@media(any-hover:hover)]:group-hover:opacity-100 [@media(hover:none)]:opacity-100",
                      confirmandoExclusao && "opacity-100",
                    )}
                  >
                    {!inativa && (
                      <Dica content="Renomear ou trocar cor">
                        <button
                          type="button"
                          disabled={ocupado}
                          aria-label={`Editar etiqueta: ${e.nome}`}
                          className={ACAO_ICONE}
                          onClick={() => {
                            setExcluindoId(null);
                            setErroEdicao(undefined);
                            setEditando({ id: e.id, nome: e.nome, cor: e.cor });
                          }}
                        >
                          <Pencil aria-hidden="true" focusable="false" size={14} />
                        </button>
                      </Dica>
                    )}
                    <Dica content={e.ativa ? "Desativar" : "Reativar"}>
                      <button
                        type="button"
                        disabled={ocupado}
                        aria-label={`${e.ativa ? "Desativar" : "Reativar"} etiqueta: ${e.nome}`}
                        className={ACAO_ICONE}
                        onClick={() => void alternar(e)}
                      >
                        {e.ativa ? (
                          <EyeOff aria-hidden="true" focusable="false" size={14} />
                        ) : (
                          <RotateCcw aria-hidden="true" focusable="false" size={14} />
                        )}
                      </button>
                    </Dica>
                    <Dica content="Excluir etiqueta">
                      <button
                        type="button"
                        disabled={ocupado}
                        aria-expanded={confirmandoExclusao}
                        aria-label={`Excluir etiqueta: ${e.nome}`}
                        className={cn(
                          ACAO_ICONE,
                          "[@media(any-hover:hover)]:hover:border-perigo/35 [@media(any-hover:hover)]:hover:bg-perigo-suave [@media(any-hover:hover)]:hover:text-perigo",
                        )}
                        onClick={() => {
                          setEditando(null);
                          setExcluindoId((atual) => (atual === e.id ? null : e.id));
                        }}
                      >
                        <Trash2 aria-hidden="true" focusable="false" size={14} />
                      </button>
                    </Dica>
                  </span>
                )}
              </span>
            </div>

            {confirmandoExclusao && (
              <div
                role="group"
                aria-label={`Confirmar exclusão da etiqueta ${e.nome}`}
                className="surge-popover origin-top mt-2 flex flex-wrap items-center justify-between gap-2 rounded-campo border border-perigo/50 bg-perigo-suave px-2.5 py-2 text-xs text-perigo"
              >
                <p className="m-0 min-w-0 flex-1">
                  {e.em_uso === 0
                    ? `Excluir "${e.nome}"? Nenhum card será afetado.`
                    : `Excluir "${e.nome}"? Ela será removida de ${e.em_uso} ${e.em_uso === 1 ? "card" : "cards"}.`}
                </p>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button variante="perigo" tamanho="compacto" disabled={ocupado} onClick={() => void excluir(e)}>
                    Confirmar exclusão
                  </Button>
                  <Button variante="fantasma" tamanho="compacto" disabled={ocupado} onClick={() => setExcluindoId(null)}>
                    Cancelar
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </motion.li>
    );
  }

  function renderSecao(titulo: string, itens: Etiqueta[]) {
    return (
      <section aria-label={titulo} className="mb-4 last:mb-0">
        <div className="mb-1.5 flex items-center justify-between px-2.5">
          <h3 className="m-0 text-xs font-medium text-texto-fraco">{titulo}</h3>
          <span className="text-xs text-texto-fraco/70 tabular-nums">{itens.length}</span>
        </div>
        {itens.length === 0 ? (
          <p className="m-0 px-2.5 py-2 text-xs text-texto-fraco">Nenhuma etiqueta ativa.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            <AnimatePresence initial={false}>{itens.map((e) => renderLinha(e))}</AnimatePresence>
          </ul>
        )}
      </section>
    );
  }

  return (
    <Dialog aberto aoFechar={aoFechar} sobretitulo={`Flow30 · ${area.nome}`} titulo="Gerenciar etiquetas">
      <p className="sr-only" aria-live="polite">
        {anuncio}
      </p>
      {falha && <Alert variante="perigo">{falha}</Alert>}

      {/* Barra de criação inline de 1 linha no topo */}
      <form id={`${base}-form`} onSubmit={(e) => void criar(e)} noValidate className="mb-5">
        <div
          className={cn(
            "flex flex-wrap items-center gap-1.5 rounded-painel border bg-superficie p-1.5 shadow-cartao transicao",
            erroNome
              ? "border-perigo ring-2 ring-perigo/15"
              : "border-borda-campo/70 focus-within:border-foco focus-within:ring-2 focus-within:ring-foco/15",
            vibrarErro && "erro-vibra",
          )}
        >
          <SeletorCor cor={cor} aoEscolher={setCor} rotulo="Cor da nova etiqueta" />

          <label htmlFor={`${base}-nome`} className="sr-only">
            Nova etiqueta
          </label>
          <input
            id={`${base}-nome`}
            type="text"
            value={nome}
            maxLength={MAX_NOME_ETIQUETA}
            placeholder="Nova etiqueta…"
            aria-invalid={erroNome !== undefined}
            aria-describedby={erroNome ? `${base}-erro` : `${base}-dica`}
            onChange={(e) => {
              setNome(e.target.value);
              if (erroNome) setErroNome(undefined);
            }}
            className="h-7 min-w-[9rem] flex-1 border-0 bg-transparent px-1 text-sm text-texto outline-none placeholder:text-texto-fraco"
          />

          {escolheEscopo && (
            <div
              role="radiogroup"
              aria-label="Escopo da etiqueta"
              className="inline-flex items-center gap-0.5 rounded-campo border border-borda bg-trilho p-0.5"
            >
              {(
                [
                  { valor: "gabinete", rotulo: "Gabinete" },
                  { valor: "area", rotulo: "Área" },
                ] as const
              ).map((op) => {
                const selecionado = escopo === op.valor;
                return (
                  <button
                    key={op.valor}
                    type="button"
                    role="radio"
                    aria-checked={selecionado}
                    onClick={() => setEscopo(op.valor)}
                    className={cn(
                      "relative inline-flex h-6 cursor-pointer items-center rounded-campo border-0 px-2 text-xs font-medium transicao",
                      selecionado
                        ? "bg-superficie text-texto shadow-cartao"
                        : "bg-transparent text-texto-fraco [@media(any-hover:hover)]:hover:text-texto",
                    )}
                  >
                    {op.rotulo}
                  </button>
                );
              })}
            </div>
          )}

          <Button
            type="submit"
            variante={temTexto ? "primaria" : "secundaria"}
            tamanho="compacto"
            disabled={ocupado}
            className="h-7 px-3 text-xs"
          >
            Criar
          </Button>
        </div>

        {erroNome ? (
          <p id={`${base}-erro`} role="alert" className="m-0 mt-1.5 pl-1 text-xs font-medium text-perigo">
            {erroNome}
          </p>
        ) : (
          <p id={`${base}-dica`} className="m-0 mt-1.5 flex items-center justify-between pl-1 text-[0.6875rem] text-texto-fraco">
            <span>
              {escopo === "area" ? `Escopo: área ${area.nome}.` : "Escopo: gabinete inteiro."} Nunca use dado de cidadão.
            </span>
            {temTexto && (
              <span className="tabular-nums">
                {nome.trim().length}/{MAX_NOME_ETIQUETA}
              </span>
            )}
          </p>
        )}
      </form>

      {lista === null && !falha ? (
        <Carregando>
          <EsqueletoTexto linhas={4} />
        </Carregando>
      ) : (
        <>
          {renderSecao("Do gabinete", doGabineteAtivas)}
          {renderSecao(`Da área ${area.nome}`, daAreaAtivas)}

          {desativadas.length > 0 && (
            <div className="mt-4 border-t border-borda pt-3">
              <button
                type="button"
                aria-expanded={desativadasAbertas}
                aria-controls={`${base}-desativadas`}
                onClick={() => setDesativadasAbertas((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between rounded-campo border-0 bg-transparent px-2.5 py-1.5 text-xs font-medium text-texto-fraco transicao [@media(any-hover:hover)]:hover:bg-trilho/60 [@media(any-hover:hover)]:hover:text-texto"
              >
                <span className="tabular-nums">Desativadas ({desativadas.length})</span>
                <ChevronDown
                  aria-hidden="true"
                  focusable="false"
                  size={14}
                  className={cn("transition-transform duration-150", desativadasAbertas && "rotate-180")}
                />
              </button>
              {desativadasAbertas && (
                <ul id={`${base}-desativadas`} className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
                  <AnimatePresence initial={false}>{desativadas.map((e) => renderLinha(e, true))}</AnimatePresence>
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}
