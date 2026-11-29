# Testes das regras próprias do Semgrep

O `seguranca.yml` roda `.semgrep/gabinete.yml` com esta pasta como raiz e exige exatamente os achados esperados.
A árvore imita o repositório (`apps/api/src/...`) porque as regras filtram por caminho a partir da raiz.

Na varredura normal do repositório estes arquivos ficam em `.semgrep/testes/...`, fora do `include` das regras, e não
geram achado.
