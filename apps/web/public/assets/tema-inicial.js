// Tema antes do primeiro desenho (sem piscar no reload). Arquivo estático da mesma origem, carregado sem defer no
// <head>: a CSP do BFF não aceita script inline. Mesma regra de src/tema.ts (os testes conferem as duas).
// Lê só a chave "gabinete.tema", e só aceita "claro", "escuro" ou "sistema". Nada mais vai ao armazenamento.
(function () {
  var escolha = "sistema";
  try {
    var salvo = window.localStorage.getItem("gabinete.tema");
    if (salvo === "claro" || salvo === "escuro" || salvo === "sistema") escolha = salvo;
  } catch (e) {
    // Armazenamento bloqueado (modo privado, política do navegador): segue o sistema.
  }
  var escuro =
    escolha === "escuro" ||
    (escolha === "sistema" && !!window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-tema", escuro ? "escuro" : "claro");
  document.documentElement.setAttribute("data-tema-escolha", escolha);
})();
