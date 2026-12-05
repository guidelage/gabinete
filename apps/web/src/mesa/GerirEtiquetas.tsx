import { Carregando, EsqueletoTexto } from "../components/ui/esqueleto";
import { Check, EyeOff, Plus, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, Select, descritoPor } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { CORES_ETIQUETA, type Area, type ClienteMesa, type CorEtiqueta, type Etiqueta } from "./api";
import { EtiquetaPilula } from "./EtiquetaPilula";
import { CLASSE_ETIQUETA, ROTULO_COR, mensagemDeErro } from "./regras";

export const MAX_NOME_ETIQUETA = 40;
const DICA_NOME = "Curto e de trabalho (ex.: Ofício, Imprensa). Nunca dado de cidadão.";

interface GerirEtiquetasProps {
  cliente: ClienteMesa;
  area: Area;
  aoFechar: () => void;
  /** Avisa o quadro para recarregar o catálogo do filtro (e os cartões, que mostram as etiquetas). */
  aoMudar: () => void;
}

/** O mesmo que a API e o banco conferem: NFC, aparado, 1 a 40 caracteres, sem caractere de controle. */
export function nomeDeEtiquetaValido(bruto: string): string | null {
  const nome = bruto.normalize("NFC").trim();
  if (nome.length < 1 || nome.length > MAX_NOME_ETIQUETA || /\p{Cc}/u.test(nome)) return null;
  return nome;
}

/**
 * Gerir etiquetas (migration 0015): criar e desativar ou reativar. Abre pelo painel "Filtrar", só para quem gere
 * (coordenação da área ou chefia), sem ocupar a barra da Mesa. Etiqueta não se apaga nem se renomeia: desativada, sai
 * das novas marcações e continua nos cards que já a têm. O botão de cada linha só aparece se o banco disser que a pessoa
 * gere aquela etiqueta (`pode_gerir`).
 */
