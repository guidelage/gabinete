import { FolderInput, FolderPlus, Landmark, MessageSquarePlus, Pencil, Pin, PinOff, Search, Trash2 } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { FalhaDeCarga } from "../components/ui/falha-carga";
import { Input } from "../components/ui/input";
import { Dica } from "../components/ui/Dica";
import { cn } from "../lib/cn";
import { CORES_PROJETO, type ConversaResumo, type CorProjeto, type Projeto } from "./api";
import { agruparConversas, PONTO_DO_PROJETO, ROTULO_COR } from "./conversas-util";

const ICONE = "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-transparent bg-transparent text-texto-fraco transicao active:scale-90 focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:bg-trilho [@media(any-hover:hover)]:hover:text-texto";

export type AcaoDeConversa =
  | { tipo: "renomear"; conversa: ConversaResumo }
  | { tipo: "mover"; conversa: ConversaResumo }
  | { tipo: "apagar"; conversa: ConversaResumo };
export type AcaoDeProjeto = { tipo: "criar" } | { tipo: "editar"; projeto: Projeto } | { tipo: "apagar"; projeto: Projeto };

interface Props {
  conversas: ConversaResumo[] | null;
  projetos: Projeto[];
  /** Carga que falhou: aviso com "Tentar novamente", nunca a lista vazia no lugar dela. */
  falhaConversas: string | null;
  falhaProjetos: string | null;
  aoTentarConversas: () => void;
  aoTentarProjetos: () => void;
  atualId: string | null;
  projetoFiltro: string | null;
  aoFiltrarProjeto: (id: string | null) => void;
  aoBuscar: (q: string) => void;
  aoNova: () => void;
  aoAbrir: (id: string) => void;
  aoFixar: (c: ConversaResumo) => void;
  aoConversa: (a: AcaoDeConversa) => void;
  aoProjeto: (a: AcaoDeProjeto) => void;
  aoAbrirFontes: () => void;
}

