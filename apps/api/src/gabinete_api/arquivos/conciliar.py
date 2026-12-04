"""Conciliação MANUAL de órfãos do storage de anexos e de fotos de perfil (ADR 0006, item 12; ADR 0007).

Uso (comando de operador, como o `alembic`; nunca roda sozinho):

    python -m gabinete_api.arquivos.conciliar [--espera 120] [--apagar]

Um órfão é um objeto cifrado em `anexos/` sem linha em `mesa.anexo`, ou uma foto em `avatares/` que nenhuma linha de
`core.perfil` aponta. Ele nasce quando o `COMMIT` do envio falha depois de o objeto já estar no storage (a remoção de
melhor esforço também pode falhar) ou quando o storage falha depois do `COMMIT` que apagou ou trocou a linha (a foto
antiga só sai do storage depois disso). Sob chave opaca, ele não expõe nada além do conteúdo (cifrado no anexo; a foto
é um WebP 256 x 256 sem metadados), mas ocupa espaço.

Como o objeto vai ao storage ANTES do `COMMIT`, "tem objeto e ainda não tem linha" também descreve um envio em
andamento. Por isso o comando lista o storage, ESPERA (padrão 120 s, mais que o prazo de uma transação de envio) e só
depois lê o banco: só é órfão o que já estava no storage antes da espera e continua sem linha depois dela.

- Sem `--apagar`, só relata. Com `--apagar`, remove os órfãos (e só os que têm o formato `anexos/<uuid>[.mini]` ou
  `avatares/<uuid>`; qualquer outra chave é relatada como desconhecida e nunca apagada).
- Relata também o contrário: anexos e fotos do banco sem objeto no storage (restauração parcial, T10 do STRIDE), só com
  os ids.
- Lê o banco com `GABINETE_CONCILIAR_DATABASE_URL`, a conexão do DONO das tabelas (o `app_api` só vê, pela RLS, os cards
  da pessoa logada: sem pessoa, não veria anexo nenhum e tudo pareceria órfão). Recusa os papéis de aplicação.
- O storage vem da mesma configuração da API (`GABINETE_STORAGE_*`). Nenhum nome de arquivo existe aqui: só chaves
  opacas e ids.
"""

from __future__ import annotations

import argparse
import os
import re
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from uuid import UUID

import psycopg

from gabinete_api.arquivos.storage import ProvedorDeStorage, StorageIndisponivel, chave_do_anexo, chave_do_avatar

PREFIXO = "anexos/"
PREFIXO_AVATAR = "avatares/"
ESPERA_MINIMA_S = 60
ESPERA_PADRAO_S = 120
PAPEIS_DA_APLICACAO = frozenset({"app_api", "app_worker", "app_notificador", "app_intake", "app_auditor"})
_UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
_CHAVE_VALIDA = re.compile(rf"^(anexos/{_UUID}(\.mini)?|avatares/{_UUID})$")

LinhaDoBanco = tuple[UUID, UUID, bool]  # (id do anexo, chave do objeto, tem miniatura)
LinhaDeAvatar = tuple[UUID, UUID]  # (id da pessoa, chave do objeto)


@dataclass(frozen=True)
class Resultado:
    listados: int
    no_banco: int
    orfaos: tuple[str, ...]
    desconhecidos: tuple[str, ...]
    apagados: int
    anexos_sem_objeto: tuple[UUID, ...]
    avatares_no_banco: int = 0
    avatares_sem_objeto: tuple[UUID, ...] = ()  # ids das pessoas cuja foto não está no storage


def _listar(storage: ProvedorDeStorage) -> set[str]:
    return set(storage.listar(PREFIXO)) | set(storage.listar(PREFIXO_AVATAR))


def conciliar(
    storage: ProvedorDeStorage,
    ler_banco: Callable[[], list[LinhaDoBanco]],
    espera_s: float,
    apagar: bool,
    dormir: Callable[[float], None] = time.sleep,
    ler_avatares: Callable[[], list[LinhaDeAvatar]] | None = None,
) -> Resultado:
    antes = _listar(storage)
    dormir(espera_s)
    linhas = ler_banco()
    avatares = ler_avatares() if ler_avatares is not None else []
    esperadas: set[str] = {chave_do_avatar(chave) for _, chave in avatares}
    for _, chave, tem_miniatura in linhas:
        esperadas.add(chave_do_anexo(chave))
        if tem_miniatura:
            esperadas.add(chave_do_anexo(chave, miniatura=True))
    sem_linha = sorted(antes - esperadas)
    orfaos = tuple(k for k in sem_linha if _CHAVE_VALIDA.fullmatch(k))
    desconhecidos = tuple(k for k in sem_linha if not _CHAVE_VALIDA.fullmatch(k))
    apagados = 0
    if apagar:
        for chave_orfa in orfaos:
            storage.remover(chave_orfa)
            apagados += 1
    agora = _listar(storage)
    sem_objeto = tuple(id_ for id_, chave, _ in linhas if chave_do_anexo(chave) not in agora)
    avatares_sem_objeto = tuple(pessoa for pessoa, chave in avatares if chave_do_avatar(chave) not in agora)
    return Resultado(
        len(antes), len(linhas), orfaos, desconhecidos, apagados, sem_objeto, len(avatares), avatares_sem_objeto
    )


