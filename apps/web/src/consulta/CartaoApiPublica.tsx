import { ExternalLink, Search, Send, Workflow } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Seletor } from "../components/ui/seletor";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import type { Falha, Resultado } from "../mesa/api";
import { dataHora } from "../mesa/regras";
import { NOME_AREA } from "../rotulos";
import type { ClienteConsulta, FonteApi, ResultadoApi } from "./api";
import type { PedidoDeDemanda } from "./ConsultaTela";
import { AREA_PADRAO_DA_FONTE, entradasDoResultado, mensagemDaApiPublica, recorteDoPncp, type EntradaDeResultado } from "./resultado";

const TRIBUNAIS = ["TJRJ", "TRF2", "TRE-RJ", "TRT1", "TJSP", "TJMG", "TJDFT", "TRF1", "TRF3", "TRT2", "STJ", "TST"] as const;
const AREAS_DA_API = (["fiscalizacao", "legislativo"] as const).map((codigo) => ({ codigo, nome: NOME_AREA[codigo] ?? codigo }));

interface Props {
  fonte: FonteApi;
  titulo: string;
  campo: string;
  dica: string;
  consultar: (valor: string, tribunal?: string) => Promise<Resultado<ResultadoApi>>;
  comTribunal: boolean;
  /** DataJud sem chave neste servidor: o cartão explica o que falta em vez de falhar na primeira consulta. */
  indisponivel: boolean;
  cliente: ClienteConsulta;
  aoPedirDemanda: (p: PedidoDeDemanda) => void;
}

/** Um cartão de fonte pública: campo, consulta, resultado normalizado, "Virar demanda no Flow30" e "Encaminhar". */
export function CartaoApiPublica({ fonte, titulo, campo, dica, consultar, comTribunal, indisponivel, cliente, aoPedirDemanda }: Props) {
  const id = useId();
  const [valor, setValor] = useState("");
  const [tribunal, setTribunal] = useState<string>("TJRJ");
  const [consultando, setConsultando] = useState(false);
  const [resultado, setResultado] = useState<ResultadoApi | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);

  async function buscar(e: FormEvent) {
    e.preventDefault();
    if (valor.trim().length < 2 || consultando) return;
    setConsultando(true);
    setFalha(null);
    const r = await consultar(valor.trim(), comTribunal ? tribunal : undefined);
    setConsultando(false);
    if (!r.ok) {
      setResultado(null);
      setFalha(r);
      return;
    }
    setResultado(r.dados);
  }

  const entradas = resultado !== null && resultado.estado !== "nao_configurado" ? entradasDoResultado(resultado) : [];
  const recorte = resultado !== null ? recorteDoPncp(resultado) : null;

  function pedir(entrada: EntradaDeResultado, encaminhar: boolean) {
    aoPedirDemanda({
      titulo: encaminhar ? "Encaminhar o resultado" : "Virar demanda no Flow30",
      areaInicial: AREA_PADRAO_DA_FONTE[fonte],
      tituloInicial: entrada.titulo.slice(0, 160),
      encaminhar,
      areas: AREAS_DA_API,
      criar: ({ area, ...d }) =>
        cliente.virarDemandaPublica({
          ...d, // título, prioridade e, no Encaminhar, o destinatário e o recado
          fonte,
          resumo: entrada.resumo,
          url: entrada.url,
          area: area === "legislativo" ? "legislativo" : "fiscalizacao",
        }),
    });
  }

  return (
    <li className="flex flex-col gap-3 rounded-painel border border-borda-cartao bg-cartao p-4 shadow-cartao">
      <h3 className="m-0 font-display text-base font-bold">{titulo}</h3>
      {indisponivel ? (
        <Alert variante="neutro" className="mb-0">
          O DataJud exige uma chave do CNJ. Peça a quem administra o servidor para configurar <code>GABINETE_DATAJUD_API_KEY</code>.
        </Alert>
      ) : (
        <form onSubmit={(e) => void buscar(e)} className="grid gap-2">
          <label htmlFor={`${id}-campo`} className="text-sm font-semibold">
            {campo}
          </label>
          <div className="flex flex-wrap gap-2">
            <Input
              id={`${id}-campo`}
              value={valor}
              maxLength={comTribunal ? 30 : 100}
              aria-describedby={`${id}-dica`}
              className="min-w-0 flex-1"
              onChange={(e) => setValor(e.target.value)}
            />
            {comTribunal && (
              <Seletor aria-label="Tribunal" value={tribunal} aoMudar={(escolha) => setTribunal(escolha)} className="w-28">
                {TRIBUNAIS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Seletor>
            )}
            <Button type="submit" variante="primaria" disabled={consultando || valor.trim().length < 2}>
              <Search aria-hidden="true" focusable="false" size={15} />
              Consultar
            </Button>
          </div>
          <p id={`${id}-dica`} className="m-0 text-xs text-texto-fraco">
            {dica}
          </p>
        </form>
      )}
      {consultando && (
        <Carregando texto="Consultando a fonte oficial…">
          <Esqueleto className="h-16 w-full" />
        </Carregando>
      )}
      {falha !== null && (
        <Alert variante="perigo" className="mb-0">
          {mensagemDaApiPublica(falha.codigo, "Não foi possível consultar. Tente de novo.")}
        </Alert>
      )}
      {resultado?.estado === "nao_configurado" && (
        <Alert variante="neutro" className="mb-0">
          Fonte sem credencial neste servidor ({resultado.falta}).
        </Alert>
      )}
      {resultado !== null && resultado.estado !== "nao_configurado" && !consultando && (
        <div className="grid gap-2">
          <p className="m-0 flex flex-wrap items-center gap-2 text-xs text-texto-fraco">
            <Badge>{resultado.cache === true ? "Do cache" : "Agora"}</Badge>
            {resultado.consultado_em ? <span className="tabular-nums">Consultado em {dataHora(resultado.consultado_em)}</span> : null}
          </p>
          {recorte !== null && <p className="m-0 text-xs text-texto-fraco tabular-nums">{recorte.linha}</p>}
          {entradas.length === 0 && recorte !== null ? (
            <Alert variante="neutro" className="mb-0">
              {recorte.vazio}
            </Alert>
          ) : entradas.length === 0 ? (
            <p className="m-0 text-sm text-texto-fraco">A fonte não devolveu registros para essa busca.</p>
          ) : (
            <ul className="m-0 grid list-none gap-2 p-0">
              {entradas.map((en) => (
                <li key={en.chave} className="grid gap-1.5 rounded-campo border border-borda-campo bg-superficie p-3">
                  <p className="m-0 text-sm font-semibold break-words">{en.titulo}</p>
                  {en.resumo !== "" && <p className="m-0 text-sm text-texto-fraco break-words">{en.resumo}</p>}
                  <div className="flex flex-wrap items-center gap-2">
                    {en.url !== null && (
                      <a
                        href={en.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-sm text-texto underline focus-visible:outline-2 focus-visible:outline-foco"
                      >
                        <ExternalLink aria-hidden="true" focusable="false" size={14} />
                        Abrir na fonte oficial
                      </a>
                    )}
                    <Button variante="secundaria" tamanho="compacto" onClick={() => pedir(en, false)}>
                      <Workflow aria-hidden="true" focusable="false" size={15} />
                      Virar demanda no Flow30
                    </Button>
                    <Button variante="fantasma" tamanho="compacto" onClick={() => pedir(en, true)}>
                      <Send aria-hidden="true" focusable="false" size={15} />
                      Encaminhar
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}
