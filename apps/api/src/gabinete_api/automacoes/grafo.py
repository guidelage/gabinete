# ruff: noqa: E501
"""Fluxograma de Automações (PR #64): o grafo, a validação e o percurso. SEM código arbitrário.

Um fluxo é um grafo `{nos: [...], arestas: [{de, para}]}` com três tipos de nó, todos TIPADOS:

- `gatilho`: um por fluxo (o tipo vem de `gatilho_tipo`); quando o evento acontece, o percurso começa aqui;
- `condicao`: `{campo, op, valor}` com campo e operador de LISTAS FECHADAS por gatilho (nada de expressão livre, nada de
  `eval`): se não passa, aquele ramo para;
- `acao`: `notificar`, `criar_card`, `aplicar_etiqueta` ou `atribuir_responsavel`, cada uma com campos fixos.

O percurso (`percorrer`) é uma busca em largura com teto de passos e conjunto de visitados; o grafo ainda é recusado se
tiver ciclo. Quem EXECUTA a ação é uma função fechada do banco (`motor.py`); aqui só se decide o que seria feito, e a
simulação usa exatamente o mesmo percurso, sem efeito colateral algum.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Callable
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

Gatilho = Literal[
    "nova_conversa_disk30", "novo_protocolo_urgente", "card_parado_flow30", "pauta_radar_alta", "escala_vencendo"
]
GATILHOS: tuple[Gatilho, ...] = (
    "nova_conversa_disk30",
    "novo_protocolo_urgente",
    "card_parado_flow30",
    "pauta_radar_alta",
    "escala_vencendo",
)
AREAS = (
    "chefia",
    "legislativo",
    "fiscalizacao",
    "comunicacao",
    "administrativo",
    "atendimento",
    "mobilizacao",
    "articulacao",
)
PRIORIDADES = ("baixa", "media", "alta", "urgente")
MAX_PASSOS = 60

# Campos que cada gatilho oferece às condições: (tipo, valores permitidos ou None para livre/numérico).
CAMPOS: dict[str, dict[str, tuple[str, tuple[str, ...] | None]]] = {
    "nova_conversa_disk30": {"canal": ("enum", ("whatsapp_oficial", "gateway_qr", "simulador"))},
    "novo_protocolo_urgente": {
        "area": ("enum", AREAS),
        "prioridade": ("enum", PRIORIDADES),
        "tema": ("texto", None),
    },
    "card_parado_flow30": {
        "area": ("enum", AREAS),
        "prioridade": ("enum", PRIORIDADES),
        "dias_parado": ("numero", None),
    },
    "pauta_radar_alta": {"categoria": ("texto", None), "score": ("numero", None)},
    "escala_vencendo": {"tipo": ("texto", None), "dias_restantes": ("numero", None)},
}
OPERADORES = {
    "enum": ("igual", "diferente"),
    "texto": ("igual", "diferente", "contem"),
    "numero": ("igual", "maior_igual", "menor_igual"),
}
ROTULO_GATILHO = {
    "nova_conversa_disk30": "Nova conversa no Disk30",
    "novo_protocolo_urgente": "Novo protocolo urgente",
    "card_parado_flow30": "Card parado no Flow30",
    "pauta_radar_alta": "Pauta quente no Radar",
    "escala_vencendo": "Escala vencendo",
}
EVENTO_EXEMPLO: dict[str, dict[str, Any]] = {
    "nova_conversa_disk30": {"canal": "gateway_qr"},
    "novo_protocolo_urgente": {"area": "fiscalizacao", "prioridade": "urgente", "tema": "Saúde"},
    "card_parado_flow30": {"area": "legislativo", "prioridade": "alta", "dias_parado": 9},
    "pauta_radar_alta": {"categoria": "politica", "score": 85},
    "escala_vencendo": {"tipo": "plantao", "dias_restantes": 2},
}


class _Estrito(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Aresta(_Estrito):
    de: str
    para: str


class No(_Estrito):
    id: str = Field(pattern=r"^[a-z0-9_-]{1,24}$")
    tipo: Literal["gatilho", "condicao", "acao"]
    x: float = Field(ge=-20000, le=20000)
    y: float = Field(ge=-20000, le=20000)
    config: dict[str, Any] = Field(default_factory=dict)


class Grafo(_Estrito):
    nos: list[No] = Field(min_length=1, max_length=30)
    arestas: list[Aresta] = Field(default_factory=list, max_length=60)


class ConfigCondicao(_Estrito):
    campo: str
    op: Literal["igual", "diferente", "contem", "maior_igual", "menor_igual"]
    valor: str | int | float

    @field_validator("valor")
    @classmethod
    def _valor(cls, v: str | int | float) -> str | int | float:
        if isinstance(v, bool):
            raise ValueError("valor inválido")
        if isinstance(v, str) and not 0 < len(v.strip()) <= 80:
            raise ValueError("valor inválido")
        return v.strip() if isinstance(v, str) else v


class ConfigNotificar(_Estrito):
    acao: Literal["notificar"]
    usuarios: list[UUID] = Field(default_factory=list, max_length=10)
    area: (
        Literal[
            "chefia",
            "legislativo",
            "fiscalizacao",
            "comunicacao",
            "administrativo",
            "atendimento",
            "mobilizacao",
            "articulacao",
        ]
        | None
    ) = None

    @model_validator(mode="after")
    def _alguem(self) -> ConfigNotificar:
        if not self.usuarios and self.area is None:
            raise ValueError("escolha quem avisar (pessoa marcada com @ ou uma área)")
        return self


class ConfigCriarCard(_Estrito):
    acao: Literal["criar_card"]
    area: Literal[
        "chefia",
        "legislativo",
        "fiscalizacao",
        "comunicacao",
        "administrativo",
        "atendimento",
        "mobilizacao",
        "articulacao",
    ]
    titulo: str = Field(min_length=3, max_length=120)
    descricao: str = Field(default="", max_length=500)
    prioridade: Literal["baixa", "media", "alta", "urgente"] = "media"


class ConfigEtiqueta(_Estrito):
    acao: Literal["aplicar_etiqueta"]
    etiqueta_id: UUID


class ConfigResponsavel(_Estrito):
    acao: Literal["atribuir_responsavel"]
    usuario_id: UUID


_ACOES: dict[str, type[_Estrito]] = {
    "notificar": ConfigNotificar,
    "criar_card": ConfigCriarCard,
    "aplicar_etiqueta": ConfigEtiqueta,
    "atribuir_responsavel": ConfigResponsavel,
}


class GrafoInvalido(ValueError):
    """`codigo` fixo (vai para a resposta 422), `no` opcional aponta o nó com problema."""

    def __init__(self, codigo: str, no: str | None = None) -> None:
        super().__init__(codigo)
        self.codigo = codigo
        self.no = no


def validar(bruto: Any, gatilho: str) -> Grafo:
    """Forma, tipos de nó, campos e operadores por gatilho, arestas, ausência de ciclo e nós alcançáveis."""
    try:
        g = Grafo.model_validate(bruto)
    except ValidationError:
        raise GrafoInvalido("grafo_invalido") from None
    if gatilho not in CAMPOS:
        raise GrafoInvalido("gatilho_invalido")
    ids = {n.id for n in g.nos}
    if len(ids) != len(g.nos):
        raise GrafoInvalido("no_repetido")
    if sum(1 for n in g.nos if n.tipo == "gatilho") != 1:
        raise GrafoInvalido("um_gatilho_por_fluxo")
    for n in g.nos:
        if n.tipo == "condicao":
            try:
                c = ConfigCondicao.model_validate(n.config)
            except ValidationError:
                raise GrafoInvalido("condicao_invalida", n.id) from None
            campo = CAMPOS[gatilho].get(c.campo)
            if campo is None or c.op not in OPERADORES[campo[0]]:
                raise GrafoInvalido("condicao_invalida", n.id)
            if campo[0] == "numero" and (isinstance(c.valor, str) and not c.valor.lstrip("-").isdigit()):
                raise GrafoInvalido("condicao_invalida", n.id)
            if campo[0] == "enum" and c.valor not in (campo[1] or ()):
                raise GrafoInvalido("condicao_invalida", n.id)
        elif n.tipo == "acao":
            modelo = _ACOES.get(str(n.config.get("acao")))
            if modelo is None:
                raise GrafoInvalido("acao_invalida", n.id)
            try:
                modelo.model_validate(n.config)
            except ValidationError:
                raise GrafoInvalido("acao_invalida", n.id) from None
        elif n.config not in ({}, {"gatilho": gatilho}):
            raise GrafoInvalido("gatilho_com_config", n.id)
    pares = {(a.de, a.para) for a in g.arestas}
    if len(pares) != len(g.arestas):
        raise GrafoInvalido("aresta_repetida")
    por_id = {n.id: n for n in g.nos}
    for a in g.arestas:
        if a.de not in ids or a.para not in ids or a.de == a.para:
            raise GrafoInvalido("aresta_invalida")
        if por_id[a.para].tipo == "gatilho":
            raise GrafoInvalido("aresta_para_gatilho")
        if por_id[a.de].tipo == "acao" and por_id[a.para].tipo != "acao":
            raise GrafoInvalido("acao_so_leva_a_acao")
    if _tem_ciclo(g):
        raise GrafoInvalido("ciclo")
    return g


def _tem_ciclo(g: Grafo) -> bool:
    filhos: dict[str, list[str]] = {n.id: [] for n in g.nos}
    entrada = dict.fromkeys(filhos, 0)
    for a in g.arestas:
        filhos[a.de].append(a.para)
        entrada[a.para] += 1
    fila = deque(i for i, n in entrada.items() if n == 0)
    vistos = 0
    while fila:
        atual = fila.popleft()
        vistos += 1
        for f in filhos[atual]:
            entrada[f] -= 1
            if entrada[f] == 0:
                fila.append(f)
    return vistos != len(filhos)


def condicao_passa(config: dict[str, Any], gatilho: str, evento: dict[str, Any]) -> bool:
    """Avalia UMA condição tipada contra o evento. Campo ausente no evento = não passa (falha fechado)."""
    c = ConfigCondicao.model_validate(config)
    tipo = CAMPOS[gatilho][c.campo][0]
    atual = evento.get(c.campo)
    if atual is None:
        return False
    if tipo == "numero":
        try:
            a, v = float(atual), float(c.valor)
        except TypeError, ValueError:
            return False
        return a == v if c.op == "igual" else a >= v if c.op == "maior_igual" else a <= v
    a_txt, v_txt = str(atual).lower(), str(c.valor).lower()
    if c.op == "igual":
        return a_txt == v_txt
    if c.op == "diferente":
        return a_txt != v_txt
    return v_txt in a_txt


def rotulo_condicao(config: dict[str, Any]) -> str:
    c = ConfigCondicao.model_validate(config)
    ops = {"igual": "=", "diferente": "≠", "contem": "contém", "maior_igual": "≥", "menor_igual": "≤"}
    return f"{c.campo} {ops[c.op]} {c.valor}"


Executor = Callable[[dict[str, Any], dict[str, Any]], str]


def percorrer(g: Grafo, gatilho: str, evento: dict[str, Any], executar: Executor) -> list[dict[str, Any]]:
    """Percorre o grafo a partir do gatilho. Devolve um passo por nó visitado:
    `{no, tipo, resultado: "iniciou"|"passou"|"bloqueou"|"feito"|"erro", detalhe}`. `executar(config, contexto)` decide o
    que a ação faz (simula ou executa); `contexto` carrega o `tarefa_id` do caminho. Teto de `MAX_PASSOS`."""
    por_id = {n.id: n for n in g.nos}
    filhos: dict[str, list[str]] = {n.id: [] for n in g.nos}
    for a in g.arestas:
        filhos[a.de].append(a.para)
    inicio = next(n for n in g.nos if n.tipo == "gatilho")
    passos: list[dict[str, Any]] = [
        {"no": inicio.id, "tipo": "gatilho", "resultado": "iniciou", "detalhe": ROTULO_GATILHO[gatilho]}
    ]
    base_ctx: dict[str, Any] = {"tarefa_id": evento.get("tarefa_id"), "evento": evento}
    fila: deque[tuple[str, dict[str, Any]]] = deque((f, dict(base_ctx)) for f in filhos[inicio.id])
    visitados: set[str] = set()
    while fila and len(passos) < MAX_PASSOS:
        atual, ctx = fila.popleft()
        if atual in visitados:
            continue
        visitados.add(atual)
        no = por_id[atual]
        if no.tipo == "condicao":
            passou = condicao_passa(no.config, gatilho, evento)
            passos.append(
                {
                    "no": no.id,
                    "tipo": "condicao",
                    "resultado": "passou" if passou else "bloqueou",
                    "detalhe": rotulo_condicao(no.config),
                }
            )
            if passou:
                fila.extend((f, dict(ctx)) for f in filhos[atual])
        else:
            try:
                detalhe = executar(no.config, ctx)
                passos.append({"no": no.id, "tipo": "acao", "resultado": "feito", "detalhe": detalhe})
            except Exception as erro:
                passos.append({"no": no.id, "tipo": "acao", "resultado": "erro", "detalhe": _motivo(erro)})
                continue
            fila.extend((f, dict(ctx)) for f in filhos[atual])
    return passos


def _motivo(erro: Exception) -> str:
    return type(erro).__name__
