import { Copy, ExternalLink, Search } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Textarea } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { SegmentedControl } from "../components/ui/segmented-control";
import { useAvisos } from "../components/ui/toast";
import { NOME_REDE, REDES, type Rede } from "./api";
import { BG_REDE, compacto, dataBr, duracao, ehLinkSeguro, exato, mensagemInteligencia, partirMarcas, pct } from "./formato";
import {
  FORMATOS_ROTEIRO,
  NOME_FORMATO_ROTEIRO,
  type ClienteInteligencia,
  type FiltrosVideos,
  type FormatoRoteiro,
  type ListaVideos,
  type Padroes,
  type Video,
  type VideoDetalhe,
} from "./inteligencia";
import { Dica } from "../components/ui/Dica";

export const TEXTO_SEM_VIDEOS = "Nenhum vídeo no acervo ainda. Eles entram pela coleta automática ou pelo cadastro manual.";
const NOME_TRANSCRICAO = { pendente: "Transcrição pendente", pronta: "Transcrição pronta", indisponivel: "Sem legenda" } as const;
const SEM_DADO = "—";

/** Trecho da busca: o servidor marca o que casou com ⟦ ⟧ e aqui vira <mark> (texto puro, nunca HTML). */
export function TrechoMarcado({ texto, marcas }: { texto: string; marcas: [string, string] }) {
  return (
    <>
      {partirMarcas(texto, marcas[0], marcas[1]).map((p, i) =>
        p.destaque ? (
          <mark key={i} className="rounded-sm bg-destaque px-0.5 text-sobre-destaque">
            {p.texto}
          </mark>
        ) : (
          <span key={i}>{p.texto}</span>
        ),
      )}
    </>
  );
}

