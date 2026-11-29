-- 0003_detalhe_sem_dado_pessoal: o detalhe da auditoria recusa telefone (achado A5) e a recusa não repete o dado
-- (achado A6). Ver docs/seguranca/ameacas-stride.md e o ADR 0004.
--
-- A5: o CHECK da 0001 (detalhe_sem_email) só barrava e-mail; "ligar 21 99999-0000" entrava na trilha imutável.
-- A6: quando um CHECK falha, o Postgres devolve a linha inteira no DETAIL do erro ("Failing row contains (...)") e
--     grava esse DETAIL no log do servidor. Ou seja, barrar só no CHECK mandaria o telefone para o log.
--
-- Por isso:
--   1. Uma função só, auditoria.detalhe_tem_dado_pessoal(), com as três regras: e-mail (a mesma da 0001),
--      telefone brasileiro e chave de JSON com nome de telefone.
--   2. auditoria.registrar() recusa ANTES do INSERT, com mensagem fixa: nada do valor volta no erro nem vai ao log.
--   3. O CHECK da tabela usa a mesma função, como segunda linha de defesa (só é alcançado por quem grava sem
--      passar por registrar(), o que nenhum papel de aplicação consegue).
--
-- Limites da regex (risco residual, de propósito, para não barrar dado legítimo): ver o ADR 0004.

-- ---------------------------------------------------------------------------------------------
-- 1. A regra
--    A fronteira (?<!...) e (?!...) exige que o número não encoste em letra, dígito, "_" ou "-". É isso que deixa
--    passar UUID, hash e protocolo (YYYY-NNNNNN), cujos dígitos estão sempre colados em letra, dígito ou hífen.
--    DDD brasileiro nunca tem 0 ([1-9][1-9]). Celular tem 9 dígitos começando com 9; fixo tem 8, começando em 2 a 5.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION auditoria.detalhe_tem_dado_pessoal(p_detalhe jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE
AS $fn$
  SELECT
    -- e-mail: a mesma regra do CHECK detalhe_sem_email da 0001
    p_detalhe::text ~ '[^[:space:]"@]+@[^[:space:]"@]+[.][^[:space:]"@]+'
    -- telefone brasileiro
    OR p_detalhe::text ~ (
      '(?<![[:alnum:]_-])('
      -- A: celular com DDD; +55, parênteses e separadores (espaço, ponto, hífen) opcionais. Ex.: 21999990000,
      --    (21) 99999-0000, 21 9 9999-0000, 21.99999.0000, +55 (21) 99999-0000, 5521999990000, (021) 99999-0000
      || '(\+?55[ .-]?)?\(?0?[1-9][1-9]\)?[ .-]?9[ .-]?[0-9]{4}[ .-]?[0-9]{4}'
      -- B: fixo com DDD, que precisa estar formatado: entre parênteses ou seguido de separador.
      --    Ex.: (21) 3333-4444, 21 3333-4444, +55 21 3333 4444, 021 3333-4444
      || '|(\+?55[ .-]?)?(\(0?[1-9][1-9]\)[ .-]?|0?[1-9][1-9][ .-])[2-5][0-9]{3}[ .-]?[0-9]{4}'
      -- B2: fixo compacto, só com +55 explícito. Ex.: +552133334444
      || '|\+55[1-9][1-9][2-5][0-9]{3}[ .-]?[0-9]{4}'
      -- C: celular sem DDD, com separador (espaço ou hífen). Ex.: 99999-0000, 9 9999-0000, 99999 0000
      || '|9 ?[0-9]{4}[ -][0-9]{4}'
      || ')(?![[:alnum:]_-])')
    -- chave de JSON com nome de telefone, em qualquer nível (o valor pode estar em qualquer formato)
    OR p_detalhe::text ~* '"(telefone|celular|whatsapp|fone|tel|phone)"[[:space:]]*:'
$fn$;
COMMENT ON FUNCTION auditoria.detalhe_tem_dado_pessoal(jsonb) IS
  'true se o detalhe parece ter e-mail, telefone brasileiro ou chave de telefone. Usada por registrar() e pelo CHECK.';

-- ---------------------------------------------------------------------------------------------
-- 2. registrar(): recusa antes do INSERT, sem repetir o valor (A6). Mantém a regra do ator da 0002 (A1).
--    CREATE OR REPLACE mantém o dono, o SECURITY DEFINER e os GRANTs.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION auditoria.registrar(
  p_acao text,
  p_recurso text,
  p_recurso_id text DEFAULT NULL,
  p_detalhe jsonb DEFAULT '{}'::jsonb,
  p_ator_tipo text DEFAULT NULL,
  p_request_id uuid DEFAULT NULL
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_usuario uuid := app.usuario_atual();
  v_detalhe jsonb := coalesce(p_detalhe, '{}'::jsonb);
  v_tipo text;
  v_id bigint;
BEGIN
  IF v_usuario IS NOT NULL AND coalesce(p_ator_tipo, 'usuario') <> 'usuario' THEN
    RAISE EXCEPTION 'Com usuário na transação, o evento é do usuário (ator_tipo % recusado)', p_ator_tipo
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF auditoria.detalhe_tem_dado_pessoal(v_detalhe) THEN
    RAISE EXCEPTION 'O detalhe da auditoria não pode ter dado pessoal em claro (e-mail ou telefone)'
      USING ERRCODE = 'check_violation', HINT = 'Registre o id do recurso, nunca o contato.';
  END IF;
  v_tipo := coalesce(p_ator_tipo, CASE WHEN v_usuario IS NOT NULL THEN 'usuario' ELSE 'servico' END);
  INSERT INTO auditoria.evento (ator_id, ator_tipo, acao, recurso, recurso_id, detalhe, request_id)
  VALUES (CASE WHEN v_tipo = 'usuario' THEN v_usuario END, v_tipo, p_acao, p_recurso, p_recurso_id, v_detalhe,
          p_request_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$fn$;

-- ---------------------------------------------------------------------------------------------
-- 3. O CHECK da tabela passa a usar a mesma função (e-mail + telefone + chave).
--    NOT VALID e depois VALIDATE: a trilha é imutável, então um evento antigo com telefone não pode ser corrigido.
--    Se houver algum, a migration não trava: avisa, a regra vale para os eventos novos e a constraint fica NOT VALID.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE auditoria.evento DROP CONSTRAINT detalhe_sem_email;
ALTER TABLE auditoria.evento ADD CONSTRAINT detalhe_sem_dado_pessoal
  CHECK (NOT auditoria.detalhe_tem_dado_pessoal(detalhe)) NOT VALID;

DO $bloco$
BEGIN
  ALTER TABLE auditoria.evento VALIDATE CONSTRAINT detalhe_sem_dado_pessoal;
EXCEPTION WHEN check_violation THEN
  RAISE WARNING 'auditoria.evento tem eventos anteriores à 0003 com dado que parece telefone. A trilha é imutável: eles ficam, a regra vale para os novos e a constraint detalhe_sem_dado_pessoal segue NOT VALID.';
END
$bloco$;

COMMENT ON COLUMN auditoria.evento.detalhe IS
  'Nunca dado pessoal em claro. registrar() e o CHECK recusam e-mail, telefone brasileiro e chave de telefone.';
