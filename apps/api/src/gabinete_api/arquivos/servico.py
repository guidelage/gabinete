"""A ordem inteira do envio de um anexo (e, no fim, da foto de perfil), ANTES de qualquer transação de banco (ADR 0006).

Nada aqui segura conexão nem lock do Postgres: tudo isto é CPU, rede local e processo filho.
1. tipo pelo conteúdo (magic bytes) e conferência do `Content-Type` declarado;
2. imagem: recodificada no processo filho (sem metadados, miniatura de 96 px); PDF: conferência de estrutura;
3. antivírus sobre o que vai ser guardado (a imagem já recodificada; o PDF como veio);
4. SHA-256 do conteúdo, DEK nova e cifra AES-256-GCM do arquivo e da miniatura, com o AAD amarrado ao anexo e ao card.
O resultado (`EnvioPronto`) só falta ser gravado: a linha no banco, sob RLS, e os dois objetos no storage.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from uuid import UUID, uuid4

from gabinete_api.arquivos.antivirus import Antivirus
from gabinete_api.arquivos.erros import ArquivoRecusado
from gabinete_api.arquivos.imagem import sanear_avatar, sanear_imagem
from gabinete_api.arquivos.nomes import sanear_nome
from gabinete_api.arquivos.pdf import validar_pdf
from gabinete_api.arquivos.tipos import (
    LIMITE_AVATAR_BYTES,
    LIMITE_BYTES,
    TipoArquivo,
    detectar,
    tipo_declarado_confere,
)
from gabinete_api.seguranca import cifra, cifra_arquivo
from gabinete_api.seguranca.chaves import ProvedorDeChaves


@dataclass(frozen=True)
class EnvioPronto:
    anexo_id: UUID
    tarefa_id: UUID
    chave_objeto: UUID
    nome: str
    tipo: TipoArquivo
    tamanho_bytes: int
    largura: int | None
    altura: int | None
    sha256: bytes
    chave_versao: int
    dek_cifrada: bytes
    objeto: bytes  # cifrado
    miniatura: bytes | None  # cifrada; só imagem


def preparar_envio(
    corpo: bytes,
    tipo_declarado: str | None,
    nome_bruto: str | None,
    tarefa_id: UUID,
    chaves: ProvedorDeChaves,
    antivirus: Antivirus,
) -> EnvioPronto:
    if not corpo:
        raise ArquivoRecusado("arquivo_vazio", 422)
    if len(corpo) > LIMITE_BYTES:
        raise ArquivoRecusado("arquivo_grande_demais", 413)
    tipo = detectar(corpo)
    if tipo is None:
        raise ArquivoRecusado("tipo_nao_permitido", 415)
    if not tipo_declarado_confere(tipo_declarado, tipo):
        raise ArquivoRecusado("tipo_diferente_do_declarado", 415)

    largura: int | None = None
    altura: int | None = None
    miniatura_clara: bytes | None = None
    if tipo.eh_imagem:
        imagem = sanear_imagem(corpo, tipo)
        principal, miniatura_clara = imagem.principal, imagem.miniatura
        largura, altura = imagem.largura, imagem.altura
    else:
        validar_pdf(corpo)
        principal = corpo
    if len(principal) > LIMITE_BYTES:
        raise ArquivoRecusado("arquivo_grande_demais", 413)

    antivirus.verificar(principal)

    anexo_id, chave_objeto = uuid4(), uuid4()
    dek = cifra.nova_dek()
    versao, dek_cifrada = cifra.embrulhar(chaves, dek)
    objeto = cifra_arquivo.cifrar(dek, principal, cifra_arquivo.aad(anexo_id, tarefa_id, chave_objeto, "principal"))
    miniatura = (
        cifra_arquivo.cifrar(dek, miniatura_clara, cifra_arquivo.aad(anexo_id, tarefa_id, chave_objeto, "miniatura"))
        if miniatura_clara is not None
        else None
    )
    return EnvioPronto(
        anexo_id=anexo_id,
        tarefa_id=tarefa_id,
        chave_objeto=chave_objeto,
        nome=sanear_nome(nome_bruto, f"anexo.{tipo.extensao}"),
        tipo=tipo,
        tamanho_bytes=len(principal),
        largura=largura,
        altura=altura,
        sha256=hashlib.sha256(principal).digest(),
        chave_versao=versao,
        dek_cifrada=dek_cifrada,
        objeto=objeto,
        miniatura=miniatura,
    )


@dataclass(frozen=True)
class AvatarPronto:
    chave: UUID  # nome do objeto no storage (`avatares/<chave>`); aleatório, não é o id da pessoa
    webp: bytes  # WebP 256 x 256, sem metadados, já passado pelo antivírus. NÃO é cifrado (ADR 0007)
    sha256: bytes


def preparar_avatar(corpo: bytes, tipo_declarado: str | None, antivirus: Antivirus) -> AvatarPronto:
    """A foto de perfil, ANTES de qualquer transação de banco: tipo pelo conteúdo (só PNG, JPEG e WebP; PDF não),
    recorte quadrado de 256 x 256 em WebP no processo filho, antivírus sobre o que vai ser guardado e o SHA-256."""
    if not corpo:
        raise ArquivoRecusado("arquivo_vazio", 422)
    if len(corpo) > LIMITE_AVATAR_BYTES:
        raise ArquivoRecusado("arquivo_grande_demais", 413)
    tipo = detectar(corpo)
    if tipo is None or not tipo.eh_imagem:
        raise ArquivoRecusado("tipo_nao_permitido", 415)
    if not tipo_declarado_confere(tipo_declarado, tipo):
        raise ArquivoRecusado("tipo_diferente_do_declarado", 415)
    webp = sanear_avatar(corpo, tipo)
    antivirus.verificar(webp)
    return AvatarPronto(chave=uuid4(), webp=webp, sha256=hashlib.sha256(webp).digest())
