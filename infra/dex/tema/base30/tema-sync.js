// Dex DE DEV: acompanha a paleta e o modo do Base30 (PR #43). Arquivo externo, servido pelo próprio Dex em
// /theme/tema-sync.js; os templates não têm <script> nem style= inline.
//
// O Base30 (http://localhost:8000) grava, só em localhost/127.0.0.1, o cookie simples e sem dado pessoal
//   base30_tema=<paleta>:<modo>        ex.: base30_tema=novo:escuro
// (cookie não separa porta: o Dex em localhost:5556 o recebe). Aqui o valor é lido, validado contra a lista fechada
// abaixo (as mesmas 4 paletas e 3 modos de apps/web/src/tema.ts) e aplicado como data-paleta e data-tema no <html>, que é
// o que o styles.css do tema usa, com os mesmos tokens do estilo.css do Base30. Qualquer outro valor é ignorado:
// sem cookie (ou com cookie inválido) vale marinho e o modo do sistema (prefers-color-scheme), como no Base30.
// A troca no Base30 aparece aqui ao voltar para esta aba (focus e visibilitychange) e, onde o navegador tem a Cookie Store
// API, na hora. Nada é gravado, nada sai da página.
(function () {
  "use strict";

  var NOME = "base30_tema";
  var PALETAS = ["marinho", "floresta", "grafite", "novo"];
  var MODOS = ["claro", "escuro", "sistema"];
  var raiz = document.documentElement;

  function lerCookie() {
    var partes = [];
    try {
      partes = document.cookie ? document.cookie.split("; ") : [];
    } catch (e) {
      return null; // cookies bloqueados: padrão
    }
    for (var i = 0; i < partes.length; i += 1) {
      var corte = partes[i].indexOf("=");
      if (corte > 0 && partes[i].slice(0, corte) === NOME) return partes[i].slice(corte + 1);
    }
    return null;
  }

  function interpretar(valor) {
    var paleta = "marinho";
    var modo = "sistema";
    if (typeof valor === "string") {
      var dois = valor.split(":");
      if (dois.length === 2 && PALETAS.indexOf(dois[0]) !== -1 && MODOS.indexOf(dois[1]) !== -1) {
        paleta = dois[0];
        modo = dois[1];
      }
    }
    return { paleta: paleta, modo: modo };
  }

  function aplicar() {
    var t = interpretar(lerCookie());
    var escuro =
      t.modo === "escuro" ||
      (t.modo === "sistema" && !!window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    raiz.setAttribute("data-paleta", t.paleta);
    raiz.setAttribute("data-tema", escuro ? "escuro" : "claro");
    raiz.setAttribute("data-tema-escolha", t.modo);
  }

  aplicar();

  window.addEventListener("focus", aplicar);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) aplicar();
  });
  if (window.matchMedia) {
    var consulta = window.matchMedia("(prefers-color-scheme: dark)");
    if (consulta.addEventListener) consulta.addEventListener("change", aplicar);
  }
  if (window.cookieStore && window.cookieStore.addEventListener) {
    window.cookieStore.addEventListener("change", function () {
      aplicar();
    });
  }

  // Era um <script> inline no password.html do Dex: desliga o botão ao enviar, para o formulário não ir duas vezes.
  document.addEventListener("DOMContentLoaded", function () {
    var form = document.querySelector("form");
    var botao = document.querySelector("#submit-login");
    if (!form || !botao) return;
    form.addEventListener("submit", function () {
      botao.setAttribute("disabled", "disabled");
    });
  });
})();
