import { Download, Eye, Snowflake, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button, ButtonLink } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Campo, descritoPor } from "../components/ui/campos";
import { useAvisos } from "../components/ui/toast";
import { mensagemDeErro, dataCurta } from "../mesa/regras";
import { CHAVES_META, ROTULO_META, ROTULO_RECORTE, urlExportarSnapshot, type ChaveMeta, type ClienteCockpit, type MetaEnviada, type MetasDoAno, type ResumoSnapshot, type Snapshot } from "./api";
import { useCarga } from "./carga";
import { lerMeta } from "./metas";
import { Esperar, Nota, numero } from "./pecas";

// --- metas -----------------------------------------------------------------------------------------------------------------------
/**
 * O "realizado" de cada meta, lido da Visão Geral do ano inteiro (o mesmo número que a barra de progresso usa). `undefined`
 * enquanto carrega; `null` se a leitura falhou (o campo diz "indisponível" em vez de inventar um valor).
 */
type Realizado = Partial<Record<ChaveMeta, number | null>> | null | undefined;
const INDICADOR_DA_META: Record<ChaveMeta, string> = {
  instagram_seguidores: "instagram",
  youtube_inscritos: "youtube",
  base_crm_leads: "leads_crm30",
  demandas_atendidas: "demandas_flow30",
  fiscalizacoes_realizadas: "dossies_fiscal30",
  veiculacoes_imprensa: "imprensa",
  atividades_agenda: "agenda",
};

function dicaDaMeta(c: ChaveMeta, realizado: Realizado): string {
  const base = ROTULO_META[c].dica;
  if (realizado === undefined) return base;
  if (realizado === null) return `Atual: indisponível agora · ${base}`;
  return `Atual: ${numero(realizado[c] ?? null)} · ${base}`;
}

function FormularioMetas({ cliente, dados, realizado }: { cliente: ClienteCockpit; dados: MetasDoAno; realizado: Realizado }) {
  const { avisar } = useAvisos();
  const base = useId();
  const [valores, setValores] = useState<Record<ChaveMeta, string>>(() => {
    const v = {} as Record<ChaveMeta, string>;
    for (const c of CHAVES_META) v[c] = dados.metas[c] ? String(dados.metas[c]?.valor_meta) : "";
    return v;
  });
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [erros, setErros] = useState<Partial<Record<ChaveMeta, string>>>({});

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    const metas: MetaEnviada[] = [];
    const achados: Partial<Record<ChaveMeta, string>> = {};
    for (const c of CHAVES_META) {
      const lida = lerMeta(valores[c]);
      if ("erro" in lida) {
        achados[c] = lida.erro;
        continue;
      }
      if (lida.valor === null) {
        metas.push({ chave_indicador: c, valor_meta: null });
        continue;
      }
      // O upsert do servidor grava a observação que vier (ausente = apaga): leva a que a meta já tinha.
      const observacao = dados.metas[c]?.observacao;
      metas.push({ chave_indicador: c, valor_meta: lida.valor, ...(observacao ? { observacao } : {}) });
    }
    setErros(achados);
    const invalidos = CHAVES_META.filter((c) => achados[c] !== undefined);
    if (invalidos.length > 0) return setErro(`Revise a meta de: ${invalidos.map((c) => ROTULO_META[c].rotulo).join(", ")}.`);
    setErro(null);
    setSalvando(true);
    void cliente.salvarMetas(dados.ano, metas).then((r) => {
      setSalvando(false);
      if (r.ok) avisar(`Metas de ${dados.ano} salvas.`, "sucesso");
      else setErro(mensagemDeErro(r));
    });
  };

  return (
    <form onSubmit={enviar} noValidate>
      {erro !== null && <Alert variante="perigo">{erro}</Alert>}
      <div className="grid gap-x-4 sm:grid-cols-2">
        {CHAVES_META.map((c) => (
          <Campo key={c} id={`${base}-${c}`} rotulo={ROTULO_META[c].rotulo} dica={dicaDaMeta(c, realizado)} erro={erros[c]}>
            <Input
              id={`${base}-${c}`}
              inputMode="numeric"
              autoComplete="off"
              placeholder="Sem meta"
              value={valores[c]}
              aria-invalid={erros[c] !== undefined}
              aria-describedby={descritoPor(`${base}-${c}`, erros[c], dicaDaMeta(c, realizado))}
              onChange={(e) => {
                setValores((v) => ({ ...v, [c]: e.target.value }));
                setErros(({ [c]: _limpo, ...resto }) => resto);
              }}
              className="tabular-nums"
            />
          </Campo>
        ))}
      </div>
      <Button type="submit" variante="primaria" disabled={salvando}>
        {salvando ? "Salvando…" : `Salvar metas de ${dados.ano}`}
      </Button>
    </form>
  );
}

