import { ArrowLeftRight, Search } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { nomeMunicipioRj } from "../atende/municipios-rj";
import { Alert } from "../components/ui/alert";
import { AvisoCifra } from "../components/ui/aviso-cifra";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { FalhaDeCarga } from "../components/ui/falha-carga";
import { Input } from "../components/ui/input";
import { LoadingButton } from "../components/ui/loading-button";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import { dataCurta } from "../mesa/regras";
import {
  ROTULO_CATEGORIA,
  mensagemErroCrm,
  type CampoMesclavel,
  type ClienteCrm,
  type LadoDaMesclagem,
  type LadoDoCampo,
  type PessoaDossie,
  type PreviaMesclagem,
  type SugestaoPessoa,
} from "./api";

export interface MesclarCadastrosProps {
  cliente: ClienteCrm;
  /** O cadastro do dossiê aberto: começa como o que permanece. */
  pessoaId: string;
  /** Vindo do aviso de mesmo nome: abre direto na comparação, sem busca. */
  candidatoId?: string | null;
  aoFechar: () => void;
  aoMesclar: () => void;
}

const MAX_OBSERVACAO = 2000;

const CAMPOS: { campo: CampoMesclavel; rotulo: string }[] = [
  { campo: "nome", rotulo: "Nome" },
  { campo: "telefone", rotulo: "Telefone" },
  { campo: "email", rotulo: "E-mail" },
  { campo: "endereco", rotulo: "Endereço" },
  { campo: "observacao", rotulo: "Observação" },
  { campo: "categoria", rotulo: "Categoria" },
  { campo: "municipio_ibge", rotulo: "Município" },
  { campo: "bairro", rotulo: "Bairro" },
];

/** O valor de um lado que ainda pode entrar no cadastro. Bairro de outro município que não o que fica não entra. */
function valorDe(p: PessoaDossie, campo: CampoMesclavel, municipio: string | null): string | null {
  if (campo === "telefone" || campo === "email") return p.contato[campo] || null;
  if (campo === "bairro" && p.municipio_ibge && municipio && p.municipio_ibge !== municipio) return null;
  return p[campo] || null;
}

/** O município que o cadastro vai ter: o escolhido quando os dois informam, senão o que houver. */
function municipioFinal(previa: PreviaMesclagem, escolha: LadoDoCampo | undefined): string | null {
  const a = previa.principal.pessoa.municipio_ibge || null;
  const b = previa.absorvido.pessoa.municipio_ibge || null;
  if (a && b) return escolha === "absorvido" ? b : a;
  return a ?? b;
}

function exibir(campo: CampoMesclavel, valor: string): string {
  if (campo === "categoria") return ROTULO_CATEGORIA[valor as keyof typeof ROTULO_CATEGORIA] ?? valor;
  if (campo === "municipio_ibge") return nomeMunicipioRj(valor) ?? valor;
  return valor;
}

const contar = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

type Contato = "telefone" | "email";

/** O telefone ou e-mail que sai do cadastro: o do lado não escolhido, quando os dois informam e diferem. */
function contatoDescartado(previa: PreviaMesclagem, campo: Contato, escolha: LadoDoCampo | undefined): string | null {
  const a = previa.principal.pessoa.contato[campo] || null;
  const b = previa.absorvido.pessoa.contato[campo] || null;
  if (a === null || b === null || a === b) return null;
  return escolha === "absorvido" ? a : b;
}

/**
 * Mesclagem de dois cadastros da mesma pessoa. A tela só diz de que LADO vem cada campo: o valor é lido e recifrado no
 * servidor. Passos: achar o outro cadastro, comparar lado a lado, confirmar.
 */
