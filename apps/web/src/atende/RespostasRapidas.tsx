import { Pencil, Plus, Slash, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo, Textarea } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Interruptor } from "../components/ui/interruptor";
import { Input } from "../components/ui/input";
import { Tooltip } from "../components/ui/Tooltip";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import { pedir, type Buscar } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";

// Respostas rápidas do Disk30 (PR #66): digitar `/` no campo de resposta abre a lista; escolher insere o texto e a pessoa
// revisa e envia (nada sai sozinho). Conteúdo do gabinete, nunca dado de cidadão.
export interface RespostaRapida {
  id: string;
  atalho: string;
  titulo: string;
  conteudo: string;
  ativo: boolean;
}
export interface ListaDeRespostas {
  itens: RespostaRapida[];
  pode_gerir: boolean;
}
const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ehResposta = (v: unknown): v is RespostaRapida => ehObjeto(v) && typeof v.id === "string" && typeof v.atalho === "string" && typeof v.conteudo === "string";
const ehLista = (v: unknown): v is ListaDeRespostas => ehObjeto(v) && Array.isArray(v.itens) && v.itens.every(ehResposta) && typeof v.pode_gerir === "boolean";
const ehNulo = (v: unknown): v is null => v === null;

export function criarClienteRespostas(buscar: Buscar = fetch) {
  const base = "/atendimento/respostas-rapidas";
  return {
    listar: () => pedir(buscar, base, ehLista),
    criar: (corpo: { atalho: string; titulo: string; conteudo: string }) => pedir(buscar, base, ehResposta, { metodo: "POST", corpo }),
    editar: (id: string, corpo: Partial<{ atalho: string; titulo: string; conteudo: string; ativo: boolean }>) =>
      pedir(buscar, `${base}/${encodeURIComponent(id)}`, ehResposta, { metodo: "PATCH", corpo }),
    apagar: (id: string) => pedir(buscar, `${base}/${encodeURIComponent(id)}`, ehNulo, { metodo: "DELETE" }),
  };
}
export type ClienteRespostas = ReturnType<typeof criarClienteRespostas>;

/** O texto digitado é só uma barra e o começo de um atalho? ("/", "/ol"). Devolve o trecho depois da barra, ou null. */
export function consultaDeAtalho(texto: string): string | null {
  const m = /^\/([a-z0-9_-]{0,32})$/i.exec(texto);
  return m ? (m[1] ?? "").toLowerCase() : null;
}
export function filtrarRespostas(itens: readonly RespostaRapida[], consulta: string): RespostaRapida[] {
  const q = consulta.toLowerCase();
  return itens.filter((r) => r.ativo && (r.atalho.includes(q) || r.titulo.toLowerCase().includes(q))).slice(0, 8);
}

/** Carrega a lista uma vez, quando a barra aparece pela primeira vez; falha é silenciosa (o campo segue funcionando). */
export function useRespostasRapidas(cliente: ClienteRespostas, ativo: boolean) {
  const [lista, setLista] = useState<ListaDeRespostas | null>(null);
  const recarregar = useCallback(async () => {
    const r = await cliente.listar();
    if (r.ok) setLista(r.dados);
  }, [cliente]);
  useEffect(() => {
    if (ativo && lista === null) void recarregar();
  }, [ativo, lista, recarregar]);
  return { lista, recarregar };
}

