\# 01 — Carreira: AI Engineer 2027 (plano completo)



> Consolidado de três respostas: plano global, plano calibrado pelo mercado do RJ (vagas de nov/2026) e curadoria de cursos gratuitos com links.



\## 1. Premissas

\- Ritmo do plano original: cerca de 8–10 h/semana, conciliando com trabalho, ou seja, cerca de 12 meses até um perfil competitivo para vagas júnior/pleno em Applied AI.

\- Se construir as ferramentas do gabinete for a função principal, as fases comprimem.

\- Verificar versões de bibliotecas antes de começar, porque o ecossistema muda rápido.

\- Regra de ritmo: 30% estudo, 70% construção. Todo conceito novo vira commit.

\- Regra de cursos: 1 curso por tema e direto para o projeto. Curso ocupa no máximo 30% do tempo.



\## 2. Parte A — Plano global



\### 2.1 Caminhos dentro da Engenharia de IA



| Rota | O que é | Demanda 2027 | Aderência ao meu perfil |

|---|---|---|---|

| Applied AI / Agents | Produtos e workflows com LLMs: tool use, MCP, orquestração, memória, guardrails, avaliação | Maior volume de vagas | Muito alta (web + deploy + Python) |

| LLMOps / Infra | Serving (vLLM), gateways, custo/latência, observabilidade, CI de evals, GPU | Alta, mas exige base sólida de DevOps/SRE | Média |

| RAG \& Data Eng. para IA | Ingestão, chunking, busca híbrida, reranking, pipelines, qualidade de contexto | Alta e estável | Alta (BD + Python) |

| Fine-tuning \& Multimodal | SFT/LoRA, preferências, destilação, visão/áudio | Nicho; exige base de ML e GPU | Baixa no curto prazo |



\*\*Rota escolhida:\*\* Applied AI / Agents, com RAG/dados como segunda perna e evals + observabilidade como diferencial transversal.



O que separa quem é contratado em 2027 é \*\*medir se o sistema funciona\*\*: evals, tracing, custo, confiabilidade e tratamento de falhas. Prompt bonito não basta.



\### 2.2 Roadmap global (4 fases)



| Fase | Duração | O que aprender | Stack |

|---|---|---|---|

| 1. Fundamentos de engenharia | 2–3 meses | Python sério (tipagem, async, testes, packaging); APIs (FastAPI); SQL/Postgres; Docker; filas/jobs. Como LLMs funcionam na prática: tokens, contexto, temperatura, structured output, limites. Estatística básica para avaliação | Python 3.12+, uv, FastAPI, Pydantic, pytest, Postgres, Docker, Git/CI (GitHub Actions) |

| 2. Core de IA aplicada | 3–4 meses | Tool/function calling, structured outputs, loops de agente, MCP (servidor e cliente), RAG de verdade (busca híbrida, reranking, avaliação de retrieval), gestão de contexto, evals desde o dia 1 (datasets dourados, LLM-as-judge calibrado, regressão) | SDKs oficiais (Anthropic/OpenAI/Google), pgvector, BM25 + embeddings, MCP SDK, LangGraph ou similar, Pydantic AI, Promptfoo/Inspect AI/Braintrust |

| 3. Produção e escala | 3 meses | Observabilidade (trace de cada passo do agente), custo e latência, caching, rate limits, retries/idempotência, execução durável, segurança (prompt injection, exfiltração por tools, mínimo privilégio), human-in-the-loop, CI com evals, canary de prompts/modelos | OpenTelemetry, Langfuse ou Arize Phoenix, Temporal ou filas duráveis, Cloud Run/Workers, Redis, feature flags, gestão de segredos |

| 4. Diferenciação | contínuo, 3+ meses | Escolher uma: (a) agentes de longa duração com sandbox, (b) evals e qualidade como disciplina, (c) RAG sobre dados complexos, (d) self-hosting/otimização de inferência. Conteúdo público (posts, post-mortems), open source | vLLM/Ollama (d), Playwright/computer use (a), sandboxes de código, contribuições em repositórios |



\### 2.3 Projetos globais (alternativa, caso não seja o gabinete)

