import { KeyRound, ShieldCheck, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Campo, descritoPor } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { Tooltip } from "../components/ui/Tooltip";
import { useAvisos } from "../components/ui/toast";
import type { Falha } from "../mesa/api";
import { dataHora, mensagemDeErro } from "../mesa/regras";
import type { ClienteCofre, ConectorDoCofre, IdDoConectorCofre, OrigemDaChave } from "./api-cofre";
import type { ClienteSaude, EstadoDaSaude } from "./api-saude";

const ORIGEM: Record<OrigemDaChave, { rotulo: string; variante: "sucesso" | "neutro" }> = {
  cofre: { rotulo: "Cofre", variante: "sucesso" },
  env: { rotulo: ".env", variante: "neutro" },
  nenhuma: { rotulo: "Não configurado", variante: "neutro" },
};
const ROTULO_ESTADO: Record<EstadoDaSaude, string> = {
  ok: "saudável",
  atencao: "atenção",
  erro: "com erro",
  desligado: "desligado",
  nao_configurado: "não configurado",
};

interface Props {
  conector: IdDoConectorCofre | null;
  aoFechar: () => void;
  /** Depois de salvar ou remover: quem abriu recarrega o painel de saúde. */
  aoMudar: () => void;
  cliente: ClienteCofre;
  clienteSaude?: ClienteSaude | undefined;
}

/**
 * "Configurar chaves" de um conector (PR #66, ADR 0018). Só a chefia e o deputado chegam aqui (o servidor confere de novo).
 * O segredo é digitado num campo de senha, vai por PUT cifrado no Cofre e NUNCA volta: a tela mostra só a origem (Cofre,
 * .env ou não configurado) e uma máscara com os 4 últimos caracteres. Campo em branco não muda nada.
 */
