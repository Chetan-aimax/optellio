-- The status RPC records the actual delivery timestamp on the order.
-- Older production databases predate these columns, so add them safely before
-- `update_order_status_tx` attempts to write delivery information.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS deliveredat TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivereddate TEXT,
  ADD COLUMN IF NOT EXISTS deliveredtime TEXT;

-- Keep the legacy camelCase compatibility fields available for clients that
-- still read them directly. These statements are safe on newer databases.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS "deliveredAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "deliveredDate" TEXT,
  ADD COLUMN IF NOT EXISTS "deliveredTime" TEXT;
