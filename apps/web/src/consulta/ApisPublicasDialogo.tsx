import { Landmark } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Dialog } from "../components/ui/dialog";
import type { ClienteConsulta } from "./api";
import { CartaoApiPublica } from "./CartaoApiPublica";
import type { PedidoDeDemanda } from "./ConsultaTela";

/**
 * Fontes públicas (BrasilAPI, PNCP, Câmara, Senado, DataJud). Saiu da aba da Consulta30 (que agora é só conversa) e vive
 * neste diálogo, aberto pelo botão "Fontes públicas" da barra lateral. Dado público e oficial; nenhum dado de cidadão sai.
 */
export function ApisPublicasDialogo({ cliente, aberto, aoFechar, aoPedirDemanda }: { cliente: ClienteConsulta; aberto: boolean; aoFechar: () => void; aoPedirDemanda: (p: PedidoDeDemanda) => void }) {
  const [datajudPronto, setDatajudPronto] = useState<boolean | null>(null);
  useEffect(() => {
    if (!aberto) return;
    let vivo = true;
    void cliente.catalogo().then((r) => {
      if (vivo && r.ok) setDatajudPronto(r.dados.itens.find((i) => i.fonte === "datajud")?.estado === "pronto");
    });
    return () => {
      vivo = false;
    };
  }, [aberto, cliente]);
  const cartoes = useMemo(
    () => [
      { fonte: "brasilapi" as const, chave: "cnpj", titulo: "CNPJ (BrasilAPI)", campo: "CNPJ", dica: "14 dígitos, com ou sem pontuação", consultar: (v: string) => cliente.cnpj(v.replace(/[.\-/\s]/g, "")) },
      { fonte: "brasilapi" as const, chave: "cep", titulo: "CEP (BrasilAPI)", campo: "CEP", dica: "8 dígitos", consultar: (v: string) => cliente.cep(v.replace(/\D/g, "")) },
      { fonte: "pncp" as const, chave: "pncp", titulo: "Contratações (PNCP)", campo: "Objeto da contratação", dica: "Ex.: ambulância, merenda. Só pregão eletrônico do RJ, últimos 30 dias, nos primeiros 50 registros", consultar: (v: string) => cliente.pncp(v) },
      { fonte: "camara" as const, chave: "camara", titulo: "Proposições (Câmara dos Deputados)", campo: "Palavra-chave", dica: "Ementa da proposição", consultar: (v: string) => cliente.camara(v) },
      { fonte: "senado" as const, chave: "senado", titulo: "Matérias (Senado Federal)", campo: "Palavra-chave", dica: "Ementa da matéria", consultar: (v: string) => cliente.senado(v) },
      {
        fonte: "datajud" as const,
        chave: "datajud",
        titulo: "Processo (DataJud / TJRJ)",
        campo: "Número do processo",
        dica: "Número único do CNJ, 20 dígitos",
        consultar: (v: string, tribunal?: string) => cliente.datajud(v, tribunal ?? "TJRJ"),
      },
    ],
    [cliente],
  );
  return (
    <Dialog aberto={aberto} aoFechar={aoFechar} titulo="Fontes públicas" tamanho="largo">
      <p className="m-0 mb-3 flex items-center gap-2 text-sm text-texto-fraco">
        <Landmark aria-hidden="true" focusable="false" size={16} />
        Dados públicos e oficiais. Cada consulta passa pelo servidor do gabinete; nenhum dado de cidadão sai daqui.
      </p>
      <ul aria-label="Fontes públicas" className="m-0 grid list-none gap-4 p-0 lg:grid-cols-2">
        {cartoes.map((c) => (
          <CartaoApiPublica
            key={c.chave}
            fonte={c.fonte}
            titulo={c.titulo}
            campo={c.campo}
            dica={c.dica}
            consultar={c.consultar}
            comTribunal={c.chave === "datajud"}
            indisponivel={c.chave === "datajud" && datajudPronto === false}
            cliente={cliente}
            aoPedirDemanda={aoPedirDemanda}
          />
        ))}
      </ul>
    </Dialog>
  );
}
