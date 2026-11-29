import type { Aviso, Estado } from "./api";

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
  return (
    <section className="bloco" aria-labelledby={`t-${titulo}`}>
      <h2 id={`t-${titulo}`}>{titulo}</h2>
      {itens.length === 0 ? (
        <p className="vazio">Nenhum</p>
      ) : (
        <ul>
          {itens.map((i) => (
            <li key={i}>{nomes[i] ?? i}</li>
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

export function Tela({ estado, aviso = null, aoSair, saindo = false }: Props) {
  switch (estado.tipo) {
    case "carregando":
      return (
        <main className="pagina" aria-busy="true">
          <p>Carregando…</p>
        </main>
      );
    case "autenticado": {
      const { usuario } = estado;
      return (
        <main className="pagina">
          <h1>Quem sou eu</h1>
          <p className="nome">{usuario.nome}</p>
          <Lista titulo="Áreas" itens={usuario.areas} nomes={NOME_AREA} />
          <Lista titulo="Papéis" itens={usuario.papeis} nomes={NOME_PAPEL} />
          <p className="nota">Áreas e papéis vêm do banco, calculados para a sua sessão.</p>
          <button type="button" className="sair" onClick={aoSair} disabled={saindo || aoSair === undefined}>
            {saindo ? "Saindo…" : "Sair"}
          </button>
        </main>
      );
    }
    case "sem_sessao":
      return (
        <main className="pagina">
          <h1>Gabinete</h1>
          <p>Não há sessão ativa.</p>
          {aviso !== null && (
            <p className="aviso" role="alert">
              {TEXTO_AVISO[aviso]}
            </p>
          )}
          {/* Navegação normal na mesma origem: o BFF redireciona ao IdP (OIDC, code + PKCE). Não há outro jeito de
              entrar: nem formulário de senha aqui, nem atalho de dev. */}
          <a className="entrar" href="/auth/login">
            Entrar com a conta do gabinete
          </a>
        </main>
      );
    case "erro":
      return (
        <main className="pagina" role="alert">
          <h1>Gabinete</h1>
          <p>Não foi possível falar com o servidor. Tente de novo em instantes.</p>
        </main>
      );
  }
}
