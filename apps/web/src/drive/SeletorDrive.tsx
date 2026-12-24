import { ChevronRight, ExternalLink, File, Folder, Search } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button, ButtonLink } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { URL_AUTORIZAR_DRIVE } from "../conexoes/api-cofre";
import type { Falha } from "../mesa/api";
import { dataCurta, mensagemDeErro } from "../mesa/regras";
import type { ClienteDrive, ItemDrive } from "./api-drive";

interface Props {
  aberto: boolean;
  aoFechar: () => void;
  cliente: ClienteDrive;
  titulo: string;
  /** Verbo primeiro: "Vincular", "Anexar". */
  rotuloDaAcao: string;
  /** Devolve verdadeiro quando deu certo (o seletor fecha). Quem chama mostra o aviso de sucesso e o de erro. */
  aoEscolher: (item: ItemDrive) => Promise<boolean>;
}

/**
 * Navegador da Pasta Raiz do Drive: entra nas subpastas, busca por nome ou conteúdo e escolhe UM documento. Só existe o que
 * está dentro da Pasta Raiz (o servidor recusa o resto); a pessoa vê o caminho percorrido e volta quando quiser.
 */
export function SeletorDrive({ aberto, aoFechar, cliente, titulo, rotuloDaAcao, aoEscolher }: Props) {
  const id = useId();
  const [trilha, setTrilha] = useState<{ id: string | undefined; nome: string }[]>([{ id: undefined, nome: "Pasta Raiz" }]);
  const [itens, setItens] = useState<ItemDrive[] | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [termo, setTermo] = useState("");
  const [buscando, setBuscando] = useState(false);
  const [escolhendo, setEscolhendo] = useState<string | null>(null);
  const atual = trilha[trilha.length - 1]!;

  const carregar = useCallback(async () => {
    setItens(null);
    const r = await cliente.listar(atual.id);
    if (!r.ok) return setFalha(r);
    setFalha(null);
    setItens(r.dados.itens);
  }, [cliente, atual.id]);

  useEffect(() => {
    if (aberto && !buscando) void carregar();
  }, [aberto, buscando, carregar]);
  useEffect(() => {
    if (!aberto) {
      setTrilha([{ id: undefined, nome: "Pasta Raiz" }]);
      setTermo("");
      setBuscando(false);
      setFalha(null);
    }
  }, [aberto]);

  async function buscar() {
    if (termo.trim().length < 2) return;
    setBuscando(true);
    setItens(null);
    const r = await cliente.buscar(termo.trim());
    if (!r.ok) return setFalha(r);
    setFalha(null);
    setItens(r.dados.itens);
  }
  function limparBusca() {
    setTermo("");
    setBuscando(false);
  }
  async function escolher(i: ItemDrive) {
    setEscolhendo(i.id);
    const ok = await aoEscolher(i);
    setEscolhendo(null);
    if (ok) aoFechar();
  }

  return (
    <Dialog aberto={aberto} aoFechar={aoFechar} titulo={titulo} sobretitulo="Google Drive" rodape={<Button variante="fantasma" onClick={aoFechar}>Fechar</Button>}>
      {/* Sem <form>: este seletor é montado dentro do formulário do card, e um envio aqui salvaria o card. */}
      <div role="search" className="mb-3 flex items-center gap-2">
        <label htmlFor={`${id}-busca`} className="sr-only">
          Buscar na Pasta Raiz
        </label>
        <Input id={`${id}-busca`} value={termo} maxLength={100} placeholder="Buscar por nome ou conteúdo" onChange={(e) => setTermo(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            e.stopPropagation();
            void buscar();
          }}
        />
        <Button variante="secundaria" disabled={termo.trim().length < 2} onClick={() => void buscar()}>
          <Search aria-hidden="true" focusable="false" size={15} />
          Buscar
        </Button>
        {buscando && (
          <Button variante="fantasma" onClick={limparBusca}>
            Limpar
          </Button>
        )}
      </div>
      {!buscando && (
        <nav aria-label="Caminho" className="mb-3 flex flex-wrap items-center gap-1 text-sm">
          {trilha.map((t, i) => (
            <span key={`${t.id ?? "raiz"}-${i}`} className="inline-flex items-center gap-1">
              {i > 0 && <ChevronRight aria-hidden="true" focusable="false" size={14} className="text-texto-fraco" />}
              {i === trilha.length - 1 ? (
                <strong aria-current="page">{t.nome}</strong>
              ) : (
                <button type="button" className="cursor-pointer text-primaria underline-offset-2 hover:underline" onClick={() => setTrilha(trilha.slice(0, i + 1))}>
                  {t.nome}
                </button>
              )}
            </span>
          ))}
        </nav>
      )}
      {falha !== null && (
        <Alert
          variante="perigo"
          acoes={
            falha.codigo === "drive_nao_autorizado" ? (
              <ButtonLink href={URL_AUTORIZAR_DRIVE} variante="primaria" tamanho="compacto">
                Autorizar Drive
              </ButtonLink>
            ) : falha.codigo === "google_nao_conectado" || falha.codigo === "pasta_raiz_nao_configurada" ? (
              <ButtonLink href="#/conexoes" variante="secundaria" tamanho="compacto">
                Abrir Conexões
              </ButtonLink>
            ) : undefined
          }
        >
          {mensagemDeErro(falha)}
        </Alert>
      )}
      {itens === null && falha === null && (
        <Carregando>
          <Esqueleto className="h-32 w-full" />
        </Carregando>
      )}
      {itens !== null && itens.length === 0 && <p className="m-0 text-sm text-texto-fraco">{buscando ? "Nada encontrado na Pasta Raiz." : "Esta pasta está vazia."}</p>}
      {itens !== null && itens.length > 0 && (
        <ul aria-label="Itens do Drive" className="m-0 grid list-none gap-1 p-0">
          {itens.map((i) => (
            <li key={i.id} className="flex items-center justify-between gap-2 rounded-campo border border-borda-cartao bg-superficie px-3 py-2">
              {i.eh_pasta ? (
                <button
                  type="button"
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-sm font-semibold"
                  onClick={() => {
                    limparBusca();
                    setTrilha([...trilha, { id: i.id, nome: i.nome }]);
                  }}
                >
                  <Folder aria-hidden="true" focusable="false" size={16} className="shrink-0 text-texto-fraco" />
                  <span className="truncate">{i.nome}</span>
                </button>
              ) : (
                <>
                  <span className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                    <File aria-hidden="true" focusable="false" size={16} className="shrink-0 text-texto-fraco" />
                    <span className="truncate">{i.nome}</span>
                    {i.modificado_em !== null && <span className="shrink-0 text-xs tabular-nums text-texto-fraco">{dataCurta(i.modificado_em)}</span>}
                  </span>
                  {i.link !== null && (
                    <a href={i.link} target="_blank" rel="noopener noreferrer" aria-label={`Abrir ${i.nome} no Google`} className="inline-flex size-8 items-center justify-center rounded-campo text-texto-fraco hover:text-texto">
                      <ExternalLink aria-hidden="true" focusable="false" size={15} />
                    </a>
                  )}
                  <Button variante="primaria" tamanho="compacto" disabled={escolhendo !== null} onClick={() => void escolher(i)}>
                    {escolhendo === i.id ? "Aguarde…" : rotuloDaAcao}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
