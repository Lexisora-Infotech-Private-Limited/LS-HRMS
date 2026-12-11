-- Idle popup buttons set up by an admin (Admin › Idle reasons). Defaults are created on first use per tenant.
CREATE TABLE "IdleReason" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "parentId" TEXT,
    "label" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT 'NONE',
    "pickCoworker" BOOLEAN NOT NULL DEFAULT false,
    "roleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdleReason_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "IdleReason_tenantId_parentId_idx" ON "IdleReason"("tenantId", "parentId");
