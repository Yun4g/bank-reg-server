-- Phase 11: bounce and complaint handling marks a recipient invalid.
ALTER TABLE "subscription_recipients" ADD COLUMN "invalid_at" TIMESTAMPTZ(6),
ADD COLUMN "invalid_reason" TEXT;
