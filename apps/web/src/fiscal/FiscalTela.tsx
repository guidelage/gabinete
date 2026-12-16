import { useCallback, useEffect, useMemo, useState } from "react";

import { Alert } from "../components/ui/alert";
import { NomeModulo } from "../components/ui/shell";
import { SegmentedControl } from "../components/ui/segmented-control";
import { useDossieFiscalNoHash } from "../rota";
import { criarClienteFiscal, type ClienteFiscal, type DossieDaLista } from "./api";
import { AbaConsultar } from "./AbaConsultar";
import { AbaDossies } from "./AbaDossies";
import { AbaFontes } from "./AbaFontes";
import { DetalheDossie } from "./DetalheDossie";

type Aba = "dossies" | "consultar" | "fontes";

/**
 * Fiscal30 (#/fiscal): consulta unificada de fontes públicas, dossiês com evidências rastreáveis, encaminhamentos e minutas.
 * Sinais automáticos são conferência técnica, nunca acusação. O link `#/fiscal/dossie/<id>` abre o dossiê.
 */
export function FiscalTela({ cliente, ehGestor }: { cliente?: ClienteFiscal; ehGestor: boolean }) {
  const api = useMemo(() => cliente ?? criarClienteFiscal(), [cliente]);
  const { dossieId, abrir, fechar } = useDossieFiscalNoHash();
  const [aba, setAba] = useState<Aba>("dossies");
  const [versao, setVersao] = useState(0);
  const [dossies, setDossies] = useState<DossieDaLista[]>([]);
  const [semAcesso, setSemAcesso] = useState(false);
  const mudou = useCallback(() => setVersao((v) => v + 1), []);

  // A lista curta alimenta o "Salvar em dossiê" da consulta; o 403 do servidor é quem decide o acesso.
  useEffect(() => {
    let vivo = true;
    void api.listar().then((r) => {
      if (!vivo) return;
      if (r.ok) {
        setDossies(r.dados.itens);
        setSemAcesso(false);
      } else if (r.status === 403) setSemAcesso(true);
    });
    return () => {
      vivo = false;
    };
  }, [api, versao]);

  if (semAcesso) return <Alert variante="neutro">O Fiscal30 é restrito à equipe de Fiscalização, Chefia e Deputado.</Alert>;

  return (
    <div className="space-y-5 pb-4">
      <header className="flex flex-col gap-3 border-b border-borda pb-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <p className="etiqueta m-0 text-texto-fraco">Módulo 04 · Fiscalização</p>
          <h1 className="m-0 mt-1 font-display text-2xl font-extrabold tracking-tight text-texto">
            <NomeModulo base="Fiscal" tom="texto" ativo />
          </h1>
          <p className="m-0 mt-1 text-sm text-texto-fraco">
            Fontes públicas, dossiês com evidências rastreáveis e encaminhamentos aos órgãos de controle.
          </p>
        </div>
        <SegmentedControl<Aba>
          rotulo="Seções do Fiscal30"
          valor={aba}
          aoMudar={setAba}
          opcoes={[
            { valor: "dossies", rotulo: "Dossiês & Painel" },
            { valor: "consultar", rotulo: "Consultar Fontes" },
            { valor: "fontes", rotulo: "Fontes & Conectores" },
          ]}
        />
      </header>

      {aba === "dossies" && <AbaDossies cliente={api} podeReservar={ehGestor} aoAbrir={abrir} versao={versao} aoMudar={mudou} />}
      {aba === "consultar" && (
        <AbaConsultar
          cliente={api}
          dossies={dossies}
          podeReservar={ehGestor}
          aoSalvo={(id) => {
            mudou();
            setAba("dossies");
            abrir(id);
          }}
        />
      )}
      {aba === "fontes" && <AbaFontes cliente={api} />}
      {dossieId !== null && <DetalheDossie key={dossieId} dossieId={dossieId} cliente={api} aoFechar={fechar} aoMudar={mudou} />}
    </div>
  );
}
