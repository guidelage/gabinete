import { useEffect, useId, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { useAvisos } from "../components/ui/toast";
import { MOTIVOS_DE_MODERACAO, type ClientePerfil, type FotoDaEquipe, type MotivoDeModeracao } from "./api";
import { mensagemDoPerfil } from "./regras";

export const ROTULO_MOTIVO: Record<MotivoDeModeracao, string> = {
  conteudo_inadequado: "Conteúdo inadequado",
  nao_e_a_pessoa: "A foto não é da pessoa",
  pedido_da_pessoa: "Pedido da própria pessoa",
  outro: "Outro motivo",
};

interface FotosDaEquipeProps {
  cliente: ClientePerfil;
  /** A própria foto se remove lá em cima, em "Foto": aqui só aparecem as das outras pessoas. */
  usuarioId: string;
}

/**
 * Moderação de fotos pela chefia (ADR 0011, só o papel `chefia`; o banco confere de novo e audita). Lista quem tem foto
 * (nome e miniatura, nunca e-mail), e cada remoção pede o motivo de uma lista fechada e uma confirmação. A foto sai do
 * banco primeiro e do armazenamento depois; a pessoa pode enviar outra. Só o código do motivo fica na auditoria.
 */
export function FotosDaEquipe({ cliente, usuarioId }: FotosDaEquipeProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const [lista, setLista] = useState<FotoDaEquipe[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [escolhida, setEscolhida] = useState<string | null>(null);
  const [motivo, setMotivo] = useState<MotivoDeModeracao | "">("");
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    let vivo = true;
    void cliente.fotosDaEquipe().then((r) => {
      if (!vivo) return;
      if (r.ok) setLista(r.dados.filter((f) => f.id !== usuarioId));
      else setErro(mensagemDoPerfil(r));
    });
    return () => {
      vivo = false;
    };
  }, [cliente, usuarioId]);

  async function remover(foto: FotoDaEquipe) {
    if (motivo === "" || ocupado) return;
    setOcupado(true);
    setErro(null);
    const r = await cliente.moderarFoto(foto.id, motivo);
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemDoPerfil(r));
      return;
    }
    setLista((atual) => (atual ?? []).filter((f) => f.id !== foto.id));
    setEscolhida(null);
    setMotivo("");
    avisar("Foto removida");
  }

  return (
    <div>
      <p className="mt-0 mb-3 text-sm text-texto-fraco">
        Remova a foto de uma pessoa da equipe quando for preciso. A remoção fica registrada com o motivo (sem o nome da
        pessoa no texto), e ela pode enviar outra foto depois.
      </p>
      {erro !== null && (
        <Alert variante="perigo" className="mb-3">
          {erro}
        </Alert>
      )}
      {lista === null && erro === null && <p className="m-0 text-sm text-texto-fraco">Carregando…</p>}
      {lista !== null && lista.length === 0 && (
        <p className="m-0 text-sm text-texto-fraco">Nenhuma outra pessoa da equipe tem foto.</p>
      )}
      {lista !== null && lista.length > 0 && (
        <ul className="m-0 list-none p-0">
          {lista.map((f) => {
            const aberta = escolhida === f.id;
            const idMotivo = `${base}-m-${f.id}`;
            return (
              <li key={f.id} className="border-b border-borda py-2 last:border-b-0">
                <div className="flex items-center gap-3">
                  <Avatar nome={f.nome} usuarioId={f.id} versao={f.avatar_versao} tamanho="medio" decorativo />
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold">{f.nome}</span>
                  <Button
                    variante="fantasma"
                    tamanho="compacto"
                    aria-expanded={aberta}
                    aria-label={`Remover foto de ${f.nome}`}
                    disabled={ocupado}
                    onClick={() => {
                      setEscolhida(aberta ? null : f.id);
                      setMotivo("");
                      setErro(null);
                    }}
                  >
                    Remover foto
                  </Button>
                </div>
                {aberta && (
                  <div className="mt-2 rounded-campo border border-borda p-3">
                    <Campo id={idMotivo} rotulo="Motivo (obrigatório)">
                      <Seletor
                        id={idMotivo}
                        value={motivo}
                        aoMudar={(escolha) => setMotivo(escolha as MotivoDeModeracao | "")}
                      >
                        <option value="">Escolha o motivo</option>
                        {MOTIVOS_DE_MODERACAO.map((m) => (
                          <option key={m} value={m}>
                            {ROTULO_MOTIVO[m]}
                          </option>
                        ))}
                      </Seletor>
                    </Campo>
                    <div className="flex gap-2">
                      <Button
                        variante="perigo"
                        tamanho="compacto"
                        disabled={ocupado || motivo === ""}
                        onClick={() => void remover(f)}
                      >
                        {ocupado ? "Removendo…" : "Confirmar remoção"}
                      </Button>
                      <Button variante="fantasma" tamanho="compacto" onClick={() => setEscolhida(null)}>
                        Cancelar
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
