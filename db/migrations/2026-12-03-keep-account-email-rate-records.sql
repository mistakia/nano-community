-- Keep network event account emails as the rate record after their
-- subscription is deleted, and record the visitor that asked for each one.
--
-- Before this, deleting a subscription cascaded to its account email rows, so
-- a create-then-delete loop handed back the per-address daily allowance. The
-- rows now survive with a null subscription id, which the recovery-only check
-- must allow, and carry requested_by_visitor_hash for the per-visitor cap.
-- owner_account becomes text, as every other account column is.
--
-- Run once on nano-community before the code that writes
-- requested_by_visitor_hash deploys. db/schema.postgres.sql already holds the
-- end state for a fresh database. Safe to re-run.
--
--   PGOPTIONS='-c lock_timeout=10s' sudo -n --preserve-env=PGOPTIONS -u postgres \
--     psql -d nano_production -v ON_ERROR_STOP=1 -f <copy of this file>

\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE public.network_event_account_emails
  ADD COLUMN IF NOT EXISTS requested_by_visitor_hash text,
  DROP CONSTRAINT IF EXISTS network_event_account_emails_network_event_subscription_id_fkey,
  ADD CONSTRAINT network_event_account_emails_network_event_subscription_id_fkey
    FOREIGN KEY (network_event_subscription_id)
    REFERENCES public.network_event_subscriptions ON DELETE SET NULL,
  DROP CONSTRAINT IF EXISTS network_event_account_emails_recovery_spans_subscriptions_check,
  ADD CONSTRAINT network_event_account_emails_recovery_spans_subscriptions_check
    CHECK (account_email_kind <> 'manage_link_recovery'
      OR network_event_subscription_id IS NULL);

-- The retired check required a subscription on every other kind, which a
-- SET NULL would violate. Dropped by its definition, not its generated name.
DO $do$
DECLARE
  retired text;
BEGIN
  SELECT conname INTO retired
  FROM pg_constraint
  WHERE conrelid = 'public.network_event_account_emails'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) =
      'CHECK (((account_email_kind = ''manage_link_recovery''::text) = (network_event_subscription_id IS NULL)))';
  IF retired IS NOT NULL THEN
    EXECUTE format(
      'ALTER TABLE public.network_event_account_emails DROP CONSTRAINT %I',
      retired
    );
  END IF;
END
$do$;

CREATE INDEX IF NOT EXISTS network_event_account_emails_visitor_hash_created_at_idx
  ON public.network_event_account_emails (requested_by_visitor_hash, created_at)
  WHERE requested_by_visitor_hash IS NOT NULL;

ALTER TABLE public.network_event_subscriptions
  ALTER COLUMN owner_account TYPE text;

COMMIT;
