// Fixture: o caso ruim. Guardar qualquer coisa fora do módulo do tema tem que ser acusado.
export function guardar(token: string): void {
  window.localStorage.setItem("token", token);
}
