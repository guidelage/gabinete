import { FileUp } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { useAvisos } from "../components/ui/toast";
import { dataHoraBr, exato } from "./formato";
import {
  ROTULO_TIPO_IMPORTACAO,
  conferirCsv,
  mensagemDaImportacao,
  textoDoAviso,
  type ClienteImportacao,
  type LoteImportado,
  type PreviaImportacao,
} from "./importar";

interface ImportarInstagramProps {
  aberto: boolean;
  aoFechar: () => void;
  cliente: ClienteImportacao;
  /** Chamado depois de confirmar (a tela recarrega o cockpit). */
  aoImportar: () => void;
}

/** "AAAA-MM-DD" -> "DD/MM/AAAA" por texto (data sem hora não passa por fuso). */
const dataSimples = (d: string): string => d.split("-").reverse().join("/");

const periodoTexto = (p: PreviaImportacao["periodo"]): string =>
  p === null || p.inicio === null || p.fim === null ? "sem datas" : `${dataSimples(p.inicio)} a ${dataSimples(p.fim)}`;

/**
 * "Importar CSV (Instagram)": 1) escolher o .csv exportado do Meta Business Suite; 2) prévia (tipo detectado, período,
 * novas x atualizações, colunas e amostra), que NÃO grava; 3) confirmar (grava em uma transação e registra o lote).
 * O arquivo só fica na memória da tela; reimportar uma janela que se sobrepõe atualiza, não duplica.
 */
