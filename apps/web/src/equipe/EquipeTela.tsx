import { Download } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Abas, PainelDeAba } from "../components/ui/abas";
import { Alert } from "../components/ui/alert";
import { Button, ButtonLink } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { urlExportarEquipe } from "../lib/exportar";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { hashDaPessoa, useEquipeNoHash } from "../rota";
import type { ClienteEquipe, ResumoEquipe } from "./api";
import { Cargos } from "./Cargos";
import { GestaoEquipe } from "./GestaoEquipe";
import { EVENTO_ABA_EQUIPE } from "./ChatFlutuante";
import { Mensagens, type AreaDeRecado } from "./Mensagens";
import { Organograma } from "./Organograma";
import { PerfilPessoa } from "./PerfilPessoa";
import { PessoasAtividade } from "./PessoasAtividade";

export interface EquipeTelaProps {
  cliente: ClienteEquipe;
  usuarioId: string;
  areas: readonly AreaDeRecado[];
  agora?: Date;
  /** Chefia ou deputado: vê a aba Gestão (o banco confere de novo em cada chamada). */
  podeGerir?: boolean;
  /** Só o deputado concede ou retira papel global na Gestão. */
  ehDeputado?: boolean;
  /** O som de aviso da pessoa (preferência do banco), para o chat da aba Mensagens. */
  somAtivo?: boolean;
}

const BASE = "equipe";
type AbaDaEquipe = "pessoas" | "organograma" | "cargos" | "mensagens" | "gestao";
const ENDERECO_DA_ABA: Record<AbaDaEquipe, string> = {
  pessoas: "#/equipe",
  organograma: "#/equipe/organograma",
  cargos: "#/equipe/cargos",
  mensagens: "#/equipe/mensagens",
  gestao: "#/equipe/gestao",
};

/**
 * Equipe viva (`#/equipe`): "Pessoas & atividade" (presença, heatmap do gabinete e perfis em gaveta), "Organograma" (a árvore da
 * equipe), "Cargos" (níveis e o que cada um faz), "Mensagens" (mural, recados por área e conversas diretas) e "Gestão" (só chefia e
 * deputado). O endereço guia a tela: `#/equipe/pessoa/<id>` abre o perfil e
 * `#/equipe/mensagens/<id>` abre a conversa (é para onde o sininho e o botão "Enviar mensagem" apontam).
 */
