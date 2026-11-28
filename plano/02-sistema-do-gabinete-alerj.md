# 02 — Sistema do Gabinete (ALERJ, 1º mandato, 2027)

> Consolidado de duas respostas: (1) ferramentas, mensageria, dados públicos e segurança; (2) Kanban geral, radar de diários, acervo histórico de leis, catálogo ampliado, GIP como base e ondas de 2027.

## 1. Contexto e premissas
- **Cenário:** chefe de gabinete de deputado estadual em primeiro mandato na ALERJ; legislatura a partir de fevereiro de 2027.
- **Hipótese de trabalho:** construir as ferramentas é minha função principal; as bandeiras serão diagnosticadas por mim.
- **Ideia central:** as ferramentas do gabinete são também meu portfólio de AI Engineer. Isso atende a exigência mais dura das vagas: sistema real com usuários reais (a equipe), não PoC.
- **Requisitos meus:**
  - Ferramentas próprias, exclusivas e melhores que as do mercado (não confio nas plataformas que vi, por falhas de segurança).
  - Segurança e cibersegurança pesadas, também para aprender.
  - LGPD de leads e mobilização já resolvida (não opinar).
  - Sem campanhas: só responder quando chamado.
  - GIP como base fundamental.

## 2. Arquitetura (descrição do diagrama desenhado na conversa)
- **Topo, duas entradas:**
  - "Fontes públicas" (ALERJ, ISP, ANEEL, Agenersa…) alimentam o **Radar legislativo** (tramitação e regimento) e a **Fiscalização** (painéis, PDFs, alertas).
  - "Cidadãos" (formulário, Instagram, WhatsApp) alimentam a **Central de atendimento** (triagem, Kanban, SLA).
- **Meio:** os três módulos convergem na **Aprovação humana** ("nada sai sem revisão").
- **Saídas da aprovação:**
  - **Registro público** (minutas e pedidos de informação)
  - **Resposta ao cidadão** (protocolo e status)
- **Base:** as duas saídas alimentam o **Cockpit GIP** (esforço por bandeira e preditor).
- **Legenda:** módulos de dados públicos podem ser open source; módulos com dados do gabinete são privados.
- **Expansão posterior:** a Central virou parte da **Mesa de demandas** (Kanban geral). Foram adicionados Acervo + "Já existe?", Radar de diários, Copiloto de instrumentos, CRMs e agente MCP, todos sobre uma **plataforma única**.

## 3. Metodologias base (resumo para quem não tiver as skills)

### 3.1 GIP — Gabinetes de Impacto Positivo (Legisla Brasil)
Referencial suprapartidário para planejar, diagnosticar e corrigir rota. Mede avanço da atuação, não volume de tarefas.

- **Vocabulário:**
  - **Bandeira** = tema estruturante do mandato, que dá identidade e organiza a agenda (ex.: mobilidade).
  - **Pauta** = demanda concreta dentro de uma bandeira, com objeto, atores e janela (ex.: a cobrança da Linha 2 do metrô).
  - Toda pauta se ancora numa bandeira. A regra dos 70% vale para as bandeiras.

- **5 preditores e referenciais anuais (metas de referência):**

| # | Preditor | Referencial |
|---|---|---|
| 1 | Priorizam sua agenda | 3 bandeiras concentrando ~70% dos esforços, cada uma desdobrada em pautas |
| 2 | Pautam os debates | 2–3 iniciativas/ano que colocam tema em debate na Casa e geram tração (relatorias, audiências, propostas em comissão) |
| 3 | Constroem o partido | ≥2 ações/ano que fortalecem a legenda |
| 4 | Protagonizam espaços de decisão | ≥1 cargo de liderança institucional no ano (comissão, frente, mesa, liderança) |
| 5 | Articulam a entrega de resultados | ≥50% das iniciativas relevantes avançam com apoio de articulação |

- **3 perfis de atuação:** Legislador (produção legislativa), Fiscalizador (acompanhar políticas, recursos e instituições; não é exclusivo da oposição) e Articulador (pontes, alianças, mediação). Definir um eixo prioritário.
- **Autoavaliação:**
  - 15 afirmações (3 blocos × 5), escala 1–5.
  - Leitura por bloco: 5–10 eixo fraco; 11–15 pontual; 16–20 consistente; 21–25 coração do mandato.
  - Preencher em grupo (≥2 pessoas).
- **Fluxos:** A) diagnóstico; B) planejamento anual/semestral; C) avaliação e prestação de contas; D) filtro de decisão rápida ("a pauta cabe numa das 3 bandeiras ou contribui para algum preditor? Se não, é dispersão; justificar a exceção").
- **Adaptação ao estado:**
  - Instrumentos: indicações, requerimentos e pedidos de informação, convocação de secretários, audiências públicas, CPIs, emendas ao orçamento (PLOA/LDO/PPA), frentes parlamentares, relatorias.
  - Controle: TCE, MP estadual, Controladoria, Defensoria.
  - Fontes: portal da Casa, diário oficial, portais de transparência.