1\. \*\*Agente de triagem com evals e relatório de qualidade\*\* (intermediário).

&#x20;  - Domínio real e chato: suporte técnico de software open source, contratos de aluguel ou issues do GitHub.

&#x20;  - Tools reais e saída estruturada.

&#x20;  - Suíte de 100+ casos com métricas no README: acurácia, custo por tarefa, p95; comparação de 2–3 modelos.

&#x20;  - Roda em CI a cada mudança de prompt. O diferencial é o relatório de evals, não o agente.

2\. \*\*Servidor MCP + agente com permissões e observabilidade\*\* (avançado).

&#x20;  - Servidor MCP sobre API pública brasileira (dados abertos, Receita, transparência), com autenticação e limites por escopo.

&#x20;  - Tracing completo (OpenTelemetry → Langfuse/Phoenix) e orçamento de custo por execução.

&#x20;  - Testes de prompt injection documentados: o que atacou, o que vazou, como mitigou.

&#x20;  - Deploy em Cloud Run ou Workers.

3\. \*\*Agente durável de longa duração com humano no loop\*\* (sênior).

&#x20;  - Workflow de minutos ou horas (pesquisa + análise + entregável) com Temporal ou equivalente.

&#x20;  - Retomada após falha, aprovação humana em passos críticos, sandbox para código gerado.

&#x20;  - Dashboard de custo e sucesso; post-mortem de falhas reais.



Para todos: demo online, README com decisões de arquitetura e trade-offs, diagrama, métricas e uma seção "o que deu errado".



\### 2.4 Recursos iniciais

\- \*\*Gratuitos:\*\*

&#x20; - Documentação oficial Anthropic/OpenAI/Google (tool use, structured outputs, evals, prompt caching)

&#x20; - Documentação do Model Context Protocol

&#x20; - Hugging Face Agents Course e LLM Course

&#x20; - Cursos curtos do DeepLearning.AI

&#x20; - Karpathy, "Neural Networks: Zero to Hero" (intuição, opcional no início)

&#x20; - Blogs: Hamel Husain (evals), Eugene Yan, Simon Willison, Lilian Weng

&#x20; - Docs e cookbooks do Langfuse, Phoenix e Inspect AI

\- \*\*Pagos:\*\*

&#x20; - Livro "AI Engineering" (Chip Huyen, O'Reilly): melhor visão sistêmica

&#x20; - Curso "AI Evals for Engineers \& PMs" (Hamel Husain e Shreya Shankar, Maven)

&#x20; - Temporal 101/102 (gratuitos) e SQL/Postgres avançado conforme a necessidade

&#x20; - Alura e DIO: trilhas em português de IA generativa; confira a data de atualização

\- \*\*Critério para escolher curso:\*\* tem projeto com código real, foi atualizado nos últimos 6–12 meses e ensina a medir resultado.



\### 2.5 Armadilhas de quem já usa IA para programar

1\. \*\*Não saber avaliar o que o sistema faz.\*\* Em entrevista perguntam "como você sabe que o agente melhorou?" e "o que acontece quando a tool falha no passo 4?". Sem evals, testes e tratamento de falha, reprova. Seja capaz de reescrever qualquer parte do projeto sem assistente.

2\. \*\*Ficar no nível de framework e demo.\*\* Tutorial de LangChain/LangGraph + RAG com vetor e prompt gera portfólio igual ao de todo mundo. Entrevistadores sondam fundamentos: janela de contexto, custo por token, por que o retrieval falhou, como depurar um trace.

3\. \*\*Ignorar produção (custo, latência, segurança, observabilidade).\*\* Ter números (custo por tarefa, p95, taxa de falha), diagrama e resposta sobre prompt injection e permissões de tools separa júnior de contratável.



\## 3. Parte B — Mercado do RJ (vagas de nov/2026)



\### 3.1 Como foi a pesquisa

\- Trechos de vagas de: Nubank (Rio como hub; Lead AI Engineer — Productivity Systems), CI\&T (AI Engineer Brazil; Lumiere), Monks, Artefact, Halliburton (AI Agent Architect), Caderno Nacional (Engenheiro de IA Sênior), Jobgether, BotCity, Rehva Tech, DOT Group, Zappter, uma vaga remota CLT de R$ 14–19 mil, além de agregadores e dados da Robert Half.

