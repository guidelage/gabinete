# Coletor de redes (Inteligência de Comunicação & Redes)

Coleta diária, gratuita e só de dados públicos reais: métricas dos perfis do mandato e dos concorrentes cadastrados,
vídeos (com legenda/transcrição quando existe) e radar de pautas por RSS. O resultado entra no Base30 por
`POST /redes/coleta-automatica`. **Nada é inventado:** sem coleta, o Base30 mostra estado vazio; campo que a fonte não
entrega fica nulo.

O coletor **nunca cria concorrente**: ele pergunta ao Base30 quais perfis acompanhar (`GET /redes/coleta-alvos`) e
só envia números desses perfis.

## Módulos

| Módulo | O que traz | Custo e requisito |
| --- | --- | --- |
| `youtube` | inscritos, vídeos, views/curtidas, duração (Short ≤ 60 s), legenda → transcrição e gancho (primeiros 8 s) | grátis. Com `YOUTUBE_API_KEY` (cota gratuita da API v3) vêm números exatos; sem ela, RSS + página pública (sem inscritos). Legenda: `youtube_transcript_api` (opcional, local) |
| `tiktok` | vídeos e métricas do perfil | grátis, **local**: `yt-dlp` instalado. Seguidores não são coletados. Transcrição só com `--whisper` (`faster-whisper` local, opcional) |
| `apify` | Instagram e X (métricas e publicações) | token `APIFY_TOKEN` (plano gratuito da Apify tem teto mensal). Atores em `APIFY_ACTOR_INSTAGRAM` e `APIFY_ACTOR_X`; o formato de saída é lido de forma tolerante e **deve ser conferido na primeira execução** (`--dry-run`) |
| `radar` | pautas de G1 Rio, Agência Brasil, Google Notícias (ALERJ e RJ) e Google Trends BR | grátis, só RSS. Feeds em `feeds_radar.json` (o feed oficial da ALERJ ainda não foi confirmado: acrescente quando houver URL `https://`) |

O radar dá nota 0–100 por termos (ALERJ, Zona Oeste, saúde, segurança, transporte, orçamento…) e recência (≤ 3 dias),
descarta o que tem nota < 15 (tendências do Google ficam) e deduplica por URL e título.

## Variáveis de ambiente

| Variável | Obrigatória | Para quê |
| --- | --- | --- |
| `GABINETE_BASE_URL` | sim (para enviar) | `https://…` do Base30 (`http://` só em `localhost`) |
| `GABINETE_COLETA_TOKEN` | sim (para enviar) | o mesmo valor de `GABINETE_COLETA_TOKEN` da API (≥ 24 caracteres). Vai no header `X-Coleta-Token`, nunca na URL nem no corpo |
| `YOUTUBE_API_KEY` | não | números exatos do YouTube |
| `APIFY_TOKEN` | não | liga o módulo `apify` |

Sem `GABINETE_BASE_URL`/`GABINETE_COLETA_TOKEN` o programa avisa "nada a enviar" e **sai com código 0** (CI e fork não
ficam vermelhos). Sem o token configurado **na API**, a rota responde 503 (falha fechada).

## Uso

```bash
cd scripts
python -m coletor_redes --dry-run                       # coleta e mostra o resumo, sem enviar (modo --dry-run não exige token)
python -m coletor_redes --dry-run --saida payload.json  # grava o corpo que seria enviado
python -m coletor_redes                                 # coleta tudo e envia
python -m coletor_redes --modulos radar,youtube         # só alguns módulos
python -m coletor_redes --modulos tiktok --whisper      # TikTok com transcrição local
```

Só a biblioteca padrão é necessária. Opcionais (instale no seu computador, não na API): `youtube-transcript-api`,
`yt-dlp`, `faster-whisper`.

## Defesas

- Toda URL buscada passa por `https://`, sem credencial, e o host só é aceito se resolver para IP público (sem
  loopback, rede privada, link-local nem metadados de nuvem); redirecionamentos são limitados e revalidados (SSRF).
- XML com `DOCTYPE` ou `ENTITY` é recusado (bomba de entidades); respostas têm teto de bytes.
- Tokens vão em header; mensagens de erro não carregam URL com segredo.
- Texto de vídeo/pauta é **dado**, nunca instrução: a IA consultiva do Base30 o isola em delimitadores.

## Automação (GitHub Actions)

`.github/workflows/coleta-redes-diaria.yml` roda todo dia às 06:30 (Brasília) e sob demanda (`workflow_dispatch`, com
opção de `dry_run`). Secrets: `GABINETE_BASE_URL`, `GABINETE_COLETA_TOKEN` e, opcionais, `YOUTUBE_API_KEY` e
`APIFY_TOKEN`. Na nuvem roda `youtube`, `apify` e `radar`, sem transcrição (o YouTube bloqueia IP de nuvem para
legendas). TikTok e transcrição: rode localmente.

## Testes

```bash
cd scripts && pytest coletor_redes
```

Fixtures sintéticas offline em `tests/fixtures/` (nenhuma chamada de rede). O payload montado é validado contra o
esquema real da API (`ColetaAutomatica`) quando o pacote `gabinete_api` está no ambiente, como no CI.
