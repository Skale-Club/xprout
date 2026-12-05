-- Preserve payment confirmation through kitchen transitions.
-- Legacy orders retain their prior evidence. Do not synthesize confirmation
-- timestamps from the order update time or an unconfirmed PaymentIntent.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $$ BEGIN
  IF current_database() <> 'xmartmenu' OR current_user <> 'xmartmenu_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> 'xmartmenu_owner'
  THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $$;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_confirmed_at timestamptz;

-- The existing payment synchronizer transitions an order to paid only after
-- checking provider evidence. A kitchen transition never enters that state.
-- Capture that observation atomically so later kitchen updates cannot erase it.
CREATE OR REPLACE FUNCTION public.record_order_payment_confirmation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.status = 'paid'
    AND OLD.status IS DISTINCT FROM NEW.status
    AND NEW.payment_intent_id IS NOT NULL
    AND OLD.payment_confirmed_at IS NULL THEN
    NEW.payment_confirmed_at := statement_timestamp();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.record_order_payment_confirmation() FROM PUBLIC;

DROP TRIGGER IF EXISTS record_order_payment_confirmation ON public.orders;
CREATE TRIGGER record_order_payment_confirmation
  BEFORE UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.record_order_payment_confirmation();

GRANT SELECT (payment_confirmed_at) ON public.orders TO xmartmenu_runtime;

DO $$
DECLARE browser_role name;
BEGIN
  FOR browser_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.record_order_payment_confirmation() FROM %I', browser_role);
  END LOOP;

  IF NOT has_column_privilege('xmartmenu_runtime', 'public.orders', 'payment_confirmed_at', 'SELECT')
    OR NOT EXISTS (
      SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.orders'::regclass
        AND tgname = 'record_order_payment_confirmation' AND tgenabled = 'O'
    )
  THEN RAISE EXCEPTION 'Order payment confirmation is unavailable'; END IF;
END $$;

COMMIT;
