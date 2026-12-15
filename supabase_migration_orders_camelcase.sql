-- Safe migration: adds camelCase compatibility columns + sync trigger for orders
-- This does NOT drop any tables or data.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS "customerId" TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "customerName" TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "customerPhone" TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "customerAge" TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "deliveryDate" TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "deliveryTime" TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS deliveredat TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivereddate TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS deliveredtime TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "deliveredAt" TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "deliveredDate" TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "deliveredTime" TEXT;

CREATE OR REPLACE FUNCTION orders_camelcase_sync()
RETURNS trigger AS $$
BEGIN
    IF NEW."customerId" IS NOT NULL THEN NEW.customerid := NEW."customerId"; END IF;
    IF NEW.customerid IS NOT NULL THEN NEW."customerId" := NEW.customerid; END IF;

    IF NEW."customerName" IS NOT NULL THEN NEW.customername := NEW."customerName"; END IF;
    IF NEW.customername IS NOT NULL THEN NEW."customerName" := NEW.customername; END IF;

    IF NEW."customerPhone" IS NOT NULL THEN NEW.customerphone := NEW."customerPhone"; END IF;
    IF NEW.customerphone IS NOT NULL THEN NEW."customerPhone" := NEW.customerphone; END IF;

    IF NEW."customerAge" IS NOT NULL THEN NEW.customerage := NEW."customerAge"; END IF;
    IF NEW.customerage IS NOT NULL THEN NEW."customerAge" := NEW.customerage; END IF;

    IF NEW."deliveryDate" IS NOT NULL THEN NEW.deliverydate := NEW."deliveryDate"; END IF;
    IF NEW.deliverydate IS NOT NULL THEN NEW."deliveryDate" := NEW.deliverydate; END IF;

    IF NEW."deliveryTime" IS NOT NULL THEN NEW.deliverytime := NEW."deliveryTime"; END IF;
    IF NEW.deliverytime IS NOT NULL THEN NEW."deliveryTime" := NEW.deliverytime; END IF;

    IF NEW."deliveredAt" IS NOT NULL THEN NEW.deliveredat := NEW."deliveredAt"; END IF;
    IF NEW.deliveredat IS NOT NULL THEN NEW."deliveredAt" := NEW.deliveredat; END IF;

    IF NEW."deliveredDate" IS NOT NULL THEN NEW.delivereddate := NEW."deliveredDate"; END IF;
    IF NEW.delivereddate IS NOT NULL THEN NEW."deliveredDate" := NEW.delivereddate; END IF;

    IF NEW."deliveredTime" IS NOT NULL THEN NEW.deliveredtime := NEW."deliveredTime"; END IF;
    IF NEW.deliveredtime IS NOT NULL THEN NEW."deliveredTime" := NEW.deliveredtime; END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS orders_camelcase_sync_trg ON orders;
CREATE TRIGGER orders_camelcase_sync_trg
BEFORE INSERT OR UPDATE ON orders
FOR EACH ROW EXECUTE FUNCTION orders_camelcase_sync();
