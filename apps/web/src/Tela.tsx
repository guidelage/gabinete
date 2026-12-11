import { LockKeyhole, LogIn, RotateCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import type { Aviso, Estado } from "./api";
import { Button, ButtonLink } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { Carregando, Esqueleto } from "./components/ui/esqueleto";
import { MalhaCanvas } from "./components/ui/malha-canvas";
import { MarcaBase30 } from "./components/ui/marca-base30";
import { NomeModulo } from "./components/ui/shell";
import { cn } from "./lib/cn";

const TEXTO_AVISO: Record<Exclude<Aviso, null>, string> = {
  falhou: "Não conseguimos concluir a entrada. Confira se você usou a conta do gabinete e tente de novo; se continuar, fale com quem administra o acesso.",
  indisponivel: "O serviço de login não respondeu agora. Aguarde um instante e tente de novo.",
};

/** Selos discretos do que protege a sessão (os mesmos de ADR 0002 e do BFF): informação, não botão. */
function SelosDeSeguranca() {
  return (
    <p data-selos-seguranca className="m-0 mt-4 flex items-center gap-1.5 text-xs text-texto-fraco">
      <LockKeyhole aria-hidden="true" focusable="false" size={12} className="shrink-0" />
      Sessão protegida · Cookie HttpOnly · Proteção CSRF
    </p>
  );
}

interface Props {
  estado: Estado;
  aviso?: Aviso;
  /** Só na tela de entrada: controles discretos no canto (o alternador de tema). */
  acoesEntrada?: ReactNode;
  /** Pergunta de novo ao servidor em que pé está a sessão (botão "Tentar novamente" do estado de erro). */
  aoTentarNovamente?: () => void;
}

const FRASES_HUB = [
  "Cada demanda no seu lugar, cada prazo à vista.",
  "Do atendimento ao cidadão à fiscalização em campo.",
  "Todo o mandato conectado em uma única base.",
  "Rotina leve, dados claros e decisões rápidas.",
] as const;

const INTERVALO_ROTADOR_MS = 4600;

const MODULOS_ENTRADA = [
  { base: "Flow", texto: "Gestão de demandas: quadro, tabela e minha fila." },
  { base: "Atende", texto: "Atendimento ao cidadão." },
  { base: "Fiscal", texto: "Fiscalização." },
  { base: "Radar", texto: "Legislativo." },
  { base: "Eixo", texto: "Iniciativas." },
];

const ATRASO_MODULO = [
  "entrada-item-1",
  "entrada-item-2",
  "entrada-item-3",
  "entrada-item-4",
  "entrada-item-5",
] as const;

/**
 * Rotador tipográfico da manchete do Hub Base30: todas as frases ocupam a mesma célula de grid (`[grid-area:1/1]`) para
 * reservar a altura da maior frase e eliminar qualquer layout shift (CLS). Pausa em `prefers-reduced-motion: reduce` e
 * não usa `aria-live` para nunca anunciar em loop para leitores de tela.
 */
function MancheteRotativa() {
  const [indice, setIndice] = useState(0);
  const [anterior, setAnterior] = useState<number | null>(null);

  useEffect(() => {
    const reduzido =
      typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduzido) return;
    const id = window.setInterval(() => {
      setIndice((atual) => {
        setAnterior(atual);
        return (atual + 1) % FRASES_HUB.length;
      });
    }, INTERVALO_ROTADOR_MS);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div className="entrada-revela entrada-atraso-2 grid">
      {FRASES_HUB.map((frase, i) => {
        const estado = i === indice ? "ativo" : i === anterior ? "saindo" : "aguardando";
        return (
          <p
            key={frase}
            data-rotador={estado}
            aria-hidden={i !== 0 ? "true" : undefined}
            className="rotador-frase col-start-1 row-start-1 m-0 font-display text-4xl leading-tight font-extrabold tracking-tight lg:text-5xl"
          >
            {frase}
          </p>
        );
      })}
    </div>
  );
}

/**
 * Tela de entrada (sem sessão): layout editorial dividido. À esquerda, o bloco institucional com a marca Base30 e o
 * `<MalhaCanvas />` interativo (sem grade CSS duplicada atrás); à direita, o cartão de acesso nítido.
 */
function TelaEntrada({ acoes, children }: { acoes?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-screen bg-fundo text-texto lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <a
        href="#conteudo"
        className="sr-only rounded-campo bg-superficie px-3 py-2 text-texto focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50"
      >
        Pular para o conteúdo
      </a>
      <section
        aria-label="Sobre o Base30"
        className="relative flex flex-col gap-10 overflow-hidden border-b-4 border-b-acento bg-menu px-6 py-8 text-sobre-menu lg:min-h-screen lg:justify-between lg:border-r-4 lg:border-b-0 lg:border-r-acento lg:px-14 lg:py-12"
      >
        <MalhaCanvas />
        <div className="entrada-revela relative z-10">
          <MarcaBase30 sobreMarca />
        </div>
        <div className="relative z-10 max-w-xl">
          <p className="entrada-revela entrada-atraso-1 etiqueta m-0 mb-3 text-sobre-menu-fraco">Plataforma do gabinete</p>
          <MancheteRotativa />
          <ol className="m-0 mt-8 hidden list-none gap-0 border-t border-sobre-menu-fraco/30 p-0 sm:grid">
            {MODULOS_ENTRADA.map((m, i) => (
              <li
                key={m.base}
                className={cn(
                  "entrada-horizontal flex items-baseline gap-4 border-b border-sobre-menu-fraco/30 py-2.5",
                  ATRASO_MODULO[i],
                )}
              >
                <span className="w-6 font-mono text-xs text-acento tabular-nums">{String(i + 1).padStart(2, "0")}</span>
                <span className="w-24 font-display text-sm font-extrabold">
                  <NomeModulo base={m.base} />
                </span>
                <span className="text-sm text-sobre-menu-fraco">
                  {m.texto}
                  {i > 0 && <span className="etiqueta ml-2 text-[0.625rem] text-sobre-menu-fraco"> em breve</span>}
                </span>
              </li>
            ))}
          </ol>
        </div>
        <p className="entrada-revela entrada-atraso-4 relative z-10 etiqueta m-0 text-sobre-menu-fraco">
          Gabinete Gabriel Costenaro | ALERJ
        </p>
      </section>
      <main id="conteudo" tabIndex={-1} className="relative flex items-center justify-center px-4 py-10 outline-none lg:px-12">
        {acoes !== undefined && <div className="absolute top-4 right-4">{acoes}</div>}
        <div className="entrada-revela entrada-atraso-2 w-full max-w-md">{children}</div>
      </main>
    </div>
  );
}

/**
 * Conteúdo da página por estado da sessão. A casca (cabeçalho, tema e o menu da conta, onde fica o único "Sair") é o
 * Shell, montado em main.tsx.
 */
export function Tela({ estado, aviso = null, acoesEntrada, aoTentarNovamente }: Props) {
  switch (estado.tipo) {
    case "carregando":
      return (
        <TelaEntrada acoes={acoesEntrada}>
          <Carregando className="rounded-painel border border-borda-cartao bg-superficie p-6">
            <Esqueleto className="mb-3 h-3 w-16" />
            <Esqueleto className="mb-5 h-6 w-3/4" />
            <Esqueleto className="mb-6 h-4 w-1/2" />
            <Esqueleto className="h-10 w-full" />
          </Carregando>
        </TelaEntrada>
      );
    case "autenticado":
      // A conta (nome, @handle, áreas e papéis) mora no Perfil, aberto pelo menu da conta. Quem chega aqui já está na casca.
      return null;
    case "sem_sessao":
      return (
        <TelaEntrada acoes={acoesEntrada}>
          <Card className="filete-topo border-t-marca-azul" sobretitulo="Acesso" titulo="Entrar no gabinete">
            <p className="mt-0 mb-4 text-texto-fraco">Não há sessão ativa.</p>
            {aviso !== null && (
              <p className="mt-0 mb-4 rounded-campo border border-perigo bg-perigo-suave px-3 py-2 text-perigo" role="alert">
                {TEXTO_AVISO[aviso]}
              </p>
            )}
            {/* Navegação normal na mesma origem: o BFF redireciona ao IdP (OIDC, code + PKCE). Não há outro jeito de
                entrar: nem formulário de senha aqui, nem atalho de dev. */}
            <ButtonLink variante="primaria" href="/auth/login" className="group w-full shadow-cartao hover:shadow-cartao-alta">
              <LogIn
                aria-hidden="true"
                focusable="false"
                size={16}
                className="transicao [@media(hover:hover)]:group-hover:translate-x-0.5"
              />
              {aviso !== null ? "Tentar novamente" : "Entrar com a conta do gabinete"}
            </ButtonLink>
            <SelosDeSeguranca />
          </Card>
        </TelaEntrada>
      );
    case "erro":
      return (
        <TelaEntrada acoes={acoesEntrada}>
          <Card className="filete-topo border-t-perigo" titulo="Gabinete" role="alert">
            <p className="mt-0 mb-4">
              Não conseguimos falar com o servidor agora. Verifique a sua conexão e tente de novo; se o problema continuar, avise quem
              administra o sistema.
            </p>
            <Button variante="primaria" className="w-full" onClick={() => (aoTentarNovamente ? aoTentarNovamente() : window.location.reload())}>
              <RotateCw aria-hidden="true" focusable="false" size={16} />
              Tentar novamente
            </Button>
            <SelosDeSeguranca />
          </Card>
        </TelaEntrada>
      );
  }
}
