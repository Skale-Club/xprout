-- Permit only the operator-provisioned password binding on owned Postgres.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';
DO $guard$ BEGIN
 IF current_database()<>'xmartmenu' OR current_user<>'xmartmenu_owner' THEN
   RAISE EXCEPTION 'Owned xmartmenu owner required';
 END IF;
 IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.app_identity_bindings'::regclass
     AND conname='app_identity_bindings_provider_check' AND contype='c' AND convalidated) THEN
   ALTER TABLE public.app_identity_bindings ADD CONSTRAINT app_identity_bindings_play_review_provider_check
     CHECK (provider IN ('phone','google.com') OR (provider='password' AND binding_proof='operator-recovery'));
   ALTER TABLE public.app_identity_bindings DROP CONSTRAINT app_identity_bindings_provider_check;
 END IF;
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.app_identity_bindings'::regclass
     AND conname='app_identity_bindings_play_review_provider_check' AND contype='c' AND convalidated)
 OR EXISTS (SELECT FROM public.app_identity_bindings
     WHERE provider NOT IN ('phone','google.com') AND NOT (provider='password' AND binding_proof='operator-recovery')) THEN
   RAISE EXCEPTION 'Play review binding constraint required';
 END IF;
END $guard$;
COMMIT;
