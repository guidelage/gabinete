import { ChevronLeft, ChevronRight, Download, FileText, Lock, Paperclip, Upload, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent } from "react";

import { Button, ButtonLink } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Esqueleto } from "../components/ui/esqueleto";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import { urlDoAnexo, type Anexo, type ClienteMesa } from "./api";
import {
  ACEITA,
  arquivosDaColagem,
  arquivosDe,
  arrastoTemArquivo,
  conferirArquivo,
  ehImagem,
  ROTULO_TIPO,
  tamanhoLegivel,
} from "./arquivos";
import { dataCurta, mensagemDeErro } from "./regras";
import { Dica } from "../components/ui/Dica";

interface AnexosCardProps {
  cliente: ClienteMesa;
  cardId: string;
  /** Quem escreve na área envia e remove; quem só vê, lista e abre. */
  podeEditar: boolean;
  /** Card restrito: o aviso muda (a abertura do original fica registrada). Interno: lembra que documento de cidadão não entra. */
  restrito: boolean;
  aoMudar: () => void;
}

/** Códigos em que insistir com os próximos arquivos do lote não adianta: o envio para no primeiro. */
const PARA_O_LOTE = new Set([
  "limite_de_anexos",
  "limite_de_envios",
  "antivirus_indisponivel",
  "storage_indisponivel",
  "anexos_indisponiveis",
  "sem_conexao",
  "http_401",
  "http_403",
  "http_404",
]);

/**
 * Anexos do card (migration 0016, ADR 0006): PNG, JPEG, WebP e PDF, até 10 MB, 20 por card.
 *
 * - Todo byte passa pelo BFF, na mesma origem: miniatura e imagem são `<img src="/mesa/…">` (a CSP `img-src 'self'`
 *   não muda), nunca blob:, data: nem endereço de storage. PDF e "Baixar" são links do BFF com `Content-Disposition:
 *   attachment`: o PDF nunca abre dentro do site.
 * - Enviar: botão, arrastar e soltar (a área toda aceita) ou Ctrl+V. A colagem só é interceptada quando a área de
 *   transferência traz arquivo; texto colado num campo continua sendo texto.
 * - O nome do arquivo é texto como qualquer outro (o React escapa). Nenhuma mensagem de erro o repete.
 * - Os controles ficam DENTRO do formulário do card: nada aqui envia o formulário nem mexe no rascunho dele.
 */
