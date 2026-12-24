import { Pencil, Power, UserPlus } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, descritoPor } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { NOME_AREA, NOME_PAPEL } from "../rotulos";
import {
  PAPEIS_NA_AREA,
  ROTULO_PAPEL_NA_AREA,
  type AreaParaGestao,
  type ClienteEquipe,
  type MembroGestao,
  type PapelGlobalGestao,
  type PapelNaArea,
} from "./api";
import { Dica } from "../components/ui/Dica";

export interface GestaoEquipeProps {
  cliente: ClienteEquipe;
  /** Quem está logado: ninguém altera o próprio papel nem se desativa (o banco também recusa). */
  usuarioId: string;
  /** Só o deputado concede ou retira papel global (chefia e deputado). A chefia gere áreas e ativação. */
  ehDeputado: boolean;
}

const MENSAGEM_DA_GESTAO: Record<string, string> = {
  ultimo_chefe: "O gabinete não pode ficar sem uma chefia ativa. Promova outra pessoa antes.",
  autoalteracao: "Você não pode alterar o seu próprio papel nem desativar o próprio acesso.",
  email_em_uso: "Já existe uma pessoa com este e-mail.",
  handle_indisponivel: "Este @handle não está disponível.",
  handle_invalido: "O @handle deve ter de 3 a 30 letras minúsculas, números, ponto, hífen ou sublinhado.",
  handle_reservado: "Este @handle é reservado. Escolha outro.",
  email_invalido: "Escreva um e-mail válido.",
  nome_invalido: "O nome deve ter de 2 a 120 caracteres e começar com uma letra.",
  nome_reservado: "Este nome é reservado. Escolha outro.",
  area_invalida: "Uma das áreas escolhidas não existe.",
  areas_invalidas: "As áreas escolhidas são inválidas.",
  papel_invalido: "Este papel não pode ser concedido.",
  gestor_invalido: "O gestor escolhido não existe ou não está ativo na equipe.",
  gestor_ciclo: "Esse gestor já responde a esta pessoa: a escolha criaria um ciclo no organograma.",
  ciclo_hierarquico: "Esse gestor já responde a esta pessoa: a escolha criaria um ciclo no organograma.",
  ciclo: "Esse gestor já responde a esta pessoa: a escolha criaria um ciclo no organograma.",
  autogestor: "Ninguém pode reportar a si mesmo.",
  titulo_cargo_invalido: "O cargo funcional deve ter até 80 caracteres.",
};

/** A frase de erro da Gestão: o código fixo da API, o 403 (sem permissão) ou o texto geral. */
export function mensagemDaGestao(f: Falha): string {
  if (f.status === 403) return "Só a chefia e o deputado gerem a equipe. Se você tem esse papel, peça para entrar de novo.";
  return MENSAGEM_DA_GESTAO[f.codigo] ?? mensagemDeErro(f);
}

const CODIGOS_DE_AREA = Object.keys(NOME_AREA);
const nomeDaArea = (codigo: string): string => NOME_AREA[codigo] ?? codigo;

/** Rótulo curto do papel global: "Deputado", "Chefia" ou, sem papel global, o papel mais alto nas áreas. */
function resumoDoPapel(m: MembroGestao): string {
  if (m.papeis.includes("deputado")) return NOME_PAPEL["deputado"] ?? "Deputado";
  if (m.papeis.includes("chefia")) return NOME_PAPEL["chefia"] ?? "Chefia";
  const doArea = PAPEIS_NA_AREA.find((p) => m.areas.some((a) => a.ativo && a.papel_na_area === p));
  return doArea ? ROTULO_PAPEL_NA_AREA[doArea] : "Sem papel";
}

type Edicao = { tipo: "novo" } | { tipo: "editar"; id: string } | { tipo: "desativar"; id: string } | null;

/**
 * Aba "Gestão" da Equipe (`#/equipe/gestao`, só chefia e deputado): lista todas as pessoas (ativas e inativas) com papel e
 * áreas, adiciona pessoa nova, edita papel e áreas, e ativa ou desativa o acesso. A regra é do banco (RLS, funções
 * `SECURITY DEFINER` e auditoria imutável); a tela só mostra e traduz os códigos de recusa. Novo membro só consegue entrar
 * depois de vinculado no provedor de identidade (o cadastro aqui não cria senha nem identidade).
 */
