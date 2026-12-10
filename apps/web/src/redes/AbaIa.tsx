import { Send } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/campos";
import { mensagemInteligencia } from "./formato";
import type { ClienteInteligencia, RespostaIa } from "./inteligencia";

export const ATALHOS_IA = [
  "Quais as pautas mais quentes de hoje?",
  "Compare @costenarorj com os concorrentes",
  "Quais formatos de vídeo tiveram mais views?",
  "Quais ganchos de abertura funcionaram melhor?",
  "Como estão os seguidores do mandato?",
  "Algum vídeo falou sobre ônibus?",
] as const;

/** O texto da IA é sempre texto puro: quebra de linha preservada, nunca HTML. */
export function AbaIa({ cliente }: { cliente: ClienteInteligencia }) {
  const id = useId();
  const [pergunta, setPergunta] = useState("");
  const [resposta, setResposta] = useState<RespostaIa | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [consultando, setConsultando] = useState(false);
  const sequencia = useRef(0);

  const consultar = async (texto: string) => {
    const t = texto.trim();
    if (t.length < 3) {
      setFalha("Escreva uma pergunta com pelo menos 3 letras.");
      return;
    }
    const minha = ++sequencia.current;
    setConsultando(true);
    setFalha(null);
    const r = await cliente.consultarIa(t);
    if (minha !== sequencia.current) return;
    setConsultando(false);
    if (!r.ok) {
      setResposta(null);
      setFalha(mensagemInteligencia(r));
      return;
    }
    setResposta(r.dados);
  };

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    void consultar(pergunta);
  };

  return (
    <div className="space-y-5" data-aba="ia">
      <header>
        <h2 className="m-0 font-display text-xl font-bold text-texto">Consultar IA</h2>
        <p className="m-0 mt-1 text-sm text-texto-fraco">Pergunte sobre os dados reais do banco. A resposta cita as fontes; sem dado, a IA diz que não há.</p>
      </header>

      <div role="group" aria-label="Perguntas prontas" className="flex flex-wrap gap-2">
        {ATALHOS_IA.map((a) => (
          <button
            key={a}
            type="button"
            disabled={consultando}
            onClick={() => {
              setPergunta(a);
              void consultar(a);
            }}
            className="rounded-pilula border border-borda-campo bg-superficie px-3 py-1 text-sm text-texto transicao disabled:opacity-60"
          >
            {a}
          </button>
        ))}
      </div>

      <form onSubmit={enviar} className="space-y-2" noValidate>
        <label htmlFor={`${id}-p`} className="etiqueta block text-texto-fraco">Sua pergunta</label>
        <Textarea id={`${id}-p`} rows={2} maxLength={500} value={pergunta} onChange={(e) => setPergunta(e.target.value)} placeholder="Ex.: Compare @costenarorj com os concorrentes" />
        <Button variante="primaria" type="submit" disabled={consultando}>
          <Send aria-hidden="true" focusable="false" size={16} />
          {consultando ? "Consultando…" : "Perguntar"}
        </Button>
      </form>

      {falha !== null && <Alert variante="perigo">{falha}</Alert>}
      {resposta !== null && (
        <section aria-label="Resposta" aria-live="polite" className="space-y-3 rounded-painel border border-borda bg-superficie p-4" data-resposta-ia>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variante={resposta.modo === "llm" ? "destaque" : "neutro"} data-modo-ia={resposta.modo}>
              {resposta.modo === "llm" ? "LLM conectado" : "Modo local (dados do banco)"}
            </Badge>
            {resposta.aviso === "llm_indisponivel" && <Badge variante="perigo">LLM indisponível: resposta local</Badge>}
          </div>
          <p className="m-0 whitespace-pre-wrap text-base text-texto">{resposta.resposta}</p>
          {resposta.fontes.length > 0 && (
            <div>
              <p className="etiqueta m-0 text-texto-fraco">Fontes</p>
              <ul className="m-0 mt-1 list-disc space-y-0.5 pl-5 text-sm text-texto-fraco">
                {resposta.fontes.map((f, i) => (
                  <li key={`${f.tipo}-${i}`}>{f.rotulo}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
