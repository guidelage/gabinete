import { Columns3, Compass, ContactRound, Gauge, Headset, ShieldCheck } from "lucide-react";
import type { ComponentType } from "react";

export interface PropsDoIcone {
  size?: number;
  className?: string;
  "aria-hidden"?: boolean | "true" | "false";
  focusable?: boolean | "true" | "false" | "auto";
}
export type IconeDeModulo = ComponentType<PropsDoIcone>;

/**
 * O disco com o ponteiro: o ícone que era do Disk30 e agora é do Radar30 (o Disk30 passou a ser o headset). Traço em
 * `currentColor`, como os ícones do lucide, para herdar a cor do contexto (menu, cartão, tema claro e escuro).
 */
export function IconeDisco({ size = 24, className, ...resto }: PropsDoIcone) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      {...resto}
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 12L17 7" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" />
    </svg>
  );
}

/** Fonte ÚNICA do ícone de cada módulo: Sidebar, Central (cartões) e seletor de módulos importam daqui. */
export const ICONE_DO_MODULO = {
  Flow: Columns3,
  Disk: Headset,
  CRM: ContactRound,
  Fiscal: ShieldCheck,
  // Cockpit Executivo: o mostrador. Só Chefia e Deputado; o mesmo glifo na Sidebar, na Central e no seletor de módulos.
  Cockpit: Gauge,
  Radar: IconeDisco,
  Eixo: Compass,
} as const satisfies Record<string, IconeDeModulo>;
export type BaseDoModulo = keyof typeof ICONE_DO_MODULO;

/** Cor da marca de cada módulo ativo (bloco do ícone na Central); os demais usam o bloco neutro. */
export const BLOCO_DO_MODULO: Partial<Record<BaseDoModulo, string>> = {
  Flow: "border-transparent bg-marca-azul text-sobre-menu",
  Disk: "border-transparent bg-marca-verde text-sobre-menu",
  // CRM30 (PR #68): o mesmo glifo da Sidebar, agora com bloco próprio como Flow30 e Disk30. Grafite com o ícone em ouro:
  // contraste muito acima de 3:1 nas quatro paletas, e o contorno `borda` mantém o bloco visível no tema escuro.
  CRM: "border-borda bg-marca-grafite text-marca-ouro",
  // Fiscal30: bloco neutro de contorno forte (cor racionada); o glifo ShieldCheck é o mesmo da Sidebar.
  Fiscal: "border-borda-campo bg-superficie text-texto",
  // Cockpit: grafite com o ícone em ouro (o mesmo par do CRM30, contraste muito acima de 3:1 nas quatro paletas).
  Cockpit: "border-borda bg-marca-grafite text-marca-ouro",
};
