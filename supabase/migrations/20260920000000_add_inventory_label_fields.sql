-- Preserve the brand/model/colour details that are printed on each inventory label.
ALTER TABLE public.inventory
  ADD COLUMN IF NOT EXISTS modelno TEXT,
  ADD COLUMN IF NOT EXISTS colourcode TEXT;