/** Coluna esquerda da Consulta30: nova conversa, busca, projetos e conversas por data. Tudo é privado de quem a vê. */
export function BarraLateral(p: Props) {
  const [busca, setBusca] = useState("");
  const { aoBuscar } = p;
  useEffect(() => {
    const t = window.setTimeout(() => aoBuscar(busca), 250);
    return () => window.clearTimeout(t);
  }, [busca, aoBuscar]);
  const grupos = agruparConversas(p.conversas ?? []);
  const projetoDe = (id: string | null) => p.projetos.find((x) => x.id === id);

  return (
    <nav aria-label="Conversas da Consulta30" className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-superficie">
      <div data-lateral-topo className="grid shrink-0 gap-3 p-4 pb-3">
      <Button variante="primaria" onClick={p.aoNova} className="w-full justify-center">
        <MessageSquarePlus aria-hidden="true" focusable="false" size={16} />
        Nova conversa
      </Button>
      <label className="relative block">
        <span className="sr-only">Buscar nas conversas</span>
        <Search aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-texto-fraco" />
        <Input type="search" value={busca} maxLength={100} placeholder="Buscar conversas" onChange={(e) => setBusca(e.target.value)} className="h-9 pl-9 text-sm" />
      </label>
      </div>

      <div data-lateral-meio className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pb-3">
      <section aria-label="Projetos" className="mb-3 grid gap-1">
        <div className="flex items-center justify-between">
          <h3 className="m-0 font-display text-xs font-semibold text-texto-fraco">Projetos</h3>
          <Dica content="Novo projeto">
            <button type="button" aria-label="Novo projeto" onClick={() => p.aoProjeto({ tipo: "criar" })} className={ICONE}>
              <FolderPlus aria-hidden="true" focusable="false" size={15} />
            </button>
          </Dica>
        </div>
        {p.falhaProjetos !== null && <FalhaDeCarga texto={p.falhaProjetos} aoTentar={p.aoTentarProjetos} />}
        {p.projetos.length === 0 ? (
          p.falhaProjetos !== null ? null : (
          <p className="m-0 text-xs text-texto-fraco">Agrupe conversas por assunto.</p>
          )
        ) : (
          <ul className="m-0 grid list-none gap-0.5 p-0">
            {p.projetos.map((pr) => (
              <li key={pr.id} className="group flex items-center gap-1">
                <button
                  type="button"
                  aria-pressed={p.projetoFiltro === pr.id}
                  onClick={() => p.aoFiltrarProjeto(p.projetoFiltro === pr.id ? null : pr.id)}
                  className={cn(
                    "flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-campo border border-transparent bg-transparent px-2 py-1.5 text-left text-sm text-texto transicao active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-foco",
                    "[@media(any-hover:hover)]:hover:bg-trilho/70",
                    p.projetoFiltro === pr.id && "border-borda-campo bg-selecao",
                  )}
                >
                  <span aria-hidden="true" className={cn("size-2.5 shrink-0 rounded-full", PONTO_DO_PROJETO[pr.cor_token])} />
                  <Dica content={pr.nome} className="min-w-0 flex-1">
                    <span className="block truncate">{pr.nome}</span>
                  </Dica>
                  <span className="shrink-0 text-xs tabular-nums text-texto-fraco">{pr.total_conversas ?? 0}</span>
                </button>
                <Dica content="Editar projeto">
                  <button type="button" aria-label={`Editar o projeto ${pr.nome}`} onClick={() => p.aoProjeto({ tipo: "editar", projeto: pr })} className={ICONE}>
                    <Pencil aria-hidden="true" focusable="false" size={14} />
                  </button>
                </Dica>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div>
        {p.falhaConversas !== null && (
          <div className="mb-3">
            <FalhaDeCarga texto={p.falhaConversas} aoTentar={p.aoTentarConversas} />
          </div>
        )}
        {p.conversas === null || (p.falhaConversas !== null && grupos.length === 0) ? null : grupos.length === 0 ? (
          <p className="m-0 text-sm text-texto-fraco">{busca.trim() !== "" ? "Nenhuma conversa encontrada." : "Nenhuma conversa ainda. As suas são só suas."}</p>
        ) : (
          grupos.map((g) => (
            <section key={g.faixa} aria-label={g.faixa} className="mb-3">
              <h3 className="m-0 mb-1 font-display text-xs font-semibold text-texto-fraco">{g.faixa}</h3>
              <ul className="m-0 grid list-none gap-0.5 p-0">
                {g.itens.map((c) => {
                  const proj = projetoDe(c.projeto_id);
                  return (
                    <li key={c.id} className="group relative flex min-w-0 items-center max-md:flex-col max-md:items-stretch [@media(hover:none)]:flex-col [@media(hover:none)]:items-stretch">
                      <button
                        type="button"
                        aria-current={p.atualId === c.id ? "page" : undefined}
                        onClick={() => p.aoAbrir(c.id)}
                        className={cn(
                          "flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-campo border border-transparent bg-transparent px-2 py-1.5 text-left text-sm text-texto transicao active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-foco",
                          "[@media(any-hover:hover)]:hover:bg-trilho/70",
                          p.atualId === c.id && "border-borda-campo bg-selecao font-semibold",
                        )}
                      >
                        {proj !== undefined && <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", PONTO_DO_PROJETO[proj.cor_token])} />}
                        <Dica content={c.titulo} className="min-w-0 flex-1">
                          <span className="block truncate">{c.titulo}</span>
                        </Dica>
                      </button>
                      <span className="absolute top-1/2 right-0.5 flex -translate-y-1/2 rounded-campo bg-superficie opacity-0 shadow-cartao transition-opacity focus-within:opacity-100 group-focus-within:opacity-100 [@media(any-hover:hover)]:group-hover:opacity-100 max-md:static max-md:translate-y-0 max-md:justify-end max-md:opacity-100 max-md:shadow-none [@media(hover:none)]:static [@media(hover:none)]:translate-y-0 [@media(hover:none)]:justify-end [@media(hover:none)]:opacity-100 [@media(hover:none)]:shadow-none">
                        <Acao rotulo={c.fixada ? "Desafixar" : "Fixar"} aoClicar={() => p.aoFixar(c)}>
                          {c.fixada ? <PinOff aria-hidden="true" focusable="false" size={14} /> : <Pin aria-hidden="true" focusable="false" size={14} />}
                        </Acao>
                        <Acao rotulo="Renomear" aoClicar={() => p.aoConversa({ tipo: "renomear", conversa: c })}>
                          <Pencil aria-hidden="true" focusable="false" size={14} />
                        </Acao>
                        <Acao rotulo="Mover para projeto" aoClicar={() => p.aoConversa({ tipo: "mover", conversa: c })}>
                          <FolderInput aria-hidden="true" focusable="false" size={14} />
                        </Acao>
                        <Acao rotulo="Apagar" perigo aoClicar={() => p.aoConversa({ tipo: "apagar", conversa: c })}>
                          <Trash2 aria-hidden="true" focusable="false" size={14} />
                        </Acao>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>
      </div>

      <div data-lateral-pe className="shrink-0 border-t border-borda p-3">
        <Button variante="fantasma" tamanho="compacto" onClick={p.aoAbrirFontes} className="w-full justify-start">
          <Landmark aria-hidden="true" focusable="false" size={15} />
          Fontes públicas
        </Button>
      </div>
    </nav>
  );
}

function Acao({ rotulo, aoClicar, perigo = false, children }: { rotulo: string; aoClicar: () => void; perigo?: boolean; children: ReactNode }) {
  return (
    <Dica content={rotulo}>
      <button
        type="button"
        aria-label={rotulo}
        onClick={aoClicar}
        className={cn(ICONE, "size-6", perigo && "[@media(any-hover:hover)]:hover:bg-perigo-suave [@media(any-hover:hover)]:hover:text-perigo")}
      >
        {children}
      </button>
    </Dica>
  );
}

// --- diálogos ------------------------------------------------------------------------------------------------------------
export function DialogoDeConversa({
  acao,
  projetos,
  aoFechar,
  aoRenomear,
  aoMover,
  aoApagar,
}: {
  acao: AcaoDeConversa | null;
  projetos: Projeto[];
  aoFechar: () => void;
  aoRenomear: (id: string, titulo: string) => Promise<void>;
  aoMover: (id: string, projetoId: string | null) => Promise<void>;
  aoApagar: (id: string) => Promise<void>;
}) {
  const id = useId();
  const [titulo, setTitulo] = useState("");
  const [projeto, setProjeto] = useState("");
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => {
    if (acao === null) return;
    setTitulo(acao.conversa.titulo);
    setProjeto(acao.conversa.projeto_id ?? "");
    setOcupado(false);
  }, [acao]);
  if (acao === null) return null;
  const nome = acao.tipo === "apagar" ? "Apagar conversa" : acao.tipo === "mover" ? "Mover para projeto" : "Renomear conversa";
  async function confirmar() {
    if (acao === null || ocupado) return;
    setOcupado(true);
    if (acao.tipo === "renomear") await aoRenomear(acao.conversa.id, titulo.trim());
    else if (acao.tipo === "mover") await aoMover(acao.conversa.id, projeto === "" ? null : projeto);
    else await aoApagar(acao.conversa.id);
    setOcupado(false);
  }
  return (
    <Dialog aberto aoFechar={aoFechar} titulo={nome}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void confirmar();
        }}
      >
        {acao.tipo === "renomear" && (
          <Campo id={`${id}-t`} rotulo="Título">
            <Input id={`${id}-t`} value={titulo} maxLength={120} autoFocus onChange={(e) => setTitulo(e.target.value)} />
          </Campo>
        )}
        {acao.tipo === "mover" && (
          <Campo id={`${id}-p`} rotulo="Projeto">
            <Seletor id={`${id}-p`} buscavel buscaPlaceholder="Buscar projeto…" value={projeto} aoMudar={(escolha) => setProjeto(escolha)}>
              <option value="">Sem projeto</option>
              {projetos.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.nome}
                </option>
              ))}
            </Seletor>
          </Campo>
        )}
        {acao.tipo === "apagar" && (
          <p className="mt-0 text-sm">
            Apagar “{acao.conversa.titulo}” com todas as mensagens e anexos? Isso não pode ser desfeito.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button type="submit" variante={acao.tipo === "apagar" ? "perigo" : "primaria"} disabled={ocupado || (acao.tipo === "renomear" && titulo.trim() === "")}>
            {acao.tipo === "apagar" ? "Apagar conversa" : acao.tipo === "mover" ? "Mover" : "Salvar título"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function DialogoDeProjeto({
  acao,
  aoFechar,
  aoSalvar,
  aoApagar,
}: {
  acao: AcaoDeProjeto | null;
  aoFechar: () => void;
  aoSalvar: (id: string | null, nome: string, cor: CorProjeto) => Promise<void>;
  aoApagar: (id: string) => Promise<void>;
}) {
  const id = useId();
  const [nome, setNome] = useState("");
  const [cor, setCor] = useState<CorProjeto>("primaria");
  const [confirmando, setConfirmando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => {
    if (acao === null) return;
    setNome(acao.tipo === "editar" ? acao.projeto.nome : "");
    setCor(acao.tipo === "editar" ? acao.projeto.cor_token : "primaria");
    setConfirmando(acao.tipo === "apagar");
    setOcupado(false);
  }, [acao]);
  if (acao === null) return null;
  async function salvar() {
    if (acao === null || ocupado || nome.trim() === "") return;
    setOcupado(true);
    await aoSalvar(acao.tipo === "editar" ? acao.projeto.id : null, nome.trim(), cor);
    setOcupado(false);
  }
  async function apagar() {
    if (acao === null || acao.tipo === "criar" || ocupado) return;
    setOcupado(true);
    await aoApagar(acao.projeto.id);
    setOcupado(false);
  }
  if (confirmando && acao.tipo !== "criar") {
    return (
      <Dialog aberto aoFechar={aoFechar} titulo="Apagar projeto">
        <p className="mt-0 text-sm">Apagar o projeto “{acao.projeto.nome}”? As conversas dele não são apagadas: voltam para a lista sem projeto.</p>
        <div className="flex justify-end gap-2">
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button variante="perigo" disabled={ocupado} onClick={() => void apagar()}>
            Apagar projeto
          </Button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog aberto aoFechar={aoFechar} titulo={acao.tipo === "criar" ? "Novo projeto" : "Editar projeto"}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void salvar();
        }}
      >
        <Campo id={`${id}-n`} rotulo="Nome do projeto">
          <Input id={`${id}-n`} value={nome} maxLength={80} autoFocus onChange={(e) => setNome(e.target.value)} />
        </Campo>
        <fieldset className="m-0 mb-4 min-w-0 border-0 p-0">
          <legend className="mb-1 p-0 text-sm font-semibold">Cor</legend>
          <div className="flex flex-wrap gap-2">
            {CORES_PROJETO.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={cor === c}
                onClick={() => setCor(c)}
                className={cn(
                  "inline-flex h-8 cursor-pointer items-center gap-2 rounded-pilula border px-3 text-sm transicao active:scale-95 focus-visible:outline-2 focus-visible:outline-foco",
                  cor === c ? "border-texto bg-selecao font-semibold" : "border-borda-campo bg-superficie",
                )}
              >
                <span aria-hidden="true" className={cn("size-2.5 rounded-full", PONTO_DO_PROJETO[c])} />
                {ROTULO_COR[c]}
              </button>
            ))}
          </div>
        </fieldset>
        <div className="flex justify-between gap-2">
          {acao.tipo === "editar" ? (
            <Button variante="fantasma" onClick={() => setConfirmando(true)}>
              <Trash2 aria-hidden="true" focusable="false" size={15} />
              Apagar projeto
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variante="fantasma" onClick={aoFechar}>
              Cancelar
            </Button>
            <Button type="submit" variante="primaria" disabled={ocupado || nome.trim() === ""}>
              {acao.tipo === "criar" ? "Criar projeto" : "Salvar projeto"}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
