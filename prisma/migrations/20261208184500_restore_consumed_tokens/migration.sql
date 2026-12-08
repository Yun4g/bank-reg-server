-- Restore consumed_tokens (single-use magic-link JTIs). Idempotent so it is
-- safe on databases where 20261203120000_tenant_invitations already created it.
CREATE TABLE IF NOT EXISTS "consumed_tokens" (
    "jti" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "consumed_tokens_pkey" PRIMARY KEY ("jti")
);

CREATE INDEX IF NOT EXISTS "consumed_tokens_expires"
ON "consumed_tokens" ("expires_at");
