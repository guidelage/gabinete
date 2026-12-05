import { ChevronDown, ChevronUp, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useId, useState, type KeyboardEvent } from "react";

import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { cn } from "../lib/cn";
import type { Checklist, ClienteMesa, ItemChecklist } from "./api";
import { mensagemDeErro } from "./regras";

export const MAX_CHECKLISTS = 10;
export const MAX_ITENS = 50;
export const MAX_TEXTO = 200;
export const MAX_TITULO = 80;

interface ChecklistCardProps {
  cliente: ClienteMesa;
  cardId: string;
  /** Os checklists que vieram com o card; depois disso, cada ação devolve o checklist já gravado. */
  iniciais: Checklist[];
  /** Quem escreve na área cria, renomeia, reordena, marca e remove (também em card encerrado, como links e anexos). */
  podeEditar: boolean;
  /** Chamado depois de cada gravação, para os contadores do quadro e da tabela se atualizarem. */
  aoMudar: () => void;
}

const BOTAO_ICONE =
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-transparent text-texto-fraco transicao hover:border-borda-campo hover:text-texto disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-transparent";

const contar = (c: Checklist) => c.itens.filter((i) => i.feito).length;

/**
 * Checklists nomeados do card (migration 0021): até 10 por card e 50 itens por checklist, cada um com seu progresso
 * (`<progress>` nativo, estilizado só por classe). Marcar, incluir e remover gravam na hora e NÃO trocam a versão do
 * card: duas pessoas no mesmo checklist não se batem, e o que a pessoa digitou no formulário do card fica como está.
 * O título e o texto dos itens nunca vão para log nem para a auditoria (só ids).
 */