export function MesclarCadastros({ cliente, pessoaId, candidatoId = null, aoFechar, aoMesclar }: MesclarCadastrosProps) {
  const { avisar } = useAvisos();
  const idBase = useId();
  const [outroId, setOutroId] = useState<string | null>(candidatoId);
  const [busca, setBusca] = useState("");
  const [achados, setAchados] = useState<SugestaoPessoa[] | null>(null);
  const [maisResultados, setMaisResultados] = useState(false);
  const [buscando, setBuscando] = useState(false);
  const [erroBusca, setErroBusca] = useState<string | null>(null);
  // A prévia vem sempre com o cadastro do dossiê como principal; "Inverter" vale só na tela e sobrevive a recarregar.
  const [recebida, setRecebida] = useState<PreviaMesclagem | null>(null);
  const [invertido, setInvertido] = useState(false);
  const previa = recebida && invertido ? { ...recebida, principal: recebida.absorvido, absorvido: recebida.principal } : recebida;
  const [erroPrevia, setErroPrevia] = useState<string | null>(null);
  const [escolhas, setEscolhas] = useState<Partial<Record<CampoMesclavel, LadoDoCampo>>>({});
  // Guarda o VALOR autorizado, não um sim/não: se o descartado mudar, a caixa volta a ficar desmarcada.
  const [guardar, setGuardar] = useState<Partial<Record<Contato, string>>>({});
  const [confirmando, setConfirmando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [recusa, setRecusa] = useState<{ codigo: string; texto: string } | null>(null);
  const pedido = useRef(0);

  const comparar = useCallback(
    async (outro: string) => {
      const vez = ++pedido.current;
      setRecebida(null);
      setErroPrevia(null);
      setConfirmando(false);
      setRecusa(null);
      const r = await cliente.previaMesclagem(pessoaId, outro);
      if (vez !== pedido.current) return;
      if (r.ok) setRecebida(r.dados);
      else setErroPrevia(mensagemErroCrm(r.codigo, r.status));
    },
    [cliente, pessoaId],
  );

  useEffect(() => {
    if (outroId !== null) void comparar(outroId);
  }, [outroId, comparar]);

  async function buscar() {
    const q = busca.trim();
    if (q.length < 3) return;
    setBuscando(true);
    setErroBusca(null);
    const r = await cliente.sugerir(q);
    setBuscando(false);
    if (r.ok) {
      setAchados(r.dados.itens.filter((s) => s.id !== pessoaId));
      setMaisResultados(r.dados.tem_mais === true);
    } else {
      setAchados(null);
      setErroBusca(mensagemErroCrm(r.codigo, r.status));
    }
  }

  function enviarBusca(e: FormEvent) {
    e.preventDefault();
    void buscar();
  }

  function trocarOutro() {
    pedido.current += 1;
    setOutroId(null);
    setRecebida(null);
    setInvertido(false);
    setEscolhas({});
    setGuardar({});
    setErroPrevia(null);
    setRecusa(null);
    setConfirmando(false);
  }

  function inverter() {
    setInvertido((v) => !v);
    // A escolha valia para o sentido anterior.
    setEscolhas({});
    setGuardar({});
    setConfirmando(false);
    setRecusa(null);
  }

  const municipio = previa ? municipioFinal(previa, escolhas.municipio_ibge) : null;
  const divergentes = previa
    ? CAMPOS.filter(({ campo }) => {
        const a = valorDe(previa.principal.pessoa, campo, municipio);
        const b = valorDe(previa.absorvido.pessoa, campo, municipio);
        return a !== null && b !== null && a !== b;
      })
    : [];

  const descartado = (campo: Contato) => (previa ? contatoDescartado(previa, campo, escolhas[campo]) : null);
  const autorizado = (campo: Contato) => {
    const valor = descartado(campo);
    return valor !== null && guardar[campo] === valor;
  };

  async function mesclar() {
    if (!previa || enviando) return;
    setEnviando(true);
    setRecusa(null);
    const r = await cliente.mesclar(previa.principal.pessoa.id, {
      origem_id: previa.absorvido.pessoa.id,
      versao_principal: previa.principal.versao,
      versao_absorvido: previa.absorvido.versao,
      campos: Object.fromEntries(divergentes.map(({ campo }) => [campo, escolhas[campo] ?? "principal"])),
      manter_telefone_antigo: autorizado("telefone"),
      manter_email_antigo: autorizado("email"),
    });
    setEnviando(false);
    if (!r.ok) {
      setConfirmando(false);
      setRecusa({ codigo: r.codigo, texto: mensagemErroCrm(r.codigo, r.status) });
      return;
    }
    avisar("Cadastros mesclados", "sucesso");
    aoMesclar();
  }

  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      // Fechar no meio do envio perderia a resposta: a mesclagem pode ter acontecido sem a tela saber.
      bloqueado={enviando}
      titulo="Mesclar cadastros"
      sobretitulo="CRM30"
      tamanho="largo"
      rodape={
        previa && confirmando ? (
          <>
            <p className="m-0 w-full text-sm font-semibold text-texto">
              O cadastro marcado como “Será absorvido” passa a fazer parte do que permanece. A mesclagem não pode ser desfeita
              pela tela.
            </p>
            {/* O foco vai para "Voltar": um Enter repetido não confirma sem querer. */}
            <Button variante="fantasma" autoFocus disabled={enviando} onClick={() => setConfirmando(false)}>
              Voltar
            </Button>
            <LoadingButton
              estado={enviando ? "enviando" : "ocioso"}
              rotulo="Confirmar mesclagem"
              rotuloEnviando="Mesclando…"
              onClick={() => void mesclar()}
            />
          </>
        ) : (
          <>
            <Button variante="fantasma" disabled={enviando} onClick={aoFechar}>
              Cancelar
            </Button>
            {previa && (
              <Button variante="primaria" onClick={() => setConfirmando(true)}>
                Mesclar cadastros
              </Button>
            )}
          </>
        )
      }
    >
      {outroId === null ? (
        <>
          <form role="search" onSubmit={enviarBusca} className="mb-1.5 flex gap-2">
            <label htmlFor={`${idBase}-q`} className="sr-only">
              Buscar o outro cadastro por nome, telefone ou e-mail
            </label>
            <div className="relative min-w-0 flex-1">
              <Search
                aria-hidden="true"
                focusable="false"
                size={15}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-texto-fraco"
              />
              <Input
                id={`${idBase}-q`}
                type="search"
                value={busca}
                maxLength={200}
                autoComplete="off"
                placeholder="Nome, telefone ou e-mail"
                aria-describedby={`${idBase}-dica`}
                onChange={(e) => setBusca(e.target.value)}
                className="pl-9"
              />
            </div>
            <Button type="submit" variante="secundaria" disabled={buscando || busca.trim().length < 3}>
              Buscar
            </Button>
          </form>
          <p id={`${idBase}-dica`} className="mt-0 mb-3 text-xs text-texto-fraco">
            Digite ao menos 3 caracteres. A busca é cifrada: use a palavra inteira do nome, o telefone completo com DDD ou o
            e-mail completo.
          </p>
          {erroBusca !== null && <FalhaDeCarga texto={`Não foi possível buscar os cadastros. ${erroBusca}`} aoTentar={() => void buscar()} />}
          {buscando && (
            <Carregando>
              <Esqueleto className="h-24 w-full" />
            </Carregando>
          )}
          {!buscando && achados !== null && achados.length === 0 && (
            <p role="status" className="m-0 text-sm text-texto-fraco">
              Nenhum outro cadastro encontrado.
            </p>
          )}
          {!buscando && achados !== null && achados.length > 0 && (
            <ul aria-label="Cadastros encontrados" className="m-0 list-none space-y-2 p-0">
              {achados.map((s) => (
                <li
                  key={s.id}
                  data-resultado=""
                  className="flex flex-wrap items-center gap-3 rounded-campo border border-borda-cartao bg-cartao px-3 py-2"
                >
                  <span className="min-w-0 flex-1">
                    <span id={`${idBase}-${s.id}`} className="block text-sm font-semibold break-words text-texto">
                      {s.cifra_invalida ? <AvisoCifra /> : (s.nome ?? "Sem nome")}
                    </span>
                    <span className="block text-xs break-words text-texto-fraco tabular-nums">
                      {[s.contato.telefone ?? s.contato.email ?? "Sem contato", s.bairro, nomeMunicipioRj(s.municipio_ibge)]
                        .filter(Boolean)
                        .join(" · ")}
                      {" · "}
                      {contar(s.total_protocolos, "protocolo", "protocolos")}
                    </span>
                  </span>
                  <Button variante="secundaria" tamanho="compacto" aria-describedby={`${idBase}-${s.id}`} onClick={() => setOutroId(s.id)}>
                    Comparar
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {!buscando && achados !== null && maisResultados && (
            <p role="status" className="m-0 mt-3 text-sm text-texto">
              Há mais cadastros do que os mostrados aqui. Refine a busca com o nome completo, o telefone ou o e-mail.
            </p>
          )}
        </>
      ) : (
        <div className="space-y-4">
          {candidatoId === null && (
            <Button variante="fantasma" tamanho="compacto" disabled={enviando} onClick={trocarOutro}>
              Buscar outro cadastro
            </Button>
          )}
          {erroPrevia !== null && (
            <FalhaDeCarga texto={`Não foi possível comparar os cadastros. ${erroPrevia}`} aoTentar={() => void comparar(outroId)} />
          )}
          {previa === null && erroPrevia === null && (
            <Carregando>
              <Esqueleto className="mb-3 h-32 w-full" />
              <Esqueleto className="h-40 w-full" />
            </Carregando>
          )}
          {previa && (
            <>
              {recusa && (
                <Alert
                  variante="perigo"
                  {...(recusa.codigo === "cadastro_alterado"
                    ? {
                        acoes: (
                          <Button variante="secundaria" tamanho="compacto" onClick={() => void comparar(outroId)}>
                            Recarregar a comparação
                          </Button>
                        ),
                      }
                    : {})}
                >
                  {recusa.texto}
                </Alert>
              )}
              <div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Cartao qual="permanece" lado={previa.principal} />
                  <Cartao qual="absorvido" lado={previa.absorvido} />
                </div>
                <Button variante="secundaria" tamanho="compacto" className="mt-2" disabled={enviando} onClick={inverter}>
                  <ArrowLeftRight aria-hidden="true" focusable="false" size={14} />
                  Inverter
                </Button>
              </div>

              <section aria-labelledby={`${idBase}-final`}>
                <h3 id={`${idBase}-final`} className="etiqueta m-0 mb-2 text-texto-fraco">
                  Como o cadastro vai ficar
                </h3>
                <div className="flex flex-col gap-3">
                  {CAMPOS.map(({ campo, rotulo }) => {
                    const a = valorDe(previa.principal.pessoa, campo, municipio);
                    const b = valorDe(previa.absorvido.pessoa, campo, municipio);
                    if (a === null && b === null) {
                      if (campo !== "bairro" || (!previa.principal.pessoa.bairro && !previa.absorvido.pessoa.bairro)) return null;
                      return (
                        <div key={campo} data-campo={campo}>
                          <p className="m-0 text-xs text-texto-fraco">{rotulo}</p>
                          <p className="m-0 text-sm text-texto">Fica em branco: o bairro informado é de outro município.</p>
                        </div>
                      );
                    }
                    if (a !== null && b !== null && a !== b) {
                      const juntas = a.length + 2 + b.length;
                      const escolhido = escolhas[campo] ?? "principal";
                      const escolher = (lado: LadoDoCampo) => {
                        setEscolhas((e) => ({ ...e, [campo]: lado }));
                        setConfirmando(false);
                      };
                      return (
                        <fieldset key={campo} data-campo={campo} className="m-0 min-w-0 border-0 p-0">
                          <legend className="mb-1 p-0 text-xs text-texto-fraco">{rotulo}: escolha o que fica</legend>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <Opcao nome={`${idBase}-${campo}`} valor="principal" marcado={escolhido === "principal"} aoMarcar={escolher} desabilitado={enviando} origem="Do que permanece">
                              {exibir(campo, a)}
                            </Opcao>
                            <Opcao nome={`${idBase}-${campo}`} valor="absorvido" marcado={escolhido === "absorvido"} aoMarcar={escolher} desabilitado={enviando} origem="Do absorvido">
                              {exibir(campo, b)}
                            </Opcao>
                            {campo === "observacao" && (
                              <Opcao
                                nome={`${idBase}-${campo}`}
                                valor="ambas"
                                marcado={escolhido === "ambas"}
                                aoMarcar={escolher}
                                desabilitado={enviando || juntas > MAX_OBSERVACAO}
                                origem="Juntar as duas"
                              >
                                {juntas > MAX_OBSERVACAO
                                  ? `Juntas passam de ${MAX_OBSERVACAO} caracteres.`
                                  : "A do que permanece, seguida da outra."}
                              </Opcao>
                            )}
                          </div>
                          {(campo === "telefone" || campo === "email") && (
                            <GuardarContato
                              campo={campo}
                              valor={descartado(campo) as string}
                              marcado={autorizado(campo)}
                              desabilitado={enviando}
                              aoMudar={(marcado) => {
                                setGuardar(({ [campo]: _antes, ...resto }) =>
                                  marcado ? { ...resto, [campo]: descartado(campo) as string } : resto,
                                );
                                setConfirmando(false);
                              }}
                            />
                          )}
                        </fieldset>
                      );
                    }
                    return (
                      <div key={campo} data-campo={campo}>
                        <p className="m-0 text-xs text-texto-fraco">{rotulo}</p>
                        <p className="m-0 text-sm break-words whitespace-pre-wrap text-texto">
                          {exibir(campo, (a ?? b) as string)}
                          {a === null && <span className="text-xs text-texto-fraco"> (vem do cadastro absorvido)</span>}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </section>

              <Resumo previa={previa} descartaContato={descartado("telefone") !== null || descartado("email") !== null} />
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

function Cartao({ qual, lado }: { qual: "permanece" | "absorvido"; lado: LadoDaMesclagem }) {
  const p = lado.pessoa;
  const fica = qual === "permanece";
  return (
    <section
      data-lado={qual}
      aria-label={fica ? "Cadastro que permanece" : "Cadastro que será absorvido"}
      className={cn("min-w-0 rounded-painel border bg-cartao p-3 text-sm text-texto", fica ? "border-sucesso" : "border-borda-campo")}
    >
      <Badge variante={fica ? "sucesso" : "neutro"}>{fica ? "Permanece" : "Será absorvido"}</Badge>
      <p className="m-0 mt-2 font-semibold break-words">{p.nome ?? "Sem nome"}</p>
      <p className="m-0 tabular-nums">{p.contato.telefone ?? "Sem telefone"}</p>
      <p className="m-0 break-all">{p.contato.email ?? "Sem e-mail"}</p>
      <p className="m-0 mt-1 text-xs text-texto-fraco tabular-nums">
        {contar(p.total_protocolos, "protocolo", "protocolos")} · na base desde {dataCurta(p.criado_em)}
      </p>
    </section>
  );
}

interface OpcaoProps {
  nome: string;
  valor: LadoDoCampo;
  marcado: boolean;
  aoMarcar: (valor: LadoDoCampo) => void;
  origem: string;
  desabilitado?: boolean;
  children: ReactNode;
}

function Opcao({ nome, valor, marcado, aoMarcar, origem, desabilitado = false, children }: OpcaoProps) {
  return (
    <label
      className={cn(
        "flex min-w-0 items-start gap-2 rounded-campo border px-3 py-2 text-sm text-texto",
        marcado ? "border-primaria bg-selecao" : "border-borda-campo bg-superficie",
        desabilitado ? "cursor-not-allowed opacity-60" : "cursor-pointer",
      )}
    >
      <input
        type="radio"
        name={nome}
        value={valor}
        checked={marcado}
        disabled={desabilitado}
        onChange={() => aoMarcar(valor)}
        className="mt-1 shrink-0 accent-primaria"
      />
      <span className="min-w-0">
        <span className="block text-xs text-texto-fraco">{origem}</span>
        <span className="block break-words whitespace-pre-wrap">{children}</span>
      </span>
    </label>
  );
}

interface GuardarContatoProps {
  campo: Contato;
  /** O telefone ou e-mail que vai ser descartado. */
  valor: string;
  marcado: boolean;
  desabilitado: boolean;
  aoMudar: (marcado: boolean) => void;
}

function GuardarContato({ campo, valor, marcado, desabilitado, aoMudar }: GuardarContatoProps) {
  const idDica = useId();
  return (
    <div className="mt-2">
      <label className={cn("flex min-w-0 items-start gap-2 text-sm text-texto", desabilitado ? "cursor-not-allowed opacity-60" : "cursor-pointer")}>
        <input
          type="checkbox"
          data-guardar={campo}
          checked={marcado}
          disabled={desabilitado}
          aria-describedby={idDica}
          onChange={(e) => aoMudar(e.target.checked)}
          className="caixa-marca mt-0.5 shrink-0"
        />
        <span className="min-w-0 break-words">
          Guardar o {campo === "telefone" ? "telefone" : "e-mail"} descartado (<span className="tabular-nums">{valor}</span>) como
          contato antigo deste cadastro: novas mensagens nesse contato continuarão caindo aqui.
        </span>
      </label>
      <p id={idDica} className="m-0 mt-1 pl-6 text-xs text-texto-fraco">
        Desmarcado, {campo === "telefone" ? "o número" : "o e-mail"} fica livre para outro cadastro (o certo quando foi digitado
        errado).
      </p>
    </div>
  );
}

/** O que se une sozinho: nada aqui é escolha. */
function Resumo({ previa, descartaContato }: { previa: PreviaMesclagem; descartaContato: boolean }) {
  const { principal, absorvido } = previa;
  const grupos = [...new Set([...principal.grupos, ...absorvido.grupos].map((g) => g.nome))];
  const soUmArquivado = (principal.pessoa.situacao === "arquivado") !== (absorvido.pessoa.situacao === "arquivado");
  return (
    <section data-resumo="" className="rounded-campo border border-borda border-l-4 border-l-primaria bg-superficie px-3 py-2 text-sm text-texto">
      <p className="m-0 font-semibold">Depois de mesclar</p>
      <ul className="m-0 mt-1 list-disc pl-5">
        <li className="tabular-nums">{contar(previa.protocolos, "protocolo", "protocolos")} no mesmo cadastro.</li>
        <li className="break-words">Etiquetas: {previa.etiquetas.length === 0 ? "nenhuma" : previa.etiquetas.join(", ")}.</li>
        {grupos.length > 0 && <li className="break-words">Grupos: {grupos.join(", ")}.</li>}
        {absorvido.conversas > 0 && (
          <li>{contar(absorvido.conversas, "conversa", "conversas")} do Disk30 passa{absorvido.conversas === 1 ? "" : "m"} para este cadastro.</li>
        )}
        {soUmArquivado && <li>O cadastro fica ativo: só um dos dois estava arquivado.</li>}
        <li>
          O absorvido sai das listas.
          {descartaContato && " Telefone ou e-mail descartado só continua levando a este cadastro se você marcar para guardar."}
        </li>
      </ul>
    </section>
  );
}
