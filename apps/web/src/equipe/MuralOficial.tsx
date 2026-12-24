import { CheckCheck, Pin, PinOff, Plus, Archive } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";

import { pluralPessoas } from "../agenda/regras";
import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { BotaoEncaminhar } from "./ModalEncaminhar";
import { Campo, Textarea } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { Interruptor } from "../components/ui/interruptor";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import type { Falha } from "../mesa/api";
import { dataHora, mensagemDeErro } from "../mesa/regras";
import {
  CATEGORIAS_MURAL,
  ROTULO_MURAL,
  type AvisoDoMural,
  type CategoriaMural,
  type ClienteMural,
  type MuralDaEquipe,
} from "./mural-api";

const SELO: Record<CategoriaMural, "neutro" | "destaque" | "perigo" | "sucesso"> = {
  comunicado: "neutro",
  escala: "sucesso",
  plenario: "neutro",
  urgente: "perigo",
  geral: "neutro",
};

function Compositor({
  mural,
  aviso,
  cliente,
  aoFechar,
  aoSalvar,
}: {
  mural: MuralDaEquipe;
  aviso: AvisoDoMural | null;
  cliente: ClienteMural;
  aoFechar: () => void;
  aoSalvar: () => void;
}) {
  const base = useId();
  const { avisar } = useAvisos();
  const [titulo, setTitulo] = useState(aviso?.titulo ?? "");
  const [conteudo, setConteudo] = useState(aviso?.conteudo ?? "");
  const [categoria, setCategoria] = useState<CategoriaMural>(aviso?.categoria ?? "comunicado");
  const [fixado, setFixado] = useState(aviso?.fixado ?? false);
  const [destino, setDestino] = useState<string>(mural.pode_publicar_geral ? "" : (mural.areas_publicaveis[0]?.id ?? ""));
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (titulo.trim() === "" || conteudo.trim() === "") {
      setErro("Preencha o título e o texto do aviso.");
      return;
    }
    setOcupado(true);
    setErro(null);
    const r = aviso
      ? await cliente.alterar(aviso.id, { titulo: titulo.trim(), conteudo: conteudo.trim(), categoria, fixado })
      : await cliente.publicar({ titulo: titulo.trim(), conteudo: conteudo.trim(), categoria, fixado, area_id: destino === "" ? null : destino });
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    avisar(aviso ? "Aviso atualizado" : "Aviso publicado no mural");
    aoSalvar();
    aoFechar();
  }

  const idForm = `${base}-form`;
  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      sobretitulo="Mural oficial"
      titulo={aviso ? "Editar aviso" : "Escrever no mural"}
      rodape={
        <div className="flex justify-end gap-2">
          <Button variante="fantasma" tamanho="compacto" onClick={aoFechar}>
            Descartar
          </Button>
          <Button type="submit" form={idForm} variante="primaria" tamanho="compacto" disabled={ocupado}>
            {ocupado ? "Publicando…" : aviso ? "Salvar aviso" : "Publicar"}
          </Button>
        </div>
      }
    >
      <form id={idForm} onSubmit={(e) => void enviar(e)} noValidate>
        <Campo id={`${base}-t`} rotulo="Título">
          <Input id={`${base}-t`} value={titulo} maxLength={160} onChange={(e) => setTitulo(e.target.value)} />
        </Campo>
        <Campo id={`${base}-c`} rotulo="Texto do aviso">
          <Textarea id={`${base}-c`} rows={6} value={conteudo} maxLength={4000} onChange={(e) => setConteudo(e.target.value)} />
        </Campo>
        <div className="grid gap-x-3 sm:grid-cols-2">
          <Campo id={`${base}-cat`} rotulo="Categoria">
            <Seletor id={`${base}-cat`} value={categoria} aoMudar={(escolha) => setCategoria(escolha as CategoriaMural)}>
              {CATEGORIAS_MURAL.map((c) => (
                <option key={c} value={c}>
                  {ROTULO_MURAL[c]}
                </option>
              ))}
            </Seletor>
          </Campo>
          {!aviso && (
            <Campo id={`${base}-d`} rotulo="Para quem">
              <Seletor id={`${base}-d`} value={destino} aoMudar={(escolha) => setDestino(escolha)}>
                {mural.pode_publicar_geral && <option value="">Todo o gabinete</option>}
                {mural.areas_publicaveis.map((a) => (
                  <option key={a.id} value={a.id}>
                    Só a área {a.nome}
                  </option>
                ))}
              </Seletor>
            </Campo>
          )}
        </div>
        <Interruptor checked={fixado} onChange={(e) => setFixado(e.target.checked)}>
          Fixar no topo
        </Interruptor>
        {erro !== null && (
          <Alert variante="perigo" className="mt-3 mb-0">
            {erro}
          </Alert>
        )}
      </form>
    </Dialog>
  );
}

