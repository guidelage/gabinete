import { CalendarDays, Clock, MessageCircle, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import { URL_CONECTAR_GOOGLE, type ClienteAgenda, type EstadoGoogle } from "../agenda/api";
import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button, ButtonLink } from "../components/ui/button";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { useAvisos } from "../components/ui/toast";
import type { Falha } from "../mesa/api";
import { dataCurta, mensagemDeErro } from "../mesa/regras";
import type { ClienteConversas } from "../atende/api-conversas";
import { CartoesWhatsapp } from "./CartoesWhatsapp";
import type { ClienteSaude } from "./api-saude";
import { PainelSaude } from "./PainelSaude";

function Cartao({ icone, titulo, estado, children }: { icone: ReactNode; titulo: string; estado: ReactNode; children: ReactNode }) {
  return (
    <li className="flex flex-col gap-3 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-campo bg-trilho text-texto-fraco">
            {icone}
          </span>
          <h3 className="m-0 font-display text-base font-bold">{titulo}</h3>
        </div>
        {estado}
      </div>
      {children}
    </li>
  );
}

/**
 * Conexões: as integrações do gabinete e o estado de cada uma. Hoje só o Google Calendar & Meet existe; os próximos
 * conectores aparecem como "Planejado", sem botão. Conectar é uma navegação de página inteira (o BFF leva ao consentimento
 * do Google); os tokens nunca chegam ao navegador.
 */
export function ConexoesTela({ cliente, clienteConversas, clienteSaude }: { cliente: ClienteAgenda; clienteConversas?: ClienteConversas; clienteSaude?: ClienteSaude }) {
  const { avisar } = useAvisos();
  const [estado, setEstado] = useState<EstadoGoogle | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [versao, setVersao] = useState(0);
  const recarregar = useCallback(() => setVersao((v) => v + 1), []);

  useEffect(() => {
    let vivo = true;
    void cliente.googleStatus().then((r) => {
      if (!vivo) return;
      if (!r.ok) {
        setFalha(r);
        return;
      }
      setFalha(null);
      setEstado(r.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, versao]);

  async function desconectar() {
    setOcupado(true);
    const r = await cliente.googleDesconectar();
    setOcupado(false);
    setConfirmando(false);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    avisar("Google Calendar desconectado");
    recarregar();
  }

  return (
    <div className="grid gap-4">
      <header>
        <h2 className="m-0 font-display text-lg font-bold">Conexões</h2>
        <p className="m-0 mt-1 text-sm text-texto-fraco">Serviços externos ligados à sua conta. Cada pessoa conecta a própria conta; nenhuma senha ou chave aparece aqui.</p>
      </header>
      {clienteSaude !== undefined && <PainelSaude cliente={clienteSaude} />}
      {falha !== null && (
        <Alert variante="perigo" acoes={<Button variante="secundaria" tamanho="compacto" onClick={recarregar}>Tentar novamente</Button>}>
          {mensagemDeErro(falha)}
        </Alert>
      )}
      {estado === null && falha === null && (
        <Carregando>
          <Esqueleto className="h-40 w-full" />
        </Carregando>
      )}
      {estado !== null && clienteSaude !== undefined && <h3 className="m-0 font-display text-base font-bold">Sua conta e o WhatsApp</h3>}
      {estado !== null && (
        <ul aria-label="Conexões do gabinete" className="m-0 grid list-none gap-4 p-0 md:grid-cols-2">
          <Cartao
            icone={<CalendarDays size={20} />}
            titulo="Google Calendar & Meet"
            estado={
              estado.conectado ? (
                <Badge variante="sucesso">Conectado</Badge>
              ) : estado.disponivel ? (
                <Badge>Não conectado</Badge>
              ) : (
                <Badge>Modo local</Badge>
              )
            }
          >
            {estado.conectado ? (
              <>
                <p className="m-0 text-sm">
                  Conta <strong>{estado.email_google}</strong>
                  {estado.conectado_em !== null && <> · desde {dataCurta(estado.conectado_em)}</>}. Os links do Meet saem desta conta.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {!confirmando ? (
                    <Button variante="perigo" tamanho="compacto" onClick={() => setConfirmando(true)}>
                      Desconectar
                    </Button>
                  ) : (
                    <>
                      <span className="text-sm text-texto-fraco">Remover a conexão e revogar o acesso no Google?</span>
                      <Button variante="fantasma" tamanho="compacto" onClick={() => setConfirmando(false)}>
                        Manter
                      </Button>
                      <Button variante="perigo" tamanho="compacto" disabled={ocupado} onClick={() => void desconectar()}>
                        Sim, desconectar
                      </Button>
                    </>
                  )}
                </div>
              </>
            ) : estado.disponivel ? (
              <>
                <p className="m-0 text-sm text-texto-fraco">
                  Conecte para gerar links oficiais do Google Meet nos compromissos da Agenda. Vai ao Google só o título e o horário.
                </p>
                <ButtonLink href={URL_CONECTAR_GOOGLE} variante="primaria" tamanho="compacto" className="w-fit">
                  Conectar Google Calendar
                </ButtonLink>
              </>
            ) : (
              <p className="m-0 text-sm text-texto-fraco">
                A conexão com o Google não está ativada neste ambiente. A Agenda funciona normalmente em modo local, sem links do Meet.
              </p>
            )}
            <p className="m-0 flex items-center gap-1.5 text-xs text-texto-fraco">
              <ShieldCheck aria-hidden="true" focusable="false" size={13} />
              Acesso guardado cifrado no servidor; você pode revogar quando quiser.
            </p>
          </Cartao>
          {clienteConversas !== undefined && <CartoesWhatsapp cliente={clienteConversas} />}
          <Cartao icone={<MessageCircle size={20} />} titulo="WhatsApp (alertas à equipe)" estado={<Badge>Planejado</Badge>}>
            <p className="m-0 text-sm text-texto-fraco">Alerta operacional por WhatsApp, só depois do aval jurídico e da Meta. Hoje o aviso é pelo sininho e por e-mail.</p>
          </Cartao>
          <Cartao icone={<Clock size={20} />} titulo="Google Workspace (login)" estado={<Badge>Planejado</Badge>}>
            <p className="m-0 text-sm text-texto-fraco">Entrada pela conta do domínio do mandato, quando ele existir. Hoje a entrada é pelo provedor de identidade atual.</p>
          </Cartao>
        </ul>
      )}
    </div>
  );
}
