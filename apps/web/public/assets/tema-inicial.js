// Tema e paleta antes do primeiro desenho (sem piscar no reload). Arquivo estático da mesma origem, carregado sem defer
// no <head>: a CSP do BFF não aceita script inline. Mesma regra de src/tema.ts (os testes conferem as duas).
// Lê só as chaves "gabinete.tema" ("claro", "escuro" ou "sistema") e "gabinete.paleta" (uma das 4 paletas); qualquer
// outro valor é ignorado. Nada mais vai ao armazenamento (e, só em localhost, o cookie base30_tema do Dex de dev).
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
    if (salva === "marinho" || salva === "floresta" || salva === "grafite" || salva === "novo") paleta = salva;
  } catch (e) {
    // Idem: paleta padrão.
  }
  var escuro =
    escolha === "escuro" ||
    (escolha === "sistema" && !!window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-tema", escuro ? "escuro" : "claro");
  document.documentElement.setAttribute("data-tema-escolha", escolha);
  document.documentElement.setAttribute("data-paleta", paleta);
  // SÓ EM DESENVOLVIMENTO LOCAL (localhost ou 127.0.0.1): o Dex de dev acompanha a paleta e o modo por este cookie, sem dado
  // pessoal. Mesma regra de src/tema.ts (gravarCookieDev). Em staging e produção, nada é escrito.
  try {
    var host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      document.cookie = "base30_tema=" + paleta + ":" + escolha + "; Path=/; SameSite=Lax";
    }
  } catch (e) {
    // cookies bloqueados: o Dex fica no tema do sistema
  }
})();
