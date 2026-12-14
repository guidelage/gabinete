import { ExternalLink, FileText, FolderOpen, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Button } from "../components/ui/button";
import { Separator } from "../components/ui/separator";
import { Tooltip } from "../components/ui/Tooltip";
import { useAvisos } from "../components/ui/toast";
import { criarClienteDrive, type ClienteDrive, type DocumentoDoCard, type ItemDrive } from "../drive/api-drive";
import { SeletorDrive } from "../drive/SeletorDrive";
import { dataCurta, mensagemDeErro } from "./regras";

interface Props {
  cardId: string;
  podeEditar: boolean;
  aoMudar: () => void;
  /** Só para teste: o cliente de verdade nasce aqui, na mesma origem. */
  clienteDrive?: ClienteDrive;
}

/**
 * "Documentos do Drive" do card (PR #66): vincula arquivos DA PASTA RAIZ do gabinete ao card, sem copiar nada (só o nome e
 * o link do Google). Quem não tem permissão de escrita só abre. O bloco some em silêncio se a lista não carregar (ambiente
 * sem Drive), para não competir com o resto do card.
 */
export function DocumentosDrive({ cardId, podeEditar, aoMudar, clienteDrive }: Props) {
  const { avisar } = useAvisos();
  const cliente = useMemo(() => clienteDrive ?? criarClienteDrive(), [clienteDrive]);
  const [lista, setLista] = useState<DocumentoDoCard[] | null>(null);
  const [seletor, setSeletor] = useState(false);

  const carregar = useCallback(async () => {
    const r = await cliente.documentosDoCard(cardId);
    if (r.ok) setLista(r.dados);
  }, [cliente, cardId]);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function vincular(item: ItemDrive): Promise<boolean> {
    const r = await cliente.vincular(cardId, item.id);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return false;
    }
    avisar("Documento vinculado ao card");
    await carregar();
    aoMudar();
    return true;
  }
  async function desvincular(d: DocumentoDoCard) {
    const r = await cliente.desvincular(cardId, d.id);
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    await carregar();
    aoMudar();
  }

  if (lista === null) return null;
  return (
    <>
    <Separator />
    <section aria-labelledby="t-drive">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 id="t-drive" className="etiqueta m-0 text-texto-fraco">
          Documentos do Drive
        </h3>
        {podeEditar && (
          <Button variante="secundaria" tamanho="compacto" onClick={() => setSeletor(true)}>
            <FolderOpen aria-hidden="true" focusable="false" size={14} />
            Vincular do Drive
          </Button>
        )}
      </div>
      {lista.length === 0 ? (
        <p className="m-0 text-sm text-texto-fraco">Nenhum documento vinculado.</p>
      ) : (
        <ul aria-label="Documentos vinculados" className="m-0 grid list-none gap-1 p-0">
          {lista.map((d) => (
            <li key={d.id} className="flex items-center gap-2 rounded-campo border border-borda-cartao bg-superficie px-3 py-2 text-sm">
              <FileText aria-hidden="true" focusable="false" size={16} className="shrink-0 text-texto-fraco" />
              <a href={d.web_view_link} target="_blank" rel="noopener noreferrer" className="flex min-w-0 flex-1 items-center gap-1.5 font-semibold">
                <span className="truncate">{d.nome}</span>
                <ExternalLink aria-hidden="true" focusable="false" size={13} className="shrink-0 text-texto-fraco" />
              </a>
              <span className="shrink-0 text-xs tabular-nums text-texto-fraco">{dataCurta(d.vinculado_em)}</span>
              {podeEditar && (
                <Tooltip content="Desvincular (o arquivo continua no Drive)">
                  <button
                    type="button"
                    aria-label={`Desvincular ${d.nome}`}
                    onClick={() => void desvincular(d)}
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-campo text-texto-fraco transicao hover:text-perigo"
                  >
                    <X aria-hidden="true" focusable="false" size={15} />
                  </button>
                </Tooltip>
              )}
            </li>
          ))}
        </ul>
      )}
      <SeletorDrive aberto={seletor} aoFechar={() => setSeletor(false)} cliente={cliente} titulo="Vincular documento do Drive" rotuloDaAcao="Vincular" aoEscolher={vincular} />
    </section>
    </>
  );
}
