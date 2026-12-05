-- One append-only cash ledger and one open drawer per restaurant location.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $$ BEGIN
  IF current_database() <> 'xmartmenu' OR current_user <> 'xmartmenu_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> 'xmartmenu_owner'
  THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.pos_cash_drawers (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  location_id uuid NOT NULL REFERENCES public.locations(id),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  opened_by uuid NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  opening_minor integer NOT NULL CHECK (opening_minor >= 0),
  expected_minor integer NOT NULL CHECK (expected_minor >= 0),
  closed_by uuid,
  closed_at timestamptz,
  counted_minor integer,
  difference_minor integer,
  UNIQUE (id, tenant_id, location_id),
  CHECK ((closed_at IS NULL AND closed_by IS NULL AND counted_minor IS NULL AND difference_minor IS NULL)
    OR (closed_at IS NOT NULL AND closed_by IS NOT NULL AND counted_minor IS NOT NULL AND counted_minor >= 0
      AND difference_minor IS NOT NULL AND difference_minor = counted_minor - expected_minor))
);

CREATE UNIQUE INDEX IF NOT EXISTS pos_cash_drawers_open_location
  ON public.pos_cash_drawers (tenant_id, location_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS pos_cash_drawers_location_history
  ON public.pos_cash_drawers (tenant_id, location_id, opened_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS public.pos_cash_entries (
  id uuid PRIMARY KEY,
  drawer_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  location_id uuid NOT NULL,
  kind text NOT NULL CONSTRAINT pos_cash_entries_kind_check CHECK (kind IN ('open','cash_in','cash_out','collect','close')),
  actor_id uuid NOT NULL,
  reason text CHECK (char_length(reason) BETWEEN 1 AND 240),
  order_id uuid REFERENCES public.orders(id),
  amount_minor integer NOT NULL CHECK (amount_minor >= 0),
  received_minor integer,
  change_minor integer,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  response jsonb NOT NULL CHECK (jsonb_typeof(response) = 'object'),
  FOREIGN KEY (drawer_id, tenant_id, location_id) REFERENCES public.pos_cash_drawers(id, tenant_id, location_id),
  UNIQUE (tenant_id, location_id, idempotency_key),
  UNIQUE (id, order_id),
  CONSTRAINT pos_cash_entries_check CHECK ((kind = 'collect' AND order_id IS NOT NULL AND amount_minor > 0
      AND received_minor IS NOT NULL AND received_minor >= amount_minor
      AND change_minor IS NOT NULL AND change_minor = received_minor - amount_minor)
    OR (kind <> 'collect' AND order_id IS NULL AND received_minor IS NULL AND change_minor IS NULL)),
  CHECK (kind NOT IN ('cash_in','cash_out') OR (amount_minor > 0 AND reason IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS pos_cash_entries_one_collection_per_order
  ON public.pos_cash_entries (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS pos_cash_entries_drawer_history
  ON public.pos_cash_entries (drawer_id, created_at DESC, id DESC);

-- This pointer is a mutual-exclusion guard for cash collection and a Stripe
-- intent on the same locked order row. The entry contains the tender evidence.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS cash_collection_id uuid;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.orders'::regclass AND conname = 'orders_cash_collection_entry') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_cash_collection_entry
      FOREIGN KEY (cash_collection_id, id) REFERENCES public.pos_cash_entries(id, order_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.orders'::regclass AND conname = 'orders_one_collection_method') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_one_collection_method
      CHECK (cash_collection_id IS NULL OR payment_intent_id IS NULL);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.prevent_pos_cash_entry_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'Cash payment evidence is append-only';
END;
$$;
REVOKE ALL ON FUNCTION public.prevent_pos_cash_entry_mutation() FROM PUBLIC;
DROP TRIGGER IF EXISTS pos_cash_entries_append_only ON public.pos_cash_entries;
CREATE TRIGGER pos_cash_entries_append_only
  BEFORE UPDATE OR DELETE ON public.pos_cash_entries
  FOR EACH ROW EXECUTE FUNCTION public.prevent_pos_cash_entry_mutation();
DROP TRIGGER IF EXISTS pos_cash_order_evidence_append_only ON public.orders;
CREATE TRIGGER pos_cash_order_evidence_append_only
  BEFORE UPDATE OF cash_collection_id ON public.orders
  FOR EACH ROW WHEN (OLD.cash_collection_id IS NOT NULL AND OLD.cash_collection_id IS DISTINCT FROM NEW.cash_collection_id)
  EXECUTE FUNCTION public.prevent_pos_cash_entry_mutation();

ALTER TABLE public.pos_cash_drawers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_cash_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_cash_drawers, public.pos_cash_entries FROM PUBLIC;
GRANT SELECT, INSERT ON public.pos_cash_drawers, public.pos_cash_entries TO xmartmenu_runtime;
GRANT UPDATE (expected_minor, closed_by, closed_at, counted_minor, difference_minor)
  ON public.pos_cash_drawers TO xmartmenu_runtime;
GRANT SELECT (cash_collection_id), UPDATE (cash_collection_id) ON public.orders TO xmartmenu_runtime;

DO $$
DECLARE browser_role name;
BEGIN
  FOR browser_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.prevent_pos_cash_entry_mutation() FROM %I', browser_role);
    EXECUTE format('REVOKE ALL ON public.pos_cash_drawers, public.pos_cash_entries FROM %I', browser_role);
  END LOOP;

  IF NOT has_table_privilege('xmartmenu_runtime', 'public.pos_cash_entries', 'SELECT')
    OR NOT has_table_privilege('xmartmenu_runtime', 'public.pos_cash_entries', 'INSERT')
    OR NOT has_column_privilege('xmartmenu_runtime', 'public.pos_cash_drawers', 'expected_minor', 'UPDATE')
    OR NOT has_column_privilege('xmartmenu_runtime', 'public.orders', 'cash_collection_id', 'UPDATE')
    OR has_table_privilege('xmartmenu_runtime', 'public.pos_cash_entries', 'UPDATE,DELETE,TRUNCATE')
    OR COALESCE(has_table_privilege(to_regrole('authenticated')::oid, 'public.pos_cash_entries', 'SELECT,INSERT'), false)
    OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.orders'::regclass
      AND conname = 'orders_one_collection_method' AND convalidated)
  THEN RAISE EXCEPTION 'Cash register privileges or payment exclusion are invalid'; END IF;
END $$;
COMMIT;
