-- Retain proof of a retired invite for exact order recovery after a transfer.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $$ BEGIN
  IF current_database() <> 'xmartmenu' OR current_user <> 'xmartmenu_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> 'xmartmenu_owner'
  THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.pos_table_check_retired_invites (
  check_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  location_id uuid NOT NULL,
  table_id uuid NOT NULL,
  token_digest bytea NOT NULL CHECK (octet_length(token_digest) = 32),
  retired_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (check_id, token_digest),
  FOREIGN KEY (check_id, tenant_id, location_id) REFERENCES public.pos_table_checks(id, tenant_id, location_id)
);

ALTER TABLE public.pos_table_check_retired_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_table_check_retired_invites FROM PUBLIC, anon, authenticated, xmartmenu_runtime;
GRANT SELECT ON public.pos_table_check_retired_invites TO xmartmenu_runtime;

CREATE OR REPLACE FUNCTION public.retain_retired_pos_table_check_invite()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO public.pos_table_check_retired_invites (check_id, tenant_id, location_id, table_id, token_digest)
    VALUES (OLD.id, OLD.tenant_id, OLD.location_id, OLD.table_id, sha256(convert_to(OLD.token, 'UTF8')));
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.retain_retired_pos_table_check_invite() FROM PUBLIC, anon, authenticated, xmartmenu_runtime;
DROP TRIGGER IF EXISTS pos_table_check_invite_replay ON public.pos_table_checks;
CREATE TRIGGER pos_table_check_invite_replay AFTER UPDATE OF token ON public.pos_table_checks
  FOR EACH ROW WHEN (OLD.token IS DISTINCT FROM NEW.token)
  EXECUTE FUNCTION public.retain_retired_pos_table_check_invite();

DO $$ BEGIN
  IF NOT has_table_privilege('xmartmenu_runtime', 'public.pos_table_check_retired_invites', 'SELECT')
    OR has_table_privilege('xmartmenu_runtime', 'public.pos_table_check_retired_invites', 'INSERT,UPDATE,DELETE,TRUNCATE')
    OR has_table_privilege('authenticated', 'public.pos_table_check_retired_invites', 'SELECT')
    OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.pos_table_checks'::regclass
      AND tgname='pos_table_check_invite_replay' AND tgenabled='O')
  THEN RAISE EXCEPTION 'Table invitation recovery privileges are invalid'; END IF;
END $$;
COMMIT;
