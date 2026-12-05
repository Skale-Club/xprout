-- Apply after the table check refund migration. Keep unit receipts in the owned cash ledger.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $$ BEGIN
  IF current_database() <> 'xmartmenu' OR current_user <> 'xmartmenu_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> 'xmartmenu_owner'
  THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.pos_cash_check_item_allocations (
  payment_entry_id uuid NOT NULL REFERENCES public.pos_cash_entries(id),
  check_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  location_id uuid NOT NULL,
  order_item_id uuid NOT NULL REFERENCES public.order_items(id),
  unit_number integer NOT NULL CHECK (unit_number BETWEEN 1 AND 500),
  amount_minor integer NOT NULL CHECK (amount_minor >= 0),
  PRIMARY KEY (payment_entry_id, order_item_id, unit_number),
  FOREIGN KEY (check_id,tenant_id,location_id) REFERENCES public.pos_table_checks(id,tenant_id,location_id)
);
CREATE INDEX IF NOT EXISTS pos_cash_check_item_allocations_check_unit
  ON public.pos_cash_check_item_allocations (check_id,order_item_id,unit_number);

ALTER TABLE public.pos_cash_check_item_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_cash_check_item_allocations FROM PUBLIC, xmartmenu_runtime;
GRANT SELECT ON public.pos_cash_check_item_allocations TO xmartmenu_runtime;
DROP TRIGGER IF EXISTS pos_cash_check_item_allocations_append_only ON public.pos_cash_check_item_allocations;
CREATE TRIGGER pos_cash_check_item_allocations_append_only
  BEFORE UPDATE OR DELETE ON public.pos_cash_check_item_allocations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_pos_cash_entry_mutation();

