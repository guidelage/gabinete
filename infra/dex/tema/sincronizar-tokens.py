"""Sincroniza os tokens de cor do tema do Dex de dev com os do painel (apps/web/src/estilo.css).

Fonte de verdade: o estilo.css do Base30. Para cada bloco `:root...` do base30/styles.css que tenha o mesmo seletor no
estilo.css, cada token com o MESMO nome recebe o valor do painel. Nada é criado nem removido: só valores mudam, e
comentários e regras de layout do Dex ficam intactos. Só biblioteca padrão (sem rede).

Uso:
  python infra/dex/tema/sincronizar-tokens.py            # reescreve base30/styles.css
  python infra/dex/tema/sincronizar-tokens.py --verificar  # só confere (código 1 se houver diferença)
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[3]
PAINEL = RAIZ / "apps/web/src/estilo.css"
DEX = Path(__file__).resolve().parent / "base30/styles.css"

BLOCO = re.compile(r"((?:^|\n)[ \t]*)(:root[^{]*)\{([^}]*)\}")
TOKEN = re.compile(r"(--[\w-]+)(\s*:\s*)([^;]+);")


def seletor(bruto: str) -> str:
    return " ".join(bruto.split())


def tokens_do_painel() -> dict[str, dict[str, str]]:
    texto = re.sub(
        r"/\*.*?\*/", "", PAINEL.read_text(encoding="utf-8"), flags=re.DOTALL
    )
    return {
        seletor(m.group(2)): {k: v.strip() for k, _, v in TOKEN.findall(m.group(3))}
        for m in BLOCO.finditer(texto)
    }


def sincronizar(texto: str, painel: dict[str, dict[str, str]]) -> str:
    def trocar_bloco(m: re.Match[str]) -> str:
        valores = painel.get(seletor(m.group(2)))
        if valores is None:
            return m.group(0)

        def trocar_token(t: re.Match[str]) -> str:
            novo = valores.get(t.group(1))
            return t.group(0) if novo is None else f"{t.group(1)}{t.group(2)}{novo};"

        return f"{m.group(1)}{m.group(2)}{{{TOKEN.sub(trocar_token, m.group(3))}}}"

    return BLOCO.sub(trocar_bloco, texto)


def main() -> int:
    atual = DEX.read_text(encoding="utf-8")
    novo = sincronizar(atual, tokens_do_painel())
    if "--verificar" in sys.argv:
        if novo != atual:
            print(
                "styles.css do Dex fora de sincronia com estilo.css: rode sincronizar-tokens.py"
            )
            return 1
        print("tokens do Dex em sincronia com o painel")
        return 0
    DEX.write_text(novo, encoding="utf-8", newline="\n")
    print("styles.css do Dex atualizado" if novo != atual else "nada a mudar")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
