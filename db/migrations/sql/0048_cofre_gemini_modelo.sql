-- 0048 (PR #66): o Cofre passa a guardar também o(s) modelo(s) do Gemini (lista separada por vírgula: o primeiro é o
-- principal e os demais são o fallback em cascata). Só amplia a allowlist FECHADA do Cofre; o valor não é segredo
-- (volta como máscara legível, igual aos outros modelos). CREATE OR REPLACE preserva os privilégios das funções.
CREATE OR REPLACE FUNCTION core.cofre_conector(p_chave text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE p_chave
    WHEN 'google_client_id' THEN 'google'
    WHEN 'google_client_secret' THEN 'google'
    WHEN 'drive_pasta_raiz_id' THEN 'google'
    WHEN 'whatsapp_token_acesso' THEN 'whatsapp'
    WHEN 'whatsapp_phone_number_id' THEN 'whatsapp'
    WHEN 'whatsapp_app_secret' THEN 'whatsapp'
    WHEN 'whatsapp_verify_token' THEN 'whatsapp'
    WHEN 'whatsapp_gateway_url' THEN 'whatsapp'
    WHEN 'whatsapp_gateway_token' THEN 'whatsapp'
    WHEN 'whatsapp_webhook_secret' THEN 'whatsapp'
    WHEN 'gemini_api_key' THEN 'ia'
    WHEN 'gemini_modelo' THEN 'ia'
    WHEN 'ia_consulta_url' THEN 'ia'
    WHEN 'ia_consulta_chave' THEN 'ia'
    WHEN 'ia_consulta_modelo' THEN 'ia'
    WHEN 'openai_api_key' THEN 'ia'
    WHEN 'whisper_local_url' THEN 'ia'
    WHEN 'youtube_api_key' THEN 'redes'
    WHEN 'apify_token' THEN 'redes'
    WHEN 'datajud_api_key' THEN 'apis_publicas'
  END
$fn$;

CREATE OR REPLACE FUNCTION core.cofre_sensivel(p_chave text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE
    WHEN core.cofre_conector(p_chave) IS NULL THEN NULL
    WHEN p_chave IN ('google_client_id', 'drive_pasta_raiz_id', 'whatsapp_phone_number_id', 'whatsapp_gateway_url',
                     'ia_consulta_url', 'ia_consulta_modelo', 'gemini_modelo', 'whisper_local_url') THEN false
    ELSE true
  END
$fn$;
