import { Rss, Trash2, Users } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { Interruptor } from "../components/ui/interruptor";
import { Dica } from "../components/ui/Dica";
import { useAvisos } from "../components/ui/toast";
import { mensagemDeErro } from "../mesa/regras";
import { NOME_REDE } from "./api";
import type { ClienteGestao, FonteRadar, Fontes, Perfis } from "./gestao";
import { CATEGORIAS_PAUTA, type CategoriaPauta } from "./inteligencia";

const ROTULO_CATEGORIA: Record<CategoriaPauta, string> = {
  alerj: "ALERJ",
  rj_noticias: "Notícias do RJ",
  saude: "Saúde",
  seguranca: "Segurança",
  transporte: "Transporte",
  orcamento: "Orçamento",
  tendencia: "Tendência",
  outro: "Outro",
};

/** "Gerenciar perfis monitorados": os 4 canais do mandato (handle e nome) e os concorrentes (pausar ou reativar). */
export function GerirPerfisDialogo({ aberto, aoFechar, cliente, aoMudar }: { aberto: boolean; aoFechar: () => void; cliente: ClienteGestao; aoMudar: () => void }) {
  const id = useId();
  const { avisar } = useAvisos();
  const [dados, setDados] = useState<Perfis | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [handles, setHandles] = useState<Record<string, string>>({});

  const carregar = useCallback(async () => {
    const r = await cliente.perfis();
    if (!r.ok) return setFalha(mensagemDeErro(r));
    setFalha(null);
    setDados(r.dados);
    setHandles(Object.fromEntries(r.dados.canais.map((c) => [c.rede, c.handle ?? ""])));
  }, [cliente]);
  useEffect(() => {
    if (aberto) void carregar();
  }, [aberto, carregar]);

  async function salvarCanal(rede: Perfis["canais"][number]) {
    const handle = (handles[rede.rede] ?? "").trim().replace(/^@/, "");
    const r = await cliente.salvarCanal(rede.rede, { handle: handle === "" ? null : handle, nome: rede.nome ?? NOME_REDE[rede.rede], url: rede.url, ativo: rede.ativo });
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    avisar(`${NOME_REDE[rede.rede]} atualizado`);
    await carregar();
    aoMudar();
  }
  async function pausar(idConcorrente: string, ativo: boolean) {
    const r = await cliente.pausarConcorrente(idConcorrente, ativo);
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    await carregar();
    aoMudar();
  }

  return (
    <Dialog aberto={aberto} aoFechar={aoFechar} titulo="Perfis monitorados" sobretitulo="Redes" tamanho="largo" rodape={<Button variante="fantasma" onClick={aoFechar}>Fechar</Button>}>
      {falha !== null && <Alert variante="perigo">{falha}</Alert>}
      {dados === null && falha === null && (
        <Carregando>
          <Esqueleto className="h-32 w-full" />
        </Carregando>
      )}
      {dados !== null && (
        <div className="grid gap-5">
          <section aria-label="Perfis do mandato">
            <h3 className="etiqueta m-0 mb-2 text-texto-fraco">Perfis do mandato</h3>
            <ul className="m-0 grid list-none gap-2 p-0">
              {dados.canais.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 rounded-campo border border-borda-cartao bg-superficie px-3 py-2">
                  <span className="w-24 shrink-0 text-sm font-semibold">{NOME_REDE[c.rede]}</span>
                  <label htmlFor={`${id}-${c.rede}`} className="sr-only">
                    @handle de {NOME_REDE[c.rede]}
                  </label>
                  <Input
                    id={`${id}-${c.rede}`}
                    className="min-w-40 flex-1"
                    placeholder="@handle"
                    maxLength={65}
                    disabled={!dados.pode_escrever}
                    value={handles[c.rede] ?? ""}
                    onChange={(e) => setHandles((h) => ({ ...h, [c.rede]: e.target.value }))}
                  />
                  {dados.pode_escrever && (
                    <Button variante="secundaria" tamanho="compacto" onClick={() => void salvarCanal(c)}>
                      Salvar
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
          <section aria-label="Concorrentes e referências">
            <h3 className="etiqueta m-0 mb-2 flex items-center gap-1.5 text-texto-fraco">
              <Users aria-hidden="true" focusable="false" size={13} />
              Concorrentes e referências
            </h3>
            {dados.concorrentes.length === 0 ? (
              <p className="m-0 text-sm text-texto-fraco">Nenhum concorrente cadastrado. Use “Novo concorrente” na aba Concorrentes.</p>
            ) : (
              <ul className="m-0 grid list-none gap-2 p-0">
                {dados.concorrentes.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-campo border border-borda-cartao bg-superficie px-3 py-2 text-sm">
                    <span className="min-w-0">
                      <strong>{c.nome}</strong>
                      <span className="text-texto-fraco">
                        {" "}
                        · {NOME_REDE[c.rede]} @{c.handle}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      {!c.ativo && <Badge>Pausado</Badge>}
                      {dados.pode_escrever && (
                        <Interruptor checked={c.ativo} onChange={(e) => void pausar(c.id, e.target.checked)}>
                          Monitorar
                        </Interruptor>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="m-0 mt-2 text-xs text-texto-fraco">Pausar mantém o histórico de métricas; nada é apagado.</p>
          </section>
        </div>
      )}
    </Dialog>
  );
}

/** "Gerenciar fontes do Radar": feeds RSS (só https público). Cadastra, troca categoria, pausa e apaga. */
export function GerirFontesDialogo({ aberto, aoFechar, cliente, aoMudar }: { aberto: boolean; aoFechar: () => void; cliente: ClienteGestao; aoMudar: () => void }) {
  const id = useId();
  const { avisar } = useAvisos();
  const [dados, setDados] = useState<Fontes | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [nome, setNome] = useState("");
  const [url, setUrl] = useState("");
  const [categoria, setCategoria] = useState<CategoriaPauta>("outro");
  const [ocupado, setOcupado] = useState(false);

  const carregar = useCallback(async () => {
    const r = await cliente.fontes();
    if (!r.ok) return setFalha(mensagemDeErro(r));
    setFalha(null);
    setDados(r.dados);
  }, [cliente]);
  useEffect(() => {
    if (aberto) void carregar();
  }, [aberto, carregar]);

  async function criar(e: FormEvent) {
    e.preventDefault();
    if (nome.trim() === "" || url.trim() === "" || ocupado) return;
    setOcupado(true);
    const r = await cliente.criarFonte({ nome: nome.trim(), url_rss: url.trim(), categoria });
    setOcupado(false);
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setNome("");
    setUrl("");
    await carregar();
    aoMudar();
  }
  async function alterar(f: FonteRadar, corpo: Partial<{ categoria: CategoriaPauta; ativo: boolean }>) {
    const r = await cliente.editarFonte(f.id, corpo);
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    await carregar();
    aoMudar();
  }
  async function apagar(f: FonteRadar) {
    const r = await cliente.apagarFonte(f.id);
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    await carregar();
    aoMudar();
  }

  return (
    <Dialog aberto={aberto} aoFechar={aoFechar} titulo="Fontes do Radar" sobretitulo="Redes" tamanho="largo" rodape={<Button variante="fantasma" onClick={aoFechar}>Fechar</Button>}>
      {falha !== null && <Alert variante="perigo">{falha}</Alert>}
      {dados === null && falha === null && (
        <Carregando>
          <Esqueleto className="h-32 w-full" />
        </Carregando>
      )}
      {dados !== null && (
        <div className="grid gap-4">
          <ul aria-label="Fontes cadastradas" className="m-0 grid list-none gap-2 p-0">
            {dados.itens.map((f) => (
              <li key={f.id} className="grid gap-1.5 rounded-campo border border-borda-cartao bg-superficie px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2 text-sm font-semibold">
                    <Rss aria-hidden="true" focusable="false" size={14} className="shrink-0 text-texto-fraco" />
                    <span className="truncate">{f.nome}</span>
                  </span>
                  {dados.pode_gerir && (
                    <span className="flex shrink-0 items-center gap-2">
                      <Interruptor checked={f.ativo} onChange={(e) => void alterar(f, { ativo: e.target.checked })}>
                        Ativa
                      </Interruptor>
                      <Dica content="Apagar fonte (as pautas já captadas ficam)">
                        <button type="button" aria-label={`Apagar fonte ${f.nome}`} onClick={() => void apagar(f)} className="inline-flex size-7 cursor-pointer items-center justify-center rounded-campo text-texto-fraco hover:text-perigo">
                          <Trash2 aria-hidden="true" focusable="false" size={14} />
                        </button>
                      </Dica>
                    </span>
                  )}
                </div>
                <p className="m-0 truncate text-xs text-texto-fraco">{f.url_rss}</p>
                {dados.pode_gerir ? (
                  <>
                    <label htmlFor={`${id}-cat-${f.id}`} className="sr-only">
                      Categoria de {f.nome}
                    </label>
                    <Seletor id={`${id}-cat-${f.id}`} value={f.categoria} aoMudar={(escolha) => void alterar(f, { categoria: escolha as CategoriaPauta })}>
                      {CATEGORIAS_PAUTA.map((c) => (
                        <option key={c} value={c}>
                          {ROTULO_CATEGORIA[c]}
                        </option>
                      ))}
                    </Seletor>
                  </>
                ) : (
                  <Badge className="w-fit">{ROTULO_CATEGORIA[f.categoria]}</Badge>
                )}
              </li>
            ))}
          </ul>
          {dados.pode_gerir && (
            <form onSubmit={(e) => void criar(e)} aria-label="Nova fonte" className="grid gap-1 border-t border-borda-cartao pt-3">
              <Campo id={`${id}-nome`} rotulo="Nome da fonte">
                <Input id={`${id}-nome`} value={nome} maxLength={120} onChange={(e) => setNome(e.target.value)} />
              </Campo>
              <Campo id={`${id}-url`} rotulo="Endereço do feed RSS" dica="Precisa começar com https:// e ser um site público.">
                <Input id={`${id}-url`} type="url" inputMode="url" value={url} maxLength={500} onChange={(e) => setUrl(e.target.value)} />
              </Campo>
              <Campo id={`${id}-cat`} rotulo="Categoria">
                <Seletor id={`${id}-cat`} value={categoria} aoMudar={(escolha) => setCategoria(escolha as CategoriaPauta)}>
                  {CATEGORIAS_PAUTA.map((c) => (
                    <option key={c} value={c}>
                      {ROTULO_CATEGORIA[c]}
                    </option>
                  ))}
                </Seletor>
              </Campo>
              <Button type="submit" variante="primaria" className="w-fit" disabled={ocupado || nome.trim() === "" || url.trim() === ""}>
                Cadastrar fonte
              </Button>
            </form>
          )}
        </div>
      )}
    </Dialog>
  );
}