- **Ressalva:** as evidências do Índice Legisla são da Câmara dos Deputados (federal). Não são metas da ALERJ; usar os referenciais como metas.
- **Regras:** ancorar cada recomendação num preditor ou perfil; não inventar números do mandato; nunca chamar bandeira de pauta; sem juízo ideológico.

### 3.2 Caixa de ferramentas do mandato (Legisla Brasil / Formação Sherpas)
- **Fluxo:**
  1. Diagnóstico do gargalo.
  2. Posição: base ou fora da base. Quem é da base tem acesso e paga caro por confronto público; quem está fora ganha mais com registro público, outros poderes e arenas externas.
  3. Eixo e instrumento.
  4. Sequência: do degrau mais barato que gera registro público ao mais caro.
  5. Janela.
- **4 eixos:**
  1. **Rito e regimento:** ganhar tempo (obstrução, vista, questão de ordem); acelerar (urgência); barrar a urgência (portão decisivo); desviar (despacho, comissão).
  2. **Mérito e produção:** emenda, substitutivo, destaque; relatoria; minuta antes do texto; orçamento.
  3. **Outros poderes:** TCE, MP, Judiciário (ADI via partido, mandado de segurança), controle do Executivo (pedido de informação, convocação, sustação, CPI).
  4. **Arenas externas:** sociedade civil, imprensa, território, audiência e frente parlamentar.
- **Diagnóstico → instrumento:**

| Diagnóstico | Instrumento | Custo de entrada |
|---|---|---|
| Não vai ser pautado | Convencer Presidência e líderes; barrar ou disputar a urgência | Acesso, não voto |
| Vai ser aprovado do jeito errado | Emenda, substitutivo, destaque; chegar ao relator | Preparo técnico e prazo |
| Ainda não existe texto | Minuta entregue a quem redige | Baixo, janela pouco disputada |
| O Executivo não fez o que devia | Pedido de informação; representação ao TCE ou MP | Um assessor, sem quórum |
| O ato normativo extrapolou | Sustação; ADI via partido | Alto, êxito formal baixo |
| O dinheiro não chega | Emenda orçamentária + acompanhamento da execução | Prazo rígido do ciclo |
| Falta legitimidade | Audiência pública, conselho, entidade setorial | Requerimento na comissão |
| A bancada não se move por argumento | Pressão territorial | Tempo e rede |
| Não há votos e o prazo joga contra | Obstrução e pedido de vista | Custo reputacional |

- **Cuidados:**
  - Custo de entrada ≠ custo total.
  - Sustação/ADI servem para registro ou sinalização.
  - Minuta antes do texto é a janela mais barata.
  - Imprensa e território servem para mover quem decide, não como fim.
  - **Não inventar artigos regimentais nem prazos da Casa.**

## 4. GIP como espinha dorsal: o modelo de dados

```
Bandeira (3) → Pauta → Iniciativa → Tarefas (cards)
  Iniciativa: perfil (legislar/fiscalizar/articular), preditor(es),
              instrumento, janela, atores envolvidos, fontes
Demanda do cidadão ↔ Pauta     Ator (CRM institucional) ↔ Iniciativa
Fonte (proposição, ato de diário, indicador) ↔ Iniciativa
```

- **Cockpit como subproduto:** % do esforço nas 3 bandeiras (meta ~70%), iniciativas que pautaram debate (2–3/ano), cargos (≥1), iniciativas com articulação (≥50%). O preditor 3 (partido) é registro manual, sem ferramenta própria.
- **Filtro de foco na criação:** pauta sem bandeira só entra como "exceção justificada", com motivo; o sistema mede a dispersão (fluxo D).
- **Prestação de contas** (fluxo C) gerada dos mesmos dados; relatório de dezembro/2027 praticamente pronto.

## 5. Mensageria: o que dá e o que não dá

