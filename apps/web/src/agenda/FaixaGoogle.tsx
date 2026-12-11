import { CalendarCheck, CalendarX2, Settings2 } from "lucide-react";

import { ButtonLink } from "../components/ui/button";
import { URL_CONECTAR_GOOGLE, type EstadoGoogle } from "./api";

/**
 * Faixa discreta no alto da Agenda: modo local (convida o Google Calendar) ou selo verde da conta conectada. Sem credenciais
 * no servidor (`disponivel: false`) o botão não aparece e o texto explica o modo local, sem prometer o que não existe.
 */
export function FaixaGoogle({ estado }: { estado: EstadoGoogle | null }) {
  if (estado === null) return null;
  if (estado.conectado) {
    return (
      <p
        data-faixa-google="conectado"
        className="m-0 inline-flex items-center gap-2 rounded-campo border border-sucesso/60 bg-sucesso-suave px-3 py-2 text-sm font-semibold text-sucesso"
      >
        <CalendarCheck aria-hidden="true" focusable="false" size={16} />
        Conectado · {estado.email_google}
      </p>
    );
  }
  return (
    <div
      data-faixa-google="local"
      className="flex flex-wrap items-center justify-between gap-3 rounded-painel border border-borda-cartao bg-cartao px-4 py-2 text-sm"
    >
      <p className="m-0 inline-flex items-center gap-2 text-texto-fraco">
        <CalendarX2 aria-hidden="true" focusable="false" size={16} className="shrink-0" />
        {estado.disponivel
          ? "Agenda em modo local — conecte o Google Calendar para gerar links oficiais do Google Meet"
          : "Agenda em modo local — a conexão com o Google não está ativada neste ambiente"}
      </p>
      {/* Habilitado: dispara o fluxo OAuth. Sem credenciais: leva à tela de Conexões, que explica o que falta. */}
      <ButtonLink href={estado.disponivel ? URL_CONECTAR_GOOGLE : "#/conexoes"} variante="fantasma" tamanho="compacto">
        <Settings2 aria-hidden="true" focusable="false" size={14} />
        Conectar Google Calendar
      </ButtonLink>
    </div>
  );
}
