import "./estilo.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { avisoDoLogin } from "./api";
import { App } from "./App";

// O aviso do callback (?login=...) é lido uma vez e tirado da barra de endereço.
const aviso = avisoDoLogin(window.location.search);
if (window.location.search) window.history.replaceState(null, "", "/");

const raiz = document.getElementById("raiz");
if (raiz) {
  createRoot(raiz).render(
    <StrictMode>
      <App aviso={aviso} />
    </StrictMode>,
  );
}
