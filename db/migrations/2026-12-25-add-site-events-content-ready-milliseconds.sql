-- Add content_ready_milliseconds to site_events for the page_content_ready
-- event: the time until the landing page's content column shows no loading
-- placeholder, under base's contract (user:text/analytics/product-analytics.md).
--
-- Run once on nano-community before the code that writes it deploys, and before
-- the user-base product-analytics extension change that reads it merges.
-- db/schema.postgres.sql already holds the end state for a fresh database.
-- Nullable with no default, so the ALTER is a catalog-only change. Safe to re-run.
--
--   PGOPTIONS='-c lock_timeout=10s' sudo -n --preserve-env=PGOPTIONS -u postgres \
--     psql -d nano_production -v ON_ERROR_STOP=1 -f <copy of this file>

\set ON_ERROR_STOP on

ALTER TABLE public.site_events
  ADD COLUMN IF NOT EXISTS content_ready_milliseconds integer;
