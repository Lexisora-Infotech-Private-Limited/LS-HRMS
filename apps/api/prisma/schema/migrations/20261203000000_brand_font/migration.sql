-- Branding: font pairing (null = the built-in Lexisora classic pair).
ALTER TABLE "Tenant" ADD COLUMN "brandFont" TEXT;
ALTER TABLE "BrandingVersion" ADD COLUMN "fontKey" TEXT;