export function GerirEtiquetas({ cliente, area, aoFechar, aoMudar }: GerirEtiquetasProps) {
  const base = useId();
  const [lista, setLista] = useState<Etiqueta[] | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [nome, setNome] = useState("");
  const [cor, setCor] = useState<CorEtiqueta>("azul");
  const [escopo, setEscopo] = useState<"area" | "gabinete">(area.gere_etiquetas ? "area" : "gabinete");
  const [erroNome, setErroNome] = useState<string | undefined>(undefined);
  const [ocupado, setOcupado] = useState(false);
  const [anuncio, setAnuncio] = useState("");
  const [criando, setCriando] = useState(false);

  const carregar = useCallback(async () => {
    const r = await cliente.etiquetas(area.id, true);
    if (r.ok) setLista(r.dados);
    else setFalha(mensagemDeErro(r));
  }, [cliente, area.id]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function criar(e: FormEvent) {
    e.preventDefault();
    if (ocupado) return;
    const valido = nomeDeEtiquetaValido(nome);
    if (valido === null) {
      setErroNome(`Dê um nome de 1 a ${MAX_NOME_ETIQUETA} caracteres.`);
      document.getElementById(`${base}-nome`)?.focus();
      return;
    }
    setErroNome(undefined);
    setFalha(null);
    setOcupado(true);
    const r = await cliente.criarEtiqueta({ area_id: escopo === "area" ? area.id : null, nome: valido, cor });
    setOcupado(false);
    if (!r.ok) {
      if (r.codigo === "etiqueta_duplicada" || r.codigo === "nome_invalido") setErroNome(mensagemDeErro(r));
      else setFalha(mensagemDeErro(r));
      return;
    }
    setNome("");
    setCriando(false);
    setAnuncio(`Etiqueta "${r.dados.nome}" criada.`);
    await carregar();
    aoMudar();
  }

  async function alternar(etq: Etiqueta) {
    setFalha(null);
    setOcupado(true);
    const r = await cliente.mudarEtiqueta(etq.id, !etq.ativa);
    setOcupado(false);
    if (!r.ok) {
      setFalha(mensagemDeErro(r));
      return;
    }
    setAnuncio(`Etiqueta "${etq.nome}" ${r.dados.ativa ? "reativada" : "desativada"}.`);
    await carregar();
    aoMudar();
  }

  const doGabinete = (lista ?? []).filter((e) => e.area_id === null);
  const daArea = (lista ?? []).filter((e) => e.area_id !== null);
  const escolheEscopo = area.gere_etiquetas && area.gere_etiquetas_gabinete;

  function secao(titulo: string, itens: Etiqueta[]) {
    return (
      <section aria-label={titulo} className="mb-4">
        <h3 className="etiqueta m-0 mb-2 text-texto-fraco">{titulo}</h3>
        {itens.length === 0 ? (
          <p className="m-0 text-sm text-texto-fraco">Nenhuma etiqueta.</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {itens.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-2 border-b border-borda py-1.5 last:border-b-0">
                <EtiquetaPilula etiqueta={e} />
                {!e.ativa && <Badge>Desativada</Badge>}
                <span className="min-w-0 flex-1 text-xs text-texto-fraco tabular-nums">
                  {e.em_uso === 0 ? "sem uso" : `em ${e.em_uso} ${e.em_uso === 1 ? "card" : "cards"}`}
                </span>
                {e.pode_gerir && (
                  <Button
                    tamanho="compacto"
                    variante="fantasma"
                    disabled={ocupado}
                    aria-label={`${e.ativa ? "Desativar" : "Reativar"} etiqueta: ${e.nome}`}
                    onClick={() => void alternar(e)}
                  >
                    {e.ativa ? (
                      <EyeOff aria-hidden="true" focusable="false" size={14} />
                    ) : (
                      <RotateCcw aria-hidden="true" focusable="false" size={14} />
                    )}
                    {e.ativa ? "Desativar" : "Reativar"}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  return (
    <Dialog aberto aoFechar={aoFechar} sobretitulo={`Flow30 · ${area.nome}`} titulo="Gerenciar etiquetas">
      <p className="sr-only" aria-live="polite">
        {anuncio}
      </p>
      {falha && <Alert variante="perigo">{falha}</Alert>}

      <div className="mb-4 flex items-center justify-between gap-2">
        <p className="m-0 text-xs text-texto-fraco">
          Desativar não apaga: a etiqueta sai das novas marcações e continua nos cards que já a têm.
        </p>
        <Button
          type="button"
          variante="secundaria"
          tamanho="compacto"
          aria-expanded={criando}
          aria-controls={`${base}-form`}
          className="shrink-0"
          onClick={() => {
            setCriando(true);
            requestAnimationFrame(() => document.getElementById(`${base}-nome`)?.focus());
          }}
          hidden={criando}
        >
          <Plus aria-hidden="true" focusable="false" size={16} />
          Nova etiqueta
        </Button>
      </div>
      <form
        id={`${base}-form`}
        onSubmit={(e) => void criar(e)}
        noValidate
        hidden={!criando}
        className="mb-5 rounded-painel border border-borda p-3"
      >
        <h3 className="etiqueta m-0 mb-3 text-texto-fraco">Nova etiqueta</h3>
        <Campo
          id={`${base}-nome`}
          rotulo="Nome"
          dica={DICA_NOME}
          {...(erroNome !== undefined ? { erro: erroNome } : {})}
        >
          <Input
            id={`${base}-nome`}
            value={nome}
            maxLength={MAX_NOME_ETIQUETA}
            aria-invalid={erroNome !== undefined}
            aria-describedby={descritoPor(`${base}-nome`, erroNome, DICA_NOME)}
            onChange={(e) => setNome(e.target.value)}
          />
        </Campo>
        <fieldset className="m-0 mb-4 border-0 p-0">
          <legend className="mb-1.5 p-0 text-sm font-semibold">Cor</legend>
          <div className="grid grid-cols-4 gap-2">
            {CORES_ETIQUETA.map((c) => (
              <label
                key={c}
                className={`relative flex h-9 cursor-pointer items-center justify-center gap-1 rounded-campo border text-xs font-medium transicao has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-foco ${CLASSE_ETIQUETA[c]} ${cor === c ? "ring-2 ring-texto" : ""}`}
              >
                <input
                  type="radio"
                  name={`${base}-cor`}
                  value={c}
                  checked={cor === c}
                  onChange={() => setCor(c)}
                  className="sr-only"
                />
                {cor === c && <Check aria-hidden="true" focusable="false" size={12} />}
                {ROTULO_COR[c]}
              </label>
            ))}
          </div>
        </fieldset>
        {escolheEscopo && (
          <Campo id={`${base}-escopo`} rotulo="Vale para">
            <Select
              id={`${base}-escopo`}
              value={escopo}
              className="sm:w-72"
              onChange={(e) => setEscopo(e.target.value === "gabinete" ? "gabinete" : "area")}
            >
              <option value="area">Só a área {area.nome}</option>
              <option value="gabinete">O gabinete inteiro</option>
            </Select>
          </Campo>
        )}
        {!escolheEscopo && (
          <p className="mt-0 mb-3 text-sm text-texto-fraco">
            {escopo === "area" ? `Vale só para a área ${area.nome}.` : "Vale para o gabinete inteiro."}
          </p>
        )}
        <Button type="submit" variante="primaria" disabled={ocupado}>
          <Plus aria-hidden="true" focusable="false" size={16} />
          Criar etiqueta
        </Button>
        <Button
          type="button"
          variante="fantasma"
          className="ml-2"
          disabled={ocupado}
          onClick={() => {
            setCriando(false);
            setErroNome(undefined);
          }}
        >
          Cancelar
        </Button>
      </form>

      {lista === null && !falha ? (
        <Carregando>
          <EsqueletoTexto linhas={4} />
        </Carregando>
      ) : (
        <>
          {secao("Do gabinete", doGabinete)}
          {secao(`Da área ${area.nome}`, daArea)}
        </>
      )}
    </Dialog>
  );
}
