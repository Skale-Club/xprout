-- Refund cash as a separate ledger entry against the original collection.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $$ BEGIN
  IF current_database() <> 'xmartmenu' OR current_user <> 'xmartmenu_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> 'xmartmenu_owner'
  THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $$;

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS cash_refunded_minor integer NOT NULL DEFAULT 0;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.orders'::regclass AND conname='orders_cash_refunded_nonnegative') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_cash_refunded_nonnegative CHECK (cash_refunded_minor >= 0);
  END IF;
END $$;

ALTER TABLE public.pos_cash_entries ADD COLUMN IF NOT EXISTS reverses_entry_id uuid;
ALTER TABLE public.pos_cash_entries DROP CONSTRAINT IF EXISTS pos_cash_entries_kind_check;
ALTER TABLE public.pos_cash_entries DROP CONSTRAINT IF EXISTS pos_cash_entries_check;
ALTER TABLE public.pos_cash_entries ADD CONSTRAINT pos_cash_entries_kind_check
  CHECK (kind IN ('open','cash_in','cash_out','collect','close','refund'));
ALTER TABLE public.pos_cash_entries ADD CONSTRAINT pos_cash_entries_check CHECK (
  (kind = 'collect' AND order_id IS NOT NULL AND reverses_entry_id IS NULL AND amount_minor > 0
    AND received_minor IS NOT NULL AND received_minor >= amount_minor
    AND change_minor IS NOT NULL AND change_minor = received_minor - amount_minor)
  OR (kind = 'refund' AND order_id IS NOT NULL AND reverses_entry_id IS NOT NULL AND amount_minor > 0
    AND received_minor IS NULL AND change_minor IS NULL AND reason IS NOT NULL)
  OR (kind NOT IN ('collect','refund') AND order_id IS NULL AND reverses_entry_id IS NULL
    AND received_minor IS NULL AND change_minor IS NULL)
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.pos_cash_entries'::regclass AND conname='pos_cash_entries_refund_collection') THEN
    ALTER TABLE public.pos_cash_entries ADD CONSTRAINT pos_cash_entries_refund_collection
      FOREIGN KEY (reverses_entry_id, order_id) REFERENCES public.pos_cash_entries(id, order_id);
  END IF;
END $$;
DROP INDEX IF EXISTS public.pos_cash_entries_one_collection_per_order;
CREATE UNIQUE INDEX pos_cash_entries_one_collection_per_order ON public.pos_cash_entries (order_id) WHERE kind='collect';
CREATE INDEX IF NOT EXISTS pos_cash_entries_refund_history ON public.pos_cash_entries (reverses_entry_id, created_at DESC, id DESC)
  WHERE kind='refund';

-- The insert and total advance commit together. The order-row update also
-- serializes competing refunds and enforces the original tender's ceiling.
CREATE OR REPLACE FUNCTION public.record_pos_cash_refund_total()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.orders o SET cash_refunded_minor = o.cash_refunded_minor + NEW.amount_minor
    FROM public.pos_cash_entries sale
    JOIN public.pos_cash_drawers source_drawer ON source_drawer.id=sale.drawer_id
    JOIN public.pos_cash_drawers refund_drawer ON refund_drawer.id=NEW.drawer_id
    WHERE sale.id=NEW.reverses_entry_id AND sale.kind='collect' AND sale.order_id=NEW.order_id
      AND sale.tenant_id=NEW.tenant_id AND sale.location_id=NEW.location_id
      AND refund_drawer.tenant_id=NEW.tenant_id AND refund_drawer.location_id=NEW.location_id
      AND refund_drawer.closed_at IS NULL AND refund_drawer.currency=source_drawer.currency
      AND o.id=NEW.order_id AND o.tenant_id=NEW.tenant_id AND o.location_id=NEW.location_id
      AND o.cash_collection_id=sale.id AND o.cash_refunded_minor <= sale.amount_minor - NEW.amount_minor;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cash refund exceeds or does not match the original cash collection' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.record_pos_cash_refund_total() FROM PUBLIC, xmartmenu_runtime;
DROP TRIGGER IF EXISTS pos_cash_entries_update_refund_total ON public.pos_cash_entries;
CREATE TRIGGER pos_cash_entries_update_refund_total AFTER INSERT ON public.pos_cash_entries
  FOR EACH ROW WHEN (NEW.kind='refund') EXECUTE FUNCTION public.record_pos_cash_refund_total();

CREATE OR REPLACE FUNCTION public.guard_pos_cash_refund_total()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF current_user <> 'xmartmenu_owner' AND (TG_OP='UPDATE' OR NEW.cash_refunded_minor <> 0) THEN
    RAISE EXCEPTION 'Cash refund totals come from the cash ledger' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_pos_cash_refund_total() FROM PUBLIC, xmartmenu_runtime;
DROP TRIGGER IF EXISTS orders_cash_refund_total_from_ledger ON public.orders;
CREATE TRIGGER orders_cash_refund_total_from_ledger BEFORE UPDATE OF cash_refunded_minor ON public.orders
  FOR EACH ROW WHEN (OLD.cash_refunded_minor IS DISTINCT FROM NEW.cash_refunded_minor) EXECUTE FUNCTION public.guard_pos_cash_refund_total();
DROP TRIGGER IF EXISTS orders_cash_refund_total_starts_zero ON public.orders;
CREATE TRIGGER orders_cash_refund_total_starts_zero BEFORE INSERT ON public.orders
  FOR EACH ROW WHEN (NEW.cash_refunded_minor <> 0) EXECUTE FUNCTION public.guard_pos_cash_refund_total();

GRANT SELECT (cash_refunded_minor) ON public.orders TO xmartmenu_runtime;
DO $$
DECLARE browser_role name;
BEGIN
  FOR browser_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.record_pos_cash_refund_total() FROM %I', browser_role);
    EXECUTE format('REVOKE ALL ON FUNCTION public.guard_pos_cash_refund_total() FROM %I', browser_role);
  END LOOP;

  IF NOT has_column_privilege('xmartmenu_runtime','public.orders','cash_refunded_minor','SELECT')
    OR NOT has_column_privilege('xmartmenu_runtime','public.pos_cash_entries','reverses_entry_id','INSERT')
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.pos_cash_entries'::regclass
      AND tgname='pos_cash_entries_update_refund_total' AND tgenabled='O')
  THEN RAISE EXCEPTION 'Cash refund validation is unavailable'; END IF;
END $$;
COMMIT;