function Metas({ cliente, ano }: { cliente: ClienteCockpit; ano: number }) {
  const buscar = useCallback(() => cliente.metas(ano), [cliente, ano]);
  const carga = useCarga(buscar);
  const buscarAtual = useCallback(() => cliente.visaoGeral(ano, "ANUAL"), [cliente, ano]);
  const atual = useCarga(buscarAtual);
  const realizado: Realizado =
    atual.fase === "carregando"
      ? undefined
      : atual.fase === "erro"
        ? null
        : Object.fromEntries(CHAVES_META.map((c) => [c, [...atual.dados.faixa, ...atual.dados.indicadores].find((i) => i.chave === INDICADOR_DA_META[c])?.valor ?? null]));
  return (
    <Card titulo={`Metas de ${ano}`} sobretitulo="Metas do mandato" data-secao="metas">
      <Esperar carga={carga} linhas={2}>{(d) => <FormularioMetas key={d.ano} cliente={cliente} dados={d} realizado={realizado} />}</Esperar>
      <Nota>A barra de progresso da Visão Geral compara o realizado com estas metas. Indicador sem meta não mostra barra.</Nota>
    </Card>
  );
}

// --- snapshots -------------------------------------------------------------------------------------------------------------------
function VerSnapshot({ cliente, id, aoFechar }: { cliente: ClienteCockpit; id: string; aoFechar: () => void }) {
  const buscar = useCallback(() => cliente.snapshot(id), [cliente, id]);
  const carga = useCarga(buscar);
  return (
    <Dialog aberto aoFechar={aoFechar} titulo={carga.fase === "ok" ? carga.dados.titulo : "Snapshot"} sobretitulo="Snapshot congelado" tamanho="largo">
      <Esperar carga={carga} linhas={2}>
        {(s: Snapshot) => {
          const v = s.resumo_json.visao_geral;
          return (
            <div className="space-y-4" data-snapshot={s.id}>
              <p className="m-0 text-sm text-texto-fraco">
                {ROTULO_RECORTE[s.recorte]} de {s.ano} · referência {dataCurta(s.data_referencia)} · por {s.criado_por_nome}
              </p>
              <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2">
                {[...v.faixa, ...v.indicadores].map((i) => (
                  <li key={i.chave} className="flex items-baseline justify-between gap-3 rounded-campo border border-borda px-3 py-2 text-sm">
                    <span className="min-w-0 truncate text-texto">{i.titulo}</span>
                    <span className="shrink-0 font-display font-extrabold text-texto tabular-nums">{numero(i.valor)}</span>
                  </li>
                ))}
              </ul>
              {s.leitura_estrategica !== null && (
                <div>
                  <p className="etiqueta m-0 mb-1 text-texto-fraco">Leitura estratégica</p>
                  <p className="m-0 text-sm leading-relaxed whitespace-pre-line text-texto">{s.leitura_estrategica}</p>
                </div>
              )}
              <Nota>Os números são os de quando o snapshot foi congelado: não mudam se a base mudar depois.</Nota>
            </div>
          );
        }}
      </Esperar>
    </Dialog>
  );
}

