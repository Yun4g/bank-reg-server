-- Tenant onboarding by invitation.
--
-- A platform admin creates a tenant with only its name, slug and first admin's
-- email. That admin is stored as 'invited' and emailed a signed invitation JWT.
-- Nothing about the token is stored: it is checked against the user row
-- (status must still be 'invited', and invited_at must match the token, so a
-- resend invalidates earlier links). Accepting makes the user 'active'.

-- CreateEnum
CREATE TYPE "TenantUserStatus" AS ENUM ('invited', 'active', 'disabled');

-- Existing users were added before invitations existed: they are active.
-- New rows default to 'invited'.
ALTER TABLE "tenant_users"
  ADD COLUMN "status" "TenantUserStatus" NOT NULL DEFAULT 'active',
  ADD COLUMN "invited_at" TIMESTAMPTZ(6),
  ADD COLUMN "activated_at" TIMESTAMPTZ(6);
UPDATE "tenant_users" SET "activated_at" = "created_at";
ALTER TABLE "tenant_users" ALTER COLUMN "status" SET DEFAULT 'invited';

-- Sign-in moves to signed JWTs: the session is a JWT in an HttpOnly cookie and
-- the magic link is a JWT, so neither is stored. Existing sessions end; people
-- sign in again. Only the ids of used magic links are kept, so each link works once.
DROP TABLE IF EXISTS "sessions";
DROP TABLE IF EXISTS "login_tokens";

CREATE TABLE IF NOT EXISTS "consumed_tokens" (
    "jti" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "consumed_tokens_pkey" PRIMARY KEY ("jti")
);

CREATE INDEX IF NOT EXISTS "consumed_tokens_expires"
ON "consumed_tokens" ("expires_at");