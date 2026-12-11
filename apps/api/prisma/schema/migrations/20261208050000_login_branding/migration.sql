-- Login page branding: a design of its own (layout, side colours, decor, logo, panel text), versioned with the theme.
ALTER TABLE "Tenant" ADD COLUMN "brandLogin" JSONB;
ALTER TABLE "BrandingVersion" ADD COLUMN "login" JSONB;
