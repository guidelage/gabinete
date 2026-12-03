// Tema e paleta antes do primeiro desenho (sem piscar no reload). Arquivo estático da mesma origem, carregado sem defer
// no <head>: a CSP do BFF não aceita script inline. Mesma regra de src/tema.ts (os testes conferem as duas).
// Lê só as chaves "gabinete.tema" ("claro", "escuro" ou "sistema") e "gabinete.paleta" (uma das 4 paletas); qualquer
// outro valor é ignorado. Nada mais vai ao armazenamento.
(function () {
  var escolha = "sistema";
  var paleta = "marinho";
  try {
    var salvo = window.localStorage.getItem("gabinete.tema");
    if (salvo === "claro" || salvo === "escuro" || salvo === "sistema") escolha = salvo;
  } catch (e) {
    // Armazenamento bloqueado (modo privado, política do navegador): segue o sistema.
  }
  try {
    var salva = window.localStorage.getItem("gabinete.paleta");
    if (salva === "marinho" || salva === "floresta" || salva === "grafite" || salva === "terracota") paleta = salva;
  } catch (e) {
    // Idem: paleta padrão.
  }
  var escuro =
    escolha === "escuro" ||
    (escolha === "sistema" && !!window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-tema", escuro ? "escuro" : "claro");
  document.documentElement.setAttribute("data-tema-escolha", escolha);
  document.documentElement.setAttribute("data-paleta", paleta);
})();
