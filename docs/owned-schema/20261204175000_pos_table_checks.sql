-- Table checks retain one running balance across order rounds and drawer shifts.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $$ BEGIN
  IF current_database() <> 'xmartmenu' OR current_user <> 'xmartmenu_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> 'xmartmenu_owner'
  THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.pos_table_checks (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  location_id uuid NOT NULL,
  table_id uuid NOT NULL,
  opened_table_id uuid NOT NULL,
  previous_table_id uuid,
  table_name text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  minor_unit_digits smallint NOT NULL CHECK (minor_unit_digits BETWEEN 0 AND 4),
  token text NOT NULL UNIQUE CHECK (token ~ '^[A-Za-z0-9_-]{32}$'),
  opened_by uuid NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  open_key text NOT NULL CHECK (open_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  closed_by uuid,
  closed_at timestamptz,
  UNIQUE (id, tenant_id, location_id),
  UNIQUE (tenant_id, location_id, open_key),
  FOREIGN KEY (location_id, tenant_id) REFERENCES public.locations(id, tenant_id),
  CHECK ((closed_by IS NULL) = (closed_at IS NULL) AND (closed_at IS NULL OR closed_at >= opened_at))
);

CREATE UNIQUE INDEX IF NOT EXISTS pos_table_checks_one_open_per_table
  ON public.pos_table_checks (tenant_id, table_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS pos_table_checks_open_location
  ON public.pos_table_checks (tenant_id, location_id, opened_at, id) WHERE closed_at IS NULL;

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS pos_table_check_id uuid;
ALTER TABLE public.pos_cash_entries ADD COLUMN IF NOT EXISTS table_check_id uuid;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.orders'::regclass AND conname='orders_pos_table_check_fk') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_pos_table_check_fk FOREIGN KEY (pos_table_check_id,tenant_id,location_id)
      REFERENCES public.pos_table_checks(id,tenant_id,location_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.orders'::regclass AND conname='orders_pos_table_check_payment') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_pos_table_check_payment CHECK (pos_table_check_id IS NULL OR (
      tenant_id IS NOT NULL AND location_id IS NOT NULL AND cash_collection_id IS NULL
      AND payment_intent_id IS NULL AND payment_confirmed_at IS NULL
      AND status IS NOT NULL AND status NOT IN ('awaiting_payment','paid','payment_failed')));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.pos_cash_entries'::regclass AND conname='pos_cash_entries_table_check_fk') THEN
    ALTER TABLE public.pos_cash_entries ADD CONSTRAINT pos_cash_entries_table_check_fk FOREIGN KEY (table_check_id,tenant_id,location_id)
      REFERENCES public.pos_table_checks(id,tenant_id,location_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS orders_pos_table_check_idx ON public.orders (pos_table_check_id) WHERE pos_table_check_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS pos_cash_entries_table_check_idx ON public.pos_cash_entries (table_check_id) WHERE kind='check_collect';

ALTER TABLE public.pos_cash_entries DROP CONSTRAINT IF EXISTS pos_cash_entries_kind_check;
ALTER TABLE public.pos_cash_entries DROP CONSTRAINT IF EXISTS pos_cash_entries_check;
ALTER TABLE public.pos_cash_entries ADD CONSTRAINT pos_cash_entries_kind_check
  CHECK (kind IN ('open','cash_in','cash_out','collect','close','refund','check_collect'));
ALTER TABLE public.pos_cash_entries ADD CONSTRAINT pos_cash_entries_check CHECK (
  (kind IN ('collect','check_collect') AND reverses_entry_id IS NULL AND amount_minor > 0
    AND received_minor IS NOT NULL AND received_minor >= amount_minor
    AND change_minor IS NOT NULL AND change_minor = received_minor - amount_minor
    AND ((kind='collect' AND order_id IS NOT NULL AND table_check_id IS NULL)
      OR (kind='check_collect' AND table_check_id IS NOT NULL AND order_id IS NULL)))
  OR (kind='refund' AND order_id IS NOT NULL AND table_check_id IS NULL AND reverses_entry_id IS NOT NULL AND amount_minor > 0
    AND received_minor IS NULL AND change_minor IS NULL AND reason IS NOT NULL)
  OR (kind NOT IN ('collect','check_collect','refund') AND order_id IS NULL AND table_check_id IS NULL AND reverses_entry_id IS NULL
    AND received_minor IS NULL AND change_minor IS NULL)
);

CREATE OR REPLACE FUNCTION public.pos_table_check_amounts(check_id uuid, check_tenant_id uuid, check_location_id uuid)
RETURNS TABLE(total_minor numeric, paid_minor numeric) LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT COALESCE((SELECT SUM(o.total) * power(10::numeric,c.minor_unit_digits) FROM public.orders o
      WHERE o.pos_table_check_id=c.id AND o.tenant_id=c.tenant_id AND o.location_id=c.location_id
        AND o.status IS DISTINCT FROM 'cancelled'),0),
    COALESCE((SELECT SUM(e.amount_minor) FROM public.pos_cash_entries e
      WHERE e.table_check_id=c.id AND e.tenant_id=c.tenant_id AND e.location_id=c.location_id AND e.kind='check_collect'),0)
  FROM public.pos_table_checks c WHERE c.id=check_id AND c.tenant_id=check_tenant_id AND c.location_id=check_location_id
$$;

CREATE OR REPLACE FUNCTION public.guard_pos_table_check()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE amounts record;
BEGIN
  IF TG_OP='INSERT' THEN
    PERFORM r.id FROM public.restaurant_tables r
      JOIN public.locations l ON l.id=r.location_id AND l.tenant_id=r.tenant_id AND l.is_active
      JOIN public.tenants t ON t.id=r.tenant_id AND t.is_active
      WHERE r.id=NEW.table_id AND r.tenant_id=NEW.tenant_id AND r.location_id=NEW.location_id AND r.is_active
      FOR UPDATE OF r FOR SHARE OF l;
    IF NOT FOUND OR NEW.closed_at IS NOT NULL OR NEW.opened_table_id IS DISTINCT FROM NEW.table_id THEN
      RAISE EXCEPTION 'A check must open for an active table at its assigned location' USING ERRCODE='23514';
    END IF;
  ELSE
    IF OLD.closed_at IS NOT NULL OR NEW.closed_at IS NULL THEN
      RAISE EXCEPTION 'A table check can only be closed once' USING ERRCODE='23514';
    END IF;
    SELECT * INTO amounts FROM public.pos_table_check_amounts(OLD.id,OLD.tenant_id,OLD.location_id);
    IF amounts.total_minor IS DISTINCT FROM amounts.paid_minor THEN
      RAISE EXCEPTION 'A table check must be settled before closing' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS pos_table_checks_open_guard ON public.pos_table_checks;
CREATE TRIGGER pos_table_checks_open_guard BEFORE INSERT ON public.pos_table_checks
  FOR EACH ROW EXECUTE FUNCTION public.guard_pos_table_check();
DROP TRIGGER IF EXISTS pos_table_checks_close_guard ON public.pos_table_checks;
CREATE TRIGGER pos_table_checks_close_guard BEFORE UPDATE OF closed_at,closed_by ON public.pos_table_checks
  FOR EACH ROW EXECUTE FUNCTION public.guard_pos_table_check();

-- Keep open checks reachable. Historical check and round names survive normal table deletion.
CREATE OR REPLACE FUNCTION public.guard_pos_table_check_catalog()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' OR ROW(OLD.tenant_id,OLD.location_id,OLD.is_active) IS DISTINCT FROM ROW(NEW.tenant_id,NEW.location_id,NEW.is_active) THEN
    IF EXISTS (SELECT 1 FROM public.pos_table_checks c WHERE c.tenant_id=OLD.tenant_id AND c.table_id=OLD.id AND c.closed_at IS NULL) THEN
      RAISE EXCEPTION 'Close or transfer the active check before editing this table assignment' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS restaurant_tables_pos_check_catalog_guard ON public.restaurant_tables;
CREATE TRIGGER restaurant_tables_pos_check_catalog_guard BEFORE DELETE OR UPDATE OF tenant_id,location_id,is_active ON public.restaurant_tables
  FOR EACH ROW EXECUTE FUNCTION public.guard_pos_table_check_catalog();

CREATE OR REPLACE FUNCTION public.move_pos_table_check(check_id uuid,check_tenant_id uuid,check_location_id uuid,
  source_table_id uuid,destination_table_id uuid,next_token text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE current_check record; destination_name text;
BEGIN
  -- Catalog rows are acquired in a stable order before the check, as in order submission.
  PERFORM r.id FROM public.restaurant_tables r WHERE r.tenant_id=check_tenant_id AND r.location_id=check_location_id
    AND r.id=ANY(ARRAY[source_table_id,destination_table_id]) ORDER BY r.id FOR UPDATE;
  SELECT r.name INTO destination_name FROM public.restaurant_tables r
    JOIN public.locations l ON l.id=r.location_id AND l.tenant_id=r.tenant_id AND l.is_active
    JOIN public.tenants t ON t.id=r.tenant_id AND t.is_active
    WHERE r.id=destination_table_id AND r.tenant_id=check_tenant_id AND r.location_id=check_location_id AND r.is_active FOR SHARE OF l;
  IF NOT FOUND THEN RETURN 'destination_missing'; END IF;

  SELECT c.table_id,c.previous_table_id,c.closed_at INTO current_check FROM public.pos_table_checks c
    WHERE c.id=check_id AND c.tenant_id=check_tenant_id AND c.location_id=check_location_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'check_missing'; END IF;
  IF current_check.closed_at IS NOT NULL THEN RETURN 'closed'; END IF;
  IF current_check.table_id=destination_table_id AND current_check.previous_table_id=source_table_id THEN RETURN 'moved'; END IF;
  IF current_check.table_id IS DISTINCT FROM source_table_id THEN RETURN 'source_changed'; END IF;
  IF EXISTS (SELECT 1 FROM public.pos_table_checks c WHERE c.tenant_id=check_tenant_id AND c.table_id=destination_table_id AND c.closed_at IS NULL) THEN
    RETURN 'destination_occupied';
  END IF;

  UPDATE public.pos_table_checks c SET table_id=destination_table_id,previous_table_id=source_table_id,table_name=destination_name,token=next_token
    WHERE c.id=check_id AND c.tenant_id=check_tenant_id AND c.location_id=check_location_id;
  RETURN 'moved';
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_pos_table_check_order()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE current_check record; amount numeric;
  attaching boolean;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.pos_table_check_id IS NOT NULL THEN
      RAISE EXCEPTION 'Table check rounds are retained' USING ERRCODE='23514';
    END IF;
    RETURN OLD;
  END IF;

  attaching := TG_OP='INSERT' OR OLD.pos_table_check_id IS NULL;
  IF NOT attaching THEN
    IF ROW(OLD.pos_table_check_id,OLD.tenant_id,OLD.location_id,OLD.currency,OLD.total)
      IS DISTINCT FROM ROW(NEW.pos_table_check_id,NEW.tenant_id,NEW.location_id,NEW.currency,NEW.total)
      OR (OLD.table_id IS DISTINCT FROM NEW.table_id AND (NEW.table_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM public.restaurant_tables r WHERE r.id=OLD.table_id))) THEN
      RAISE EXCEPTION 'Table check round association and price are immutable' USING ERRCODE='23514';
    END IF;
    IF (OLD.status='cancelled') IS NOT DISTINCT FROM (NEW.status='cancelled') THEN RETURN NEW; END IF;
  ELSIF NEW.pos_table_check_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF attaching THEN
    PERFORM r.id FROM public.restaurant_tables r JOIN public.locations l ON l.id=r.location_id AND l.tenant_id=r.tenant_id
      WHERE r.id=NEW.table_id AND r.tenant_id=NEW.tenant_id AND r.location_id=NEW.location_id AND r.is_active AND l.is_active
      FOR SHARE OF r,l;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'The check table is no longer active at this location' USING ERRCODE='23514';
    END IF;
  END IF;

  SELECT c.id,c.table_id,c.closed_at,c.currency,c.minor_unit_digits INTO current_check
    FROM public.pos_table_checks c WHERE c.id=NEW.pos_table_check_id AND c.tenant_id=NEW.tenant_id
      AND c.location_id=NEW.location_id FOR UPDATE;
  IF NOT FOUND OR current_check.closed_at IS NOT NULL OR (attaching AND current_check.table_id IS DISTINCT FROM NEW.table_id) THEN
    RAISE EXCEPTION 'An order round requires an open table check at its table' USING ERRCODE='23514';
  END IF;

  IF NOT attaching THEN
    IF EXISTS (SELECT 1 FROM public.pos_table_check_amounts(current_check.id,NEW.tenant_id,NEW.location_id) a WHERE a.paid_minor > 0) THEN
      RAISE EXCEPTION 'A settled table check round cannot change cancellation state' USING ERRCODE='23514';
    END IF;
  ELSE
    amount := NEW.total * power(10::numeric,current_check.minor_unit_digits);
    IF upper(NEW.currency) IS DISTINCT FROM current_check.currency OR amount IS NULL OR amount < 0
      OR amount > 2147483647 OR trunc(amount) <> amount THEN
      RAISE EXCEPTION 'The order round has invalid payment terms for this table check' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS orders_pos_table_check_guard ON public.orders;
CREATE TRIGGER orders_pos_table_check_guard BEFORE INSERT OR DELETE OR UPDATE OF pos_table_check_id,tenant_id,location_id,table_id,currency,total,status
  ON public.orders FOR EACH ROW EXECUTE FUNCTION public.guard_pos_table_check_order();

CREATE OR REPLACE FUNCTION public.guard_pos_check_cash_collection()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE check_currency text; amounts record;
BEGIN
  SELECT c.currency INTO check_currency FROM public.pos_table_checks c
    WHERE c.id=NEW.table_check_id AND c.tenant_id=NEW.tenant_id AND c.location_id=NEW.location_id AND c.closed_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.pos_cash_drawers d WHERE d.id=NEW.drawer_id AND d.tenant_id=NEW.tenant_id
      AND d.location_id=NEW.location_id AND d.closed_at IS NULL AND d.currency=check_currency) THEN
    RAISE EXCEPTION 'Table check collection requires an open matching cash drawer and table check' USING ERRCODE='23514';
  END IF;
  SELECT * INTO amounts FROM public.pos_table_check_amounts(NEW.table_check_id,NEW.tenant_id,NEW.location_id);
  IF NEW.amount_minor > amounts.total_minor - amounts.paid_minor THEN
    RAISE EXCEPTION 'Table check collection exceeds the outstanding balance' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS pos_cash_entries_check_collect_guard ON public.pos_cash_entries;
CREATE TRIGGER pos_cash_entries_check_collect_guard BEFORE INSERT ON public.pos_cash_entries
  FOR EACH ROW WHEN (NEW.kind='check_collect') EXECUTE FUNCTION public.guard_pos_check_cash_collection();

ALTER TABLE public.pos_table_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_table_checks FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_pos_table_check(), public.guard_pos_table_check_order(), public.guard_pos_check_cash_collection(),
  public.guard_pos_table_check_catalog(), public.pos_table_check_amounts(uuid,uuid,uuid),
  public.move_pos_table_check(uuid,uuid,uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_table_check_amounts(uuid,uuid,uuid),
  public.move_pos_table_check(uuid,uuid,uuid,uuid,uuid,text) TO xmartmenu_runtime;
GRANT SELECT, INSERT ON public.pos_table_checks TO xmartmenu_runtime;
GRANT UPDATE (closed_at,closed_by) ON public.pos_table_checks TO xmartmenu_runtime;
GRANT SELECT (pos_table_check_id), UPDATE (pos_table_check_id) ON public.orders TO xmartmenu_runtime;

DO $$
DECLARE browser_role name;
BEGIN
  FOR browser_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON public.pos_table_checks FROM %I', browser_role);
    EXECUTE format('REVOKE ALL ON FUNCTION public.guard_pos_table_check(), public.guard_pos_table_check_order(), public.guard_pos_check_cash_collection(),
      public.guard_pos_table_check_catalog(), public.pos_table_check_amounts(uuid,uuid,uuid),
      public.move_pos_table_check(uuid,uuid,uuid,uuid,uuid,text) FROM %I', browser_role);
  END LOOP;

  IF NOT has_column_privilege('xmartmenu_runtime','public.orders','pos_table_check_id','UPDATE')
    OR NOT has_column_privilege('xmartmenu_runtime','public.pos_cash_entries','table_check_id','INSERT')
    OR NOT has_column_privilege('xmartmenu_runtime','public.pos_table_checks','closed_at','UPDATE')
    OR NOT has_column_privilege('xmartmenu_runtime','public.pos_table_checks','token','SELECT')
    OR has_column_privilege('xmartmenu_runtime','public.pos_table_checks','token','UPDATE')
    OR COALESCE(has_table_privilege(to_regrole('anon')::oid,'public.pos_table_checks','SELECT,INSERT,UPDATE,DELETE'), false)
    OR COALESCE(has_table_privilege(to_regrole('authenticated')::oid,'public.pos_table_checks','SELECT,INSERT,UPDATE,DELETE'), false)
  THEN RAISE EXCEPTION 'Table check privileges are invalid'; END IF;
END $$;
COMMIT;
