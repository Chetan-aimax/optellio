-- Extend inventory_category enum for new product types
DO $$
BEGIN
  ALTER TYPE inventory_category ADD VALUE IF NOT EXISTS 'Sunglass Lens';
  ALTER TYPE inventory_category ADD VALUE IF NOT EXISTS 'Solution';
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
