import { useId, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo, descritoPor } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import type { ClienteEquipe, NoOrganograma } from "./api";

interface Props {
  cliente: ClienteEquipe;
  no: NoOrganograma;
  /** Gravou: devolve o cargo novo (`null` = sem cargo funcional). */
  aoSalvar: (cargo: string | null) => void;
  aoFechar: () => void;
}

const DICA = "Aparece no cartão do organograma. Deixe vazio para mostrar só o papel.";
const TEXTO_DO_ERRO: Record<string, string> = {
  titulo_cargo_invalido: "O cargo funcional deve ter de 2 a 80 caracteres.",
  permissao_insuficiente: "Você não tem permissão para editar o cargo desta pessoa.",
};

/**
 * "Editar cargo" do menu do cartão: o cargo funcional que aparece no organograma (migration 0038), gravado pela mesma
 * rota da Gestão da equipe (`PATCH /equipe/gestao/membros/{id}`): quem decide é o banco. Campo vazio tira o cargo.
 */
export function DialogoDeCargo({ cliente, no, aoSalvar, aoFechar }: Props) {
  const [cargo, setCargo] = useState(no.titulo_cargo ?? "");
  const [falha, setFalha] = useState<Falha | null>(null);
  const [salvando, setSalvando] = useState(false);
  const id = useId();
  const limpo = cargo.trim();
  const invalido = limpo.length === 1 || limpo.length > 80;
  const erro = invalido ? "Use de 2 a 80 caracteres, ou deixe vazio para tirar o cargo." : undefined;

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (invalido || salvando) return;
    setSalvando(true);
    setFalha(null);
    const novo = limpo === "" ? null : limpo;
    const r = await cliente.gestaoEditar(no.id, { titulo_cargo: novo });
    setSalvando(false);
    if (r.ok) aoSalvar(novo);
    else setFalha(r);
  }

  return createPortal(
    <Dialog aberto aoFechar={aoFechar} sobretitulo="Organograma" titulo={`Editar o cargo de ${no.nome}`}>
      <form onSubmit={(e) => void enviar(e)} className="space-y-3" data-editar-cargo={no.id}>
        <Campo id={id} rotulo="Cargo funcional" erro={erro} dica={DICA}>
          <Input
            id={id}
            value={cargo}
            onChange={(e) => setCargo(e.target.value)}
            maxLength={80}
            autoComplete="off"
            aria-describedby={descritoPor(id, erro, DICA)}
            aria-invalid={invalido ? true : undefined}
          />
        </Campo>
        {falha !== null && <Alert variante="perigo">{TEXTO_DO_ERRO[falha.codigo] ?? mensagemDeErro(falha)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variante="secundaria" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button type="submit" variante="primaria" disabled={invalido || salvando}>
            {salvando ? "Salvando…" : "Salvar cargo"}
          </Button>
        </div>
      </form>
    </Dialog>,
    document.body,
  );
}