### 5.1 WhatsApp: API oficial fechada para mandatos
- A WhatsApp Business Messaging Policy proíbe o uso da **WhatsApp Business Platform** (a API) por partidos, políticos, candidatos e campanhas, e por entidades de serviços políticos. Versão em vigor atualizada em 23/09/2026.
- A FAQ oficial confirma: candidatos e campanhas não podem usar a plataforma, e contas políticas que automatizam ou enviam mensagens sem permissão podem ser banidas.
- Gabinete de deputado entra em "políticos". Órgãos de governo só acessam via provedor de soluções aprovado; um canal institucional seria decisão da ALERJ, não do gabinete.
- **Bibliotecas não oficiais** (que conectam pelo WhatsApp Web) estão fora: as diretrizes proíbem clientes não oficiais e automação de mensagens. Há também o risco de segurança: a sessão fica no servidor, e quem invadir o servidor controla o WhatsApp do mandato.
- **Atenção a forks do Chatwoot** com conectores não oficiais (ex.: um fork integra uma API não oficial e desabilita a janela de 24 h).
- **Desenho adotado:**
  1. O número roda no app WhatsApp Business, operado por pessoas.
  2. A saudação nativa do app envia o link do formulário com protocolo.
  3. Demanda que chega só pelo WhatsApp: o assessor encaminha ao sistema (no Android, PWA via menu "compartilhar") ou cola o texto.
  4. A IA tria e sugere a resposta; o assessor revisa e envia manualmente.
- A proibição nomeia a Platform (API). Usar o app com recursos nativos é o caminho de menor risco, mas a classificação da conta é da Meta.

### 5.2 Instagram: dá, com limites
- **Resposta privada a comentário:** uma única mensagem, até 7 dias após o comentário. Novas mensagens só se a pessoa responder, e dentro de 24 h.
- **Acesso:** apps em acesso padrão só alcançam pessoas com função no app; para atender o público, é preciso passar pela revisão da Meta.
- **Fluxo:** comentário → aprovação humana → resposta privada.

### 5.3 Veredito: não construir um "ManyChat"
- O valor do ManyChat é o construtor de fluxos para campanhas. Não faremos campanha, o WhatsApp está vetado e o Instagram permite uma mensagem por comentário.
- Construir uma **central de casos**: entrada, triagem, Kanban com SLA, aprovação, mapa e resposta.
- **Chatwoot** (open source, auto-hospedado, MIT, canais Instagram/WhatsApp/API) como referência de arquitetura e plano B auditável se a v1 atrasar.

## 6. Dados públicos do RJ: o que sustenta painéis

| Tema | Fonte | Situação | Viabilidade |
|---|---|---|---|
| Segurança | ISP | Estatísticas mensais por área de delegacia (CISP); consulta por bairro desde 2026, que antes exigia LAI | Alta |
| Energia elétrica (Light, Enel) | ANEEL | DEC/FEC por conjunto, com limites; ranking de continuidade | Alta, mas competência federal |
| Saneamento e gás (Águas do Rio, Iguá, Rio+Saneamento, CEDAE, CEG) | Agenersa | Bases catalogadas jun–dez/2025, ainda não publicadas no portal; painel com IQA e IQE mensais (parceria Fipe); relatórios de ouvidoria em PDF com ranking por concessionária | Média |
| Trens, metrô, barcas | Agetransp / Setrans | Não achei dados abertos da agência; boletins da Setrans com dados mensais enviados pelas concessionárias (PDF) | Baixa |
| Consumo | consumidor.gov.br | Dados abertos por empresa (só empresas cadastradas) | Alta |
| Contratos e compras | TCE-RJ / Estado | API de dados abertos do TCE-RJ; contratos de secretarias indo para dadosabertos.rj.gov.br | Média-alta |
| Processo legislativo | ALERJ | Sem portal de dados abertos; páginas Lotus Notes | Baixa (coleta própria) |

**A lacuna da ALERJ:**
- Projetos de lei em Lotus Notes (ex.: `alerjln1.alerj.rj.gov.br/scpro2327.nsf/...` para 2023–2027).
- A FGV registrou, num concurso, que o Regimento não tem edição impressa e indicou a página Lotus Notes (`www3.alerj.rj.gov.br/lotus_notes/default.asp?id=74`).
- O repositório ctresb/leis não conseguiu coletar o RJ: o Lotus Notes da ALERJ fecha a conexão ou leva mais de 60 s por página; o script deles está pronto para quando o servidor voltar.
- Comparação: a ALESP publica proposituras em XML com atualização diária.

**Consequências de desenho:**
1. **Onde o dado é PDF:** document intelligence, com extração validada contra amostra conferida à mão.
2. **Onde o dado falta:** a ferramenta gera a minuta do **pedido de informação**, o degrau mais barato que gera registro público (um assessor, sem quórum). A resposta vira dado novo.
3. **Competência muda o instrumento:** energia elétrica é federal (ANEEL), e o mandato atua por audiência pública, ofício e representação, não por fiscalização direta. Trens/metrô/barcas (Agetransp) e saneamento/gás (Agenersa) são estaduais.

## 7. Ferramentas principais (detalhadas)

### 7.1 Plataforma base (Onda 0)
- **Componentes:** monorepo; Postgres; login SSO com MFA (passkeys); permissões por papel (RBAC) + row-level security; log de auditoria imutável; filas/jobs; gateway de LLM com tracing (Langfuse) e controle de custo; harness de evals.
- **Regra:** toda ferramenta nova é um módulo, não um sistema novo.

