import { Seletor, type OpcaoSeletor } from "./seletor";

export type OpcaoCombobox = OpcaoSeletor;

interface ComboboxProps {
  /** Id do botão: o `<Label htmlFor>` da tela aponta para ele. */
  id: string;
  valor: string;
  opcoes: OpcaoCombobox[];
  aoMudar: (valor: string) => void;
  /** Quando nenhuma opção tem o `valor` atual. */
  placeholder?: string;
  buscaPlaceholder?: string;
  vazio?: string;
  desabilitado?: boolean;
  /** Nome acessível quando não há <Label>. */
  ariaLabel?: string;
  className?: string;
}

/** O `Seletor` pesquisável com a lista pronta (pessoas com avatar, órgãos, municípios). */
export function Combobox({ valor, desabilitado, ariaLabel, placeholder = "Selecione", className, ...props }: ComboboxProps) {
  return (
    <Seletor
      {...props}
      buscavel
      value={valor}
      disabled={desabilitado}
      aria-label={ariaLabel}
      placeholder={placeholder}
      className={`h-9 text-sm ${className ?? ""}`}
    />
  );
}
