-- Preserve complete supplier/barcode report rows without losing columns that
-- are not part of the core inventory label fields.
ALTER TABLE public.inventory
  ADD COLUMN IF NOT EXISTS reportdetails JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.inventory.reportdetails IS
  'Original supplier/barcode report fields retained as a JSON object for inventory detail and audit.';
