import type { Estado } from "./api";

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

export function Tela({ estado }: { estado: Estado }) {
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
        </main>
      );
    }
    case "sem_sessao":
      return (
        <main className="pagina">
          <h1>Gabinete</h1>
          <p>Não há sessão ativa.</p>
          {/* O botão é ligado ao login OIDC do BFF quando o IdP for decidido (ADR 0002). Não há outro jeito de entrar. */}
          <button type="button" className="entrar" disabled aria-describedby="aviso-login">
            Entrar com a conta do gabinete
          </button>
          <p id="aviso-login" className="nota">
            O login entra com o provedor de identidade definido no ADR 0002.
          </p>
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
