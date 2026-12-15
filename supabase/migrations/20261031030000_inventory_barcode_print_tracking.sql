-- Persistent label-print state used by the Inventory Pending/Printed filter.
-- Existing rows start pending (NULL); no stock, sale, or historical record is changed.
ALTER TABLE public.inventory
  ADD COLUMN IF NOT EXISTS barcodeprintedat TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS inventory_store_barcode_printed_idx
  ON public.inventory (storeid, barcodeprintedat);
