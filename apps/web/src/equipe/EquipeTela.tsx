import { useCallback, useEffect, useState } from "react";

import { Abas, PainelDeAba } from "../components/ui/abas";
import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { useEquipeNoHash } from "../rota";
import type { ClienteEquipe, ResumoEquipe } from "./api";
import { Mensagens, type AreaDeRecado } from "./Mensagens";
import { PerfilPessoa } from "./PerfilPessoa";
import { PessoasAtividade } from "./PessoasAtividade";

export interface EquipeTelaProps {
  cliente: ClienteEquipe;
  usuarioId: string;
  areas: readonly AreaDeRecado[];
  agora?: Date;
}

const BASE = "equipe";
type AbaDaEquipe = "pessoas" | "mensagens";

/**
 * Equipe viva (`#/equipe`): "Pessoas & atividade" (presença, heatmap do gabinete e perfis em gaveta) e "Mensagens" (mural,
 * recados por área e conversas diretas). O endereço guia a tela: `#/equipe/pessoa/<id>` abre o perfil e
 * `#/equipe/mensagens/<id>` abre a conversa (é para onde o sininho e o botão "Enviar mensagem" apontam).
 */
export function EquipeTela({ cliente, usuarioId, areas, agora }: EquipeTelaProps) {
  const pedido = useEquipeNoHash();
  const [aba, setAba] = useState<AbaDaEquipe>(pedido.aba);
  const [resumo, setResumo] = useState<ResumoEquipe | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);

  // O endereço (sininho, perfil, Central) muda a aba; clicar na aba troca o endereço junto, para o F5 voltar aqui.
  useEffect(() => setAba(pedido.aba), [pedido.aba]);

  const carregar = useCallback(async () => {
    const r = await cliente.resumo();
    if (r.ok) {
      setResumo(r.dados);
      setFalha(null);
    } else setFalha(r);
  }, [cliente]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  function mudarAba(id: string) {
    const nova: AbaDaEquipe = id === "mensagens" ? "mensagens" : "pessoas";
    setAba(nova);
    window.history.replaceState(null, "", nova === "mensagens" ? "#/equipe/mensagens" : "#/equipe");
  }

  function fecharPerfil() {
    window.history.replaceState(null, "", "#/equipe");
    // O hash mudou sem evento: reflete no estado local reabrindo a aba de pessoas.
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }

  return (
    <div className="space-y-5 pb-4">
      <header className="min-w-0">
        <p className="etiqueta m-0 text-texto-fraco">Base30 · Gabinete Gabriel Costenaro</p>
        <h1 className="m-0 mt-1.5 font-display text-2xl font-extrabold tracking-tight text-texto sm:text-3xl">Equipe</h1>
        <p className="m-0 mt-1 text-sm text-texto-fraco">
          Quem está ativo, o que o gabinete entregou e as conversas internas. Tudo calculado de ações reais; o que você não
          pode ver nos cards aparece como atividade restrita.
        </p>
      </header>

      <Abas
        rotulo="Telas da Equipe"
        base={BASE}
        abas={[
          { id: "pessoas", rotulo: "Pessoas & atividade" },
          { id: "mensagens", rotulo: "Mensagens" },
        ]}
        atual={aba}
        aoMudar={mudarAba}
      />

      {falha !== null && (
        <Alert
          variante="perigo"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={() => void carregar()}>
              Tentar de novo
            </Button>
          }
        >
          {mensagemDeErro(falha)}
        </Alert>
      )}

      <PainelDeAba base={BASE} id="pessoas" atual={aba}>
        {resumo === null && falha === null && (
          <Carregando>
            <Esqueleto className="mb-3 h-16 w-full" />
            <Esqueleto className="h-64 w-full" />
          </Carregando>
        )}
        {resumo !== null && <PessoasAtividade resumo={resumo} pessoaAbertaId={pedido.pessoaId} {...(agora ? { agora } : {})} />}
      </PainelDeAba>

      <PainelDeAba base={BASE} id="mensagens" atual={aba}>
        {aba === "mensagens" && (
          <Mensagens
            cliente={cliente}
            usuarioId={usuarioId}
            membros={resumo?.membros ?? []}
            areas={areas}
            conversaCom={pedido.conversaCom}
          />
        )}
      </PainelDeAba>

      {pedido.pessoaId !== null && aba === "pessoas" && (
        <PerfilPessoa cliente={cliente} pessoaId={pedido.pessoaId} aoFechar={fecharPerfil} />
      )}
    </div>
  );
}
