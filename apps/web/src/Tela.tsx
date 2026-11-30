import { LogIn, LogOut } from "lucide-react";

import type { Aviso, Estado } from "./api";
import { Badge } from "./components/ui/badge";
import { Button, ButtonLink } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { Separator } from "./components/ui/separator";

const NOME_AREA: Record<string, string> = {
  chefia: "Chefia",
  legislativo: "Legislativo",
  fiscalizacao: "Fiscalização",
  atendimento: "Atendimento",
  mobilizacao: "Mobilização",
  comunicacao: "Comunicação",
  articulacao: "Articulação e agenda",
  administrativo: "Administrativo",
};

const NOME_PAPEL: Record<string, string> = {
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
  aoSair?: () => void;
  saindo?: boolean;
}

/** Conteúdo da página por estado da sessão. A casca (cabeçalho e tema) é o Shell, montado em main.tsx. */
export function Tela({ estado, aviso = null, aoSair, saindo = false }: Props) {
  switch (estado.tipo) {
    case "carregando":
      return (
        <div aria-busy="true" className="max-w-xl">
          <p className="m-0 text-texto-fraco">Carregando…</p>
        </div>
      );
    case "autenticado": {
      const { usuario } = estado;
      return (
        <Card
          className="max-w-xl"
          sobretitulo="Sessão"
          titulo="Quem sou eu"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={aoSair} disabled={saindo || aoSair === undefined}>
              <LogOut aria-hidden="true" focusable="false" size={16} />
              {saindo ? "Saindo…" : "Sair"}
            </Button>
          }
        >
          <p className="m-0 text-xl font-semibold">{usuario.nome}</p>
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
        <Card className="max-w-xl" sobretitulo="Acesso" titulo="Entrar no gabinete">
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
      );
    case "erro":
      return (
        <Card className="max-w-xl" titulo="Gabinete" role="alert">
          <p className="m-0">Não foi possível falar com o servidor. Tente de novo em instantes.</p>
        </Card>
      );
  }
}