\- É amostra qualitativa, não estatística. Várias páginas abriram só parcialmente. A projeção para 2027 é extrapolação.



\### 3.2 Correções em relação à Parte A

\- As vagas pedem LangGraph/LangChain explicitamente, então o framework sobe de prioridade.

\- A lacuna de nuvem é Azure (consultorias) e AWS Bedrock, não GCP/deploy.



\### 3.3 Raio-X: Baseline × Over-delivery



| Área | Requisito mínimo (Baseline) | Diferencial (Over-delivery) |

|---|---|---|

| Linguagem e backend | Python sólido e APIs REST. Vaga de entrada da Artefact aceita contato com LangGraph, LangChain, agentes e RAG em projetos próprios + saber consumir APIs REST. Vagas "Full Stack de IA" pedem Python e JavaScript, RAG, agentes e integração de modelos via API | FastAPI, webhooks e sistemas orientados a eventos (Monks) |

| Frameworks de agentes | LangChain/LangGraph é o denominador comum (vaga remota R$ 14–19 mil CLT pede Python, LLMs, agentes autônomos e LangChain ou LangGraph) | Alternativas: Semantic Kernel, Strands, CrewAI, AutoGen. MCP: o Nubank cita RAG, gestão de contexto e desenvolvimento de tools MCP |

| RAG | RAG com banco vetorial (Rehva: LangGraph + Graph RAG, FastAPI, bancos vetoriais) | Medir retrieval, busca híbrida, document intelligence (CI\&T: casos de PoC a produção, RAG, document intelligence, IA conversacional; principalmente Azure, com algo de AWS) |

| Cloud | Azure ou AWS (Bedrock aparece). GCP/Vercel/Cloudflare ajudam, mas não estão escritos | Deploy do mesmo serviço em Azure/AWS com IaC |

| Evals e confiabilidade | Raramente exigido na triagem | Maior diferencial. Nubank: evals, suítes de regressão, revisão humana; entendimento de alucinação, drift e prompt injection. Caderno Nacional: não é "prompt em chatbot", é plataforma com confiabilidade, observabilidade e auto-recuperação de agentes 24/7 |

| Produção | Experiência com o ciclo completo | Nubank exige ao menos um sistema com LLM no núcleo usado por usuários reais, não PoC. Arquitetura escalável, econômica e confiável |

| Segurança | Noções de guardrails | Guardrails, raciocínio (CoT, ReAct), apoio a pré-vendas (CI\&T/Lumiere): em consultoria, demonstrar valor ao cliente pesa |

| Dados (energia) | SQL, Python, noções de cloud | Databricks, Spark, Power BI (vagas de energia/óleo e gás) |

| Inglês | Leitura técnica | Inglês avançado (Nubank) |



\### 3.4 Salários e portas de entrada

\- \*\*Robert Half:\*\* engenheiro de IA é o cargo técnico mais bem pago no Brasil em 2026, de R$ 19,5 mil a R$ 27,1 mil por mês, e costuma exigir experiência prévia em engenharia de software ou ciência de dados. Setores que mais contratam: educação, indústria, mercado financeiro, óleo e gás e startups.

\- \*\*JobRise\*\* (fonte menos robusta): júnior CLT de R$ 6 mil a R$ 10 mil.

\- \*\*Realidade de nível:\*\* a maioria dos títulos "AI Engineer" é pleno/sênior.

\- \*\*Portas de entrada mais prováveis:\*\*

&#x20; - vagas Full Stack IA e júnior de consultorias/boutiques (Artefact, CI\&T, Monks);

&#x20; - Software Engineer com foco em IA;

&#x20; - vagas remotas de pleno, depois de 2–3 projetos fortes.

\- \*\*Títulos a buscar:\*\* AI Engineer, Engenheiro de IA, Generative AI Engineer, LLM Engineer, Applied AI Engineer, Full Stack IA, Machine Learning Engineer, MLOps Engineer.



