-- Phase 6: AI token usage per tenant (tenant_id null = shared work done once per publication).
CREATE TABLE "ai_usage" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID,
    "regulator_key" TEXT,
    "publication_id" UUID,
    "purpose" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL,
    "output_tokens" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_usage_purpose_check" CHECK ("purpose" IN ('relevance', 'analysis', 'tailoring'))
);
CREATE INDEX "ai_usage_tenant_created" ON "ai_usage"("tenant_id", "created_at" DESC);
CREATE INDEX "ai_usage_created" ON "ai_usage"("created_at" DESC);
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