export function ImportarInstagram({ aberto, aoFechar, cliente, aoImportar }: ImportarInstagramProps) {
  const { avisar } = useAvisos();
  const id = useId();
  const entrada = useRef<HTMLInputElement>(null);
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [previa, setPrevia] = useState<PreviaImportacao | null>(null);
  const [seguidores, setSeguidores] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [falha, setFalha] = useState<string | null>(null);
  const [lotes, setLotes] = useState<LoteImportado[]>([]);

  const carregarLotes = useCallback(async () => {
    const r = await cliente.lotes();
    if (r.ok) setLotes(r.dados.slice(0, 5));
  }, [cliente]);

  useEffect(() => {
    if (aberto) void carregarLotes();
  }, [aberto, carregarLotes]);

  const limpar = () => {
    setArquivo(null);
    setPrevia(null);
    setSeguidores("");
    setFalha(null);
    if (entrada.current) entrada.current.value = "";
  };
  const fechar = () => {
    limpar();
    aoFechar();
  };

  const total = (): number | null => {
    const t = seguidores.trim();
    return /^\d{1,11}$/.test(t) ? Number(t) : null;
  };

  const escolher = async (f: File | undefined) => {
    setPrevia(null);
    setFalha(null);
    if (f === undefined) {
      setArquivo(null);
      return;
    }
    const erro = conferirCsv(f);
    if (erro !== null) {
      setArquivo(null);
      setFalha(mensagemDaImportacao({ status: 422, codigo: erro }));
      return;
    }
    setArquivo(f);
    setOcupado(true);
    const r = await cliente.previa(f, total());
    setOcupado(false);
    if (!r.ok) setFalha(mensagemDaImportacao(r));
    else setPrevia(r.dados);
  };

  const refazerPrevia = async () => {
    if (arquivo === null) return;
    setFalha(null);
    setOcupado(true);
    const r = await cliente.previa(arquivo, total());
    setOcupado(false);
    if (!r.ok) setFalha(mensagemDaImportacao(r));
    else setPrevia(r.dados);
  };

  const confirmar = async () => {
    if (arquivo === null || previa === null) return;
    if (previa.precisa_seguidores_total && total() === null) {
      setFalha(mensagemDaImportacao({ status: 422, codigo: "base_de_seguidores" }));
      return;
    }
    setFalha(null);
    setOcupado(true);
    const r = await cliente.confirmar(arquivo, total());
    setOcupado(false);
    if (!r.ok) {
      setFalha(mensagemDaImportacao(r));
      return;
    }
    avisar(
      `Importação concluída: ${exato(r.dados.inseridas)} novas e ${exato(r.dados.atualizadas)} atualizadas.`,
      "sucesso",
    );
    aoImportar();
    limpar();
    void carregarLotes();
  };

  return (
    <Dialog
      aberto={aberto}
      aoFechar={fechar}
      titulo="Importar CSV (Instagram)"
      sobretitulo="Redes do mandato"
      tamanho="largo"
      rodape={
        <>
          <Button variante="fantasma" onClick={fechar}>
            Fechar
          </Button>
          <Button variante="primaria" disabled={previa === null || ocupado} onClick={() => void confirmar()}>
            {ocupado && previa !== null ? "Importando…" : "Confirmar importação"}
          </Button>
        </>
      }
    >
      <p className="m-0 mb-3 text-sm text-texto-fraco">
        No Meta Business Suite, exporte o CSV de Conteúdo ou o de Resultados e envie aqui. A prévia mostra o que vai
        entrar; nada é gravado até você confirmar. Reenviar um período que já foi importado atualiza os números, sem duplicar.
      </p>
      {falha !== null && <Alert variante="perigo">{falha}</Alert>}

      <Campo id={`${id}-arquivo`} rotulo="Arquivo .csv (até 5 MB)">
        <input
          ref={entrada}
          id={`${id}-arquivo`}
          type="file"
          accept=".csv,text/csv"
          onChange={(e) => void escolher(e.target.files?.[0])}
          className="block w-full cursor-pointer text-sm text-texto file:mr-3 file:cursor-pointer file:rounded-campo file:border file:border-borda-campo file:bg-superficie file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-texto"
        />
      </Campo>

      {ocupado && previa === null && <p className="m-0 text-sm text-texto-fraco">Lendo o arquivo…</p>}

      {previa !== null && (
        <section aria-label="Prévia da importação" className="mb-4 space-y-3 rounded-painel border border-borda-cartao bg-cartao p-4">
          <div className="flex flex-wrap items-center gap-2">
            <FileUp aria-hidden="true" focusable="false" size={16} className="text-texto-fraco" />
            <h3 className="m-0 text-sm font-bold text-texto">{ROTULO_TIPO_IMPORTACAO[previa.tipo]}</h3>
          </div>
          <dl className="m-0 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["Período", periodoTexto(previa.periodo)],
              ["Linhas válidas", exato(previa.linhas_validas)],
              ["Novas", exato(previa.novas)],
              ["Atualizações", exato(previa.atualizacoes)],
            ].map(([rotulo, valor]) => (
              <div key={rotulo}>
                <dt className="etiqueta text-texto-fraco">{rotulo}</dt>
                <dd className="m-0 mt-0.5 text-sm font-semibold text-texto tabular-nums">{valor}</dd>
              </div>
            ))}
          </dl>
          <p className="m-0 text-xs text-texto-fraco">
            Colunas lidas: {previa.colunas_mapeadas.map((c) => c.coluna).join(", ") || "nenhuma"}.
            {previa.colunas_ignoradas.length > 0 && ` Ignoradas: ${previa.colunas_ignoradas.join(", ")}.`}
          </p>
          {previa.avisos.length > 0 && (
            <Alert variante="neutro">
              <ul className="m-0 list-disc pl-4">
                {previa.avisos.map((a) => (
                  <li key={a.codigo}>{textoDoAviso(a)}</li>
                ))}
              </ul>
            </Alert>
          )}
          {previa.precisa_seguidores_total && (
            <div className="flex flex-wrap items-end gap-2">
              <Campo
                id={`${id}-seg`}
                rotulo="Total de seguidores no último dia do arquivo"
                dica="Sem um total anterior registrado, precisamos dele para calcular o acumulado de cada dia."
              >
                <Input id={`${id}-seg`} inputMode="numeric" autoComplete="off" value={seguidores} onChange={(e) => setSeguidores(e.target.value)} />
              </Campo>
              <Button variante="secundaria" className="mb-4" disabled={ocupado} onClick={() => void refazerPrevia()}>
                Atualizar prévia
              </Button>
            </div>
          )}
          {previa.amostra.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <caption className="sr-only">Amostra das primeiras linhas</caption>
                <thead>
                  <tr>
                    {Object.keys(previa.amostra[0] ?? {}).map((c) => (
                      <th key={c} scope="col" className="border-b border-borda px-2 py-1.5 font-semibold text-texto-fraco">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {previa.amostra.map((linha, i) => (
                    <tr key={i}>
                      {Object.entries(linha).map(([c, v]) => (
                        <td key={c} className="max-w-56 truncate border-b border-borda px-2 py-1.5 tabular-nums text-texto">
                          {v === null ? "" : String(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section aria-label="Últimas importações">
        <h3 className="m-0 mb-2 text-sm font-bold text-texto">Últimas importações</h3>
        {lotes.length === 0 ? (
          <p className="m-0 text-sm text-texto-fraco">Nenhuma importação ainda.</p>
        ) : (
          <ul className="m-0 list-none space-y-1.5 p-0">
            {lotes.map((l) => (
              <li key={l.id} className="rounded-campo border border-borda-cartao bg-superficie px-3 py-2 text-xs text-texto">
                <span className="font-semibold">{l.tipo === "conteudo" ? "Conteúdo" : "Resultados"}</span>
                {l.arquivo_nome ? ` · ${l.arquivo_nome}` : ""} · <span className="tabular-nums">{exato(l.linhas_inseridas)} novas, {exato(l.linhas_atualizadas)} atualizadas</span>{" "}
                · {dataHoraBr(l.criado_em)}
                {l.criado_por_nome ? ` · ${l.criado_por_nome}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </Dialog>
  );
}
