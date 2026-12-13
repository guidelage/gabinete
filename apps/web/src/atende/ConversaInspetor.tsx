import { ArrowUpRight, FolderOpen, Loader2, RefreshCw, ShieldCheck, Sparkles, UserRoundCheck, UserRoundX } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Badge } from "../components/ui/badge";
import { Button, ButtonLink } from "../components/ui/button";
import { Tooltip } from "../components/ui/Tooltip";
import { useAvisos } from "../components/ui/toast";
import { hashDoDossie, hashDoProtocolo, irSemTransicao } from "../rota";
import { ROTULO_URGENCIA, mensagemErroConversa, type ClienteConversas, type DetalheConversa } from "./api-conversas";

function Cartao({ titulo, selo, children }: { titulo: string; selo?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={titulo} className="flex flex-col gap-3 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <header className="flex items-center justify-between gap-2">
        <h3 className="m-0 font-display text-sm font-bold">{titulo}</h3>
        {selo}
      </header>
      {children}
    </section>
  );
}

const Linha = ({ rotulo, valor }: { rotulo: string; valor: string | null }) =>
  valor === null || valor === "" ? null : (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <dt className="shrink-0 text-texto-fraco">{rotulo}</dt>
      <dd className="m-0 min-w-0 text-right font-semibold text-texto">{valor}</dd>
    </div>
  );

interface Props {
  detalhe: DetalheConversa;
  cliente: ClienteConversas;
  /** Quem tem acesso ao CRM30 vê o botão do Dossiê 360°. */
  podeAbrirDossie: boolean;
  aoMudou: () => void;
}

/**
 * Coluna 3 (Inspetor): "Leitura da IA" (resumo, urgência, tema, local, órgão e o selo Modo local ou BYOK) e o card
 * "Cidadão (CRM30)". A leitura roda localmente por padrão; o modo BYOK só envia o texto depois de tirar CPF, telefone e
 * e-mail. "Abrir protocolo" cria o protocolo 1:1 já preenchido com o que a leitura achou.
 */