export function AnexosCard({ cliente, cardId, podeEditar, restrito, aoMudar }: AnexosCardProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const secao = useRef<HTMLElement>(null);
  const seletor = useRef<HTMLInputElement>(null);
  const fila = useRef<Promise<void>>(Promise.resolve());
  const noCard = useRef(0);
  const [lista, setLista] = useState<Anexo[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(0);
  const [arrastando, setArrastando] = useState(false);
  const [confirmando, setConfirmando] = useState<string | null>(null);
  const [removendo, setRemovendo] = useState(false);
  const [aberto, setAberto] = useState<number | null>(null);

  useEffect(() => {
    let vivo = true;
    void cliente.anexos(cardId).then((r) => {
      if (!vivo) return;
      if (r.ok) {
        setLista(r.dados);
        noCard.current = r.dados.length;
      } else setErro(mensagemDeErro(r));
    });
    return () => {
      vivo = false;
    };
  }, [cliente, cardId]);

  // Um lote por vez, na ordem: Ctrl+V seguido de um arrasto não corre em paralelo nem passa do teto de 20.
  const enviar = useCallback(
    (arquivos: File[]) => {
      if (!podeEditar || arquivos.length === 0) return;
      setEnviando((n) => n + arquivos.length);
      fila.current = fila.current
        .then(async () => {
        const falhas: string[] = [];
        let enviados = 0;
        let parar = false;
        for (const arquivo of arquivos) {
          if (parar) {
            setEnviando((n) => n - 1);
            continue;
          }
          const local = conferirArquivo(arquivo, noCard.current);
          const r = local === null ? await cliente.enviarAnexo(cardId, arquivo) : null;
          setEnviando((n) => n - 1);
          if (r?.ok) {
            noCard.current += 1;
            enviados += 1;
            setLista((atual) => [...(atual ?? []), r.dados]);
            continue;
          }
          const codigo = local ?? (r && !r.ok ? r.codigo : "resposta_invalida");
          falhas.push(mensagemDeErro({ status: r && !r.ok ? r.status : 0, codigo }));
          if (PARA_O_LOTE.has(codigo)) parar = true;
        }
        const unicas = [...new Set(falhas)];
        setErro(
          falhas.length === 0
            ? null
            : falhas.length === 1
              ? (unicas[0] ?? null)
              : `${falhas.length} arquivos não foram enviados. ${unicas.join(" ")}`,
        );
        if (enviados > 0) {
          avisar(enviados === 1 ? "Anexo enviado" : `${enviados} anexos enviados`);
          aoMudar();
        }
      }).catch(() => {
        // Nada aqui deve lançar (o cliente devolve `Resultado`), mas uma falha não pode travar os próximos envios.
        setEnviando(0);
        setErro("Não foi possível concluir. Tente de novo.");
      });
    },
    [podeEditar, cliente, cardId, avisar, aoMudar],
  );

  // Ctrl+V: só vira anexo quando a colagem traz arquivo. Enquanto o visualizador está aberto, não faz nada.
  // Arrastar um arquivo para fora da área não pode abrir o arquivo no lugar do site (a navegação perderia o rascunho
  // do card): o navegador só navega se ninguém cancelar o `dragover` e o `drop`.
  useEffect(() => {
    function aoColar(e: ClipboardEvent) {
      if (!podeEditar || aberto !== null) return;
      const arquivos = arquivosDaColagem(e);
      if (arquivos === null) return;
      e.preventDefault();
      enviar(arquivos);
    }
    function guardaDeArrasto(e: globalThis.DragEvent) {
      if (arrastoTemArquivo(e.dataTransfer)) e.preventDefault();
    }
    document.addEventListener("paste", aoColar);
    document.addEventListener("dragover", guardaDeArrasto);
    document.addEventListener("drop", guardaDeArrasto);
    return () => {
      document.removeEventListener("paste", aoColar);
      document.removeEventListener("dragover", guardaDeArrasto);
      document.removeEventListener("drop", guardaDeArrasto);
    };
  }, [podeEditar, aberto, enviar]);

  function aoEscolher(e: ChangeEvent<HTMLInputElement>) {
    const arquivos = [...(e.target.files ?? [])];
    e.target.value = ""; // permite escolher o mesmo arquivo de novo
    enviar(arquivos);
  }

  function aoArrastar(e: DragEvent<HTMLElement>) {
    if (!podeEditar || !arrastoTemArquivo(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setArrastando(true);
  }

  function aoSairDoArrasto(e: DragEvent<HTMLElement>) {
    if (e.relatedTarget instanceof Node && secao.current?.contains(e.relatedTarget)) return;
    setArrastando(false);
  }

  function aoSoltar(e: DragEvent<HTMLElement>) {
    setArrastando(false);
    if (!podeEditar || !arrastoTemArquivo(e.dataTransfer)) return;
    e.preventDefault();
    enviar(arquivosDe(e.dataTransfer));
  }

  async function remover(anexo: Anexo) {
    setRemovendo(true);
    setErro(null);
    const r = await cliente.removerAnexo(cardId, anexo.id);
    setRemovendo(false);
    setConfirmando(null);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    noCard.current = Math.max(0, noCard.current - 1);
    setLista((atual) => (atual ?? []).filter((a) => a.id !== anexo.id));
    avisar("Anexo removido");
    aoMudar();
  }

  const imagens = (lista ?? []).filter((a) => ehImagem(a.tipo_mime));
  const atual = aberto !== null ? imagens[aberto] : undefined;

  return (
    <section
      ref={secao}
      aria-labelledby={`${base}-t`}
      aria-describedby={`${base}-dica`}
      onDragEnter={aoArrastar}
      onDragOver={aoArrastar}
      onDragLeave={aoSairDoArrasto}
      onDrop={aoSoltar}
      className={cn(
        "-mx-2 rounded-painel border border-transparent px-2 py-1 transicao",
        arrastando && "border-dashed border-foco bg-trilho",
      )}
    >
      <h3 id={`${base}-t`} className="etiqueta m-0 mb-2 flex items-center gap-2 text-texto-fraco">
        Anexos
        {lista !== null && lista.length > 0 && <span className="tabular-nums">{lista.length}</span>}
      </h3>

      {lista !== null && lista.length === 0 && enviando === 0 && (
        <p className="m-0 mb-2 text-sm text-texto-fraco">Nenhum anexo.</p>
      )}
      {((lista !== null && lista.length > 0) || enviando > 0) && (
        <ul className="m-0 mb-3 grid list-none grid-cols-2 gap-2.5 p-0 sm:grid-cols-3">
          {(lista ?? []).map((a) => {
            const imagem = ehImagem(a.tipo_mime);
            const indice = imagens.findIndex((i) => i.id === a.id);
            return (
              <li
                key={a.id}
                className="group relative flex flex-col overflow-hidden rounded-painel border border-borda-cartao bg-superficie p-2 shadow-cartao transicao [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:shadow-cartao-alta"
              >
                {podeEditar && confirmando !== a.id && (
                  <Dica content="Remover anexo">
                    <button
                      type="button"
                      aria-label={`Remover anexo: ${a.nome}`}
                      onClick={() => setConfirmando(a.id)}
                      className="absolute top-1.5 right-1.5 z-10 inline-flex size-6 cursor-pointer items-center justify-center rounded-full border border-borda-cartao bg-superficie/90 text-texto-fraco shadow-cartao transicao active:scale-[0.95] [@media(any-hover:hover)]:hover:border-perigo [@media(any-hover:hover)]:hover:text-perigo"
                    >
                      <X aria-hidden="true" focusable="false" size={13} />
                    </button>
                  </Dica>
                )}

                {imagem ? (
                  <Dica content="Abrir imagem">
                    <button
                      type="button"
                      aria-label={`Abrir imagem: ${a.nome}`}
                      onClick={() => setAberto(indice)}
                      className="mb-2 block h-20 w-full shrink-0 cursor-pointer overflow-hidden rounded-campo border border-borda bg-trilho p-0 transicao [@media(any-hover:hover)]:hover:border-texto-fraco"
                    >
                      {a.tem_miniatura ? (
                        <img
                          src={urlDoAnexo(cardId, a.id, "miniatura")}
                          alt=""
                          width={96}
                          height={80}
                          loading="lazy"
                          decoding="async"
                          className="block h-full w-full object-cover"
                        />
                      ) : (
                        <span className="flex h-full w-full items-center justify-center text-texto-fraco">
                          <Paperclip aria-hidden="true" focusable="false" size={18} />
                        </span>
                      )}
                    </button>
                  </Dica>
                ) : (
                  <span
                    aria-hidden="true"
                    className="mb-2 flex h-20 w-full shrink-0 flex-col items-center justify-center gap-1 rounded-campo border border-borda bg-trilho text-texto-fraco"
                  >
                    <FileText focusable="false" size={22} />
                    <span className="etiqueta text-[0.625rem]">{ROTULO_TIPO[a.tipo_mime]}</span>
                  </span>
                )}

                <div className="flex min-w-0 items-start justify-between gap-1">
                  <div className="min-w-0 flex-1">
                    <Dica content={a.nome} className="flex w-full min-w-0">
                      <p className="m-0 truncate text-xs font-semibold text-texto">
                        {a.nome}
                      </p>
                    </Dica>
                    <p className="m-0 mt-0.5 truncate text-[0.6875rem] text-texto-fraco tabular-nums">
                      {ROTULO_TIPO[a.tipo_mime]} · {tamanhoLegivel(a.tamanho_bytes)}
                      {imagem && a.largura !== null && a.altura !== null && ` · ${a.largura}×${a.altura}`} ·{" "}
                      {dataCurta(a.criado_em)}
                    </p>
                  </div>
                  <Dica content="Baixar">
                    <a
                      href={urlDoAnexo(cardId, a.id, "arquivo", true)}
                      download
                      aria-label={`Baixar: ${a.nome}`}
                      className="inline-flex size-6 shrink-0 items-center justify-center rounded-campo border border-transparent text-texto-fraco transicao [@media(any-hover:hover)]:hover:border-borda-campo [@media(any-hover:hover)]:hover:text-texto"
                    >
                      <Download aria-hidden="true" focusable="false" size={14} />
                    </a>
                  </Dica>
                </div>

                {confirmando === a.id && (
                  <div
                    className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-borda pt-2"
                    role="group"
                    aria-label="Confirmar remoção"
                  >
                    <span className="text-xs text-texto-fraco">Remover?</span>
                    <Button variante="perigo" tamanho="compacto" disabled={removendo} onClick={() => void remover(a)}>
                      Remover
                    </Button>
                    <Button tamanho="compacto" onClick={() => setConfirmando(null)}>
                      Cancelar
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
          {enviando > 0 && (
            <li className="flex flex-col justify-center rounded-painel border border-dashed border-borda-campo bg-trilho/50 p-2">
              <div role="status" aria-busy="true" className="flex flex-col items-center gap-2 py-3 text-center">
                <Esqueleto className="h-12 w-full rounded-campo" />
                <span className="text-xs text-texto-fraco">
                  {enviando === 1 ? "Enviando o arquivo…" : `Enviando ${enviando} arquivos…`}
                </span>
              </div>
            </li>
          )}
        </ul>
      )}

      {podeEditar && (
        <div
          className={cn(
            "flex flex-wrap items-center gap-3 rounded-painel border border-dashed px-3 py-3 transicao",
            arrastando ? "border-foco bg-trilho" : "border-borda-campo",
          )}
        >
          <input
            ref={seletor}
            id={`${base}-arquivo`}
            type="file"
            multiple
            accept={ACEITA}
            tabIndex={-1}
            aria-hidden="true"
            className="hidden"
            onChange={aoEscolher}
          />
          <Button tamanho="compacto" onClick={() => seletor.current?.click()}>
            <Upload aria-hidden="true" focusable="false" size={16} />
            Enviar arquivo
          </Button>
          <span className="min-w-0 flex-1 text-sm text-texto-fraco">
            {arrastando ? "Solte para anexar." : "Arraste aqui ou cole com Ctrl+V."}
          </span>
        </div>
      )}
      <p id={`${base}-dica`} className="mt-2 mb-0 flex items-start gap-1.5 text-xs text-texto-fraco">
        {restrito ? (
          <>
            <Lock aria-hidden="true" focusable="false" size={12} className="mt-0.5 shrink-0" />
            <span>
              PNG, JPEG, WebP ou PDF, até 10 MB cada. Card restrito: cada abertura do original fica registrada.
            </span>
          </>
        ) : (
          <span>PNG, JPEG, WebP ou PDF, até 10 MB cada. Documento de cidadão só em card Restrito.</span>
        )}
      </p>
      {erro && (
        <p className="mt-2 mb-0 text-sm text-perigo" role="alert">
          {erro}
        </p>
      )}

      {atual !== undefined && aberto !== null && (
        <Visualizador
          key={atual.id}
          cardId={cardId}
          anexo={atual}
          posicao={aberto}
          total={imagens.length}
          aoMudar={setAberto}
          aoFechar={() => setAberto(null)}
        />
      )}
    </section>
  );
}

interface VisualizadorProps {
  cardId: string;
  anexo: Anexo;
  posicao: number;
  total: number;
  aoMudar: (posicao: number) => void;
  aoFechar: () => void;
}

/**
 * Visualizador de imagem (`<dialog>` nativo, via `Dialog`): foco preso, Esc fecha e o foco volta para a miniatura.
 * A imagem é a mesma do BFF (`img-src 'self'`); "Baixar original" é o link `attachment`. Setas do teclado e os botões
 * "Anterior" e "Próxima" percorrem as imagens do card.
 */
function Visualizador({ cardId, anexo, posicao, total, aoMudar, aoFechar }: VisualizadorProps) {
  const [falhou, setFalhou] = useState(false);

  useEffect(() => {
    function aoTeclar(e: KeyboardEvent) {
      if (e.key === "ArrowLeft" && posicao > 0) aoMudar(posicao - 1);
      else if (e.key === "ArrowRight" && posicao < total - 1) aoMudar(posicao + 1);
    }
    document.addEventListener("keydown", aoTeclar);
    return () => document.removeEventListener("keydown", aoTeclar);
  }, [posicao, total, aoMudar]);

  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      tamanho="largo"
      sobretitulo={total > 1 ? `Anexo · imagem ${posicao + 1} de ${total}` : "Anexo"}
      titulo={anexo.nome}
      rodape={
        <>
          {total > 1 && (
            <>
              <Button tamanho="compacto" disabled={posicao === 0} onClick={() => aoMudar(posicao - 1)}>
                <ChevronLeft aria-hidden="true" focusable="false" size={16} />
                Anterior
              </Button>
              <Button tamanho="compacto" disabled={posicao === total - 1} onClick={() => aoMudar(posicao + 1)}>
                Próxima
                <ChevronRight aria-hidden="true" focusable="false" size={16} />
              </Button>
            </>
          )}
          <ButtonLink
            href={urlDoAnexo(cardId, anexo.id, "arquivo", true)}
            download
            variante="primaria"
            tamanho="compacto"
          >
            <Download aria-hidden="true" focusable="false" size={16} />
            Baixar original
          </ButtonLink>
        </>
      }
    >
      {falhou ? (
        <p role="alert" className="m-0 py-8 text-center text-sm text-perigo">
          Não foi possível abrir esta imagem.
        </p>
      ) : (
        <img
          src={urlDoAnexo(cardId, anexo.id, "arquivo")}
          alt={anexo.nome}
          decoding="async"
          onError={() => setFalhou(true)}
          className="mx-auto block max-h-[65vh] w-auto max-w-full rounded-campo border border-borda bg-trilho object-contain"
        />
      )}
    </Dialog>
  );
}