### 7.2 Mesa de demandas — Kanban geral (Onda 0 → 1)
- **Áreas:** chefia, legislativo, fiscalização, atendimento, mobilização, comunicação, articulação/agenda, administrativo.
- **Visões:** por área, por bandeira, calendário, mapa, "minha fila".
- **Regras:** SLA por tipo de demanda; limite de cards em andamento por pessoa; definição de "pronto".
- **Permissões por área:** a base da mobilização fica em esquema separado, com regras mais duras.
- **Entradas automáticas:** radares e central criam cards com link da fonte.
- **v0 na posse:** sem IA. **v1:** triagem e sugestões.

### 7.3 Central de atendimento (v0 na Onda 0; v1 na Onda 1)
- **v0:** formulário próprio (PWA) + protocolo + Kanban com SLA, sem IA. Nenhum dado real antes do portão de segurança.
- **v1:**
  - Triagem por IA com saída estruturada: tema, bandeira, urgência, município/bairro, órgão competente, dados sensíveis.
  - Sugestão de resposta e fila de aprovação.
  - Webhooks do Instagram (comentários e DMs) com resposta privada após aprovação.
  - Entrada assistida do WhatsApp (seção 5.1).
  - Mapa privado (geocodificação de bairro, PostGIS).
- **Deploy:** Azure Container Apps + Postgres Flexible Server + Key Vault + SSO com MFA (cobre a lacuna de Azure das vagas).
- **Evals:** acurácia da triagem contra amostra rotulada semanalmente; taxa de edição das respostas sugeridas; SLA cumprido; custo por caso.
- **Público:** arquitetura, modelo de ameaças e métricas agregadas (com autorização). Código com dados fica privado.

### 7.4 Radar legislativo + assistente do regimento (Onda 1; carreira Fase 1)
- **Coleta:** páginas da ALERJ (proposições, tramitação) com detecção de mudança (hash por documento); HTML bruto guardado para provar a origem; ritmo baixo, retomável, sem contornar bloqueios. Preferir exportação institucional pedida à Casa.
- **Corpus normativo:** Regimento, Constituição Estadual e leis, divididos por dispositivo (artigo/parágrafo), não por tamanho; metadados de dispositivo, URL, data de captura, versão.
- **Assistente:** responde só citando o artigo e o link; "não encontrei" quando não acha; nunca inventa artigo.
- **Alertas:** proposições/movimentações que batem com as bandeiras (LLM com saída estruturada) → e-mail ou canal da equipe → card na Mesa.
- **Stack:** FastAPI, Postgres + pgvector, busca híbrida, LangGraph, Langfuse.
- **Evals:** 100 perguntas de regimento com o dispositivo esperado (escritas pela equipe/consultoria); acurácia de citação; recusa correta; zero dispositivo inventado; precisão/recall dos alertas contra rotulagem humana.
- **Público:** tudo (dados públicos). **Pronto quando:** a equipe usar no primeiro dia de mandato.
- **Mapa de poder por bandeira** (Onda 1 → 3): com dados da legislatura 2023–2026, quais comissões e relatores decidem cada tema. Útil na disputa por comissões em fevereiro, se a coleta funcionar a tempo (preditor 4).

### 7.5 Acervo normativo histórico + verificador "Já existe?" (Ondas 0 → 1)
- **Por quê:** evita propor lei que já existe e vai além: transforma duplicação em articulação (PL parecido de outro deputado = coautoria ou apensação, preditor 5) e evita vício de competência.
- **Camadas:**

| Camada | Pergunta | Fonte |
|---|---|---|
| Leis do RJ (vigentes e revogadas) | Já existe aqui? | ALERJ (Lotus Notes) |
| PLs da ALERJ, inclusive arquivados | Já tentaram aqui? Quem? | ALERJ, por legislatura |
| Federal (leis e PLs) | A União já tratou? A competência é estadual? | Câmara (API v2), Senado/LexML, normas.leg.br |
| Outros estados | Quem já fez? | ctresb/leis |
| Jurisprudência | Lei parecida já caiu no STF? | Fase posterior |

- **Atalho: ctresb/leis.**
  - 323.849 normas em Markdown (29.184 federais, 294.664 estaduais e distritais na base inicial).
  - Cabeçalho YAML com título, tipo, número, data, ementa, situação, revogada, URN, fonte e data de captura.
  - Scripts sob MIT; textos são atos oficiais sem proteção autoral (Lei 9.610/98, art. 8º, I).
  - Jurisprudência vinculante e controle concentrado estão no plano, ainda incompletos.
  - **RJ: nada coletado** (Lotus Notes lento/instável).