export function ChecklistCard({ cliente, cardId, iniciais, podeEditar, aoMudar }: ChecklistCardProps) {
  const base = useId();
  const [lista, setLista] = useState<Checklist[]>(iniciais);
  const [novoTitulo, setNovoTitulo] = useState("");
  const [novosItens, setNovosItens] = useState<Record<string, string>>({});
  const [renomeando, setRenomeando] = useState<{ id: string; titulo: string } | null>(null);
  const [removendo, setRemovendo] = useState<string | null>(null);
  const [ocultarFeitos, setOcultarFeitos] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  // O card recarregou por outro motivo (mover, salvar): a lista de cima é a verdade mais nova.
  useEffect(() => setLista(iniciais), [iniciais]);

  const totalItens = lista.reduce((n, c) => n + c.itens.length, 0);
  const totalFeitos = lista.reduce((n, c) => n + contar(c), 0);

  /**
   * Roda uma gravação: ocupado durante, erro com a mensagem fixa, e o card de trás avisado quando deu certo. Devolve um
   * envelope (`{ dados }`) e não o dado solto: o DELETE tem `dados` nulo e continua sendo sucesso.
   */
  async function gravar<T>(
    acao: () => Promise<{ ok: true; dados: T } | { ok: false; status: number; codigo: string }>,
  ): Promise<{ dados: T } | null> {
    if (ocupado) return null;
    setOcupado(true);
    setErro(null);
    const r = await acao();
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return null;
    }
    aoMudar();
    return { dados: r.dados };
  }

  const trocar = (novo: Checklist) => setLista((atual) => atual.map((c) => (c.id === novo.id ? novo : c)));

  async function criar() {
    const titulo = novoTitulo.trim();
    if (!titulo || /\p{Cc}/u.test(titulo)) {
      setErro("Dê um nome ao checklist.");
      return;
    }
    if (lista.length >= MAX_CHECKLISTS) {
      setErro(mensagemDeErro({ status: 422, codigo: "limite_de_checklists" }));
      return;
    }
    const criado = await gravar(() => cliente.criarChecklist(cardId, titulo));
    if (criado) {
      setLista((atual) => [...atual, criado.dados]);
      setNovoTitulo("");
    }
  }

  async function renomear() {
    if (!renomeando) return;
    const titulo = renomeando.titulo.trim();
    if (!titulo || /\p{Cc}/u.test(titulo)) {
      setErro("Dê um nome ao checklist.");
      return;
    }
    const novo = await gravar(() => cliente.renomearChecklist(renomeando.id, titulo));
    if (novo) {
      trocar(novo.dados);
      setRenomeando(null);
    }
  }

  async function remover(c: Checklist) {
    const feito = await gravar(() => cliente.removerChecklist(c.id));
    if (feito) {
      setLista((atual) => atual.filter((x) => x.id !== c.id));
      setRemovendo(null);
    }
  }

  async function mover(indice: number, delta: -1 | 1) {
    const ids = lista.map((c) => c.id);
    const alvo = indice + delta;
    if (alvo < 0 || alvo >= ids.length) return;
    [ids[indice], ids[alvo]] = [ids[alvo] as string, ids[indice] as string];
    const nova = await gravar(() => cliente.reordenarChecklists(cardId, ids));
    if (nova) setLista(nova.dados);
  }

  async function incluirItem(c: Checklist) {
    const texto = (novosItens[c.id] ?? "").trim();
    if (!texto || /\p{Cc}/u.test(texto)) {
      setErro("Escreva o item antes de adicionar.");
      return;
    }
    if (c.itens.length >= MAX_ITENS) {
      setErro(mensagemDeErro({ status: 422, codigo: "limite_de_itens" }));
      return;
    }
    const novo = await gravar(() => cliente.incluirItem(c.id, texto));
    if (novo) {
      trocar(novo.dados);
      setNovosItens((atual) => ({ ...atual, [c.id]: "" }));
    }
  }

  async function marcar(item: ItemChecklist) {
    const novo = await gravar(() => cliente.mudarItem(item.id, { feito: !item.feito }));
    if (novo) trocar(novo.dados);
  }

  async function removerItem(c: Checklist, item: ItemChecklist) {
    const feito = await gravar(() => cliente.removerItem(item.id));
    if (feito) trocar({ ...c, itens: c.itens.filter((i) => i.id !== item.id) });
  }

  // Os campos ficam DENTRO do formulário do card: Enter grava o campo e não envia o formulário.
  const aoTeclar = (acao: () => void) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      acao();
    }
  };

  return (
    <section aria-labelledby={`${base}-t`}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 id={`${base}-t`} className="etiqueta m-0 flex items-center gap-2 text-texto-fraco">
          Checklists
          {totalItens > 0 && (
            <span className="tabular-nums">
              {totalFeitos} de {totalItens}
            </span>
          )}
        </h3>
        {totalFeitos > 0 && (
          <Button
            variante="fantasma"
            tamanho="compacto"
            aria-pressed={ocultarFeitos}
            onClick={() => setOcultarFeitos((v) => !v)}
          >
            {ocultarFeitos ? "Mostrar itens marcados" : "Ocultar itens marcados"}
          </Button>
        )}
      </div>

      {lista.length === 0 && <p className="m-0 mb-2 text-sm text-texto-fraco">Nenhum checklist.</p>}

      {lista.map((c, indice) => {
        const feitos = contar(c);
        const percentual = c.itens.length ? Math.round((feitos / c.itens.length) * 100) : 0;
        const completo = c.itens.length > 0 && feitos === c.itens.length;
        const idT = `${base}-c${c.id}`;
        const editandoNome = renomeando?.id === c.id;
        return (
          <section
            key={c.id}
            aria-labelledby={`${idT}-t`}
            className="mb-3 rounded-campo border border-borda p-3 last:mb-2"
          >
            <div className="mb-2 flex items-center gap-2">
              {editandoNome ? (
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <label htmlFor={`${idT}-nome`} className="sr-only">
                    Nome do checklist
                  </label>
                  <Input
                    id={`${idT}-nome`}
                    value={renomeando.titulo}
                    maxLength={MAX_TITULO}
                    onChange={(e) => setRenomeando({ id: c.id, titulo: e.target.value })}
                    onKeyDown={aoTeclar(() => void renomear())}
                  />
                  <Button tamanho="compacto" variante="primaria" disabled={ocupado} onClick={() => void renomear()}>
                    Salvar nome
                  </Button>
                  <Button tamanho="compacto" variante="fantasma" onClick={() => setRenomeando(null)}>
                    Cancelar
                  </Button>
                </div>
              ) : (
                <>
                  <h4 id={`${idT}-t`} className="m-0 min-w-0 flex-1 truncate text-sm font-semibold">
                    {c.titulo}
                  </h4>
                  {podeEditar && (
                    <>
                      <button
                        type="button"
                        aria-label={`Subir checklist: ${c.titulo}`}
                        title="Subir"
                        disabled={ocupado || indice === 0}
                        onClick={() => void mover(indice, -1)}
                        className={BOTAO_ICONE}
                      >
                        <ChevronUp aria-hidden="true" focusable="false" size={14} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Descer checklist: ${c.titulo}`}
                        title="Descer"
                        disabled={ocupado || indice === lista.length - 1}
                        onClick={() => void mover(indice, 1)}
                        className={BOTAO_ICONE}
                      >
                        <ChevronDown aria-hidden="true" focusable="false" size={14} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Renomear checklist: ${c.titulo}`}
                        title="Renomear"
                        disabled={ocupado}
                        onClick={() => {
                          setRemovendo(null);
                          setRenomeando({ id: c.id, titulo: c.titulo });
                        }}
                        className={BOTAO_ICONE}
                      >
                        <Pencil aria-hidden="true" focusable="false" size={14} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remover checklist: ${c.titulo}`}
                        title="Remover checklist"
                        aria-expanded={removendo === c.id}
                        disabled={ocupado}
                        onClick={() => {
                          setRenomeando(null);
                          setRemovendo((atual) => (atual === c.id ? null : c.id));
                        }}
                        className={cn(BOTAO_ICONE, "hover:text-perigo")}
                      >
                        <Trash2 aria-hidden="true" focusable="false" size={14} />
                      </button>
                    </>
                  )}
                </>
              )}
            </div>

            {removendo === c.id && (
              <div role="group" aria-label="Confirmar remoção do checklist" className="mb-2 rounded-campo border border-perigo bg-perigo-suave p-2 text-sm text-perigo">
                <p className="m-0 mb-2">
                  {c.itens.length === 0
                    ? "Remover este checklist?"
                    : `Remover este checklist e ${c.itens.length === 1 ? "o item dele" : `os ${c.itens.length} itens dele`}? Não dá para desfazer.`}
                </p>
                <div className="flex gap-2">
                  <Button variante="perigo" tamanho="compacto" disabled={ocupado} onClick={() => void remover(c)}>
                    Remover checklist
                  </Button>
                  <Button variante="fantasma" tamanho="compacto" onClick={() => setRemovendo(null)}>
                    Cancelar
                  </Button>
                </div>
              </div>
            )}

            {c.itens.length > 0 && (
              // <progress> nativo: o leitor de tela já anuncia o valor; a barra é estilizada só pelo CSS (utilitário progresso).
              <div className="mb-2 flex items-center gap-3">
                <span
                  className={cn("w-10 text-xs font-semibold tabular-nums", completo ? "text-sucesso" : "text-texto-fraco")}
                >
                  {percentual}%
                </span>
                <progress
                  className={cn("progresso flex-1", completo && "completo")}
                  value={feitos}
                  max={c.itens.length}
                  aria-label={`${c.titulo}: ${feitos} de ${c.itens.length} itens feitos`}
                />
              </div>
            )}
            {c.itens.length === 0 && <p className="m-0 mb-2 text-sm text-texto-fraco">Nenhum item.</p>}
            {ocultarFeitos && completo && <p className="m-0 mb-2 text-sm text-texto-fraco">Todos os itens estão marcados.</p>}

            <ul className="m-0 mb-2 list-none p-0">
              {c.itens.map((item) => {
                if (ocultarFeitos && item.feito) return null;
                const id = `${idT}-i${item.id}`;
                return (
                  <li key={item.id} className="flex items-start gap-2 border-b border-borda py-1.5 last:border-b-0">
                    <input
                      id={id}
                      type="checkbox"
                      checked={item.feito}
                      disabled={!podeEditar || ocupado}
                      onChange={() => void marcar(item)}
                      className="caixa-marca mt-1 shrink-0 cursor-pointer"
                    />
                    <label htmlFor={id} className={cn("flex-1 text-sm", item.feito && "line-through opacity-60")}>
                      {item.texto}
                    </label>
                    {podeEditar && (
                      <button
                        type="button"
                        aria-label={`Remover item: ${item.texto}`}
                        title="Remover item"
                        disabled={ocupado}
                        onClick={() => void removerItem(c, item)}
                        className={cn(BOTAO_ICONE, "hover:text-perigo")}
                      >
                        <X aria-hidden="true" focusable="false" size={14} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>

            {podeEditar && (
              <div className="flex flex-wrap items-start gap-2">
                <div className="min-w-[11rem] flex-1">
                  <label htmlFor={`${idT}-novo`} className="sr-only">
                    Novo item em {c.titulo}
                  </label>
                  <Input
                    id={`${idT}-novo`}
                    value={novosItens[c.id] ?? ""}
                    maxLength={MAX_TEXTO}
                    placeholder="Novo item"
                    onChange={(e) => setNovosItens((atual) => ({ ...atual, [c.id]: e.target.value }))}
                    onKeyDown={aoTeclar(() => void incluirItem(c))}
                  />
                </div>
                <Button tamanho="normal" onClick={() => void incluirItem(c)} disabled={ocupado}>
                  <Plus aria-hidden="true" focusable="false" size={16} />
                  Adicionar item
                </Button>
              </div>
            )}
          </section>
        );
      })}

      {podeEditar && (
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-[11rem] flex-1">
            <label htmlFor={`${base}-novo-checklist`} className="sr-only">
              Nome do novo checklist
            </label>
            <Input
              id={`${base}-novo-checklist`}
              value={novoTitulo}
              maxLength={MAX_TITULO}
              placeholder="Novo checklist (ex.: Documentos)"
              onChange={(e) => setNovoTitulo(e.target.value)}
              onKeyDown={aoTeclar(() => void criar())}
            />
          </div>
          <Button tamanho="normal" onClick={() => void criar()} disabled={ocupado || lista.length >= MAX_CHECKLISTS}>
            <Plus aria-hidden="true" focusable="false" size={16} />
            Adicionar checklist
          </Button>
        </div>
      )}
      {erro && (
        <p className="mt-1 mb-0 text-sm text-perigo" role="alert">
          {erro}
        </p>
      )}
    </section>
  );
}
