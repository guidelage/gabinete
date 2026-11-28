\# 00 — Briefing para o Claude (leia primeiro)



> Memória de uma conversa de 26/11/2026 (chat incógnito, não salvo).

> Conjunto de arquivos:

> - `00-briefing-para-o-claude.md` (este): quem sou, regras, decisões, estado atual, próximos passos

> - `01-carreira-ai-engineer-2027.md`: plano de carreira completo, mercado do RJ, cursos com links

> - `02-sistema-do-gabinete-alerj.md`: ferramentas do mandato, dados públicos, metodologias, segurança, ondas de 2027



\## 1. Quem sou e ponto de partida

\- Moro no Rio de Janeiro (RJ).

\- Base técnica: noção básica de Python, JavaScript, HTML e CSS. Já desenvolvi projetos usando IA como apoio no código. Tenho familiaridade com Git, GitHub, VS Code e conceitos básicos de banco de dados. Tenho experiência prática com nuvem e deploy (Google Cloud, Vercel, Netlify, Cloudflare).

\- Hoje sou "usuário/construtor com apoio de IA". Meta: dominar a engenharia de sistemas de IA em produção.



\## 2. Objetivos

1\. \*\*Carreira:\*\* virar AI Engineer altamente competitivo para o mercado de 2027. Foco em engenharia aplicada, agentes autônomos, avaliação (evals), observabilidade e sistemas em produção, não teoria acadêmica.

&#x20;  - Mercado-alvo: eixo Rio de Janeiro (híbrido/presencial) e vagas remotas no Brasil.

&#x20;  - Setores fortes no RJ: consultorias de TI, energia/óleo e gás, mídia, finanças/fintechs e startups.

2\. \*\*Mandato:\*\* cenário em que assumo como chefe de gabinete de um deputado estadual em primeiro mandato na ALERJ (legislatura começa em fevereiro de 2027). Quero ferramentas próprias que rodem o mandato de imediato e que, ao mesmo tempo, sejam meu portfólio de AI Engineer.

3\. \*\*Ritmo:\*\*

&#x20;  - Plano original: estudo conciliado com trabalho, 8–10 h/semana, cerca de 12 meses.

&#x20;  - Cenário de chefe de gabinete: construir as ferramentas seria minha função principal. As fases podem comprimir; o portão de segurança antes de dados reais não comprime.



\## 3. Regras e preferências para o Claude

\- \*\*Estilo:\*\* direto, técnico e pragmático. Nada de conselhos genéricos nem de ferramentas obsoletas. Verificar com busca o que pode ter mudado (versões, políticas, dados, vagas). Responder em português do Brasil.

\- \*\*LGPD de leads e mobilização:\*\* já está resolvida e sei o que me ampara. Não opinar sobre isso.

\- \*\*Mensageria:\*\* não quero campanhas nem disparos. Só responder quando formos chamados (WhatsApp, DM e comentários no Instagram).

\- \*\*Plataformas prontas:\*\* não confio nas plataformas de CRM/Kanban que consultei, porque vi falhas de segurança nelas. Quero ferramentas próprias, exclusivas e muito melhores, com trabalho pesado de segurança e cibersegurança (também para aprender).

\- \*\*Bandeiras:\*\* eu faço o diagnóstico das bandeiras do mandato. Não sugerir bandeiras. As metodologias são suprapartidárias, sem juízo ideológico.

\- \*\*Metodologia GIP (Legisla Brasil):\*\* é a base fundamental do pensamento das ferramentas.

\- \*\*Fontes:\*\* não inventar artigos regimentais, prazos ou dados. Sempre citar a fonte.

\- \*\*Skills instaladas na minha conta (usar quando pertinente):\*\*

&#x20; - `gip-gabinetes-impacto-positivo` (metodologia GIP)

&#x20; - `mandato-ritos-legislativo` (caixa de ferramentas do mandato, Legisla Brasil / Formação Sherpas)

&#x20; - `estrategia-politica` (comunicação política)

&#x20; - `criar-projeto` e `publicar-projeto` (projeto novo a partir do modelo no GitHub; publicação na Cloudflare Pages)



\## 4. Decisões tomadas



\*\*Carreira:\*\*

1\. \*\*Rota:\*\* Applied AI / Agents como principal, RAG e dados como segunda perna, e evals + observabilidade como diferencial transversal. Fine-tuning e LLMOps pesado ficam para depois, se o mercado puxar.

2\. \*\*LangGraph/LangChain sobem de prioridade:\*\* as vagas do RJ pedem explicitamente. A ideia anterior de "aprender o loop de agente sem framework primeiro" foi rebaixada; continua valendo entender o loop por baixo, mas o framework vem cedo.

3\. \*\*Nuvem:\*\* a lacuna de nuvem é \*\*Azure\*\* (consultorias) e \*\*AWS Bedrock\*\*, não GCP/Vercel.

4\. \*\*Portfólio:\*\* o portfólio principal serão as ferramentas do gabinete, porque são um sistema real com usuários reais, que é a exigência mais dura das vagas (ex.: Nubank). Os projetos genéricos ficam como alternativa.

5\. \*\*Candidaturas:\*\* começar a se candidatar ao fim da Fase 2, com o primeiro projeto no ar.



\*\*Gabinete:\*\*



6\. \*\*Plataforma única\*\* (login com MFA, permissões, auditoria, filas, gateway de LLM com tracing), com cada ferramenta sendo um módulo. Entregas em ondas (0 a 3) ao longo de 2027. O preditor 1 da GIP (priorizar) vale também para o backlog de software.

