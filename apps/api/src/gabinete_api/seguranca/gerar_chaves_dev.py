"""Gera as chaves do contato para DESENVOLVIMENTO e acrescenta ao arquivo de ambiente (por padrão, `infra/.env`).

Uso: python -m gabinete_api.seguranca.gerar_chaves_dev [--env infra/.env] [--versao 1]

- Par RSA-3072 (pública e privada em PEM, em base64) e chave do índice de 32 bytes, na versão pedida.
- Nunca imprime chave: só os NOMES das variáveis. O `infra/.env` está no `.gitignore`, e o gitleaks barra PEM privado.
- Recusa sobrescrever uma versão que já existe (rotação = versão nova; a antiga continua para ler o que já foi gravado).
- Em staging e produção, as chaves são do Azure Key Vault (S4), nunca deste script.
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


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0] if __doc__ else None)
    parser.add_argument("--env", type=Path, default=Path("infra/.env"))
    parser.add_argument("--versao", type=int, default=1)
    args = parser.parse_args(argv)
    if not 1 <= args.versao <= 9999:
        print("--versao precisa estar entre 1 e 9999", file=sys.stderr)
        return 2
    existente = args.env.read_text(encoding="utf-8") if args.env.exists() else ""
    novas = linhas_de_chaves(args.versao)
    if any(f"{nome}=" in existente for nome in novas):
        print(f"a versão {args.versao} já existe em {args.env}: rotação é uma versão nova", file=sys.stderr)
        return 2
    atuais = {}
    if "GABINETE_CONTATO_CHAVE_ATUAL=" not in existente:
        atuais["GABINETE_CONTATO_CHAVE_ATUAL"] = str(args.versao)
    if "GABINETE_CONTATO_INDICE_ATUAL=" not in existente:
        atuais["GABINETE_CONTATO_INDICE_ATUAL"] = str(args.versao)
    bloco = "".join(f"{nome}={valor}\n" for nome, valor in {**novas, **atuais}.items())
    separador = "" if not existente or existente.endswith("\n") else "\n"
    with args.env.open("a", encoding="utf-8") as arquivo:
        arquivo.write(separador + "# Chaves do contato (dev, ADR 0005). Nunca no Git.\n" + bloco)
    for nome in {**novas, **atuais}:
        print(f"gravado: {nome}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
