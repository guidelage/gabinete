import { useId, useState, type FormEvent } from "react";

import { Button } from "./button";
import { Campo } from "./campos";
import { Input } from "./input";

export interface DadosContato {
  nome: string | null;
  telefone: string | null;
  email: string | null;
  endereco?: string | null;
}

export interface FormularioContatoProps {
  atual: DadosContato;
  /** Quem vê telefone e e-mail parciais: esses campos começam vazios e só vão se a pessoa digitar um valor novo. */
  mascarado: boolean;
  /** O dossiê do CRM30 edita o endereço; no protocolo ele fica como está. */
  comEndereco?: boolean;
  salvando: boolean;
  aoCancelar: () => void;
  /** Só os campos que mudaram (vazio vira `null`, que limpa). */
  aoSalvar: (mudou: Partial<DadosContato>) => void;
}

/** Edição de nome, telefone, e-mail e endereço. Nunca devolve ao servidor o que ele mandou mascarado. */
export function FormularioContato({ atual, mascarado, comEndereco = false, salvando, aoCancelar, aoSalvar }: FormularioContatoProps) {
  const id = useId();
  const [inicial] = useState(() => ({
    nome: atual.nome ?? "",
    telefone: mascarado ? "" : (atual.telefone ?? ""),
    email: mascarado ? "" : (atual.email ?? ""),
    endereco: atual.endereco ?? "",
  }));
  const [valores, setValores] = useState(inicial);
  const campos = comEndereco ? (["nome", "telefone", "email", "endereco"] as const) : (["nome", "telefone", "email"] as const);
  const rotulos = { nome: "Nome", telefone: "Telefone com DDD", email: "E-mail", endereco: "Endereço" };
  const limites = { nome: 200, telefone: 40, email: 254, endereco: 300 };
  const mudou: Partial<DadosContato> = {};
  for (const c of campos) if (valores[c].trim() !== inicial[c].trim()) mudou[c] = valores[c].trim() || null;

  function enviar(e: FormEvent) {
    e.preventDefault();
    if (salvando || Object.keys(mudou).length === 0) return;
    aoSalvar(mudou);
  }

  return (
    <form onSubmit={enviar} noValidate aria-label="Editar contato">
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
        {campos.map((c) => {
          const oculto = mascarado && (c === "telefone" || c === "email") && atual[c];
          return (
            <Campo key={c} id={`${id}-${c}`} rotulo={rotulos[c]} dica={oculto ? `Atual: ${atual[c]}. Em branco, fica como está.` : undefined}>
              <Input
                id={`${id}-${c}`}
                type={c === "email" ? "email" : "text"}
                maxLength={limites[c]}
                autoComplete="off"
                aria-describedby={oculto ? `${id}-${c}-dica` : undefined}
                value={valores[c]}
                onChange={(e) => setValores((v) => ({ ...v, [c]: e.target.value }))}
              />
            </Campo>
          );
        })}
      </div>
      <div className="flex justify-end gap-2">
        <Button variante="fantasma" tamanho="compacto" onClick={aoCancelar} disabled={salvando}>
          Cancelar
        </Button>
        <Button type="submit" variante="primaria" tamanho="compacto" disabled={salvando || Object.keys(mudou).length === 0}>
          {salvando ? "Salvando…" : "Salvar contato"}
        </Button>
      </div>
    </form>
  );
}
