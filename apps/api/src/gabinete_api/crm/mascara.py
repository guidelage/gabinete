"""Mascaramento determinístico do contato (ADR 0005), igual para o Disk30 e para o CRM30."""

from __future__ import annotations


def mascarar_telefone(telefone: str | None) -> str | None:
    """Mascaramento determinístico para perfil estagiário (ADR 0005): exibe DDI/DDD e últimos 4 dígitos."""
    if telefone is None:
        return None
    digitos = "".join(c for c in telefone if c.isdigit())
    if len(digitos) < 8:
        return "****"
    ddd = digitos[2:4] if digitos.startswith("55") and len(digitos) >= 12 else digitos[:2]
    ultimos = digitos[-4:]
    return f"+55 {ddd} *****-{ultimos}"


def mascarar_email(email: str | None) -> str | None:
    """Mascaramento determinístico para perfil estagiário (ADR 0005): até 2 chars iniciais + ***@domínio."""
    if email is None:
        return None
    if "@" not in email:
        return "***"
    local, dominio = email.split("@", 1)
    visivel = local[:2] if len(local) >= 2 else local[:1]
    return f"{visivel}***@{dominio}"
