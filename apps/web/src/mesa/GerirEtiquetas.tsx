import { Carregando, EsqueletoTexto } from "../components/ui/esqueleto";
import { Check, EyeOff, Pencil, Plus, RotateCcw, Tags, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Select, descritoPor } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import { CORES_ETIQUETA, type Area, type ClienteMesa, type CorEtiqueta, type Etiqueta } from "./api";
import { EtiquetaPilula } from "./EtiquetaPilula";
import { CLASSE_ETIQUETA, ROTULO_COR, mensagemDeErro } from "./regras";

export const MAX_NOME_ETIQUETA = 40;
const DICA_NOME = "Curto e de trabalho (ex.: Ofício, Imprensa). Nunca dado de cidadão.";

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

/**
 * Gerir etiquetas (migrations 0015 e 0026): criar, editar (renomear e trocar cor), desativar/reativar e excluir
 * (inclusive quando vinculada a cards, com confirmação explícita informando quantos cards perderão a etiqueta).
 */
export function GerirEtiquetas({ cliente, area, aoFechar, aoMudar }: GerirEtiquetasProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const [lista, setLista] = useState<Etiqueta[] | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [nome, setNome] = useState("");
  const [cor, setCor] = useState<CorEtiqueta>("azul");
  const [escopo, setEscopo] = useState<"area" | "gabinete">(area.gere_etiquetas ? "area" : "gabinete");
  const [erroNome, setErroNome] = useState<string | undefined>(undefined);
  const [vibrarErro, setVibrarErro] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [anuncio, setAnuncio] = useState("");
  const [criando, setCriando] = useState(false);
  const [editando, setEditando] = useState<{ id: string; nome: string; cor: CorEtiqueta } | null>(null);
  const [erroEdicao, setErroEdicao] = useState<string | undefined>(undefined);
  const [excluindoId, setExcluindoId] = useState<string | null>(null);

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
    setCriando(false);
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

  const doGabinete = (lista ?? []).filter((e) => e.area_id === null);
  const daArea = (lista ?? []).filter((e) => e.area_id !== null);
  const totalAtivas = (lista ?? []).filter((e) => e.ativa).length;
  const totalDesativadas = (lista ?? []).length - totalAtivas;
  const escolheEscopo = area.gere_etiquetas && area.gere_etiquetas_gabinete;
  const previa: Etiqueta = {
    id: "previa",
    area_id: escopo === "area" ? area.id : null,
    nome: nome.trim() || "Prévia da etiqueta",
    cor,
    ativa: true,
    em_uso: 0,
    pode_gerir: true,
  };

  function secao(titulo: string, itens: Etiqueta[]) {
    const ativas = itens.filter((i) => i.ativa).length;
    return (
      <section aria-label={titulo} className="mb-5 last:mb-0">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="etiqueta m-0 text-texto-fraco">{titulo}</h3>
          <span className="rounded-campo border border-borda bg-trilho px-1.5 py-0.5 text-[0.6875rem] font-semibold text-texto-fraco tabular-nums">
            {ativas} {ativas === 1 ? "ativa" : "ativas"}
            {itens.length > ativas ? ` · ${itens.length - ativas} inativa${itens.length - ativas === 1 ? "" : "s"}` : ""}
          </span>
        </div>
        {itens.length === 0 ? (
          <div className="rounded-painel border border-dashed border-borda bg-canvas px-4 py-3 text-sm text-texto-fraco">
            Nenhuma etiqueta cadastrada neste escopo.
          </div>
        ) : (
          <ul className="m-0 list-none divide-y divide-borda overflow-hidden rounded-painel border border-borda bg-superficie p-0">
            {itens.map((e) => {
              const emEdicao = editando?.id === e.id;
              const confirmandoExclusao = excluindoId === e.id;
              return (
                <li
                  key={e.id}
                  className={cn(
                    "px-3 py-2 transicao",
                    !emEdicao && !confirmandoExclusao && "hover:bg-trilho/60",
                    !e.ativa && !emEdicao && "bg-canvas/60 opacity-80",
                  )}
                >
                  {emEdicao ? (
                    <form
                      onSubmit={(ev) => void salvarEdicao(e, ev)}
                      noValidate
                      className="surge-popover origin-top flex flex-col gap-3 py-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="etiqueta text-texto-fraco">Editar etiqueta</span>
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-texto-fraco">Prévia:</span>
                          <EtiquetaPilula
                            etiqueta={{
                              nome: editando.nome.trim() || e.nome,
                              cor: editando.cor,
                              ativa: e.ativa,
                            }}
                          />
                        </div>
                      </div>
                      <div>
                        <label htmlFor={`${base}-ed-${e.id}`} className="sr-only">
                          Novo nome da etiqueta
                        </label>
                        <Input
                          id={`${base}-ed-${e.id}`}
                          autoFocus
                          value={editando.nome}
                          maxLength={MAX_NOME_ETIQUETA}
                          aria-invalid={erroEdicao !== undefined}
                          onChange={(ev) => {
                            setEditando({ ...editando, nome: ev.target.value });
                            if (erroEdicao) setErroEdicao(undefined);
                          }}
                        />
                        {erroEdicao && (
                          <p role="alert" className="erro-vibra m-0 mt-1 text-xs font-medium text-perigo">
                            {erroEdicao}
                          </p>
                        )}
                      </div>
                      <fieldset className="m-0 border-0 p-0">
                        <legend className="sr-only">Cor da etiqueta</legend>
                        <div className="grid grid-cols-4 gap-1.5">
                          {CORES_ETIQUETA.map((c) => (
                            <label
                              key={c}
                              className={cn(
                                "relative flex h-8 cursor-pointer items-center justify-center gap-1 rounded-campo border text-xs font-semibold transicao active:scale-[0.97] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-foco",
                                CLASSE_ETIQUETA[c],
                                editando.cor === c ? "ring-2 ring-texto" : "opacity-85 hover:opacity-100",
                              )}
                            >
                              <input
                                type="radio"
                                name={`${base}-ed-cor-${e.id}`}
                                value={c}
                                checked={editando.cor === c}
                                onChange={() => setEditando({ ...editando, cor: c })}
                                className="sr-only"
                              />
                              {editando.cor === c && <Check aria-hidden="true" focusable="false" size={12} />}
                              {ROTULO_COR[c]}
                            </label>
                          ))}
                        </div>
                      </fieldset>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button type="submit" variante="primaria" tamanho="compacto" disabled={ocupado}>
                          Salvar
                        </Button>
                        <Button
                          type="button"
                          variante="fantasma"
                          tamanho="compacto"
                          disabled={ocupado}
                          onClick={() => {
                            setEditando(null);
                            setErroEdicao(undefined);
                          }}
                        >
                          Cancelar
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                          <EtiquetaPilula etiqueta={e} />
                          {!e.ativa && <Badge>Desativada</Badge>}
                        </div>
                        <span className="text-xs text-texto-fraco tabular-nums">
                          {e.em_uso === 0 ? "sem uso" : `em ${e.em_uso} ${e.em_uso === 1 ? "card" : "cards"}`}
                        </span>
                        {e.pode_gerir && (
                          <div className="flex items-center gap-1">
                            <Button
                              tamanho="compacto"
                              variante="fantasma"
                              disabled={ocupado}
                              aria-label={`Editar etiqueta: ${e.nome}`}
                              title="Renomear ou trocar cor"
                              className="h-7 px-2 text-xs text-texto-fraco hover:text-texto"
                              onClick={() => {
                                setExcluindoId(null);
                                setErroEdicao(undefined);
                                setEditando({ id: e.id, nome: e.nome, cor: e.cor });
                              }}
                            >
                              <Pencil aria-hidden="true" focusable="false" size={13} />
                              Editar
                            </Button>
                            <Button
                              tamanho="compacto"
                              variante="fantasma"
                              disabled={ocupado}
                              aria-label={`${e.ativa ? "Desativar" : "Reativar"} etiqueta: ${e.nome}`}
                              className="h-7 px-2 text-xs text-texto-fraco hover:text-texto"
                              onClick={() => void alternar(e)}
                            >
                              {e.ativa ? (
                                <EyeOff aria-hidden="true" focusable="false" size={13} />
                              ) : (
                                <RotateCcw aria-hidden="true" focusable="false" size={13} />
                              )}
                              {e.ativa ? "Desativar" : "Reativar"}
                            </Button>
                            <Button
                              tamanho="compacto"
                              variante="fantasma"
                              disabled={ocupado}
                              aria-expanded={confirmandoExclusao}
                              aria-label={`Excluir etiqueta: ${e.nome}`}
                              title="Excluir etiqueta"
                              className="h-7 w-7 px-0 text-texto-fraco hover:border-perigo/40 hover:bg-perigo-suave hover:text-perigo"
                              onClick={() => {
                                setEditando(null);
                                setExcluindoId((atual) => (atual === e.id ? null : e.id));
                              }}
                            >
                              <Trash2 aria-hidden="true" focusable="false" size={13} />
                            </Button>
                          </div>
                        )}
                      </div>
                      {confirmandoExclusao && (
                        <div
                          role="group"
                          aria-label={`Confirmar exclusão da etiqueta ${e.nome}`}
                          className="surge-popover origin-top mt-2 rounded-campo border border-perigo bg-perigo-suave p-2.5 text-sm text-perigo"
                        >
                          <p className="m-0 mb-2">
                            {e.em_uso === 0
                              ? `Excluir a etiqueta "${e.nome}"? Ela não está aplicada em nenhum card. Não dá para desfazer.`
                              : `Excluir a etiqueta "${e.nome}"? Ela será removida de ${e.em_uso} ${e.em_uso === 1 ? "card" : "cards"}. Não dá para desfazer.`}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              variante="perigo"
                              tamanho="compacto"
                              disabled={ocupado}
                              onClick={() => void excluir(e)}
                            >
                              Confirmar exclusão
                            </Button>
                            <Button
                              variante="fantasma"
                              tamanho="compacto"
                              disabled={ocupado}
                              onClick={() => setExcluindoId(null)}
                            >
                              Cancelar
                            </Button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </li>
              );
            })}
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

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-painel border border-borda bg-trilho/60 px-3.5 py-2.5">
        <div className="min-w-0 flex-1">
          {lista !== null && (
            <p className="m-0 flex items-center gap-1.5 text-xs font-semibold text-texto tabular-nums">
              <Tags aria-hidden="true" focusable="false" size={14} className="shrink-0 text-texto-fraco" />
              {totalAtivas} {totalAtivas === 1 ? "etiqueta ativa" : "etiquetas ativas"}
              {totalDesativadas > 0 && (
                <span className="font-normal text-texto-fraco">
                  · {totalDesativadas} {totalDesativadas === 1 ? "desativada" : "desativadas"}
                </span>
              )}
            </p>
          )}
          <p className="m-0 mt-0.5 text-xs text-texto-fraco">
            Desativar pausa novas marcações mantendo o histórico; excluir remove a etiqueta de todos os cards.
          </p>
        </div>
        <Button
          type="button"
          variante="primaria"
          tamanho="compacto"
          aria-expanded={criando}
          aria-controls={`${base}-form`}
          className="shrink-0"
          onClick={() => {
            setEditando(null);
            setExcluindoId(null);
            setCriando(true);
            requestAnimationFrame(() => document.getElementById(`${base}-nome`)?.focus());
          }}
          hidden={criando}
        >
          <Plus aria-hidden="true" focusable="false" size={16} />
          Nova etiqueta
        </Button>
      </div>

      <form
        id={`${base}-form`}
        onSubmit={(e) => void criar(e)}
        noValidate
        hidden={!criando}
        className="surge-popover origin-top mb-5 rounded-painel border border-borda-campo bg-superficie p-4 shadow-cartao"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-borda pb-2.5">
          <h3 className="etiqueta m-0 text-texto-fraco">Nova etiqueta</h3>
          <div className="flex items-center gap-2">
            <span className="text-xs text-texto-fraco">Prévia:</span>
            <EtiquetaPilula etiqueta={previa} />
            <span className="text-[0.6875rem] text-texto-fraco">
              {escopo === "area" ? area.nome : "Gabinete"}
            </span>
          </div>
        </div>

        <div className={cn(vibrarErro && "erro-vibra")}>
          <Campo
            id={`${base}-nome`}
            rotulo="Nome"
            dica={`${DICA_NOME} (${nome.trim().length}/${MAX_NOME_ETIQUETA})`}
            {...(erroNome !== undefined ? { erro: erroNome } : {})}
          >
            <Input
              id={`${base}-nome`}
              value={nome}
              maxLength={MAX_NOME_ETIQUETA}
              placeholder="Ex.: Ofício, Urgente ALERJ, Imprensa"
              aria-invalid={erroNome !== undefined}
              aria-describedby={descritoPor(`${base}-nome`, erroNome, DICA_NOME)}
              onChange={(e) => {
                setNome(e.target.value);
                if (erroNome) setErroNome(undefined);
              }}
            />
          </Campo>
        </div>

        <fieldset className="m-0 mb-4 border-0 p-0">
          <legend className="mb-1.5 p-0 text-sm font-semibold">Cor</legend>
          <div className="grid grid-cols-4 gap-2">
            {CORES_ETIQUETA.map((c) => (
              <label
                key={c}
                className={cn(
                  "relative flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-campo border text-xs font-semibold transicao active:scale-[0.97] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-foco",
                  CLASSE_ETIQUETA[c],
                  cor === c ? "ring-2 ring-texto" : "opacity-85 hover:opacity-100",
                )}
              >
                <input
                  type="radio"
                  name={`${base}-cor`}
                  value={c}
                  checked={cor === c}
                  onChange={() => setCor(c)}
                  className="sr-only"
                />
                {cor === c && <Check aria-hidden="true" focusable="false" size={12} />}
                {ROTULO_COR[c]}
              </label>
            ))}
          </div>
        </fieldset>

        {escolheEscopo && (
          <Campo id={`${base}-escopo`} rotulo="Vale para">
            <Select
              id={`${base}-escopo`}
              value={escopo}
              className="sm:w-72"
              onChange={(e) => setEscopo(e.target.value === "gabinete" ? "gabinete" : "area")}
            >
              <option value="area">Só a área {area.nome}</option>
              <option value="gabinete">O gabinete inteiro</option>
            </Select>
          </Campo>
        )}
        {!escolheEscopo && (
          <p className="mt-0 mb-3 text-sm text-texto-fraco">
            {escopo === "area" ? `Vale só para a área ${area.nome}.` : "Vale para o gabinete inteiro."}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 border-t border-borda pt-3">
          <Button type="submit" variante="primaria" tamanho="compacto" disabled={ocupado}>
            <Plus aria-hidden="true" focusable="false" size={16} />
            Criar etiqueta
          </Button>
          <Button
            type="button"
            variante="fantasma"
            tamanho="compacto"
            disabled={ocupado}
            onClick={() => {
              setCriando(false);
              setErroNome(undefined);
              setVibrarErro(false);
            }}
          >
            Cancelar
          </Button>
        </div>
      </form>

      {lista === null && !falha ? (
        <Carregando>
          <EsqueletoTexto linhas={4} />
        </Carregando>
      ) : (
        <>
          {secao("Do gabinete", doGabinete)}
          {secao(`Da área ${area.nome}`, daArea)}
        </>
      )}
    </Dialog>
  );
}
