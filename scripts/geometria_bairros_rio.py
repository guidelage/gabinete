"""Gera `apps/web/src/territorio/geometria-bairros-rio.ts` a partir da malha OFICIAL de bairros da Prefeitura do Rio.

Fonte: Data.Rio / IPP, camada "Limite de Bairros" (Cartografia/Limites_administrativos, FeatureServer/4), que já traz a
Barra Olímpica (LC 270/2024). Nada é desenhado à mão: se a fonte não responder ou vier com menos feições do que o piso
esperado, o script PARA com erro e não escreve arquivo algum.

Uso (só biblioteca padrão; roda uma vez, o resultado é versionado e o app não chama nada externo em runtime):

    python -I scripts/geometria_bairros_rio.py                       # baixa da fonte oficial
    python -I scripts/geometria_bairros_rio.py --entrada bairros.geojson   # reprocessa um GeoJSON já baixado

Projeção: equiretangular com correção da latitude média (mesma família da malha do estado). Simplificação:
Douglas-Peucker. As constantes da projeção vão no .ts para os marcadores de locais de votação caírem no lugar certo.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

URL_BASE = "https://pgeo3.rio.rj.gov.br/arcgis/rest/services/Cartografia/Limites_administrativos/FeatureServer/4/query"
CONSULTA = {
    "where": "1=1",
    "outFields": "nome,codbairro,regiao_adm",
    "outSR": "4326",
    "f": "geojson",
    "geometryPrecision": "6",
}
PISO_DE_FEICOES = 160  # a camada tem 167; abaixo disso algo veio truncado e é melhor parar
LARGURA = 1000.0  # largura do viewBox (a altura sai da proporção)
TOLERANCIA = 0.35  # Douglas-Peucker, em unidades do viewBox
DESTINO = Path(__file__).resolve().parent.parent / "apps/web/src/territorio/geometria-bairros-rio.ts"

Ponto = tuple[float, float]


def baixar() -> dict[str, Any]:
    url = f"{URL_BASE}?{urllib.parse.urlencode(CONSULTA)}"
    if not url.startswith("https://"):
        raise SystemExit("fonte precisa ser https")
    with urllib.request.urlopen(url, timeout=90) as resposta:  # noqa: S310 - https fixo e validado acima
        dados: dict[str, Any] = json.load(resposta)
        return dados


def douglas_peucker(pontos: list[Ponto], tolerancia: float) -> list[Ponto]:
    if len(pontos) < 3:
        return pontos
    manter = [False] * len(pontos)
    manter[0] = manter[-1] = True
    pilha = [(0, len(pontos) - 1)]
    while pilha:
        a, b = pilha.pop()
        (ax, ay), (bx, by) = pontos[a], pontos[b]
        dx, dy = bx - ax, by - ay
        norma = math.hypot(dx, dy)
        maior, indice = 0.0, -1
        for i in range(a + 1, b):
            px, py = pontos[i]
            d = math.hypot(px - ax, py - ay) if norma == 0 else abs(dy * (px - ax) - dx * (py - ay)) / norma
            if d > maior:
                maior, indice = d, i
        if indice != -1 and maior > tolerancia:
            manter[indice] = True
            pilha.append((a, indice))
            pilha.append((indice, b))
    return [p for p, m in zip(pontos, manter, strict=True) if m]


def area_e_centro(anel: list[Ponto]) -> tuple[float, float, float]:
    """Área com sinal e centróide do anel (fórmula do polígono)."""
    a = cx = cy = 0.0
    for (x0, y0), (x1, y1) in zip(anel, anel[1:] + anel[:1], strict=True):
        cruz = x0 * y1 - x1 * y0
        a += cruz
        cx += (x0 + x1) * cruz
        cy += (y0 + y1) * cruz
    if a == 0:
        return 0.0, anel[0][0], anel[0][1]
    return a / 2, cx / (6 * (a / 2)), cy / (6 * (a / 2))


def poligonos(geometria: dict[str, Any]) -> list[list[list[tuple[float, float]]]]:
    coordenadas: Any = geometria["coordinates"]
    if geometria["type"] == "Polygon":
        return [coordenadas]
    if geometria["type"] == "MultiPolygon":
        return list(coordenadas)
    raise SystemExit(f"geometria inesperada: {geometria['type']}")


def numero(v: float) -> str:
    texto = f"{v:.1f}"
    return texto[:-2] if texto.endswith(".0") else texto


def gerar(geojson: dict[str, Any]) -> str:
    feicoes = geojson.get("features", [])
    if len(feicoes) < PISO_DE_FEICOES:
        raise SystemExit(f"fonte devolveu {len(feicoes)} feições (piso {PISO_DE_FEICOES}); nada foi escrito")
    nomes = [f["properties"]["nome"] for f in feicoes]
    if "Barra Olímpica" not in nomes:
        raise SystemExit("Barra Olímpica ausente da fonte; nada foi escrito")

    todos = [(lon, lat) for f in feicoes for pol in poligonos(f["geometry"]) for anel in pol for lon, lat in anel]
    lon0 = min(p[0] for p in todos)
    lat_max = max(p[1] for p in todos)
    lat_min = min(p[1] for p in todos)
    cos_lat = math.cos(math.radians((lat_max + lat_min) / 2))
    escala = LARGURA / ((max(p[0] for p in todos) - lon0) * cos_lat)

    def projetar(lon: float, lat: float) -> Ponto:
        return (lon - lon0) * cos_lat * escala, (lat_max - lat) * escala

    altura = (lat_max - lat_min) * escala
    saidas = []
    for f in sorted(feicoes, key=lambda x: x["properties"]["nome"]):
        partes: list[str] = []
        maior_area, centro = -1.0, (0.0, 0.0)
        for pol in poligonos(f["geometry"]):
            for i, anel_geo in enumerate(pol):
                anel = [projetar(lon, lat) for lon, lat in anel_geo[:-1]]
                anel = douglas_peucker(anel, TOLERANCIA)
                if len(anel) < 3:
                    continue
                partes.append("M" + "L".join(f"{numero(x)} {numero(y)}" for x, y in anel) + "Z")
                if i == 0:
                    area, cx, cy = area_e_centro(anel)
                    if abs(area) > maior_area:
                        maior_area, centro = abs(area), (cx, cy)
        if not partes:
            raise SystemExit(f"bairro sem geometria após simplificar: {f['properties']['nome']}")
        saidas.append(
            {
                "codigo": str(f["properties"]["codbairro"]),
                "nome": f["properties"]["nome"],
                "d": "".join(partes),
                "cx": round(centro[0], 1),
                "cy": round(centro[1], 1),
            }
        )

    linhas = [
        "/**",
        " * Geometria vetorial LOCAL dos bairros do Município do Rio (Barra Olímpica incluída, LC 270/2024).",
        " * GERADO por `scripts/geometria_bairros_rio.py` a partir da malha OFICIAL da Prefeitura",
        f' * (Data.Rio / IPP, camada "Limite de Bairros"): {len(saidas)} feições, projeção equiretangular com correção',
        " * da latitude média e simplificação Douglas-Peucker.",
        " * NÃO EDITE À MÃO: rode o script. Nenhuma chamada externa em runtime.",
        " */",
        "",
        f'export const VIEWBOX_BAIRROS_RIO = "0 0 {numero(LARGURA)} {numero(altura)}";',
        "",
        "/** Projeção usada na malha: leva (longitude, latitude) em graus para o espaço do viewBox. */",
        "export const PROJECAO_BAIRROS_RIO = {",
        f"  lon0: {lon0:.6f},",
        f"  latMax: {lat_max:.6f},",
        f"  cosLat: {cos_lat:.8f},",
        f"  escala: {escala:.4f},",
        f"  largura: {numero(LARGURA)},",
        f"  altura: {numero(altura)},",
        "} as const;",
        "",
        "export interface GeometriaBairro {",
        "  codigo: string;",
        "  nome: string;",
        "  /** Contorno (path SVG, coordenadas do VIEWBOX_BAIRROS_RIO; usar fill-rule evenodd por causa dos furos). */",
        "  d: string;",
        "  cx: number;",
        "  cy: number;",
        "}",
        "",
        "export const GEOMETRIA_BAIRROS_RIO: readonly GeometriaBairro[] = [",
    ]
    for s in saidas:
        linhas.append(f"  {json.dumps(s, ensure_ascii=False)},")
    linhas.append("];")
    return "\n".join(linhas) + "\n"


def principal() -> None:
    analisador = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    analisador.add_argument("--entrada", type=Path, help="GeoJSON já baixado (padrão: baixa da fonte oficial)")
    analisador.add_argument("--saida", type=Path, default=DESTINO)
    args = analisador.parse_args()
    geojson = json.loads(args.entrada.read_text(encoding="utf-8")) if args.entrada else baixar()
    args.saida.write_text(gerar(geojson), encoding="utf-8", newline="\n")
    print(f"escrito {args.saida} ({args.saida.stat().st_size / 1024:.0f} KiB)", file=sys.stderr)


if __name__ == "__main__":
    principal()