export function CofreDialogo({ conector, aoFechar, aoMudar, cliente, clienteSaude }: Props) {
  const id = useId();
  const { avisar } = useAvisos();
  const [dados, setDados] = useState<ConectorDoCofre | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [valores, setValores] = useState<Record<string, string>>({});
  const [ocupado, setOcupado] = useState(false);
  const [removendo, setRemovendo] = useState<string | null>(null);
  const [resultado, setResultado] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    if (conector === null) return;
    const r = await cliente.estado();
    if (!r.ok) return setFalha(r);
    setFalha(null);
    setAviso(r.dados.aviso);
    setDados(r.dados.conectores.find((c) => c.id === conector) ?? null);
  }, [cliente, conector]);

  useEffect(() => {
    setDados(null);
    setValores({});
    setResultado(null);
    setRemovendo(null);
    void carregar();
  }, [carregar]);

  const preenchidos = Object.fromEntries(Object.entries(valores).filter(([, v]) => v.trim() !== ""));
  const nada = Object.keys(preenchidos).length === 0;

  async function salvar(e: FormEvent, testar: boolean) {
    e.preventDefault();
    if (conector === null || nada || ocupado) return;
    setOcupado(true);
    setResultado(null);
    const r = await cliente.gravar(conector, preenchidos);
    if (!r.ok) {
      setOcupado(false);
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    setValores({}); // o segredo digitado some da memória da tela assim que o servidor guardou
    setAviso(r.dados.aviso);
    setDados(r.dados.conectores.find((c) => c.id === conector) ?? null);
    aoMudar();
    if (testar && clienteSaude !== undefined) {
      const t = await clienteSaude.testar(conector);
      setResultado(t.ok ? `Teste: ${ROTULO_ESTADO[t.dados.estado]}.` : mensagemDeErro(t));
      aoMudar();
    } else {
      avisar("Chaves guardadas no Cofre");
    }
    setOcupado(false);
  }

  async function remover(chave: string) {
    if (conector === null) return;
    setOcupado(true);
    const r = await cliente.remover(conector, chave);
    setOcupado(false);
    setRemovendo(null);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    setDados(r.dados.conectores.find((c) => c.id === conector) ?? null);
    aoMudar();
    avisar("Chave removida do Cofre");
  }

  return (
    <Dialog
      aberto={conector !== null}
      aoFechar={aoFechar}
      titulo={dados !== null ? `Configurar chaves: ${dados.rotulo}` : "Configurar chaves"}
      sobretitulo="Cofre de integrações"
      rodape={
        <>
          <Button variante="fantasma" onClick={aoFechar}>
            Fechar
          </Button>
          {clienteSaude !== undefined && (
            <Button type="button" variante="secundaria" disabled={nada || ocupado} onClick={(e) => void salvar(e, true)}>
              Salvar e testar
            </Button>
          )}
          <Button type="submit" form={`${id}-form`} variante="primaria" disabled={nada || ocupado}>
            Salvar no Cofre
          </Button>
        </>
      }
    >
      {falha !== null && <Alert variante="perigo">{mensagemDeErro(falha)}</Alert>}
      {dados === null && falha === null && (
        <Carregando>
          <Esqueleto className="h-40 w-full" />
        </Carregando>
      )}
      {aviso !== null && <Alert variante="atencao">{aviso}</Alert>}
      {dados !== null && (
        <form id={`${id}-form`} onSubmit={(e) => void salvar(e, false)} autoComplete="off">
          <p className="m-0 mb-4 flex items-start gap-2 text-sm text-texto-fraco">
            <ShieldCheck aria-hidden="true" focusable="false" size={16} className="mt-0.5 shrink-0" />
            Os valores ficam cifrados no banco e nunca voltam para esta tela. O Cofre vale mais que o arquivo .env. Deixe em branco o que não quer mudar.
          </p>
          {dados.campos.map((c) => {
            const campoId = `${id}-${c.chave}`;
            return (
              <Campo
                key={c.chave}
                id={campoId}
                rotulo={c.rotulo}
                dica={c.dica}
              >
                <div className="mb-1.5 flex flex-wrap items-center gap-2 text-sm">
                  <Badge variante={ORIGEM[c.origem].variante}>{ORIGEM[c.origem].rotulo}</Badge>
                  {c.mascara !== null && <span className="tabular-nums text-texto-fraco">{c.mascara}</span>}
                  {c.origem === "cofre" && c.atualizado_em !== null && (
                    <span className="text-xs text-texto-fraco">
                      {dataHora(c.atualizado_em)}
                      {c.atualizado_por !== null && <> · {c.atualizado_por.nome}</>}
                    </span>
                  )}
                  {c.origem === "cofre" &&
                    (removendo === c.chave ? (
                      <span className="ml-auto inline-flex items-center gap-2">
                        <Button variante="fantasma" tamanho="compacto" onClick={() => setRemovendo(null)}>
                          Manter
                        </Button>
                        <Button variante="perigo" tamanho="compacto" disabled={ocupado} onClick={() => void remover(c.chave)}>
                          Remover do Cofre
                        </Button>
                      </span>
                    ) : (
                      <Tooltip content="Remover do Cofre (volta o valor do .env, se houver)">
                        <button
                          type="button"
                          aria-label={`Remover ${c.rotulo} do Cofre`}
                          onClick={() => setRemovendo(c.chave)}
                          className="ml-auto inline-flex size-7 cursor-pointer items-center justify-center rounded-campo border border-transparent text-texto-fraco transicao hover:border-borda-campo hover:text-perigo"
                        >
                          <Trash2 aria-hidden="true" focusable="false" size={15} />
                        </button>
                      </Tooltip>
                    ))}
                </div>
                <div className="relative">
                  <KeyRound aria-hidden="true" focusable="false" size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-texto-fraco" />
                  <Input
                    id={campoId}
                    type={c.sensivel ? "password" : "text"}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={2048}
                    className="pl-9"
                    placeholder={c.configurado ? "Deixe em branco para manter" : "Cole o valor aqui"}
                    value={valores[c.chave] ?? ""}
                    aria-describedby={descritoPor(campoId, undefined, c.dica)}
                    onChange={(e) => setValores((v) => ({ ...v, [c.chave]: e.target.value }))}
                  />
                </div>
              </Campo>
            );
          })}
          {resultado !== null && (
            <p role="status" className="m-0 text-sm font-medium">
              {resultado}
            </p>
          )}
        </form>
      )}
    </Dialog>
  );
}
