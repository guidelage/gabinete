import "./estilo.css";

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { buscarUsuario, type Estado } from "./api";
import { Tela } from "./Tela";

function App() {
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  useEffect(() => {
    let vivo = true;
    void buscarUsuario().then((e) => {
      if (vivo) setEstado(e);
    });
    return () => {
      vivo = false;
    };
  }, []);
  return <Tela estado={estado} />;
}

const raiz = document.getElementById("raiz");
if (raiz) {
  createRoot(raiz).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