export function PopoverDeRespostas({
  itens,
  indice,
  aoEscolher,
  aoGerir,
  podeGerir,
}: {
  itens: RespostaRapida[];
  indice: number;
  aoEscolher: (r: RespostaRapida) => void;
  aoGerir: (() => void) | null;
  podeGerir: boolean;
}) {
  return (
    <div className="mb-2 rounded-campo border border-borda-cartao bg-cartao p-1 shadow-cartao-alta" data-respostas-rapidas>
      <p className="etiqueta m-0 px-2 py-1 text-texto-fraco">Respostas rápidas</p>
      {itens.length === 0 ? (
        <p className="m-0 px-2 py-1.5 text-sm text-texto-fraco">Nenhuma resposta com esse atalho.</p>
      ) : (
        <ul role="listbox" aria-label="Respostas rápidas" className="m-0 grid list-none gap-0.5 p-0">
          {itens.map((r, i) => (
            <li key={r.id} role="option" aria-selected={i === indice}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => aoEscolher(r)}
                className={cn(
                  "flex w-full cursor-pointer items-baseline gap-2 rounded-campo px-2 py-1.5 text-left text-sm transicao",
                  i === indice ? "bg-trilho" : "bg-transparent",
                )}
              >
                <span className="shrink-0 font-semibold tabular-nums">/{r.atalho}</span>
                <span className="min-w-0 truncate text-texto-fraco">{r.titulo}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {podeGerir && aoGerir !== null && (
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={aoGerir} className="mt-1 flex w-full cursor-pointer items-center gap-1.5 rounded-campo border-t border-borda-cartao px-2 py-1.5 text-left text-xs text-texto-fraco hover:text-texto">
          <Pencil aria-hidden="true" focusable="false" size={12} />
          Gerenciar respostas rápidas
        </button>
      )}
    </div>
  );
}

const ATALHO = /^[a-z0-9_-]{2,32}$/;

/** Gerenciar: criar, editar, pausar e apagar. Só chega quem pode gerir (o servidor confere de novo). */
export function GerirRespostasDialogo({ aberto, aoFechar, cliente, lista, aoMudar }: { aberto: boolean; aoFechar: () => void; cliente: ClienteRespostas; lista: ListaDeRespostas | null; aoMudar: () => Promise<void> }) {
  const id = useId();
  const { avisar } = useAvisos();
  const [editando, setEditando] = useState<RespostaRapida | "nova" | null>(null);
  const [atalho, setAtalho] = useState("");
  const [titulo, setTitulo] = useState("");
  const [conteudo, setConteudo] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const atalhoOk = ATALHO.test(atalho.trim().toLowerCase());
  const pode = atalhoOk && titulo.trim() !== "" && conteudo.trim() !== "" && !ocupado;

  useEffect(() => {
    if (!aberto) setEditando(null);
  }, [aberto]);
  function abrir(r: RespostaRapida | "nova") {
    setEditando(r);
    setAtalho(r === "nova" ? "" : r.atalho);
    setTitulo(r === "nova" ? "" : r.titulo);
    setConteudo(r === "nova" ? "" : r.conteudo);
  }
  async function salvar(e: FormEvent) {
    e.preventDefault();
    if (!pode || editando === null) return;
    setOcupado(true);
    const corpo = { atalho: atalho.trim().toLowerCase(), titulo: titulo.trim(), conteudo: conteudo.trim() };
    const r = editando === "nova" ? await cliente.criar(corpo) : await cliente.editar(editando.id, corpo);
    setOcupado(false);
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setEditando(null);
    await aoMudar();
  }
  async function alternar(r: RespostaRapida) {
    const res = await cliente.editar(r.id, { ativo: !r.ativo });
    if (!res.ok) return avisar(mensagemDeErro(res), "erro");
    await aoMudar();
  }
  async function apagar(r: RespostaRapida) {
    const res = await cliente.apagar(r.id);
    if (!res.ok) return avisar(mensagemDeErro(res), "erro");
    await aoMudar();
  }

  return (
    <Dialog
      aberto={aberto}
      aoFechar={aoFechar}
      titulo="Respostas rápidas"
      sobretitulo="Disk30"
      rodape={
        editando === null ? (
          <>
            <Button variante="fantasma" onClick={aoFechar}>Fechar</Button>
            <Button variante="primaria" onClick={() => abrir("nova")}>
              <Plus aria-hidden="true" focusable="false" size={15} />
              Nova resposta
            </Button>
          </>
        ) : (
          <>
            <Button variante="fantasma" onClick={() => setEditando(null)}>Voltar</Button>
            <Button type="submit" form={`${id}-form`} variante="primaria" disabled={!pode}>
              Salvar resposta
            </Button>
          </>
        )
      }
    >
      {editando === null ? (
        <>
          <p className="m-0 mb-3 flex items-center gap-1.5 text-sm text-texto-fraco">
            <Slash aria-hidden="true" focusable="false" size={14} />
            No campo de resposta, digite <kbd className="rounded-campo border border-borda-campo px-1">/</kbd> e o atalho. Texto do gabinete, sem dados de cidadão.
          </p>
          {lista === null || lista.itens.length === 0 ? (
            <p className="m-0 text-sm text-texto-fraco">Nenhuma resposta cadastrada ainda.</p>
          ) : (
            <ul aria-label="Respostas cadastradas" className="m-0 grid list-none gap-2 p-0">
              {lista.itens.map((r) => (
                <li key={r.id} className="grid gap-1 rounded-campo border border-borda-cartao bg-superficie p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-sm">
                      <strong className="tabular-nums">/{r.atalho}</strong> · {r.titulo}
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <Interruptor checked={r.ativo} onChange={() => void alternar(r)}>
                        Ativa
                      </Interruptor>
                      <Tooltip content="Editar">
                        <button type="button" aria-label={`Editar /${r.atalho}`} onClick={() => abrir(r)} className="inline-flex size-7 cursor-pointer items-center justify-center rounded-campo text-texto-fraco hover:text-texto">
                          <Pencil aria-hidden="true" focusable="false" size={14} />
                        </button>
                      </Tooltip>
                      <Tooltip content="Apagar">
                        <button type="button" aria-label={`Apagar /${r.atalho}`} onClick={() => void apagar(r)} className="inline-flex size-7 cursor-pointer items-center justify-center rounded-campo text-texto-fraco hover:text-perigo">
                          <Trash2 aria-hidden="true" focusable="false" size={14} />
                        </button>
                      </Tooltip>
                    </span>
                  </div>
                  <p className="m-0 line-clamp-2 text-xs text-texto-fraco">{r.conteudo}</p>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <form id={`${id}-form`} onSubmit={(e) => void salvar(e)}>
          <Campo id={`${id}-atalho`} rotulo="Atalho" dica="2 a 32 caracteres: letras minúsculas, números, hífen ou sublinhado." erro={atalho !== "" && !atalhoOk ? "Use só letras minúsculas, números, - ou _." : undefined}>
            <Input id={`${id}-atalho`} value={atalho} maxLength={32} aria-invalid={atalho !== "" && !atalhoOk} onChange={(e) => setAtalho(e.target.value.toLowerCase())} />
          </Campo>
          <Campo id={`${id}-titulo`} rotulo="Título">
            <Input id={`${id}-titulo`} value={titulo} maxLength={80} onChange={(e) => setTitulo(e.target.value)} />
          </Campo>
          <Campo id={`${id}-texto`} rotulo="Texto da resposta" dica="Até 2000 caracteres. Não coloque dado de cidadão aqui.">
            <Textarea id={`${id}-texto`} rows={6} maxLength={2000} value={conteudo} onChange={(e) => setConteudo(e.target.value)} />
          </Campo>
        </form>
      )}
    </Dialog>
  );
}

export function useClienteRespostas(cliente?: ClienteRespostas): ClienteRespostas {
  return useMemo(() => cliente ?? criarClienteRespostas(), [cliente]);
}
export const AvisoRespostas = ({ texto }: { texto: string }) => <Alert variante="neutro">{texto}</Alert>;
