import { FileDown } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { useAvisos } from "../components/ui/toast";
import { MOTIVO_REJEICAO, URL_MODELO_CSV, type ClienteEleitoral, type ResumoArquivo } from "./eleitoral-api";
import { numero } from "./graficos-eleitorais";
import { detectarTipo, ehArquivoDeVotacao, mensagemImportacao, mesmoArquivo, type TipoArquivo } from "./importacao-regras";

const CAMPO_TEXTO =
  "h-9 w-full rounded-campo border border-borda-campo bg-superficie px-2.5 text-sm text-texto placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco";
const CAMPO_ARQUIVO =
  "block w-full cursor-pointer text-sm text-texto file:mr-3 file:cursor-pointer file:rounded-campo file:border file:border-borda-campo file:bg-superficie file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-texto";

export interface ImportarDialogoProps {
  aberto: boolean;
  aoFechar: () => void;
  cliente: ClienteEleitoral;
  /** Candidatos já cadastrados: viram sugestões (`<datalist>`) para não criar a mesma pessoa com outra grafia. */
  candidatosCadastrados: readonly string[];
  aoImportar: () => void;
}

/**
 * Importação única: um seletor (`.xlsx`, `.csv` ou `.zip`) e o formulário muda conforme o arquivo (nome e cabeçalho). Planilha pede
 * só Candidato, Ano e Cargo (opcionais); arquivo bruto do TSE destaca o número do candidato e deixa os locais de votação num
 * bloco recolhido. O mesmo arquivo nunca vai nos dois campos e o erro da API sempre aparece com o motivo real.
 */