export function EquipeTela({ cliente, usuarioId, areas, agora, podeGerir = false, ehDeputado = false, somAtivo = false }: EquipeTelaProps) {
  const pedido = useEquipeNoHash();
  // Quem não gere a equipe nunca vê a aba Gestão: o endereço #/equipe/gestao cai em Pessoas.
  const abaPermitida = useCallback((a: AbaDaEquipe): AbaDaEquipe => (a === "gestao" && !podeGerir ? "pessoas" : a), [podeGerir]);
  const [aba, setAba] = useState<AbaDaEquipe>(() => abaPermitida(pedido.aba));
  const [resumo, setResumo] = useState<ResumoEquipe | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  // O perfil aberto a partir do organograma (nas outras abas, quem manda é o endereço #/equipe/pessoa/<id>).
  const [perfilLocal, setPerfilLocal] = useState<string | null>(null);
  // Quem navegou de perfil em perfil (por "Reporta a" ou "Lidera") pode voltar passo a passo.
  const [pilhaDoPerfil, setPilhaDoPerfil] = useState<string[]>([]);

  // O endereço (sininho, perfil, Central) muda a aba; clicar na aba troca o endereço junto, para o F5 voltar aqui.
  useEffect(() => setAba(abaPermitida(pedido.aba)), [pedido.aba, abaPermitida]);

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
    const nova: AbaDaEquipe = abaPermitida(
      id === "mensagens" || id === "gestao" || id === "organograma" || id === "cargos" ? id : "pessoas",
    );
    setAba(nova);
    setPerfilLocal(null);
    setPilhaDoPerfil([]);
    window.history.replaceState(null, "", ENDERECO_DA_ABA[nova]);
    // replaceState não gera evento: avisa quem precisa saber da aba (o botão flutuante do chat some na aba Mensagens).
    window.dispatchEvent(new Event(EVENTO_ABA_EQUIPE));
  }

  function fecharPerfil() {
    setPerfilLocal(null);
    setPilhaDoPerfil([]);
    if (aba !== "pessoas") return; // aberto pelo organograma: o endereço nunca mudou
    window.history.replaceState(null, "", "#/equipe");
    // O hash mudou sem evento: reflete no estado local reabrindo a aba de pessoas.
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="etiqueta m-0 text-texto-fraco">Base30 · Gabinete Gabriel Costenaro</p>
          <h1 className="m-0 mt-1.5 font-display text-2xl font-extrabold tracking-tight text-texto sm:text-3xl">Equipe</h1>
          <p className="m-0 mt-1 text-sm text-texto-fraco">
            Quem está ativo, o que o gabinete entregou e as conversas internas. Tudo calculado de ações reais; o que você não
            pode ver nos cards aparece como atividade restrita.
          </p>
        </div>
        <ButtonLink href={urlExportarEquipe()} download variante="secundaria" className="shrink-0">
          <Download aria-hidden="true" focusable="false" size={16} />
          Exportar CSV
        </ButtonLink>
      </header>

      <Abas
        rotulo="Telas da Equipe"
        base={BASE}
        abas={[
          { id: "pessoas", rotulo: "Pessoas & atividade" },
          { id: "organograma", rotulo: "Organograma" },
          { id: "cargos", rotulo: "Cargos" },
          { id: "mensagens", rotulo: "Mensagens" },
          ...(podeGerir ? [{ id: "gestao", rotulo: "Gestão" }] : []),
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

      <PainelDeAba base={BASE} id="organograma" atual={aba}>
        {aba === "organograma" && <Organograma
            cliente={cliente}
            aoAbrirPessoa={(id) => {
              setPilhaDoPerfil([]);
              setPerfilLocal(id);
            }}
            somAtivo={somAtivo}
          />}
      </PainelDeAba>

      <PainelDeAba base={BASE} id="cargos" atual={aba}>
        {aba === "cargos" && <Cargos cliente={cliente} />}
      </PainelDeAba>

      <PainelDeAba base={BASE} id="mensagens" atual={aba}>
        {aba === "mensagens" && (
          <Mensagens
            cliente={cliente}
            usuarioId={usuarioId}
            membros={resumo?.membros ?? []}
            areas={areas}
            conversaCom={pedido.conversaCom}
            somAtivo={somAtivo}
          />
        )}
      </PainelDeAba>

      {podeGerir && (
        <PainelDeAba base={BASE} id="gestao" atual={aba}>
          {aba === "gestao" && <GestaoEquipe cliente={cliente} usuarioId={usuarioId} ehDeputado={ehDeputado} />}
        </PainelDeAba>
      )}

      {perfilLocal !== null && aba === "organograma" ? (
        <PerfilPessoa
          cliente={cliente}
          pessoaId={perfilLocal}
          aoFechar={fecharPerfil}
          aoAbrirPessoa={(id) => {
            setPilhaDoPerfil((p) => [...p, perfilLocal]);
            setPerfilLocal(id);
          }}
          {...(pilhaDoPerfil.length > 0
            ? {
                voltarPara: pilhaDoPerfil[pilhaDoPerfil.length - 1] as string,
                aoVoltar: () => {
                  setPerfilLocal(pilhaDoPerfil[pilhaDoPerfil.length - 1] ?? null);
                  setPilhaDoPerfil((p) => p.slice(0, -1));
                },
              }
            : {})}
        />
      ) : (
        pedido.pessoaId !== null &&
        aba === "pessoas" && (
          <PerfilPessoa
            cliente={cliente}
            pessoaId={pedido.pessoaId}
            aoFechar={fecharPerfil}
            aoAbrirPessoa={(id) => {
              window.location.hash = hashDaPessoa(id);
            }}
          />
        )
      )}
    </div>
  );
}