\### 3.5 Roadmap calibrado para o RJ (ordem que destrava entrevistas mais rápido)



| Fase | Tempo | O que aprender | Stack (vagas + diferenciais) |

|---|---|---|---|

| 1. Entrada rápida: o que passa na triagem | 2–3 meses | Python de engenharia (async, tipagem, pytest); FastAPI, Postgres, Docker; tool calling, structured outputs, RAG básico; LangGraph (grafo, estado, checkpoints); inglês técnico diário | Python 3.12+, FastAPI, Pydantic, pgvector, LangGraph/LangChain, SDKs oficiais, GitHub Actions |

| 2. Cloud que as vagas pedem | 1–2 meses | Deploy em Azure (Container Apps, Azure OpenAI/AI Foundry) e noções de AWS Bedrock; segredos, IaC básico, filas; SQL mais forte | Azure ou AWS, Terraform/Bicep, Key Vault ou Secrets Manager |

| 3. Diferencial: evals, observabilidade e custo | 3 meses | Dataset dourado, LLM-as-judge calibrado, regressão em CI; tracing por passo, custo por tarefa, p95, retries/idempotência, guardrails, prompt injection, human-in-the-loop, MCP (cliente e servidor) | Langfuse ou Phoenix, OpenTelemetry, Promptfoo/Inspect AI, MCP SDK, Temporal ou fila durável |

| 4. Especialização por setor | 3+ meses | Escolher uma: dados/energia (Databricks, Spark, MLflow), fintech (agentes com controles de risco) ou agentes 24/7 (confiabilidade). Conteúdo público e post-mortems | Databricks; framework alternativo (CrewAI/Semantic Kernel); sandbox de código |



\*\*Gatilho de candidatura:\*\* aplicar ao final da Fase 2, com o primeiro projeto no ar.



\### 3.6 Projetos sob medida para o RJ (alternativa ao gabinete)

1\. \*\*Document intelligence com RAG medido.\*\*

&#x20;  - Documentos públicos de óleo e gás (relatórios e normas da ANP).

&#x20;  - Busca híbrida (BM25 + embeddings), reranking, citação de fontes.

&#x20;  - 100+ perguntas avaliadas com métricas de retrieval e de resposta, em CI.

&#x20;  - Deploy em Azure; custo por consulta e p95 no README.

2\. \*\*Multiagente com MCP, observabilidade e segurança.\*\*

&#x20;  - Servidor MCP sobre dados abertos (CVM, B3 ou ANP) + grafo LangGraph com 2–3 agentes (coleta, análise, revisão).

&#x20;  - Tracing no Langfuse, orçamento por execução, guardrails, seção sobre ataques de prompt injection.

3\. \*\*Agente de longa duração com auto-recuperação.\*\*

&#x20;  - Execução durável, retries idempotentes, circuit breaker, aprovação humana, kill-switch.

&#x20;  - Dashboard de sucesso e custo; post-mortem.



Para todos: demo online, diagrama, métricas, decisões de arquitetura e seção "o que deu errado".



\### 3.7 Curadoria enxuta por lacuna

\- \*\*Framework de agentes:\*\* documentação do LangGraph + LangChain Academy; DeepLearning.AI (agentes).

\- \*\*Azure/AWS:\*\*

&#x20; - Microsoft Learn (Azure AI / Azure OpenAI / Foundry) e workshops de Bedrock da AWS.

&#x20; - Pago, opcional: certificação de IA da Microsoft (AI-102 ou sucessora; confirmar o código atual) como sinal para consultorias.

\- \*\*Evals e produção:\*\*

&#x20; - Docs e cookbooks de Langfuse, Phoenix e Inspect AI; blog do Hamel Husain.

&#x20; - Pagos: livro de Chip Huyen; curso de evals de Hamel/Shreya (Maven).

\- \*\*Dados/energia:\*\* Databricks Academy. O guia do exame Databricks Generative AI Engineer Associate (RAG, governança, avaliação, controle de custo com MLflow) serve de roteiro mesmo sem fazer a prova.

\- \*\*Português:\*\*

&#x20; - Trilhas da Alura (conferir a data de atualização).

