# ruff: noqa: E501
"""Catálogo de cargos (N1 a N4 e perfis especiais) e a matriz de capacidades por módulo.

NADA aqui concede acesso: é o retrato, para a tela `Cargos`, do que o BANCO já decide (papel global, papel na área, RLS e
funções `SECURITY DEFINER`). A autorização continua em `app.*`, `atendimento.*`, `crm.*` e nas políticas. Cada linha
abaixo cita a regra de onde sai; `db/tests/test_crm_organograma.py::test_regras_que_sustentam_a_matriz_de_cargos`
confere os pilares contra o banco (quem conclui, quem escreve, quem aprova), e mudar uma regra no banco sem mudar este
arquivo é um achado de revisão.

Níveis de acesso (`acesso`): `so_ve` (lê), `cria_edita` (cria e altera o que é seu), `gere_aprova` (conclui, aprova,
exporta contato inteiro ou administra) e `nenhum`. A `nota` registra a exceção que a faixa não mostra.

Regras de origem (migrations):
- Flow30: `mesa.tarefa` (0001): lê chefia/deputado tudo e os demais só as áreas deles; escreve chefia, membro da área e o
  deputado só na área `chefia` (`app.pode_escrever_area`); conclui chefia e coordenador/assessor da área
  (`app.pode_concluir_area`, estagiário não conclui); confidencialidade e etiquetas da área: coordenação (`app.coordena_area`, 0007/0015).
- Disk30: lê chefia, deputado e membro das áreas `atendimento` (rótulo "Mobilização") e `articulacao` ("Articulação Política");
  escreve chefia e membro de qualquer das duas (`app.escreve_disk30`, 0039; antes só `atendimento`, 0028); aprovar resposta:
  chefia, deputado e coordenador de `atendimento` (`atendimento.pode_aprovar_resposta`, 0029, inalterado); telefone e e-mail
  inteiros para quem conclui (estagiário mascarado, ADR 0005).
- CRM30: as mesmas regras, estendidas à área `articulacao` (rótulo "Articulação Política"), pela 0038 (`crm._area_com_acesso`,
  ADR 0016); comunicação, administrativo e as demais áreas continuam sem acesso.
- Equipe: diretório, organograma e mensagens para toda pessoa ativa (0033); gestão da equipe só chefia e deputado (0034).
- Redes: `social.pode_ler` toda pessoa ativa; `social.pode_escrever` chefia, deputado e membro de `comunicacao` (0033).
- Auditoria e identidade: o perfil `auditor` lê a trilha pelo papel de banco dedicado e não tem acesso operacional;
  `admin_identidade` é quem vincula identidades e usuários (RLS de `core.usuario`, 0001).
"""

from __future__ import annotations

from typing import Any, Literal, TypedDict

Acesso = Literal["so_ve", "cria_edita", "gere_aprova", "nenhum"]


class Capacidade(TypedDict):
    modulo: str
    rotulo: str
    acesso: Acesso
    nota: str | None


MODULOS: tuple[tuple[str, str], ...] = (
    ("flow30", "Flow30 · cards"),
    ("disk30", "Disk30 · protocolos"),
    ("crm30", "CRM30 · cidadãos"),
    ("equipe", "Equipe e mensagens"),
    ("redes", "Redes"),
    ("relatorios", "Relatórios"),
    ("auditoria", "Auditoria"),
    ("identidade", "Identidade e acessos"),
)
_ROTULO = dict(MODULOS)

_ATEND = "Nas áreas Mobilização e Articulação Política; nas outras áreas, sem acesso."
_CRM = "Nas áreas Mobilização e Articulação Política; nas outras áreas, sem acesso."


def _cap(modulo: str, acesso: Acesso, nota: str | None = None) -> Capacidade:
    return {"modulo": modulo, "rotulo": _ROTULO[modulo], "acesso": acesso, "nota": nota}


