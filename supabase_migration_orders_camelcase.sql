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
    IF TG_OP = 'INSERT' THEN
        NEW.customerid := COALESCE(NEW.customerid, NEW."customerId"); NEW."customerId" := NEW.customerid;
        NEW.customername := COALESCE(NEW.customername, NEW."customerName"); NEW."customerName" := NEW.customername;
        NEW.customerphone := COALESCE(NEW.customerphone, NEW."customerPhone"); NEW."customerPhone" := NEW.customerphone;
        NEW.customerage := COALESCE(NEW.customerage, NEW."customerAge"); NEW."customerAge" := NEW.customerage;
        NEW.deliverydate := COALESCE(NEW.deliverydate, NEW."deliveryDate"); NEW."deliveryDate" := NEW.deliverydate;
        NEW.deliverytime := COALESCE(NEW.deliverytime, NEW."deliveryTime"); NEW."deliveryTime" := NEW.deliverytime;
        NEW.deliveredat := COALESCE(NEW.deliveredat, NEW."deliveredAt"); NEW."deliveredAt" := NEW.deliveredat;
        NEW.delivereddate := COALESCE(NEW.delivereddate, NEW."deliveredDate"); NEW."deliveredDate" := NEW.delivereddate;
        NEW.deliveredtime := COALESCE(NEW.deliveredtime, NEW."deliveredTime"); NEW."deliveredTime" := NEW.deliveredtime;
    ELSE
        IF NEW."customerId" IS DISTINCT FROM OLD."customerId" THEN NEW.customerid := NEW."customerId"; ELSIF NEW.customerid IS DISTINCT FROM OLD.customerid THEN NEW."customerId" := NEW.customerid; ELSE NEW."customerId" := COALESCE(NEW.customerid, NEW."customerId"); NEW.customerid := NEW."customerId"; END IF;
        IF NEW."customerName" IS DISTINCT FROM OLD."customerName" THEN NEW.customername := NEW."customerName"; ELSIF NEW.customername IS DISTINCT FROM OLD.customername THEN NEW."customerName" := NEW.customername; ELSE NEW."customerName" := COALESCE(NEW.customername, NEW."customerName"); NEW.customername := NEW."customerName"; END IF;
        IF NEW."customerPhone" IS DISTINCT FROM OLD."customerPhone" THEN NEW.customerphone := NEW."customerPhone"; ELSIF NEW.customerphone IS DISTINCT FROM OLD.customerphone THEN NEW."customerPhone" := NEW.customerphone; ELSE NEW."customerPhone" := COALESCE(NEW.customerphone, NEW."customerPhone"); NEW.customerphone := NEW."customerPhone"; END IF;
        IF NEW."customerAge" IS DISTINCT FROM OLD."customerAge" THEN NEW.customerage := NEW."customerAge"; ELSIF NEW.customerage IS DISTINCT FROM OLD.customerage THEN NEW."customerAge" := NEW.customerage; ELSE NEW."customerAge" := COALESCE(NEW.customerage, NEW."customerAge"); NEW.customerage := NEW."customerAge"; END IF;
        IF NEW."deliveryDate" IS DISTINCT FROM OLD."deliveryDate" THEN NEW.deliverydate := NEW."deliveryDate"; ELSIF NEW.deliverydate IS DISTINCT FROM OLD.deliverydate THEN NEW."deliveryDate" := NEW.deliverydate; ELSE NEW."deliveryDate" := COALESCE(NEW.deliverydate, NEW."deliveryDate"); NEW.deliverydate := NEW."deliveryDate"; END IF;
        IF NEW."deliveryTime" IS DISTINCT FROM OLD."deliveryTime" THEN NEW.deliverytime := NEW."deliveryTime"; ELSIF NEW.deliverytime IS DISTINCT FROM OLD.deliverytime THEN NEW."deliveryTime" := NEW.deliverytime; ELSE NEW."deliveryTime" := COALESCE(NEW.deliverytime, NEW."deliveryTime"); NEW.deliverytime := NEW."deliveryTime"; END IF;
        IF NEW."deliveredAt" IS DISTINCT FROM OLD."deliveredAt" THEN NEW.deliveredat := NEW."deliveredAt"; ELSIF NEW.deliveredat IS DISTINCT FROM OLD.deliveredat THEN NEW."deliveredAt" := NEW.deliveredat; ELSE NEW."deliveredAt" := COALESCE(NEW.deliveredat, NEW."deliveredAt"); NEW.deliveredat := NEW."deliveredAt"; END IF;
        IF NEW."deliveredDate" IS DISTINCT FROM OLD."deliveredDate" THEN NEW.delivereddate := NEW."deliveredDate"; ELSIF NEW.delivereddate IS DISTINCT FROM OLD.delivereddate THEN NEW."deliveredDate" := NEW.delivereddate; ELSE NEW."deliveredDate" := COALESCE(NEW.delivereddate, NEW."deliveredDate"); NEW.delivereddate := NEW."deliveredDate"; END IF;
        IF NEW."deliveredTime" IS DISTINCT FROM OLD."deliveredTime" THEN NEW.deliveredtime := NEW."deliveredTime"; ELSIF NEW.deliveredtime IS DISTINCT FROM OLD.deliveredtime THEN NEW."deliveredTime" := NEW.deliveredtime; ELSE NEW."deliveredTime" := COALESCE(NEW.deliveredtime, NEW."deliveredTime"); NEW.deliveredtime := NEW."deliveredTime"; END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS orders_camelcase_sync_trg ON orders;
CREATE TRIGGER orders_camelcase_sync_trg
BEFORE INSERT OR UPDATE ON orders
FOR EACH ROW EXECUTE FUNCTION orders_camelcase_sync();