- **Ações:**
  - Pedir à ALERJ exportação ou acesso institucional.
  - Contribuir a coleta do RJ ao ctresb/leis (melhor peça open source do portfólio; repositório com cerca de 2,1 mil estrelas).
- **Federal:**
  - API do LexML (padrão SRU, retorno em XML; normas, PLs, jurisprudência).
  - normas.leg.br com texto artigo por artigo pela URN.
  - API v2 da Câmara.
  - Servidor MCP de terceiros (br-eli-mcp) que empacota Câmara, Senado e normas.leg.br: estudar, mas auditar o código antes de usar.
- **Técnica:** busca híbrida (BM25 + embeddings) sobre centenas de milhares de normas, chunk por artigo, filtros (UF, tipo, situação, ano), reranker, deduplicação; embeddings em lote; pgvector com HNSW; acompanhar mudanças de situação (vigente/revogada).
- **Saída:** relatório de ineditismo com citações por camada, similaridade, alertas de competência e sugestão de coautoria. É triagem, não parecer jurídico; revisão final da consultoria/procuradoria.
- **Evals:** reescrever leis existentes como "ideias" e medir recall@10; alertas de competência revisados pela consultoria; tolerância zero para citação inventada.

### 7.6 Radar de diários oficiais (Onda 2; carreira Fase 3)
- **Fontes:**
  - **DOERJ:** acesso digital gratuito em PDF, busca por palavra-chave, assinatura por e-mail; não encontrei API, então coleta diária de PDF respeitando os termos de uso.
  - **Diários municipais:** Querido Diário (Open Knowledge Brasil), formato aberto, licenças abertas, API pública com uso moderado (referência de 60 requisições/min). Conferir a cobertura dos 92 municípios do RJ.
  - **Órgãos com diário próprio:** o MPRJ tem diário eletrônico desde 2018.
- **Pipeline em camadas (custo baixo):**
  1. Coleta.
  2. Texto (OCR só quando necessário).
  3. Segmentação em atos.
  4. Filtro barato: regras + embeddings contra listas de interesse ancoradas nas bandeiras e pautas, órgãos, concessionárias, municípios da base.
  5. LLM só nos candidatos: tipo de ato, órgão, objeto, valor, fornecedor/CNPJ, base legal, prazo.
  6. Deduplicação → card de fiscalização na Mesa, com sugestão do Copiloto (ex.: pedido de informação) → resumo semanal.
- **Escopo:** atos, órgãos e empresas. Não montar dossiê de pessoas.
- **Evals:** anotar à mão duas semanas de diário; medir recall de atos relevantes, precisão dos alertas e acerto exato de campos (valor, CNPJ).

### 7.7 Fiscalização: painéis + gestor de pedidos de informação (Onda 2)
- **Ingestão:** ISP, ANEEL, consumidor.gov.br, TCE-RJ (estruturados) + PDFs da Agenersa e da Setrans (document intelligence com eval de extração).
- **Alertas simples primeiro:** indicador acima do limite regulatório (ex.: DEC acima do limite), salto de reclamações.
- **Fluxo durável (Temporal):** alerta → caso → minuta de pedido de informação com citação → aprovação e protocolo → prazo de resposta → cobrança → decisão humana de escalar (TCE/MP). Prazos: conferir no Regimento e na Constituição Estadual; não assumir.
- **Diferencial:** cruzar demandas de cidadãos (mapa privado) com indicadores oficiais no mesmo território. Painéis públicos só agregados.
- **Público:** painéis e código com dados públicos.

### 7.8 Copiloto de instrumentos (Ondas 1 → 2)
- Aplica a caixa de ferramentas da seção 3.2: diagnóstico → eixo → instrumento → sequência → janela, começando pelo degrau mais barato que gera registro público.
- Quem decide é humano. Qualquer menção ao Regimento passa pelo assistente com citação.

### 7.9 Cockpit GIP, autoavaliação e prestação de contas
- **Autoavaliação GIP digital** (Onda 0): 15 itens, preenchimento coletivo, repetida semestralmente; usar no planejamento de janeiro.
- **Cockpit GIP completo** (Onda 3): métricas da seção 4, por bandeira, pauta, perfil e preditor.
- **Prestação de contas automática** (Onda 3): relatório por preditor, bandeira e pauta para dezembro/2027, editado por humano.

