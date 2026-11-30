// Fixture: o caso autorizado. O módulo do tema pode ler e gravar a preferência (e só ela).
export function lerTema(): string | null {
  return window.localStorage.getItem("gabinete.tema");
}