&#x20; - Pós lato sensu em IA Generativa \& LLMs da PUC-Rio (projeto final, oficinas de RAG, fine-tuning e multimodal). Cara e demorada: só se quiser o selo acadêmico e a rede de contatos.

\- \*\*Inglês:\*\* horas semanais lendo documentação e falando sobre os próprios projetos.



\### 3.8 LinkedIn e entrevistas

\- \*\*5 palavras-chave obrigatórias\*\* (perfil e currículo):

&#x20; 1. RAG (com "hybrid search" e "retrieval evaluation")

&#x20; 2. AI Agents / Agentic AI (LangGraph)

&#x20; 3. LLM Evaluation (evals, observabilidade, Langfuse)

&#x20; 4. Python + FastAPI

&#x20; 5. Azure / AWS (Bedrock)

\- \*\*Bônus:\*\* MCP; prompt injection / guardrails.

\- \*\*Posts:\*\* cada projeto com números no título (custo, p95, número de casos de eval).

\- \*\*3 erros que mais eliminam júnior/pleno:\*\*

&#x20; 1. Entregar PoC sem prova de produção (sem métricas de custo, latência e qualidade).

&#x20; 2. Não saber discutir falhas e julgamento: quais problemas merecem LLM, quais pedem automação determinística e quais não devem ser automatizados (critério do Nubank); não explicar alucinação, drift e prompt injection.

&#x20; 3. Fraqueza no básico e no processo seletivo: processos no Rio com várias etapas pela Gupy, testes de programação e entrevistas com RH. Quem depende de assistente trava em SQL, API, testes e Docker ao vivo, e perde pontos em inglês. Treinar resolver sem IA e explicar o código em voz alta.

\- \*\*Alertas de vaga\*\* (ao fim da Fase 1): LinkedIn, Gupy, Greenhouse e Lever (Nubank, CI\&T, Artefact, Monks), com "AI Engineer", "Engenheiro de IA" e "Full Stack IA". Outros canais: Indeed, Glassdoor, Programathor, GeekHunter, Revelo, Remotar, Wellfound, sites de carreira das empresas.



\## 4. Cursos gratuitos por fase (links verificados em 26/11/2026)



\### Fase 1 — Entrada rápida (Python de engenharia, API, LangGraph, RAG)

\- \*\*FastAPI — Tutorial (PT-BR):\*\* backend das vagas; dá para construir uma aplicação completa só com ele. https://fastapi.tiangolo.com/pt/tutorial/

\- \*\*CS50P (Python, Harvard):\*\* só se o Python estiver fraco; foque em testes, exceções e arquivos. Grátis pelo OpenCourseWare. https://cs50.harvard.edu/python/

\- \*\*LangChain Academy — LangGraph Essentials:\*\* 13 lições, cerca de 1 h; nós, arestas, memória, human-in-the-loop. https://academy.langchain.com/courses/langgraph-essentials-python

\- \*\*LangChain Academy — Introduction to LangGraph:\*\* 40 lições, cerca de 4 h; sub-grafos, map-reduce, assistente de pesquisa. https://academy.langchain.com/courses/intro-to-langgraph

\- \*\*DeepLearning.AI — Building and Evaluating Advanced RAG:\*\* RAG com métricas, cerca de 2 h. https://deeplearning.ai/short-courses/building-evaluating-advanced-rag

\- \*\*Anthropic Academy — Building with the Claude API:\*\* tool use, streaming, prompt caching, MCP. É da Anthropic (descontar o viés), mas os conceitos valem para qualquer provedor; a plataforma tem 21 cursos gratuitos. https://anthropic.skilljar.com/claude-with-the-anthropic-api/289126

\- \*\*Hugging Face Agents Course:\*\* fundamentos de agentes com vários frameworks; ritmo sugerido de 3–4 h/semana; certificação gratuita. https://huggingface.co/learn/agents-course

\- \*\*Em português (opcional):\*\* Microsoft, curso de 10 lições de agentes e de 21 lições de IA generativa. https://developer.microsoft.com/pt-br/ai



\### Fase 2 — Cloud (Azure, AWS)

