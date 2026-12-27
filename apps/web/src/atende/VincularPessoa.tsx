import { UserPlus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { AvisoCifra } from "../components/ui/aviso-cifra";
import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { FalhaDeCarga } from "../components/ui/falha-carga";
import { Input } from "../components/ui/input";
import type { ClienteCrm, SugestaoPessoa } from "../crm/api";
import { mensagemErroAtende, type ClienteAtende, type DemandaDetalhe } from "./api";

/** Aqui quem falhou é o cadastro escolhido, não o contato do protocolo: a orientação de outros fluxos não serve. */
const ERROS_DO_VINCULO: Record<string, string> = {
  contato_ilegivel: "Este cadastro não pode ser vinculado agora: não foi possível abrir o contato dele.",
  pessoa_invalida: "Este cadastro não pode ser vinculado agora: ele não foi encontrado no CRM30.",
};

const MINIMO_BUSCA = 3;
const ATRASO_BUSCA_MS = 350;

export interface VincularPessoaProps {
  cliente: ClienteAtende;
  clienteCrm: ClienteCrm;
  demandaId: string;
  aoVincular: (demanda: DemandaDetalhe) => void;
}

/**
 * Liga um protocolo sem cadastro a uma pessoa do CRM30. Se o protocolo não tem contato, o servidor copia o do cadastro.
 * O vínculo não se desfaz pela tela, por isso pede confirmação.
 */
export function VincularPessoa({ cliente, clienteCrm, demandaId, aoVincular }: VincularPessoaProps) {
  const id = useId();
  const [aberto, setAberto] = useState(false);
  const [texto, setTexto] = useState("");
  const [sugestoes, setSugestoes] = useState<SugestaoPessoa[] | null>(null);
  const [escolhida, setEscolhida] = useState<SugestaoPessoa | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [erroBusca, setErroBusca] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const pedido = useRef(0);

  useEffect(() => {
    const q = texto.trim();
    const meu = ++pedido.current;
    setSugestoes(null);
    setErroBusca(null);
    if (q.length < MINIMO_BUSCA) return;
    const espera = window.setTimeout(() => {
      void clienteCrm.sugerir(q).then((r) => {
        if (meu !== pedido.current) return;
        if (r.ok) setSugestoes(r.dados.itens);
        else
          setErroBusca(
            r.status === 401 ? "Sua sessão terminou. Entre de novo para continuar." : "Não foi possível buscar na base agora.",
          );
      });
    }, ATRASO_BUSCA_MS);
    return () => window.clearTimeout(espera);
  }, [clienteCrm, texto, tentativa]);

  async function vincular() {
    if (!escolhida || enviando) return;
    setErro(null);
    setEnviando(true);
    const r = await cliente.vincularPessoa(demandaId, escolhida.id);
    setEnviando(false);
    if (!r.ok) {
      setErro(ERROS_DO_VINCULO[r.codigo] ?? mensagemErroAtende(r.codigo, r.status));
      return;
    }
    aoVincular(r.dados);
  }

  if (!aberto) {
    return (
      <Button variante="secundaria" tamanho="compacto" className="mt-2" onClick={() => setAberto(true)}>
        <UserPlus aria-hidden="true" focusable="false" size={14} />
        Vincular pessoa do CRM30
      </Button>
    );
  }

  return (
    <div className="mt-3 border-t border-borda pt-3">
      {erro && (
        <div className="mb-3">
          <Alert variante="perigo">{erro}</Alert>
        </div>
      )}
      {escolhida ? (
        <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-texto">
          <span className="min-w-0 flex-1">
            Vincular este protocolo a <strong>{escolhida.nome ?? "Sem nome"}</strong>? O vínculo não se desfaz pela tela.
          </span>
          <Button variante="fantasma" tamanho="compacto" disabled={enviando} onClick={() => setEscolhida(null)}>
            Escolher outra
          </Button>
          <Button variante="primaria" tamanho="compacto" disabled={enviando} onClick={() => void vincular()}>
            {enviando ? "Vinculando…" : "Confirmar vínculo"}
          </Button>
        </p>
      ) : (
        <>
          <Campo id={`${id}-busca`} rotulo="Buscar na base" dica="Palavra inteira do nome, telefone com DDD ou e-mail.">
            <Input
              id={`${id}-busca`}
              aria-describedby={`${id}-busca-dica`}
              maxLength={200}
              autoComplete="off"
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
            />
          </Campo>
          {erroBusca && (
            <div className="mb-2">
              <FalhaDeCarga texto={erroBusca} aoTentar={() => setTentativa((n) => n + 1)} />
            </div>
          )}
          {sugestoes !== null && sugestoes.length === 0 && <p className="m-0 mb-2 text-sm text-texto-fraco">Ninguém encontrado.</p>}
          <ul aria-label="Pessoas encontradas" className="m-0 mb-2 list-none space-y-1 p-0">
            {(sugestoes ?? []).map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  disabled={p.cifra_invalida === true}
                  onClick={() => setEscolhida(p)}
                  className="flex w-full cursor-pointer flex-wrap items-center gap-x-3 rounded-campo border border-borda-cartao bg-cartao px-3 py-2 text-left text-sm text-texto transicao disabled:cursor-not-allowed disabled:opacity-80 [@media(any-hover:hover)]:hover:enabled:bg-selecao"
                >
                  <span className="min-w-0 flex-1 truncate font-semibold">{p.cifra_invalida ? <AvisoCifra /> : (p.nome ?? "Sem nome")}</span>
                  <span className="text-xs text-texto-fraco tabular-nums">{p.contato.telefone ?? p.contato.email ?? "Sem contato"}</span>
                </button>
              </li>
            ))}
          </ul>
          <Button variante="fantasma" tamanho="compacto" onClick={() => setAberto(false)}>
            Cancelar
          </Button>
        </>
      )}
    </div>
  );
}
