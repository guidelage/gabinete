import { Bell, Mail } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { Carregando, EsqueletoTexto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { Interruptor } from "../components/ui/interruptor";
import { useAvisos } from "../components/ui/toast";
import { mensagemDeErro } from "../mesa/regras";
import { ehHora, type CanalDeAviso, type ClientePerfil, type Preferencias, type TipoDeAviso } from "./api";

/** Os avisos que a pessoa liga e desliga, na ordem da tela. O texto é fixo: é o mesmo que o e-mail e o sininho dizem. */
const LINHAS: { tipo: TipoDeAviso; rotulo: string }[] = [
  { tipo: "atribuicao", rotulo: "Um card é atribuído a você" },
  { tipo: "mencao", rotulo: "Você é mencionado" },
  { tipo: "comentario", rotulo: "Comentário num card que você acompanha" },
  { tipo: "status", rotulo: "Card que você acompanha muda de coluna (o e-mail vale também para revisão e devolução)" },
  { tipo: "sla_atencao", rotulo: "Prazo em atenção" },
  { tipo: "sla_estourado", rotulo: "Prazo estourado" },
  { tipo: "resumo_diario", rotulo: "Resumo do dia (só por e-mail)" },
];
const CANAIS: { canal: CanalDeAviso; rotulo: string }[] = [
  { canal: "sininho", rotulo: "Sininho" },
  { canal: "email", rotulo: "E-mail" },
];

const MENSAGEM: Record<string, string> = {
  preferencias_invalidas: "Alguma opção não é válida. Confira os horários e tente de novo.",
};

interface Props {
  cliente: ClientePerfil;
  /** Id do formulário: o botão "Salvar" do rodapé do Perfil o aponta por `form`. */
  idForm?: string | undefined;
  /**
   * Quem hospeda a seção (o Perfil) recebe o estado e desenha o botão no rodapé do diálogo. Sem isto (uso avulso), o botão
   * "Salvar notificações" fica no fim do formulário.
   */
  aoEstado?: ((estado: { mudou: boolean; salvando: boolean }) => void) | undefined;
}

/**
 * Notificações (ADR 0010), seção da gaveta de Perfil: a matriz tipo x canal (sininho, e-mail), o silêncio do e-mail e o
 * resumo matinal. Só marcação e horário "HH:MM"; nada de texto livre. O e-mail sai do cadastro do gabinete (não é
 * editável aqui) e nunca traz título, comentário nem dado de cidadão: só o aviso e o link. Os padrões (sininho ligado,
 * e-mail desligado) e o fuso (São Paulo) são do banco.
 */
export function PreferenciasNotificacao({ cliente, idForm, aoEstado }: Props) {
  const base = useId();
  const { avisar } = useAvisos();
  const [salvas, setSalvas] = useState<Preferencias | null>(null);
  const [rascunho, setRascunho] = useState<Preferencias | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    let vivo = true;
    void cliente.preferencias().then((r) => {
      if (!vivo) return;
      if (r.ok) {
        setSalvas(r.dados);
        setRascunho(r.dados);
      } else setErro(mensagemDeErro(r));
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  const mudouAlgo = rascunho !== null && salvas !== null && JSON.stringify(rascunho) !== JSON.stringify(salvas);
  useEffect(() => {
    aoEstado?.({ mudou: mudouAlgo, salvando });
  }, [aoEstado, mudouAlgo, salvando]);

  if (rascunho === null || salvas === null) {
    return erro !== null ? (
      <Alert variante="perigo" className="mb-0">
        {erro}
      </Alert>
    ) : (
      <Carregando texto="Carregando as notificações…">
        <EsqueletoTexto linhas={3} />
      </Carregando>
    );
  }

  const ativo = (tipo: TipoDeAviso, canal: CanalDeAviso) =>
    rascunho.preferencias.find((p) => p.tipo === tipo && p.canal === canal)?.ativo ?? false;
  const existe = (tipo: TipoDeAviso, canal: CanalDeAviso) =>
    rascunho.preferencias.some((p) => p.tipo === tipo && p.canal === canal);

  const s = rascunho.silencio;
  const horasOk = ehHora(s.inicio) && ehHora(s.fim) && ehHora(s.resumo_hora);

  function marcar(tipo: TipoDeAviso, canal: CanalDeAviso, valor: boolean) {
    setErro(null);
    setRascunho((atual) =>
      atual === null
        ? atual
        : {
            ...atual,
            preferencias: atual.preferencias.map((p) => (p.tipo === tipo && p.canal === canal ? { ...p, ativo: valor } : p)),
          },
    );
  }

  function mudarSilencio(campo: Partial<Preferencias["silencio"]>) {
    setErro(null);
    setRascunho((atual) => (atual === null ? atual : { ...atual, silencio: { ...atual.silencio, ...campo } }));
  }

  async function salvar() {
    if (!horasOk) {
      setErro("Informe os horários no formato hora e minuto.");
      return;
    }
    setSalvando(true);
    setErro(null);
    const r = await cliente.salvarPreferencias(rascunho!);
    setSalvando(false);
    if (!r.ok) {
      setErro(MENSAGEM[r.codigo] ?? mensagemDeErro(r));
      return;
    }
    setSalvas(r.dados);
    setRascunho(r.dados);
    avisar("Notificações salvas");
  }

  return (
    <form
      id={idForm}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void salvar();
      }}
    >
      <table className="mb-4 w-full border-collapse text-left text-sm">
        <caption className="sr-only">Avisos por canal</caption>
        <thead>
          <tr className="border-b border-borda-cartao text-texto-fraco">
            <th scope="col" className="etiqueta py-2 pr-2 font-semibold">
              Aviso
            </th>
            {CANAIS.map((c) => (
              <th key={c.canal} scope="col" className="etiqueta w-20 px-1 py-2 text-center font-semibold">
                <span className="inline-flex items-center gap-1">
                  {c.canal === "sininho" ? (
                    <Bell aria-hidden="true" focusable="false" size={13} />
                  ) : (
                    <Mail aria-hidden="true" focusable="false" size={13} />
                  )}
                  {c.rotulo}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {LINHAS.map((l) => (
            <tr key={l.tipo} className="border-b border-borda-cartao">
              <th scope="row" className="py-2 pr-2 text-left font-normal">
                {l.rotulo}
              </th>
              {CANAIS.map((c) => (
                <td key={c.canal} className="px-1 py-2 text-center">
                  {existe(l.tipo, c.canal) ? (
                    <input
                      type="checkbox"
                      role="switch"
                      className="interruptor cursor-pointer"
                      aria-label={`${l.rotulo}, ${c.rotulo}`}
                      checked={ativo(l.tipo, c.canal)}
                      disabled={salvando}
                      onChange={(e) => marcar(l.tipo, c.canal, e.target.checked)}
                    />
                  ) : (
                    <span className="sr-only">Não se aplica</span>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-0 mb-4 text-sm text-texto-fraco">
        O e-mail vai para o endereço do seu cadastro no gabinete e traz só o aviso e o link do card: nunca o título, o
        comentário nem dado de cidadão. Fica desligado até você marcar.
      </p>

      <h4 className="etiqueta m-0 mb-3 text-texto-fraco">Silêncio do e-mail</h4>
      <div className="grid grid-cols-2 gap-3">
        <Campo id={`${base}-inicio`} rotulo="Silêncio a partir das">
          <Input
            id={`${base}-inicio`}
            type="time"
            value={s.inicio}
            disabled={salvando}
            onChange={(e) => mudarSilencio({ inicio: e.target.value })}
          />
        </Campo>
        <Campo id={`${base}-fim`} rotulo="Até as">
          <Input
            id={`${base}-fim`}
            type="time"
            value={s.fim}
            disabled={salvando}
            onChange={(e) => mudarSilencio({ fim: e.target.value })}
          />
        </Campo>
      </div>
      <Interruptor
        rotuloClasse="mb-1"
        checked={s.furar_se_urgente}
        disabled={salvando}
        onChange={(e) => mudarSilencio({ furar_se_urgente: e.target.checked })}
      >
        Furar o silêncio se for urgente
      </Interruptor>
      <p className="mt-0 mb-4 text-sm text-texto-fraco">
        Horário de São Paulo; início e fim iguais significam sem silêncio. Urgente é prazo estourado ou card de prioridade
        urgente. O sininho nunca é adiado.
      </p>

      <h4 className="etiqueta m-0 mb-3 text-texto-fraco">Resumo do dia</h4>
      <Campo id={`${base}-resumo`} rotulo="Enviar a partir das" dica="Uma vez por dia, e só se houver algo a mostrar.">
        <Input
          id={`${base}-resumo`}
          type="time"
          value={s.resumo_hora}
          disabled={salvando}
          onChange={(e) => mudarSilencio({ resumo_hora: e.target.value })}
        />
      </Campo>
      <Interruptor
        rotuloClasse="mb-4"
        checked={s.resumo_so_dias_uteis}
        disabled={salvando}
        onChange={(e) => mudarSilencio({ resumo_so_dias_uteis: e.target.checked })}
      >
        Só em dias úteis
      </Interruptor>

      {erro !== null && (
        <Alert variante="perigo" className="mb-3">
          {erro}
        </Alert>
      )}
      {aoEstado === undefined && (
        <Button type="submit" variante="primaria" tamanho="compacto" disabled={salvando || !mudouAlgo}>
          {salvando ? "Salvando…" : "Salvar notificações"}
        </Button>
      )}
    </form>
  );
}
