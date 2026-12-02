CREATE EXTENSION IF NOT EXISTS supabase_vault WITH SCHEMA vault;

CREATE OR REPLACE FUNCTION public.get_oauth_credential(credential_name text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT decrypted_secret
  FROM vault.decrypted_secrets
  WHERE name = credential_name
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_oauth_credential(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_oauth_credential(text) TO service_role;

INSERT INTO schema_migrations(version) VALUES ('004_oauth_credentials_vault.sql') ON CONFLICT (version) DO NOTHING;
