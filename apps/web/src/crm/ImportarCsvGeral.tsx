import { useEffect, useId, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { useAvisos } from "../components/ui/toast";
import { mensagemErroCrm, type ClienteCrm, type GrupoCrm, type ResultadoImportacao } from "./api";
import { MOTIVO } from "./GruposCrm";

const numero = (n: number) => n.toLocaleString("pt-BR");

export const DESTINOS = ["sem_grupo", "existente", "novo"] as const;
export type Destino = (typeof DESTINOS)[number];
const ROTULO_DESTINO: Record<Destino, string> = {
  sem_grupo: "Sem grupo (só base geral)",
  existente: "Grupo existente",
  novo: "+ Criar novo grupo na importação",
};

/**
 * Importar CSV geral do CRM30 (PR #68), a partir da aba Contatos: colunas nome + telefone e/ou e-mail, até 2000 linhas e
 * 2 MB. O arquivo vai cru no corpo (sem multipart), é lido na memória do servidor, cada contato é cifrado e o texto não
 * fica guardado. O destino é escolhido aqui: só a base geral, um grupo existente ou um grupo novo criado na importação
 * (o servidor recusa as duas coisas juntas). A tela só mostra a contagem do resultado, nunca o conteúdo.
 */
export function ImportarCsvGeral({ cliente, aoFechar, aoImportou }: { cliente: ClienteCrm; aoFechar: () => void; aoImportou: () => void }) {
  const id = useId();
  const { avisar } = useAvisos();
  const [grupos, setGrupos] = useState<GrupoCrm[] | null>(null);
  const [destino, setDestino] = useState<Destino>("sem_grupo");
  const [grupoId, setGrupoId] = useState("");
  const [nomeNovo, setNomeNovo] = useState("");
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [resultado, setResultado] = useState<ResultadoImportacao | null>(null);

  useEffect(() => {
    let vivo = true;
    void cliente.grupos().then((r) => {
      if (vivo) setGrupos(r.ok ? r.dados.itens.filter((g) => !g.arquivado) : []);
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  const nomeLimpo = nomeNovo.trim().replace(/\s+/g, " ");
  const destinoPronto = destino === "sem_grupo" || (destino === "existente" && grupoId !== "") || (destino === "novo" && nomeLimpo.length >= 2);
  const pode = arquivo !== null && destinoPronto && !ocupado;

  async function enviar() {
    if (arquivo === null || !pode) return;
    setOcupado(true);
    setErro(null);
    const alvo = destino === "existente" ? { grupo_id: grupoId } : destino === "novo" ? { novo_grupo_nome: nomeLimpo } : {};
    const r = await cliente.importarCsvGeral(alvo, arquivo);
    setOcupado(false);
    if (!r.ok) return setErro(mensagemErroCrm(r.codigo, r.status));
    setResultado(r.dados);
    setArquivo(null);
    avisar(`${numero(r.dados.importados)} contato(s) novo(s) na base.`, "sucesso");
    aoImportou();
  }

  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      titulo="Importar CSV"
      sobretitulo="Base geral do CRM30"
      rodape={
        <>
          <Button variante="fantasma" onClick={aoFechar}>
            Fechar
          </Button>
          <Button variante="primaria" disabled={!pode} onClick={() => void enviar()}>
            {ocupado ? "Importando…" : "Importar"}
          </Button>
        </>
      }
    >
      <p className="m-0 mb-3 text-sm text-texto-fraco">
        Um arquivo CSV com a coluna <strong>nome</strong> e ao menos <strong>telefone</strong> ou <strong>email</strong>. Até 2000 linhas e 2 MB. Quem já existe na base é reaproveitado; ninguém é duplicado.
      </p>
      <Campo id={`${id}-destino`} rotulo="Destino do grupo">
        <Seletor id={`${id}-destino`} value={destino} aoMudar={(escolha) => setDestino(escolha as Destino)}>
          {DESTINOS.map((d) => (
            <option key={d} value={d}>
              {ROTULO_DESTINO[d]}
            </option>
          ))}
        </Seletor>
      </Campo>
      {destino === "existente" && (
        <Campo
          id={`${id}-grupo`}
          rotulo="Grupo"
          {...(grupos !== null && grupos.length === 0 ? { dica: "Ainda não há grupos. Escolha “Criar novo grupo na importação”." } : {})}
        >
          <Seletor id={`${id}-grupo`} buscavel buscaPlaceholder="Buscar grupo…" value={grupoId} aoMudar={(escolha) => setGrupoId(escolha)} disabled={grupos === null || grupos.length === 0}>
            <option value="">Escolha um grupo</option>
            {(grupos ?? []).map((g) => (
              <option key={g.id} value={g.id}>
                {g.nome}
              </option>
            ))}
          </Seletor>
        </Campo>
      )}
      {destino === "novo" && (
        <Campo id={`${id}-nome`} rotulo="Nome do novo grupo" dica="De 2 a 80 caracteres. O grupo nasce como lista manual.">
          <Input id={`${id}-nome`} value={nomeNovo} maxLength={80} onChange={(e) => setNomeNovo(e.target.value)} autoComplete="off" />
        </Campo>
      )}
      <label htmlFor={`${id}-csv`} className="mb-1 block text-sm font-semibold">
        Arquivo CSV
      </label>
      <input
        id={`${id}-csv`}
        type="file"
        accept=".csv,text/csv"
        onChange={(e) => {
          setArquivo(e.target.files?.[0] ?? null);
          setResultado(null);
          setErro(null);
        }}
        className="block w-full text-sm"
      />
      {erro !== null && (
        <div className="mt-3">
          <Alert variante="perigo">{erro}</Alert>
        </div>
      )}
      {resultado !== null && (
        <div role="status" data-resultado-importacao className="mt-3 rounded-campo border border-borda-cartao bg-superficie p-3 text-sm tabular-nums">
          <p className="m-0 font-semibold">
            {numero(resultado.importados)} contatos novos · {numero(resultado.linhas)} linhas lidas
          </p>
          <ul className="m-0 mt-1 list-none p-0 text-texto-fraco">
            <li>{numero(resultado.ja_existiam ?? resultado.atualizados)} já existiam na base</li>
            {resultado.grupo_id != null && (
              <li>
                {numero(resultado.vinculados_agora)} no grupo agora{resultado.grupo_criado === true ? " (grupo criado agora)" : ""}
              </li>
            )}
            <li>{numero(resultado.ignorados)} ignoradas</li>
            {Object.entries(resultado.motivos).map(([m, n]) => (
              <li key={m} className="pl-3">
                {numero(n)} {MOTIVO[m] ?? m}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  );
}
