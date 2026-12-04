"""Gera as chaves do contato (e a do Azurite) para DESENVOLVIMENTO e acrescenta ao arquivo de ambiente (`infra/.env`).

Uso: python -m gabinete_api.seguranca.gerar_chaves_dev [--env infra/.env] [--versao 1] [--so-storage]

- Par RSA-3072 (pública e privada em PEM, em base64) e chave do índice de 32 bytes, na versão pedida. O mesmo par
  embrulha a DEK dos anexos (ADR 0006), com a separação por finalidade no AAD.
- `GABINETE_STORAGE_CHAVE`: chave da conta do Azurite (64 bytes aleatórios em base64), só se ainda não existir.
  `--so-storage` grava só essa (para quem já tem as chaves do contato).
- Nunca imprime chave: só os NOMES das variáveis. O `infra/.env` está no `.gitignore`, e o gitleaks barra PEM privado.
- Recusa sobrescrever uma versão que já existe (rotação = versão nova; a antiga continua para ler o que já foi gravado).
- Em staging e produção, as chaves são do Azure Key Vault e o storage usa identidade gerenciada (S4): nunca este script.
"""

from __future__ import annotations

import argparse
import base64
import os
import sys
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from gabinete_api.seguranca.chaves import BITS_MINIMOS, TAMANHO_CHAVE_INDICE


def linhas_de_chaves(versao: int) -> dict[str, str]:
    privada = rsa.generate_private_key(public_exponent=65537, key_size=BITS_MINIMOS)
    pem_privada = privada.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    )
    pem_publica = privada.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    return {
        f"GABINETE_CONTATO_CHAVE_PUBLICA_V{versao}": base64.b64encode(pem_publica).decode(),
        f"GABINETE_CONTATO_CHAVE_PRIVADA_V{versao}": base64.b64encode(pem_privada).decode(),
        f"GABINETE_CONTATO_INDICE_V{versao}": base64.b64encode(os.urandom(TAMANHO_CHAVE_INDICE)).decode(),
    }


TAMANHO_CHAVE_STORAGE = 64
_VAR_STORAGE = "GABINETE_STORAGE_CHAVE"


def linha_do_storage() -> dict[str, str]:
    """A chave da conta do Azurite de dev. Qualquer base64 serve ao emulador; 64 bytes aleatórios como a do Azure."""
    return {_VAR_STORAGE: base64.b64encode(os.urandom(TAMANHO_CHAVE_STORAGE)).decode()}


def _acrescentar(arquivo: Path, existente: str, comentario: str, valores: dict[str, str]) -> None:
    bloco = "".join(f"{nome}={valor}\n" for nome, valor in valores.items())
    separador = "" if not existente or existente.endswith("\n") else "\n"
    with arquivo.open("a", encoding="utf-8") as saida:
        saida.write(f"{separador}# {comentario}\n{bloco}")
    for nome in valores:
        print(f"gravado: {nome}")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0] if __doc__ else None)
    parser.add_argument("--env", type=Path, default=Path("infra/.env"))
    parser.add_argument("--versao", type=int, default=1)
    parser.add_argument("--so-storage", action="store_true", help="grava só a chave do Azurite, se ainda não existir")
    args = parser.parse_args(argv)
    if not 1 <= args.versao <= 9999:
        print("--versao precisa estar entre 1 e 9999", file=sys.stderr)
        return 2
    existente = args.env.read_text(encoding="utf-8") if args.env.exists() else ""
    sem_storage = f"{_VAR_STORAGE}=" not in existente
    if args.so_storage:
        if not sem_storage:
            print(f"{_VAR_STORAGE} já existe em {args.env}: nada a fazer")
            return 0
        _acrescentar(args.env, existente, "Chave do Azurite (dev, ADR 0006). Nunca no Git.", linha_do_storage())
        return 0
    novas = linhas_de_chaves(args.versao)
    if any(f"{nome}=" in existente for nome in novas):
        print(f"a versão {args.versao} já existe em {args.env}: rotação é uma versão nova", file=sys.stderr)
        return 2
    atuais = {}
    if "GABINETE_CONTATO_CHAVE_ATUAL=" not in existente:
        atuais["GABINETE_CONTATO_CHAVE_ATUAL"] = str(args.versao)
    if "GABINETE_CONTATO_INDICE_ATUAL=" not in existente:
        atuais["GABINETE_CONTATO_INDICE_ATUAL"] = str(args.versao)
    storage = linha_do_storage() if sem_storage else {}
    _acrescentar(
        args.env,
        existente,
        "Chaves do contato e do storage (dev, ADRs 0005 e 0006). Nunca no Git.",
        {**novas, **atuais, **storage},
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
