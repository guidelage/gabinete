import { Alert } from "./alert";
import { Button } from "./button";

/** Lista que alimenta um filtro e não carregou: sem este aviso ela só apareceria vazia. */
export function FalhaDeCarga({ texto, aoTentar }: { texto: string; aoTentar: () => void }) {
  return (
    <Alert
      variante="perigo"
      className="mb-0"
      acoes={
        <Button variante="secundaria" tamanho="compacto" onClick={aoTentar}>
          Tentar novamente
        </Button>
      }
    >
      {texto}
    </Alert>
  );
}
