import { LogIn } from "lucide-react";
import type { ReactNode } from "react";

import type { Aviso, Estado } from "./api";
import { Avatar } from "./components/ui/avatar";
import { Badge } from "./components/ui/badge";
import { ButtonLink } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { Carregando, Esqueleto } from "./components/ui/esqueleto";
import { MarcaBase30 } from "./components/ui/marca-base30";
import { Separator } from "./components/ui/separator";
import { NomeModulo } from "./components/ui/shell";

export const NOME_AREA: Record<string, string> = {
  chefia: "Chefia",
  legislativo: "Legislativo",
  fiscalizacao: "Fiscalização",
  atendimento: "Atendimento",
  mobilizacao: "Mobilização",
  comunicacao: "Comunicação",
  articulacao: "Articulação e agenda",
  administrativo: "Administrativo",
};

export const NOME_PAPEL: Record<string, string> = {
  deputado: "Deputado",
  chefia: "Chefia",
  auditor: "Auditor",
  admin_identidade: "Admin de identidade",
};

function Lista({ titulo, itens, nomes }: { titulo: string; itens: string[]; nomes: Record<string, string> }) {
  const id = `t-${titulo}`;
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="etiqueta m-0 mb-2 text-texto-fraco">
        {titulo}
      </h3>
      {itens.length === 0 ? (
        <p className="m-0 text-texto-fraco">Nenhum</p>
      ) : (
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          {itens.map((i) => (
            <li key={i}>
              <Badge>{nomes[i] ?? i}</Badge>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const TEXTO_AVISO: Record<Exclude<Aviso, null>, string> = {
  falhou: "Não foi possível entrar. Tente de novo; se continuar, fale com quem administra o acesso.",
  indisponivel: "O provedor de identidade não respondeu. Tente de novo em instantes.",
};

interface Props {
  estado: Estado;
  aviso?: Aviso;
  /** Só na tela de entrada: controles discretos no canto (o alternador de tema). */
  acoesEntrada?: ReactNode;
}

const MODULOS_ENTRADA = [
  { base: "Flow", texto: "Gestão de demandas: quadro, tabela e minha fila." },
  { base: "Atende", texto: "Atendimento ao cidadão." },
  { base: "Fiscal", texto: "Fiscalização." },
  { base: "Radar", texto: "Legislativo." },
  { base: "Eixo", texto: "Iniciativas." },
];

/**
 * Tela de entrada (sem sessão): layout editorial dividido. À esquerda, o bloco institucional azul-marinho com a marca
 * Base30 e uma malha geométrica de linhas finas (só gradiente em CSS, sem imagem nem style=); à direita, o cartão de
 * acesso branco e nítido. Sem a casca do app: não há menu para quem não entrou.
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
        className="malha relative flex flex-col gap-10 overflow-hidden border-b-4 border-b-acento bg-menu px-6 py-8 text-sobre-menu lg:min-h-screen lg:justify-between lg:border-r-4 lg:border-b-0 lg:border-r-acento lg:px-14 lg:py-12"
      >
        <MarcaBase30 sobreMarca />
        <div className="max-w-xl">
          <p className="etiqueta m-0 mb-3 text-sobre-menu-fraco">Plataforma do gabinete</p>
          <p className="m-0 font-display text-4xl leading-tight font-extrabold tracking-tight lg:text-5xl">
            Cada demanda no seu lugar, cada prazo à vista.
          </p>
          <ol className="m-0 mt-8 hidden list-none gap-0 border-t border-sobre-menu-fraco/30 p-0 sm:grid">
            {MODULOS_ENTRADA.map((m, i) => (
              <li key={m.base} className="flex items-baseline gap-4 border-b border-sobre-menu-fraco/30 py-2.5">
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
        <p className="etiqueta m-0 text-sobre-menu-fraco">Gabinete Gabriel Costenaro | ALERJ</p>
      </section>
      <main id="conteudo" tabIndex={-1} className="relative flex items-center justify-center px-4 py-10 outline-none lg:px-12">
        {acoes !== undefined && <div className="absolute top-4 right-4">{acoes}</div>}
        <div className="w-full max-w-md">{children}</div>
      </main>
    </div>
  );
}

/**
 * Conteúdo da página por estado da sessão. A casca (cabeçalho, tema e o menu da conta, onde fica o único "Sair") é o
 * Shell, montado em main.tsx.
 */
export function Tela({ estado, aviso = null, acoesEntrada }: Props) {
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
    case "autenticado": {
      const { usuario } = estado;
      return (
        <Card
          className="max-w-xl"
          sobretitulo="Sessão"
          titulo="Quem sou eu"
        >
          <div className="flex items-center gap-3">
            <Avatar nome={usuario.nome} tamanho="medio" usuarioId={usuario.id} versao={usuario.avatar_versao} decorativo />
            <div className="min-w-0">
              <p className="m-0 text-xl font-semibold">{usuario.nome}</p>
              {usuario.nome_exibicao !== null && (
                <p className="m-0 text-sm text-texto-fraco">Nome institucional: {usuario.nome_institucional}</p>
              )}
            </div>
          </div>
          <Separator decorativo />
          <div className="grid gap-4 sm:grid-cols-2">
            <Lista titulo="Áreas" itens={usuario.areas} nomes={NOME_AREA} />
            <Lista titulo="Papéis" itens={usuario.papeis} nomes={NOME_PAPEL} />
          </div>
          <p className="mt-4 mb-0 text-sm text-texto-fraco">Áreas e papéis vêm do banco, calculados para a sua sessão.</p>
        </Card>
      );
    }
    case "sem_sessao":
      return (
        <TelaEntrada acoes={acoesEntrada}>
        <Card className="filete-topo border-t-marca-azul" sobretitulo="Acesso" titulo="Entrar no gabinete">
          <p className="mt-0 mb-4">Não há sessão ativa.</p>
          {aviso !== null && (
            <p className="mt-0 mb-4 rounded-campo border border-perigo px-3 py-2 text-perigo" role="alert">
              {TEXTO_AVISO[aviso]}
            </p>
          )}
          {/* Navegação normal na mesma origem: o BFF redireciona ao IdP (OIDC, code + PKCE). Não há outro jeito de
              entrar: nem formulário de senha aqui, nem atalho de dev. */}
          <ButtonLink variante="primaria" href="/auth/login">
            <LogIn aria-hidden="true" focusable="false" size={16} />
            Entrar com a conta do gabinete
          </ButtonLink>
        </Card>
        </TelaEntrada>
      );
    case "erro":
      return (
        <TelaEntrada acoes={acoesEntrada}>
          <Card className="filete-topo border-t-perigo" titulo="Gabinete" role="alert">
            <p className="m-0">Não foi possível falar com o servidor. Tente de novo em instantes.</p>
          </Card>
        </TelaEntrada>
      );
  }
}