7\. \*\*GIP como modelo de dados:\*\* bandeira → pauta → iniciativa → tarefas. O cockpit é subproduto.

8\. \*\*Mesa de demandas:\*\* Kanban geral para todas as áreas do gabinete, não só para a mobilização.

9\. \*\*WhatsApp:\*\* sem API (a política da Meta proíbe políticos na WhatsApp Business Platform) e sem bibliotecas não oficiais. Fica o app WhatsApp Business operado por pessoas, com formulário e protocolo, mais entrada assistida no sistema (IA tria e sugere; humano revisa e envia).

10\. \*\*Instagram:\*\* API oficial, com aprovação humana. Limite: 1 resposta privada por comentário, em até 7 dias.

11\. \*\*Sem "ManyChat próprio".\*\* Construir uma central de casos. O Chatwoot (MIT, auto-hospedado) serve de referência de arquitetura e de plano B auditável.

12\. \*\*Radar de diários oficiais:\*\* sim.

13\. \*\*Acervo normativo histórico + verificador "Já existe?":\*\* sim, essencial.

14\. \*\*Base da ALERJ:\*\* pedir à própria Casa exportação ou acesso institucional às bases de leis e proposições, em vez de raspar. Contribuir a coleta do RJ ao repositório aberto ctresb/leis.

15\. \*\*Portão de segurança:\*\* nenhum dado real antes de passar no checklist (OWASP ASVS nível 2).

16\. \*\*Separação institucional × eleitoral:\*\* trilha de auditoria e separação clara entre uso institucional e qualquer uso eleitoral (Lei 9.504/97, art. 73; eleições em 2028 e 2030). Validar com o jurídico.

17\. \*\*Hospedagem:\*\* confirmar com a TI da ALERJ o que pode ficar em nuvem externa e quem é dono do código e dos dados.



\## 5. O sistema em uma tela

\- \*\*Módulos:\*\*

&#x20; - Mesa de demandas

&#x20; - Central de atendimento

&#x20; - Radar legislativo + assistente do regimento

&#x20; - Acervo normativo + "Já existe?"

&#x20; - Radar de diários oficiais

&#x20; - Fiscalização (painéis + gestor de pedidos de informação)

&#x20; - Copiloto de instrumentos

&#x20; - CRM territorial e CRM institucional

&#x20; - Cockpit GIP + prestação de contas

&#x20; - Agente analista via MCP interno

\- \*\*Princípios:\*\* nada sai sem aprovação humana; tudo com citação de fonte; GIP no modelo de dados; segurança antes de dados reais.



\## 6. Ondas 2027 (resumo; detalhes no arquivo 02)



| Onda | Período | Foco | Fase da carreira |

|---|---|---|---|

| 0 | dez/2026–jan/2027 | Rodar o gabinete no dia 1: plataforma base, Mesa v0, formulário, autoavaliação GIP, carga do acervo federal e de outros estados | Fase 1 |

| 1 | fev–abr | Radar legislativo, "Já existe?", Central com IA, minutas, CRM territorial | Fases 1–2 (RAG, Azure) |

| 2 | mai–ago | Diários oficiais, pedidos de informação, painéis, CRM de atores, clipping | Fase 3 (evals, Temporal, observabilidade, segurança) |

| 3 | set–dez | Cockpit GIP, prestação de contas, emendas, redes, agente MCP | Fase 4 |



\## 7. Estado atual e próximos passos

\- Nada foi construído ainda.

\- \*\*Próximos passos imediatos:\*\*

&#x20; 1. Inventariar as páginas da ALERJ (proposições, Regimento) e escrever o coletor com detecção de mudança. Ritmo baixo, retomável, sem contornar bloqueios.

&#x20; 2. Pedir à equipe 30 perguntas de regimento com o artigo esperado. É o início do dataset de evals.

&#x20; 3. Em fevereiro de 2027, confirmar qual base de proposições a nova legislatura vai usar. A de 2023–2027 é `scpro2327`.

&#x20; 4. Modelar os dados da Mesa de demandas (GIP) e escrever o checklist do portão de segurança.

&#x20; 5. Carregar o acervo federal e de outros estados a partir do ctresb/leis.

\- \*\*Pedido em aberto ao Claude:\*\* detalhar a Onda 0 semana a semana (modelo de dados da Mesa, checklist do portão de segurança, carga do acervo).



\## 8. Pendências a confirmar (lista completa no arquivo 02)

\- Base da nova legislatura na ALERJ e possibilidade de exportação institucional.

\- Cobertura do Querido Diário para os 92 municípios do RJ.

\- Regras da TI da ALERJ sobre hospedagem externa.

\- Classificação da conta do WhatsApp Business App pela Meta.

\- Revisão do app pela Meta no Instagram.

\- Calendário orçamentário da ALERJ (emendas ao orçamento de 2028).

\- Prazos de resposta a pedidos de informação no Regimento e na Constituição Estadual.

\- Validação da questão eleitoral com o jurídico.

\- Dedicação integral ou não; possibilidade de um estagiário a partir da Onda 2.



\## 9. Prompt sugerido para abrir a próxima conversa

"Anexei 3 arquivos de memória (00, 01 e 02) de uma conversa anterior. Leia o 00 primeiro e siga as regras dele. Use as skills gip-gabinetes-impacto-positivo e mandato-ritos-legislativo quando pertinente. Quero começar detalhando a Onda 0 semana a semana: modelo de dados da Mesa de demandas baseado na GIP, checklist do portão de segurança e carga do acervo normativo."