export function ConversaInspetor({ detalhe, cliente, podeAbrirDossie, aoMudou }: Props) {
  const { avisar } = useAvisos();
  const [lendo, setLendo] = useState(false);
  const [abrindo, setAbrindo] = useState(false);
  const { conversa, leitura_ia: leitura, cidadao } = detalhe;

  async function atualizar() {
    setLendo(true);
    const r = await cliente.leituraIa(conversa.id);
    setLendo(false);
    if (!r.ok) {
      avisar(mensagemErroConversa(r), "erro");
      return;
    }
    avisar("Leitura atualizada");
    aoMudou();
  }

  async function abrirProtocolo() {
    setAbrindo(true);
    const r = await cliente.abrirProtocolo(conversa.id);
    setAbrindo(false);
    if (!r.ok) {
      avisar(mensagemErroConversa(r), "erro");
      return;
    }
    avisar(`Protocolo ${r.dados.protocolo} aberto`);
    aoMudou();
    irSemTransicao(hashDoProtocolo(r.dados.demanda_id));
  }

  const local = leitura?.bairro != null ? [leitura.bairro, leitura.municipio_nome].filter(Boolean).join(", ") : (leitura?.municipio_nome ?? null);
  return (
    <aside aria-label="Inspetor da conversa" className="flex min-h-0 flex-col gap-3 overflow-y-auto">
      <Cartao
        titulo="Leitura da IA"
        selo={
          leitura !== null ? (
            <Badge>{leitura.modo === "byok" ? "BYOK" : "Modo local"}</Badge>
          ) : undefined
        }
      >
        {leitura === null ? (
          <p className="m-0 text-sm text-texto-fraco">Ainda sem leitura. Ela resume o pedido, a urgência e o local, sem enviar nada para fora no modo local.</p>
        ) : (
          <>
            <p className="m-0 text-sm text-texto">{leitura.resumo}</p>
            <dl className="m-0 flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <dt className="text-texto-fraco">Urgência</dt>
                <dd className="m-0">
                  <Badge variante={leitura.urgencia === "alta" ? "perigo" : leitura.urgencia === "media" ? "destaque" : "neutro"}>{ROTULO_URGENCIA[leitura.urgencia]}</Badge>
                </dd>
              </div>
              <Linha rotulo="Tema" valor={leitura.tema} />
              <Linha rotulo="Local" valor={local} />
              <Linha rotulo="Órgão" valor={leitura.orgao_sigla !== null ? `${leitura.orgao_sigla}${leitura.orgao_nome ? ` · ${leitura.orgao_nome}` : ""}` : leitura.orgao_nome} />
            </dl>
            {leitura.sinais.length > 0 && (
              <p className="m-0 text-xs text-texto-fraco">Sinais: {leitura.sinais.join(", ")}.</p>
            )}
          </>
        )}
        <div className="flex flex-wrap gap-2">
          <Tooltip content={leitura === null ? "Gerar a leitura desta conversa" : "Reler a conversa e atualizar a leitura"}>
            <Button variante="secundaria" tamanho="compacto" disabled={lendo || !detalhe.pode_escrever} onClick={() => void atualizar()}>
              {lendo ? <Loader2 aria-hidden="true" focusable="false" size={14} className="animate-spin" /> : leitura === null ? <Sparkles aria-hidden="true" focusable="false" size={14} /> : <RefreshCw aria-hidden="true" focusable="false" size={14} />}
              {leitura === null ? "Gerar leitura" : "Atualizar leitura"}
            </Button>
          </Tooltip>
        </div>
        {conversa.demanda_id !== null ? (
          <ButtonLink href={hashDoProtocolo(conversa.demanda_id)} variante="secundaria" className="w-full justify-center">
            <FolderOpen aria-hidden="true" focusable="false" size={16} />
            Abrir protocolo {detalhe.protocolo ?? ""}
          </ButtonLink>
        ) : (
          <Tooltip content="Cria o protocolo 1:1 já preenchido com a leitura">
            <Button variante="primaria" className="w-full justify-center" disabled={abrindo || !detalhe.pode_escrever} onClick={() => void abrirProtocolo()}>
              {abrindo ? <Loader2 aria-hidden="true" focusable="false" size={16} className="animate-spin" /> : <FolderOpen aria-hidden="true" focusable="false" size={16} />}
              Abrir protocolo no Disk30
            </Button>
          </Tooltip>
        )}
      </Cartao>

      <Cartao
        titulo="Cidadão (CRM30)"
        selo={
          cidadao.vinculado ? (
            <Badge variante="sucesso">
              <UserRoundCheck aria-hidden="true" focusable="false" size={12} className="mr-1" />
              Vinculado
            </Badge>
          ) : (
            <Badge>
              <UserRoundX aria-hidden="true" focusable="false" size={12} className="mr-1" />
              Sem cadastro
            </Badge>
          )
        }
      >
        <p className="m-0 text-sm text-texto">
          <span className="font-semibold tabular-nums">{cidadao.protocolos}</span>{" "}
          {cidadao.protocolos === 1 ? "protocolo" : "protocolos"} deste cidadão.
        </p>
        {cidadao.vinculado && cidadao.pessoa_id !== null ? (
          podeAbrirDossie ? (
            <ButtonLink href={hashDoDossie(cidadao.pessoa_id)} variante="secundaria" className="w-full justify-center">
              Abrir Dossiê 360°
              <ArrowUpRight aria-hidden="true" focusable="false" size={14} />
            </ButtonLink>
          ) : (
            <p className="m-0 text-xs text-texto-fraco">O dossiê é restrito a quem tem acesso ao CRM30.</p>
          )
        ) : (
          <p className="m-0 text-xs text-texto-fraco">Este contato ainda não está vinculado a um cadastro do CRM30.</p>
        )}
        <p className="m-0 flex items-center gap-1.5 text-xs text-texto-fraco">
          <ShieldCheck aria-hidden="true" focusable="false" size={13} />
          Telefone e nome ficam cifrados; a tela só mostra o que o seu perfil pode ver.
        </p>
      </Cartao>
    </aside>
  );
}