ALTER TABLE public.pos_cash_entries DROP CONSTRAINT IF EXISTS pos_cash_entries_check_item_units_shape;
ALTER TABLE public.pos_cash_entries ADD CONSTRAINT pos_cash_entries_check_item_units_shape CHECK (
  (response #> '{entry,itemUnits}') IS NULL OR (
    kind='check_collect' AND CASE WHEN jsonb_typeof(response #> '{entry,itemUnits}')='array'
      THEN jsonb_array_length(response #> '{entry,itemUnits}') BETWEEN 1 AND 100 ELSE false END
  )
);

CREATE OR REPLACE FUNCTION public.pos_check_item_split_units(p_tenant_id uuid,p_location_id uuid,p_check_id uuid)
RETURNS TABLE(disabled_reason text,item_id uuid,item_name text,unit_number integer,amount_minor integer,paid boolean)
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  WITH target AS (
    SELECT c.id,c.minor_unit_digits FROM public.pos_table_checks c
      WHERE c.id=p_check_id AND c.tenant_id=p_tenant_id AND c.location_id=p_location_id AND c.closed_at IS NULL
  ), item_lines AS MATERIALIZED (
    SELECT o.id AS order_id,o.total * power(10::numeric,c.minor_unit_digits) AS order_minor,
      i.id AS item_id,i.product_name,i.quantity,i.unit_price
    FROM target c JOIN public.orders o ON o.pos_table_check_id=c.id
      AND o.tenant_id=p_tenant_id AND o.location_id=p_location_id AND o.status IS DISTINCT FROM 'cancelled'
    LEFT JOIN public.order_items i ON i.order_id=o.id
    LIMIT 501
  ), source_state AS (
    SELECT CASE
      WHEN NOT EXISTS (SELECT 1 FROM target) THEN 'capacity'
      WHEN EXISTS (
        SELECT 1 FROM public.pos_cash_entries original
        WHERE original.table_check_id=p_check_id AND original.tenant_id=p_tenant_id AND original.location_id=p_location_id
          AND original.kind='check_collect' AND (original.response #> '{entry,itemUnits}') IS NULL
          AND original.amount_minor > COALESCE((
            SELECT SUM(r.amount_minor) FROM public.pos_cash_entries r
            WHERE r.reverses_entry_id=original.id AND r.kind='check_refund'
              AND r.table_check_id=p_check_id AND r.tenant_id=p_tenant_id AND r.location_id=p_location_id
          ),0)
      ) THEN 'unallocated'
      WHEN (SELECT count(*) > 500 OR sum(l.quantity) > 500 OR bool_or(
        l.order_minor IS NULL OR l.order_minor < 0 OR l.order_minor > 2147483647 OR l.order_minor <> trunc(l.order_minor)
        OR (l.item_id IS NULL AND l.order_minor <> 0)
        OR (l.item_id IS NOT NULL AND (l.quantity IS NULL OR l.quantity NOT BETWEEN 1 AND 500
          OR l.product_name IS NULL OR l.unit_price IS NULL OR l.unit_price < 0 OR l.unit_price::text IN ('NaN','Infinity','-Infinity')))
      ) FROM item_lines l) THEN 'capacity'
    END AS reason
  ), valid_lines AS MATERIALIZED (
    SELECT l.* FROM source_state s JOIN item_lines l ON s.reason IS NULL AND l.item_id IS NOT NULL
  ), weighted_units AS (
    SELECT l.order_id,l.item_id,l.product_name,l.order_minor,l.unit_price,g.unit_number
    FROM valid_lines l
    CROSS JOIN LATERAL generate_series(1,l.quantity) AS g(unit_number)
  ), weights AS (
    SELECT u.*,CASE WHEN sum(u.unit_price) OVER (PARTITION BY u.order_id)=0 THEN 1 ELSE u.unit_price END AS weight
    FROM weighted_units u
  ), denominators AS (
    SELECT w.*,sum(w.weight) OVER (PARTITION BY w.order_id) AS weight_sum FROM weights w
  ), shares AS (
    SELECT d.*,div(d.order_minor*d.weight,d.weight_sum) AS floor_minor,
      mod(d.order_minor*d.weight,d.weight_sum) AS fractional_remainder
    FROM denominators d
  ), ranked AS (
    SELECT s.*,s.order_minor - sum(s.floor_minor) OVER (PARTITION BY s.order_id) AS extra_minor,
      row_number() OVER (PARTITION BY s.order_id ORDER BY s.fractional_remainder DESC,s.item_id,s.unit_number) AS remainder_rank
    FROM shares s
  ), amounts AS MATERIALIZED (
    SELECT r.item_id,r.product_name,r.unit_number,
      (r.floor_minor + CASE WHEN r.remainder_rank <= r.extra_minor THEN 1 ELSE 0 END)::integer AS amount_minor
    FROM ranked r
  ), active_allocations AS MATERIALIZED (
    SELECT a.order_item_id,a.unit_number,a.amount_minor
    FROM public.pos_cash_check_item_allocations a
    JOIN public.pos_cash_entries original ON original.id=a.payment_entry_id
    WHERE a.check_id=p_check_id AND a.tenant_id=p_tenant_id AND a.location_id=p_location_id
      AND NOT EXISTS (
        SELECT 1 FROM public.pos_cash_entries r WHERE r.reverses_entry_id=original.id AND r.kind='check_refund'
          AND r.table_check_id=p_check_id AND r.tenant_id=p_tenant_id AND r.location_id=p_location_id
          AND r.amount_minor=original.amount_minor
      )
  ), state AS (
    SELECT COALESCE(s.reason,CASE WHEN EXISTS (
      SELECT 1 FROM active_allocations a LEFT JOIN amounts u ON u.item_id=a.order_item_id AND u.unit_number=a.unit_number
      WHERE a.amount_minor IS DISTINCT FROM u.amount_minor
    ) THEN 'capacity' END) AS reason
    FROM source_state s
  )
  SELECT s.reason,u.item_id,u.product_name,u.unit_number,u.amount_minor,a.order_item_id IS NOT NULL
  FROM state s
  LEFT JOIN amounts u ON s.reason IS NULL
  LEFT JOIN active_allocations a ON a.order_item_id=u.item_id AND a.unit_number=u.unit_number
  ORDER BY u.item_id,u.unit_number
$$;

-- All tenders serialize on the check. Writing the revision also rejects stale
-- repeatable-read writers before they can allocate a unit someone else just paid.
CREATE OR REPLACE FUNCTION public.lock_pos_check_item_collection()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.pos_table_checks c SET cash_refund_revision=c.cash_refund_revision+1
    WHERE c.id=NEW.table_check_id AND c.tenant_id=NEW.tenant_id AND c.location_id=NEW.location_id AND c.closed_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Check collection requires an open check' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS pos_cash_entries_check_amount_lock ON public.pos_cash_entries;
CREATE TRIGGER pos_cash_entries_check_amount_lock BEFORE INSERT ON public.pos_cash_entries
  FOR EACH ROW WHEN (NEW.kind='check_collect') EXECUTE FUNCTION public.lock_pos_check_item_collection();

-- The existing refund trigger locks and validates the source before this guard.
CREATE OR REPLACE FUNCTION public.guard_pos_check_item_refund_amount()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.pos_cash_entries original
    WHERE original.id=NEW.reverses_entry_id AND original.table_check_id=NEW.table_check_id
      AND original.tenant_id=NEW.tenant_id AND original.location_id=NEW.location_id AND original.kind='check_collect'
      AND jsonb_typeof(original.response #> '{entry,itemUnits}')='array' AND NEW.amount_minor<>original.amount_minor
  ) THEN
    RAISE EXCEPTION 'Item payment refunds must be for the full receipt amount' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS pos_cash_entries_check_refund_item_full_amount ON public.pos_cash_entries;
CREATE TRIGGER pos_cash_entries_check_refund_item_full_amount BEFORE INSERT ON public.pos_cash_entries
  FOR EACH ROW WHEN (NEW.kind='check_refund') EXECUTE FUNCTION public.guard_pos_check_item_refund_amount();

-- Runtime can append through this function. It must match the receipt and
-- find each requested unit unpaid at its current server-calculated amount.
CREATE OR REPLACE FUNCTION public.record_pos_check_item_split(
  p_tenant_id uuid,p_location_id uuid,p_check_id uuid,p_payment_entry_id uuid,p_units jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE receipt_units jsonb; receipt_amount integer; inserted_count integer; selected_amount bigint;
BEGIN
  SELECT e.response #> '{entry,itemUnits}',e.amount_minor INTO receipt_units,receipt_amount
    FROM public.pos_cash_entries e WHERE e.id=p_payment_entry_id AND e.tenant_id=p_tenant_id AND e.location_id=p_location_id
      AND e.table_check_id=p_check_id AND e.kind='check_collect';
  IF receipt_units IS NULL OR receipt_units IS DISTINCT FROM p_units THEN
    RAISE EXCEPTION 'Item split does not match the cash receipt' USING ERRCODE='23514';
  END IF;

  WITH inserted AS (
    INSERT INTO public.pos_cash_check_item_allocations
      (payment_entry_id,check_id,tenant_id,location_id,order_item_id,unit_number,amount_minor)
    SELECT p_payment_entry_id,p_check_id,p_tenant_id,p_location_id,u.item_id,u.unit_number,u.amount_minor
    FROM jsonb_to_recordset(p_units) AS s("itemId" uuid,unit integer,"amountMinor" integer)
    JOIN public.pos_check_item_split_units(p_tenant_id,p_location_id,p_check_id) u
      ON u.item_id=s."itemId" AND u.unit_number=s.unit AND u.amount_minor=s."amountMinor" AND NOT u.paid
    RETURNING amount_minor
  )
  SELECT count(*),sum(amount_minor) INTO inserted_count,selected_amount FROM inserted;

  IF inserted_count<>jsonb_array_length(receipt_units) OR selected_amount IS DISTINCT FROM receipt_amount::bigint THEN
    RAISE EXCEPTION 'Item split includes an unavailable or incorrectly priced unit' USING ERRCODE='23514';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_pos_check_item_split()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE recorded_units jsonb; recorded_amount bigint;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('itemId',a.order_item_id,'unit',a.unit_number,'amountMinor',a.amount_minor)
      ORDER BY a.order_item_id,a.unit_number),sum(a.amount_minor) INTO recorded_units,recorded_amount
    FROM public.pos_cash_check_item_allocations a WHERE a.payment_entry_id=NEW.id
      AND a.check_id=NEW.table_check_id AND a.tenant_id=NEW.tenant_id AND a.location_id=NEW.location_id;
  IF recorded_units IS DISTINCT FROM (NEW.response #> '{entry,itemUnits}') OR recorded_amount IS DISTINCT FROM NEW.amount_minor::bigint THEN
    RAISE EXCEPTION 'Item split allocations must match the cash receipt' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS pos_cash_entries_check_item_split_reconcile ON public.pos_cash_entries;
CREATE CONSTRAINT TRIGGER pos_cash_entries_check_item_split_reconcile AFTER INSERT ON public.pos_cash_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((NEW.response #> '{entry,itemUnits}') IS NOT NULL)
  EXECUTE FUNCTION public.reconcile_pos_check_item_split();

REVOKE ALL ON FUNCTION public.pos_check_item_split_units(uuid,uuid,uuid),
  public.record_pos_check_item_split(uuid,uuid,uuid,uuid,jsonb), public.lock_pos_check_item_collection(),
  public.guard_pos_check_item_refund_amount(), public.reconcile_pos_check_item_split() FROM PUBLIC, xmartmenu_runtime;
GRANT EXECUTE ON FUNCTION public.pos_check_item_split_units(uuid,uuid,uuid),
  public.record_pos_check_item_split(uuid,uuid,uuid,uuid,jsonb) TO xmartmenu_runtime;

DO $$
DECLARE browser_role name;
BEGIN
  FOR browser_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON public.pos_cash_check_item_allocations FROM %I', browser_role);
    EXECUTE format('REVOKE ALL ON FUNCTION public.pos_check_item_split_units(uuid,uuid,uuid),
      public.record_pos_check_item_split(uuid,uuid,uuid,uuid,jsonb), public.lock_pos_check_item_collection(),
      public.guard_pos_check_item_refund_amount(), public.reconcile_pos_check_item_split() FROM %I', browser_role);
  END LOOP;

  IF NOT has_table_privilege('xmartmenu_runtime','public.pos_cash_check_item_allocations','SELECT')
    OR has_table_privilege('xmartmenu_runtime','public.pos_cash_check_item_allocations','INSERT,UPDATE,DELETE,TRUNCATE')
    OR COALESCE(has_table_privilege(to_regrole('anon')::oid,'public.pos_cash_check_item_allocations','SELECT,INSERT,UPDATE,DELETE'), false)
    OR COALESCE(has_table_privilege(to_regrole('authenticated')::oid,'public.pos_cash_check_item_allocations','SELECT,INSERT,UPDATE,DELETE'), false)
    OR NOT has_function_privilege('xmartmenu_runtime','public.record_pos_check_item_split(uuid,uuid,uuid,uuid,jsonb)','EXECUTE')
    OR COALESCE(has_function_privilege(to_regrole('authenticated')::oid,'public.record_pos_check_item_split(uuid,uuid,uuid,uuid,jsonb)','EXECUTE'), false)
  THEN RAISE EXCEPTION 'Table check item allocation privileges are invalid'; END IF;
END $$;

COMMIT;
