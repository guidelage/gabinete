import { useState } from "react";

import { Alert } from "../components/ui/alert";
import { MenuExportar } from "../components/ui/menu-exportar";
import { mensagemDeErro } from "../mesa/regras";
import type { ClienteEleitoral, FormatoEleitoral } from "./eleitoral-api";

const OPCOES = [
  { formato: "xlsx", rotulo: "Excel (.xlsx)" },
  { formato: "csv", rotulo: "CSV (.csv)" },
] as const;

const MENSAGENS: Record<string, string> = {
  sem_dados_para_exportar: "Não há votação neste recorte para exportar.",
  exportacao_grande_demais: "O recorte é grande demais para um arquivo só. Filtre por município ou zona.",
};

/** Link de download de verdade (a API responde como anexo): nada fica montado no navegador. */
function baixar(url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  document.body.append(link);
  link.click();
  link.remove();
}

/** "Exportar" do Eleitoral: confere o pedido (carregando e erro claro) e só então dispara o download do recorte. */
export function ExportarEleitoral({ cliente, urlDe }: { cliente: ClienteEleitoral; urlDe: ((formato: FormatoEleitoral) => string) | null }) {
  const [ocupado, setOcupado] = useState(false);
  const [falha, setFalha] = useState<string | null>(null);

  async function exportar(formato: FormatoEleitoral) {
    if (urlDe === null) return;
    const url = urlDe(formato);
    setOcupado(true);
    setFalha(null);
    const r = await cliente.conferirExportacao(url);
    setOcupado(false);
    if (r.ok) baixar(url);
    else setFalha(r.status === 403 ? "Só chefia, deputado, Mobilização e Articulação exportam a votação." : (MENSAGENS[r.codigo] ?? `Não foi possível exportar. ${mensagemDeErro(r)}`));
  }

  return (
    <div className="flex flex-col items-end gap-2">
      <MenuExportar<FormatoEleitoral> opcoes={OPCOES} aoEscolher={(f) => void exportar(f)} ocupado={ocupado} desabilitado={urlDe === null} />
      {falha !== null && <Alert variante="perigo">{falha}</Alert>}
    </div>
  );
}
