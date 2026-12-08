-- Provider-bound Clover OAuth attempts and single-use credential rotation.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';
DO $$ BEGIN
 IF current_database()<>'xmartmenu' OR current_user<>'xmartmenu_owner'
 OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database())<>'xmartmenu_owner'
 THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $$;

ALTER TABLE public.pos_oauth_attempts
 ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'square';

ALTER TABLE public.pos_connections
 ADD COLUMN IF NOT EXISTS credential_refresh_lease_token uuid,
 ADD COLUMN IF NOT EXISTS credential_refresh_lease_until timestamptz;

DO $$ BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM pg_constraint
  WHERE conrelid='public.pos_oauth_attempts'::regclass AND conname='pos_oauth_attempt_provider_check'
 ) THEN
  ALTER TABLE public.pos_oauth_attempts ADD CONSTRAINT pos_oauth_attempt_provider_check
   CHECK (provider IN ('square','clover'));
 END IF;
 IF NOT EXISTS (
  SELECT 1 FROM pg_constraint
  WHERE conrelid='public.pos_connections'::regclass AND conname='pos_connections_refresh_lease_pair_check'
 ) THEN
  ALTER TABLE public.pos_connections ADD CONSTRAINT pos_connections_refresh_lease_pair_check
   CHECK ((credential_refresh_lease_token IS NULL)=(credential_refresh_lease_until IS NULL));
 END IF;
END $$;

CREATE INDEX IF NOT EXISTS pos_oauth_attempts_tenant_created_at
 ON public.pos_oauth_attempts(tenant_id,created_at);
COMMIT;