function ConfirmarExclusao({ cliente, item, aoFechar, aoApagado }: { cliente: ClienteCockpit; item: ResumoSnapshot; aoFechar: () => void; aoApagado: () => void }) {
  const { avisar } = useAvisos();
  const [apagando, setApagando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const apagar = () => {
    setApagando(true);
    void cliente.apagarSnapshot(item.id).then((r) => {
      setApagando(false);
      if (r.ok) {
        avisar("Snapshot excluído.", "sucesso");
        aoApagado();
      } else setErro(mensagemDeErro(r));
    });
  };
  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      titulo="Excluir snapshot?"
      rodape={
        <div className="flex justify-end gap-2">
          <Button onClick={aoFechar}>Cancelar</Button>
          <Button variante="perigo" onClick={apagar} disabled={apagando}>
            {apagando ? "Excluindo…" : "Excluir snapshot"}
          </Button>
        </div>
      }
    >
      {erro !== null && <Alert variante="perigo">{erro}</Alert>}
      <p className="m-0 text-sm text-texto">
        “{item.titulo}” sai da lista e do arquivo de exportação. A exclusão fica registrada na auditoria e não pode ser desfeita.
      </p>
    </Dialog>
  );
}

function Snapshots({ cliente, versao, aoCongelar }: { cliente: ClienteCockpit; versao: number; aoCongelar: () => void }) {
  const [local, setLocal] = useState(0);
  const buscar = useCallback(() => {
    void versao;
    void local;
    return cliente.snapshots();
  }, [cliente, versao, local]);
  const carga = useCarga(buscar);
  const [vendo, setVendo] = useState<string | null>(null);
  const [apagando, setApagando] = useState<ResumoSnapshot | null>(null);

  useEffect(() => {
    setVendo(null);
  }, [versao]);

  return (
    <Card titulo="Snapshots congelados" sobretitulo="Histórico imutável" data-secao="snapshots">
      <Esperar carga={carga} linhas={2}>
        {(d) =>
          d.itens.length === 0 ? (
            <div data-vazio="snapshots" className="flex flex-col items-start gap-3">
              <p className="m-0 text-sm text-texto-fraco">Nenhum snapshot ainda. Congele uma foto dos números de um período para consultar depois, sem que eles mudem.</p>
              <Button tamanho="compacto" onClick={aoCongelar}>
                <Snowflake aria-hidden="true" focusable="false" size={14} />
                Congelar snapshot agora
              </Button>
            </div>
          ) : (
            <ul className="m-0 flex list-none flex-col p-0">
              {d.itens.map((s) => (
                <li key={s.id} data-snapshot-item={s.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-borda py-3 first:pt-0 last:border-b-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="m-0 truncate text-sm font-semibold text-texto">{s.titulo}</p>
                    <p className="m-0 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-texto-fraco">
                      <span className="tabular-nums">
                        {ROTULO_RECORTE[s.recorte]} de {s.ano}
                      </span>
                      <span className="tabular-nums">· referência {dataCurta(s.data_referencia)}</span>
                      <span>· por {s.criado_por_nome}</span>
                      {s.com_leitura && <Badge>Com leitura</Badge>}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button tamanho="compacto" onClick={() => setVendo(s.id)} aria-label={`Ver o snapshot ${s.titulo}`}>
                      <Eye aria-hidden="true" focusable="false" size={14} />
                      Ver
                    </Button>
                    <ButtonLink tamanho="compacto" href={urlExportarSnapshot(s.id)} download aria-label={`Exportar o snapshot ${s.titulo} em Markdown`}>
                      <Download aria-hidden="true" focusable="false" size={14} />
                      Exportar .md
                    </ButtonLink>
                    <Button tamanho="compacto" variante="perigo" onClick={() => setApagando(s)} aria-label={`Excluir o snapshot ${s.titulo}`}>
                      <Trash2 aria-hidden="true" focusable="false" size={14} />
                      Excluir
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )
        }
      </Esperar>
      {vendo !== null && <VerSnapshot cliente={cliente} id={vendo} aoFechar={() => setVendo(null)} />}
      {apagando !== null && (
        <ConfirmarExclusao
          cliente={cliente}
          item={apagando}
          aoFechar={() => setApagando(null)}
          aoApagado={() => {
            setApagando(null);
            setLocal((v) => v + 1);
          }}
        />
      )}
    </Card>
  );
}

/** Snapshots & Metas: o formulário de metas do ano e o histórico de fotos congeladas (ver, exportar .md e excluir). */
export function AbaSnapshotsMetas({ cliente, ano, versao, aoCongelar }: { cliente: ClienteCockpit; ano: number; versao: number; aoCongelar: () => void }) {
  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Metas cliente={cliente} ano={ano} />
      <Snapshots cliente={cliente} versao={versao} aoCongelar={aoCongelar} />
    </div>
  );
}