### 7.10 Outras ferramentas
- **CRM territorial da mobilização** (Onda 1): lideranças, eventos, presença, voluntariado, segmentação por território. Dados em esquema separado. Atenção redobrada à separação institucional × eleitoral (eleições em 2028).
- **CRM institucional de atores + briefings** (Onda 2): parlamentares, secretarias, prefeitos, entidades, movimentos, imprensa; posição e influência por pauta; último contato; briefing automático antes de reuniões (histórico, pautas comuns, proposições do interlocutor). Mede o preditor 5.
- **Gerador de minutas, ofícios e requerimentos** (Onda 1): modelos, numeração, protocolo, status; aprovação humana.
- **Clipping de notícias das bandeiras** (Onda 2): guardar link + resumo, não o texto integral.
- **"Fatos com fonte" para a comunicação** (Onda 2): ficha de cada achado, com fontes, para a equipe de comunicação (complementa a skill estrategia-politica).
- **Agenda + atas → encaminhamentos** (Onda 2): transcrição/resumo com consentimento; encaminhamentos viram cards.
- **Base de conhecimento interna** (respostas padrão com fonte, manual do gabinete), usada pela triagem.
- **Cockpit de redes** (Onda 3): só contas do deputado, via APIs oficiais (insights do Instagram/Facebook, YouTube); comentários por tema; comentários com demanda viram caso. Não monitorar perfis de terceiros.
- **Emendas ao orçamento e execução** (Onda 3): a janela das emendas ao orçamento de 2028 cai no 2º semestre de 2027 (conferir o calendário da ALERJ); acompanhar execução via portal de transparência.
- **Radar de janelas** (preditor 2): pauta da ALERJ, notícias e datas que abrem oportunidade; kit de audiência pública (dossiê com fontes).
- **Agente analista via MCP interno** (Onda 3): servidor MCP somente leitura sobre os dados do gabinete, escopo por papel, auditoria. Ex.: "quantos casos de saneamento em Duque de Caxias e quais pedidos estão abertos?".

## 8. Catálogo completo (22 ferramentas)

| Ferramenta | Âncora GIP | Onda | Skill de carreira |
|---|---|---|---|
| Plataforma base (login MFA, permissões, auditoria, filas, gateway de LLM) | Todas | 0 | Backend, segurança |
| Mesa de demandas | Todas | 0 → 1 | Produto, modelagem |
| Formulário público com protocolo | Atendimento | 0 | Web |
| Autoavaliação GIP (15 itens, coletiva) | Perfil | 0 | Web |
| Acervo normativo + "Já existe?" | Legislar, P5 | 0 → 1 | RAG em escala |
| Radar legislativo + assistente do regimento | Legislar | 1 | RAG com citação |
| Gerador de minutas, ofícios e requerimentos | Legislar, fiscalizar | 1 | Saída estruturada |
| Central de atendimento (triagem, Instagram) | Atendimento, P1 | 1 | Agentes, webhooks |
| CRM territorial da mobilização | Território | 1 | Modelagem, permissões |
| Copiloto de instrumentos | Os três perfis | 1 → 2 | Agentes com humano no loop |
| Radar de diários oficiais | Fiscalizar, P2 | 2 | Document intelligence |
| Gestor de pedidos de informação | Fiscalizar | 2 | Execução durável |
| Painéis de dados públicos e concessionárias | Fiscalizar, P2 | 2 | Dados, evals de extração |
| CRM institucional de atores + briefings | Articular, P5 | 2 | RAG sobre dados internos |
| Clipping de notícias das bandeiras | Pautar, P2 | 2 | Classificação |
| Mapa de poder por bandeira | Protagonizar, P4 | 1 → 3 | Análise de grafos |
| "Fatos com fonte" para a comunicação | Pautar | 2 | Geração com citação |
| Agenda + atas → encaminhamentos | Gestão | 2 | Transcrição, extração |
| Emendas ao orçamento e execução | Legislar, fiscalizar | 3 | Dados financeiros |
| Cockpit GIP + prestação de contas | P1–P5 | 3 | Métricas, relatórios |
| Cockpit de redes (contas próprias) | Pautar | 3 | APIs, classificação |
| Agente analista via MCP interno | Todas | 3 | MCP, permissões |

## 9. Ondas 2027, cortes e capacidade

| Onda | Período | Entregas | Fase da carreira |
|---|---|---|---|
| 0 | dez/2026–jan/2027 | Plataforma base, Mesa v0, formulário, autoavaliação GIP, carga do acervo federal e de outros estados (ctresb/leis), início do coletor da ALERJ | Fase 1 |
| 1 | fev–abr | Radar legislativo + assistente, "Já existe?" v1, Central com IA (Instagram, triagem), minutas/ofícios, CRM territorial, Copiloto v0 | Fases 1–2 |
| 2 | mai–ago | Radar de diários, gestor de pedidos de informação (durável), painéis, CRM de atores + briefings, clipping, fatos com fonte, atas; endurecimento de segurança, evals em CI, observabilidade | Fase 3 |
| 3 | set–dez | Cockpit GIP completo, prestação de contas, emendas ao orçamento 2028, mapa de poder, cockpit de redes, agente MCP | Fase 4 |
| Backlog 2028 | — | Votações nominais / correlação de forças (dados da ALERJ incertos), jurisprudência do STF sobre leis semelhantes, análises preditivas | — |

