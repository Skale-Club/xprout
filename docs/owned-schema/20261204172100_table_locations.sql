BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $$ BEGIN
  IF current_database() <> 'xmartmenu' OR current_user <> 'xmartmenu_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> 'xmartmenu_owner'
  THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $$;

ALTER TABLE public.restaurant_tables ADD COLUMN IF NOT EXISTS location_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS locations_id_tenant_id_uidx ON public.locations (id, tenant_id);
CREATE INDEX IF NOT EXISTS restaurant_tables_tenant_location_idx ON public.restaurant_tables (tenant_id, location_id) WHERE location_id IS NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.restaurant_tables'::regclass AND conname = 'restaurant_tables_location_tenant_fk') THEN
    ALTER TABLE public.restaurant_tables ADD CONSTRAINT restaurant_tables_location_tenant_fk
      FOREIGN KEY (location_id, tenant_id) REFERENCES public.locations (id, tenant_id);
  END IF;
END $$;

GRANT SELECT (location_id), INSERT (location_id), UPDATE (location_id) ON public.restaurant_tables TO xmartmenu_runtime;

DO $$ BEGIN
  IF NOT has_column_privilege('xmartmenu_runtime', 'public.restaurant_tables', 'location_id', 'SELECT')
    OR NOT has_column_privilege('xmartmenu_runtime', 'public.restaurant_tables', 'location_id', 'INSERT')
    OR NOT has_column_privilege('xmartmenu_runtime', 'public.restaurant_tables', 'location_id', 'UPDATE')
    OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.restaurant_tables'::regclass AND conname = 'restaurant_tables_location_tenant_fk' AND convalidated)
  THEN RAISE EXCEPTION 'Table location assignment is unavailable'; END IF;
END $$;

COMMIT;