export function ImportarDialogo({ aberto, aoFechar, cliente, candidatosCadastrados, aoImportar }: ImportarDialogoProps) {
  const { avisar } = useAvisos();
  const idLista = useId();
  // Arquivo e tipo mudam juntos: enquanto o cabeçalho do novo é lido, o formulário (e o campo de locais) não desmonta.
  const [principal, setPrincipal] = useState<{ arquivo: File; tipo: TipoArquivo } | null>(null);
  const [lendo, setLendo] = useState(false);
  const [locais, setLocais] = useState<File | null>(null);
  const [cargo, setCargo] = useState("");
  const [ano, setAno] = useState("");
  const [candidato, setCandidato] = useState("");
  const [numeroCand, setNumeroCand] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [resumo, setResumo] = useState<ResumoArquivo | null>(null);
  const entrada = useRef<HTMLInputElement>(null);
  const entradaLocais = useRef<HTMLInputElement>(null);
  const escolha = useRef(0); // uma leitura atrasada não sobrepõe o arquivo escolhido depois

  const arquivo = principal?.arquivo ?? null;
  const tipo = principal?.tipo ?? null;

  const limparLocais = () => {
    setLocais(null);
    if (entradaLocais.current) entradaLocais.current.value = "";
  };
  // Sem arquivo principal do TSE o campo de locais some da tela: o que estava anexado sai junto.
  const trocarPrincipal = (novo: { arquivo: File; tipo: TipoArquivo } | null) => {
    setPrincipal(novo);
    setLendo(false);
    if (novo?.tipo !== "tse") limparLocais();
  };
  const limpar = () => {
    escolha.current += 1;
    trocarPrincipal(null);
    if (entrada.current) entrada.current.value = "";
  };
  const fechar = () => {
    limpar();
    setErro(null);
    setAviso(null);
    setResumo(null);
    aoFechar();
  };

  const escolherPrincipal = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    const vez = ++escolha.current;
    setResumo(null);
    setErro(null);
    if (f !== null && mesmoArquivo(f, locais)) {
      setAviso("Esse é o mesmo arquivo do campo de locais de votação. Escolha o votacao_secao aqui e o eleitorado_local_votacao lá.");
      e.target.value = "";
      trocarPrincipal(null);
      return;
    }
    setAviso(null);
    if (f === null) {
      trocarPrincipal(null);
      return;
    }
    setLendo(true);
    const novoTipo = await detectarTipo(f);
    if (vez === escolha.current) trocarPrincipal({ arquivo: f, tipo: novoTipo });
  };
  const escolherLocais = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    setResumo(null);
    setErro(null);
    if (f !== null && (mesmoArquivo(f, arquivo) || ehArquivoDeVotacao(f.name))) {
      setAviso("O campo de locais pede o eleitorado_local_votacao_AAAA.zip, que é outro arquivo do TSE. Esse é o votacao_secao.");
      e.target.value = "";
      setLocais(null);
      return;
    }
    setAviso(null);
    setLocais(f);
  };

  const enviar = async () => {
    if (arquivo === null || lendo || mesmoArquivo(arquivo, locais)) return;
    setOcupado(true);
    setErro(null);
    const r = await cliente.importarArquivo({
      arquivo,
      ...(tipo === "tse" && locais ? { locais_votacao: locais } : {}),
      cargo,
      ano,
      candidato,
      ...(tipo === "tse" ? { numero: numeroCand } : {}),
    });
    setOcupado(false);
    if (!r.ok) {
      setErro(mensagemImportacao(r.codigo, r.status));
      return;
    }
    setResumo(r.dados);
    limpar();
    if (r.dados.inseridos + r.dados.atualizados + r.dados.locais_inseridos + r.dados.locais_atualizados > 0) {
      avisar(`Votação importada: ${numero(r.dados.inseridos)} novas e ${numero(r.dados.atualizados)} atualizadas.`, "sucesso");
      aoImportar();
    }
  };

  return (
    <Dialog
      aberto={aberto}
      aoFechar={fechar}
      titulo="Importar votação (TSE)"
      sobretitulo="Território Eleitoral"
      tamanho="largo"
      rodape={
        <>
          <Button variante="fantasma" onClick={fechar}>
            Fechar
          </Button>
          <Button variante="primaria" disabled={arquivo === null || lendo || ocupado} onClick={() => void enviar()}>
            {ocupado ? "Importando…" : "Importar"}
          </Button>
        </>
      }
    >
      <p className="m-0 mb-3 text-sm text-texto-fraco">
        Só votação agregada pública do TSE (total de votos por município, bairro ou local de votação): nenhum dado de eleitor. Reimportar atualiza os números, sem duplicar.
      </p>
      {aviso !== null && <Alert variante="atencao">{aviso}</Alert>}
      {erro !== null && <Alert variante="perigo">{erro}</Alert>}

      <Campo
        id="eleitoral-arquivo"
        rotulo="Arquivo (.xlsx, .csv ou .zip)"
        dica="Planilha consolidada (.xlsx ou .csv) ou votacao_secao_AAAA_RJ.zip direto do TSE, sem abrir no Excel."
      >
        <input ref={entrada} id="eleitoral-arquivo" type="file" accept=".xlsx,.csv,.zip,text/csv,application/zip" onChange={(e) => void escolherPrincipal(e)} className={CAMPO_ARQUIVO} />
      </Campo>

      {tipo === null && (
        <p className="m-0 mb-3 text-sm text-texto-fraco">
          Escolha o arquivo para ver os campos. Modelo antigo em CSV:{" "}
          <a href={URL_MODELO_CSV} download className="inline-flex items-center gap-1.5 text-link underline">
            <FileDown aria-hidden="true" focusable="false" size={15} />
            baixar modelo
          </a>
        </p>
      )}

      {tipo === "planilha" && (
        <section aria-label="Dados da planilha" className="mb-1">
          <p className="m-0 mb-3 text-sm text-texto">
            Planilha consolidada: <code>Bairro | Município | Candidato (AAAA)</code>. O nome e o ano vêm do cabeçalho; preencha só para sobrescrever.
          </p>
          <div className="grid gap-x-3 sm:grid-cols-3">
            <Campo id="eleitoral-imp-candidato" rotulo="Candidato (opcional)">
              <input
                id="eleitoral-imp-candidato"
                list={idLista}
                value={candidato}
                onChange={(e) => setCandidato(e.target.value)}
                maxLength={120}
                autoComplete="off"
                placeholder="Escolha um já cadastrado"
                className={CAMPO_TEXTO}
              />
            </Campo>
            <Campo id="eleitoral-imp-ano" rotulo="Ano da eleição (opcional)">
              <input id="eleitoral-imp-ano" inputMode="numeric" value={ano} onChange={(e) => setAno(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="2026" className={CAMPO_TEXTO} />
            </Campo>
            <Campo id="eleitoral-imp-cargo" rotulo="Cargo (opcional)">
              <input id="eleitoral-imp-cargo" value={cargo} onChange={(e) => setCargo(e.target.value)} placeholder="Deputado Estadual" maxLength={60} className={CAMPO_TEXTO} />
            </Campo>
          </div>
        </section>
      )}

      {tipo === "tse" && (
        <section aria-label="Dados do arquivo do TSE" className="mb-1">
          <Alert variante="neutro">
            O arquivo bruto traz todos os candidatos: diga qual importar. O cargo e o ano saem do próprio arquivo.
          </Alert>
          <Campo id="eleitoral-imp-numero" rotulo="Número do candidato (ex.: 30333)" dica="Em vereador e prefeito o número se repete entre municípios: preencha também o nome.">
            <input id="eleitoral-imp-numero" inputMode="numeric" value={numeroCand} onChange={(e) => setNumeroCand(e.target.value.replace(/\D/g, "").slice(0, 9))} placeholder="30333" className={CAMPO_TEXTO} />
          </Campo>
          <div className="grid gap-x-3 sm:grid-cols-3">
            <Campo id="eleitoral-imp-candidato" rotulo="Nome do candidato (NM_VOTAVEL)">
              <input id="eleitoral-imp-candidato" list={idLista} value={candidato} onChange={(e) => setCandidato(e.target.value)} maxLength={120} autoComplete="off" className={CAMPO_TEXTO} />
            </Campo>
            <Campo id="eleitoral-imp-ano" rotulo="Ano (opcional)">
              <input id="eleitoral-imp-ano" inputMode="numeric" value={ano} onChange={(e) => setAno(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="2024" className={CAMPO_TEXTO} />
            </Campo>
            <Campo id="eleitoral-imp-cargo" rotulo="Cargo (opcional)">
              <input id="eleitoral-imp-cargo" value={cargo} onChange={(e) => setCargo(e.target.value)} placeholder="Detectado pelo arquivo" maxLength={60} className={CAMPO_TEXTO} />
            </Campo>
          </div>
          <details className="mb-4 rounded-campo border border-borda-cartao bg-superficie p-3">
            <summary className="cursor-pointer text-sm font-semibold text-texto focus-visible:outline-2 focus-visible:outline-foco">
              Anexar locais de votação (eleitorado_local_votacao.zip)
            </summary>
            <p className="m-0 mt-2 mb-3 text-sm text-texto-fraco">
              É um arquivo <strong>diferente</strong> do TSE (<code>eleitorado_local_votacao_AAAA.zip</code>), com endereço, bairro e coordenadas das escolas. Sem ele a votação entra por município e por escola, mas sem bairro nem pinos no mapa.
            </p>
            <Campo id="eleitoral-locais" rotulo="Locais de votação (opcional)">
              <input ref={entradaLocais} id="eleitoral-locais" type="file" accept=".zip,.csv,application/zip,text/csv" onChange={escolherLocais} className={CAMPO_ARQUIVO} />
            </Campo>
          </details>
        </section>
      )}

      <datalist id={idLista}>
        {candidatosCadastrados.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>

      {resumo !== null && (
        <section aria-label="Resultado da importação" className="mb-4 space-y-2 rounded-painel border border-borda-cartao bg-cartao p-4">
          <p className="m-0 text-sm font-semibold text-texto">Importação concluída ({resumo.formato})</p>
          <p className="m-0 text-sm text-texto tabular-nums">
            <strong>{numero(resumo.inseridos)}</strong> inseridas · <strong>{numero(resumo.atualizados)}</strong> atualizadas ·{" "}
            <strong>{numero(resumo.rejeitadas_total)}</strong> rejeitadas (de {numero(resumo.linhas_lidas)} linhas lidas)
          </p>
          <p className="m-0 text-sm text-texto tabular-nums">
            <strong>{numero(resumo.municipios)}</strong> municípios · <strong>{numero(resumo.bairros)}</strong> bairros · <strong>{numero(resumo.locais)}</strong> locais de votação
            {resumo.anos.length > 0 ? ` · eleição ${resumo.anos.join(", ")}` : ""}
          </p>
          {resumo.candidatos.length > 0 && <p className="m-0 text-xs text-texto-fraco">Candidatos: {resumo.candidatos.join(", ")}</p>}
          {resumo.rejeitadas_total > 0 && (
            <p className="m-0 text-xs text-texto-fraco tabular-nums">
              Linhas rejeitadas: {numero(resumo.rejeitadas_total)}
              {resumo.rejeitadas.length < resumo.rejeitadas_total ? ` (as primeiras ${numero(resumo.rejeitadas.length)} abaixo)` : ""}.
            </p>
          )}
          {resumo.rejeitadas.length > 0 && (
            <ul className="m-0 max-h-40 list-disc overflow-y-auto pl-5 text-xs text-texto-fraco">
              {resumo.rejeitadas.map((r) => (
                <li key={`${r.linha}-${r.motivo}`}>
                  Linha {r.linha}: {MOTIVO_REJEICAO[r.motivo] ?? r.motivo}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </Dialog>
  );
}
