"""Arquivos do gabinete (ADR 0006): anexos de card e, no PR seguinte, foto de perfil.

Tudo o que toca o CONTEÚDO de um arquivo enviado mora aqui, e só aqui (regra do Semgrep
`gabinete-pillow-so-no-modulo-de-arquivos`):
- `tipos`: lista fechada de formatos e detecção por magic bytes;
- `nomes`: saneamento do nome e do `Content-Disposition`;
- `imagem` e `_filho`: Pillow, num processo filho com limites, recodifica sem metadados;
- `pdf`: conferência do PDF (não dá para recodificar);
- `antivirus`: ClamAV (clamd) com falha fechada;
- `storage` e `storage_azure`: o objeto cifrado, atrás de `ProvedorDeStorage`;
- `servico`: a ordem inteira do envio, antes de qualquer transação de banco.
"""
