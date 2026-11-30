import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Junta classes e resolve conflito do Tailwind (a última vence), como no padrão do shadcn/ui. */
export function cn(...classes: ClassValue[]): string {
  return twMerge(clsx(classes));
}
