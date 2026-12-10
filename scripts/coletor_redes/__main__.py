"""Coletor diário: `python -m coletor_redes` (a partir de `scripts/`). Veja o README.md desta pasta.

Sem `GABINETE_BASE_URL` e `GABINETE_COLETA_TOKEN`, não envia nada e termina com código 0 (nada a fazer, sem erro falso).
`--dry-run` coleta e imprime o resumo sem enviar; `--saida arquivo.json` grava o payload para conferência.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

from coletor_redes import apify_adapter, enviar_base30, radar_rss_adapter, tiktok_adapter, youtube_adapter
from coletor_redes.comum import ErroColeta, ModuloDesativado, ResultadoModulo

MODULOS = ("youtube", "tiktok", "apify", "radar")
ALVOS_PADRAO: dict[str, Any] = {
    "canais": [{"rede": r, "handle": "costenarorj"} for r in ("instagram", "tiktok", "youtube", "x")],
    "concorrentes": [],
    "transcricoes_prontas": [],
}


def rodar_modulo(nome: str, alvos: dict[str, Any], args: argparse.Namespace) -> ResultadoModulo | None:
    """Roda um módulo. Falha inesperada vira resultado `erro` com só o TIPO do erro (nunca mensagem, URL ou chave)."""
    try:
        if nome == "youtube":
            return youtube_adapter.coletar(
                alvos, chave_api=os.environ.get("YOUTUBE_API_KEY") or None, transcrever=not args.sem_transcricao
            )
        if nome == "tiktok":
            return tiktok_adapter.coletar(alvos, transcrever_local=args.whisper)
        if nome == "apify":
            return apify_adapter.coletar(
                alvos,
                token=os.environ.get("APIFY_TOKEN") or None,
                ator_instagram=os.environ.get("APIFY_ACTOR_INSTAGRAM") or apify_adapter.ACTOR_INSTAGRAM,
                ator_x=os.environ.get("APIFY_ACTOR_X") or apify_adapter.ACTOR_X,
            )
        return radar_rss_adapter.coletar()
    except ModuloDesativado as motivo:
        print(f"[{nome}] pulado: {motivo}")
        return None
    except ErroColeta as erro:
        return ResultadoModulo(nome, "erro", str(erro)[:200])
    except Exception as erro:
        return ResultadoModulo(nome, "erro", f"falha inesperada ({type(erro).__name__})")


def principal(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="coletor_redes", description="Coletor diário de redes e pautas (PR #60).")
    ap.add_argument("--modulos", default=",".join(MODULOS), help="lista separada por vírgula: " + ", ".join(MODULOS))
    ap.add_argument("--origem", choices=("github_actions", "local_cli", "manual"), default=None)
    ap.add_argument("--dry-run", action="store_true", help="coleta e imprime o resumo, sem enviar")
    ap.add_argument("--saida", type=Path, default=None, help="grava o payload JSON neste arquivo")
    ap.add_argument(
        "--whisper", action="store_true", help="TikTok: transcrição local com faster-whisper (só no seu PC)"
    )
    ap.add_argument("--sem-transcricao", action="store_true", help="YouTube: não buscar legendas")
    args = ap.parse_args(argv)
    pedidos = [m.strip() for m in args.modulos.split(",") if m.strip()]
    if not pedidos or any(m not in MODULOS for m in pedidos):
        print(f"módulos válidos: {', '.join(MODULOS)}", file=sys.stderr)
        return 2
    origem = args.origem or ("github_actions" if os.environ.get("GITHUB_ACTIONS") == "true" else "local_cli")

    cfg = enviar_base30.configuracao()
    if cfg is None and not args.dry_run and args.saida is None:
        print("GABINETE_BASE_URL e GABINETE_COLETA_TOKEN não configurados: nada a enviar (encerrando sem erro).")
        return 0
    try:
        alvos = enviar_base30.buscar_alvos(*cfg) if cfg else ALVOS_PADRAO
    except ErroColeta as erro:
        print(f"não consegui ler os alvos no Base30: {erro}", file=sys.stderr)
        return 1

    resultados = [r for r in (rodar_modulo(m, alvos, args) for m in pedidos) if r is not None]
    payload = enviar_base30.montar_payload(resultados, origem)
    for r in resultados:
        print(f"[{r.nome}] {r.status}: {r.resumo} ({r.itens} itens)")
    if args.saida:
        args.saida.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    if cfg is None or args.dry_run:
        print("modo sem envio: nada foi enviado ao Base30.")
        return 1 if resultados and all(r.status == "erro" for r in resultados) else 0
    try:
        respostas = enviar_base30.enviar(payload, *cfg)
    except ErroColeta as erro:
        print(f"envio ao Base30 falhou: {erro}", file=sys.stderr)
        return 1
    print("enviado:", json.dumps(enviar_base30.somar(respostas), ensure_ascii=False))
    return 1 if resultados and all(r.status == "erro" for r in resultados) else 0


if __name__ == "__main__":
    sys.exit(principal())
