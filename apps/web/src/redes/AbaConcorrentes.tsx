import { Plus } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Textarea, descritoPor } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { SegmentedControl } from "../components/ui/segmented-control";
import { useAvisos } from "../components/ui/toast";
import { NOME_REDE, REDES, type Rede } from "./api";
import { BG_REDE, FILL_REDE, compacto, dataBr, dataHoraBr, exato, mensagemInteligencia, pctComSinal } from "./formato";
import { PERIODOS_COMPARATIVO, type ClienteInteligencia, type Comparativo, type ItemComparativo, type PeriodoComparativo } from "./inteligencia";
import { Dica } from "../components/ui/Dica";

export const TEXTO_SEM_CONCORRENTES = "Nenhum concorrente cadastrado ainda. Os números só aparecem depois da primeira coleta real.";
const ROTULO_PERIODO = (p: PeriodoComparativo): string => (p === "todos" ? "Todo o histórico" : `${p} dias`);
const SEM_DADO = "—";

const numero = (n: number | null): string => (n === null ? SEM_DADO : compacto(n));

/** Barras de seguidores (SVG com tokens): a largura é a razão sobre o maior valor informado, nada além disso. */
export function BarrasDeSeguidores({ itens }: { itens: ItemComparativo[] }) {
  const comDado = itens.filter((i) => i.seguidores.atual !== null);
  const maior = Math.max(1, ...comDado.map((i) => i.seguidores.atual ?? 0));
  if (comDado.length === 0) return null;
  return (
    <figure className="m-0 space-y-2" data-barras-seguidores>
      <figcaption className="etiqueta text-texto-fraco">Seguidores atuais</figcaption>
      <ul className="m-0 list-none space-y-2 p-0">
        {comDado.map((i) => {
          const valor = i.seguidores.atual ?? 0;
          return (
            <li key={i.id} className="grid grid-cols-[minmax(7rem,12rem)_1fr_auto] items-center gap-3 text-sm">
              <span className="truncate text-texto">
                {i.nome} <span className="text-texto-fraco">({NOME_REDE[i.rede]})</span>
              </span>
              <svg role="img" aria-label={`${i.nome} no ${NOME_REDE[i.rede]}: ${exato(valor)} seguidores`} viewBox="0 0 100 8" preserveAspectRatio="none" className="h-2 w-full overflow-hidden rounded-pilula bg-trilho">
                <rect x="0" y="0" height="8" width={(valor / maior) * 100} className={i.origem === "mandato" ? "fill-primaria" : FILL_REDE[i.rede]} />
              </svg>
              <Dica content={exato(valor)} focavel>
                <span className="tabular-nums text-texto">
                  {compacto(valor)}
                </span>
              </Dica>
            </li>
          );
        })}
      </ul>
    </figure>
  );
}

function Variacao({ item }: { item: ItemComparativo }) {
  const v = item.seguidores.variacao_pct;
  if (v === null) return <span className="text-texto-fraco">{SEM_DADO}</span>;
  return (
    <Dica content={item.seguidores.variacao === null ? undefined : `${item.seguidores.variacao > 0 ? "+" : ""}${exato(item.seguidores.variacao)} seguidores`} focavel>
      <span className="tabular-nums">
        {pctComSinal(v)}
      </span>
    </Dica>
  );
}