def _ler_do_banco(url: str) -> list[LinhaDoBanco]:
    with psycopg.connect(url, connect_timeout=5) as conn:
        papel = conn.execute("SELECT current_user").fetchone()
        if papel is None or papel[0] in PAPEIS_DA_APLICACAO:
            raise PermissionError("papel de aplicação")
        linhas = conn.execute("SELECT id, chave_objeto, tem_miniatura FROM mesa.anexo").fetchall()
    return [(UUID(str(i)), UUID(str(c)), bool(m)) for i, c, m in linhas]


def _ler_avatares_do_banco(url: str) -> list[LinhaDeAvatar]:
    with psycopg.connect(url, connect_timeout=5) as conn:
        papel = conn.execute("SELECT current_user").fetchone()
        if papel is None or papel[0] in PAPEIS_DA_APLICACAO:
            raise PermissionError("papel de aplicação")
        linhas = conn.execute(
            "SELECT usuario_id, avatar_chave FROM core.perfil WHERE avatar_chave IS NOT NULL"
        ).fetchall()
    return [(UUID(str(u)), UUID(str(c))) for u, c in linhas]


def _storage_da_configuracao() -> ProvedorDeStorage:
    from gabinete_api.arquivos.storage_azure import ProvedorAzureBlob
    from gabinete_api.config import get_settings

    cfg = get_settings()
    if cfg.storage_url is None or cfg.storage_chave is None:
        raise ValueError("GABINETE_STORAGE_URL e GABINETE_STORAGE_CHAVE não estão definidas")
    return ProvedorAzureBlob(
        cfg.storage_url,
        cfg.storage_conta,
        cfg.storage_chave.get_secret_value(),
        container=cfg.storage_container,
        timeout_s=cfg.storage_timeout_s,
    )


def main(
    argv: list[str],
    storage: ProvedorDeStorage | None = None,
    dormir: Callable[[float], None] = time.sleep,
) -> int:
    parser = argparse.ArgumentParser(
        description="Relata (e, com --apagar, remove) os objetos de anexo e de foto de perfil sem linha no banco."
    )
    parser.add_argument(
        "--espera",
        type=int,
        default=ESPERA_PADRAO_S,
        help=f"segundos entre listar e ler o banco (mínimo {ESPERA_MINIMA_S})",
    )
    parser.add_argument("--apagar", action="store_true", help="remove os órfãos; sem isto, só relata")
    args = parser.parse_args(argv)
    if args.espera < ESPERA_MINIMA_S:
        print(
            f"--espera precisa ser de pelo menos {ESPERA_MINIMA_S} s: um envio em andamento não pode virar órfão",
            file=sys.stderr,
        )
        return 2
    url = os.environ.get("GABINETE_CONCILIAR_DATABASE_URL")
    if not url:
        print(
            "defina GABINETE_CONCILIAR_DATABASE_URL (a conexão do dono das tabelas, não a do app_api)", file=sys.stderr
        )
        return 2
    try:
        provedor = storage if storage is not None else _storage_da_configuracao()
        resultado = conciliar(
            provedor,
            lambda: _ler_do_banco(url),
            args.espera,
            args.apagar,
            dormir,
            lambda: _ler_avatares_do_banco(url),
        )
    except PermissionError:
        print(
            "GABINETE_CONCILIAR_DATABASE_URL usa um papel de aplicação: com a RLS ele não veria os anexos. Use o dono.",
            file=sys.stderr,
        )
        return 2
    except StorageIndisponivel, psycopg.Error, ValueError:
        print("não foi possível conciliar: storage ou banco indisponível, ou configuração incompleta", file=sys.stderr)
        return 1
    print(
        f"objetos no storage: {resultado.listados}; anexos no banco: {resultado.no_banco}; "
        f"fotos de perfil no banco: {resultado.avatares_no_banco}"
    )
    print(f"órfãos: {len(resultado.orfaos)}; apagados: {resultado.apagados}")
    for chave in resultado.orfaos:
        print(f"  órfão: {chave}")
    if resultado.desconhecidos:
        print(f"chaves fora do formato (nunca apagadas): {len(resultado.desconhecidos)}")
        for chave in resultado.desconhecidos:
            print(f"  desconhecida: {chave}")
    print(f"anexos do banco sem objeto no storage: {len(resultado.anexos_sem_objeto)}")
    for id_ in resultado.anexos_sem_objeto:
        print(f"  sem objeto: {id_}")
    print(f"fotos de perfil do banco sem objeto no storage: {len(resultado.avatares_sem_objeto)}")
    for id_ in resultado.avatares_sem_objeto:
        print(f"  pessoa sem objeto: {id_}")
    if resultado.orfaos and not args.apagar:
        print("nada foi apagado; rode de novo com --apagar para remover os órfãos")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
