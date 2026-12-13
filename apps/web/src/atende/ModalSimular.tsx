import { FileText, Image as IconeImagem, Mic, Type } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/campos";
import { SegmentedControl, type OpcaoSegmento } from "../components/ui/segmented-control";
import { useAvisos } from "../components/ui/toast";
import { mensagemErroConversa, type ClienteConversas } from "./api-conversas";

type TipoSimulado = "texto" | "imagem" | "documento" | "audio";

const TIPOS: readonly OpcaoSegmento<TipoSimulado>[] = [
  { valor: "texto", rotulo: "Texto" },
  { valor: "imagem", rotulo: "Imagem" },
  { valor: "documento", rotulo: "PDF" },
  { valor: "audio", rotulo: "Áudio" },
];

const MODELO: Record<TipoSimulado, string> = {
  texto: "Bom dia, a rua aqui no bairro está sem iluminação há uma semana.",
  imagem: "Segue a foto do buraco na calçada.",
  documento: "Segue o ofício da associação de moradores.",
  audio: "Enviei um áudio explicando o problema.",
};

interface Props {
  aberto: boolean;
  aoFechar: () => void;
  cliente: ClienteConversas;
  /** Chamado com o id da conversa criada (ou reaproveitada) para a tela abri-la. */
  aoSimulado: (conversaId: string) => void;
}

/**
 * Só em desenvolvimento: finge uma mensagem do cidadão (texto, imagem, PDF ou áudio com transcrição) para testar a tela
 * sem WhatsApp. Os arquivos são sintéticos e saem do servidor, nunca do computador de quem testa. Nenhum dado real.
 */
export function ModalSimular({ aberto, aoFechar, cliente, aoSimulado }: Props) {
  const { avisar } = useAvisos();
  const base = useId();
  const [tipo, setTipo] = useState<TipoSimulado>("texto");
  const [telefone, setTelefone] = useState("(21) 98765-4321");
  const [nome, setNome] = useState("Maria da Silva (teste)");
  const [texto, setTexto] = useState(MODELO.texto);
  const [transcricao, setTranscricao] = useState("Tem um buraco enorme na minha rua e já faz duas semanas.");
  const [enviando, setEnviando] = useState(false);

  function trocar(novo: TipoSimulado) {
    setTipo(novo);
    setTexto(MODELO[novo]);
  }

  async function simular() {
    setEnviando(true);
    const r = await cliente.simular({
      telefone,
      nome: nome.trim() === "" ? null : nome.trim(),
      texto,
      ...(tipo !== "texto" ? { midia: tipo } : {}),
      ...(tipo === "audio" && transcricao.trim() !== "" ? { transcricao: transcricao.trim() } : {}),
    });
    setEnviando(false);
    if (!r.ok) {
      avisar(r.codigo === "telefone_invalido" ? "Telefone inválido." : mensagemErroConversa(r), "erro");
      return;
    }
    avisar(r.dados.conversa_criada ? "Conversa simulada criada" : "Mensagem simulada recebida");
    aoSimulado(r.dados.conversa_id);
    aoFechar();
  }

  const Icone = tipo === "texto" ? Type : tipo === "imagem" ? IconeImagem : tipo === "documento" ? FileText : Mic;
  return (
    <Dialog
      aberto={aberto}
      aoFechar={aoFechar}
      titulo="Simular entrada"
      sobretitulo="Só em desenvolvimento"
      rodape={
        <>
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button variante="primaria" disabled={enviando || texto.trim() === "" || telefone.trim().length < 8} onClick={() => void simular()}>
            <Icone aria-hidden="true" focusable="false" size={16} />
            Simular mensagem
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="m-0 text-sm text-texto-fraco">
          Finge uma mensagem do cidadão. Nada sai para o WhatsApp e o telefone é fictício; a imagem, o PDF e o áudio são arquivos sintéticos.
        </p>
        <SegmentedControl rotulo="Tipo da mensagem simulada" opcoes={TIPOS} valor={tipo} aoMudar={trocar} />
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${base}-tel`} className="text-sm font-semibold">
              Telefone do cidadão
            </label>
            <Input id={`${base}-tel`} value={telefone} onChange={(e) => setTelefone(e.target.value)} inputMode="tel" autoComplete="off" />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${base}-nome`} className="text-sm font-semibold">
              Nome (opcional)
            </label>
            <Input id={`${base}-nome`} value={nome} onChange={(e) => setNome(e.target.value)} maxLength={120} autoComplete="off" />
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${base}-texto`} className="text-sm font-semibold">
            {tipo === "texto" ? "Mensagem" : "Legenda da mensagem"}
          </label>
          <Textarea id={`${base}-texto`} rows={3} maxLength={4096} value={texto} onChange={(e) => setTexto(e.target.value)} />
        </div>
        {tipo === "audio" && (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${base}-transc`} className="text-sm font-semibold">
              Transcrição do áudio (opcional)
            </label>
            <Textarea id={`${base}-transc`} rows={3} maxLength={4000} value={transcricao} onChange={(e) => setTranscricao(e.target.value)} />
            <p className="m-0 text-xs text-texto-fraco">Vai gravada como transcrição pronta; deixe em branco para testar o botão Transcrever.</p>
          </div>
        )}
      </div>
    </Dialog>
  );
}
