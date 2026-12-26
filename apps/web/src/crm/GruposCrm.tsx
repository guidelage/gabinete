import { ArrowLeft, FolderPlus, Plus, Search, Trash2, Upload, UserMinus, UserPlus } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";

import { Alert } from "../components/ui/alert";
import { AvisoCifra } from "../components/ui/aviso-cifra";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Textarea } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { Dica } from "../components/ui/Dica";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import { dataBreve } from "../mesa/regras";
import {
  mensagemErroCrm,
  ORIGENS_GRUPO,
  ROTULO_ORIGEM_GRUPO,
  type ClienteCrm,
  type GrupoCrm,
  type OrigemGrupo,
  type PessoaCrm,
  type ResultadoImportacao,
} from "./api";

const numero = (n: number) => n.toLocaleString("pt-BR");
const ORIGEM_PADRAO: OrigemGrupo = "audiencia_publica";

/** Diálogo de "Novo grupo": nome, origem, data do evento e descrição. */
export function DialogoNovoGrupo({ aberto, aoFechar, aoCriar }: { aberto: boolean; aoFechar: () => void; aoCriar: (g: { nome: string; origem_tipo: OrigemGrupo; data_evento: string | null; descricao: string | null }) => Promise<boolean> }) {
  const id = useId();
  const [nome, setNome] = useState("");
  const [origem, setOrigem] = useState<OrigemGrupo>(ORIGEM_PADRAO);
  const [data, setData] = useState("");
  const [descricao, setDescricao] = useState("");
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => {
    if (!aberto) return;
    setNome("");
    setOrigem(ORIGEM_PADRAO);
    setData("");
    setDescricao("");
    setOcupado(false);
  }, [aberto]);
  if (!aberto) return null;
  return (
    <Dialog aberto aoFechar={aoFechar} titulo="Novo grupo">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ocupado || nome.trim().length < 2) return;
          setOcupado(true);
          void aoCriar({ nome: nome.trim(), origem_tipo: origem, data_evento: data === "" ? null : data, descricao: descricao.trim() === "" ? null : descricao.trim() }).then((feito) => {
            if (!feito) setOcupado(false);
          });
        }}
      >
        <Campo id={`${id}-nome`} rotulo="Nome do grupo" dica="Ex.: AP - Hospitais">
          <Input id={`${id}-nome`} value={nome} maxLength={80} autoFocus onChange={(e) => setNome(e.target.value)} />
        </Campo>
        <Campo id={`${id}-origem`} rotulo="Tipo de origem">
          <Seletor id={`${id}-origem`} value={origem} aoMudar={(escolha) => setOrigem(escolha as OrigemGrupo)}>
            {ORIGENS_GRUPO.map((o) => (
              <option key={o} value={o}>
                {ROTULO_ORIGEM_GRUPO[o]}
              </option>
            ))}
          </Seletor>
        </Campo>
        <Campo id={`${id}-data`} rotulo="Data do evento (opcional)">
          <Input id={`${id}-data`} type="date" value={data} onChange={(e) => setData(e.target.value)} />
        </Campo>
        <Campo id={`${id}-desc`} rotulo="Descrição (opcional)">
          <Textarea id={`${id}-desc`} value={descricao} rows={3} maxLength={500} onChange={(e) => setDescricao(e.target.value)} />
        </Campo>
        <div className="flex justify-end gap-2">
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button type="submit" variante="primaria" disabled={ocupado || nome.trim().length < 2}>
            Criar grupo
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Visão "Grupos e Listas": as pastas de captação e, dentro de cada uma, os contatos (mesmas regras de acesso do CRM30). */
export function GruposCrm({ cliente, aoAbrirPessoa }: { cliente: ClienteCrm; aoAbrirPessoa: (id: string) => void }) {
  const { avisar } = useAvisos();
  const [grupos, setGrupos] = useState<GrupoCrm[] | null>(null);
  const [podeEscrever, setPodeEscrever] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [criando, setCriando] = useState(false);
  const [aberto, setAberto] = useState<GrupoCrm | null>(null);

  const carregar = useCallback(async () => {
    const r = await cliente.grupos();
    if (!r.ok) {
      setErro(mensagemErroCrm(r.codigo, r.status));
      setGrupos([]);
      return;
    }
    setErro(null);
    setGrupos(r.dados.itens);
    setPodeEscrever(r.dados.pode_escrever);
    setAberto((atual) => (atual === null ? null : (r.dados.itens.find((g) => g.id === atual.id) ?? null)));
  }, [cliente]);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function criar(g: { nome: string; origem_tipo: OrigemGrupo; data_evento: string | null; descricao: string | null }): Promise<boolean> {
    const r = await cliente.criarGrupo(g);
    if (!r.ok) {
      avisar(mensagemErroCrm(r.codigo, r.status), "erro");
      return false;
    }
    setCriando(false);
    avisar("Grupo criado");
    void carregar();
    return true;
  }

  if (aberto !== null) {
    return (
      <GrupoAberto
        cliente={cliente}
        grupo={aberto}
        podeEscrever={podeEscrever}
        aoVoltar={() => {
          setAberto(null);
          void carregar();
        }}
        aoAbrirPessoa={aoAbrirPessoa}
        aoMudou={() => void carregar()}
      />
    );
  }

  return (
    <section aria-label="Grupos e listas" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 max-w-prose text-sm text-texto-fraco">
          Pastas de captação: reúna quem você conheceu numa audiência pública, evento ou campanha. Quem vê cada contato segue as regras do CRM30.
        </p>
        {podeEscrever && (
          <Button variante="primaria" onClick={() => setCriando(true)}>
            <FolderPlus aria-hidden="true" focusable="false" size={16} />
            Novo grupo
          </Button>
        )}
      </div>
      {erro !== null && <Alert variante="perigo">{erro}</Alert>}
      {grupos === null ? (
        <Carregando>
          <Esqueleto className="h-24 w-full" />
        </Carregando>
      ) : grupos.length === 0 && erro === null ? (
        <div className="rounded-painel border border-borda-cartao bg-cartao p-5 shadow-cartao">
          <p className="m-0 text-sm font-semibold text-texto">Nenhum grupo ainda</p>
          <p className="m-0 mt-0.5 text-xs text-texto-fraco">Crie o primeiro, por exemplo “AP - Hospitais”, e adicione os contatos captados.</p>
        </div>
      ) : (
        <ul aria-label="Grupos" className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3">
          {grupos.map((g) => (
            <li key={g.id}>
              <button
                type="button"
                onClick={() => setAberto(g)}
                className="grid h-full w-full cursor-pointer gap-1.5 rounded-painel border border-borda-cartao bg-cartao p-4 text-left shadow-cartao transicao active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:border-texto-fraco"
              >
                <span className="flex items-start justify-between gap-2">
                  <span className="min-w-0 truncate font-display text-base font-bold text-texto">{g.nome}</span>
                  <span className="shrink-0 font-mono text-sm font-semibold tabular-nums text-texto">{numero(g.total)}</span>
                </span>
                <span className="flex flex-wrap items-center gap-1.5">
                  <Badge>{ROTULO_ORIGEM_GRUPO[g.origem_tipo as OrigemGrupo] ?? g.origem_tipo}</Badge>
                  {g.data_evento !== null && <span className="text-xs text-texto-fraco tabular-nums">{dataBreve(g.data_evento)}</span>}
                  {g.arquivado && <Badge>Arquivado</Badge>}
                </span>
                {g.descricao !== null && <span className="line-clamp-2 text-xs text-texto-fraco">{g.descricao}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <DialogoNovoGrupo aberto={criando} aoFechar={() => setCriando(false)} aoCriar={criar} />
    </section>
  );
}

function GrupoAberto({
  cliente,
  grupo,
  podeEscrever,
  aoVoltar,
  aoAbrirPessoa,
  aoMudou,
}: {
  cliente: ClienteCrm;
  grupo: GrupoCrm;
  podeEscrever: boolean;
  aoVoltar: () => void;
  aoAbrirPessoa: (id: string) => void;
  aoMudou: () => void;
}) {
  const { avisar } = useAvisos();
  const [membros, setMembros] = useState<PessoaCrm[] | null>(null);
  const [total, setTotal] = useState(grupo.total);
  const [adicionando, setAdicionando] = useState(false);
  const [apagando, setApagando] = useState(false);
  const [importando, setImportando] = useState(false);

  const carregar = useCallback(async () => {
    const r = await cliente.membrosDoGrupo(grupo.id);
    if (!r.ok) {
      avisar(mensagemErroCrm(r.codigo, r.status), "erro");
      setMembros([]);
      return;
    }
    setMembros(r.dados.itens);
    setTotal(r.dados.total);
  }, [avisar, cliente, grupo.id]);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function remover(p: PessoaCrm) {
    const r = await cliente.removerDoGrupo(grupo.id, p.id);
    if (!r.ok) return avisar(mensagemErroCrm(r.codigo, r.status), "erro");
    void carregar();
    aoMudou();
  }
  async function apagar() {
    const r = await cliente.apagarGrupo(grupo.id);
    if (!r.ok) return avisar(mensagemErroCrm(r.codigo, r.status), "erro");
    setApagando(false);
    avisar("Grupo apagado. Os contatos continuam no CRM30.");
    aoVoltar();
  }

  return (
    <section aria-label={`Grupo ${grupo.nome}`} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Button variante="fantasma" tamanho="compacto" onClick={aoVoltar}>
            <ArrowLeft aria-hidden="true" focusable="false" size={15} />
            Grupos
          </Button>
          <h3 className="m-0 min-w-0 truncate font-display text-lg font-bold">{grupo.nome}</h3>
          <Badge className="tabular-nums">{numero(total)} {total === 1 ? "contato" : "contatos"}</Badge>
        </div>
        {podeEscrever && (
          <div className="flex gap-2">
            <Button variante="secundaria" onClick={() => setImportando(true)}>
              <Upload aria-hidden="true" focusable="false" size={15} />
              Importar CSV
            </Button>
            <Button variante="primaria" onClick={() => setAdicionando(true)}>
              <Plus aria-hidden="true" focusable="false" size={16} />
              Adicionar contatos
            </Button>
            <Dica content="Apagar o grupo (os contatos ficam no CRM30)">
              <Button variante="perigo" aria-label="Apagar grupo" onClick={() => setApagando(true)}>
                <Trash2 aria-hidden="true" focusable="false" size={15} />
              </Button>
            </Dica>
          </div>
        )}
      </div>
      {membros === null ? (
        <Carregando>
          <Esqueleto className="h-24 w-full" />
        </Carregando>
      ) : membros.length === 0 ? (
        <div className="rounded-painel border border-borda-cartao bg-cartao p-5 shadow-cartao">
          <p className="m-0 text-sm font-semibold text-texto">Grupo vazio</p>
          <p className="m-0 mt-0.5 text-xs text-texto-fraco">Use “Adicionar contatos” para trazer quem foi captado.</p>
        </div>
      ) : (
        <ul aria-label="Contatos do grupo" className="m-0 list-none overflow-hidden rounded-painel border border-borda-cartao bg-cartao p-0 shadow-cartao">
          {membros.map((p) => (
            <li key={p.id} className="flex items-center gap-2 border-b border-borda px-4 py-2.5 last:border-b-0">
              <button
                type="button"
                onClick={() => aoAbrirPessoa(p.id)}
                className="min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left focus-visible:outline-2 focus-visible:outline-foco"
              >
                <span className="block truncate text-sm font-semibold text-texto">
                  {p.cifra_invalida ? <AvisoCifra /> : (p.nome ?? "Sem nome")}
                </span>
                <span className="block truncate text-xs text-texto-fraco">{p.contato.telefone ?? p.contato.email ?? "Sem contato"}</span>
              </button>
              {podeEscrever && (
                <Dica content="Remover do grupo">
                  <button
                    type="button"
                    aria-label={`Remover ${p.nome ?? "contato"} do grupo`}
                    onClick={() => void remover(p)}
                    className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-transparent bg-transparent text-texto-fraco transicao active:scale-90 focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:bg-perigo-suave [@media(any-hover:hover)]:hover:text-perigo"
                  >
                    <UserMinus aria-hidden="true" focusable="false" size={15} />
                  </button>
                </Dica>
              )}
            </li>
          ))}
        </ul>
      )}
      {adicionando && (
        <SeletorDeContatos
          cliente={cliente}
          grupo={grupo}
          aoFechar={() => setAdicionando(false)}
          aoAdicionou={(n) => {
            setAdicionando(false);
            avisar(n === 0 ? "Todos já estavam no grupo" : `${numero(n)} ${n === 1 ? "contato adicionado" : "contatos adicionados"}`);
            void carregar();
            aoMudou();
          }}
        />
      )}
      {importando && (
        <ImportarCsvDialogo
          cliente={cliente}
          grupo={grupo}
          aoFechar={() => setImportando(false)}
          aoImportou={() => {
            void carregar();
            aoMudou();
          }}
        />
      )}
      {apagando && (
        <Dialog aberto aoFechar={() => setApagando(false)} titulo="Apagar grupo">
          <p className="mt-0 text-sm">Apagar “{grupo.nome}”? Só o grupo some: os {numero(total)} contatos continuam no CRM30.</p>
          <div className="flex justify-end gap-2">
            <Button variante="fantasma" onClick={() => setApagando(false)}>
              Cancelar
            </Button>
            <Button variante="perigo" onClick={() => void apagar()}>
              Apagar grupo
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

export const MOTIVO: Record<string, string> = {
  sem_nome: "sem nome",
  sem_contato: "sem telefone nem e-mail",
  telefone_invalido: "telefone inválido",
  email_invalido: "e-mail inválido",
  nome_invalido: "nome inválido",
  duplicada_no_arquivo: "repetida no arquivo",
};

/**
 * Importar CSV para o grupo (PR #66): colunas nome + telefone e/ou e-mail (categoria e etiquetas opcionais), até 2000 linhas
 * e 2 MB. O arquivo vai cru no corpo (nada de multipart), é lido na memória do servidor, cada contato é cifrado e o texto não
 * fica guardado. A tela só mostra a contagem do resultado, nunca o conteúdo.
 */
function ImportarCsvDialogo({ cliente, grupo, aoFechar, aoImportou }: { cliente: ClienteCrm; grupo: GrupoCrm; aoFechar: () => void; aoImportou: () => void }) {
  const id = useId();
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [resultado, setResultado] = useState<ResultadoImportacao | null>(null);

  async function enviar() {
    if (arquivo === null || ocupado) return;
    setOcupado(true);
    setErro(null);
    const r = await cliente.importarCsv(grupo.id, arquivo);
    setOcupado(false);
    if (!r.ok) return setErro(mensagemErroCrm(r.codigo, r.status));
    setResultado(r.dados);
    setArquivo(null);
    aoImportou();
  }

  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      titulo={`Importar CSV em ${grupo.nome}`}
      rodape={
        <>
          <Button variante="fantasma" onClick={aoFechar}>
            Fechar
          </Button>
          <Button variante="primaria" disabled={arquivo === null || ocupado} onClick={() => void enviar()}>
            {ocupado ? "Importando…" : "Importar"}
          </Button>
        </>
      }
    >
      <p className="m-0 mb-3 text-sm text-texto-fraco">
        Um arquivo CSV com a coluna <strong>nome</strong> e ao menos <strong>telefone</strong> ou <strong>email</strong>. Até 2000 linhas e 2 MB. Quem já existe na base é reaproveitado; ninguém é duplicado.
      </p>
      <label htmlFor={`${id}-csv`} className="mb-1 block text-sm font-semibold">
        Arquivo CSV
      </label>
      <input
        id={`${id}-csv`}
        type="file"
        accept=".csv,text/csv"
        onChange={(e) => {
          setArquivo(e.target.files?.[0] ?? null);
          setResultado(null);
          setErro(null);
        }}
        className="block w-full text-sm"
      />
      {erro !== null && (
        <div className="mt-3">
          <Alert variante="perigo">{erro}</Alert>
        </div>
      )}
      {resultado !== null && (
        <div role="status" className="mt-3 rounded-campo border border-borda-cartao bg-superficie p-3 text-sm tabular-nums">
          <p className="m-0 font-semibold">
            {numero(resultado.vinculados_agora)} no grupo agora · {numero(resultado.linhas)} linhas lidas
          </p>
          <ul className="m-0 mt-1 list-none p-0 text-texto-fraco">
            <li>{numero(resultado.importados)} contatos novos</li>
            <li>{numero(resultado.atualizados)} já existiam na base</li>
            <li>{numero(resultado.ja_no_grupo)} já estavam no grupo</li>
            <li>{numero(resultado.ignorados)} ignoradas</li>
            {Object.entries(resultado.motivos).map(([m, n]) => (
              <li key={m} className="pl-3">
                {numero(n)} {MOTIVO[m] ?? m}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  );
}

/** Busca na base e marca vários contatos de uma vez (até 500) para o grupo. O nome e o contato seguem a máscara do CRM30. */
function SeletorDeContatos({ cliente, grupo, aoFechar, aoAdicionou }: { cliente: ClienteCrm; grupo: GrupoCrm; aoFechar: () => void; aoAdicionou: (n: number) => void }) {
  const { avisar } = useAvisos();
  const id = useId();
  const [q, setQ] = useState("");
  const [achados, setAchados] = useState<PessoaCrm[] | null>(null);
  const [marcados, setMarcados] = useState<Map<string, string>>(new Map());
  const [ocupado, setOcupado] = useState(false);

  async function buscar() {
    const r = await cliente.listar({ q, por_pagina: 50 });
    if (!r.ok) return avisar(mensagemErroCrm(r.codigo, r.status), "erro");
    setAchados(r.dados.itens);
  }
  useEffect(() => {
    void buscar();
    // Só na abertura: a busca seguinte é pelo botão.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function alternar(p: PessoaCrm) {
    setMarcados((atual) => {
      const novo = new Map(atual);
      if (novo.has(p.id)) novo.delete(p.id);
      else novo.set(p.id, p.nome ?? "Sem nome");
      return novo;
    });
  }
  async function confirmar() {
    if (marcados.size === 0 || ocupado) return;
    setOcupado(true);
    const r = await cliente.adicionarAoGrupo(grupo.id, [...marcados.keys()]);
    setOcupado(false);
    if (!r.ok) return avisar(mensagemErroCrm(r.codigo, r.status), "erro");
    aoAdicionou(r.dados.adicionados);
  }

  return (
    <Dialog aberto aoFechar={aoFechar} titulo={`Adicionar contatos a ${grupo.nome}`} tamanho="largo">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          void buscar();
        }}
        className="mb-1.5 flex gap-2"
      >
        <label htmlFor={`${id}-q`} className="sr-only">
          Buscar contatos por nome, telefone ou e-mail
        </label>
        <div className="relative flex-1">
          <Search aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-texto-fraco" />
          <Input id={`${id}-q`} type="search" value={q} maxLength={200} placeholder="Nome, telefone ou e-mail" aria-describedby={`${id}-q-dica`} onChange={(e) => setQ(e.target.value)} className="pl-9" />
        </div>
        <Button type="submit" variante="secundaria">
          Buscar
        </Button>
      </form>
      <p id={`${id}-q-dica`} className="mt-0 mb-3 text-xs text-texto-fraco">
        A busca é cifrada: use a palavra inteira do nome, o telefone completo com DDD ou o e-mail completo.
      </p>
      {achados === null ? (
        <Carregando>
          <Esqueleto className="h-24 w-full" />
        </Carregando>
      ) : achados.length === 0 ? (
        <p className="m-0 text-sm text-texto-fraco">Ninguém encontrado.</p>
      ) : (
        <ul aria-label="Resultado da busca" className="m-0 max-h-80 list-none overflow-y-auto rounded-campo border border-borda p-0">
          {achados.map((p) => {
            const marcado = marcados.has(p.id);
            return (
              <li key={p.id} className={cn("border-b border-borda last:border-b-0", marcado && "bg-selecao")}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2">
                  <input type="checkbox" checked={marcado} onChange={() => alternar(p)} className="size-4 accent-primaria" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-texto">
                      {p.cifra_invalida ? <AvisoCifra /> : (p.nome ?? "Sem nome")}
                    </span>
                    <span className="block truncate text-xs text-texto-fraco">{p.contato.telefone ?? p.contato.email ?? "Sem contato"}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-4 flex items-center justify-between gap-2">
        <span className="text-sm text-texto-fraco tabular-nums">{marcados.size} selecionados</span>
        <div className="flex gap-2">
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button variante="primaria" disabled={marcados.size === 0 || ocupado} onClick={() => void confirmar()}>
            <UserPlus aria-hidden="true" focusable="false" size={15} />
            Adicionar ao grupo
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