\- \*\*Microsoft Learn — Get started with AI applications and agents on Azure:\*\* https://learn.microsoft.com/training/paths/get-started-ai-apps-agents/

\- \*\*Microsoft Learn — Develop generative AI apps in Azure\*\* (SDK do Foundry, prompt flow, RAG): https://learn.microsoft.com/training/paths/create-custom-copilots-ai-studio

\- \*\*AWS Skill Builder — Amazon Bedrock Getting Started\*\* (cerca de 1 h): https://explore.skillbuilder.aws/learn/course/external/view/elearning/17508/amazon-bedrock-getting-started

\- \*\*Anthropic Academy — Claude with Amazon Bedrock\*\* (85 aulas, cerca de 8 h): https://claude.com/courses

\- O mais importante: fazer o deploy do primeiro projeto em Azure e conseguir contar isso na entrevista.



\### Fase 3 — Evals, observabilidade e confiabilidade

\- \*\*Hamel Husain — "Your AI Product Needs Evals":\*\* https://hamel.dev/blog/posts/evals/

\- \*\*Hamel Husain — AI Evals FAQ\*\* (começa pela análise de traces): https://hamel.dev/blog/posts/evals-faq/index.html

\- \*\*DeepLearning.AI — Evaluating AI Agents:\*\* 15 vídeos, 2h16; gratuito por tempo limitado (conferir o preço). https://deeplearning.ai/short-courses/evaluating-ai-agents

\- \*\*Langfuse:\*\* plano gratuito com 50 mil observações/mês, sem cartão. https://langfuse.com/docs/get-started

\- \*\*Inspect AI (UK AI Security Institute):\*\* framework open source de avaliações. https://inspect.aisi.org.uk

\- \*\*Temporal 101 (Python):\*\* cerca de 4 h, gratuito. https://learn.temporal.io/courses/temporal\_101/python

\- \*\*Anthropic Academy — MCP:\*\* introdução (16 aulas, cerca de 1 h) e avançado (15 aulas, cerca de 1,1 h). https://claude.com/courses



\### Fase 4 — Especialização

\- \*\*Dados/energia:\*\*

&#x20; - Databricks — Generative AI Engineering (gratuito; desenvolvimento de solução, aplicação, avaliação e governança, deploy e monitoramento): https://www.databricks.com/training/catalog/large-language-models-with-databricks-1980

&#x20; - Databricks — Get Started with Databricks for Generative AI (3 h, há versão em PT-BR): https://www.databricks.com/training/catalog/get-started-with-databricks-for-generative-ai-3480

\- \*\*Agentes com memória:\*\* cursos curtos do DeepLearning.AI (memória de longo prazo com LangGraph): https://www.deeplearning.ai/courses?types=short\_course

\- \*\*Avaliar e melhorar agentes:\*\* https://www.deeplearning.ai/short-courses/evaluating-and-improving-agentic-applications/



\### Sequência sugerida para as primeiras 6 semanas (8–10 h/semana)

1\. \*\*Semanas 1–2:\*\* FastAPI (tutorial em PT) + partes de testes do CS50P, se precisar. Subir um endpoint com Docker.

2\. \*\*Semanas 3–4:\*\* LangGraph Essentials → Intro to LangGraph. Começar o esqueleto do primeiro projeto.

3\. \*\*Semanas 5–6:\*\* Anthropic Academy (API) ou a documentação equivalente de outro provedor + Advanced RAG. Primeiras 20 perguntas do dataset de avaliação, seguindo o Hamel.

4\. \*\*Depois:\*\* Fase 2 (Azure). Hamel e Langfuse quando o primeiro projeto estiver rodando.



\### Pago em português (só se couber no orçamento)

Alura — assistentes conversacionais com LangChain e LangGraph (orquestração, segurança e monitoramento), 8 h, atualizado em 29/09/2026.



\### Ressalvas

Páginas de curso mudam (preço, versão, disponibilidade): confirme na inscrição. Se um notebook falhar por versão, confira a documentação atual do framework.



\## 5. Portfólio final: os projetos do gabinete (ver arquivo 02)



