-- India gratuity settings per company (Finance → Gratuity).
ALTER TABLE "Tenant" ADD COLUMN "gratuityCovered" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Tenant" ADD COLUMN "gratuityCapPaise" INTEGER NOT NULL DEFAULT 200000000;
ALTER TABLE "Tenant" ADD COLUMN "gratuityCount240" BOOLEAN NOT NULL DEFAULT false;
