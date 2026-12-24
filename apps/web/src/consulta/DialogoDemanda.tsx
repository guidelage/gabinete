import { useId, useState, type FormEvent } from "react";

import { Button } from "../components/ui/button";
import { Campo, descritoPor } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";

export interface OpcaoDeArea {
  codigo: string;
  nome: string;
}
export interface DadosDaDemanda {
  area: string;
  titulo: string;
  prioridade: "baixa" | "media" | "alta";
}

interface Props {
  aberto: boolean;
  aoFechar: () => void;
  titulo: string;
  areas: readonly OpcaoDeArea[];
  areaInicial: string;
  tituloInicial: string;
  /** Texto do botão de envio (verbo primeiro): "Criar demanda", "Criar e encaminhar". */
  rotuloDoBotao: string;
  aoConfirmar: (dados: DadosDaDemanda) => Promise<void>;
}

/**
 * A pergunta que antecede "Virar demanda no Flow30" e "Encaminhar": título, área e prioridade do card. O card nasce
 * `interno`, no backlog; o servidor decide se a pessoa pode criar na área (a recusa volta como aviso).
 */
export function DialogoDemanda({ aberto, aoFechar, titulo, areas, areaInicial, tituloInicial, rotuloDoBotao, aoConfirmar }: Props) {
  const id = useId();
  const [area, setArea] = useState(areaInicial);
  const [nome, setNome] = useState(tituloInicial);
  const [prioridade, setPrioridade] = useState<DadosDaDemanda["prioridade"]>("media");
  const [enviando, setEnviando] = useState(false);
  const curto = nome.trim().length < 3;

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (curto || enviando) return;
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
          <Button type="submit" form={`${id}-form`} variante="primaria" disabled={curto || enviando}>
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
            aria-describedby={descritoPor(`${id}-titulo`, curto ? "x" : undefined)}
            onChange={(e) => setNome(e.target.value)}
          />
        </Campo>
        <Campo id={`${id}-area`} rotulo="Área responsável">
          <Seletor id={`${id}-area`} value={area} aoMudar={(escolha) => setArea(escolha)}>
            {areas.map((a) => (
              <option key={a.codigo} value={a.codigo}>
                {a.nome}
              </option>
            ))}
          </Seletor>
        </Campo>
        <Campo id={`${id}-prioridade`} rotulo="Prioridade" dica="O card nasce interno, no backlog da área.">
          <Seletor id={`${id}-prioridade`} value={prioridade} aoMudar={(escolha) => setPrioridade(escolha as DadosDaDemanda["prioridade"])}>
            <option value="baixa">Baixa</option>
            <option value="media">Média</option>
            <option value="alta">Alta</option>
          </Seletor>
        </Campo>
      </form>
    </Dialog>
  );
}
