import { Campo, descritoPor } from "../components/ui/campos";
import { DatePicker } from "../components/ui/date-picker";
import { Input } from "../components/ui/input";

export interface PrazoExterno {
  data: string;
  base: string;
  url: string;
}

interface CamposPrazoExternoProps {
  /** Os ids saem como `{id}`, `{id}-base` e `{id}-url`. */
  id: string;
  valor: PrazoExterno;
  erros: { base?: string; url?: string };
  aoMudar: (valor: PrazoExterno) => void;
}

/** Prazo externo (legal ou regimental): a data e, quando há data, a base legal e o link da fonte, os dois obrigatórios. */
export function CamposPrazoExterno({ id, valor, erros, aoMudar }: CamposPrazoExternoProps) {
  return (
    <>
      <Campo id={id} rotulo="Prazo externo (legal)">
        <DatePicker id={id} valor={valor.data} aoMudar={(data) => aoMudar({ ...valor, data })} placeholder="Sem prazo externo" />
      </Campo>
      {valor.data !== "" && (
        <>
          <Campo id={`${id}-base`} rotulo="Base legal ou referência" erro={erros.base}>
            <Input
              id={`${id}-base`}
              value={valor.base}
              maxLength={500}
              required
              aria-invalid={erros.base !== undefined}
              aria-describedby={descritoPor(`${id}-base`, erros.base)}
              onChange={(e) => aoMudar({ ...valor, base: e.target.value })}
            />
          </Campo>
          <Campo id={`${id}-url`} rotulo="Link da fonte ou norma" erro={erros.url}>
            <Input
              id={`${id}-url`}
              type="url"
              value={valor.url}
              maxLength={2000}
              required
              placeholder="https://"
              aria-invalid={erros.url !== undefined}
              aria-describedby={descritoPor(`${id}-url`, erros.url)}
              onChange={(e) => aoMudar({ ...valor, url: e.target.value })}
            />
          </Campo>
        </>
      )}
    </>
  );
}
