import "./estilo.css";

import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

import { avisoDoLogin, buscarUsuario, sair, type Estado } from "./api";
import { MenuConta } from "./components/ui/menu-conta";
import { Shell, type ItemNavegacao } from "./components/ui/shell";
import { criarCliente } from "./mesa/api";
import { MinhaFila } from "./mesa/MinhaFila";
import { Quadro } from "./mesa/Quadro";
import { useRota, type Rota } from "./rota";
import { NOME_AREA, NOME_PAPEL, Tela } from "./Tela";
import { useTema } from "./useTema";

// O aviso do callback (?login=...) é lido uma vez e tirado da barra de endereço.
const aviso = avisoDoLogin(window.location.search);
if (window.location.search) window.history.replaceState(null, "", "/");

const PAGINAS: { rota: Rota; rotulo: string }[] = [
  { rota: "mesa", rotulo: "Mesa" },
  { rota: "fila", rotulo: "Minha fila" },
];

function App() {
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [saindo, setSaindo] = useState(false);
  const { efetivo, alternarTema } = useTema();
  const rota = useRota();
  const cliente = useMemo(() => criarCliente(), []);

  async function aoSair() {
    setSaindo(true);
    const r = await sair();
    if (r.tipo === "ok" && r.destino !== "/") {
      window.location.assign(r.destino); // logout no IdP também (end_session_endpoint)
      return;
    }
    setSaindo(false);
    // Deu certo: sem sessão. Deu errado: pergunta de novo ao servidor em que pé está a sessão.
    setEstado(r.tipo === "ok" ? { tipo: "sem_sessao" } : await buscarUsuario());
  }

  useEffect(() => {
    let vivo = true;
    void buscarUsuario().then((e) => {
      if (vivo) setEstado(e);
    });
    return () => {
      vivo = false;
    };
  }, []);

  const autenticado = estado.tipo === "autenticado";
  const navegacao: ItemNavegacao[] | undefined = autenticado
    ? PAGINAS.map((p) => ({ rotulo: p.rotulo, href: `#/${p.rota}`, atual: p.rota === rota }))
    : undefined;

  let conteudo = <Tela estado={estado} aviso={aviso} />;
  if (estado.tipo === "autenticado" && rota === "mesa") conteudo = <Quadro cliente={cliente} usuarioId={estado.usuario.id} />;
  if (estado.tipo === "autenticado" && rota === "fila") conteudo = <MinhaFila cliente={cliente} usuarioId={estado.usuario.id} />;

  return (
    <Shell
      temaEfetivo={efetivo}
      aoAlternarTema={alternarTema}
      largura={autenticado && rota === "mesa" ? "larga" : "padrao"}
      {...(navegacao ? { navegacao } : {})}
      {...(estado.tipo === "autenticado"
        ? {
            acoes: (
              <MenuConta
                nome={estado.usuario.nome}
                areas={estado.usuario.areas.map((a) => NOME_AREA[a] ?? a)}
                papeis={estado.usuario.papeis.map((p) => NOME_PAPEL[p] ?? p)}
                aoSair={() => void aoSair()}
                saindo={saindo}
              />
            ),
          }
        : {})}
    >
      {conteudo}
    </Shell>
  );
}

const raiz = document.getElementById("raiz");
if (raiz) {
  createRoot(raiz).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
