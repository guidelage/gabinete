import { ArrowRight, ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Tooltip } from "../components/ui/Tooltip";
import { mensagemDeErro } from "../mesa/regras";
import type { ClienteCockpit, LeituraEstrategica, Recorte } from "./api";
import { useCarga } from "./carga";
import { BarrasAgrupadas, BarrasHorizontais, CartaoIndicador, Esperar, Nota } from "./pecas";

const DICA_LEITURA =
  "Com a IA configurada, o texto vem do Gemini a partir só de números agregados e rótulos de categoria (nunca nomes, telefones nem conteúdo de card). Sem a IA, o sistema monta uma síntese local por regras fixas. O selo ao lado diz qual das duas gerou o texto.";

function CartaoLeitura({ cliente, ano, recorte }: { cliente: ClienteCockpit; ano: number; recorte: Recorte }) {
  const [leitura, setLeitura] = useState<LeituraEstrategica | null>(null);
  const [gerando, setGerando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [minimizada, setMinimizada] = useState(false);

  // Trocou o período: a leitura anterior descreveria outro recorte, então sai da tela.
  useEffect(() => {
    setLeitura(null);
    setErro(null);
    setMinimizada(false);
  }, [ano, recorte]);

  const gerar = () => {
    setGerando(true);
    setErro(null);
    setMinimizada(false);
    void cliente.gerarLeitura(ano, recorte).then((r) => {
      setGerando(false);
      if (r.ok) setLeitura(r.dados);
      else setErro(mensagemDeErro(r));
    });
  };

  return (
    <Card
      titulo="Leitura estratégica"
      sobretitulo="Síntese em linguagem natural"
      acoes={
        <div className="flex items-center gap-2">
          {leitura !== null && (
            <Button variante="secundaria" tamanho="compacto" data-minimizar="" aria-expanded={!minimizada} onClick={() => setMinimizada((m) => !m)}>
              {minimizada ? <ChevronDown aria-hidden="true" focusable="false" size={14} /> : <ChevronUp aria-hidden="true" focusable="false" size={14} />}
              {minimizada ? "Expandir" : "Minimizar"}
            </Button>
          )}
          <Tooltip content={DICA_LEITURA} side="left">
            <Button variante="destaque" tamanho="compacto" onClick={gerar} disabled={gerando}>
              <Sparkles aria-hidden="true" focusable="false" size={14} />
              {gerando ? "Gerando…" : "Gerar leitura estratégica"}
            </Button>
          </Tooltip>
        </div>
      }
      data-leitura=""
    >
      {erro !== null && <Alert variante="perigo">{erro}</Alert>}
      {leitura === null ? (
        <p className="m-0 text-sm text-texto-fraco">
          Ainda sem leitura neste período. Ela é gerada sob demanda a partir dos números desta tela, sem nenhum dado de cidadão.
        </p>
      ) : (
        <div aria-live="polite">
          <p className={`m-0 flex flex-wrap items-center gap-2 text-xs text-texto-fraco ${minimizada ? "" : "mb-2"}`}>
            <Badge variante={leitura.origem === "ia" ? "sucesso" : "neutro"}>{leitura.origem === "ia" ? "IA (Gemini)" : "Síntese local"}</Badge>
            <span className="tabular-nums">Gerada em {leitura.gerado_em.slice(0, 16).replace("T", " às ")}</span>
          </p>
          {!minimizada && <p className="m-0 text-sm leading-relaxed whitespace-pre-line text-texto">{leitura.texto}</p>}
        </div>
      )}
    </Card>
  );
}

/**
 * Estes três já estão na faixa executiva (Instagram, Contatos CRM30 e Fiscalizações): a grade de baixo traz só os outros oito,
 * 4×2 em tela larga, sem linha órfã. A comparação é pela chave do indicador, que o servidor mantém estável.
 */
const REPETIDOS_DA_FAIXA: ReadonlySet<string> = new Set(["instagram", "leads_crm30", "dossies_fiscal30"]);

/** Sem votação do TSE importada o cartão não é um beco sem saída: o aviso vira o atalho para a importação, na aba Eleitoral do Território. */
function AcaoImportarTse() {
  return (
    <a data-acao="importar-tse" href="#/territorio?aba=eleitoral" className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-sobre-cartao-invertido underline underline-offset-2">
      Importar CSV em Território
      <ArrowRight aria-hidden="true" focusable="false" size={14} />
    </a>
  );
}

/** Visão Geral: faixa executiva, leitura, grade de indicadores com selo de fonte e dois gráficos em SVG. */
export function AbaVisaoGeral({ cliente, ano, recorte }: { cliente: ClienteCockpit; ano: number; recorte: Recorte }) {
  const buscar = useCallback(() => cliente.visaoGeral(ano, recorte), [cliente, ano, recorte]);
  const carga = useCarga(buscar);

  return (
    <Esperar carga={carga} linhas={5}>
      {(d) => (
        <div className="space-y-5">
          <section aria-label="Faixa executiva" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {d.faixa.map((i) =>
              i.chave === "eleitoral" && i.valor === null ? (
                // O texto do servidor ("Sem votação importada. Importe o CSV do TSE em Território.") vira a ação clicável abaixo.
                <CartaoIndicador key={i.chave} i={{ ...i, detalhe: "Sem votação importada." }} destaque extra={<AcaoImportarTse />} />
              ) : (
                <CartaoIndicador key={i.chave} i={i} destaque />
              ),
            )}
          </section>
          {d.o_que_mudou !== null && (
            <p data-o-que-mudou="" className="m-0 rounded-campo border border-borda bg-superficie px-4 py-2.5 text-sm text-texto">
              <span className="font-semibold">O que mudou: </span>
              {d.o_que_mudou}
            </p>
          )}

          <CartaoLeitura cliente={cliente} ano={ano} recorte={recorte} />

          <section aria-label="Indicadores" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {d.indicadores
              .filter((i) => !REPETIDOS_DA_FAIXA.has(i.chave))
              .map((i) => (
                <CartaoIndicador key={i.chave} i={i} />
              ))}
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card titulo="Base somada por canal (heterogênea)" sobretitulo="Estoque" data-grafico="base-somada">
              <p className="m-0 mb-3 flex flex-wrap items-baseline gap-x-2 text-sm text-texto">
                <span className="font-display text-2xl font-extrabold tabular-nums">{d.base_somada.total === null ? "—" : new Intl.NumberFormat("pt-BR").format(d.base_somada.total)}</span>
                <span className="text-texto-fraco">{d.base_somada.rotulo}</span>
              </p>
              <BarrasHorizontais
                rotulo="Base somada por canal"
                itens={d.base_somada.itens.map((i) => ({ id: i.chave, rotulo: i.rotulo, valor: i.valor, origem: i.origem }))}
              />
              {/* A única ressalva da soma fica aqui, junto do número que ela explica; as demais estão em Metodologia. */}
              <Nota>{d.base_somada.nota}</Nota>
            </Card>
            <Card titulo="Produção institucional por quadrimestre" sobretitulo="Fluxo · Q1 × Q2 × Q3 · barras relativas a cada eixo" data-grafico="producao-quadrimestral">
              <BarrasAgrupadas
                rotulo="Produção institucional por quadrimestre"
                escala="por-grupo"
                grupos={d.producao_quadrimestral.eixos.map((e) => ({ id: e.chave, rotulo: e.rotulo, detalhe: e.composicao, origem: e.origens[0], origens: e.origens, valores: e.valores }))}
              />
            </Card>
          </div>
        </div>
      )}
    </Esperar>
  );
}
