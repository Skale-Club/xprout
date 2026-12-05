BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE public.restaurant_tables ADD COLUMN IF NOT EXISTS location_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS locations_id_tenant_id_uidx ON public.locations (id, tenant_id);
CREATE INDEX IF NOT EXISTS restaurant_tables_tenant_location_idx ON public.restaurant_tables (tenant_id, location_id) WHERE location_id IS NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.restaurant_tables'::regclass AND conname = 'restaurant_tables_location_tenant_fk') THEN
    ALTER TABLE public.restaurant_tables ADD CONSTRAINT restaurant_tables_location_tenant_fk
      FOREIGN KEY (location_id, tenant_id) REFERENCES public.locations (id, tenant_id);
  END IF;
END $$;
COMMIT;