NIVEIS: tuple[dict[str, Any], ...] = (
    {
        "nivel": "N1",
        "nome": "Deputado e Chefia",
        "descricao": "Mandato e chefia de gabinete. A chefia gere a equipe e todas as áreas; o deputado enxerga tudo e decide o que é do mandato.",
        "escopo": "Gabinete inteiro. Só o deputado concede papel global (chefia, deputado) e a área Chefia.",
        "capacidades": (
            _cap(
                "flow30",
                "gere_aprova",
                "Chefia cria, move e conclui em todas as áreas. Deputado lê tudo e só escreve na área Chefia.",
            ),
            _cap("disk30", "gere_aprova", "Aprova respostas. O deputado lê e aprova, mas não abre protocolo."),
            _cap("crm30", "gere_aprova", "Chefia cria, edita e exporta com contato inteiro. O deputado só lê."),
            _cap(
                "equipe",
                "gere_aprova",
                "Gestão da equipe: chefia gere áreas e ativação; só o deputado altera chefia e deputado.",
            ),
            _cap("redes", "gere_aprova", "Importa métricas e cura publicações."),
            _cap("relatorios", "so_ve"),
            _cap("auditoria", "nenhum"),
            _cap("identidade", "nenhum"),
        ),
    },
    {
        "nivel": "N2",
        "nome": "Coordenador de Área",
        "descricao": "Coordena uma área do gabinete: conclui os cards dela, define confidencialidade e etiquetas da área e, na Mobilização, aprova respostas.",
        "escopo": "A própria área (cards, equipe e compartilhamentos). Das demais áreas, só o que é compartilhado.",
        "capacidades": (
            _cap("flow30", "gere_aprova", "Na própria área: conclui, muda confidencialidade e etiquetas."),
            _cap("disk30", "gere_aprova", _ATEND + " Só a coordenação de Mobilização aprova respostas."),
            _cap("crm30", "gere_aprova", _CRM + " Vê e exporta contato inteiro."),
            _cap("equipe", "cria_edita", "Diretório, organograma, mensagens e o próprio perfil."),
            _cap("redes", "so_ve", "Na área Comunicação, cria e edita."),
            _cap("relatorios", "so_ve"),
            _cap("auditoria", "nenhum"),
            _cap("identidade", "nenhum"),
        ),
    },
    {
        "nivel": "N3",
        "nome": "Assessor Parlamentar",
        "descricao": "Assessoria de uma área: cria, move e conclui cards dela. Não coordena (não muda confidencialidade nem etiquetas da área).",
        "escopo": "A própria área e os cards em que é responsável ou envolvido.",
        "capacidades": (
            _cap("flow30", "gere_aprova", "Conclui cards da própria área; não altera confidencialidade nem etiquetas."),
            _cap("disk30", "cria_edita", _ATEND + " Abre e tria protocolos; não aprova resposta."),
            _cap("crm30", "gere_aprova", _CRM + " Vê e exporta contato inteiro."),
            _cap("equipe", "cria_edita", "Diretório, organograma, mensagens e o próprio perfil."),
            _cap("redes", "so_ve", "Na área Comunicação, cria e edita."),
            _cap("relatorios", "so_ve"),
            _cap("auditoria", "nenhum"),
            _cap("identidade", "nenhum"),
        ),
    },
    {
        "nivel": "N4",
        "nome": "Apoio e Estágio",
        "descricao": "Apoio operacional de uma área. Cria e edita o que é da área, mas não conclui cards e vê telefone e e-mail do cidadão mascarados.",
        "escopo": "A própria área e os cards em que é responsável ou envolvido.",
        "capacidades": (
            _cap("flow30", "cria_edita", "Não conclui card (a conclusão é de coordenador, assessor e chefia)."),
            _cap("disk30", "cria_edita", _ATEND + " Contato do cidadão mascarado."),
            _cap("crm30", "cria_edita", _CRM + " Contato do cidadão mascarado; não exporta contato."),
            _cap("equipe", "cria_edita", "Diretório, organograma, mensagens e o próprio perfil."),
            _cap("redes", "so_ve", "Na área Comunicação, cria e edita."),
            _cap("relatorios", "so_ve"),
            _cap("auditoria", "nenhum"),
            _cap("identidade", "nenhum"),
        ),
    },
    {
        "nivel": "ESP_AUDITORIA",
        "nome": "Auditoria",
        "descricao": "Perfil especial de leitura da trilha de auditoria. Não opera cards, protocolos nem o CRM; a gestão da equipe não o altera.",
        "escopo": "A trilha de auditoria imutável, pelo papel de banco dedicado. Nenhuma área de trabalho.",
        "capacidades": (
            _cap("flow30", "nenhum"),
            _cap("disk30", "nenhum"),
            _cap("crm30", "nenhum"),
            _cap("equipe", "cria_edita", "Diretório, organograma, mensagens e o próprio perfil."),
            _cap("redes", "so_ve"),
            _cap("relatorios", "so_ve"),
            _cap("auditoria", "so_ve", "Lê a trilha; ninguém, nem a chefia, a altera."),
            _cap("identidade", "nenhum"),
        ),
    },
    {
        "nivel": "ESP_ADMIN",
        "nome": "Admin de Identidade",
        "descricao": "Perfil especial que vincula pessoas ao provedor de identidade (OIDC). Não opera cards, protocolos nem o CRM.",
        "escopo": "Cadastro de usuários e vínculos de identidade. Nenhuma área de trabalho; a gestão da equipe não o altera.",
        "capacidades": (
            _cap("flow30", "nenhum"),
            _cap("disk30", "nenhum"),
            _cap("crm30", "nenhum"),
            _cap("equipe", "cria_edita", "Diretório, organograma, mensagens e o próprio perfil."),
            _cap("redes", "so_ve"),
            _cap("relatorios", "so_ve"),
            _cap("auditoria", "nenhum"),
            _cap("identidade", "gere_aprova", "Vincula identidades e cria usuários (nunca a própria conta)."),
        ),
    },
)

NIVEIS_GESTORES = frozenset({"N1", "N2"})
NIVEIS_SO_LEITURA = frozenset({"ESP_AUDITORIA"})


def catalogo(contagem: dict[str, int]) -> list[dict[str, Any]]:
    """Os níveis na ordem do catálogo, cada um com a contagem de pessoas ativas."""
    return [{**n, "capacidades": list(n["capacidades"]), "membros": contagem.get(n["nivel"], 0)} for n in NIVEIS]