- **Ordem de corte se atrasar:** cockpit de redes → clipping → mapa de poder → emendas.
- **Núcleo intocável:** Mesa, Central, Radar legislativo, "Já existe?" e Radar de diários.
- **Capacidade:** 22 ferramentas para uma pessoa só funcionam com plataforma única (mesmo login, banco, auditoria e gateway) e escopo mínimo útil por ferramenta. Um estagiário de dados a partir da Onda 2 muda bastante a conta.

## 10. Segurança e conformidade
- **Método:**
  - Modelo de ameaças (STRIDE) por módulo antes de codar.
  - OWASP ASVS nível 2 como checklist do portão de go-live.
  - OWASP Top 10 para LLMs e OWASP API Security Top 10 como referências.
  - Semgrep, Trivy, gitleaks e OWASP ZAP contra staging.
  - Post-mortem a cada incidente ou simulação.
- **Ameaças específicas e mitigação:**
  1. **Conta de assessor invadida por phishing:** SSO com passkeys, sessões curtas, nenhuma conta compartilhada.
  2. **Vazamento interno da base:** RBAC, row-level security no Postgres, exportação só com aprovação e marca d'água, log de auditoria imutável, alerta de volume.
  3. **Prompt injection via mensagem do cidadão ou comentário:** texto do cidadão é entrada não confiável; o LLM de triagem só devolve JSON validado, não tem ferramentas de escrita, e nada sai sem humano; suíte de ataques guiada pelo OWASP Top 10 para LLMs.
  4. **Webhook falsificado:** validar a assinatura `X-Hub-Signature-256` da Meta, idempotência, rate limit.
  5. **IDOR no Kanban:** testes automatizados de autorização por papel.
  6. **Reidentificação pelo mapa:** visão pública só agregada por bairro; ponto exato restrito a papéis autorizados.
  7. **Segredos e supply chain:** Key Vault, gitleaks, Semgrep, Trivy, dependências fixadas.
  8. **Ransomware/perda de dados:** backup criptografado e teste de restauração mensal.
  9. **Plataforma única = ponto único de falha no login:** mínimo privilégio por módulo; base da mobilização segregada.
- **Portão:** nenhum dado real de cidadão antes de passar no checklist.
- **Conformidade além da LGPD:**
  - **Eleitoral:** a Lei 9.504/97 (art. 73) trata como conduta vedada usar materiais ou serviços custeados por Casas Legislativas além das prerrogativas regimentais. Trilha de auditoria e separação entre uso institucional e eleitoral protegem o deputado (eleições em 2028 e 2030). Não é parecer jurídico; validar com o jurídico.
  - **TI da ALERJ:** confirmar o que pode ficar em nuvem externa (ex.: Azure, região Brazil South) e quem é dono do código e dos dados.

## 11. O que evitar
- Conectores não oficiais de WhatsApp, mesmo que venham prontos em algum fork.
- Construtor de fluxos e disparos ("ManyChat"): não é o nosso problema.
- Monitorar perfis de terceiros nas redes: só as contas do deputado.
- Mapa público com pontos individuais: só agregado.
- Dossiê de pessoas no radar de diários: só atos, órgãos e empresas.
- Inventar artigos, prazos ou números do mandato.
- Contornar bloqueios de acesso automatizado nos sites públicos.

## 12. Pendências e perguntas em aberto
1. Qual base de proposições a nova legislatura usará na ALERJ (2023–2027 = `scpro2327`)? Confirmar em fevereiro/2027.
2. A ALERJ fornece exportação ou acesso institucional às bases de leis, proposições e tramitação?
3. Cobertura do Querido Diário para os 92 municípios do RJ.
4. Termos de uso da IOERJ para coleta automatizada do DOERJ.
5. Regras da TI da ALERJ sobre hospedagem externa e propriedade do código e dos dados.
6. Classificação da conta do WhatsApp Business App pela Meta; possibilidade de canal institucional da ALERJ via provedor de soluções.
7. Revisão do app pela Meta (Instagram, acesso avançado).
8. Calendário orçamentário da ALERJ (emendas ao orçamento de 2028).
9. Prazos de resposta a pedidos de informação no Regimento e na Constituição Estadual.
10. Validação jurídica da questão eleitoral (art. 73 da Lei 9.504/97).
11. Disponibilidade de votações nominais da ALERJ em formato utilizável.
12. Dedicação integral ou não às ferramentas; estagiário de dados a partir da Onda 2.
13. Pedido em aberto ao Claude: detalhar a Onda 0 semana a semana (modelo de dados da Mesa, checklist do portão de segurança, carga do acervo).