function CartaoDeAviso({ aviso, cliente, aoMudar }: { aviso: AvisoDoMural; cliente: ClienteMural; aoMudar: () => void }) {
  const { avisar } = useAvisos();
  const [ocupado, setOcupado] = useState(false);
  const [editando, setEditando] = useState(false);
  const [mural, setMural] = useState<MuralDaEquipe | null>(null);

  async function confirmar() {
    setOcupado(true);
    const r = await cliente.confirmarLeitura(aviso.id);
    setOcupado(false);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    avisar("Leitura confirmada");
    aoMudar();
  }

  async function alterar(corpo: { fixado?: boolean; arquivado?: boolean }, texto: string) {
    setOcupado(true);
    const r = await cliente.alterar(aviso.id, corpo);
    setOcupado(false);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    avisar(texto);
    aoMudar();
  }

  async function abrirEdicao() {
    const r = await cliente.listar();
    if (r.ok) setMural(r.dados);
    setEditando(true);
  }

  return (
    <article
      data-aviso={aviso.id}
      aria-labelledby={`aviso-${aviso.id}`}
      className={cn("rounded-painel border bg-cartao p-4 shadow-cartao", aviso.fixado ? "border-primaria/60" : "border-borda-cartao")}
    >
      <header className="mb-2 flex flex-wrap items-center gap-2">
        <Badge variante={SELO[aviso.categoria]}>{ROTULO_MURAL[aviso.categoria]}</Badge>
        {aviso.fixado && (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-texto-fraco">
            <Pin aria-hidden="true" focusable="false" size={12} />
            Fixado
          </span>
        )}
        {aviso.area_nome !== null && <Badge>Área {aviso.area_nome}</Badge>}
      </header>
      <h3 id={`aviso-${aviso.id}`} className="m-0 mb-1 font-display text-base font-bold">
        {aviso.titulo}
      </h3>
      <p className="m-0 mb-3 whitespace-pre-wrap text-sm">{aviso.conteudo}</p>
      <p className="m-0 mb-3 text-xs text-texto-fraco">
        {aviso.criado_por_nome} · <time dateTime={aviso.criado_em}>{dataHora(aviso.criado_em)}</time>
      </p>
      <footer className="flex flex-wrap items-center justify-between gap-2">
        <details className="text-xs text-texto-fraco">
          <summary className="cursor-pointer tabular-nums">{pluralPessoas(aviso.total_confirmaram)}</summary>
          {aviso.confirmaram.length > 0 && (
            <ul className="mt-1 mb-0 list-none p-0">
              {aviso.confirmaram.map((l) => (
                <li key={l.id}>{l.nome}</li>
              ))}
            </ul>
          )}
        </details>
        <div className="flex flex-wrap items-center gap-2">
          <BotaoEncaminhar tipo="mural" itemId={aviso.id} rotulo={aviso.titulo} />
          {aviso.pode_gerir && (
            <>
              <Button variante="fantasma" tamanho="compacto" disabled={ocupado} onClick={() => void abrirEdicao()}>
                Editar
              </Button>
              <Button variante="fantasma" tamanho="compacto" disabled={ocupado} onClick={() => void alterar({ fixado: !aviso.fixado }, aviso.fixado ? "Aviso desafixado" : "Aviso fixado")}>
                {aviso.fixado ? <PinOff aria-hidden="true" focusable="false" size={14} /> : <Pin aria-hidden="true" focusable="false" size={14} />}
                {aviso.fixado ? "Desafixar" : "Fixar"}
              </Button>
              <Button variante="fantasma" tamanho="compacto" disabled={ocupado} onClick={() => void alterar({ arquivado: true }, "Aviso arquivado")}>
                <Archive aria-hidden="true" focusable="false" size={14} />
                Arquivar
              </Button>
            </>
          )}
          {aviso.lido_por_mim ? (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-sucesso">
              <CheckCheck aria-hidden="true" focusable="false" size={14} />
              Leitura confirmada
            </span>
          ) : (
            <Button variante="primaria" tamanho="compacto" disabled={ocupado} onClick={() => void confirmar()}>
              Confirmar leitura
            </Button>
          )}
        </div>
      </footer>
      {editando && mural !== null && (
        <Compositor mural={mural} aviso={aviso} cliente={cliente} aoFechar={() => setEditando(false)} aoSalvar={aoMudar} />
      )}
    </article>
  );
}

/** O Mural oficial: comunicados fixados no topo, com ciência (confirmação de leitura) de cada pessoa. */
export function MuralOficial({ cliente }: { cliente: ClienteMural }) {
  const [mural, setMural] = useState<MuralDaEquipe | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [escrevendo, setEscrevendo] = useState(false);
  const [versao, setVersao] = useState(0);
  const recarregar = useCallback(() => setVersao((v) => v + 1), []);

  useEffect(() => {
    let vivo = true;
    void cliente.listar().then((r) => {
      if (!vivo) return;
      if (!r.ok) {
        setFalha(r);
        return;
      }
      setFalha(null);
      setMural(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, versao]);

  const podeEscrever = mural !== null && (mural.pode_publicar_geral || mural.areas_publicaveis.length > 0);
  return (
    <div className="grid gap-4">
      <h2 className="sr-only">Mural oficial</h2>
      {podeEscrever && (
        <button
          type="button"
          onClick={() => setEscrevendo(true)}
          className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-pilula border border-borda-cartao bg-cartao text-sm font-semibold text-texto shadow-cartao transicao active:scale-[0.99] [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:bg-trilho/60"
        >
          <Plus aria-hidden="true" focusable="false" size={16} />
          Escrever no mural
        </button>
      )}
      {falha !== null && (
        <Alert variante="perigo" acoes={<Button variante="secundaria" tamanho="compacto" onClick={recarregar}>Tentar novamente</Button>}>
          {mensagemDeErro(falha)}
        </Alert>
      )}
      {mural === null && falha === null && (
        <Carregando>
          <Esqueleto className="mb-3 h-28 w-full" />
          <Esqueleto className="h-28 w-full" />
        </Carregando>
      )}
      {mural !== null && mural.avisos.length === 0 && <p className="m-0 text-sm text-texto-fraco">Nada no mural ainda.</p>}
      {mural !== null &&
        mural.avisos.map((a) => <CartaoDeAviso key={a.id} aviso={a} cliente={cliente} aoMudar={recarregar} />)}
      {escrevendo && mural !== null && (
        <Compositor mural={mural} aviso={null} cliente={cliente} aoFechar={() => setEscrevendo(false)} aoSalvar={recarregar} />
      )}
    </div>
  );
}
