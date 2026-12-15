-- Deliver inserts, edits, and deletions to connected devices immediately.
-- Safe to run more than once and preserves the default (primary-key) replica
-- identity, which is all the client needs to reconcile deleted rows.
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.inventory;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.customers;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  -- Some older installations have not added the optional payment ledger yet.
  IF to_regclass('public.transaction_logs') IS NOT NULL THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.transaction_logs;
  END IF;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
