-- Refund a recorded table-check payment while its check is still open.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $$ BEGIN
  IF current_database() <> 'xmartmenu' OR current_user <> 'xmartmenu_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> 'xmartmenu_owner'
  THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $$;

ALTER TABLE public.pos_table_checks ADD COLUMN IF NOT EXISTS cash_refund_revision bigint NOT NULL DEFAULT 0;

ALTER TABLE public.pos_cash_entries DROP CONSTRAINT IF EXISTS pos_cash_entries_kind_check;
ALTER TABLE public.pos_cash_entries DROP CONSTRAINT IF EXISTS pos_cash_entries_check;
ALTER TABLE public.pos_cash_entries ADD CONSTRAINT pos_cash_entries_kind_check
  CHECK (kind IN ('open','cash_in','cash_out','collect','close','refund','check_collect','check_refund'));
ALTER TABLE public.pos_cash_entries ADD CONSTRAINT pos_cash_entries_check CHECK (
  (kind IN ('collect','check_collect') AND reverses_entry_id IS NULL AND amount_minor > 0
    AND received_minor IS NOT NULL AND received_minor >= amount_minor
    AND change_minor IS NOT NULL AND change_minor = received_minor - amount_minor
    AND ((kind='collect' AND order_id IS NOT NULL AND table_check_id IS NULL)
      OR (kind='check_collect' AND table_check_id IS NOT NULL AND order_id IS NULL)))
  OR (kind IN ('refund','check_refund') AND reverses_entry_id IS NOT NULL AND amount_minor > 0
    AND received_minor IS NULL AND change_minor IS NULL AND reason IS NOT NULL
    AND ((kind='refund' AND order_id IS NOT NULL AND table_check_id IS NULL)
      OR (kind='check_refund' AND table_check_id IS NOT NULL AND order_id IS NULL AND reason ~ '[^[:space:]]')))
  OR (kind NOT IN ('collect','check_collect','refund','check_refund') AND order_id IS NULL AND table_check_id IS NULL AND reverses_entry_id IS NULL
    AND received_minor IS NULL AND change_minor IS NULL)
);

CREATE INDEX IF NOT EXISTS pos_cash_entries_check_refund_balance
  ON public.pos_cash_entries (table_check_id) WHERE kind='check_refund';
CREATE INDEX IF NOT EXISTS pos_cash_entries_check_refund_history
  ON public.pos_cash_entries (reverses_entry_id) WHERE kind='check_refund';

CREATE OR REPLACE FUNCTION public.pos_table_check_amounts(check_id uuid, check_tenant_id uuid, check_location_id uuid)
RETURNS TABLE(total_minor numeric, paid_minor numeric) LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT COALESCE((SELECT SUM(o.total) * power(10::numeric,c.minor_unit_digits) FROM public.orders o
      WHERE o.pos_table_check_id=c.id AND o.tenant_id=c.tenant_id AND o.location_id=c.location_id
        AND o.status IS DISTINCT FROM 'cancelled'),0),
    COALESCE((SELECT SUM(e.amount_minor) FROM public.pos_cash_entries e
      WHERE e.table_check_id=c.id AND e.tenant_id=c.tenant_id AND e.location_id=c.location_id AND e.kind='check_collect'),0)
    - COALESCE((SELECT SUM(e.amount_minor) FROM public.pos_cash_entries e
      WHERE e.table_check_id=c.id AND e.tenant_id=c.tenant_id AND e.location_id=c.location_id AND e.kind='check_refund'),0)
  FROM public.pos_table_checks c WHERE c.id=check_id AND c.tenant_id=check_tenant_id AND c.location_id=check_location_id
$$;

CREATE OR REPLACE FUNCTION public.guard_pos_check_cash_refund()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE check_currency text; collected_minor integer; refunded_minor bigint;
BEGIN
  -- Changing the locked row makes concurrent refunds conflict under repeatable-read snapshots too.
  UPDATE public.pos_table_checks c SET cash_refund_revision=c.cash_refund_revision+1
    WHERE c.id=NEW.table_check_id AND c.tenant_id=NEW.tenant_id AND c.location_id=NEW.location_id AND c.closed_at IS NULL
    RETURNING c.currency INTO check_currency;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table check refunds require an open check' USING ERRCODE='23514';
  END IF;

  PERFORM d.id FROM public.pos_cash_drawers d WHERE d.id=NEW.drawer_id AND d.tenant_id=NEW.tenant_id
    AND d.location_id=NEW.location_id AND d.closed_at IS NULL AND d.currency=check_currency FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table check refunds require an open matching cash drawer' USING ERRCODE='23514';
  END IF;

  SELECT sale.amount_minor INTO collected_minor FROM public.pos_cash_entries sale
    JOIN public.pos_cash_drawers source ON source.id=sale.drawer_id AND source.tenant_id=sale.tenant_id AND source.location_id=sale.location_id
    WHERE sale.id=NEW.reverses_entry_id AND sale.kind='check_collect' AND sale.tenant_id=NEW.tenant_id
      AND sale.location_id=NEW.location_id AND sale.table_check_id=NEW.table_check_id AND source.currency=check_currency;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table check refund must match an original check collection' USING ERRCODE='23514';
  END IF;

  SELECT COALESCE(SUM(e.amount_minor),0) INTO refunded_minor FROM public.pos_cash_entries e
    WHERE e.reverses_entry_id=NEW.reverses_entry_id AND e.tenant_id=NEW.tenant_id AND e.location_id=NEW.location_id
      AND e.table_check_id=NEW.table_check_id AND e.kind='check_refund';
  IF NEW.amount_minor > collected_minor - refunded_minor THEN
    RAISE EXCEPTION 'Table check refund exceeds the original collection balance' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_pos_check_cash_refund() FROM PUBLIC, xmartmenu_runtime;
DROP TRIGGER IF EXISTS pos_cash_entries_check_refund_guard ON public.pos_cash_entries;
CREATE TRIGGER pos_cash_entries_check_refund_guard BEFORE INSERT ON public.pos_cash_entries
  FOR EACH ROW WHEN (NEW.kind='check_refund') EXECUTE FUNCTION public.guard_pos_check_cash_refund();

DO $$
DECLARE browser_role name;
BEGIN
  FOR browser_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.guard_pos_check_cash_refund() FROM %I', browser_role);
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.pos_cash_entries'::regclass
      AND tgname='pos_cash_entries_check_refund_guard' AND tgenabled='O')
    OR NOT has_column_privilege('xmartmenu_runtime','public.pos_cash_entries','reverses_entry_id','INSERT')
    OR NOT has_function_privilege('xmartmenu_runtime','public.pos_table_check_amounts(uuid,uuid,uuid)','EXECUTE')
  THEN RAISE EXCEPTION 'Table check cash refund validation is unavailable'; END IF;
END $$;
COMMIT;