function CartoesDePadroes({ padroes }: { padroes: Padroes }) {
  const { cobertura: c } = padroes;
  if (c.total === 0) return null;
  const melhor = padroes.por_formato[0];
  return (
    <section aria-label="Padrões do acervo" className="grid grid-cols-1 gap-3 min-[560px]:grid-cols-2 lg:grid-cols-4" data-padroes>
      <div className="rounded-painel border border-borda bg-superficie p-4">
        <p className="etiqueta m-0 text-texto-fraco">Melhor formato</p>
        {melhor === undefined ? (
          <p className="m-0 mt-1 text-sm text-texto-fraco">Classifique o formato dos vídeos para ver.</p>
        ) : (
          <>
            <p className="m-0 mt-1 text-lg font-semibold text-texto">{NOME_FORMATO_ROTEIRO[melhor.formato]}</p>
            <p className="m-0 text-sm text-texto-fraco tabular-nums">
              média de {melhor.media_visualizacoes === null ? SEM_DADO : compacto(melhor.media_visualizacoes)} views · {melhor.videos} {melhor.videos === 1 ? "vídeo" : "vídeos"}
            </p>
          </>
        )}
      </div>
      <div className="rounded-painel border border-borda bg-superficie p-4">
        <p className="etiqueta m-0 text-texto-fraco">Duração dos 10 mais vistos</p>
        <p className="m-0 mt-1 text-lg font-semibold text-texto tabular-nums">
          {padroes.duracao_top.media_segundos === null ? SEM_DADO : duracao(padroes.duracao_top.media_segundos)}
        </p>
        <p className="m-0 text-sm text-texto-fraco">média de {padroes.duracao_top.videos} vídeos com duração e views</p>
      </div>
      <div className="rounded-painel border border-borda bg-superficie p-4">
        <p className="etiqueta m-0 text-texto-fraco">Temas mais frequentes</p>
        {padroes.temas.length === 0 ? (
          <p className="m-0 mt-1 text-sm text-texto-fraco">Nenhum tema registrado ainda.</p>
        ) : (
          <ul className="m-0 mt-1 list-none space-y-0.5 p-0 text-sm text-texto">
            {padroes.temas.slice(0, 4).map((t) => (
              <li key={t.tema} className="flex justify-between gap-2">
                <span className="truncate">{t.tema}</span>
                <span className="tabular-nums text-texto-fraco">{t.videos}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="rounded-painel border border-borda bg-superficie p-4">
        <p className="etiqueta m-0 text-texto-fraco">Cobertura dos dados</p>
        <p className="m-0 mt-1 text-lg font-semibold text-texto tabular-nums">{c.total} vídeos</p>
        <p className="m-0 text-sm text-texto-fraco tabular-nums">
          {c.com_transcricao} com transcrição · {c.com_views} com views · {c.classificados} classificados
        </p>
      </div>
      {padroes.ganchos.length > 0 && (
        <div className="rounded-painel border border-borda bg-superficie p-4 min-[560px]:col-span-2 lg:col-span-4">
          <p className="etiqueta m-0 text-texto-fraco">Ganchos dos vídeos mais vistos</p>
          <ol className="m-0 mt-1 list-decimal space-y-0.5 pl-5 text-sm text-texto">
            {padroes.ganchos.slice(0, 3).map((g) => (
              <li key={g.id}>
                “{g.gancho_abertura}” <span className="text-texto-fraco tabular-nums">({compacto(g.visualizacoes)} views)</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

function CartaoDeVideo({ v, marcas, aoAbrir }: { v: Video; marcas: [string, string]; aoAbrir: () => void }) {
  return (
    <li className="list-none rounded-painel border border-borda bg-superficie p-4" data-video={v.id}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-texto-fraco">
        <span aria-hidden="true" className={`inline-block size-2 rounded-pilula ${BG_REDE[v.rede]}`} />
        <span>{NOME_REDE[v.rede]}</span>
        {v.do_mandato ? <Badge variante="destaque">Mandato</Badge> : <Badge>@{v.concorrente_handle ?? v.concorrente_nome ?? "concorrente"}</Badge>}
        {v.formato_roteiro !== null && <Badge>{NOME_FORMATO_ROTEIRO[v.formato_roteiro]}</Badge>}
        <Badge variante={v.transcricao_status === "pronta" ? "sucesso" : "neutro"}>{NOME_TRANSCRICAO[v.transcricao_status]}</Badge>
        {v.publicado_em !== null && <span className="tabular-nums">{dataBr(v.publicado_em)}</span>}
      </div>
      <h3 className="m-0 mt-2 text-base font-semibold text-texto">{v.titulo}</h3>
      {v.trecho != null && v.trecho !== "" && (
        <p className="m-0 mt-1 text-sm text-texto-fraco" data-trecho>
          <TrechoMarcado texto={v.trecho} marcas={marcas} />
        </p>
      )}
      <dl className="m-0 mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {[
          ["Views", v.visualizacoes === null ? SEM_DADO : compacto(v.visualizacoes), v.visualizacoes === null ? undefined : exato(v.visualizacoes)],
          ["Engajamento", v.engajamento === null ? SEM_DADO : pct(v.engajamento), undefined],
          ["Duração", v.duracao_segundos === null ? SEM_DADO : duracao(v.duracao_segundos), undefined],
        ].map(([rotulo, valor, titulo]) => (
          <div key={rotulo} className="flex gap-1.5">
            <dt className="text-texto-fraco">{rotulo}</dt>
            <dd className="m-0 tabular-nums text-texto">
              <Dica content={titulo} focavel>
                <span>{valor}</span>
              </Dica>
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-3">
        <Button variante="secundaria" tamanho="compacto" onClick={aoAbrir} aria-label={`Abrir detalhes de ${v.titulo}`}>
          Abrir
        </Button>
      </div>
    </li>
  );
}

function GavetaDoVideo({ id, cliente, aoFechar, aoSalvar }: { id: string; cliente: ClienteInteligencia; aoFechar: () => void; aoSalvar: () => void }) {
  const base = useId();
  const { avisar } = useAvisos();
  const [video, setVideo] = useState<VideoDetalhe | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [gancho, setGancho] = useState("");
  const [tema, setTema] = useState("");
  const [formato, setFormato] = useState<FormatoRoteiro | "">("");
  const [notas, setNotas] = useState("");
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    let vivo = true;
    void cliente.video(id).then((r) => {
      if (!vivo) return;
      if (!r.ok) return setFalha(mensagemInteligencia(r));
      setVideo(r.dados);
      setGancho(r.dados.gancho_abertura ?? "");
      setTema(r.dados.tema_principal ?? "");
      setFormato(r.dados.formato_roteiro ?? "");
      setNotas(r.dados.notas_roteiro ?? "");
    });
    return () => {
      vivo = false;
    };
  }, [cliente, id]);

  const copiar = async () => {
    if (video?.transcricao_texto == null) return;
    try {
      await navigator.clipboard.writeText(video.transcricao_texto);
      avisar("Transcrição copiada.", "sucesso");
    } catch {
      avisar("Não foi possível copiar. Selecione o texto e copie à mão.", "erro");
    }
  };

  const salvar = async (e: FormEvent) => {
    e.preventDefault();
    setSalvando(true);
    setFalha(null);
    const r = await cliente.editarVideo(id, {
      gancho_abertura: gancho.trim() === "" ? null : gancho.trim(),
      tema_principal: tema.trim() === "" ? null : tema.trim(),
      formato_roteiro: formato === "" ? null : formato,
      notas_roteiro: notas.trim() === "" ? null : notas.trim(),
    });
    setSalvando(false);
    if (!r.ok) return setFalha(mensagemInteligencia(r));
    avisar("Anotações do vídeo salvas.", "sucesso");
    aoSalvar();
  };

  const idc = (n: string) => `${base}-${n}`;
  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      variante="gaveta"
      titulo={video?.titulo ?? "Detalhe do vídeo"}
      sobretitulo="Vídeos & Roteiros"
      rodape={
        <>
          <Button variante="fantasma" onClick={aoFechar}>Fechar</Button>
          {video?.pode_escrever === true && (
            <Button variante="primaria" type="submit" form={idc("form")} disabled={salvando}>
              {salvando ? "Salvando…" : "Salvar anotações"}
            </Button>
          )}
        </>
      }
    >
      {falha !== null && <Alert variante="perigo">{falha}</Alert>}
      {video === null && falha === null && <Esqueleto className="h-48 w-full" />}
      {video !== null && (
        <div className="space-y-5" data-gaveta-video>
          <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-texto-fraco">
            <span aria-hidden="true" className={`inline-block size-2 rounded-pilula ${BG_REDE[video.rede]}`} />
            {NOME_REDE[video.rede]}
            {video.publicado_em !== null && <span className="tabular-nums">· {dataBr(video.publicado_em)}</span>}
            {ehLinkSeguro(video.url_externa) && (
              <a href={video.url_externa} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-link underline">
                Abrir original <ExternalLink aria-hidden="true" focusable="false" size={14} />
              </a>
            )}
          </p>
          <blockquote className="m-0 border-l-4 border-destaque bg-canvas px-4 py-3" data-gancho>
            <p className="etiqueta m-0 text-texto-fraco">Gancho de abertura</p>
            <p className="m-0 mt-1 text-base font-semibold text-texto">
              {video.gancho_abertura ?? "Ainda sem gancho registrado."}
            </p>
          </blockquote>
          <section aria-label="Transcrição">
            <div className="flex items-center justify-between gap-2">
              <h3 className="m-0 text-base font-semibold text-texto">Transcrição</h3>
              {video.transcricao_texto !== null && (
                <Button variante="secundaria" tamanho="compacto" onClick={() => void copiar()}>
                  <Copy aria-hidden="true" focusable="false" size={14} />
                  Copiar transcrição
                </Button>
              )}
            </div>
            {video.transcricao_texto === null ? (
              <p className="m-0 mt-2 text-sm text-texto-fraco">{NOME_TRANSCRICAO[video.transcricao_status]}. Nada foi inventado: sem legenda, sem texto.</p>
            ) : (
              <pre className="m-0 mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap rounded-painel border border-borda bg-canvas p-3 font-sans text-sm text-texto" data-transcricao>
                {video.transcricao_texto}
              </pre>
            )}
          </section>
          {video.pode_escrever ? (
            <form id={idc("form")} onSubmit={(e) => void salvar(e)} noValidate>
              <Campo id={idc("gancho")} rotulo="Gancho de abertura">
                <Textarea id={idc("gancho")} maxLength={1000} rows={2} value={gancho} onChange={(e) => setGancho(e.target.value)} />
              </Campo>
              <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
                <Campo id={idc("tema")} rotulo="Tema principal">
                  <Input id={idc("tema")} maxLength={120} value={tema} onChange={(e) => setTema(e.target.value)} />
                </Campo>
                <Campo id={idc("formato")} rotulo="Formato do roteiro">
                  <Seletor id={idc("formato")} value={formato} aoMudar={(escolha) => setFormato(escolha as FormatoRoteiro | "")}>
                    <option value="">Sem classificação</option>
                    {FORMATOS_ROTEIRO.map((f) => (
                      <option key={f} value={f}>{NOME_FORMATO_ROTEIRO[f]}</option>
                    ))}
                  </Seletor>
                </Campo>
              </div>
              <Campo id={idc("notas")} rotulo="Notas do roteiro">
                <Textarea id={idc("notas")} maxLength={4000} rows={4} value={notas} onChange={(e) => setNotas(e.target.value)} />
              </Campo>
            </form>
          ) : (
            video.notas_roteiro !== null && <p className="m-0 whitespace-pre-wrap text-sm text-texto">{video.notas_roteiro}</p>
          )}
        </div>
      )}
    </Dialog>
  );
}

export function AbaVideos({ cliente }: { cliente: ClienteInteligencia }) {
  const base = useId();
  const [origem, setOrigem] = useState<NonNullable<FiltrosVideos["origem"]>>("todos");
  const [rede, setRede] = useState<Rede | "todas">("todas");
  const [formato, setFormato] = useState<FormatoRoteiro | "todos">("todos");
  const [ordem, setOrdem] = useState<NonNullable<FiltrosVideos["ordem"]>>("recentes");
  const [digitado, setDigitado] = useState("");
  const [busca, setBusca] = useState("");
  const [lista, setLista] = useState<ListaVideos | null>(null);
  const [padroes, setPadroes] = useState<Padroes | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [aberto, setAberto] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const sequencia = useRef(0);

  useEffect(() => {
    const controle = new AbortController();
    const minha = ++sequencia.current;
    void Promise.all([cliente.videos({ origem, rede, formato, ordem, q: busca }, controle.signal), cliente.padroes(origem, controle.signal)]).then(([l, p]) => {
      if (controle.signal.aborted || minha !== sequencia.current) return;
      if (!l.ok) return setFalha(mensagemInteligencia(l));
      setFalha(null);
      setLista(l.dados);
      if (p.ok) setPadroes(p.dados);
    });
    return () => controle.abort();
  }, [cliente, origem, rede, formato, ordem, busca, tentativa]);

  const recarregar = useCallback(() => setTentativa((n) => n + 1), []);
  const buscar = (e: FormEvent) => {
    e.preventDefault();
    setBusca(digitado.trim());
  };

  return (
    <div className="space-y-5" data-aba="videos">
      <header>
        <h2 className="m-0 font-display text-xl font-bold text-texto">Vídeos &amp; Roteiros</h2>
        <p className="m-0 mt-1 text-sm text-texto-fraco">Acervo permanente de vídeos e transcrições do mandato e dos concorrentes.</p>
      </header>

      {padroes !== null && <CartoesDePadroes padroes={padroes} />}

      <form role="search" aria-label="Buscar nos vídeos" onSubmit={buscar} className="flex flex-wrap items-end gap-3">
        <div className="min-w-[14rem] flex-1">
          <label htmlFor={`${base}-q`} className="etiqueta mb-1 block text-texto-fraco">Buscar nas transcrições</label>
          <Input id={`${base}-q`} type="search" value={digitado} placeholder="Ex.: hospital, ônibus, orçamento" onChange={(e) => setDigitado(e.target.value)} />
        </div>
        <Button variante="primaria" type="submit">
          <Search aria-hidden="true" focusable="false" size={16} />
          Buscar
        </Button>
        <div>
          <label htmlFor={`${base}-rede`} className="etiqueta mb-1 block text-texto-fraco">Rede</label>
          <Seletor id={`${base}-rede`} value={rede} aoMudar={(escolha) => setRede(escolha as Rede | "todas")}>
            <option value="todas">Todas</option>
            {REDES.map((r) => (
              <option key={r} value={r}>{NOME_REDE[r]}</option>
            ))}
          </Seletor>
        </div>
        <div>
          <label htmlFor={`${base}-formato`} className="etiqueta mb-1 block text-texto-fraco">Formato</label>
          <Seletor id={`${base}-formato`} value={formato} aoMudar={(escolha) => setFormato(escolha as FormatoRoteiro | "todos")}>
            <option value="todos">Todos</option>
            {FORMATOS_ROTEIRO.map((f) => (
              <option key={f} value={f}>{NOME_FORMATO_ROTEIRO[f]}</option>
            ))}
          </Seletor>
        </div>
        <div>
          <label htmlFor={`${base}-ordem`} className="etiqueta mb-1 block text-texto-fraco">Ordenar por</label>
          <Seletor id={`${base}-ordem`} value={ordem} aoMudar={(escolha) => setOrdem(escolha as typeof ordem)}>
            <option value="recentes">Mais recentes</option>
            <option value="views">Mais vistos</option>
            <option value="engajamento">Maior engajamento</option>
          </Seletor>
        </div>
      </form>
      <SegmentedControl<NonNullable<FiltrosVideos["origem"]>>
        rotulo="Origem dos vídeos"
        valor={origem}
        aoMudar={setOrigem}
        opcoes={[
          { valor: "todos", rotulo: "Todos" },
          { valor: "costenaro", rotulo: "Do mandato" },
          { valor: "concorrentes", rotulo: "Concorrentes" },
        ]}
      />

      {falha !== null && (
        <Alert variante="perigo" acoes={<Button variante="secundaria" tamanho="compacto" onClick={recarregar}>Tentar de novo</Button>}>
          {falha}
        </Alert>
      )}
      {lista === null && falha === null && <Esqueleto className="h-40 w-full" />}
      {lista !== null && (
        <div aria-live="polite">
          {lista.itens.length === 0 ? (
            <Alert variante="neutro">
              <span data-vazio-videos>{busca !== "" || rede !== "todas" || formato !== "todos" || origem !== "todos" ? "Nenhum vídeo encontrado com estes filtros." : TEXTO_SEM_VIDEOS}</span>
            </Alert>
          ) : (
            <>
              <p className="m-0 mb-2 text-sm text-texto-fraco tabular-nums">
                {lista.itens.length < lista.total ? `Mostrando ${lista.itens.length} de ${lista.total} vídeos` : `${lista.total} ${lista.total === 1 ? "vídeo" : "vídeos"}`}
              </p>
              <ul className="m-0 grid grid-cols-1 gap-3 p-0 lg:grid-cols-2">
                {lista.itens.map((v) => (
                  <CartaoDeVideo key={v.id} v={v} marcas={lista.marcas} aoAbrir={() => setAberto(v.id)} />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {aberto !== null && <GavetaDoVideo id={aberto} cliente={cliente} aoFechar={() => setAberto(null)} aoSalvar={recarregar} />}
    </div>
  );
}