## 13. Próximos passos imediatos
1. Inventariar as páginas da ALERJ (proposições, Regimento) e escrever o coletor com detecção de mudança.
2. Pedir à equipe 30 perguntas de regimento com o artigo esperado (dataset de evals).
3. Em fevereiro, confirmar a base da nova legislatura.
4. Modelar os dados da Mesa (GIP) e escrever o checklist do portão de segurança.
5. Carregar o acervo federal e de outros estados a partir do ctresb/leis.
6. Pedir à ALERJ exportação ou acesso institucional; avaliar contribuir a coleta do RJ ao ctresb/leis.
7. Aplicar a autoavaliação GIP com a equipe no planejamento de janeiro.

## 14. Fontes da parte do gabinete
- WhatsApp Business Messaging Policy: https://business.whatsapp.com/policy
- FAQ do WhatsApp sobre eleições: https://faq.whatsapp.com/518562649771533
- WhatsApp Messaging Guidelines: https://www.whatsapp.com/legal/messaging-guidelines?lang=en
- Instagram Platform, Private Replies: https://developers.facebook.com/documentation/instagram-platform/private-replies.md
- Messenger/Instagram Private Replies (acesso padrão × avançado): https://developers.facebook.com/docs/messenger-platform/instagram/features/private-replies
- Chatwoot: https://github.com/OrigenStudio/chatwoot
- Fork do Chatwoot com API não oficial (exemplo do que evitar): https://www.github.com/clairton/chatwoot
- Agenersa, Plano de Dados Abertos: https://www.rj.gov.br/agenersa/sites/default/files/arquivos_paginas_basicas/Planodedadosabertos_PDA.pdf
- MPRJ sobre o painel IQA/IQE da Agenersa: https://www.mprj.mp.br/web/guest/visualizar?noticiaId=196902
- Agenersa, relatório anual da ouvidoria 2025: https://www.rj.gov.br/agenersa/sites/default/files/arquivos_paginas_basicas/Anual2025_0.pdf
- ispdata (estatísticas do ISP): https://cran.r-project.org/web/packages/ispdata/readme/README.html
- Notícia sobre a consulta por bairro no ISP: https://www.tribunadosertao.com.br/rj-em-foco/2026/08/07/954952-furto-de-cabos-e-hidrometros-sobe-168-na-cidade-do-rio
- ANEEL, ranking de continuidade: https://www.gov.br/aneel/pt-br/centrais-de-conteudos/relatorios-e-indicadores/distribuicao/ranking-de-continuidade
- Setrans, boletim de mobilidade: https://www.rj.gov.br/transporte/sites/default/files/arquivos_paginas/27945BMM-06_vf.pdf
- consumidor.gov.br, nota sobre dados abertos: https://legis.senado.leg.br/sdleg-getter/documento/download/bbe71b65-b14c-43ba-b30c-9c55769bf001
- API de dados abertos do TCE-RJ (citada em monografia da UFRJ): https://pantheon.ufrj.br/bitstream/11422/28798/1/JSFernandes.pdf
- SEPLAG-RJ, Plano de Dados Abertos (dadosabertos.rj.gov.br): https://www.rj.gov.br/planejamento/sites/default/files/arquivos_paginas/SEI_128371459_Plano_de_Dados_Abertos___PDA%20-2026.pdf
- Comunicado da FGV sobre o Regimento da ALERJ: https://conhecimento.fgv.br/sites/default/files/concursos/comunicado-material-consulta-regimento-interno-alerj.pdf
- Exemplo de PL da ALERJ em Lotus Notes: https://bancodeleis.unale.org.br/Arquivo/Documents/23/PLO/PLO41552024.pdf
- ALESP, dados abertos (proposituras em XML): https://al.sp.gov.br/dados-abertos/recurso/56
- ctresb/leis: https://github.com/ctresb/leis
- Acervo do portal LexML (Senado): https://www12.senado.leg.br/dados-abertos/legislativo/legislacao/acervo-do-portal-lexml
- br-eli-mcp: https://pypi.org/project/br-eli-mcp/
- Querido Diário, documentação: https://docs.queridodiario.ok.org.br/en/latest/
- Querido Diário, API pública: https://docs.queridodiario.ok.org.br/en/latest/_sources/using/public-api.rst.txt
- Guia de acesso ao DOERJ: https://digitei.com/diario-oficial-rj-consulte-publicacoes-leis-e-atos-oficiais-do-estado/
- MPRJ, Diário Oficial eletrônico: https://www.mprj.mp.br/web/guest/visualizar?noticiaId=65504