import "./estilo.css";

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { avisoDoLogin, buscarUsuario, sair, type Estado } from "./api";
import { Shell } from "./components/ui/shell";
import { Tela } from "./Tela";
import { useTema } from "./useTema";

// O aviso do callback (?login=...) é lido uma vez e tirado da barra de endereço.
const aviso = avisoDoLogin(window.location.search);
if (window.location.search) window.history.replaceState(null, "", "/");

function App() {
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [saindo, setSaindo] = useState(false);
  const { efetivo, alternarTema } = useTema();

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

  return (
    <Shell temaEfetivo={efetivo} aoAlternarTema={alternarTema}>
      <Tela estado={estado} aviso={aviso} aoSair={() => void aoSair()} saindo={saindo} />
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
