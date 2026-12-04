-- Development counterpart of docs/owned-schema/20261204172000_order_payment_confirmation.sql.
BEGIN;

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

REVOKE ALL ON FUNCTION public.record_order_payment_confirmation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS record_order_payment_confirmation ON public.orders;
CREATE TRIGGER record_order_payment_confirmation
  BEFORE UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.record_order_payment_confirmation();

COMMIT;