| Fase da carreira | Projeto do gabinete | O que prova |

|---|---|---|

| Fase 1 | Radar legislativo + assistente do regimento com citação; início do Acervo normativo + "Já existe?" | RAG com citação, coleta de dados, evals de retrieval |

| Fase 2 | Mesa de demandas + Central de atendimento no Azure | Webhooks, saída estruturada, Azure, aprovação humana |

| Fase 3 | Radar de diários oficiais; fiscalização (painéis + pedidos de informação em fluxo durável); endurecimento de segurança | Document intelligence, Temporal, evals em CI, observabilidade, segurança |

| Fase 4 | Cockpit GIP, cockpit de redes, MCP interno + agente analista | MCP, agentes com permissões, métricas |



\- \*\*Público (open source):\*\* radar legislativo, acervo, coletor do RJ (contribuir ao ctresb/leis) e painéis de dados públicos.

\- \*\*Privado:\*\* Mesa, Central e CRMs. Publicar arquitetura, modelo de ameaças e métricas agregadas, com autorização do deputado.

\- \*\*Diferencial para recrutador:\*\* "sistema em produção com usuários reais", com números (casos/mês, SLA, custo por triagem, acurácia contra humano).



\## 6. Fontes da parte de carreira

\- Guia JobRise de vagas de AI Engineer no RJ 2026: https://jobrise.io/pt/blog/vagas-ai-engineer-rio-de-janeiro-2026-guia/

\- Guia JobRise de vagas de ML Engineer no RJ: https://jobrise.io/pt/blog/vagas-machine-learning-engineer-rio-de-janeiro-2026-guia/

\- Exame / Robert Half, salários 2026: https://exame.com/tecnologia/examelab/salario-de-engenheiro-de-ia-dados-e-ciberseguranca-quanto-o-mercado-brasileiro-paga-em-2026/

\- Nubank, Lead AI Engineer — Productivity Systems: https://job-boards.greenhouse.io/nubank/jobs/7890168 e https://jobs.imasters.com.br/vagas/nubank-lead-ai-engineer-productivity-systems-b4d35c26ce3b

\- Nubank, Staff Software Engineer DXP: https://international.nubank.com.br/pt-br/job-page/?id=7960133

\- CI\&T, AI Engineer Brazil: https://jobs.lever.co/ciandt/4a4bcedd-d08b-4aaa-ae8b-f57a7d1300bc

\- CI\&T, AI Engineer Brazil (Lumiere): https://jobs.lever.co/ciandt/ce146e0d-47f2-472f-b048-4e798cceac87

\- Caderno Nacional, Engenheiro de IA Sênior (Jooble): https://br.jooble.org/jdp/-5406472575703897976

\- Artefact, AI Engineer Full-Stack: https://job-boards.greenhouse.io/artefactlinkedin/jobs/8111762002

\- Monks, Engenheiro de IA de software sênior: https://www.monks.com/pt/careers/ai-engineering-tech/engenheiro-de-ia-de-software-senior-projeto-temporario

\- Rehva Tech, Senior AI/ML Engineer: https://empregos.recrutei.com.br/vaga/rehva-tech/135367-senior-aiml-engineer

\- Jobgether, Especialista em Engenharia de IA: https://jobs.lever.co/jobgether/021514df-5fc2-4e29-a188-4712cb5c101d

\- Capco, dados para óleo e gás: https://job-boards.greenhouse.io/capco/jobs/7388633

\- Guia do exame Databricks Generative AI Engineer Associate (PT-BR): https://databricks.com/sites/default/files/2024-08/databricks-exam-guide-generative-ai-engineer-associate-exam-guide-pt-br.pdf

\- Pós em IA Generativa \& LLMs, PUC-Rio: https://ica.ele.puc-rio.br/wp-content/uploads/2025/07/Folder\_INTELIGENCIA-ARTIFICIAL-GENERATIVA-LARGE-LANGUAGE-MODELS.pdf

\- LangChain Academy: https://academy.langchain.com/

\- Alura, curso de LangChain com orquestração, segurança e monitoramento: https://www.alura.com.br/curso-online-langchain-agente-ia--amp

