import { Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Select, Textarea } from "../components/ui/campos";
import { Input } from "../components/ui/input";
import type { Area, ClienteMesa, Etiqueta } from "../mesa/api";
import { NOME_AREA } from "../rotulos";
import { ROTULO_ACAO, ROTULO_OPERADOR, type Catalogo, type Gatilho, type No, type TipoDeAcao } from "./api";
import { problemaDoNo, type PessoaMarcavel } from "./fluxo";
import { SeletorDePessoas } from "./SeletorDePessoas";

interface Props {
  no: No;
  gatilho: Gatilho;
  catalogo: Catalogo;
  pessoas: readonly PessoaMarcavel[];
  areasMesa: readonly Area[];
  clienteMesa: Pick<ClienteMesa, "etiquetas">;
  podeEditar: boolean;
  aoMudar: (config: Record<string, unknown>) => void;
  aoRemover: () => void;
}

const texto = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** Painel do bloco selecionado: só opções da lista fechada (campo, operador, valor, ação). Nada de expressão livre. */
export function Inspetor({ no, gatilho, catalogo, pessoas, areasMesa, clienteMesa, podeEditar, aoMudar, aoRemover }: Props) {
  const id = useId();
  const problema = podeEditar ? problemaDoNo(no) : null;
  return (
    <section aria-label="Propriedades do bloco" className="grid content-start gap-3 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <h3 className="m-0 font-display text-sm font-bold">
        {no.tipo === "gatilho" ? "Gatilho" : no.tipo === "condicao" ? "Condição" : ROTULO_ACAO[texto(no.config.acao) as TipoDeAcao] ?? "Ação"}
      </h3>
      {problema !== null && (
        <Alert variante="atencao" className="mb-0">
          {problema}
        </Alert>
      )}
      {no.tipo === "gatilho" && (
        <p className="m-0 text-sm text-texto-fraco">
          {catalogo.gatilhos.find((g) => g.tipo === gatilho)?.rotulo}. É onde o fluxo começa; ele dispara sozinho quando o evento acontece.
        </p>
      )}
      {no.tipo === "condicao" && <FormCondicao id={id} no={no} gatilho={gatilho} catalogo={catalogo} desabilitado={!podeEditar} aoMudar={aoMudar} />}
      {no.tipo === "acao" && (
        <FormAcao id={id} no={no} catalogo={catalogo} pessoas={pessoas} areasMesa={areasMesa} clienteMesa={clienteMesa} desabilitado={!podeEditar} aoMudar={aoMudar} />
      )}
      {podeEditar && no.tipo !== "gatilho" && (
        <Button variante="perigo" tamanho="compacto" className="w-fit" onClick={aoRemover}>
          <Trash2 aria-hidden="true" focusable="false" size={15} />
          Remover bloco
        </Button>
      )}
    </section>
  );
}