export function TabelaComparativa({ itens }: { itens: ItemComparativo[] }) {
  return (
    <div className="overflow-x-auto rounded-painel border border-borda">
      <table className="w-full min-w-[44rem] border-collapse text-left text-sm" data-comparativo>
        <caption className="sr-only">Comparativo entre o mandato e os concorrentes</caption>
        <thead className="bg-trilho text-texto-fraco">
          <tr>
            {["Perfil", "Rede", "Seguidores", "Variação", "Visualizações", "Interações", "Publicações", "Último dado"].map((c) => (
              <th key={c} scope="col" className="etiqueta px-3 py-2 font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {itens.map((i) => (
            <tr key={`${i.origem}-${i.id}`} className="border-t border-borda" data-origem={i.origem}>
              <th scope="row" className="px-3 py-2 font-medium text-texto">
                <span className="flex flex-wrap items-center gap-2">
                  {i.nome}
                  {i.origem === "mandato" && <Badge variante="destaque">Mandato</Badge>}
                </span>
                <span className="block text-xs font-normal text-texto-fraco">
                  @{i.handle}
                  {i.partido_ou_cargo !== null && ` · ${i.partido_ou_cargo}`}
                </span>
              </th>
              <td className="px-3 py-2">
                <span className="inline-flex items-center gap-2">
                  <span aria-hidden="true" className={`inline-block size-2 rounded-pilula ${BG_REDE[i.rede]}`} />
                  {NOME_REDE[i.rede]}
                </span>
              </td>
              <td className="px-3 py-2 tabular-nums">
                <Dica content={i.seguidores.atual === null ? "Sem coleta" : exato(i.seguidores.atual)} focavel>
                <span>{numero(i.seguidores.atual)}</span>
                </Dica>
              </td>
              <td className="px-3 py-2">
                <Variacao item={i} />
              </td>
              <td className="px-3 py-2 tabular-nums">
                <Dica content={i.visualizacoes === null ? "Sem coleta" : exato(i.visualizacoes)} focavel>
                <span>{numero(i.visualizacoes)}</span>
                </Dica>
              </td>
              <td className="px-3 py-2 tabular-nums">
                <Dica content={i.interacoes === null ? "Sem coleta" : exato(i.interacoes)} focavel>
                <span>{numero(i.interacoes)}</span>
                </Dica>
              </td>
              <td className="px-3 py-2 tabular-nums">{i.publicacoes === null ? SEM_DADO : exato(i.publicacoes)}</td>
              <td className="px-3 py-2 tabular-nums text-texto-fraco">{i.ultimo_dia === null ? "sem coleta" : dataBr(`${i.ultimo_dia}T12:00:00Z`)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NovoConcorrente({ aberto, aoFechar, cliente, aoCriar }: { aberto: boolean; aoFechar: () => void; cliente: ClienteInteligencia; aoCriar: () => void }) {
  const base = useId();
  const { avisar } = useAvisos();
  const [nome, setNome] = useState("");
  const [cargo, setCargo] = useState("");
  const [rede, setRede] = useState<Rede>("instagram");
  const [handle, setHandle] = useState("");
  const [url, setUrl] = useState("");
  const [notas, setNotas] = useState("");
  const [erros, setErros] = useState<Record<string, string | undefined>>({});
  const [falha, setFalha] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const id = (n: string) => `${base}-${n}`;

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const novos: Record<string, string> = {};
    const h = handle.trim().replace(/^@/, "");
    if (nome.trim() === "") novos.nome = "Informe o nome.";
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(h)) novos.handle = "Informe o @ do perfil (letras, números, ponto, hífen e sublinhado).";
    if (url.trim() !== "" && !/^https:\/\/\S+$/.test(url.trim())) novos.url = "O link precisa começar com https://.";
    setErros(novos);
    setFalha(null);
    if (Object.keys(novos).length > 0) return;
    setEnviando(true);
    const r = await cliente.criarConcorrente({
      nome: nome.trim(),
      rede,
      handle: h,
      ...(cargo.trim() !== "" ? { partido_ou_cargo: cargo.trim() } : {}),
      ...(url.trim() !== "" ? { url_perfil: url.trim() } : {}),
      ...(notas.trim() !== "" ? { notas: notas.trim() } : {}),
    });
    setEnviando(false);
    if (!r.ok) {
      setFalha(r.status === 409 ? "Este perfil já está cadastrado." : mensagemInteligencia(r));
      return;
    }
    avisar(`${r.dados.nome} entrou na lista de concorrentes. Os números chegam na próxima coleta.`, "sucesso");
    setNome("");
    setCargo("");
    setHandle("");
    setUrl("");
    setNotas("");
    aoCriar();
    aoFechar();
  };

  return (
    <Dialog
      aberto={aberto}
      aoFechar={aoFechar}
      titulo="Adicionar concorrente"
      sobretitulo="Inteligência de redes"
      rodape={
        <>
          <Button variante="fantasma" onClick={aoFechar}>Cancelar</Button>
          <Button variante="primaria" type="submit" form={id("form")} disabled={enviando}>
            {enviando ? "Adicionando…" : "Adicionar"}
          </Button>
        </>
      }
    >
      {falha !== null && <Alert variante="perigo">{falha}</Alert>}
      <form id={id("form")} onSubmit={(e) => void enviar(e)} noValidate>
        <Campo id={id("nome")} rotulo="Nome" erro={erros.nome}>
          <Input id={id("nome")} maxLength={120} value={nome} onChange={(e) => setNome(e.target.value)} aria-invalid={erros.nome !== undefined} aria-describedby={descritoPor(id("nome"), erros.nome)} />
        </Campo>
        <Campo id={id("cargo")} rotulo="Partido ou cargo (opcional)">
          <Input id={id("cargo")} maxLength={120} value={cargo} onChange={(e) => setCargo(e.target.value)} />
        </Campo>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          <Campo id={id("rede")} rotulo="Rede">
            <Seletor id={id("rede")} value={rede} aoMudar={(escolha) => setRede(escolha as Rede)}>
              {REDES.map((r) => (
                <option key={r} value={r}>{NOME_REDE[r]}</option>
              ))}
            </Seletor>
          </Campo>
          <Campo id={id("handle")} rotulo="@ do perfil" erro={erros.handle}>
            <Input id={id("handle")} autoComplete="off" value={handle} onChange={(e) => setHandle(e.target.value)} aria-invalid={erros.handle !== undefined} aria-describedby={descritoPor(id("handle"), erros.handle)} />
          </Campo>
        </div>
        <Campo id={id("url")} rotulo="Link do perfil (opcional)" erro={erros.url} dica="Precisa começar com https://">
          <Input id={id("url")} type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} aria-invalid={erros.url !== undefined} aria-describedby={descritoPor(id("url"), erros.url, "x")} />
        </Campo>
        <Campo id={id("notas")} rotulo="Notas (opcional)">
          <Textarea id={id("notas")} maxLength={1000} value={notas} onChange={(e) => setNotas(e.target.value)} />
        </Campo>
      </form>
    </Dialog>
  );
}

export function AbaConcorrentes({ cliente }: { cliente: ClienteInteligencia }) {
  const [dias, setDias] = useState<PeriodoComparativo>("30");
  const [dados, setDados] = useState<Comparativo | null>(null);
  const [podeEscrever, setPodeEscrever] = useState(false);
  const [falha, setFalha] = useState<{ status: number; codigo: string } | null>(null);
  const [adicionando, setAdicionando] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const sequencia = useRef(0);

  useEffect(() => {
    const controle = new AbortController();
    const minha = ++sequencia.current;
    void Promise.all([cliente.comparativo(dias, controle.signal), cliente.concorrentes(controle.signal)]).then(([c, l]) => {
      if (controle.signal.aborted || minha !== sequencia.current) return;
      if (!c.ok) return setFalha(c);
      setFalha(null);
      setDados(c.dados);
      if (l.ok) setPodeEscrever(l.dados.pode_escrever);
    });
    return () => controle.abort();
  }, [cliente, dias, tentativa]);

  const recarregar = useCallback(() => setTentativa((n) => n + 1), []);
  const itens = useMemo(() => dados?.itens ?? [], [dados]);
  const semConcorrente = dados !== null && !itens.some((i) => i.origem === "concorrente");
  const semNenhumNumero = dados !== null && itens.every((i) => i.seguidores.atual === null && i.visualizacoes === null && i.interacoes === null);

  return (
    <div className="space-y-5" data-aba="concorrentes">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="m-0 font-display text-xl font-bold text-texto">Concorrentes</h2>
          <p className="m-0 mt-1 text-sm text-texto-fraco">
            {dados?.ultima_coleta ? `Última coleta automática: ${dataHoraBr(dados.ultima_coleta)}` : "Nenhuma coleta automática registrada ainda."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl<PeriodoComparativo>
            rotulo="Período do comparativo"
            valor={dias}
            aoMudar={setDias}
            opcoes={PERIODOS_COMPARATIVO.map((p) => ({ valor: p, rotulo: ROTULO_PERIODO(p) }))}
          />
          {podeEscrever && (
            <Button variante="primaria" onClick={() => setAdicionando(true)}>
              <Plus aria-hidden="true" focusable="false" size={16} />
              Adicionar concorrente
            </Button>
          )}
        </div>
      </header>

      {falha !== null && (
        <Alert variante="perigo" acoes={<Button variante="secundaria" tamanho="compacto" onClick={recarregar}>Tentar de novo</Button>}>
          {mensagemInteligencia(falha)}
        </Alert>
      )}
      {dados === null && falha === null && (
        <div aria-busy="true" className="space-y-3">
          <Esqueleto className="h-40 w-full" />
        </div>
      )}
      {dados !== null && (
        <>
          {semConcorrente && (
            <Alert variante="neutro">
              <span data-vazio-concorrentes>{TEXTO_SEM_CONCORRENTES}</span>
            </Alert>
          )}
          {!semConcorrente && semNenhumNumero && (
            <Alert variante="neutro">
              <span data-vazio-concorrentes>Concorrentes cadastrados, mas ainda sem números coletados.</span>
            </Alert>
          )}
          {itens.length > 0 && <TabelaComparativa itens={itens} />}
          <BarrasDeSeguidores itens={itens} />
        </>
      )}
      <NovoConcorrente aberto={adicionando} aoFechar={() => setAdicionando(false)} cliente={cliente} aoCriar={recarregar} />
    </div>
  );
}