export function GestaoEquipe({ cliente, usuarioId, ehDeputado }: GestaoEquipeProps) {
  const { avisar } = useAvisos();
  const [membros, setMembros] = useState<MembroGestao[] | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [edicao, setEdicao] = useState<Edicao>(null);
  const [mostrar, setMostrar] = useState<"todos" | "ativos" | "inativos">("todos");

  const carregar = useCallback(async () => {
    const r = await cliente.gestaoListar();
    if (r.ok) {
      setMembros(r.dados);
      setFalha(null);
    } else setFalha(r);
  }, [cliente]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const lista = useMemo(
    () => (membros ?? []).filter((m) => (mostrar === "todos" ? true : mostrar === "ativos" ? m.ativo : !m.ativo)),
    [membros, mostrar],
  );
  const ativos = (membros ?? []).filter((m) => m.ativo).length;
  const alvo = edicao !== null && edicao.tipo !== "novo" ? (membros ?? []).find((m) => m.id === edicao.id) : undefined;

  /** Troca a linha da lista pelo que o servidor devolveu (a verdade fica no banco). */
  function atualizar(novo: MembroGestao) {
    setMembros((atual) => (atual === null ? atual : atual.map((m) => (m.id === novo.id ? novo : m))));
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m-0 font-display text-base font-bold tracking-tight text-texto">Gestão da equipe</h2>
          <p className="m-0 mt-0.5 text-sm text-texto-fraco">
            {membros === null ? "Carregando…" : `${ativos} ${ativos === 1 ? "pessoa ativa" : "pessoas ativas"} de ${membros.length}.`} Toda
            alteração fica na trilha de auditoria.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="gestao-filtro">
            Mostrar
          </label>
          <Seletor id="gestao-filtro" value={mostrar} aoMudar={(escolha) => setMostrar(escolha as typeof mostrar)} className="h-8 w-auto text-sm">
            <option value="todos">Todas as pessoas</option>
            <option value="ativos">Só ativas</option>
            <option value="inativos">Só inativas</option>
          </Seletor>
          <Button variante="primaria" tamanho="compacto" onClick={() => setEdicao({ tipo: "novo" })}>
            <UserPlus aria-hidden="true" focusable="false" size={15} />
            Adicionar membro
          </Button>
        </div>
      </div>

      {falha !== null && (
        <Alert
          variante="perigo"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={() => void carregar()}>
              Tentar de novo
            </Button>
          }
        >
          {mensagemDaGestao(falha)}
        </Alert>
      )}
      {membros === null && falha === null && (
        <Carregando>
          <Esqueleto className="mb-2 h-14 w-full" />
          <Esqueleto className="mb-2 h-14 w-full" />
          <Esqueleto className="h-14 w-full" />
        </Carregando>
      )}

      {membros !== null && (
        <ul aria-label="Membros da equipe" className="m-0 list-none overflow-hidden rounded-painel border border-borda-cartao bg-cartao p-0 shadow-cartao">
          {lista.map((m) => {
            const eu = m.id === usuarioId;
            return (
              <li
                key={m.id}
                data-membro={m.id}
                className={cn(
                  "grid grid-cols-1 items-center gap-x-4 gap-y-2 border-b border-borda px-4 py-3 last:border-b-0 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1.4fr)_auto]",
                  !m.ativo && "bg-trilho/50",
                )}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar nome={m.nome} usuarioId={m.id} tamanho="medio" decorativo />
                  <div className="min-w-0">
                    <p className="m-0 flex items-center gap-2 truncate text-sm font-semibold text-texto">
                      <span className="truncate">{m.nome}</span>
                      {eu && <Badge>Você</Badge>}
                    </p>
                    <p className="m-0 truncate text-xs text-texto-fraco">
                      {m.handle ? `@${m.handle} · ` : ""}
                      {m.email}
                    </p>
                    {(m.titulo_cargo || m.gestor_id) && (
                      <p className="m-0 truncate text-xs text-texto-fraco">
                        {m.titulo_cargo ?? "Sem cargo funcional"}
                        {m.gestor_id ? ` · reporta a ${(membros ?? []).find((g) => g.id === m.gestor_id)?.nome ?? "outro membro"}` : ""}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variante={m.ativo ? "sucesso" : "neutro"}>{m.ativo ? "Ativo" : "Inativo"}</Badge>
                  <Badge variante={m.papeis.length > 0 ? "destaque" : "neutro"}>{resumoDoPapel(m)}</Badge>
                  {m.areas
                    .filter((a) => a.ativo)
                    .map((a) => (
                      <span key={a.codigo} className="rounded-pilula border border-borda-cartao bg-trilho px-2 py-0.5 text-xs text-texto">
                        {a.nome} · {ROTULO_PAPEL_NA_AREA[a.papel_na_area]}
                      </span>
                    ))}
                </div>
                <div className="flex items-center gap-2 md:justify-end">
                  <Button variante="secundaria" tamanho="compacto" onClick={() => setEdicao({ tipo: "editar", id: m.id })} aria-label={`Editar ${m.nome}`}>
                    <Pencil aria-hidden="true" focusable="false" size={13} />
                    Editar
                  </Button>
                  <Dica content={eu && m.ativo ? "Você não pode desativar o próprio acesso" : undefined} focavel>
                    <Button
                      variante={m.ativo ? "perigo" : "secundaria"}
                      tamanho="compacto"
                      disabled={eu && m.ativo}
                      onClick={() => (m.ativo ? setEdicao({ tipo: "desativar", id: m.id }) : void reativar(m))}
                      aria-label={`${m.ativo ? "Desativar" : "Ativar"} ${m.nome}`}
                    >
                      <Power aria-hidden="true" focusable="false" size={13} />
                      {m.ativo ? "Desativar" : "Ativar"}
                    </Button>
                  </Dica>
                </div>
              </li>
            );
          })}
          {lista.length === 0 && <li className="px-4 py-6 text-center text-sm text-texto-fraco">Ninguém nesta lista.</li>}
        </ul>
      )}

      {edicao?.tipo === "novo" && (
        <FormularioDeMembro
          cliente={cliente}
          ehDeputado={ehDeputado}
          todos={membros ?? []}
          aoFechar={() => setEdicao(null)}
          aoSalvar={(novo) => {
            setMembros((atual) => [...(atual ?? []), novo]);
            setEdicao(null);
            avisar("Membro adicionado. O acesso começa depois do vínculo no provedor de identidade.", "sucesso");
          }}
        />
      )}
      {edicao?.tipo === "editar" && alvo && (
        <FormularioDeMembro
          cliente={cliente}
          ehDeputado={ehDeputado}
          membro={alvo}
          todos={membros ?? []}
          ehEu={alvo.id === usuarioId}
          aoFechar={() => setEdicao(null)}
          aoSalvar={(novo) => {
            atualizar(novo);
            setEdicao(null);
            avisar("Alterações salvas", "sucesso");
          }}
        />
      )}
      {edicao?.tipo === "desativar" && alvo && (
        <Dialog aberto aoFechar={() => setEdicao(null)} titulo={`Desativar ${alvo.nome}?`} sobretitulo="Gestão da equipe">
          <p className="mt-0 text-sm text-texto">
            A pessoa perde o acesso agora e as sessões abertas caem. O histórico dela continua nos cards e na auditoria. Dá para
            reativar quando quiser.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variante="fantasma" onClick={() => setEdicao(null)}>
              Cancelar
            </Button>
            <Button variante="perigo" onClick={() => void desativar(alvo)}>
              Desativar acesso
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );

  async function desativar(m: MembroGestao) {
    const r = await cliente.gestaoDefinirAtivo(m.id, false);
    setEdicao(null);
    if (r.ok) {
      atualizar(r.dados);
      avisar(`${m.nome} foi desativado`, "sucesso");
    } else avisar(mensagemDaGestao(r), "erro");
  }

  async function reativar(m: MembroGestao) {
    const r = await cliente.gestaoDefinirAtivo(m.id, true);
    if (r.ok) {
      atualizar(r.dados);
      avisar(`${m.nome} foi reativado`, "sucesso");
    } else avisar(mensagemDaGestao(r), "erro");
  }
}

interface FormularioProps {
  cliente: ClienteEquipe;
  ehDeputado: boolean;
  /** Sem `membro`, é o cadastro de uma pessoa nova. */
  membro?: MembroGestao;
  ehEu?: boolean;
  /** Todas as pessoas da Gestão: as ativas (menos a própria) são as opções de "Reporta a". */
  todos: readonly MembroGestao[];
  aoFechar: () => void;
  aoSalvar: (m: MembroGestao) => void;
}

function FormularioDeMembro({ cliente, ehDeputado, membro, ehEu = false, todos, aoFechar, aoSalvar }: FormularioProps) {
  const id = useId();
  const novo = membro === undefined;
  const [nome, setNome] = useState(membro?.nome ?? "");
  const [email, setEmail] = useState(membro?.email ?? "");
  const [handle, setHandle] = useState(membro?.handle ?? "");
  const [papel, setPapel] = useState<PapelGlobalGestao | "nenhum">(membro?.papeis.includes("deputado") ? "deputado" : membro?.papeis.includes("chefia") ? "chefia" : "nenhum");
  const [areas, setAreas] = useState<Record<string, PapelNaArea | "">>(() =>
    Object.fromEntries(CODIGOS_DE_AREA.map((c) => [c, membro?.areas.find((a) => a.codigo === c && a.ativo)?.papel_na_area ?? ""])),
  );
  const [cargo, setCargo] = useState(membro?.titulo_cargo ?? "");
  const [gestor, setGestor] = useState(membro?.gestor_id ?? "");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const possiveisGestores = todos.filter((m) => m.ativo && m.id !== membro?.id);

  // Papel global: só o deputado concede ou retira; ninguém altera o próprio; quem já tem papel global só o deputado mexe.
  const podeMudarPapel = ehDeputado && !ehEu;
  const escolhidas: AreaParaGestao[] = Object.entries(areas)
    .filter((par): par is [string, PapelNaArea] => par[1] !== "")
    .map(([codigo, papel_na_area]) => ({ codigo, papel_na_area }));

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (salvando) return;
    setSalvando(true);
    setErro(null);
    const r = novo
      ? await cliente.gestaoCriar({
          nome: nome.trim(),
          email: email.trim(),
          ...(handle.trim() !== "" ? { handle: handle.trim() } : {}),
          ...(papel !== "nenhum" ? { papel_global: papel } : {}),
          areas: escolhidas,
          ...(cargo.trim() !== "" ? { titulo_cargo: cargo.trim() } : {}),
          ...(gestor !== "" ? { gestor_id: gestor } : {}),
        })
      : await cliente.gestaoEditar(membro.id, {
          ...(podeMudarPapel ? { papel_global: papel } : {}),
          areas: escolhidas,
          // Só o que mudou: o organograma não é revalidado à toa.
          ...(cargo.trim() !== (membro.titulo_cargo ?? "") ? { titulo_cargo: cargo.trim() === "" ? null : cargo.trim() } : {}),
          ...(gestor !== (membro.gestor_id ?? "") ? { gestor_id: gestor === "" ? null : gestor } : {}),
        });
    setSalvando(false);
    if (r.ok) aoSalvar(r.dados);
    else setErro(mensagemDaGestao(r));
  }

  const nomeOk = nome.trim().length >= 2;
  const emailOk = /^\S+@\S+\.\S+$/.test(email.trim());
  const valido = !novo || (nomeOk && emailOk);

  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      titulo={novo ? "Adicionar membro" : `Editar ${membro.nome}`}
      sobretitulo="Gestão da equipe"
      rodape={
        <div className="flex justify-end gap-2">
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button type="submit" form={`${id}-form`} variante="primaria" disabled={salvando || !valido}>
            {novo ? "Adicionar" : "Salvar alterações"}
          </Button>
        </div>
      }
    >
      <form id={`${id}-form`} onSubmit={(e) => void enviar(e)} noValidate>
        {erro !== null && (
          <div className="mb-4">
            <Alert variante="perigo">{erro}</Alert>
          </div>
        )}
        {novo ? (
          <>
            <Campo id={`${id}-nome`} rotulo="Nome completo">
              <Input id={`${id}-nome`} value={nome} maxLength={120} autoComplete="off" onChange={(e) => setNome(e.target.value)} />
            </Campo>
            <Campo id={`${id}-email`} rotulo="E-mail" dica="O mesmo e-mail com que a pessoa vai entrar." >
              <Input id={`${id}-email`} type="email" value={email} maxLength={254} autoComplete="off" aria-describedby={descritoPor(`${id}-email`, undefined, "dica")} onChange={(e) => setEmail(e.target.value)} />
            </Campo>
            <Campo id={`${id}-handle`} rotulo="@handle (opcional)" dica="Usado nas menções. Sem ele, o sistema cria um a partir do nome.">
              <Input id={`${id}-handle`} value={handle} maxLength={31} autoComplete="off" onChange={(e) => setHandle(e.target.value.replace(/^@/, ""))} />
            </Campo>
          </>
        ) : (
          <p className="mt-0 text-sm text-texto-fraco">
            {membro.email}
            {membro.handle ? ` · @${membro.handle}` : ""}
          </p>
        )}

        <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
          <Campo id={`${id}-cargo`} rotulo="Cargo funcional" dica="Aparece no organograma. Ex.: Assessor Parlamentar.">
            <Input id={`${id}-cargo`} value={cargo} maxLength={80} autoComplete="off" aria-describedby={`${id}-cargo-dica`} onChange={(e) => setCargo(e.target.value)} />
          </Campo>
          <Campo id={`${id}-gestor`} rotulo="Reporta a (gestor)" dica="Quem fica acima desta pessoa no organograma.">
            <Seletor id={`${id}-gestor`} buscavel buscaPlaceholder="Buscar pessoa…" value={gestor} aria-describedby={`${id}-gestor-dica`} aoMudar={(escolha) => setGestor(escolha)}>
              <option value="">Sem gestor</option>
              {possiveisGestores.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.nome}
                  {g.titulo_cargo ? ` · ${g.titulo_cargo}` : ""}
                </option>
              ))}
            </Seletor>
          </Campo>
        </div>

        <Campo
          id={`${id}-papel`}
          rotulo="Papel no gabinete"
          dica={
            ehEu
              ? "Você não pode alterar o seu próprio papel."
              : ehDeputado
                ? "Chefia e Deputado enxergam todas as áreas."
                : "Só o deputado concede ou retira os papéis de Chefia e Deputado."
          }
        >
          <Seletor
            id={`${id}-papel`}
            value={papel}
            disabled={!podeMudarPapel}
            aria-describedby={`${id}-papel-dica`}
            aoMudar={(escolha) => setPapel(escolha as typeof papel)}
          >
            <option value="nenhum">Equipe das áreas (sem papel global)</option>
            <option value="chefia">{NOME_PAPEL["chefia"] ?? "Chefia"}</option>
            <option value="deputado">{NOME_PAPEL["deputado"] ?? "Deputado"}</option>
          </Seletor>
        </Campo>

        <fieldset className="m-0 mb-2 min-w-0 border-0 p-0">
          <legend className="mb-1.5 p-0 text-sm font-semibold text-texto">Áreas e função em cada uma</legend>
          <ul className="m-0 grid list-none grid-cols-1 gap-1.5 p-0 sm:grid-cols-2">
            {CODIGOS_DE_AREA.map((c) => (
              <li key={c} className="flex items-center justify-between gap-2 rounded-campo border border-borda-cartao px-2.5 py-1.5">
                <label htmlFor={`${id}-a-${c}`} className="min-w-0 truncate text-sm text-texto">
                  {nomeDaArea(c)}
                </label>
                <Dica content={c === "chefia" && !ehDeputado ? "Só o deputado concede a área Chefia" : undefined} focavel className="shrink-0">
                  <Seletor
                    id={`${id}-a-${c}`}
                    value={areas[c] ?? ""}
                    aoMudar={(escolha) => setAreas((atual) => ({ ...atual, [c]: escolha as PapelNaArea | "" }))}
                    disabled={c === "chefia" && !ehDeputado}
                    className="h-8 w-32 shrink-0 text-sm"
                  >
                    <option value="">Fora</option>
                    {PAPEIS_NA_AREA.map((p) => (
                      <option key={p} value={p}>
                        {ROTULO_PAPEL_NA_AREA[p]}
                      </option>
                    ))}
                  </Seletor>
                </Dica>
              </li>
            ))}
          </ul>
        </fieldset>
        {novo && (
          <p className="mb-0 text-xs text-texto-fraco">
            O cadastro não cria senha: a pessoa só entra depois de vinculada no provedor de identidade do gabinete.
          </p>
        )}
      </form>
    </Dialog>
  );
}