function FormCondicao({ id, no, gatilho, catalogo, desabilitado, aoMudar }: { id: string; no: No; gatilho: Gatilho; catalogo: Catalogo; desabilitado: boolean; aoMudar: Props["aoMudar"] }) {
  const campos = catalogo.gatilhos.find((g) => g.tipo === gatilho)?.campos ?? [];
  const campo = campos.find((c) => c.campo === no.config.campo) ?? campos[0];
  if (!campo) return null;
  const valor = no.config.valor;
  const mudarCampo = (nome: string) => {
    const c = campos.find((x) => x.campo === nome);
    if (!c) return;
    aoMudar({ campo: c.campo, op: c.operadores[0] ?? "igual", valor: c.valores?.[0] ?? (c.tipo === "numero" ? 1 : "") });
  };
  return (
    <div className="grid gap-2">
      <label htmlFor={`${id}-campo`} className="text-sm font-semibold">
        Campo do evento
      </label>
      <Select id={`${id}-campo`} value={campo.campo} disabled={desabilitado} onChange={(e) => mudarCampo(e.target.value)}>
        {campos.map((c) => (
          <option key={c.campo} value={c.campo}>
            {c.campo}
          </option>
        ))}
      </Select>
      <label htmlFor={`${id}-op`} className="text-sm font-semibold">
        Operador
      </label>
      <Select id={`${id}-op`} value={texto(no.config.op)} disabled={desabilitado} onChange={(e) => aoMudar({ ...no.config, op: e.target.value })}>
        {campo.operadores.map((o) => (
          <option key={o} value={o}>
            {ROTULO_OPERADOR[o] ?? o}
          </option>
        ))}
      </Select>
      <label htmlFor={`${id}-valor`} className="text-sm font-semibold">
        Valor
      </label>
      {campo.valores !== null ? (
        <Select id={`${id}-valor`} value={texto(valor)} disabled={desabilitado} onChange={(e) => aoMudar({ ...no.config, valor: e.target.value })}>
          {campo.valores.map((v) => (
            <option key={v} value={v}>
              {NOME_AREA[v] ?? v}
            </option>
          ))}
        </Select>
      ) : (
        <Input
          id={`${id}-valor`}
          type={campo.tipo === "numero" ? "number" : "text"}
          value={texto(valor)}
          maxLength={80}
          disabled={desabilitado}
          onChange={(e) => aoMudar({ ...no.config, valor: campo.tipo === "numero" ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value })}
        />
      )}
    </div>
  );
}

