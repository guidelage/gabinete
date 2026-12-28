import { useEffect, useId, useState, type FormEvent } from "react";

import type { Resultado } from "../mesa/api";
import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo, descritoPor } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import type { PreviaDaDemanda } from "./api";

export interface OpcaoDeArea {
  codigo: string;
  nome: string;
}
export interface DadosDaDemanda {
  area: string;
  titulo: string;
  prioridade: "baixa" | "media" | "alta";
  /** Só no "Encaminhar": entram depois que a pessoa escolhe o colega. */
  destinatario_id?: string;
  recado?: string;
}

/** Os motivos que o servidor devolve, em frase de tela. */
const O_QUE_FICA_DE_FORA: Record<string, string> = {
  disk30: "dados do Disk30",
  crm30: "dados do CRM30",
  territorio: "dados do Território",
  compromisso_pessoal: "compromissos pessoais",
  mural_restrito: "avisos de mural de outra área",
  cards_outra_area: "cards de outras áreas, inclusive nos totais",
  conversa_com_restrito: "perguntas e respostas feitas depois de um dado restrito",
  resposta_antiga: "respostas antigas, sem registro do que carregaram",
};

interface Props {
  aberto: boolean;
  aoFechar: () => void;
  titulo: string;
  /** Só as áreas em que a pessoa escreve. */
  areas: readonly OpcaoDeArea[];
  /** O que dizer quando `areas` vem vazia (carregando, sem permissão ou falha). */
  semAreas: string;
  areaInicial: string;
  tituloInicial: string;
  /** Texto do botão de envio (verbo primeiro): "Criar demanda", "Escolher destinatário". */
  rotuloDoBotao: string;
  aoConfirmar: (dados: DadosDaDemanda) => Promise<void>;
  /** Para conteúdo da Consulta30: o que o card não leva na área escolhida. Precisa ser a mesma função entre renders. */
  previa?: ((area: string) => Promise<Resultado<PreviaDaDemanda>>) | undefined;
}

/**
 * A pergunta que antecede "Virar demanda no Flow30" e "Encaminhar": título, área e prioridade do card. O card nasce
 * `interno`, no backlog; o servidor decide se a pessoa pode criar na área (a recusa volta como aviso).
 */
