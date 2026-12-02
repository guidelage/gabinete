-- 0013_contato_cifrado: o formato da cifra do contato do cidadão (ADR 0005) passa a ser conferido pelo banco.
--
-- Envelope: uma DEK aleatória por contato cifra os campos em AES-256-GCM; a DEK vai embrulhada com a chave pública
-- RSA-3072 (RSA-OAEP-256) da versão `chave_versao`. O worker (S5) só tem a pública: cifra, mas não decifra (fecha o
-- achado A3). A API decifra só depois de atendimento.ver_contato(), que confere a área ou o motivo e audita.
--
-- 1. dek_cifrada: a DEK embrulhada (384 bytes com RSA-3072; aceita de 256 a 512 para não travar uma troca de tamanho).
-- 2. indice_versao: a versão da chave HMAC do índice cego, separada da chave do embrulho (rotações independentes).
-- 3. Campo cifrado = 0x01 + nonce (12) + texto cifrado + tag (16). O app recusa texto vazio antes de cifrar, então todo
--    campo tem 30 bytes ou mais e começa com o byte de versão 0x01: um blob menor seria a cifra de uma string vazia, ou
--    lixo, e é recusado aqui também.
-- 4. Índice existe se e só se o campo existir (telefone e e-mail).
--
-- Nada muda em RLS (FORCE), GRANTs (app_api sem SELECT; app_worker com INSERT e SELECT, agora só de texto cifrado) nem
-- em ver_contato(), que passa a devolver as colunas novas na mesma linha e continua gravando contato.ver.
--
-- A tabela está vazia em todo ambiente (ninguém grava contato antes do worker da S5): os NOT NULL entram direto. Se
-- houver linha, a migration falha de propósito, em vez de inventar uma DEK.

ALTER TABLE atendimento.contato
  ADD COLUMN dek_cifrada bytea NOT NULL CHECK (octet_length(dek_cifrada) BETWEEN 256 AND 512),
  ADD COLUMN indice_versao smallint NOT NULL CHECK (indice_versao > 0);

ALTER TABLE atendimento.contato
  ADD CONSTRAINT contato_chave_versao_valida CHECK (chave_versao > 0),
  ADD CONSTRAINT contato_campos_no_formato CHECK (
        (nome_cifrado IS NULL OR (octet_length(nome_cifrado) >= 30 AND get_byte(nome_cifrado, 0) = 1))
    AND (telefone_cifrado IS NULL OR (octet_length(telefone_cifrado) >= 30 AND get_byte(telefone_cifrado, 0) = 1))
    AND (email_cifrado IS NULL OR (octet_length(email_cifrado) >= 30 AND get_byte(email_cifrado, 0) = 1))),
  ADD CONSTRAINT contato_indice_coerente CHECK (
        (telefone_cifrado IS NULL) = (telefone_idx IS NULL)
    AND (email_cifrado IS NULL) = (email_idx IS NULL)),
  ADD CONSTRAINT contato_algum_campo CHECK (num_nonnulls(nome_cifrado, telefone_cifrado, email_cifrado) >= 1);

COMMENT ON TABLE atendimento.contato IS
  'Contato do cidadão cifrado no app (ADR 0005): AES-256-GCM por campo com DEK por contato embrulhada em RSA-OAEP-256; índice cego HMAC-SHA-256 com chave própria. Lê só ver_contato(), que audita.';
COMMENT ON COLUMN atendimento.contato.chave_versao IS 'Versão da chave RSA que embrulha a DEK. Rotação: reembrulhar a DEK, sem recifrar os campos.';
COMMENT ON COLUMN atendimento.contato.indice_versao IS 'Versão da chave HMAC do índice cego. Rotação: recalcular os índices a partir do texto decifrado.';
COMMENT ON COLUMN atendimento.contato.dek_cifrada IS 'DEK do contato embrulhada com a chave pública da versão chave_versao (RSA-OAEP-256).';