function FormAcao({ id, no, catalogo, pessoas, areasMesa, clienteMesa, desabilitado, aoMudar }: { id: string; no: No; catalogo: Catalogo; pessoas: readonly PessoaMarcavel[]; areasMesa: readonly Area[]; clienteMesa: Props["clienteMesa"]; desabilitado: boolean; aoMudar: Props["aoMudar"] }) {
  const acao = texto(no.config.acao) as TipoDeAcao;
  const base = no.config;
  const mudarAcao = (nova: TipoDeAcao) => {
    if (nova === "notificar") aoMudar({ acao: nova, usuarios: [], area: "chefia" });
    else if (nova === "criar_card") aoMudar({ acao: nova, area: "legislativo", titulo: "Novo card da automação", descricao: "", prioridade: "media" });
    else if (nova === "aplicar_etiqueta") aoMudar({ acao: nova, etiqueta_id: "" });
    else aoMudar({ acao: nova, usuario_id: "" });
  };
  return (
    <div className="grid gap-2">
      <label htmlFor={`${id}-acao`} className="text-sm font-semibold">
        O que fazer
      </label>
      <Select id={`${id}-acao`} value={acao} disabled={desabilitado} onChange={(e) => mudarAcao(e.target.value as TipoDeAcao)}>
        {catalogo.acoes.map((a) => (
          <option key={a} value={a}>
            {ROTULO_ACAO[a]}
          </option>
        ))}
      </Select>
      {acao === "notificar" && (
        <>
          <SeletorDePessoas
            rotulo="Avisar pessoas (@ ou nome)"
            pessoas={pessoas}
            selecionadas={Array.isArray(base.usuarios) ? (base.usuarios as string[]) : []}
            max={10}
            desabilitado={desabilitado}
            aoMudar={(ids) => aoMudar({ ...base, usuarios: ids })}
          />
          <label htmlFor={`${id}-area`} className="text-sm font-semibold">
            Ou avisar uma área inteira
          </label>
          <Select id={`${id}-area`} value={texto(base.area)} disabled={desabilitado} onChange={(e) => aoMudar({ ...base, area: e.target.value === "" ? null : e.target.value })}>
            <option value="">Nenhuma</option>
            {catalogo.areas.map((a) => (
              <option key={a} value={a}>
                {NOME_AREA[a] ?? a}
              </option>
            ))}
          </Select>
          <p className="m-0 text-xs text-texto-fraco">O aviso é só o nome do fluxo no sininho; nunca leva dado de cidadão.</p>
        </>
      )}
      {acao === "criar_card" && (
        <>
          <label htmlFor={`${id}-area`} className="text-sm font-semibold">
            Área do card
          </label>
          <Select id={`${id}-area`} value={texto(base.area)} disabled={desabilitado} onChange={(e) => aoMudar({ ...base, area: e.target.value })}>
            {catalogo.areas.map((a) => (
              <option key={a} value={a}>
                {NOME_AREA[a] ?? a}
              </option>
            ))}
          </Select>
          <label htmlFor={`${id}-titulo`} className="text-sm font-semibold">
            Título
          </label>
          <Input id={`${id}-titulo`} value={texto(base.titulo)} maxLength={120} disabled={desabilitado} onChange={(e) => aoMudar({ ...base, titulo: e.target.value })} />
          <label htmlFor={`${id}-descricao`} className="text-sm font-semibold">
            Descrição
          </label>
          <Textarea id={`${id}-descricao`} value={texto(base.descricao)} maxLength={500} rows={3} disabled={desabilitado} onChange={(e) => aoMudar({ ...base, descricao: e.target.value })} />
          <label htmlFor={`${id}-prio`} className="text-sm font-semibold">
            Prioridade
          </label>
          <Select id={`${id}-prio`} value={texto(base.prioridade)} disabled={desabilitado} onChange={(e) => aoMudar({ ...base, prioridade: e.target.value })}>
            {catalogo.prioridades.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </Select>
        </>
      )}
      {acao === "atribuir_responsavel" && (
        <SeletorDePessoas
          rotulo="Responsável (@ ou nome)"
          pessoas={pessoas}
          selecionadas={base.usuario_id ? [texto(base.usuario_id)] : []}
          max={1}
          desabilitado={desabilitado}
          aoMudar={(ids) => aoMudar({ ...base, usuario_id: ids[0] ?? "" })}
        />
      )}
      {acao === "aplicar_etiqueta" && <EscolherEtiqueta id={id} etiquetaId={texto(base.etiqueta_id)} areasMesa={areasMesa} clienteMesa={clienteMesa} desabilitado={desabilitado} aoEscolher={(e) => aoMudar({ ...base, etiqueta_id: e })} />}
      {(acao === "aplicar_etiqueta" || acao === "atribuir_responsavel") && (
        <p className="m-0 text-xs text-texto-fraco">Precisa de um card antes no caminho (use “Criar card” primeiro).</p>
      )}
    </div>
  );
}

function EscolherEtiqueta({ id, etiquetaId, areasMesa, clienteMesa, desabilitado, aoEscolher }: { id: string; etiquetaId: string; areasMesa: readonly Area[]; clienteMesa: Props["clienteMesa"]; desabilitado: boolean; aoEscolher: (id: string) => void }) {
  const [areaId, setAreaId] = useState(areasMesa[0]?.id ?? "");
  const [lista, setLista] = useState<Etiqueta[]>([]);
  useEffect(() => {
    if (areaId === "") return;
    let vivo = true;
    void clienteMesa.etiquetas(areaId).then((r) => {
      if (vivo) setLista(r.ok ? r.dados.filter((e) => e.ativa) : []);
    });
    return () => {
      vivo = false;
    };
  }, [areaId, clienteMesa]);
  return (
    <>
      <label htmlFor={`${id}-etq-area`} className="text-sm font-semibold">
        Área da etiqueta
      </label>
      <Select id={`${id}-etq-area`} value={areaId} disabled={desabilitado} onChange={(e) => setAreaId(e.target.value)}>
        {areasMesa.map((a) => (
          <option key={a.id} value={a.id}>
            {a.nome}
          </option>
        ))}
      </Select>
      <label htmlFor={`${id}-etq`} className="text-sm font-semibold">
        Etiqueta
      </label>
      <Select id={`${id}-etq`} value={etiquetaId} disabled={desabilitado} onChange={(e) => aoEscolher(e.target.value)}>
        <option value="">Escolha…</option>
        {lista.map((e) => (
          <option key={e.id} value={e.id}>
            {e.nome}
          </option>
        ))}
      </Select>
    </>
  );
}
