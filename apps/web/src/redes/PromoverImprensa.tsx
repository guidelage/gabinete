import { useEffect, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { useAvisos } from "../components/ui/toast";
import { mensagemDeErro } from "../mesa/regras";
import {
  FORMATOS_IMPRENSA,
  ROTULO_FORMATO_IMPRENSA,
  ROTULO_TIER,
  ROTULO_TOM,
  TIERS,
  TONS,
  type ClienteImprensa,
  type FormatoImprensa,
  type Tier,
  type Tom,
} from "./imprensa-api";

/** Promove uma pauta do Radar para o clipping em 1 clique: título, fonte, data e link vêm da pauta; só formato, tier e tom são escolhidos. */
export function PromoverImprensa({
  aberto,
  aoFechar,
  cliente,
  pauta,
  aoPromover,
}: {
  aberto: boolean;
  aoFechar: () => void;
  cliente: ClienteImprensa;
  pauta: { id: string; titulo: string; fonte_nome: string };
  aoPromover: () => void;
}) {
  const { avisar } = useAvisos();
  const [formato, setFormato] = useState<FormatoImprensa>("site");
  const [tier, setTier] = useState<Tier>("tier_2");
  const [tom, setTom] = useState<Tom>("neutro");
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => {
    if (aberto) setErro(null);
  }, [aberto]);

  const registrar = async () => {
    setOcupado(true);
    const r = await cliente.promoverPauta(pauta.id, { formato, tier, tom });
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    avisar("Pauta registrada na Imprensa.", "sucesso");
    aoPromover();
    aoFechar();
  };

  return (
    <Dialog
      aberto={aberto}
      aoFechar={aoFechar}
      titulo="Registrar na Imprensa"
      sobretitulo="Radar de pautas"
      rodape={
        <>
          <Button variante="fantasma" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button variante="primaria" disabled={ocupado} onClick={() => void registrar()}>
            {ocupado ? "Registrando…" : "Registrar na Imprensa"}
          </Button>
        </>
      }
    >
      {erro !== null && <Alert variante="perigo">{erro}</Alert>}
      <dl className="m-0 mb-4 grid gap-1 text-sm">
        <dt className="etiqueta text-texto-fraco">Matéria</dt>
        <dd className="m-0 font-semibold text-texto">{pauta.titulo}</dd>
        <dt className="etiqueta mt-2 text-texto-fraco">Veículo</dt>
        <dd className="m-0 text-texto">{pauta.fonte_nome}</dd>
      </dl>
      <div className="grid gap-x-3 sm:grid-cols-3">
        <Campo id="prom-formato" rotulo="Formato">
          <Seletor id="prom-formato" value={formato} aoMudar={(escolha) => setFormato(escolha as FormatoImprensa)}>
            {FORMATOS_IMPRENSA.map((f) => (
              <option key={f} value={f}>
                {ROTULO_FORMATO_IMPRENSA[f]}
              </option>
            ))}
          </Seletor>
        </Campo>
        <Campo id="prom-tier" rotulo="Tier">
          <Seletor id="prom-tier" value={tier} aoMudar={(escolha) => setTier(escolha as Tier)}>
            {TIERS.map((t) => (
              <option key={t} value={t}>
                {ROTULO_TIER[t]}
              </option>
            ))}
          </Seletor>
        </Campo>
        <Campo id="prom-tom" rotulo="Tom">
          <Seletor id="prom-tom" value={tom} aoMudar={(escolha) => setTom(escolha as Tom)}>
            {TONS.map((t) => (
              <option key={t} value={t}>
                {ROTULO_TOM[t]}
              </option>
            ))}
          </Seletor>
        </Campo>
      </div>
    </Dialog>
  );
}