export function DialogoDemanda({ aberto, aoFechar, titulo, areas, semAreas, areaInicial, tituloInicial, rotuloDoBotao, aoConfirmar, previa }: Props) {
  const id = useId();
  const [escolhida, setArea] = useState(areaInicial);
  // A sugerida pode não ser uma área em que a pessoa escreve (ou a lista ainda não chegou).
  const area = areas.some((a) => a.codigo === escolhida) ? escolhida : (areas[0]?.codigo ?? "");
  const semArea = area === "";
  const [digitado, setDigitado] = useState<string | null>(null);
  const [conferida, setConferida] = useState<{ area: string; dados: PreviaDaDemanda | null } | null>(null);
  const [prioridade, setPrioridade] = useState<DadosDaDemanda["prioridade"]>("media");
  const [enviando, setEnviando] = useState(false);
  const conferindo = previa !== undefined && !semArea && conferida?.area !== area;
  const omissao = conferindo ? null : (conferida?.dados ?? null);
  // Enquanto a pessoa não mexe no título, ele segue o sugerido; pergunta que fica de fora não entra por ele.
  const nome = digitado ?? (omissao?.pergunta_omitida === true ? "Consulta30" : tituloInicial);
  const curto = nome.trim().length < 3;
  // O título sugerido com a pergunta já foi trocado acima; o que a pessoa digitou fica, com aviso.
  const avisarDoTitulo = omissao?.pergunta_omitida === true && digitado !== null;
  const descricaoDoTitulo = [descritoPor(`${id}-titulo`, curto ? "x" : undefined), avisarDoTitulo ? `${id}-titulo-aviso` : undefined]
    .filter(Boolean)
    .join(" ");
  const nomeDaArea = areas.find((a) => a.codigo === area)?.nome ?? area;

  useEffect(() => {
    if (previa === undefined || area === "") return;
    let vale = true;
    void previa(area).then((r) => {
      if (vale) setConferida({ area, dados: r.ok ? r.dados : null });
    });
    return () => {
      vale = false;
    };
  }, [area, previa]);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (curto || enviando || conferindo || semArea) return;
    setEnviando(true);
    await aoConfirmar({ area, titulo: nome.trim(), prioridade });
    setEnviando(false);
  }

  return (
    <Dialog
      aberto={aberto}
      aoFechar={aoFechar}
      titulo={titulo}
      sobretitulo="Flow30"
      rodape={
        <>
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button type="submit" form={`${id}-form`} variante="primaria" disabled={curto || enviando || conferindo || semArea}>
            {rotuloDoBotao}
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} onSubmit={(e) => void enviar(e)}>
        <Campo id={`${id}-titulo`} rotulo="Título do card" erro={curto ? "Use ao menos 3 caracteres." : undefined}>
          <Input
            id={`${id}-titulo`}
            value={nome}
            maxLength={160}
            aria-invalid={curto}
            aria-describedby={descricaoDoTitulo || undefined}
            onChange={(e) => setDigitado(e.target.value)}
          />
          {avisarDoTitulo && (
            <Alert variante="atencao" className="mt-2 mb-0">
              <p id={`${id}-titulo-aviso`} data-aviso-titulo className="m-0">
                Você editou o título e a pergunta fica de fora deste card. Se o título repetir a pergunta inteira, o card vai como
                “Consulta30”; confira se não sobrou dado dela.
              </p>
            </Alert>
          )}
        </Campo>
        {semArea ? (
          <p role="status" data-sem-areas className="m-0 mb-4 text-sm text-texto-fraco">
            {semAreas}
          </p>
        ) : (
          <Campo id={`${id}-area`} rotulo="Área responsável">
            <Seletor id={`${id}-area`} value={area} aoMudar={(escolha) => setArea(escolha)}>
              {areas.map((a) => (
                <option key={a.codigo} value={a.codigo}>
                  {a.nome}
                </option>
              ))}
            </Seletor>
          </Campo>
        )}
        <Campo id={`${id}-prioridade`} rotulo="Prioridade" dica="O card nasce interno, no backlog da área.">
          <Seletor id={`${id}-prioridade`} value={prioridade} aoMudar={(escolha) => setPrioridade(escolha as DadosDaDemanda["prioridade"])}>
            <option value="baixa">Baixa</option>
            <option value="media">Média</option>
            <option value="alta">Alta</option>
          </Seletor>
        </Campo>
      </form>
      {conferindo && (
        <p role="status" className="m-0 text-sm text-texto-fraco">
          Conferindo o que fica de fora…
        </p>
      )}
      {previa !== undefined && !semArea && !conferindo && omissao === null && (
        <Alert variante="atencao" className="mb-0">
          <p data-aviso-omissao className="m-0">
            Não foi possível conferir o que fica de fora. A regra de segurança do card vale do mesmo jeito ao criar.
          </p>
        </Alert>
      )}
      {omissao !== null && omissao.omitidos.length > 0 && (
        <Alert variante="atencao" className="mb-0">
          <div data-aviso-omissao>
            <p className="m-0 font-bold">
              Por regra de segurança do card,{" "}
              {omissao.sem_resposta ? `o card de ${nomeDaArea} vai sem a resposta` : `parte deste conteúdo fica de fora do card de ${nomeDaArea}`}:
            </p>
            <ul className="m-0 mt-1 list-disc pl-5">
              {omissao.omitidos.map((motivo) => (
                <li key={motivo}>{O_QUE_FICA_DE_FORA[motivo] ?? motivo}</li>
              ))}
            </ul>
            <p className="m-0 mt-1">
              Para um card focado, comece uma conversa nova e escolha em Fontes só os escopos do assunto, sem Disk30, CRM30 nem Território.
            </p>
          </div>
        </Alert>
      )}
    </Dialog>
  );
}
